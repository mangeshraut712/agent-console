import type { Verdict } from "./types";

const SEVERITIES = new Set(["sev1", "sev2", "sev3"]);
const CONFIDENCE = new Set(["high", "medium", "low"]);

export function chunkText(text: string, size = 72): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > 0) {
    if (rest.length <= size) {
      parts.push(rest);
      break;
    }
    let cut = rest.lastIndexOf(" ", size);
    if (cut < 16) cut = size;
    parts.push(rest.slice(0, cut + 1));
    rest = rest.slice(cut + 1);
  }
  return parts.filter((part) => part.length > 0);
}

export function extractVerdict(content: string): { narrative: string; verdict: Verdict | null } {
  const fences = [...content.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)];
  for (let index = fences.length - 1; index >= 0; index -= 1) {
    const fence = fences[index]!;
    const verdict = verdictFromText((fence[1] ?? "").trim());
    if (!verdict) continue;
    const start = fence.index ?? 0;
    const narrative = `${content.slice(0, start)}${content.slice(start + fence[0].length)}`.trim();
    return { narrative, verdict };
  }

  const quoted = verdictFromObjects(content, outermostJsonObjects(content, true));
  // An unmatched narrative quote hides later braces from the quote-aware scan.
  // Retry without that quote state, but ignore objects that sit inside a
  // balanced pair of narrative quotes so a quoted example is still not a verdict.
  const recovered = verdictFromObjects(content, outermostJsonObjects(content, false));
  // A spaced line-start object can be accepted first while the quote after it
  // hides a later bare verdict. Keep that later verdict when fallback finds it.
  if (quoted && recovered && recovered.start > quoted.start) return recovered;
  if (quoted) return quoted;
  if (recovered) return recovered;

  return { narrative: content.trim(), verdict: null };
}

function verdictFromObjects(
  content: string,
  objects: JsonSpan[],
): { narrative: string; verdict: Verdict; start: number } | null {
  for (let index = objects.length - 1; index >= 0; index -= 1) {
    const span = objects[index]!;
    const verdict = verdictFromText(span.text);
    if (!verdict) continue;
    const narrative = `${content.slice(0, span.start)}${content.slice(span.end)}`.trim();
    return { narrative, verdict, start: span.start };
  }
  return null;
}

export function coerceVerdict(value: unknown): Verdict | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const severity = typeof row.severity === "string" ? row.severity.toLowerCase() : "";
  const confidence = typeof row.confidence === "string" ? row.confidence.toLowerCase() : "";
  const likely = stringField(row.likely_cause);
  const action = stringField(row.recommended_action);
  const summary = stringField(row.summary);
  if (!SEVERITIES.has(severity) || !CONFIDENCE.has(confidence) || !likely || !action || !summary) {
    return null;
  }
  const evidence = Array.isArray(row.evidence_ids)
    ? row.evidence_ids.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
    : [];
  return {
    severity: severity as Verdict["severity"],
    likely_cause: likely,
    evidence_ids: evidence,
    recommended_action: action,
    confidence: confidence as Verdict["confidence"],
    summary,
  };
}

function verdictFromText(text: string): Verdict | null {
  try {
    return coerceVerdict(JSON.parse(text) as unknown);
  } catch {
    return null;
  }
}

interface JsonSpan {
  start: number;
  end: number;
  text: string;
}

/**
 * Closed `{...}` spans that are not nested inside another valid JSON object.
 * A nested verdict inside a later JSON wrapper must not override a standalone
 * verdict. A narrative `{` closed by a later `}` is not JSON, so a verdict
 * inside that span is still a candidate.
 */
function outermostJsonObjects(content: string, respectQuotes: boolean): JsonSpan[] {
  const spans = balancedJsonObjects(content, respectQuotes);
  // Nesting is checked against every balanced object, including a quoted
  // wrapper. Dropping that wrapper first would promote a nested example
  // verdict to a standalone candidate.
  const outermost = spans.filter(
    (span) =>
      !spans.some(
        (other) => other.start < span.start && other.end > span.end && isJsonObject(other.text),
      ),
  );
  // The quote-aware scan already hides braces inside closed strings. Apply the
  // quoted-example filter there only for wrapped objects, so a real verdict
  // between closed phrases is kept. The fallback still uses the wider check.
  return outermost.filter((span) =>
    respectQuotes
      ? !isWrappedByNeighborQuotes(content, span) && !isSameLineQuotedExample(content, span)
      : !isQuotedExample(content, span),
  );
}

