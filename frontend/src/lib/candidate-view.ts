import type { MemberStatus } from "./candidate-attendance";

/**
 * What the meeting results page shows after each candidates request, and whether it keeps listening for
 * live updates. The page calls these functions directly, so tests exercise the page's own rules.
 */

/**
 * Every view state carries the filter key it was loaded for. A result whose key differs from the
 * current filters is never rendered, so a slow older response cannot replace a newer one.
 */
export type CandidateView<Results> =
  | { key: string; status: "ready"; results: Results; refreshError?: string }
  | { key: string; status: "unauthorized" }
  | { key: string; status: "forbidden" }
  | { key: string; status: "error"; message: string };

export type CandidateOutcome<Results> =
  | { kind: "success"; results: Results }
  | { kind: "unauthorized" }
  | { kind: "forbidden" }
  | { kind: "rejected"; message: string }
  | { kind: "failure"; message: string };

export type CandidateErrorResponse = { error?: string; code?: string; members?: MemberStatus[] };

/** Use the current roster in an invalid-invitee response to keep the remaining selection. */
export function recoverCandidateInvitees(status: number, payload: CandidateErrorResponse | null, ids: readonly string[]) {
  if (status !== 400 || payload?.code !== "INVALID_INVITEES" || !Array.isArray(payload.members)) return null;
  const memberIds = new Set(payload.members.map(({ userId }) => userId));
  const remaining = ids.filter((id) => memberIds.has(id));
  return remaining.length < ids.length ? { ids: remaining, members: payload.members } : null;
}

/**
 * The view after a request made for `key` finishes.
 */
export function nextCandidateView<Results>(
  previous: CandidateView<Results> | null,
  key: string,
  outcome: CandidateOutcome<Results>,
): CandidateView<Results> {
  switch (outcome.kind) {
    case "success":
      return { key, status: "ready", results: outcome.results };
    case "unauthorized":
    case "forbidden":
      // Access is gone: drop protected results; the page also stops listening.
      return { key, status: outcome.kind };
    case "rejected":
      return { key, status: "error", message: outcome.message };
    case "failure":
      // A background refresh (500 or network error) for filters that already have results keeps the last
      // good results, so the page stays subscribed and the next event or reconnect rereads with these filters.
      // Results from other filters are never reused; a failed first load shows the error with Try again.
      if (previous?.status === "ready" && previous.key === key) return { ...previous, refreshError: outcome.message };
      return { key, status: "error", message: outcome.message };
  }
}

/**
 * The view that belongs to the current filters, or null while it is loading.
 */
export function currentCandidateView<Results>(view: CandidateView<Results> | null, key: string) {
  return view?.key === key ? view : null;
}

/**
 * Whether the page keeps its project event stream open: while it has results to keep current. A failed
 * background refresh keeps the view ready, so the stream stays open; 401 or 403 closes it.
 */
export function keepsCandidateSubscription<Results>(view: CandidateView<Results> | null): boolean {
  return view?.status === "ready";
}
