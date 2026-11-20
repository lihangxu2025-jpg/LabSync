import { CalendarInputError, type TimeInterval } from "./time.js";

// Each input interval belongs to one member. The calendar service supplies one project and week.
// 每条输入区间属于一名成员。周历服务传入同一个项目、同一周的空闲记录。
type MemberInterval = TimeInterval & { userId: string };

// Candidate start times follow the same half-hour grid as availability input.
// 候选开始时间沿用空闲输入的半小时网格。
export const candidateStepMinutes = 30;
const stepInMilliseconds = candidateStepMinutes * 60 * 1000;

export type Attendance = { availableUserIds: string[]; unavailableUserIds: string[] };
export type MeetingCandidate = TimeInterval & Attendance & { fullAttendance: boolean };

/**
 * Merge each member's intervals so that a meeting covered by back-to-back intervals counts as covered.
 * 按成员合并区间，使由首尾相接的多段区间覆盖的会议也算全程有空。
 */
function mergeByMember(intervals: readonly MemberInterval[]): Map<string, TimeInterval[]> {
  const byMember = new Map<string, TimeInterval[]>();
  const sorted = [...intervals].sort((left, right) => left.startsAt.getTime() - right.startsAt.getTime());
  for (const { userId, startsAt, endsAt } of sorted) {
    const merged = byMember.get(userId) ?? [];
    const previous = merged.at(-1);
    if (previous && startsAt.getTime() <= previous.endsAt.getTime()) {
      if (endsAt > previous.endsAt) previous.endsAt = endsAt;
    } else {
      merged.push({ startsAt, endsAt });
    }
    byMember.set(userId, merged);
  }
  return byMember;
}

/**
 * Split invitees by whether one of their merged intervals covers the entire meeting.
 * 按合并后的区间能否覆盖整场会议，将受邀成员分为能全程参加和不能全程参加两组。
 */
function splitAttendance(byMember: Map<string, TimeInterval[]>, inviteeIds: readonly string[],
                         startsAt: Date, endsAt: Date): Attendance {
  const availableUserIds: string[] = [];
  const unavailableUserIds: string[] = [];
  for (const userId of inviteeIds) {
    // A half-open meeting [startsAt, endsAt) is covered when one interval starts no later and ends no earlier.
    // 左闭右开的会议被覆盖，要求某段区间开始不晚于会议开始、结束不早于会议结束。
    const covered = (byMember.get(userId) ?? []).some((interval) =>
      interval.startsAt.getTime() <= startsAt.getTime() && interval.endsAt.getTime() >= endsAt.getTime());
    (covered ? availableUserIds : unavailableUserIds).push(userId);
  }
  return { availableUserIds, unavailableUserIds };
}

/**
 * Report which invitees can attend one specific meeting for its full duration.
 * Proposed-meeting submission can call this to recheck attendance against current data.
 * 判断哪些受邀成员能全程参加某一场会议。提交拟议会议时可用它按最新数据重新核对出席情况。
 */
export function evaluateAttendance(intervals: readonly MemberInterval[], inviteeIds: readonly string[],
                                   startsAt: Date, endsAt: Date): Attendance {
  return splitAttendance(mergeByMember(intervals), [...new Set(inviteeIds)].sort(), startsAt, endsAt);
}

/**
 * Evaluate every half-hour start in the range and rank meetings of the requested duration.
 * Ranking: full attendance first, then more attendees, then the earlier start.
 * 枚举范围内每个半小时起点，对指定时长的会议排序。
 * 排序规则：全员可到优先，其次可到人数多者优先，最后开始时间早者优先。
 *
 * For example, A is free from 10:00 to 11:00, B from 10:30 to 11:30, and C from 11:00 to 12:00.
 * A one-hour meeting at 10:30 has only B for the full hour, although A and C each cover half of it.
 * 例如 A 有空 10:00–11:00，B 有空 10:30–11:30，C 有空 11:00–12:00。
 * 10:30 开始的一小时会议只有 B 能全程参加，A 和 C 各自只覆盖一半。
 */
export function rankMeetingCandidates({ intervals, inviteeIds, durationMinutes, rangeStartsAt, rangeEndsAt }: {
  intervals: readonly MemberInterval[];
  inviteeIds: readonly string[];
  durationMinutes: number;
  rangeStartsAt: Date;
  rangeEndsAt: Date;
}): MeetingCandidate[] {
  const invitees = [...new Set(inviteeIds)].sort();
  const byMember = mergeByMember(intervals.filter(({ userId }) => invitees.includes(userId)));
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
    const attendance = splitAttendance(byMember, invitees, startsAt, endsAt);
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
