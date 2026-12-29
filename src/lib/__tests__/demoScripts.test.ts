import { describe, test, expect } from "vitest";
import { selectScript } from "../../../agent-server/src/scripts";
import { selectDemoScript, toServerMessages } from "../demoScripts";

describe.each([selectDemoScript, selectScript])("%s token boundaries", (select) => {
  test("does not dispatch a greeting for a word starting with hi", () => {
    const prompt = "hiển thị Q3";
    expect(select(prompt).id).toBe("report_summary");
    expect(select(prompt.normalize("NFD")).id).toBe("report_summary");
    expect(select("hí".normalize("NFD")).id).toBe("default");
    expect(select("👋 Hi！").id).toBe("greeting");
  });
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
