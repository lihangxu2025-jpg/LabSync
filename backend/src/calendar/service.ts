import { randomUUID } from "node:crypto";
import { prisma } from "../db.js";
import type { Prisma } from "../generated/prisma/client.js";
import { rankMeetingCandidates, type CandidateQuery } from "./candidates.js";
import { computeOverlapSegments } from "./overlap.js";
import { calendarTimeZone, type CalendarWeek, type TimeInterval } from "./time.js";

const meetingSlotSelect = {
  id: true,
  createdBy: true,
  startsAt: true,
  endsAt: true,
  creator: { select: { name: true } },
} satisfies Prisma.MeetingSlotSelect;

function meetingSlotResponse({ creator, ...meeting }: Prisma.MeetingSlotGetPayload<{ select: typeof meetingSlotSelect }>) {
  return { ...meeting, createdByName: creator.name };
}

/**
 * Keep the membership in place until the write commits, or report that it has already been removed.
 */
async function lockProjectMembership(tx: Prisma.TransactionClient, projectId: string, userId: string) {
  const [member] = await tx.$queryRaw<{ userId: string }[]>`
    SELECT "userId" FROM "ProjectMember"
    WHERE "projectId" = ${projectId} AND "userId" = ${userId}
    FOR KEY SHARE
  `;
  return Boolean(member);
}

/**
 * Save one proposed meeting in the submitter's project.
 */
export function createMeetingSlot(projectId: string, userId: string, interval: TimeInterval) {
  return prisma.$transaction(async (tx) => {
    if (!(await lockProjectMembership(tx, projectId, userId))) return null;

    const meeting = await tx.meetingSlot.create({
      data: { projectId, createdBy: userId, startsAt: interval.startsAt, endsAt: interval.endsAt },
      select: meetingSlotSelect,
    });
    return meetingSlotResponse(meeting);
  }, { isolationLevel: "ReadCommitted" });
}

/**
 * Record the first cancellation requested by the proposer while they are a project member.
 */
export function cancelMeetingSlot(projectId: string, userId: string, meetingId: string) {
  return prisma.$transaction(async (tx) => {
    if (!(await lockProjectMembership(tx, projectId, userId))) return "forbidden";

    const { count } = await tx.meetingSlot.updateMany({
      where: { id: meetingId, projectId, createdBy: userId, cancelledAt: null },
      data: { cancelledAt: new Date() },
    });
    if (count) return "cancelled";

    const meeting = await tx.meetingSlot.findUnique({
      where: { id: meetingId, projectId },
      select: { createdBy: true },
    });
    if (!meeting) return "not-found";
    return meeting.createdBy === userId ? "already-cancelled" : "forbidden";
  }, { isolationLevel: "ReadCommitted" });
}

/**
 * Replace one member's weekly availability in a single database transaction.
 */
export function replaceAvailability(projectId: string, userId: string, week: CalendarWeek, intervals: TimeInterval[]) {
  return prisma.$transaction(async (tx) => {
    if (!(await lockProjectMembership(tx, projectId, userId))) return null;

    // PostgreSQL locks the same submission row on conflict, including concurrent first submissions.
    const [submission] = await tx.$queryRaw<{ id: string; updatedAt: Date }[]>`
      INSERT INTO "AvailabilitySubmission" ("id", "projectId", "userId", "weekStart", "updatedAt")
      VALUES (${randomUUID()}, ${projectId}, ${userId}, ${week.weekStart}::date, clock_timestamp() AT TIME ZONE 'UTC')
      ON CONFLICT ("projectId", "weekStart", "userId") DO UPDATE
      SET "updatedAt" = clock_timestamp() AT TIME ZONE 'UTC'
      RETURNING "id", "updatedAt"
    `;

    // An empty submission keeps its parent row and removes all of its intervals.
    await tx.availabilityInterval.deleteMany({ where: { submissionId: submission.id } });
    if (intervals.length) {
      await tx.availabilityInterval.createMany({
        data: intervals.map((interval) => ({ ...interval, submissionId: submission.id })),
      });
    }
    return { weekStart: week.weekStart, intervals, updatedAt: submission.updatedAt };
  }, { isolationLevel: "ReadCommitted" });
}

