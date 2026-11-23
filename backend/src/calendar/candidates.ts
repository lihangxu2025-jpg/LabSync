import { computeOverlapSegments, type MemberInterval, type OverlapSegment } from "./overlap.js";
import { CalendarInputError, type TimeInterval } from "./time.js";

// Candidate start times follow the same half-hour grid as availability input.
// 候选开始时间沿用空闲输入的半小时网格。
export const candidateStepMinutes = 30;
const stepInMilliseconds = candidateStepMinutes * 60 * 1000;

export type Attendance = { availableUserIds: string[]; unavailableUserIds: string[] };
export type MeetingCandidate = TimeInterval & Attendance & { fullAttendance: boolean };

/**
 * Split invitees by whether they are free for the whole half-open meeting [startsAt, endsAt),
 * using segments from computeOverlapSegments(). Invitees keep the order they are given in.
 * 用 computeOverlapSegments() 生成的片段，按受邀成员能否全程参加左闭右开的会议 [startsAt, endsAt) 分组。
 * 两组成员保持传入时的顺序。
 *
 * Two rules must both hold. Time: the segments that intersect the meeting must cover it without a gap,
 * because the sweep omits spans where nobody is free. Members: an invitee must appear in every one of
 * those segments. A segment that ends at startsAt or starts at endsAt shares no time with the meeting.
 * 两条规则须同时满足。时间连续：与会议相交的片段必须无缝覆盖整场会议，因为扫描会省略无人有空的空档。
 * 人员连续：受邀成员必须出现在每一段相交片段中。恰好结束于 startsAt 或开始于 endsAt 的片段与会议没有共同时间。
 *
 * For example, A and B are free 10:00–10:30 and B and C 10:30–11:00. An hour at 10:00 keeps only B.
 * If A is free 10:00–10:30 and 11:00–11:30 and nobody is free between, 90 minutes at 10:00 keeps nobody.
 * 例如 10:00–10:30 是 A、B，10:30–11:00 是 B、C，10:00 开始的一小时只剩 B。
 * 若 A 在 10:00–10:30 和 11:00–11:30 有空、中间无人有空，10:00 开始的 90 分钟无人能全程参加。
 */
export function attendanceFromSegments(segments: readonly OverlapSegment[], inviteeIds: readonly string[],
                                       startsAt: Date, endsAt: Date): Attendance {
  const [start, end] = [startsAt.getTime(), endsAt.getTime()];
  if (!(start < end)) throw new RangeError("A meeting must end after it starts.");

  // Segments are sorted and disjoint, so binary search finds the first one that ends after the meeting starts.
  // 片段按时间排序且互不重叠，用二分查找定位第一个在会议开始之后才结束的片段。
  let low = 0;
  let high = segments.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (segments[middle].endsAt.getTime() <= start) low = middle + 1;
    else high = middle;
  }

  // Walk forward from startsAt. A segment that starts after the cursor leaves a gap nobody covers.
  // 从 startsAt 向后推进。若某段开始时间晚于当前位置，说明中间有一段无人有空。
  let available = [...inviteeIds];
  let cursor = start;
  for (let index = low; index < segments.length && cursor < end && available.length > 0; index++) {
    const segment = segments[index];
    if (segment.startsAt.getTime() > cursor) break;
    const present = new Set(segment.availableUserIds);
    available = available.filter((id) => present.has(id));
    cursor = segment.endsAt.getTime();
  }
  // Stopping before endsAt means a gap at the start, middle, or end, or that every invitee dropped out.
  // 未推进到 endsAt，说明开头、中间或结尾有空档，或者受邀成员已全部出局。
  if (cursor < end) available = [];

  const attending = new Set(available);
  return { availableUserIds: available, unavailableUserIds: inviteeIds.filter((id) => !attending.has(id)) };
}

/**
 * Report which invitees can attend one specific meeting for its full duration.
 * Proposed-meeting submission can call this to recheck attendance against current data.
 * It builds segments once for this single check. Batch ranking passes shared segments instead.
 * 判断哪些受邀成员能全程参加某一场会议。提交拟议会议时可用它按最新数据重新核对出席情况。
 * 单场核对时在此生成一次片段；批量排序直接复用已生成的片段，不调用本函数。
 */
