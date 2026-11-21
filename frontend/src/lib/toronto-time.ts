// The calendar API defines weeks and half-hour cells in this zone.
// 周历接口按该时区定义周次和半小时格。
export const calendarTimeZone = "America/Toronto";

const dayInMilliseconds = 24 * 60 * 60 * 1000;

const torontoDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: calendarTimeZone,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/**
 * Read a YYYY-MM-DD label as a UTC date so that adding days never crosses a clock change.
 * 将 YYYY-MM-DD 日期标签按 UTC 解析，按天加减时不会受到夏令时切换影响。
 */
function labelToUtc(label: string): Date {
  return new Date(`${label}T00:00:00.000Z`);
}

function utcToLabel(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/**
 * Return the Monday of the Toronto week that contains the given date label.
 * 返回包含该日期的多伦多周次的周一日期。
 */
function mondayOf(label: string): string {
  const date = labelToUtc(label);
  // getUTCDay is 0 on Sunday, so Sunday belongs to the week that started six days earlier.
  // getUTCDay 周日为 0，因此周日属于六天前开始的那一周。
  const daysSinceMonday = (date.getUTCDay() + 6) % 7;
  return utcToLabel(new Date(date.getTime() - daysSinceMonday * dayInMilliseconds));
}

/**
 * Return the Monday of the current week in Toronto, whatever the viewer's own time zone is.
 * 无论浏览者所在时区，都返回多伦多当前周次的周一日期。
 */
export function currentTorontoMonday(now = new Date()): string {
  return mondayOf(torontoDate.format(now));
}

/**
 * Accept a valid Monday label and reject anything else, including dates that roll into another month.
 * 只接受有效的周一日期标签，拒绝其他输入，包括会滚动到其他月份的日期。
 */
export function parseMonday(value: unknown): string | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = labelToUtc(value);
  if (Number.isNaN(date.getTime()) || utcToLabel(date) !== value || date.getUTCDay() !== 1) return null;
  return value;
}

/**
 * Snap any valid date label to the Monday of its week, for the date picker.
 * 将任意有效日期对齐到所在周的周一，供日期选择器使用。
 */
export function snapToMonday(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = labelToUtc(value);
  if (Number.isNaN(date.getTime()) || utcToLabel(date) !== value) return null;
  return mondayOf(value);
}

export function shiftWeek(monday: string, weeks: number): string {
  return utcToLabel(new Date(labelToUtc(monday).getTime() + weeks * 7 * dayInMilliseconds));
}

/**
 * Describe a week as "Nov 23 – Nov 29, 2026". The labels are calendar dates, so format them in UTC.
 * 将周次显示为「Nov 23 – Nov 29, 2026」。日期标签本身是日历日期，因此按 UTC 格式化。
 */
export function formatWeekRange(monday: string): string {
  const day = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
  const year = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", year: "numeric" });
  const sunday = labelToUtc(shiftWeek(monday, 1));
  sunday.setUTCDate(sunday.getUTCDate() - 1);
  return `${day.format(labelToUtc(monday))} – ${day.format(sunday)}, ${year.format(sunday)}`;
}

const meetingDay = new Intl.DateTimeFormat("en-US", {
  timeZone: calendarTimeZone,
  weekday: "short",
  month: "short",
  day: "numeric",
});
// The zone abbreviation (EDT or EST) tells apart the two 1:30 AM times on the fall-back night.
// 时区缩写（EDT 或 EST）用来区分夏令时回拨当晚出现两次的 1:30 AM。
const meetingTime = new Intl.DateTimeFormat("en-US", {
  timeZone: calendarTimeZone,
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
});

/**
 * Format a UTC meeting range in Toronto time. The end date is repeated only when it falls on another day.
 * 将 UTC 会议时间段格式化为多伦多时间。仅当结束时间落在另一天时，才重复显示结束日期。
 */
export function formatMeetingRange(startsAt: string, endsAt: string) {
  const start = new Date(startsAt);
  const end = new Date(endsAt);
  const startDay = meetingDay.format(start);
  const endDay = meetingDay.format(end);
  const crossesMidnight = torontoDate.format(start) !== torontoDate.format(end);
  return {
    day: startDay,
    time: crossesMidnight
      ? `${meetingTime.format(start)} – ${endDay}, ${meetingTime.format(end)}`
      : `${meetingTime.format(start)} – ${meetingTime.format(end)}`,
  };
}
