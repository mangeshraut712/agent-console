import { describe, expect, test, vi } from "vitest";
import { DEFAULT_SARVAM_MODEL, SARVAM_BASE_URL } from "./constants";
import { UpstreamTimeoutError } from "./fetchTimeout";
import { createSarvamCompletion, resolveSarvamConfig, SarvamError } from "./sarvam";

const key = "test-sarvam-key-not-a-real-credential";
const config = { apiKey: key, baseUrl: SARVAM_BASE_URL, model: "sarvam-m" };
const messages = [{ role: "user" as const, content: "Why is checkout slow?" }];

async function failure(promise: Promise<unknown>): Promise<SarvamError> {
  const error = await promise.then(
    () => {
      throw new Error("expected a SarvamError");
    },
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(SarvamError);
  return error as SarvamError;
}

describe("resolveSarvamConfig", () => {
  test("requires a non-blank key", () => {
    for (const env of [{}, { SARVAM_API_KEY: "   " }]) {
      expect(() => resolveSarvamConfig(env)).toThrow(SarvamError);
    }
    try {
      resolveSarvamConfig({});
    } catch (error) {
      expect((error as SarvamError).code).toBe("MISSING_SARVAM_API_KEY");
    }
  });

  test("trims the key and model and falls back to the default model", () => {
    expect(resolveSarvamConfig({ SARVAM_API_KEY: " k ", SARVAM_MODEL: " sarvam-m " })).toEqual({
      apiKey: "k",
      baseUrl: SARVAM_BASE_URL,
      model: "sarvam-m",
    });
    expect(resolveSarvamConfig({ SARVAM_API_KEY: "k", SARVAM_MODEL: " " }).model).toBe(DEFAULT_SARVAM_MODEL);
  });
});

describe("createSarvamCompletion", () => {
  test("sends defaults and parses the completion", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      new Response(JSON.stringify({
        model: "sarvam-m",
        choices: [{ message: { content: "Pool saturation" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 5, completion_tokens: 2 },
      })),
    );
    const result = await createSarvamCompletion(config, { messages }, fetchImpl);
    expect(result).toMatchObject({ model: "sarvam-m", content: "Pool saturation", finishReason: "stop", toolCalls: [] });
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toBe(SARVAM_BASE_URL + "/chat/completions");
    expect(init?.method).toBe("POST");
    const body = JSON.parse(String(init?.body));
    expect(body).toMatchObject({ model: "sarvam-m", tool_choice: "auto", temperature: 0.2, max_tokens: 4096, reasoning_effort: "low" });
  });

  test("forwards explicit tool choice, temperature and token limit", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] })),
    );
    await createSarvamCompletion(config, { messages, toolChoice: "none", temperature: 0, maxTokens: 64 }, fetchImpl);
    const body = JSON.parse(String(fetchImpl.mock.calls[0]![1]?.body));
    expect(body).toMatchObject({ tool_choice: "none", temperature: 0, max_tokens: 64 });
  });

  test.each([
    [401, "SARVAM_AUTH"],
    [403, "SARVAM_AUTH"],
    [402, "SARVAM_CREDITS"],
    [429, "SARVAM_RATE_LIMIT"],
    [500, "SARVAM_HTTP"],
  ])("maps HTTP %i to %s without echoing the upstream body", async (status, code) => {
    const fetchImpl: typeof fetch = async () => new Response("upstream says " + key, { status });
    const error = await failure(createSarvamCompletion(config, { messages }, fetchImpl));
    expect(error.code).toBe(code);
    expect(error.message).not.toContain(key);
    if (code === "SARVAM_HTTP") expect(error.message).toContain("(500)");
  });

  test("maps an unparseable body to SARVAM_RESPONSE", async () => {
    for (const body of ["not json", JSON.stringify({ choices: [] })]) {
      const error = await failure(createSarvamCompletion(config, { messages }, async () => new Response(body)));
      expect(error.code).toBe("SARVAM_RESPONSE");
    }
  });

  test("maps network failures and timeouts", async () => {
    const network = await failure(
      createSarvamCompletion(config, { messages }, async () => {
        throw new TypeError("fetch failed");
      }),
    );
    expect(network.code).toBe("SARVAM_REQUEST");

    const timeout = await failure(
      createSarvamCompletion(config, { messages }, async () => {
        throw new UpstreamTimeoutError();
      }),
    );
    expect(timeout.code).toBe("SARVAM_TIMEOUT");
  });

  test("rethrows the original error when the caller aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const abort = new DOMException("Aborted", "AbortError");
    await expect(
      createSarvamCompletion(config, { messages, signal: controller.signal }, async () => {
        throw abort;
      }),
    ).rejects.toBe(abort);
  });
});
