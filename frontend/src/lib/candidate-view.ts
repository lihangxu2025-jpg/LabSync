import type { MemberStatus } from "./candidate-attendance";

/**
 * What the meeting results page shows after each candidates request, and whether it keeps listening for
 * live updates. The page calls these functions directly, so tests exercise the page's own rules.
 * 会议结果页在每次候选请求后显示什么，以及是否继续接收实时更新。页面直接调用这些函数，测试验证的就是页面自身的规则。
 */

/**
 * Every view state carries the filter key it was loaded for. A result whose key differs from the
 * current filters is never rendered, so a slow older response cannot replace a newer one.
 * 每个视图状态都带有加载时对应的筛选键。键与当前筛选不一致的结果不会渲染，
 * 因此较慢的旧响应不会覆盖新结果。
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
 * 为 `key` 发出的请求结束后的视图。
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
      // 访问权限已失效：清除受保护的结果，页面同时停止接收事件。
      return { key, status: outcome.kind };
    case "rejected":
      return { key, status: "error", message: outcome.message };
    case "failure":
      // A background refresh (500 or network error) for filters that already have results keeps the last
      // good results, so the page stays subscribed and the next event or reconnect rereads with these filters.
      // Results from other filters are never reused; a failed first load shows the error with Try again.
      // 当前筛选已有结果时，后台刷新失败（500 或网络错误）会保留上一次成功的结果，页面保持订阅，
      // 下一次相关事件或重连时按当前筛选重新读取。其他筛选的结果不会被复用；首次加载失败显示错误和 Try again。
      if (previous?.status === "ready" && previous.key === key) return { ...previous, refreshError: outcome.message };
      return { key, status: "error", message: outcome.message };
  }
}

/**
 * The view that belongs to the current filters, or null while it is loading.
 * 属于当前筛选条件的视图；加载中时为 null。
 */
export function currentCandidateView<Results>(view: CandidateView<Results> | null, key: string) {
  return view?.key === key ? view : null;
}

/**
 * Whether the page keeps its project event stream open: while it has results to keep current. A failed
 * background refresh keeps the view ready, so the stream stays open; 401 or 403 closes it.
 * 页面是否保持项目事件流连接：只要有需要保持更新的结果就保持连接。后台刷新失败时视图仍是 ready，
 * 因此连接保持；收到 401 或 403 时关闭。
 */
export function keepsCandidateSubscription<Results>(view: CandidateView<Results> | null): boolean {
  return view?.status === "ready";
}
