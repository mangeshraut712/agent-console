function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Match a keyword on token boundaries.
 * Substring matching treats "hi" as a hit inside "which" and "ship".
 */
export function matchesKeyword(haystack: string, keyword: string): boolean {
  const needle = keyword.trim().toLowerCase();
  if (!needle) return false;
  const pattern = new RegExp(String.raw`(?:^|[^\p{L}\p{M}\p{N}])${escapeRegExp(needle)}(?:[^\p{L}\p{M}\p{N}]|$)`, "u");
  return pattern.test(haystack.toLowerCase());
}
