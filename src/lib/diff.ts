import { previewText } from "./previewText";

// ─────────────────────────────────────────────────────────────
// JSON diff engine for context snapshot comparison
//
// Computes a diff between two arbitrary JSON values (usually
// Record<string, unknown>). Returns a tree-structured diff that
// the ContextInspector component can render with visual highlights.
//
// This is a shallow-first diff: it identifies added, removed,
// and changed keys at each level, recursing into nested objects
// but treating arrays as atomic (showing additions/removals by
// index).
// ─────────────────────────────────────────────────────────────

export type DiffType = "added" | "removed" | "changed" | "unchanged";

export interface DiffNode {
  key: string;
  type: DiffType;
  oldValue?: unknown;
  newValue?: unknown;
  children?: DiffNode[];
}

/**
 * Compute a diff between two JSON values.
 * Returns an array of DiffNode entries for the top-level keys.
 * If both values are objects, it recurses. Arrays are compared
 * element-by-element by index.
 */
export function computeDiff(
  oldVal: Record<string, unknown> | null | undefined,
  newVal: Record<string, unknown> | null | undefined,
  options?: { shallowOnly?: boolean },
): DiffNode[] {
  const oldObj = oldVal ?? {};
  const newObj = newVal ?? {};
  const allKeys = new Set([...Object.keys(oldObj), ...Object.keys(newObj)]);
  const result: DiffNode[] = [];
  const shallowOnly = options?.shallowOnly ?? false;

  for (const key of allKeys) {
    const oldV = oldObj[key];
    const newV = newObj[key];

    if (!Object.hasOwn(oldObj, key)) {
      result.push({ key, type: "added", newValue: newV });
    } else if (!Object.hasOwn(newObj, key)) {
      result.push({ key, type: "removed", oldValue: oldV });
    } else if (!(shallowOnly ? shallowValueEqual(oldV, newV) : deepEqual(oldV, newV))) {
      if (!shallowOnly && isObject(oldV) && isObject(newV)) {
        const children = computeDiff(
          oldV as Record<string, unknown>,
          newV as Record<string, unknown>,
          options,
        );
        if (children.length > 0) {
          result.push({ key, type: "changed", children });
        } else {
          result.push({ key, type: "unchanged", oldValue: oldV, newValue: newV });
        }
      } else {
        result.push({ key, type: "changed", oldValue: oldV, newValue: newV });
      }
    } else {
      result.push({ key, type: "unchanged", oldValue: oldV, newValue: newV });
    }
  }

  // Sort: added first, then removed, then changed, then unchanged
  const order: Record<DiffType, number> = {
    added: 0,
    removed: 1,
    changed: 2,
    unchanged: 3,
  };
  result.sort((a, b) => (order[a.type] ?? 9) - (order[b.type] ?? 9));

  return result;
}

/**
 * Deep equality check for arbitrary JSON-serializable values.
 * Handles primitives, objects, and arrays.
 */
function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null) return a === b;
  if (typeof a !== typeof b) return false;

  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }

  if (isObject(a) && isObject(b)) {
    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);
    if (aKeys.length !== bKeys.length) return false;
    for (const key of aKeys) {
      if (!Object.hasOwn(b, key)) return false;
      if (!deepEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key])) return false;
    }
    return true;
  }

  return a === b;
}

function isObject(val: unknown): val is object {
  return val !== null && typeof val === "object" && !Array.isArray(val);
}

/**
 * Equality for the collapsed large-snapshot view.
 * Arrays are compared by length and small objects one level deep, so a 550KB
 * schema does not get a full structural walk on the main thread.
 */
function shallowValueEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return a === b;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length;
  }
  const aRecord = a as Record<string, unknown>;
  const bRecord = b as Record<string, unknown>;
  const aKeys = Object.keys(aRecord);
  const bKeys = Object.keys(bRecord);
  if (aKeys.length !== bKeys.length) return false;
  if (aKeys.length > 8) {
    return aKeys.every((key) => Object.prototype.hasOwnProperty.call(bRecord, key));
  }
  for (const key of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(bRecord, key)) return false;
    if (!shallowValueEqual(aRecord[key], bRecord[key])) return false;
  }
  return true;
}

/** Short preview that does not serialize large strings, arrays, or objects. */
export function formatPreview(val: unknown, budget = 80): string {
  if (val === null) return "null";
  if (val === undefined) return "undefined";
  if (typeof val === "string") {
    return `"${previewText(val, budget)}"`;
  }
  if (typeof val === "number" || typeof val === "boolean" || typeof val === "bigint") return String(val);
  if (Array.isArray(val)) {
    if (val.length > 8) return `Array(${val.length})`;
    return `[${val.map((item) => formatPreview(item, 24)).join(", ")}]`;
  }
  if (typeof val === "object") {
    const record = val as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.length > 6) return `{${keys.length} keys}`;
    const parts: string[] = [];
    let size = 2;
    for (const key of keys) {
      const preview = formatPreview(record[key], 24);
      size += key.length + preview.length + 4;
      if (size > 120) return `{${keys.length} keys}`;
      parts.push(`${key}: ${preview}`);
    }
    return `{${parts.join(", ")}}`;
  }
  return String(val);
}

/** Payloads above this size use top-level diff only until a node is expanded. */
export const LARGE_CONTEXT_BYTES = 100_000;

export function estimateJsonBytes(val: unknown): number {
  try {
    const json = JSON.stringify(val);
    return json === undefined ? Number.MAX_SAFE_INTEGER : new TextEncoder().encode(json).byteLength;
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
}