import { describe, expect, test } from "vitest";
import { ProtocolEncoder } from "./protocol";
import type { AgentStep } from "./types";

describe("ProtocolEncoder", () => {
  test("assigns increasing seq numbers across steps and STREAM_END", () => {
    const encoder = new ProtocolEncoder("s_test");
    const steps: AgentStep[] = [
      { kind: "context", contextId: "ctx", data: { a: 1 } },
      { kind: "token", text: "hi" },
      { kind: "error", code: "boom", message: "failed" },
    ];
    const messages = [...steps.flatMap((step) => encoder.encode(step)), encoder.end()];
    expect(messages.map((m) => m.seq)).toEqual([1, 2, 3, 4]);
    expect(messages.map((m) => m.type)).toEqual(["CONTEXT_SNAPSHOT", "TOKEN", "ERROR", "STREAM_END"]);
    expect(messages[1]).toMatchObject({ text: "hi", stream_id: "s_test" });
    expect(messages[3]).toMatchObject({ stream_id: "s_test" });
  });

  test("tool_call emits a paired TOOL_CALL and TOOL_RESULT with unique call ids", () => {
    const encoder = new ProtocolEncoder("s_test");
    const step: AgentStep = { kind: "tool_call", toolName: "search_logs", args: { q: "x" }, result: { ok: true } };
    const first = encoder.encode(step);
    const second = encoder.encode(step);
    expect(first.map((m) => m.type)).toEqual(["TOOL_CALL", "TOOL_RESULT"]);
    expect(first.map((m) => m.seq)).toEqual([1, 2]);
    expect(first[0]).toMatchObject({ call_id: "tc_0", tool_name: "search_logs", args: { q: "x" } });
    expect(first[1]).toMatchObject({ call_id: "tc_0", result: { ok: true } });
    expect(second[0]).toMatchObject({ call_id: "tc_1" });
    expect(second.map((m) => m.seq)).toEqual([3, 4]);
  });

  test("generates a stream id when none is given", () => {
    expect(new ProtocolEncoder().streamId).toMatch(/^s_/);
  });
});
