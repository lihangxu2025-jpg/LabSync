import type { MemberStatus } from "./candidate-attendance";
import type { readProjectUpdate } from "./project-read";

/**
 * What the meeting results page shows after roster or ranking requests, and whether it keeps listening for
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

export type RosterMember = Pick<MemberStatus, "userId" | "name">;
export type CandidateSelection = { mode: "all" } | { mode: "custom"; ids: string[] };

/** A missing userIds parameter selects the whole group. An explicit userIds= loads only the roster. */
export function candidateSelectionFromQuery(userIds: string | null): CandidateSelection {
  if (userIds === null) return { mode: "all" };
  return { mode: "custom", ids: [...new Set(userIds.split(",").filter(Boolean))].sort() };
}

type CandidateRequest = { kind: "roster" | "candidates"; path: string; key: string };

export function candidateResultsRequest(projectId: string, weekStart: string, duration: number,
                                        selection: CandidateSelection): CandidateRequest {
  const base = `/api/projects/${encodeURIComponent(projectId)}`;
  if (selection.mode === "custom" && selection.ids.length === 0) {
    // Key the project-wide roster by week so changing weeks rechecks access at the same URL.
    return { kind: "roster", path: `${base}/members`, key: `${weekStart}|roster` };
  }

  const query = new URLSearchParams({ weekStart, durationMinutes: String(duration) });
  if (selection.mode === "custom") query.set("userIds", selection.ids.join(","));
  return { kind: "candidates", path: `${base}/calendar/candidates?${query}`, key: query.toString() };
}

export type CandidatePageOutcome<Results> = CandidateOutcome<Results> | { kind: "roster"; members: RosterMember[] };
type CandidatePageRead<Results> = CandidatePageOutcome<Results> | {
  kind: "httpError";
  status: number;
  payload: CandidateErrorResponse | null;
};

function candidateReadError(status: number, payload: unknown) {
  if (status === 401) return { kind: "unauthorized" } as const;
  if (status === 403) return { kind: "forbidden" } as const;
  return { kind: "httpError", status, payload: payload as CandidateErrorResponse | null } as const;
}

export async function readCandidatePage<Results>(request: Pick<CandidateRequest, "kind" | "path">,
                                                  signal: AbortSignal,
                                                  read: typeof readProjectUpdate): Promise<CandidatePageRead<Results>> {
  if (request.kind === "roster") {
    const result = await read<{ members: RosterMember[] }>(request.path, signal);
    if (result.ok) return { kind: "roster", members: result.payload.members };
    return candidateReadError(result.status, result.payload);
  }

  const result = await read<Results>(request.path, signal);
  if (result.ok) return { kind: "success", results: result.payload };
  return candidateReadError(result.status, result.payload);
}

export type CandidatePageState<Results> = { roster: RosterMember[] | null; view: CandidateView<Results> | null };

/** Apply access decisions to both the invitee names and the ranked results in one state update. */
export function nextCandidatePage<Results extends { members: RosterMember[] }>(
  previous: CandidatePageState<Results>,
  key: string,
  outcome: CandidatePageOutcome<Results>,
): CandidatePageState<Results> {
  if (outcome.kind === "roster") return { roster: outcome.members, view: null };

  const view = nextCandidateView(previous.view, key, outcome);
  // Keep ranking and reply status together by taking the full roster from the same response.
  if (outcome.kind === "success") return { roster: outcome.results.members, view };
  if (outcome.kind === "unauthorized" || outcome.kind === "forbidden") return { roster: null, view };
  return { roster: previous.roster, view };
}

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
