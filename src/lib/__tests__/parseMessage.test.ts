import { describe, test, expect } from "vitest";
import { isServerMessage, parseServerMessage, traceTypeLabel } from "../parseMessage";

describe("parseServerMessage", () => {
  test("parses valid TOKEN", () => {
    const msg = parseServerMessage(
      JSON.stringify({ type: "TOKEN", seq: 1, text: "hi", stream_id: "s1" }),
    );
    expect(msg?.type).toBe("TOKEN");
  });

  test("rejects unknown type", () => {
    expect(parseServerMessage(JSON.stringify({ type: "FOO", seq: 1 }))).toBeNull();
  });

  test("rejects missing seq", () => {
    expect(parseServerMessage(JSON.stringify({ type: "TOKEN" }))).toBeNull();
  });

  test("isServerMessage validates shape", () => {
    expect(isServerMessage({ type: "PING", seq: 0, challenge: "abc" })).toBe(true);
    expect(isServerMessage({ type: "PING", seq: 2, challenge: "" })).toBe(true);
    expect(isServerMessage(null)).toBe(false);
    expect(parseServerMessage(JSON.stringify({ type: "TOKEN", seq: 1.5, text: "a", stream_id: "s" }))).toBeNull();
    expect(parseServerMessage(JSON.stringify({ type: "TOKEN", seq: 1, stream_id: "s" }))).toBeNull();
    expect(parseServerMessage(JSON.stringify({ type: "TOOL_CALL", seq: 1, call_id: "c", tool_name: "t", stream_id: "s" }))).toBeNull();
  });
});

describe("isServerMessage per type", () => {
  const long = (n: number) => "x".repeat(n);

  test("TOOL_RESULT needs a non-empty call id, a stream id and an object result", () => {
    const ok = { type: "TOOL_RESULT", seq: 3, call_id: "c1", stream_id: "s1", result: { rows: 2 } };
    expect(isServerMessage(ok)).toBe(true);
    expect(isServerMessage({ ...ok, call_id: "" })).toBe(false);
    expect(isServerMessage({ ...ok, call_id: long(201) })).toBe(false);
    expect(isServerMessage({ ...ok, result: [1, 2] })).toBe(false);
    expect(isServerMessage({ ...ok, result: "done" })).toBe(false);
  });

  test("CONTEXT_SNAPSHOT needs a non-empty context id and object data", () => {
    const ok = { type: "CONTEXT_SNAPSHOT", seq: 4, context_id: "run", data: {} };
    expect(isServerMessage(ok)).toBe(true);
    expect(isServerMessage({ ...ok, context_id: "" })).toBe(false);
    expect(isServerMessage({ ...ok, data: null })).toBe(false);
  });

  test("ERROR bounds the code and message lengths", () => {
    const ok = { type: "ERROR", seq: 5, code: "SARVAM_AUTH", message: "Rejected" };
    expect(isServerMessage(ok)).toBe(true);
    expect(isServerMessage({ ...ok, message: "" })).toBe(true);
    expect(isServerMessage({ ...ok, code: "" })).toBe(false);
    expect(isServerMessage({ ...ok, code: long(101) })).toBe(false);
    expect(isServerMessage({ ...ok, message: long(4_001) })).toBe(false);
    expect(isServerMessage({ ...ok, message: 42 })).toBe(false);
  });

  test("STREAM_END and TOKEN bound ids and text", () => {
    expect(isServerMessage({ type: "STREAM_END", seq: 6, stream_id: "s1" })).toBe(true);
    expect(isServerMessage({ type: "STREAM_END", seq: 6, stream_id: long(201) })).toBe(false);
    expect(isServerMessage({ type: "TOKEN", seq: 7, text: long(100_001), stream_id: "s1" })).toBe(false);
  });

  test("rejects negative and unsafe sequence numbers and arrays", () => {
    expect(isServerMessage({ type: "STREAM_END", seq: -1, stream_id: "s" })).toBe(false);
    expect(isServerMessage({ type: "STREAM_END", seq: Number.MAX_SAFE_INTEGER + 1, stream_id: "s" })).toBe(false);
    expect(isServerMessage([{ type: "STREAM_END", seq: 1, stream_id: "s" }])).toBe(false);
  });

  test("parseServerMessage returns null for malformed JSON", () => {
    expect(parseServerMessage("{not json")).toBeNull();
  });
});

describe("traceTypeLabel", () => {
  test("replaces every underscore with a space", () => {
    expect(traceTypeLabel("CONTEXT_SNAPSHOT")).toBe("CONTEXT SNAPSHOT");
    expect(traceTypeLabel("TOKEN")).toBe("TOKEN");
  });
});
