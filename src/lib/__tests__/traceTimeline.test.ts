import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TraceTimeline } from "@/components/TraceTimeline";
import type { TraceEvent } from "@/lib/types";

function token(turn: number, seq: number, stream: string, text: string): TraceEvent {
  return {
    id: `evt_seq_${turn}_${seq}`,
    type: "TOKEN",
    seq,
    timestamp: turn * 10000 + seq * 500,
    data: { stream_id: stream, text },
  };
}

function renderTrace(events: TraceEvent[]) {
  return renderToStaticMarkup(createElement(TraceTimeline, {
    events, highlightedEventId: null, onHighlightEvent: () => {},
  }));
}

describe("TraceTimeline token batches", () => {
  it("keeps the collapsed token preview well formed at the 120-unit limit", () => {
    const prefix = "x".repeat(119);
    const html = renderTrace([token(1, 1, "main", prefix), token(1, 2, "main", "🚀!")]);
    expect(html).toContain(prefix + "…");
    expect(renderTrace([token(1, 1, "main", "x".repeat(118) + "🚀!")])).toContain("🚀…");
  });

  it("keeps adjacent tokens from different streams in separate rows", () => {
    const html = renderTrace([token(1, 1, "a", "First"), token(1, 2, "b", "Second")]);
    expect(html).toContain(">First<");
    expect(html).toContain(">Second<");
  });

  it("starts a new row when a replacement turn reuses a stream ID", () => {
    const html = renderTrace([token(1, 1, "a", "Old"), token(2, 1, "a", "New")]);
    expect(html).toContain(">Old<");
    expect(html).toContain(">New<");
  });

  it("still combines consecutive tokens from one stream with their duration", () => {
    const html = renderTrace([token(1, 1, "a", "Hello"), token(1, 2, "a", " there")]);
    expect(html).toContain(">Hello there<");
    expect(html).toContain("Streamed 2 tokens (0.5s)");
  });
});
