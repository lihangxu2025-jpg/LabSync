// The calendar API defines weeks and half-hour cells in this zone.
// 周历接口按该时区定义周次和半小时格。
export const calendarTimeZone = "America/Toronto";

export const calendarCellMinutes = 30;
export const calendarCellsPerDay = 24 * 60 / calendarCellMinutes;
export const calendarDaysPerWeek = 7;
const cellMilliseconds = calendarCellMinutes * 60_000;
const dayInMilliseconds = 24 * 60 * 60 * 1000;

const torontoDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: calendarTimeZone,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const torontoClock = new Intl.DateTimeFormat("en-GB", {
  timeZone: calendarTimeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const torontoOffset = new Intl.DateTimeFormat("en-US", {
  timeZone: calendarTimeZone, timeZoneName: "longOffset",
});

export type CalendarGridRange = { start: number; end: number };
export type TorontoGridCell = { ranges: CalendarGridRange[]; editable: CalendarGridRange | null };
export type TorontoMeetingTime = { input: string; iso: string | null; zone?: string };

export function calendarTimeLabel(cell: number) {
  const minutes = cell * calendarCellMinutes;
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

function torontoDateLabel(instant: Date) {
  const parts = Object.fromEntries(torontoDate.formatToParts(instant).map(({ type, value }) => [type, value]));
  return `${parts.year.padStart(4, "0")}-${parts.month}-${parts.day}`;
}

function formatTorontoInput(instant: Date) {
  return `${torontoDateLabel(instant)}T${torontoClock.format(instant)}`;
}

function offsetAt(instant: number) {
  const zone = torontoOffset.formatToParts(instant).find((part) => part.type === "timeZoneName")?.value;
  if (zone === "GMT") return 0;
  const match = zone?.match(/^GMT([+-])(\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!match) throw new Error("Unable to determine the Toronto time offset.");
  const [, sign, hours, minutes, seconds = "0"] = match;
  return (sign === "-" ? -1 : 1) * (Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds)) * 1000;
}

/**
 * Return every instant that round-trips to this wall time, with the earlier occurrence first.
 * 返回能往返转换为该本地时刻的所有时间点，较早的一次排在前面。
 */
export function torontoInstants(input: string): number[] {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(input)) return [];
  // Read the typed digits on a UTC reference clock so the browser's own zone has no effect.
  // 先把用户输入的数字按 UTC 读作计算基准，排除浏览器所在时区的影响。
  const wall = Date.parse(`${input}:00Z`);
  if (!Number.isFinite(wall)) return [];
  // Sample both sides of a Toronto clock change to catch both offsets in the repeated hour.
  // 取多伦多换钟前后的偏移，覆盖回拨时重复出现的本地时间。
  const offsets = new Set([offsetAt(wall - dayInMilliseconds), offsetAt(wall + dayInMilliseconds)]);
  return [...offsets].map((offset) => wall - offset)
    .filter((instant) => formatTorontoInput(new Date(instant)) === input)
    .sort((left, right) => left - right);
}

export function resolveTorontoMeetingTime(input: string): TorontoMeetingTime {
  const instants = torontoInstants(input);
  // Manual entry uses the earlier occurrence when the clock shows the same time twice.
  // 本地时刻重复时，手填输入默认选择较早的一次。
  return meetingTimeValue(input, instants[0], instants.length > 1);
}

function meetingTimeValue(input: string, instant: number | undefined, repeated: boolean): TorontoMeetingTime {
  // Keep the typed value so the form can show exactly which time failed validation.
  // 保留原始输入，方便表单指出哪个时刻校验失败。
  if (instant === undefined) return { input, iso: null };
  return {
    input,
    iso: new Date(instant).toISOString(),
    zone: repeated ? meetingTime.formatToParts(instant).find((part) => part.type === "timeZoneName")?.value : undefined,
  };
}

export function meetingTimeFromInstant(iso: string): TorontoMeetingTime {
  // A candidate already has a UTC instant that identifies its exact occurrence.
  // 候选时段已有确定的 UTC 时间戳，用它区分重复时刻的两次出现。
  const instant = Date.parse(iso);
  const input = formatTorontoInput(new Date(instant));
  return meetingTimeValue(input, instant, torontoInstants(input).length > 1);
}

/**
 * Keep all real occurrences for display, with at most one editable half-hour per wall-clock cell.
 * 固定网格中的每格可显示实际的多次时段，但至多有一次可用来编辑。
 */
export function buildTorontoWeekGrid(monday: string): { dates: string[]; cells: TorontoGridCell[] } {
  const firstDay = labelToUtc(monday).getTime();
  const dates = Array.from({ length: calendarDaysPerWeek }, (_, index) =>
    utcToLabel(new Date(firstDay + index * dayInMilliseconds)));
  const starts = dates.flatMap((date) => Array.from({ length: calendarCellsPerDay }, (_, index) =>
    torontoInstants(`${date}T${calendarTimeLabel(index)}`)));
  // Next Monday's midnight supplies the end boundary for Sunday's last cell.
  // 下周一零点用来判断本周最后一格的结束边界。
  starts.push(torontoInstants(`${shiftWeek(monday, 1)}T00:00`));
  const cells = starts.slice(0, -1).map((instants, index) => {
    const ranges = instants.map((start) => ({ start, end: start + cellMilliseconds }));
    const first = ranges[0];
    // Offer the first occurrence for editing only when it ends at the next grid boundary.
    // 只有较早的一次正好在下一格起点结束时，才允许编辑这一格。
    const editable = first && first.end === starts[index + 1][0] ? first : null;
    return { ranges, editable };
  });
  return { dates, cells };
}

export function selectTorontoMeetingRange(cells: readonly TorontoGridCell[], anchor: number, index: number) {
  const first = Math.min(anchor, index);
  const last = Math.max(anchor, index);
  const start = cells[first]?.editable?.start;
  const end = cells[last]?.editable?.end;
  // Both endpoints can be editable even when the drag crosses a disabled cell.
  // 拖选的首尾两格都可以编辑时，中间仍可能跨过禁用格。
  if (start === undefined || end === undefined || cells.slice(first, last + 1).some((cell) => !cell.editable)) return null;
  return { startsAt: new Date(start).toISOString(), endsAt: new Date(end).toISOString() };
}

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
  return mondayOf(torontoDateLabel(now));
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
