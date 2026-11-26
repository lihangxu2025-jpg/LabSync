/**
 * Read the project calendar.changed SSE event and decide which views it makes stale.
 * 解析项目的 calendar.changed SSE 事件，并判断哪些视图需要重新读取。
 *
 * The backend sends {"change":"meeting"} after a meeting is proposed or cancelled, and
 * {"change":"availability","weekStart":"YYYY-MM-DD"} after a member's availability for that week is saved.
 * Anything else, including events from an older server without data, is treated as "unknown" so the page
 * rereads rather than miss a change.
 * 后端在提议或取消会议后发送 {"change":"meeting"}，在成员保存某周空闲后发送
 * {"change":"availability","weekStart":"YYYY-MM-DD"}。其他内容（包括旧版服务端不带数据的事件）
 * 一律视为 "unknown"，页面会重新读取，以免漏掉变更。
 */

export type CalendarChange =
  | { change: "meeting" }
  | { change: "availability"; weekStart: string }
  | { change: "unknown" };

const MONDAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function parseCalendarChange(data: unknown): CalendarChange {
  if (typeof data !== "string") return { change: "unknown" };
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    return { change: "unknown" };
  }
  if (!value || typeof value !== "object") return { change: "unknown" };
  const { change, weekStart } = value as { change?: unknown; weekStart?: unknown };
  if (change === "meeting") return { change: "meeting" };
  if (change === "availability" && typeof weekStart === "string" && MONDAY_PATTERN.test(weekStart)) {
    return { change: "availability", weekStart };
  }
  return { change: "unknown" };
}

/**
 * The weekly calendar shows availability for one week and meetings that may span weeks.
 * 周历显示某一周的空闲，以及可能跨周的会议。
 */
export function affectsCalendarWeek(change: CalendarChange, weekStart: string): boolean {
  return change.change !== "availability" || change.weekStart === weekStart;
}

/**
 * Suggested times are computed only from saved availability, so meeting changes leave them as they are.
 * 推荐时段只根据已保存的空闲计算，因此会议变更不影响推荐结果。
 */
export function affectsCandidates(change: CalendarChange, weekStart: string): boolean {
  if (change.change === "meeting") return false;
  return change.change === "unknown" || change.weekStart === weekStart;
}

type CalendarView = { key: string; load: number };

/** An older save for the visible week still invalidates its new snapshot. */
export function availabilitySaveAction(saved: CalendarView, active: CalendarView, outcome: "saved" | "failed") {
  if (saved.key !== active.key) return "ignore";
  if (saved.load !== active.load) return "refresh";
  return outcome === "saved" ? "apply" : "report-and-refresh";
}
