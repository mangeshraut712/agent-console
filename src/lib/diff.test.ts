import { describe, it, expect } from "vitest";
import { computeDiff, estimateJsonBytes, formatPreview, LARGE_CONTEXT_BYTES } from "./diff";

describe("computeDiff", () => {
  it("returns empty diff for identical empty objects", () => {
    expect(computeDiff({}, {})).toEqual([]);
  });

  it("detects added keys", () => {
    const diff = computeDiff({}, { name: "Alice" });
    expect(diff).toHaveLength(1);
    expect(diff[0]).toMatchObject({ key: "name", type: "added", newValue: "Alice" });
  });

  it("detects removed keys", () => {
    const diff = computeDiff({ status: "active" }, {});
    expect(diff).toHaveLength(1);
    expect(diff[0]).toMatchObject({ key: "status", type: "removed", oldValue: "active" });
  });

  it("adds a constructor field on the initial snapshot", () => {
    expect(computeDiff(null, { constructor: "Widget" })).toEqual([
      { key: "constructor", type: "added", newValue: "Widget" },
    ]);
  });

  it("removes a constructor field in a top-level diff", () => {
    expect(computeDiff({ constructor: "Widget" }, {}, { shallowOnly: true })).toEqual([
      { key: "constructor", type: "removed", oldValue: "Widget" },
    ]);
  });

  it("still compares constructor values present on both snapshots", () => {
    const snapshot = { constructor: "Widget" };
    expect(computeDiff(snapshot, { ...snapshot })[0]?.type).toBe("unchanged");
    expect(computeDiff(snapshot, { constructor: "Panel" })[0]?.type).toBe("changed");
  });

  it("detects changed primitive values", () => {
    const diff = computeDiff({ count: 1 }, { count: 2 });
    expect(diff).toHaveLength(1);
    expect(diff[0]).toMatchObject({
      key: "count",
      type: "changed",
      oldValue: 1,
      newValue: 2,
    });
  });

  it("marks unchanged keys", () => {
    const diff = computeDiff({ id: "ctx_01" }, { id: "ctx_01" });
    expect(diff).toHaveLength(1);
    expect(diff[0]).toMatchObject({ key: "id", type: "unchanged" });
  });

  it("recurses into nested objects", () => {
    const oldVal = { report: { pages: 47, sections: ["revenue"] } };
    const newVal = { report: { pages: 48, sections: ["revenue", "ops"] } };
    const diff = computeDiff(oldVal, newVal);

    expect(diff).toHaveLength(1);
    expect(diff[0]?.key).toBe("report");
    expect(diff[0]?.type).toBe("changed");
    expect(diff[0]?.children?.map((c) => c.key)).toEqual(
      expect.arrayContaining(["pages", "sections"]),
    );
  });

  it("treats null/undefined old values as empty objects", () => {
    const diff = computeDiff(null, { report: "Q3" });
    expect(diff).toHaveLength(1);
    expect(diff[0]).toMatchObject({ key: "report", type: "added" });
  });

  it("sorts results: added, removed, changed, unchanged", () => {
    const diff = computeDiff(
      { keep: 1, remove: "x", change: "old" },
      { keep: 1, add: "new", change: "new" },
    );
    const types = diff.map((d) => d.type);
    expect(types.indexOf("added")).toBeLessThan(types.indexOf("removed"));
    expect(types.indexOf("removed")).toBeLessThan(types.indexOf("changed"));
    expect(types.indexOf("changed")).toBeLessThan(types.indexOf("unchanged"));
  });

  it("shallow diff compares arrays by length and still reports new keys", () => {
    const diff = computeDiff(
      { tables: [{ name: "users" }, { name: "orders" }] },
      { tables: [{ name: "users" }, { name: "invoices" }], done: true },
      { shallowOnly: true },
    );
    expect(diff.find((node) => node.key === "tables")).toMatchObject({ type: "unchanged" });
    expect(diff.find((node) => node.key === "done")).toMatchObject({ type: "added", newValue: true });
  });

  it("keeps emoji intact at standalone and nested preview limits", () => {
    const prefix = "x".repeat(79);
    expect(formatPreview(prefix + "🚀!")).toBe(`"${prefix}…"`);
    expect(formatPreview({ label: "x".repeat(23) + "🚀!" })).toBe(
      `{label: "${"x".repeat(23)}…"}`,
    );
    expect(formatPreview("abc🚀!", 5)).toBe('"abc🚀…"');
    expect(formatPreview("abc🚀", 5)).toBe('"abc🚀"');
  });

  it("previews large values without dumping them", () => {
    const huge = "x".repeat(200_000);
    expect(formatPreview({ blob: huge })).toBe(`{blob: "${"x".repeat(24)}…"}`);
    expect(formatPreview({ blob: huge })).not.toContain("x".repeat(40));
    expect(formatPreview(Array.from({ length: 20 }, (_, index) => index))).toBe("Array(20)");
  });

  it("detects array value changes", () => {
    const diff = computeDiff({ tags: ["a", "b"] }, { tags: ["a", "c"] });
    expect(diff[0]).toMatchObject({
      key: "tags",
      type: "changed",
      oldValue: ["a", "b"],
      newValue: ["a", "c"],
    });
  });
});

describe("estimateJsonBytes", () => {
  it("uses UTF-8 bytes for large snapshots with non-ASCII narrative", () => {
    const payload = { log: "संदेश🙂".repeat(6500) };
    expect(JSON.stringify(payload).length).toBeLessThan(LARGE_CONTEXT_BYTES);
    const actualBytes = Buffer.byteLength(JSON.stringify(payload), "utf8");
    expect(actualBytes).toBeGreaterThan(LARGE_CONTEXT_BYTES);
    expect(estimateJsonBytes(payload)).toBe(actualBytes);
  });

  it("preserves the ASCII count and conservative fallback", () => {
    const payload = { test: "ASCII" };
    expect(estimateJsonBytes(payload)).toBe(JSON.stringify(payload).length);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(estimateJsonBytes(cyclic)).toBe(Number.MAX_SAFE_INTEGER);
    expect(estimateJsonBytes(undefined)).toBe(Number.MAX_SAFE_INTEGER);
  });
});