/**
 * A fallback candidate is a quoted example when neighboring quotes wrap it,
 * including quotes on adjacent lines, or when quotes on the same line sit on
 * both sides of it and those quotes pair up. A quote that closes an earlier
 * value does not hide a real verdict.
 */
function isQuotedExample(content: string, span: JsonSpan): boolean {
  if (isWrappedByNeighborQuotes(content, span)) return true;
  const lineStart = content.lastIndexOf("\n", span.start - 1) + 1;
  const lineEndIndex = content.indexOf("\n", span.end);
  const lineEnd = lineEndIndex === -1 ? content.length : lineEndIndex;
  let before = 0;
  let after = 0;
  for (let index = lineStart; index < lineEnd; index += 1) {
    if (content[index] !== '"') continue;
    if (index < span.start) before += 1;
    else if (index >= span.end) after += 1;
  }
  return before > 0 && after > 0 && (before + after) % 2 === 0;
}

function isSameLineQuotedExample(content: string, span: JsonSpan): boolean {
  let before = span.start - 1;
  while (before >= 0 && /\s/.test(content[before]!)) before -= 1;
  if (before < 0 || content[before] !== '"' || closesQuotedPhrase(content, before)) return false;
  const lineEndIndex = content.indexOf("\n", span.end);
  const lineEnd = lineEndIndex === -1 ? content.length : lineEndIndex;
  for (let index = span.end; index < lineEnd; index += 1) {
    if (content[index] === '"') return true;
  }
  return false;
}

function isWrappedByNeighborQuotes(content: string, span: JsonSpan): boolean {
  let before = span.start - 1;
  while (before >= 0 && /\s/.test(content[before]!)) before -= 1;
  let after = span.end;
  while (after < content.length && /\s/.test(content[after]!)) after += 1;
  return (
    before >= 0 &&
    content[before] === '"' &&
    content[after] === '"' &&
    !closesQuotedPhrase(content, before) &&
    !closesQuotedObject(content, before)
  );
}

/**
 * A quote that closes a quoted JSON object is not the opener of the next
 * object. Without this, a later bare verdict between that closer and a
 * trailing quote looks wrapped and is dropped.
 */
function closesQuotedObject(content: string, quoteIndex: number): boolean {
  let end = quoteIndex - 1;
  while (end >= 0 && /\s/.test(content[end]!)) end -= 1;
  if (end < 0 || content[end] !== "}") return false;
  const close = end + 1;
  for (let start = end; start >= 0; start -= 1) {
    if (content[start] !== "{") continue;
    const span = scanBalancedObject(content, start);
    if (!span || span.end !== close) continue;
    let before = span.start - 1;
    while (before >= 0 && /\s/.test(content[before]!)) before -= 1;
    if (before < 0 || content[before] !== '"') return false;
    const lineStart = content.lastIndexOf("\n", before - 1) + 1;
    return content.slice(lineStart, before).trim() === "";
  }
  return false;
}

