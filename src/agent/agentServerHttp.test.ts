import { afterEach, describe, expect, it } from "vitest";
import { AgentServer } from "../../agent-server/src/server";
import type { ServerMessage } from "../../agent-server/src/types";

type FakeResponse = { status: number; headers: Record<string, string>; body: string };
type Internal = {
  handleHttp: (req: unknown, res: unknown) => void;
  handleMessage: (ws: unknown, raw: Buffer) => void;
  clientLog: Array<{ type: string; data: Record<string, unknown>; verdict: string }>;
  seq: number;
  eventHistory: ServerMessage[];
};

const servers: AgentServer[] = [];

function makeServer(): Internal {
  const server = new AgentServer("chaos");
  servers.push(server);
  return server as unknown as Internal;
}

function http(internal: Internal, method: string, url: string, origin?: string): FakeResponse {
  const out: FakeResponse = { status: 0, headers: {}, body: "" };
  internal.handleHttp(
    { method, url, headers: origin ? { origin } : {} },
    {
      writeHead(status: number, headers?: Record<string, string>) {
        out.status = status;
        out.headers = headers ?? {};
      },
      end(body?: string) {
        out.body = body ?? "";
      },
    },
  );
  return out;
}

function socket() {
  const sent: ServerMessage[] = [];
  return { sent, ws: { readyState: 1, send: (payload: string) => sent.push(JSON.parse(payload)) } };
}

afterEach(() => {
  delete process.env.AGENT_SERVER_ALLOWED_ORIGINS;
  servers.length = 0;
});

describe("AgentServer HTTP endpoints", () => {
  it("reports health without a connected client", () => {
    const res = http(makeServer(), "GET", "/health");
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ status: "ok", mode: "chaos", connected: false, seq: 0, historyLength: 0 });
  });

  it("rejects a foreign origin before routing", () => {
    const res = http(makeServer(), "GET", "/health", "https://evil.example");
    expect(res.status).toBe(403);
    expect(JSON.parse(res.body)).toEqual({ error: "origin_not_allowed" });
  });

  it("allows a localhost origin and answers preflight with 204", () => {
    const internal = makeServer();
    expect(http(internal, "GET", "/health", "http://localhost:3000").status).toBe(200);
    expect(http(internal, "OPTIONS", "/reset", "http://localhost:3000").status).toBe(204);
  });

  it("serves the client log and returns 404 for unknown paths", () => {
    const internal = makeServer();
    internal.handleMessage(socket().ws, Buffer.from("{oops"));
    const log = JSON.parse(http(internal, "GET", "/log").body);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ type: "PARSE_ERROR", verdict: "error", data: { raw: "{oops" } });
    expect(http(internal, "GET", "/nope")).toMatchObject({ status: 404, body: JSON.stringify({ error: "not_found" }) });
  });

  it("only resets on POST and then clears the log, history and sequence", () => {
    const internal = makeServer();
    const { ws, sent } = socket();
    internal.handleMessage(ws, Buffer.from(JSON.stringify({ type: "USER_MESSAGE", content: 42 })));
    expect(sent).toHaveLength(2);
    expect(internal.seq).toBe(2);

    const wrong = http(internal, "GET", "/reset");
    expect(wrong.status).toBe(405);
    expect(wrong.headers.Allow).toBe("POST");
    expect(internal.clientLog).toHaveLength(1);

    const ok = http(internal, "POST", "/reset");
    expect(ok.status).toBe(200);
    expect(JSON.parse(ok.body)).toEqual({ status: "reset" });
    expect(internal.clientLog).toEqual([]);
    expect(internal.eventHistory).toEqual([]);
    expect(internal.seq).toBe(0);
  });
});

describe("AgentServer message validation", () => {
  it("logs malformed and non-object frames without replying", () => {
    const internal = makeServer();
    const { ws, sent } = socket();
    internal.handleMessage(ws, Buffer.from("not json"));
    internal.handleMessage(ws, Buffer.from("42"));
    internal.handleMessage(ws, Buffer.from("null"));
    expect(internal.clientLog.map((e) => e.type)).toEqual(["PARSE_ERROR", "PARSE_ERROR", "PARSE_ERROR"]);
    expect(sent).toEqual([]);
  });

  it("rejects invalid RESUME and TOOL_ACK frames and unknown types", () => {
    const internal = makeServer();
    const { ws } = socket();
    for (const frame of [
      { type: "RESUME", last_seq: -1 },
      { type: "RESUME", last_seq: 1.5 },
      { type: "TOOL_ACK", call_id: "" },
      { type: "TOOL_ACK" },
      { type: "HELLO" },
      { type: 7 },
    ]) {
      internal.handleMessage(ws, Buffer.from(JSON.stringify(frame)));
    }
    expect(internal.clientLog.map((e) => [e.type, e.verdict])).toEqual([
      ["RESUME", "error"],
      ["RESUME", "error"],
      ["TOOL_ACK", "error"],
      ["TOOL_ACK", "error"],
      ["UNKNOWN_MESSAGE", "error"],
      ["UNKNOWN_MESSAGE", "error"],
    ]);
    expect(internal.clientLog[4]!.data).toEqual({ type: "HELLO" });
    expect(internal.clientLog[5]!.data).toEqual({ type: "invalid" });
  });

  it("answers a non-string USER_MESSAGE with ERROR then STREAM_END", () => {
    const internal = makeServer();
    const { ws, sent } = socket();
    internal.handleMessage(ws, Buffer.from(JSON.stringify({ type: "USER_MESSAGE", content: { text: "hi" } })));
    expect(sent).toEqual([
      { type: "ERROR", seq: 1, code: "BAD_MESSAGE", message: "USER_MESSAGE content must be a string." },
      { type: "STREAM_END", seq: 2, stream_id: "rejected" },
    ]);
  });

  it("rejects a USER_MESSAGE over 16,000 characters", () => {
    const internal = makeServer();
    const { ws, sent } = socket();
    internal.handleMessage(ws, Buffer.from(JSON.stringify({ type: "USER_MESSAGE", content: "x".repeat(16_001) })));
    expect(sent[0]).toMatchObject({ type: "ERROR", code: "MESSAGE_TOO_LARGE" });
    expect(internal.clientLog.at(-1)).toMatchObject({ type: "USER_MESSAGE", verdict: "error", data: { length: 16_001 } });
  });
});
