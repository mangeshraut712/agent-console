const SECRET_PATTERNS: readonly RegExp[] = [
  /bearer\s+(?!(?:password|passwd)\s*[:=])[a-z0-9._~+\/=-]{6,}/gi,
  /\bbasic\s+(?!(?:password|passwd)\s*[:=])[A-Za-z0-9+/=]{6,}/gi,
  /\b(?:sk|tvly)-[a-z0-9_-]{6,}\b/gi,
  /\b(?:api[_-]?key|access[_-]?token|secret)\b\s*[:=]\s*\S+/gi,
  /\bxox[baprs]-[a-z0-9-]{8,}\b/gi,
  /\b(?:sk|rk|pk)_(?:live|test)_[a-z0-9]+\b/gi,
  /\bwhsec_[a-z0-9]+\b/gi,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
];

const PASSWORD_KEY = /\b(?:password|passwd)\b/gi;

function skipWhitespace(value: string, index: number): number {
  let i = index;
  while (i < value.length && /\s/.test(value[i]!)) i += 1;
  return i;
}

function consumeQuoted(value: string, start: number, quote: '"' | "'"): number | null {
  let i = start + 1;
  let firstClose: number | null = null;
  while (i < value.length) {
    if (value[i] === "\\") {
      i += i + 1 < value.length ? 2 : 1;
      continue;
    }
    if (value[i] === quote) {
      if (firstClose === null) firstClose = i + 1;
      const next = value[i + 1];
      // An unescaped inner quote can sit inside a poorly quoted password: "foo"bar"
      if (next !== undefined && /[A-Za-z0-9]/.test(next)) {
        i += 1;
        continue;
      }
      return i + 1;
    }
    i += 1;
  }
  return firstClose;
}

function consumeEscapedQuoted(
  value: string,
  start: number,
  quote: '"' | "'",
  allowInnerQuotes: boolean,
): number | null {
  let i = start + 2;
  let firstClose: number | null = null;
  while (i < value.length) {
    // JSON encodes an escaped quote inside the password as \\\".
    if (value[i] === "\\" && value[i + 1] === "\\" && value[i + 2] === "\\" && value[i + 3] === quote) {
      i += 4;
      continue;
    }
    if (value[i] === "\\" && i + 1 < value.length) {
      if (value[i + 1] === quote) {
        if (!allowInnerQuotes) return i + 2;
        if (firstClose === null) firstClose = i + 2;
        const next = value[i + 2];
        if (next !== undefined && /[A-Za-z0-9]/.test(next)) {
          i += 2;
          continue;
        }
        return i + 2;
      }
      i += 2;
      continue;
    }
    i += 1;
  }
  return firstClose;
}

function consumeBareValue(value: string, start: number): number {
  let i = start;
  while (i < value.length && !/\s/.test(value[i]!)) i += 1;
  return i;
}

function consumePasswordValue(value: string, start: number, allowInnerQuotes: boolean): number {
  if (value.startsWith('\\"', start)) {
    return consumeEscapedQuoted(value, start, '"', allowInnerQuotes) ?? consumeBareValue(value, start);
  }
  if (value.startsWith("\\'", start)) {
    return consumeEscapedQuoted(value, start, "'", allowInnerQuotes) ?? consumeBareValue(value, start);
  }
  if (value[start] === '"') {
    return consumeQuoted(value, start, '"') ?? consumeBareValue(value, start);
  }
  if (value[start] === "'") {
    return consumeQuoted(value, start, "'") ?? consumeBareValue(value, start);
  }
  return consumeBareValue(value, start);
}

function redactPasswordAssignments(value: string, allowInnerQuotes: boolean): string {
  let result = "";
  let lastIndex = 0;
  PASSWORD_KEY.lastIndex = 0;
  let match = PASSWORD_KEY.exec(value);
  while (match) {
    const keyStart = match.index;
    let i = skipWhitespace(value, keyStart + match[0].length);
    const separator = value[i];
    if (separator !== "=" && separator !== ":") {
      match = PASSWORD_KEY.exec(value);
      continue;
    }
    i = skipWhitespace(value, i + 1);
    const valueEnd = consumePasswordValue(value, i, allowInnerQuotes);
    if (valueEnd <= i) {
      match = PASSWORD_KEY.exec(value);
      continue;
    }
    result += `${value.slice(lastIndex, keyStart)}[redacted]`;
    lastIndex = valueEnd;
    PASSWORD_KEY.lastIndex = valueEnd;
    match = PASSWORD_KEY.exec(value);
  }
  return result + value.slice(lastIndex);
}

function redactPlain(value: string, allowInnerQuotes = false): string {
  let redacted = value;
  for (const pattern of SECRET_PATTERNS) {
    redacted = redacted.replace(pattern, "[redacted]");
  }
  return redactPasswordAssignments(redacted, allowInnerQuotes);
}

function redactJsonValue(value: unknown): unknown {
  if (typeof value === "string") return redactPlain(value);
  if (Array.isArray(value)) return value.map(redactJsonValue);
  if (value !== null && typeof value === "object") {
    const redacted: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      redacted[key] = redactJsonValue(entry);
    }
    return redacted;
  }
  return value;
}

/** Strip credential-shaped fragments before an upstream body is shown or logged. */
export function redactSecrets(value: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(value);
      if (parsed !== null && typeof parsed === "object") {
        return JSON.stringify(redactJsonValue(parsed));
      }
    } catch {
      // Truncated JSON can still contain escaped password tails.
      return redactPlain(value, true);
    }
  }
  return redactPlain(value);
}
