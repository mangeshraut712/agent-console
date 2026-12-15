import { describe, expect, test, vi } from "vitest";
import { fetchWithTimeout, UpstreamTimeoutError } from "./fetchTimeout";
import { createSarvamCompletion } from "./sarvam";

describe("fetchWithTimeout", () => {
  test.each([204, 205, 304])("preserves a null body for status %i", async (status) => {
    const result = await fetchWithTimeout(
      async () => new Response(null, { status }), "https://example.com/v1", {}, 500,
    );
    expect(result.status).toBe(status);
    expect(result.body).toBeNull();
  });

  test("turns a hung fetch into a timeout error", async () => {
    const fetchImpl: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const error = new Error("aborted");
          error.name = "AbortError";
          reject(error);
        });
      });
    await expect(fetchWithTimeout(fetchImpl, "https://example.com/v1", { method: "POST" }, 20)).rejects.toBeInstanceOf(
      UpstreamTimeoutError,
    );
  });

  test("times out when headers arrive but the body stalls", async () => {
    const fetchImpl: typeof fetch = async () =>
      new Response(new ReadableStream<Uint8Array>({ pull: () => new Promise(() => {}) }), { status: 200 });
    const response = fetchWithTimeout(fetchImpl, "https://example.com/v1", { method: "POST" }, 20);
    await expect(
      Promise.race([response, new Promise((resolve) => setTimeout(() => resolve("hung"), 500))]),
    ).rejects.toBeInstanceOf(UpstreamTimeoutError);
  });

  test("a stalled Sarvam response body surfaces SARVAM_TIMEOUT instead of hanging", async () => {
    vi.useFakeTimers();
    try {
      const fetchImpl: typeof fetch = async () =>
        new Response(new ReadableStream<Uint8Array>({ pull: () => new Promise(() => {}) }), { status: 200 });
      const result = createSarvamCompletion(
        { apiKey: "k", baseUrl: "https://api.sarvam.ai/v1", model: "m" },
        { messages: [{ role: "user", content: "hi" }] },
        fetchImpl,
      ).catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(46_000);
      expect(await result).toMatchObject({ code: "SARVAM_TIMEOUT" });
    } finally {
      vi.useRealTimers();
    }
  });

  test("rethrows the caller abort instead of reporting a timeout", async () => {
    const parent = new AbortController();
    const fetchImpl: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const error = new Error("aborted");
          error.name = "AbortError";
          reject(error);
        });
      });
    const pending = fetchWithTimeout(fetchImpl, "https://example.com/v1", { method: "POST" }, 5_000, parent.signal);
    parent.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });
});
