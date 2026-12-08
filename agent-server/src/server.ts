import http from "node:http";
import { randomUUID } from "node:crypto";
import { WebSocketServer, WebSocket, RawData } from "ws";
import {
  ServerMessage,
  ClientLogEntry,
  ServerMode,
  ChaosConfig,
} from "./types.js";
import { selectScript } from "./scripts.js";
import { ChaosEngine, generateChaosConfig } from "./chaos.js";
import { isAllowedAgentOrigin } from "./origin.js";

// ─────────────────────────────────────────────────────────────
// AgentServer
//
// Single-session server: one active client at a time.
// Maintains event history for RESUME-based reconnection.
// ─────────────────────────────────────────────────────────────

export class AgentServer {
  private mode: ServerMode;
  private httpServer: http.Server;
  private wss: WebSocketServer;
  private activeWs: WebSocket | null = null;
  private readyForStream = false;

  // ── Sequence & history ────────────────────────────────────
  private seq: number = 0;
  private eventHistory: ServerMessage[] = [];

  // ── Client event log (for /log endpoint) ──────────────────
  private clientLog: ClientLogEntry[] = [];

  // ── Heartbeat ─────────────────────────────────────────────
  private heartbeatInterval: ReturnType<typeof setInterval> | null = null;
  private pendingPing: { challenge: string; sentAt: number } | null = null;
  private missedPongs: number = 0;
  private readonly HEARTBEAT_INTERVAL_MS = 12_000;
  private readonly PONG_TIMEOUT_MS = 3_000;
  private readonly MAX_CLIENT_LOG = 1_000;
  private readonly MAX_USER_MESSAGE_CHARS = 16_000;
  private pongTimeoutHandle: ReturnType<typeof setTimeout> | null = null;

  // ── Tool ACK tracking ─────────────────────────────────────
  private pendingAcks: Map<string, { resolve: () => void; timeout: ReturnType<typeof setTimeout> | undefined }> = new Map();

  // ── Streaming state ───────────────────────────────────────
  private isStreaming: boolean = false;
  private streamAbortController: AbortController | null = null;

  // ── Chaos ─────────────────────────────────────────────────
  private chaosEngine: ChaosEngine | null = null;
  private chaosConfig: ChaosConfig | null = null;

  constructor(mode: ServerMode) {
    this.mode = mode;

    this.httpServer = http.createServer((req, res) => {
      this.handleHttp(req, res);
    });

    this.wss = new WebSocketServer({
      server: this.httpServer,
      path: "/ws",
      maxPayload: 256 * 1024,
      verifyClient: (info: { origin: string }) => isAllowedAgentOrigin(info.origin || undefined),
    });
    this.wss.on("connection", (ws) => this.handleConnection(ws));
  }

  listen(port: number): void {
    this.httpServer.listen(port, () => {
      console.log(`[agent-server] mode=${this.mode} port=${port}`);
      console.log(`[agent-server] WebSocket: ws://localhost:${port}/ws`);
      console.log(`[agent-server] Health:    http://localhost:${port}/health`);
      console.log(`[agent-server] Logs:      http://localhost:${port}/log`);
    });
  }

  // ─────────────────────────────────────────────────────────
  // HTTP handler
  // ─────────────────────────────────────────────────────────

