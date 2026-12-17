import { afterEach, describe, expect, test, vi } from "vitest";

async function loadConfig(env: Record<string, string | undefined>) {
  vi.resetModules();
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value as string);
  return import("../config");
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("DEFAULT_WS_URL", () => {
  test("uses NEXT_PUBLIC_WS_URL when set, trimmed", async () => {
    const { DEFAULT_WS_URL } = await loadConfig({ NEXT_PUBLIC_WS_URL: " wss://agent.example.com/ws " });
    expect(DEFAULT_WS_URL).toBe("wss://agent.example.com/ws");
  });

  test("falls back to localhost when NEXT_PUBLIC_WS_URL is blank", async () => {
    const { DEFAULT_WS_URL, isValidWsUrl } = await loadConfig({
      NEXT_PUBLIC_WS_URL: "",
      NEXT_PUBLIC_DEMO_MODE: "false",
    });
    expect(DEFAULT_WS_URL).toBe("ws://localhost:4747/ws");
    expect(isValidWsUrl(DEFAULT_WS_URL)).toBe(true);
  });

  test("falls back to the demo agent in demo mode when NEXT_PUBLIC_WS_URL is blank", async () => {
    const { DEFAULT_WS_URL, DEMO_WS_URL } = await loadConfig({
      NEXT_PUBLIC_WS_URL: "   ",
      NEXT_PUBLIC_DEMO_MODE: "true",
    });
    expect(DEFAULT_WS_URL).toBe(DEMO_WS_URL);
  });
});

describe("stored WebSocket URL", () => {
  function stubBrowser(initial: Record<string, string> = {}) {
    const store = new Map(Object.entries(initial));
    vi.stubGlobal("window", {});
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    });
    return store;
  }

  test("returns the default on the server", async () => {
    const { getStoredWsUrl, DEFAULT_WS_URL } = await loadConfig({ NEXT_PUBLIC_WS_URL: "ws://env:1/ws" });
    expect(getStoredWsUrl()).toBe(DEFAULT_WS_URL);
  });

  test("returns a valid stored URL trimmed and ignores an invalid one", async () => {
    const config = await loadConfig({ NEXT_PUBLIC_WS_URL: "ws://env:1/ws" });
    const store = stubBrowser({ [config.WS_URL_STORAGE_KEY]: "  wss://saved.example/ws  " });
    expect(config.getStoredWsUrl()).toBe("wss://saved.example/ws");
    store.set(config.WS_URL_STORAGE_KEY, "http://not-a-socket");
    expect(config.getStoredWsUrl()).toBe("ws://env:1/ws");
  });

  test("setStoredWsUrl persists the trimmed URL", async () => {
    const config = await loadConfig({});
    const store = stubBrowser();
    config.setStoredWsUrl("  desk://incident ");
    expect(store.get(config.WS_URL_STORAGE_KEY)).toBe("desk://incident");
  });
});
