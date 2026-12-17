import { describe, expect, it } from "vitest";
import { ChaosEngine, generateChaosConfig } from "../../agent-server/src/chaos";
import type { ChaosConfig, ServerMessage } from "../../agent-server/src/types";

function calm(overrides: Partial<ChaosConfig> = {}): ChaosConfig {
  return {
    dropAfterMessages: null,
    reorderProbability: 0,
    duplicateProbability: 0,
    latencySpikeProbability: 0,
    latencySpikeMs: [0, 0],
    corruptPingProbability: 0,
    ...overrides,
  };
}

function msg(seq: number): ServerMessage {
  return { type: "TOKEN", seq } as unknown as ServerMessage;
}

const seqs = (list: ServerMessage[]) =>
  list.map((m) => (m as unknown as { seq: number }).seq).sort((a, b) => a - b);

describe("ChaosEngine.process", () => {
  it("passes messages straight through with no chaos", () => {
    const engine = new ChaosEngine(calm());
    expect(engine.process(msg(1))).toEqual({ messages: [msg(1)], delayMs: 0 });
    expect(engine.process(msg(2))).toEqual({ messages: [msg(2)], delayMs: 0 });
  });

  it("holds reordered messages until the buffer of four is full", () => {
    const engine = new ChaosEngine(calm({ reorderProbability: 1 }));
    for (const seq of [1, 2, 3]) {
      expect(engine.process(msg(seq))).toEqual({ messages: [], delayMs: 0 });
    }
    const released = engine.process(msg(4));
    expect(seqs(released.messages)).toEqual([1, 2, 3, 4]);
    expect(engine.flush()).toEqual([]);
  });

  it("flushes a partial buffer together with the next non-reordered message", () => {
    const config = calm({ reorderProbability: 1 });
    const engine = new ChaosEngine(config);
    engine.process(msg(1));
    engine.process(msg(2));
    config.reorderProbability = 0;
    const out = engine.process(msg(3));
    expect(seqs(out.messages)).toEqual([1, 2, 3]);
    expect(engine.flush()).toEqual([]);
  });

  it("duplicates every message when duplication is certain", () => {
    const engine = new ChaosEngine(calm({ duplicateProbability: 1 }));
    expect(engine.process(msg(7)).messages).toEqual([msg(7), msg(7)]);
  });

  it("adds a latency spike within the configured range", () => {
    const fixed = new ChaosEngine(calm({ latencySpikeProbability: 1, latencySpikeMs: [250, 250] }));
    expect(fixed.process(msg(1)).delayMs).toBe(250);

    const ranged = new ChaosEngine(calm({ latencySpikeProbability: 1, latencySpikeMs: [100, 200] }));
    for (let i = 0; i < 20; i++) {
      const { delayMs } = ranged.process(msg(i));
      expect(delayMs).toBeGreaterThanOrEqual(100);
      expect(delayMs).toBeLessThan(200);
    }
  });
});

describe("ChaosEngine.flush", () => {
  it("returns held messages once and empties the buffer", () => {
    const engine = new ChaosEngine(calm({ reorderProbability: 1 }));
    engine.process(msg(1));
    engine.process(msg(2));
    expect(seqs(engine.flush())).toEqual([1, 2]);
    expect(engine.flush()).toEqual([]);
  });

  it("reset drops held messages", () => {
    const engine = new ChaosEngine(calm({ reorderProbability: 1 }));
    engine.process(msg(1));
    engine.reset();
    expect(engine.flush()).toEqual([]);
  });
});

describe("ChaosEngine drop and ping checks", () => {
  it("never drops when dropAfterMessages is null", () => {
    const engine = new ChaosEngine(calm());
    for (let i = 0; i < 50; i++) engine.process(msg(i));
    expect(engine.shouldDropConnection()).toBe(false);
  });

  it("drops once the message budget is reached, counting held messages, until reset", () => {
    const engine = new ChaosEngine(calm({ dropAfterMessages: 2, reorderProbability: 1 }));
    expect(engine.shouldDropConnection()).toBe(false);
    engine.process(msg(1));
    expect(engine.shouldDropConnection()).toBe(false);
    engine.process(msg(2));
    expect(engine.shouldDropConnection()).toBe(true);
    engine.reset();
    expect(engine.shouldDropConnection()).toBe(false);
  });

  it("corrupts pings according to the configured probability", () => {
    expect(new ChaosEngine(calm({ corruptPingProbability: 0 })).shouldCorruptPing()).toBe(false);
    expect(new ChaosEngine(calm({ corruptPingProbability: 1 })).shouldCorruptPing()).toBe(true);
  });
});

describe("generateChaosConfig", () => {
  it("keeps every parameter inside its documented range", () => {
    let sawDrop = false;
    let sawNoDrop = false;
    for (let i = 0; i < 300; i++) {
      const c = generateChaosConfig();
      if (c.dropAfterMessages === null) {
        sawNoDrop = true;
      } else {
        sawDrop = true;
        expect(Number.isInteger(c.dropAfterMessages)).toBe(true);
        expect(c.dropAfterMessages).toBeGreaterThanOrEqual(15);
        expect(c.dropAfterMessages).toBeLessThan(45);
      }
      expect(c.reorderProbability).toBeGreaterThanOrEqual(0.15);
      expect(c.reorderProbability).toBeLessThan(0.35);
      expect(c.duplicateProbability).toBeGreaterThanOrEqual(0.05);
      expect(c.duplicateProbability).toBeLessThan(0.15);
      expect(c.latencySpikeProbability).toBeGreaterThanOrEqual(0.05);
      expect(c.latencySpikeProbability).toBeLessThan(0.13);
      expect(c.latencySpikeMs[0]).toBe(2000);
      expect(c.latencySpikeMs[1]).toBeGreaterThanOrEqual(6000);
      expect(c.latencySpikeMs[1]).toBeLessThan(8000);
      expect(c.corruptPingProbability).toBeGreaterThanOrEqual(0.15);
      expect(c.corruptPingProbability).toBeLessThan(0.25);
    }
    expect(sawDrop && sawNoDrop).toBe(true);
  });
});