  private handleHttp(req: http.IncomingMessage, res: http.ServerResponse): void {
    const origin = req.headers.origin;
    if (typeof origin === "string" && !isAllowedAgentOrigin(origin)) {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "origin_not_allowed" }));
      return;
    }

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    if (req.url === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        status: "ok",
        mode: this.mode,
        connected: this.activeWs !== null && this.activeWs.readyState === WebSocket.OPEN,
        seq: this.seq,
        historyLength: this.eventHistory.length,
      }));
      return;
    }

    if (req.url === "/log") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(this.clientLog, null, 2));
      return;
    }

    if (req.url === "/reset") {
      if (req.method !== "POST") {
        res.writeHead(405, { Allow: "POST", "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "method_not_allowed" }));
        return;
      }
      this.resetSession();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "reset" }));
      return;
    }

    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "not_found" }));
  }

  // ─────────────────────────────────────────────────────────
  // WebSocket connection handler
  // ─────────────────────────────────────────────────────────

  private handleConnection(ws: WebSocket): void {
    console.log("[agent-server] New WebSocket connection");

    // Replace previous connection
    if (this.activeWs && this.activeWs.readyState === WebSocket.OPEN) {
      console.log("[agent-server] Closing previous connection");
      this.activeWs.close(1000, "replaced");
    }

    this.stopHeartbeat();
    // Keep the script alive across transport loss; RESUME releases it after replay.
    this.readyForStream = false;
    this.activeWs = ws;
    this.missedPongs = 0;

    // Generate new chaos config per connection
    if (this.mode === "chaos") {
      this.chaosConfig = generateChaosConfig();
      this.chaosEngine = new ChaosEngine(this.chaosConfig);
      console.log("[agent-server] Chaos config:", JSON.stringify(this.chaosConfig));
    }

    ws.on("message", (data) => this.handleMessage(ws, data));
    ws.on("close", (code, reason) => {
      console.log(`[agent-server] Connection closed: ${code} ${reason.toString()}`);
      if (this.activeWs === ws) {
        this.stopHeartbeat();
        this.activeWs = null;
        this.readyForStream = false;
      }
    });
    ws.on("error", (err) => {
      console.error("[agent-server] WebSocket error:", err.message);
    });

    // Start heartbeat after a short delay (let client settle)
    setTimeout(() => {
      if (this.activeWs === ws && ws.readyState === WebSocket.OPEN) {
        this.startHeartbeat(ws);
      }
    }, 2000);
  }

  // ─────────────────────────────────────────────────────────
  // Message handler
  // ─────────────────────────────────────────────────────────

  private handleMessage(ws: WebSocket, raw: RawData): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw.toString());
    } catch {
      this.logClient("PARSE_ERROR", { raw: raw.toString().slice(0, 200) }, "error");
      return;
    }
    if (!parsed || typeof parsed !== "object") {
      this.logClient("PARSE_ERROR", {}, "error");
      return;
    }
    const msg = parsed as Record<string, unknown>;

    switch (msg.type) {
      case "USER_MESSAGE":
        this.handleUserMessage(ws, msg.content);
        break;

      case "PONG":
        this.handlePong(typeof msg.echo === "string" ? msg.echo : "");
        break;

      case "RESUME": {
        const lastSeq = msg.last_seq;
        if (typeof lastSeq !== "number" || !Number.isInteger(lastSeq) || lastSeq < 0) {
          this.logClient("RESUME", {}, "error");
          return;
        }
        this.logClient("RESUME", { last_seq: lastSeq }, "ok");
        this.handleResume(ws, lastSeq);
        break;
      }

      case "TOOL_ACK":
        if (typeof msg.call_id !== "string" || msg.call_id.length === 0) {
          this.logClient("TOOL_ACK", {}, "error");
          return;
        }
        this.handleToolAck(msg.call_id);
        break;

      default:
        this.logClient("UNKNOWN_MESSAGE", { type: typeof msg.type === "string" ? msg.type : "invalid" }, "error");
    }
  }

  // ─────────────────────────────────────────────────────────
  // USER_MESSAGE → run agent script
  // ─────────────────────────────────────────────────────────

  private handleUserMessage(ws: WebSocket, content: unknown): void {
    // Abort any in-progress stream
    this.abortStream();

    // Reset sequence and history for a new conversation turn
    // (keep the client log — it persists across turns)
    this.seq = 0;
    this.eventHistory = [];

    if (this.chaosEngine) {
      this.chaosEngine.reset();
    }

    if (typeof content !== "string") {
      this.logClient("USER_MESSAGE", {}, "error");
      this.emitError(ws, "BAD_MESSAGE", "USER_MESSAGE content must be a string.");
      return;
    }
    if (content.length > this.MAX_USER_MESSAGE_CHARS) {
      this.logClient("USER_MESSAGE", { length: content.length }, "error");
      this.emitError(ws, "MESSAGE_TOO_LARGE", "USER_MESSAGE content is too long.");
      return;
    }

    this.readyForStream = true;
    this.logClient("USER_MESSAGE", { content: content.slice(0, 500) }, "ok");
    const script = selectScript(content);
    console.log(`[agent-server] Selected script: ${script.name} (${script.id})`);

    this.runScript(ws, script).catch((err) => {
      if (err.name !== "AbortError") {
        console.error("[agent-server] Script error:", err);
      }
    });
  }

  // ─────────────────────────────────────────────────────────
  // RESUME → replay history after last_seq
  // ─────────────────────────────────────────────────────────

  private handleResume(ws: WebSocket, lastSeq: number): void {
    console.log(`[agent-server] Resume from seq=${lastSeq}, history has ${this.eventHistory.length} events`);

    const toReplay = this.eventHistory.filter((m) => m.seq > lastSeq);
    console.log(`[agent-server] Replaying ${toReplay.length} events`);

    for (const msg of toReplay) {
      this.rawSend(ws, msg);
    }

    this.readyForStream = true;
  }

  // ─────────────────────────────────────────────────────────
  // PONG handler
  // ─────────────────────────────────────────────────────────

  private handlePong(echo: string): void {
    if (!this.pendingPing) {
      this.logClient("PONG", { echo, expected: null }, "unexpected");
      return;
    }

    const latency = Date.now() - this.pendingPing.sentAt;

    if (echo !== this.pendingPing.challenge) {
      // A wrong echo is not a reply. Leave the outstanding PING in place so
      // the heartbeat deadline still records the miss.
      this.logClient("PONG", {
        echo,
        expected: this.pendingPing.challenge,
        latency_ms: latency,
      }, "wrong_challenge");
      return;
    }

    this.logClient("PONG", { echo, latency_ms: latency }, "ok");
    this.missedPongs = 0;
    this.pendingPing = null;
    if (this.pongTimeoutHandle) {
      clearTimeout(this.pongTimeoutHandle);
      this.pongTimeoutHandle = null;
    }
  }

  // ─────────────────────────────────────────────────────────
  // TOOL_ACK handler
  // ─────────────────────────────────────────────────────────

  private handleToolAck(callId: string): void {
    const pending = this.pendingAcks.get(callId);
    if (pending) {
      this.logClient("TOOL_ACK", { call_id: callId }, "ok");
      clearTimeout(pending.timeout);
      this.pendingAcks.delete(callId);
      pending.resolve();
    } else {
      this.logClient("TOOL_ACK", { call_id: callId }, "unexpected");
    }
  }

  // ─────────────────────────────────────────────────────────
  // Script execution engine
  // ─────────────────────────────────────────────────────────

  private async runScript(ws: WebSocket, script: typeof import("./scripts.js").RESPONSE_SCRIPTS[number]): Promise<void> {
    const streamId = `s_${randomUUID().slice(0, 8)}`;
    const abort = new AbortController();
    this.streamAbortController = abort;
    this.isStreaming = true;

    try {
      for (const event of script.events) {
        if (abort.signal.aborted) return;
        ws = await this.waitForConnection(abort.signal);

        switch (event.kind) {
          case "context": {
            const msg: ServerMessage = {
              type: "CONTEXT_SNAPSHOT",
              seq: this.nextSeq(),
              context_id: event.context_id,
              data: event.data,
            };
            await this.sendMessage(ws, msg, abort.signal);
            break;
          }

          case "token": {
            const msg: ServerMessage = {
              type: "TOKEN",
              seq: this.nextSeq(),
              text: event.text,
              stream_id: streamId,
            };
            await this.sendMessage(ws, msg, abort.signal);
            // Token delay: 30–80ms in normal, variable in chaos
            const baseDelay = 30 + Math.random() * 50;
            await this.delay(baseDelay, abort.signal);
            break;
          }

          case "tool_call": {
            const callId = `tc_${randomUUID().slice(0, 8)}`;

            // Send TOOL_CALL
            const callMsg: ServerMessage = {
              type: "TOOL_CALL",
              seq: this.nextSeq(),
              call_id: callId,
              tool_name: event.tool_name,
              args: event.args,
              stream_id: streamId,
            };
            // Register before delivery: a resumed or fast client can ACK immediately.
            await this.waitForAck(callId, async () => {
              await this.sendMessage(ws, callMsg, abort.signal);
              ws = await this.waitForConnection(abort.signal);
              this.flushChaosBuffer(ws);
            });

            // Simulate tool execution delay
            await this.delay(800 + Math.random() * 1200, abort.signal);

            if (abort.signal.aborted) return;
            ws = await this.waitForConnection(abort.signal);

            // Send TOOL_RESULT
            const resultMsg: ServerMessage = {
              type: "TOOL_RESULT",
              seq: this.nextSeq(),
              call_id: callId,
              result: event.result,
              stream_id: streamId,
            };
            await this.sendMessage(ws, resultMsg, abort.signal);

            // Brief pause before resuming tokens
            await this.delay(200, abort.signal);
            break;
          }
        }
      }

      // Stream end
      if (!abort.signal.aborted) {
        ws = await this.waitForConnection(abort.signal);
        // Flush any remaining chaos buffer
        this.flushChaosBuffer(ws);

        const endMsg: ServerMessage = {
          type: "STREAM_END",
          seq: this.nextSeq(),
          stream_id: streamId,
        };
        await this.sendMessage(ws, endMsg, abort.signal);
        ws = await this.waitForConnection(abort.signal);
        this.flushChaosBuffer(ws);
      }
    } finally {
      if (this.streamAbortController === abort) {
        this.isStreaming = false;
        this.streamAbortController = null;
      }
    }
  }

  // ─────────────────────────────────────────────────────────
  // Message sending (with chaos if enabled)
  // ─────────────────────────────────────────────────────────

  private async sendMessage(ws: WebSocket, message: ServerMessage, signal: AbortSignal): Promise<void> {
    if (ws.readyState !== WebSocket.OPEN) return;

    // Record in history (always the original, unchaoticised version)
    this.eventHistory.push(message);

    if (this.chaosEngine) {
      // Check for connection drop
      if (this.chaosEngine.shouldDropConnection()) {
        console.log("[chaos] Dropping connection");
        ws.terminate();
        await this.waitForConnection(signal);
        return;
      }

      // Process through chaos pipeline
      const { messages, delayMs } = this.chaosEngine.process(message);

      if (delayMs > 0) {
        console.log(`[chaos] Latency spike: ${Math.round(delayMs)}ms`);
        await this.delay(delayMs, signal);
      }

      // If this socket closed during latency, RESUME replays these history entries.
      await this.waitForConnection(signal);
      for (const msg of messages) {
        this.rawSend(ws, msg);
      }
    } else {
      this.rawSend(ws, message);
    }
  }

  private rawSend(ws: WebSocket, message: ServerMessage): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(message));
    }
  }

  private flushChaosBuffer(ws: WebSocket): void {
    if (!this.chaosEngine) return;
    for (const message of this.chaosEngine.flush()) {
      this.rawSend(ws, message);
    }
  }

  // ─────────────────────────────────────────────────────────
  // Heartbeat management
  // ─────────────────────────────────────────────────────────

  private startHeartbeat(ws: WebSocket): void {
    this.stopHeartbeat();

    this.heartbeatInterval = setInterval(() => {
      if (ws.readyState !== WebSocket.OPEN) {
        this.stopHeartbeat();
        return;
      }

      // Check if previous ping was answered
      if (this.pendingPing) {
        this.missedPongs++;
        this.logClient("PONG_TIMEOUT", {
          challenge: this.pendingPing.challenge,
          missed_count: this.missedPongs,
        }, "violation");

        if (this.missedPongs >= 3) {
          console.log("[agent-server] 3 missed PONGs — terminating connection");
          this.logClient("CONNECTION_TERMINATED", { reason: "missed_pongs" }, "violation");
          ws.terminate();
          this.stopHeartbeat();
          return;
        }
      }

      // Generate challenge
      let challenge = randomUUID().slice(0, 8);

      // In chaos mode, occasionally send a corrupt (empty) challenge
      if (this.chaosEngine && this.chaosEngine.shouldCorruptPing()) {
        console.log("[chaos] Sending corrupt PING (empty challenge)");
        challenge = "";
      }

      const pingMsg: ServerMessage = {
        type: "PING",
        seq: this.nextSeq(),
        challenge,
      };

      // Record in history
      this.eventHistory.push(pingMsg);
      this.rawSend(ws, pingMsg);

      if (this.pongTimeoutHandle) {
        clearTimeout(this.pongTimeoutHandle);
        this.pongTimeoutHandle = null;
      }

      // An empty challenge is intentionally malformed chaos input. Clients
      // correctly ignore it, so it must not create an acknowledgement
      // obligation or turn into a false PONG_TIMEOUT violation.
      if (challenge === "") {
        this.pendingPing = null;
        return;
      }

      this.pendingPing = { challenge, sentAt: Date.now() };
      // Set a timeout for the PONG
      this.pongTimeoutHandle = setTimeout(() => {
        if (!this.pendingPing || this.pendingPing.challenge !== challenge) return;
        this.missedPongs++;
        this.logClient("PONG_TIMEOUT", {
          challenge,
          missed_count: this.missedPongs,
        }, "violation");
        this.pendingPing = null;
        if (this.missedPongs >= 3) {
          console.log("[agent-server] 3 missed PONGs — terminating connection");
          this.logClient("CONNECTION_TERMINATED", { reason: "missed_pongs" }, "violation");
          ws.terminate();
          this.stopHeartbeat();
        }
      }, this.PONG_TIMEOUT_MS);
    }, this.HEARTBEAT_INTERVAL_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = null;
    }
    if (this.pongTimeoutHandle) {
      clearTimeout(this.pongTimeoutHandle);
      this.pongTimeoutHandle = null;
    }
    this.pendingPing = null;
  }

  // ─────────────────────────────────────────────────────────
  // Tool ACK waiting
  // ─────────────────────────────────────────────────────────

  private waitForAck(callId: string, deliver: () => Promise<void>): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      // Arm only after delivery/replay, so injected network latency is not
      // charged against the client's five-second acknowledgement window.
      const entry = { resolve, timeout: undefined as ReturnType<typeof setTimeout> | undefined };
      this.pendingAcks.set(callId, entry);
      deliver().then(() => {
        if (!this.pendingAcks.has(callId)) return;
        entry.timeout = setTimeout(() => {
          this.logClient("TOOL_ACK_TIMEOUT", { call_id: callId }, "violation");
          this.pendingAcks.delete(callId);
          resolve();
        }, 5000);
      }, error => {
        this.pendingAcks.delete(callId);
        reject(error);
      });
    });
  }

  private async waitForConnection(signal: AbortSignal): Promise<WebSocket> {
    const deadline = Date.now() + 90_000;
    while (!this.readyForStream || this.activeWs?.readyState !== WebSocket.OPEN) {
      if (Date.now() >= deadline) throw new Error("Client did not resume within 90 seconds.");
      await this.delay(25, signal);
    }
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");
    return this.activeWs;
  }

  // ─────────────────────────────────────────────────────────
  // Utilities
  // ─────────────────────────────────────────────────────────

  private nextSeq(): number {
    return ++this.seq;
  }

  private delay(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new DOMException("Aborted", "AbortError"));
        return;
      }
      const onAbort = () => {
        clearTimeout(timer);
        reject(new DOMException("Aborted", "AbortError"));
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  private emitError(ws: WebSocket, code: string, message: string): void {
    const error: ServerMessage = { type: "ERROR", seq: this.nextSeq(), code, message };
    const end: ServerMessage = { type: "STREAM_END", seq: this.nextSeq(), stream_id: "rejected" };
    this.eventHistory.push(error, end);
    this.rawSend(ws, error);
    this.rawSend(ws, end);
  }

  private abortStream(): void {
    if (this.streamAbortController) {
      this.streamAbortController.abort();
      this.streamAbortController = null;
    }
    this.isStreaming = false;

    // Clear pending ACKs
    for (const [, entry] of this.pendingAcks) {
      clearTimeout(entry.timeout);
      entry.resolve();
    }
    this.pendingAcks.clear();
  }

  private resetSession(): void {
    this.abortStream();
    this.stopHeartbeat();
    this.seq = 0;
    this.eventHistory = [];
    this.clientLog = [];
    this.missedPongs = 0;
    if (this.chaosEngine) {
      this.chaosEngine.reset();
    }
    console.log("[agent-server] Session reset");
  }

  private logClient(type: string, data: Record<string, unknown>, verdict: string): void {
    this.clientLog.push({
      timestamp: Date.now(),
      type,
      data,
      verdict,
    });
    if (this.clientLog.length > this.MAX_CLIENT_LOG) {
      this.clientLog.splice(0, this.clientLog.length - this.MAX_CLIENT_LOG);
    }
  }
}
