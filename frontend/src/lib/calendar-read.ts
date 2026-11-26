const retryDelays = [250, 750, 1500];

export function isRetryableCalendarStatus(status: number) {
  return status === 429 || status >= 500;
}

function waitForRetry(delay: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    function abort() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, delay);
    signal.addEventListener("abort", abort, { once: true });
  });
}

/** Retry a transient calendar read even when no further live event arrives. */
export async function fetchCalendarUpdate(url: string, signal: AbortSignal, request = fetch): Promise<Response> {
  const options: RequestInit = { cache: "no-store", credentials: "same-origin", signal };
  for (const delay of retryDelays) {
    signal.throwIfAborted();
    const response = await request(url, options).catch((error) => {
      if (signal.aborted) throw error;
      return null;
    });
    if (response && !isRetryableCalendarStatus(response.status)) return response;
    void response?.body?.cancel().catch(() => {});
    await waitForRetry(delay, signal);
  }
  signal.throwIfAborted();
  return request(url, options);
}