export function evaluateAttendance(intervals: readonly MemberInterval[], inviteeIds: readonly string[],
                                   startsAt: Date, endsAt: Date): Attendance {
  return attendanceFromSegments(computeOverlapSegments(intervals), [...new Set(inviteeIds)].sort(), startsAt, endsAt);
}

/**
 * Evaluate every half-hour start in the range and rank meetings of the requested duration.
 * Ranking: full attendance first, then more attendees, then the earlier start.
 * The caller computes the segments once from one snapshot; every start reuses them.
 * 枚举范围内每个半小时起点，对指定时长的会议排序。
 * 排序规则：全员可到优先，其次可到人数多者优先，最后开始时间早者优先。
 * 调用方从同一快照生成一次片段，所有起点共用。
 *
 * For example, A is free from 10:00 to 11:00, B from 10:30 to 11:30, and C from 11:00 to 12:00.
 * A one-hour meeting at 10:30 has only B for the full hour, although A and C each cover half of it.
 * 例如 A 有空 10:00–11:00，B 有空 10:30–11:30，C 有空 11:00–12:00。
 * 10:30 开始的一小时会议只有 B 能全程参加，A 和 C 各自只覆盖一半。
 */
export function rankMeetingCandidates({ segments, inviteeIds, durationMinutes, rangeStartsAt, rangeEndsAt }: {
  segments: readonly OverlapSegment[];
  inviteeIds: readonly string[];
  durationMinutes: number;
  rangeStartsAt: Date;
  rangeEndsAt: Date;
}): MeetingCandidate[] {
  const invitees = [...new Set(inviteeIds)].sort();
  const durationInMilliseconds = durationMinutes * 60 * 1000;
  const candidates: MeetingCandidate[] = [];

  // Step in absolute time. Toronto offsets are whole hours, so steps from local midnight stay on :00 and :30,
  // and a daylight saving week naturally has two more or two fewer starts.
  // 按绝对时间步进。多伦多的偏移为整小时，从当地零点出发的步进始终落在整点或半点，
  // 夏令时切换的那一周会自然多出或少掉两个起点。
  for (let start = rangeStartsAt.getTime(); start + durationInMilliseconds <= rangeEndsAt.getTime();
       start += stepInMilliseconds) {
    const startsAt = new Date(start);
    const endsAt = new Date(start + durationInMilliseconds);
    const attendance = attendanceFromSegments(segments, invitees, startsAt, endsAt);
    // Starts where no invitee can attend carry no information and are omitted.
    // 无人能参加的起点没有参考价值，直接略过。
    if (attendance.availableUserIds.length === 0) continue;
    candidates.push({ startsAt, endsAt, ...attendance, fullAttendance: attendance.unavailableUserIds.length === 0 });
  }

  return candidates.sort((left, right) =>
    Number(right.fullAttendance) - Number(left.fullAttendance) ||
    right.availableUserIds.length - left.availableUserIds.length ||
    left.startsAt.getTime() - right.startsAt.getTime());
}

export type CandidateQuery = { durationMinutes: number; inviteeIds: string[] | null; limit: number };

/**
 * Parse durationMinutes, the optional comma-separated userIds, and the optional limit.
 * 解析 durationMinutes、可选的逗号分隔 userIds 和可选的 limit。
 */
export function parseCandidateQuery(query: Record<string, unknown>): CandidateQuery {
  const integer = (value: unknown) => typeof value === "string" && /^\d{1,5}$/.test(value) ? Number(value) : NaN;

  const durationMinutes = integer(query.durationMinutes);
  if (!(durationMinutes >= candidateStepMinutes && durationMinutes <= 24 * 60 &&
        durationMinutes % candidateStepMinutes === 0)) {
    throw new CalendarInputError("durationMinutes must be a multiple of 30 between 30 and 1440.");
  }

  let inviteeIds: string[] | null = null;
  if (query.userIds !== undefined) {
    if (typeof query.userIds !== "string") throw new CalendarInputError("userIds must be a comma-separated list.");
    inviteeIds = [...new Set(query.userIds.split(",").map((id) => id.trim()))];
    if (inviteeIds.some((id) => id === "")) throw new CalendarInputError("userIds must not contain empty entries.");
  }

  const limit = query.limit === undefined ? 10 : integer(query.limit);
  if (!(limit >= 1 && limit <= 100)) throw new CalendarInputError("limit must be an integer between 1 and 100.");
  return { durationMinutes, inviteeIds, limit };
}
