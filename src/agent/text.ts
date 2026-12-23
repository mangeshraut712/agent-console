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

  const objects = outermostJsonObjects(content);
  for (let index = objects.length - 1; index >= 0; index -= 1) {
    const span = objects[index]!;
    const verdict = verdictFromText(span.text);
    if (!verdict) continue;
    const narrative = `${content.slice(0, span.start)}${content.slice(span.end)}`.trim();
    return { narrative, verdict };
  }

  return { narrative: content.trim(), verdict: null };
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
function outermostJsonObjects(content: string): JsonSpan[] {
  const spans = balancedJsonObjects(content);
  return spans.filter(
    (span) =>
      !spans.some(
        (other) => other.start < span.start && other.end > span.end && isJsonObject(other.text),
      ),
  );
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
function balancedJsonObjects(content: string): JsonSpan[] {
  const spans: JsonSpan[] = [];
  for (let index = 0; index < content.length; index += 1) {
    const ch = content[index]!;
    if (ch === '"') {
      const closedEnd = closedNarrativeQuoteEnd(content, index);
      if (closedEnd !== null) index = closedEnd - 1;
      continue;
    }
    if (ch !== "{") continue;
    const span = scanBalancedObject(content, index);
    if (!span) continue;
    spans.push(span);
    // Valid JSON owns its inner quotes and braces. Invalid spans stay open so a
    // later verdict inside a narrative brace pair can still be found.
    if (isJsonObject(span.text)) index = span.end - 1;
  }
  return spans;
}

/**
 * End index (exclusive) of a closed narrative quote starting at `start`.
 * Returns null when the quote is unmatched, so a later `{...}` verdict stays
 * visible. Quoted JSON may include trailing text before the closing quote.
 * A later quote that starts a new phrase does not close an earlier unmatched quote.
 */
function closedNarrativeQuoteEnd(content: string, start: number): number | null {
  let escape = false;
  for (let index = start + 1; index < content.length; index += 1) {
    const ch = content[index]!;
    if (escape) {
      escape = false;
      continue;
    }
    if (ch === "\\") {
      escape = true;
      continue;
    }
    if (ch === '"') {
      // A closer is followed by the end of the text, whitespace, or punctuation.
      // A quote followed by a letter or digit starts a new phrase, so the
      // earlier quote was unmatched and must not hide a verdict between them.
      const next = content[index + 1];
      if (next === undefined || /[\s.,;:!?)]/.test(next)) return index + 1;
      return null;
    }
    if (ch !== "{") continue;
    const span = scanBalancedObject(content, index);
    if (span && isJsonObject(span.text)) index = span.end - 1;
  }
  return null;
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
