// Shared by the WebSocket mock and the browser demo, independent of incident scoring.
export function matchesScriptTrigger(haystack: string, keyword: string): boolean {
  const needle = keyword.normalize("NFC").trim().toLowerCase();
  if (!needle) return false;
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(String.raw`(?:^|[^\p{L}\p{M}\p{N}])${escaped}(?:[^\p{L}\p{M}\p{N}]|$)`, "u").test(haystack.normalize("NFC").toLowerCase());
}
