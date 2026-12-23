import { describe, expect, test } from "vitest";
import { chunkText, coerceVerdict, extractVerdict } from "./text";
import type { Verdict } from "./types";

const VERDICT: Verdict = {
  severity: "sev1",
  likely_cause: "The upstream certificate expired.",
  evidence_ids: ["ev-idp-cert"],
  recommended_action: "Trust the new Harbor ID chain and retry token requests.",
  confidence: "high",
  summary: "Login 500s are an expired upstream certificate.",
};

describe("verdict text", () => {
  test("chunkText keeps the full text and splits long input", () => {
    expect(chunkText("short note")).toEqual(["short note"]);
    expect(chunkText("")).toEqual([]);
    const source = "alpha beta gamma delta epsilon zeta eta theta iota";
    const chunks = chunkText(source, 16);
    expect(chunks.join("")).toBe(source);
    expect(chunks.length).toBeGreaterThan(1);
  });

  test("extracts a fenced verdict and a trailing JSON object", () => {
    const fenced = extractVerdict(`The certificate expired.\n\`\`\`json\n${JSON.stringify(VERDICT)}\n\`\`\``);
    expect(fenced.verdict).toEqual(VERDICT);
    expect(fenced.narrative).toBe("The certificate expired.");

    const bare = extractVerdict(`Operator note ${JSON.stringify({ ...VERDICT, evidence_ids: ["ev-idp-cert", " ", 3] })}`);
    expect(bare.verdict?.evidence_ids).toEqual(["ev-idp-cert"]);
    expect(bare.narrative).toContain("Operator note");
  });

  test("reads a nested verdict object and skips an earlier non-verdict fence", () => {
    const nested = extractVerdict(
      `Cause is upstream.\n${JSON.stringify({ ...VERDICT, notes: { source: "runbook", braces: "{}" } })}`,
    );
    expect(nested.verdict).toEqual(VERDICT);
    expect(nested.narrative).toContain("Cause is upstream.");
    expect(nested.narrative).not.toContain("likely_cause");

    const fenced = extractVerdict(
      `Intro\n\`\`\`\nnot json\n\`\`\`\nLater.\n\`\`\`json\n${JSON.stringify(VERDICT)}\n\`\`\``,
    );
    expect(fenced.verdict).toEqual(VERDICT);
    expect(fenced.narrative).toContain("Intro");
    expect(fenced.narrative).toContain("Later.");
  });

  test("keeps the narrative when the verdict is missing, invalid, or incomplete", () => {
    expect(extractVerdict("No JSON here.").verdict).toBeNull();
    expect(extractVerdict("prefix {not json}").verdict).toBeNull();
    expect(extractVerdict("prefix {not json}").narrative).toBe("prefix {not json}");

    const incomplete = extractVerdict(JSON.stringify({ ...VERDICT, severity: "sev9", summary: "" }));
    expect(incomplete.verdict).toBeNull();
    expect(coerceVerdict(null)).toBeNull();
    expect(coerceVerdict([])).toBeNull();
    expect(coerceVerdict({ ...VERDICT, confidence: "certain" })).toBeNull();
    expect(coerceVerdict({ ...VERDICT, recommended_action: "   " })).toBeNull();
  });

  test("still extracts a trailing verdict after an unmatched opening brace", () => {
    const extracted = extractVerdict(`The payload looked like {broken\n${JSON.stringify(VERDICT)}`);
    expect(extracted.verdict).toEqual(VERDICT);
    expect(extracted.narrative).toBe("The payload looked like {broken");
  });

  test("still extracts a verdict when an unmatched brace sits in the narrative", () => {
    const extracted = extractVerdict(`See {service for context.\nOperator note ${JSON.stringify(VERDICT)}`);
    expect(extracted.verdict).toEqual(VERDICT);
    expect(extracted.narrative).toContain("See {service for context.");
    expect(extracted.narrative).toContain("Operator note");
    expect(extracted.narrative).not.toContain("likely_cause");
  });

  test("ignores braces inside quoted strings and unmatched closing braces", () => {
    const quoted = extractVerdict(`The log said "open { now".\n${JSON.stringify(VERDICT)}`);
    expect(quoted.verdict).toEqual(VERDICT);
    expect(quoted.narrative).toBe('The log said "open { now".');

    const strayClose = extractVerdict(`prefix } leftover\n${JSON.stringify(VERDICT)}`);
    expect(strayClose.verdict).toEqual(VERDICT);
    expect(strayClose.narrative).toBe("prefix } leftover");
  });

  test("still extracts a trailing verdict after an unmatched narrative quote", () => {
    const extracted = extractVerdict(`The log said "timeout acquiring connection\n${JSON.stringify(VERDICT)}`);
    expect(extracted.verdict).toEqual(VERDICT);
    expect(extracted.narrative).toBe('The log said "timeout acquiring connection');
  });

  test("does not accept a quoted example verdict as the investigation verdict", () => {
    const extracted = extractVerdict(`The format is "${JSON.stringify(VERDICT)}"`);
    expect(extracted.verdict).toBeNull();
    expect(extracted.narrative).toContain("The format is");
    expect(extracted.narrative).toContain("likely_cause");
  });

  test("does not accept a quoted example whose quotes sit on neighboring lines", () => {
    const compact = extractVerdict(`The format is "\n${JSON.stringify(VERDICT)}\n"`);
    expect(compact.verdict).toBeNull();
    expect(compact.narrative).toContain("The format is");

    const pretty = extractVerdict(`The format is "\n${JSON.stringify(VERDICT, null, 2)}\n"`);
    expect(pretty.verdict).toBeNull();
    expect(pretty.narrative).toContain("The format is");
  });

  test("does not accept a nested verdict from a quoted JSON wrapper", () => {
    const nested = {
      ...VERDICT,
      likely_cause: "nested example cause",
      summary: "Nested example summary.",
    };
    const wrapper = JSON.stringify({ note: "see", example: nested }, null, 2);
    const extracted = extractVerdict(`The format is "\n${wrapper}\n"`);
    expect(extracted.verdict).toBeNull();
    expect(extracted.narrative).toContain("nested example cause");
  });

  test("does not accept a quoted example after a multiline quoted phrase closes", () => {
    const sameLine = extractVerdict(`The note said "hello\nthere" "${JSON.stringify(VERDICT)}"`);
    expect(sameLine.verdict).toBeNull();
    expect(sameLine.narrative).toContain('The note said "hello');
    expect(sameLine.narrative).toContain("likely_cause");

    const nextLine = extractVerdict(
      `The note said "hello\nthere"\nformat"\n${JSON.stringify(VERDICT)}\n"`,
    );
    expect(nextLine.verdict).toBeNull();
    expect(nextLine.narrative).toContain('The note said "hello');

    const continued = extractVerdict(`He said "hello\nthere"\n${JSON.stringify(VERDICT)}\n"`);
    expect(continued.verdict).toEqual(VERDICT);
    expect(continued.narrative).toContain('He said "hello');
    expect(continued.narrative).not.toContain("likely_cause");
  });

  test("still extracts a compact verdict between closed quoted phrases", () => {
    const extracted = extractVerdict(`"open" ${JSON.stringify(VERDICT)} "done"`);
    expect(extracted.verdict).toEqual(VERDICT);
    expect(extracted.narrative).toContain('"open"');
    expect(extracted.narrative).toContain('"done"');
    expect(extracted.narrative).not.toContain("likely_cause");
  });

  test("does not accept a line-start quoted example after an unmatched quote", () => {
    const example = {
      ...VERDICT,
      likely_cause: "quoted example cause",
      summary: "Quoted example summary.",
    };
    const extracted = extractVerdict(
      `${JSON.stringify(VERDICT)}\nThe log said "timeout\n"${JSON.stringify(example)} see notes"`,
    );
    expect(extracted.verdict).toEqual(VERDICT);
    expect(extracted.narrative).toContain("quoted example cause");
  });

  test("still extracts a verdict after a continued quote closes at the start of a line", () => {
    const extracted = extractVerdict(`He said "hello\n" ${JSON.stringify(VERDICT)} "done"`);
    expect(extracted.verdict).toEqual(VERDICT);
    expect(extracted.narrative).toContain('He said "hello');
    expect(extracted.narrative).toContain('"done"');
    expect(extracted.narrative).not.toContain("likely_cause");
  });

  test("still extracts a verdict after a line-start closer when a stray quote follows", () => {
    const extracted = extractVerdict(`He said "hello\n" ${JSON.stringify(VERDICT)} "`);
    expect(extracted.verdict).toEqual(VERDICT);
    expect(extracted.narrative).toContain('He said "hello');
    expect(extracted.narrative).not.toContain("likely_cause");
  });

  test("still extracts a later bare verdict after a spaced quoted object", () => {
    const example = {
      ...VERDICT,
      likely_cause: "quoted example cause",
      summary: "Quoted example summary.",
    };
    const extracted = extractVerdict(
      `The log said "timeout\n" ${JSON.stringify(example)} "\n${JSON.stringify(VERDICT)}`,
    );
    expect(extracted.verdict).toEqual(VERDICT);
    expect(extracted.narrative).toContain("quoted example cause");
    expect(extracted.narrative).not.toContain("The upstream certificate expired.");
  });

  test("does not let a later quoted example replace an earlier real verdict", () => {
    const example = {
      ...VERDICT,
      likely_cause: "quoted example cause",
      summary: "Quoted example summary.",
    };
    const extracted = extractVerdict(
      `He said "hello\n" ${JSON.stringify(VERDICT)}\n"\n${JSON.stringify(example)}\n"`,
    );
    expect(extracted.verdict).toEqual(VERDICT);
    expect(extracted.narrative).toContain("quoted example cause");
    expect(extracted.narrative).not.toContain("The upstream certificate expired.");
  });

  test("does not accept a quoted example after a line-start quoted object", () => {
    const example = {
      ...VERDICT,
      likely_cause: "quoted example cause",
      summary: "Quoted example summary.",
    };
    const extracted = extractVerdict(
      `The log said "timeout\n" {"note":"x"} "\n${JSON.stringify(example)}\n"`,
    );
    expect(extracted.verdict).toBeNull();
    expect(extracted.narrative).toContain("quoted example cause");
  });

  test("still extracts a verdict after a closer when a stray quote follows", () => {
    const extracted = extractVerdict(
      `The log said "timeout\nstatus"open"\n${JSON.stringify(VERDICT)}\n"`,
    );
    expect(extracted.verdict).toEqual(VERDICT);
    expect(extracted.narrative).toContain('status"open"');
    expect(extracted.narrative).not.toContain("likely_cause");
  });

  test("still extracts a verdict after a word-adjacent closed value and a later quote", () => {
    const extracted = extractVerdict(
      `The log said "timeout\nstatus"open"\n${JSON.stringify(VERDICT)}\n"done"`,
    );
    expect(extracted.verdict).toEqual(VERDICT);
    expect(extracted.narrative).toContain('status"open"');
    expect(extracted.narrative).toContain('"done"');
    expect(extracted.narrative).not.toContain("likely_cause");
  });

  test("does not accept a quoted example whose wrapping quotes touch a word", () => {
    expect(extractVerdict(`format"\n${JSON.stringify(VERDICT)}\n"`).verdict).toBeNull();
    expect(extractVerdict(`"\n${JSON.stringify(VERDICT)}\n"example`).verdict).toBeNull();
    expect(extractVerdict(`format"\n${JSON.stringify(VERDICT, null, 2)}\n"example`).verdict).toBeNull();
  });

  test("still extracts a verdict between a quoted value and a later quoted phrase", () => {
    const extracted = extractVerdict(
      `The log said "timeout\nstatus "open"\n${JSON.stringify(VERDICT)}\n"done"`,
    );
    expect(extracted.verdict).toEqual(VERDICT);
    expect(extracted.narrative).toContain('The log said "timeout');
    expect(extracted.narrative).toContain('status "open"');
    expect(extracted.narrative).toContain('"done"');
    expect(extracted.narrative).not.toContain("likely_cause");
  });

  test("keeps a real verdict when a quoted example verdict follows it", () => {
    const example = {
      ...VERDICT,
      likely_cause: "quoted example cause",
      summary: "Quoted example summary.",
    };
    const extracted = extractVerdict(
      `${JSON.stringify(VERDICT)}\nThe runbook example is "${JSON.stringify(example)}".`,
    );
    expect(extracted.verdict).toEqual(VERDICT);
    expect(extracted.narrative).toContain("The runbook example is");
    expect(extracted.narrative).toContain("quoted example cause");
  });

  test("does not accept an inline quoted example after an unmatched quote", () => {
    const example = {
      ...VERDICT,
      likely_cause: "quoted example cause",
      summary: "Quoted example summary.",
    };
    const extracted = extractVerdict(
      `${JSON.stringify(VERDICT)}\nThe log said "timeout\nThe format is "${JSON.stringify(example)} see notes"`,
    );
    expect(extracted.verdict).toEqual(VERDICT);
    expect(extracted.narrative).toContain("quoted example cause");
  });

  test("does not accept a quoted example verdict that has trailing text", () => {
    const extracted = extractVerdict(`The format is "${JSON.stringify(VERDICT)} see notes"`);
    expect(extracted.verdict).toBeNull();
    expect(extracted.narrative).toContain("see notes");
  });

  test("keeps a later quoted example hidden after a closed quote that contains a brace", () => {
    const example = {
      ...VERDICT,
      likely_cause: "quoted example cause",
      summary: "Quoted example summary.",
    };
    const extracted = extractVerdict(
      `The log said "open { now".\nThe example is "${JSON.stringify(example)}".`,
    );
    expect(extracted.verdict).toBeNull();
    expect(extracted.narrative).toContain('The log said "open { now".');
  });

  test("still extracts a bare verdict that is followed by a quote", () => {
    const extracted = extractVerdict(`${JSON.stringify(VERDICT)}"`);
    expect(extracted.verdict).toEqual(VERDICT);
  });

  test("still extracts a verdict between an unmatched quote and a later quoted phrase", () => {
    const extracted = extractVerdict(`He said "hello\n${JSON.stringify(VERDICT)}\nThen "done"`);
    expect(extracted.verdict).toEqual(VERDICT);
    expect(extracted.narrative).toContain('He said "hello');
    expect(extracted.narrative).toContain('Then "done"');
    expect(extracted.narrative).not.toContain("likely_cause");
  });

  test("still extracts a verdict when unmatched quotes surround it on other lines", () => {
    const extracted = extractVerdict(
      `He said "hello\n${JSON.stringify(VERDICT)}\nThen "done" and "more`,
    );
    expect(extracted.verdict).toEqual(VERDICT);
    expect(extracted.narrative).toContain('He said "hello');
    expect(extracted.narrative).not.toContain("likely_cause");
  });

  test("still extracts a verdict when a later quoted phrase starts with punctuation", () => {
    const extracted = extractVerdict(`He said "hello\n${JSON.stringify(VERDICT)}\nCheck ".env"`);
    expect(extracted.verdict).toEqual(VERDICT);
    expect(extracted.narrative).toContain('Check ".env"');
  });

  test("does not accept a quoted example verdict followed by punctuation or a letter", () => {
    expect(extractVerdict(`The format is "${JSON.stringify(VERDICT)}"(example)`).verdict).toBeNull();
    expect(extractVerdict(`The format is "${JSON.stringify(VERDICT)}"example`).verdict).toBeNull();
  });

  test("keeps a real verdict when a quoted example is followed by punctuation", () => {
    const example = {
      ...VERDICT,
      likely_cause: "quoted example cause",
      summary: "Quoted example summary.",
    };
    const extracted = extractVerdict(
      `${JSON.stringify(VERDICT)}\nExample: "${JSON.stringify(example)}"(see notes)`,
    );
    expect(extracted.verdict).toEqual(VERDICT);
    expect(extracted.narrative).toContain("quoted example cause");
  });

  test("still extracts a verdict when an unmatched quote sits on the same line", () => {
    const extracted = extractVerdict(`The log said "timeout ${JSON.stringify(VERDICT)}`);
    expect(extracted.verdict).toEqual(VERDICT);
    expect(extracted.narrative).toContain('The log said "timeout');
    expect(extracted.narrative).not.toContain("likely_cause");
  });

  test("extracts a verdict that closed before a later unmatched opening brace", () => {
    const extracted = extractVerdict(`${JSON.stringify(VERDICT)}\nleftover {`);
    expect(extracted.verdict).toEqual(VERDICT);
    expect(extracted.narrative).toBe("leftover {");
  });

  test("prefers the last valid verdict object when several JSON objects appear", () => {
    const earlier = { ...VERDICT, summary: "Earlier incomplete summary.", likely_cause: "stale cause text" };
    const extracted = extractVerdict(`${JSON.stringify(earlier)}\nthen\n${JSON.stringify(VERDICT)}`);
    expect(extracted.verdict).toEqual(VERDICT);
    expect(extracted.narrative).toContain("then");
    expect(extracted.narrative).toContain("Earlier incomplete summary.");
  });

  test("does not let a nested verdict inside a later object override a standalone verdict", () => {
    const nested = {
      ...VERDICT,
      likely_cause: "nested example cause",
      summary: "Nested example summary.",
    };
    const extracted = extractVerdict(
      `${JSON.stringify(VERDICT)}\nexample wrapper ${JSON.stringify({ note: "see", example: nested })}`,
    );
    expect(extracted.verdict).toEqual(VERDICT);
    expect(extracted.narrative).toContain("example wrapper");
    expect(extracted.narrative).toContain("nested example cause");
  });

  test("still extracts a verdict after an unmatched brace even when a later wrapper follows", () => {
    const extracted = extractVerdict(
      `The payload looked like {broken\n${JSON.stringify(VERDICT)}\n${JSON.stringify({ note: "after" })}`,
    );
    expect(extracted.verdict).toEqual(VERDICT);
    expect(extracted.narrative).toContain("The payload looked like {broken");
    expect(extracted.narrative).toContain("after");
  });

  test("still extracts a verdict enclosed by a later non-JSON closing brace", () => {
    const extracted = extractVerdict(`prefix { oops\n${JSON.stringify(VERDICT)}\nsuffix }`);
    expect(extracted.verdict).toEqual(VERDICT);
    expect(extracted.narrative).toContain("prefix { oops");
    expect(extracted.narrative).toContain("suffix }");
    expect(extracted.narrative).not.toContain("likely_cause");
  });

  test("prefers a later verdict enclosed by a non-JSON brace pair over an earlier verdict", () => {
    const earlier = { ...VERDICT, likely_cause: "stale cause text", summary: "Earlier summary." };
    const extracted = extractVerdict(
      `${JSON.stringify(earlier)}\nprefix { oops\n${JSON.stringify(VERDICT)}\nsuffix }`,
    );
    expect(extracted.verdict).toEqual(VERDICT);
    expect(extracted.narrative).toContain("stale cause text");
    expect(extracted.narrative).toContain("prefix { oops");
  });
});
