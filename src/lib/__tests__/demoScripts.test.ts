import { describe, test, expect } from "vitest";
import { selectScript } from "../../../agent-server/src/scripts";
import { selectDemoScript, toServerMessages } from "../demoScripts";

test.each([
  ["hiển thị Q3", "report_summary"],
  ["hiển thị Q3".normalize("NFD"), "report_summary"],
  ["hí".normalize("NFD"), "default"],
  ["which ship is high", "default"],
  ["你好hi世界", "default"],
  ["👋 Hi！", "greeting"],
  ["good morning!", "greeting"],
])("demo and mock agree on %s", (prompt, expected) => {
  const selected = selectDemoScript(prompt).id;
  expect(selected).toBe(expected);
  expect(selectScript(prompt).id).toBe(selected);
});

describe("selectDemoScript", () => {
  test("matches greeting triggers", () => {
    expect(selectDemoScript("Hello there!").id).toBe("greeting");
  });

  test("matches report summary", () => {
    expect(selectDemoScript("Summarise the Q3 report").id).toBe("report_summary");
  });

  test("falls back to default", () => {
    expect(selectDemoScript("please continue").id).toBe("default");
  });

  test("does not treat hi inside another word as a greeting", () => {
    expect(selectDemoScript("which service is down").id).toBe("default");
    expect(selectDemoScript("this ship is high").id).toBe("default");
    expect(selectDemoScript("hi there").id).toBe("greeting");
  });
});

describe("toServerMessages", () => {
  test("emits a complete stream with STREAM_END", () => {
    const script = selectDemoScript("Hello there!");
    const { messages } = toServerMessages(script, "s1");
    expect(messages[0]?.type).toBe("CONTEXT_SNAPSHOT");
    expect(messages.some((m) => m.type === "TOKEN")).toBe(true);
    expect(messages.at(-1)?.type).toBe("STREAM_END");
  });

  test("pairs TOOL_CALL with TOOL_RESULT", () => {
    const script = selectDemoScript("Analyze and compare the data");
    const { messages } = toServerMessages(script, "s2");
    const calls = messages.filter((m) => m.type === "TOOL_CALL");
    const results = messages.filter((m) => m.type === "TOOL_RESULT");
    expect(calls.length).toBeGreaterThan(0);
    expect(results).toHaveLength(calls.length);
  });
});
