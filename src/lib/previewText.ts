/** Keep the UTF-16 budget without cutting a surrogate pair in half. */
export function previewText(text: string, budget: number): string {
  if (text.length <= budget) return text;
  const splitsPair = (text.codePointAt(budget - 1) ?? 0) > 0xffff;
  return text.slice(0, splitsPair ? budget - 1 : budget) + "…";
}
