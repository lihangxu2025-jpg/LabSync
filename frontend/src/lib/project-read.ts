import type { AccessIssue } from "./project-access";

const retryDelays = [250, 750, 1500];

export function isRetryableProjectStatus(status: number) {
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

type ProjectRead<T> =
  | { ok: true; status: number; payload: T }
  | { ok: false; status: number; payload: unknown };

async function readProjectResponse<T>(response: Response): Promise<ProjectRead<T>> {
  if (response.ok) {
    const payload: unknown = await response.json();
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      throw new Error("Project response did not contain an object.");
    }
    return { ok: true, status: response.status, payload: payload as T };
  }
  return { ok: false, status: response.status, payload: await response.json().catch(() => null) };
}

/** Retry transient failures through the end of the response body. */
export async function readProjectUpdate<T>(url: string, signal: AbortSignal, request = fetch): Promise<ProjectRead<T>> {
  const options: RequestInit = { cache: "no-store", credentials: "same-origin", signal };
  for (const delay of retryDelays) {
    signal.throwIfAborted();
    try {
      const response = await request(url, options);
      if (!isRetryableProjectStatus(response.status)) return await readProjectResponse<T>(response);
      void response.body?.cancel().catch(() => {});
    } catch (error) {
      if (signal.aborted) throw error;
    }
    await waitForRetry(delay, signal);
  }
  signal.throwIfAborted();
  return readProjectResponse<T>(await request(url, options));
}

/**
 * Each list owns its request controller. The shared access controller can cancel both requests, including
 * on browsers without AbortSignal.any. A 401 or 403 triggers that cancellation as soon as headers arrive.
 */
export async function readProjectList<T>(url: string, controller: AbortController, access: AbortController,
                                        onAccessIssue: (issue: AccessIssue) => void, request = fetch): Promise<ProjectRead<T>> {
  const { signal } = controller;
  const abortForAccess = () => controller.abort(access.signal.reason);
  if (access.signal.aborted) abortForAccess();
  else access.signal.addEventListener("abort", abortForAccess, { once: true });

  try {
    return await readProjectUpdate<T>(url, signal, async (input, options) => {
      const response = await request(input, options);
      if (!signal.aborted && (response.status === 401 || response.status === 403)) {
        access.abort();
        onAccessIssue(response.status === 401 ? "unauthorized" : "forbidden");
      }
      return response;
    });
  } finally {
    access.signal.removeEventListener("abort", abortForAccess);
  }
}
