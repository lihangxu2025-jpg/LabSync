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

type CalendarRead<T> =
  | { ok: true; status: number; payload: T }
  | { ok: false; status: number; payload: unknown };

async function readCalendarResponse<T>(response: Response): Promise<CalendarRead<T>> {
  if (response.ok) {
    const payload: unknown = await response.json();
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw new Error("Calendar response did not contain an object.");
    }
    return { ok: true, status: response.status, payload: payload as T };
  }
  return { ok: false, status: response.status, payload: await response.json().catch(() => null) };
}

/** Retry transient failures through the end of the response body. */
export async function readCalendarUpdate<T>(url: string, signal: AbortSignal, request = fetch): Promise<CalendarRead<T>> {
  const options: RequestInit = { cache: "no-store", credentials: "same-origin", signal };
  for (const delay of retryDelays) {
    signal.throwIfAborted();
    try {
      const response = await request(url, options);
      if (!isRetryableCalendarStatus(response.status)) return await readCalendarResponse<T>(response);
      void response.body?.cancel().catch(() => {});
    } catch (error) {
      if (signal.aborted) throw error;
    }
    await waitForRetry(delay, signal);
  }
  signal.throwIfAborted();
  return readCalendarResponse<T>(await request(url, options));
}