/**
 * Read what both calendar endpoints share, inside the caller's transaction: recheck that the user still
 * belongs to the project, then load the roster with this week's reply status and the week's availability.
 * Returns null when the user is no longer a member. It never opens a transaction of its own.
 */
async function readWeekSnapshot(tx: Prisma.TransactionClient, projectId: string, userId: string, week: CalendarWeek) {
  const roster = await tx.projectMember.findMany({
    where: { projectId },
    orderBy: [{ user: { name: "asc" } }, { userId: "asc" }],
    select: {
      userId: true,
      user: { select: { name: true } },
      submissions: { where: { weekStart: week.date }, select: { id: true } },
    },
  });
  if (!roster.some((member) => member.userId === userId)) return null;

  // Submission state comes from the parent row, including members with zero intervals.
  const members = roster.map((member) => ({
    userId: member.userId,
    name: member.user.name,
    hasSubmitted: member.submissions.length > 0,
  }));
  const intervals = await tx.availabilityInterval.findMany({
    where: { submission: { projectId, weekStart: week.date } },
    orderBy: [{ startsAt: "asc" }, { submission: { userId: "asc" } }],
    select: { startsAt: true, endsAt: true, submission: { select: { userId: true } } },
  });
  return {
    members,
    availability: intervals.map(({ submission, ...interval }) => ({ userId: submission.userId, ...interval })),
  };
}

/**
 * Load the authorized project's calendar from a single database snapshot.
 */
export async function readCalendar(projectId: string, userId: string, week: CalendarWeek) {
  const calendar = await prisma.$transaction(async (tx) => {
    const snapshot = await readWeekSnapshot(tx, projectId, userId, week);
    if (!snapshot) return null;

    // Use half-open overlap to find active meetings and return their original times.
    const meetings = await tx.meetingSlot.findMany({
      where: { projectId, cancelledAt: null, startsAt: { lt: week.endsAt }, endsAt: { gt: week.startsAt } },
      orderBy: [{ startsAt: "asc" }, { id: "asc" }],
      select: meetingSlotSelect,
    });
    return {
      projectId,
      weekStart: week.weekStart,
      timeZone: calendarTimeZone,
      members: snapshot.members,
      availability: snapshot.availability,
      meetingSlots: meetings.map(meetingSlotResponse),
    };
  }, { isolationLevel: "RepeatableRead" });

  // Derive segments from the exact intervals returned to the caller after the read transaction closes.
  if (!calendar) return null;
  return { ...calendar, overlapSegments: computeOverlapSegments(calendar.availability) };
}

/**
 * Rank meeting start times for the requested week from one database snapshot of its own.
 * The ranking and the returned reply status both come from that snapshot, so the client can explain
 * every candidate without a second request. Proposed meetings are not read.
 */
export async function readMeetingCandidates(projectId: string, userId: string, week: CalendarWeek,
                                            { durationMinutes, inviteeIds, limit }: CandidateQuery) {
  const snapshot = await prisma.$transaction((tx) => readWeekSnapshot(tx, projectId, userId, week),
    { isolationLevel: "RepeatableRead" });
  if (!snapshot) return null;

  // Default to the whole roster. Explicit invitees must belong to this project.
  const rosterIds = snapshot.members.map((member) => member.userId);
  const invitees = inviteeIds ?? rosterIds;
  if (invitees.some((id) => !rosterIds.includes(id))) {
    return { invalidInvitees: true, members: snapshot.members } as const;
  }

  // Build the overlap segments once; every half-hour start reuses them.
  const ranked = rankMeetingCandidates({
    segments: computeOverlapSegments(snapshot.availability),
    inviteeIds: invitees,
    durationMinutes,
    rangeStartsAt: week.startsAt,
    rangeEndsAt: week.endsAt,
  });
  return {
    projectId,
    weekStart: week.weekStart,
    timeZone: calendarTimeZone,
    durationMinutes,
    inviteeIds: [...invitees].sort(),
    // The whole roster with this week's reply status, from the same snapshot as the ranking, even when
    // only some members are invited. Clients use it to explain each candidate and to list filter choices.
    members: snapshot.members,
    // Tell the client explicitly when no start lets every invitee attend for the full duration.
    // This is computed before the list is cut to the limit.
    hasFullAttendance: ranked.some((candidate) => candidate.fullAttendance),
    candidates: ranked.slice(0, limit),
  };
}
