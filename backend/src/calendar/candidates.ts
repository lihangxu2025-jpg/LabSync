import { computeOverlapSegments, type MemberInterval, type OverlapSegment } from "./overlap.js";
import { CalendarInputError, type TimeInterval } from "./time.js";

// Candidate start times follow the same half-hour grid as availability input.
export const candidateStepMinutes = 30;
const stepInMilliseconds = candidateStepMinutes * 60 * 1000;

export type Attendance = { availableUserIds: string[]; unavailableUserIds: string[] };
export type MeetingCandidate = TimeInterval & Attendance & { fullAttendance: boolean };

/**
 * Split invitees by whether they are free for the whole half-open meeting [startsAt, endsAt),
 * using segments from computeOverlapSegments(). Invitees keep the order they are given in.
 *
 * Two rules must both hold. Time: the segments that intersect the meeting must cover it without a gap,
 * because the sweep omits spans where nobody is free. Members: an invitee must appear in every one of
 * those segments. A segment that ends at startsAt or starts at endsAt shares no time with the meeting.
 *
 * For example, A and B are free 10:00–10:30 and B and C 10:30–11:00. An hour at 10:00 keeps only B.
 * If A is free 10:00–10:30 and 11:00–11:30 and nobody is free between, 90 minutes at 10:00 keeps nobody.
 */
export function attendanceFromSegments(segments: readonly OverlapSegment[], inviteeIds: readonly string[],
                                       startsAt: Date, endsAt: Date): Attendance {
  return attendanceInRange(segments, inviteeIds, startsAt, endsAt);
}

function attendanceInRange(segments: readonly OverlapSegment[], inviteeIds: readonly string[],
                           startsAt: Date, endsAt: Date,
                           membersBySegment?: Map<OverlapSegment, ReadonlySet<string>>): Attendance {
  const [start, end] = [startsAt.getTime(), endsAt.getTime()];
  if (!(start < end)) throw new RangeError("A meeting must end after it starts.");

  // Segments are sorted and disjoint, so binary search finds the first one that ends after the meeting starts.
  let low = 0;
  let high = segments.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (segments[middle].endsAt.getTime() <= start) low = middle + 1;
    else high = middle;
  }

  // Walk forward from startsAt. A segment that starts after the cursor leaves a gap nobody covers.
  let available = [...inviteeIds];
  let cursor = start;
  for (let index = low; index < segments.length && cursor < end && available.length > 0; index++) {
    const segment = segments[index];
    if (segment.startsAt.getTime() > cursor) break;
    // Index all members available in this segment so later candidate starts can reuse the same Set.
    let present = membersBySegment?.get(segment);
    if (!present) {
      present = new Set(segment.availableUserIds);
      membersBySegment?.set(segment, present);
    }
    available = available.filter((id) => present.has(id));
    cursor = segment.endsAt.getTime();
  }
  // Stopping before endsAt means a gap at the start, middle, or end, or that every invitee dropped out.
  if (cursor < end) available = [];

  const attending = new Set(available);
  return { availableUserIds: available, unavailableUserIds: inviteeIds.filter((id) => !attending.has(id)) };
}

/**
 * Report which invitees can attend one specific meeting for its full duration.
 * Proposed-meeting submission can call this to recheck attendance against current data.
 * It builds segments once for this single check. Batch ranking passes shared segments instead.
 */
export function evaluateAttendance(intervals: readonly MemberInterval[], inviteeIds: readonly string[],
                                   startsAt: Date, endsAt: Date): Attendance {
  return attendanceFromSegments(computeOverlapSegments(intervals), [...new Set(inviteeIds)].sort(), startsAt, endsAt);
}

/**
 * Evaluate every half-hour start in the range and rank meetings of the requested duration.
 * Ranking: full attendance first, then more attendees, then the earlier start.
 * The caller computes the segments once from one snapshot; every start reuses them.
 *
 * For example, A is free from 10:00 to 11:00, B from 10:30 to 11:30, and C from 11:00 to 12:00.
 * A one-hour meeting at 10:30 has only B for the full hour, although A and C each cover half of it.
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
  // Candidate starts in this call share one overlap snapshot and one cache keyed by segment identity.
  // Keeping it here gives each later ranking a fresh cache for its own availability snapshot.
  const membersBySegment = new Map<OverlapSegment, ReadonlySet<string>>();

  // Step in absolute time. Toronto offsets are whole hours, so steps from local midnight stay on :00 and :30,
  // and a daylight saving week naturally has two more or two fewer starts.
  for (let start = rangeStartsAt.getTime(); start + durationInMilliseconds <= rangeEndsAt.getTime();
       start += stepInMilliseconds) {
    const startsAt = new Date(start);
    const endsAt = new Date(start + durationInMilliseconds);
    const attendance = attendanceInRange(segments, invitees, startsAt, endsAt, membersBySegment);
    // Starts where no invitee can attend carry no information and are omitted.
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
