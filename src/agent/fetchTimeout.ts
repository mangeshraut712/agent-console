export class UpstreamTimeoutError extends Error {
  readonly code = "UPSTREAM_TIMEOUT";

  constructor(message = "The upstream request timed out.") {
    super(message);
    this.name = "UpstreamTimeoutError";
  }
}

/**
 * Fetch with a deadline. A caller abort is rethrown as-is so disconnects
 * stay distinguishable from a hung upstream.
 */
export async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  parent?: AbortSignal,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onParentAbort = () => controller.abort();
  if (parent) {
    if (parent.aborted) controller.abort();
    else parent.addEventListener("abort", onParentAbort, { once: true });
  }
  try {
    const response = await fetchImpl(url, { ...init, signal: controller.signal });
    // Callers read the whole body, so buffer it here while the deadline is
    // still armed; a stalled body must time out like a stalled request.
    if (controller.signal.aborted) throw new DOMException("Aborted", "AbortError");
    const aborted = new Promise<never>((_resolve, reject) => {
      controller.signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {
        once: true,
      });
    });
    const bodiless = [101, 204, 205, 304].includes(response.status);
    const buffered = bodiless ? null : await Promise.race([response.arrayBuffer(), aborted]);
    return new Response(buffered, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  } catch (error) {
    if (parent?.aborted) throw error;
    if (error instanceof Error && error.name === "AbortError") {
      throw new UpstreamTimeoutError();
    }
    throw error;
  } finally {
    clearTimeout(timer);
    parent?.removeEventListener("abort", onParentAbort);
  }
}
