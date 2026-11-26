export const calendarTimeZone = "America/Toronto";

const torontoOffset = new Intl.DateTimeFormat("en", {
  timeZone: calendarTimeZone,
  timeZoneName: "longOffset",
});

export type CalendarWeek = { weekStart: string; date: Date; startsAt: Date; endsAt: Date };
export type TimeInterval = { startsAt: Date; endsAt: Date };

/**
 * Report input errors that the calendar routes can return as JSON.
 * 表示周历路由可以用 JSON 返回的输入错误。
 */
export class CalendarInputError extends Error {}

/**
 * Parse a date as a UTC calendar label and reject dates that roll into another month.
 * 用 UTC 表示日历日期，并拒绝被自动滚动到其他月份的无效日期。
 */
function parseDate(value: string): Date {
  const date = new Date(`${value}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000") ||
      Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new CalendarInputError("Enter a valid calendar date in YYYY-MM-DD format.");
  }
  return date;
}

/**
 * Read Toronto's UTC offset at an instant, including historical offsets with seconds.
 * 读取某个时间点的多伦多 UTC 偏移，也支持精确到秒的历史偏移。
 */
function offsetAt(instant: Date): number {
  const offset = torontoOffset.formatToParts(instant).find(({ type }) => type === "timeZoneName")?.value;
  if (offset === "GMT") return 0;

  const parts = offset?.match(/^GMT([+-])(\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!parts) throw new Error("Unable to read the calendar time zone offset.");
  const [, sign, hours, minutes, seconds = "0"] = parts;
  return (sign === "-" ? -1 : 1) * (Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds)) * 1000;
}

/**
 * Resolve a Toronto Monday at midnight from a UTC date label.
 * 将 UTC 日期标签转换为多伦多当地周一零点对应的时间点。
 */
function torontoMidnight(date: Date): Date {
  const label = date.getTime();
  // Recheck the offset at the local boundary, since UTC midnight falls on the previous local day.
  // UTC 零点仍在当地前一天，按换算后的时间点重新确认偏移。
  const approximate = new Date(label - offsetAt(date));
  return new Date(label - offsetAt(approximate));
}

/**
 * Validate a Monday label and calculate both week boundaries independently.
 * 校验周一日期，并分别换算本周和下周的起点以处理夏令时。
 */
export function parseCalendarWeek(value: unknown): CalendarWeek {
  if (typeof value !== "string") {
    throw new CalendarInputError("weekStart must be a YYYY-MM-DD Monday date.");
  }
  const date = parseDate(value);
  if (date.getUTCDay() !== 1) throw new CalendarInputError("weekStart must be a Monday.");

  const nextMonday = new Date(date);
  nextMonday.setUTCDate(nextMonday.getUTCDate() + 7);
  return { weekStart: value, date, startsAt: torontoMidnight(date), endsAt: torontoMidnight(nextMonday) };
}

/**
 * Parse an ISO timestamp with an explicit offset and millisecond precision.
 * 解析带明确时区偏移且精确到毫秒的 ISO 时间戳。
 */
function parseInstant(value: unknown): Date {
  const timestamp = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
  if (typeof value !== "string" || value.trim() !== value || !timestamp.test(value)) {
    throw new CalendarInputError("Use an ISO 8601 timestamp with a time zone offset and at most three fractional digits.");
  }

  parseDate(value.slice(0, 10));
  return new Date(value);
}

/**
 * Check that an instant lands on :00 or :30 in the calendar's local time.
 * 检查时间点是否对齐周历当地时间的整点或半点。
 */
function isHalfHourAligned(instant: Date): boolean {
  const halfHourInMilliseconds = 30 * 60 * 1000;
  // Apply the actual UTC offset before checking the local minute, second, and millisecond.
  // 加上实际 UTC 偏移后，同时检查当地时间的分钟、秒和毫秒。
  return (instant.getTime() + offsetAt(instant)) % halfHourInMilliseconds === 0;
}

/**
 * Parse a single half-hour-aligned interval, optionally bounded by a calendar week.
 * 校验一段对齐半小时的区间，可选按指定周次限制其范围。
 */
export function parseTimeInterval(value: unknown, week?: CalendarWeek): TimeInterval {
  if (!value || typeof value !== "object" || !("startsAt" in value) || !("endsAt" in value)) {
    throw new CalendarInputError("Each interval must contain startsAt and endsAt.");
  }
  const startsAt = parseInstant(value.startsAt);
  const endsAt = parseInstant(value.endsAt);
  if (startsAt >= endsAt) throw new CalendarInputError("Each interval must end after it starts.");
  if (week && (startsAt < week.startsAt || endsAt > week.endsAt)) {
    throw new CalendarInputError("Each interval must fit within the requested week.");
  }
  if (!isHalfHourAligned(startsAt) || !isHalfHourAligned(endsAt)) {
    throw new CalendarInputError("Interval start and end times must align to a half hour in America/Toronto.");
  }
  return { startsAt, endsAt };
}

/**
 * Validate the weekly payload and combine duplicate, overlapping, or adjacent intervals.
 * 校验一周的提交内容，并合并重复、重叠或相邻的区间。
 */
export function parseAvailability(body: unknown): { week: CalendarWeek; intervals: TimeInterval[] } {
  if (!body || typeof body !== "object" || Array.isArray(body) || !("weekStart" in body) ||
      !("intervals" in body) || !Array.isArray(body.intervals)) {
    throw new CalendarInputError("Provide weekStart and an intervals array.");
  }
  const week = parseCalendarWeek(body.weekStart);
  const intervals = body.intervals.map((entry: unknown) => parseTimeInterval(entry, week));

  // A sorted pass can extend the last merged interval or append a new one.
  // 排序后逐段检查，延长最后一段合并区间或新增区间。
  intervals.sort((left, right) => left.startsAt.getTime() - right.startsAt.getTime());
  const merged: TimeInterval[] = [];
  for (const interval of intervals) {
    const previous = merged.at(-1);
    if (previous && interval.startsAt <= previous.endsAt) {
      if (interval.endsAt > previous.endsAt) previous.endsAt = interval.endsAt;
    } else {
      merged.push(interval);
    }
  }
  return { week, intervals: merged };
}
