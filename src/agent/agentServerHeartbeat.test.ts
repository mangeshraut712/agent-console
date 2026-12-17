import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentServer } from "../../agent-server/src/server";
import type { ServerMessage } from "../../agent-server/src/types";

type FakeSocket = { readyState: number; send: (payload: string) => void; terminate: () => void };
type Internal = {
  startHeartbeat: (ws: FakeSocket) => void;
  stopHeartbeat: () => void;
  handlePong: (echo: string) => void;
  handleToolAck: (callId: string) => void;
  waitForAck: (callId: string, deliver: () => Promise<void>) => Promise<void>;
  clientLog: Array<{ type: string; data: Record<string, unknown>; verdict: string }>;
  pendingAcks: Map<string, unknown>;
};

function harness() {
  const internal = new AgentServer("normal") as unknown as Internal;
  const sent: ServerMessage[] = [];
  const ws: FakeSocket = {
    readyState: 1,
    send: (payload) => sent.push(JSON.parse(payload)),
    terminate: vi.fn(),
  };
  return { internal, sent, ws };
}

const pings = (sent: ServerMessage[]) =>
  sent.filter((m): m is Extract<ServerMessage, { type: "PING" }> => m.type === "PING");
const verdicts = (internal: Internal, type: string) =>
  internal.clientLog.filter((e) => e.type === type).map((e) => e.verdict);

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("AgentServer heartbeat", () => {
  it("terminates the socket after three unanswered PINGs", () => {
    const { internal, sent, ws } = harness();
    internal.startHeartbeat(ws);
    vi.advanceTimersByTime(12_000 * 3 + 3_000);
    expect(pings(sent)).toHaveLength(3);
    expect(verdicts(internal, "PONG_TIMEOUT")).toEqual(["violation", "violation", "violation"]);
    expect(internal.clientLog.at(-1)).toMatchObject({ type: "CONNECTION_TERMINATED", data: { reason: "missed_pongs" } });
    expect(ws.terminate).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_000);
    expect(pings(sent)).toHaveLength(3);
  });

  it("a correct PONG clears the deadline and resets the miss count", () => {
    const { internal, sent, ws } = harness();
    internal.startHeartbeat(ws);
    vi.advanceTimersByTime(12_000 + 3_000);
    vi.advanceTimersByTime(9_000);
    const second = pings(sent)[1]!;
    internal.handlePong(second.challenge);
    vi.advanceTimersByTime(3_000);
    expect(verdicts(internal, "PONG_TIMEOUT")).toEqual(["violation"]);
    expect(verdicts(internal, "PONG")).toEqual(["ok"]);
    vi.advanceTimersByTime(12_000 * 2 + 3_000);
    expect(ws.terminate).not.toHaveBeenCalled();
  });

  it("a wrong echo is logged and the PING still times out", () => {
    const { internal, ws } = harness();
    internal.startHeartbeat(ws);
    vi.advanceTimersByTime(12_000);
    internal.handlePong("wrong");
    expect(internal.clientLog.at(-1)).toMatchObject({ type: "PONG", verdict: "wrong_challenge", data: { echo: "wrong" } });
    vi.advanceTimersByTime(3_000);
    expect(verdicts(internal, "PONG_TIMEOUT")).toEqual(["violation"]);
  });

  it("logs a PONG with no outstanding PING as unexpected", () => {
    const { internal } = harness();
    internal.handlePong("abc");
    expect(internal.clientLog).toEqual([
      expect.objectContaining({ type: "PONG", verdict: "unexpected", data: { echo: "abc", expected: null } }),
    ]);
  });

  it("stops pinging once the socket is no longer open", () => {
    const { internal, sent, ws } = harness();
    internal.startHeartbeat(ws);
    ws.readyState = 3;
    vi.advanceTimersByTime(12_000 * 3);
    expect(sent).toEqual([]);
    expect(ws.terminate).not.toHaveBeenCalled();
  });
});

describe("AgentServer tool acknowledgements", () => {
  it("resolves when the client acknowledges the call", async () => {
    const { internal } = harness();
    const done = internal.waitForAck("call-1", async () => {});
    await vi.advanceTimersByTimeAsync(0);
    internal.handleToolAck("call-1");
    await expect(done).resolves.toBeUndefined();
    expect(internal.pendingAcks.size).toBe(0);
    expect(verdicts(internal, "TOOL_ACK")).toEqual(["ok"]);
  });

  it("gives up after five seconds and records a violation", async () => {
    const { internal } = harness();
    const done = internal.waitForAck("call-2", async () => {});
    await vi.advanceTimersByTimeAsync(4_999);
    expect(internal.pendingAcks.has("call-2")).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    await expect(done).resolves.toBeUndefined();
    expect(internal.clientLog.at(-1)).toMatchObject({ type: "TOOL_ACK_TIMEOUT", data: { call_id: "call-2" } });
    expect(internal.pendingAcks.size).toBe(0);
  });

  it("rejects and forgets the call when delivery fails", async () => {
    const { internal } = harness();
    const failure = new Error("socket closed");
    await expect(internal.waitForAck("call-3", async () => { throw failure; })).rejects.toBe(failure);
    expect(internal.pendingAcks.size).toBe(0);
  });

  it("logs an ACK for an unknown call as unexpected", () => {
    const { internal } = harness();
    internal.handleToolAck("ghost");
    expect(internal.clientLog.at(-1)).toMatchObject({ type: "TOOL_ACK", verdict: "unexpected", data: { call_id: "ghost" } });
  });
});