function closesQuotedPhrase(content: string, quoteIndex: number): boolean {
  const lineStart = content.lastIndexOf("\n", quoteIndex - 1) + 1;
  let inString = lineStartsInContinuedString(content, lineStart);
  let escape = false;
  for (let index = lineStart; index < quoteIndex; index += 1) {
    const ch = content[index]!;
    if (inString) {
      if (escape) {
        escape = false;
        continue;
      }
      if (ch === "\\") {
        escape = true;
        continue;
      }
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
  }
  return inString;
}

function lineStartsInContinuedString(content: string, lineStart: number): boolean {
  let inString = false;
  let escape = false;
  for (let index = 0; index < lineStart; index += 1) {
    const ch = content[index]!;
    if (ch === "\n") {
      if (inString && !lineContinuesString(content, index + 1)) inString = false;
      escape = false;
      continue;
    }
    if (inString) {
      if (escape) {
        escape = false;
        continue;
      }
      if (ch === "\\") {
        escape = true;
        continue;
      }
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
  }
  return inString;
}

function lineContinuesString(content: string, lineStart: number): boolean {
  let cursor = lineStart;
  while (cursor < content.length && (content[cursor] === " " || content[cursor] === "\t")) cursor += 1;
  if (content[cursor] === "{") return true;
  for (let index = lineStart; index < content.length && content[index] !== "\n"; index += 1) {
    if (content[index] !== '"') continue;
    if (lineHasLaterQuote(content, index) && !closesThenNewQuote(content, index)) return false;
    if (index === lineStart && quoteOpensJsonExample(content, index)) return false;
    return index === lineStart || !/\s/.test(content[index - 1]!);
  }
  return false;
}

function closesThenNewQuote(content: string, quoteIndex: number): boolean {
  let index = quoteIndex + 1;
  while (index < content.length && (content[index] === " " || content[index] === "\t")) index += 1;
  return content[index] === '"' || content[index] === "{";
}

function quoteOpensJsonExample(content: string, quoteIndex: number): boolean {
  // A quoted example starts with the object immediately after the quote.
  // Whitespace between a line-start closer and a real verdict is not an example.
  const index = quoteIndex + 1;
  if (content[index] !== "{") return false;
  const span = scanBalancedObject(content, index);
  if (!span) return false;
  const lineEndIndex = content.indexOf("\n", span.end);
  const lineEnd = lineEndIndex === -1 ? content.length : lineEndIndex;
  for (let after = span.end; after < lineEnd; after += 1) {
    if (content[after] !== '"') continue;
    return after + 1 >= content.length || !/[A-Za-z0-9_]/.test(content[after + 1]!);
  }
  return false;
}

function lineHasLaterQuote(content: string, quoteIndex: number): boolean {
  for (let index = quoteIndex + 1; index < content.length && content[index] !== "\n"; index += 1) {
    if (content[index] === '"') return true;
  }
  return false;
}

function isJsonObject(text: string): boolean {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed);
  } catch {
    return false;
  }
}

/**
 * Balanced `{...}` spans, ignoring braces that sit inside strings.
 * Nested objects are kept so a stray unmatched `{` in the narrative cannot
 * hide a later verdict object that still closed cleanly.
 * Each `{` is scanned on its own so an unmatched narrative quote cannot
 * swallow a later object that still closed cleanly.
 * Closed narrative quotes still hide braces, including a quoted JSON example.
 */
function balancedJsonObjects(content: string, respectQuotes: boolean): JsonSpan[] {
  const spans: JsonSpan[] = [];
  for (let index = 0; index < content.length; index += 1) {
    if (content[index] !== "{") continue;
    if (respectQuotes && isInsideQuotedString(content, index)) continue;
    const span = scanBalancedObject(content, index);
    if (span) spans.push(span);
  }
  return spans;
}

function isInsideQuotedString(content: string, position: number): boolean {
  let inString = false;
  let escape = false;
  for (let index = 0; index < position; index += 1) {
    const ch = content[index]!;
    if (inString) {
      if (escape) {
        escape = false;
        continue;
      }
      if (ch === "\\") {
        escape = true;
        continue;
      }
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
  }
  return inString;
}

function scanBalancedObject(content: string, start: number): JsonSpan | null {
  let depth = 0;
  let inString = false;
  let escape = false;
  for (let index = start; index < content.length; index += 1) {
    const ch = content[index]!;
    if (inString) {
      if (escape) {
        escape = false;
        continue;
      }
      if (ch === "\\") {
        escape = true;
        continue;
      }
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{") {
      depth += 1;
      continue;
    }
    if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return { start, end: index + 1, text: content.slice(start, index + 1) };
      }
    }
  }
  return null;
}

function stringField(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}
