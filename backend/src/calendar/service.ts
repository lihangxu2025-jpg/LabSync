import { randomUUID } from "node:crypto";
import { prisma } from "../db.js";
import type { Prisma } from "../generated/prisma/client.js";
import { rankMeetingCandidates, type CandidateQuery } from "./candidates.js";
import { computeOverlapSegments } from "./overlap.js";
import { CalendarInputError, calendarTimeZone, type CalendarWeek, type TimeInterval } from "./time.js";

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
 * 保存期间锁定成员关系，若成员已被移除则返回失败。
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
 * 在提交者所在的项目中保存一条拟议会议。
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
 * 仅当提出者仍是项目成员时，记录其首次取消请求。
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
 * 在同一个数据库事务中替换某位成员的整周空闲区间。
 */
export function replaceAvailability(projectId: string, userId: string, week: CalendarWeek, intervals: TimeInterval[]) {
  return prisma.$transaction(async (tx) => {
    if (!(await lockProjectMembership(tx, projectId, userId))) return null;

    // PostgreSQL locks the same submission row on conflict, including concurrent first submissions.
    // 发生唯一键冲突时由 PostgreSQL 锁住同一条提交记录，包括并发首次提交的情况。
    const [submission] = await tx.$queryRaw<{ id: string; updatedAt: Date }[]>`
      INSERT INTO "AvailabilitySubmission" ("id", "projectId", "userId", "weekStart", "updatedAt")
      VALUES (${randomUUID()}, ${projectId}, ${userId}, ${week.weekStart}::date, clock_timestamp() AT TIME ZONE 'UTC')
      ON CONFLICT ("projectId", "weekStart", "userId") DO UPDATE
      SET "updatedAt" = clock_timestamp() AT TIME ZONE 'UTC'
      RETURNING "id", "updatedAt"
    `;

    // An empty submission keeps its parent row and removes all of its intervals.
    // 空提交保留提交记录，并清除其下的全部区间。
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
 * 在调用方传入的事务中读取两个周历接口共用的数据：复核当前用户仍属于项目，再读取成员名单、
 * 本周的回复状态和本周的空闲区间。用户已不是成员时返回 null。本函数不另开事务。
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
  // 提交状态以提交记录为准，包含明确提交了零段区间的成员。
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
 * 从同一个数据库快照读取已授权项目的周历。
 */
export async function readCalendar(projectId: string, userId: string, week: CalendarWeek) {
  const calendar = await prisma.$transaction(async (tx) => {
    const snapshot = await readWeekSnapshot(tx, projectId, userId, week);
    if (!snapshot) return null;

    // Use half-open overlap to find active meetings and return their original times.
    // 按左闭右开的边界查找相交且有效的会议，并返回其原始起止时间。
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
  // 读事务结束后，用即将返回给调用方的同一批空闲区间计算重叠片段。
  if (!calendar) return null;
  return { ...calendar, overlapSegments: computeOverlapSegments(calendar.availability) };
}

/**
 * Rank meeting start times for the requested week from one database snapshot of its own.
 * The ranking and the returned reply status both come from that snapshot, so the client can explain
 * every candidate without a second request. Proposed meetings are not read.
 * 基于本次请求自己的一个数据库快照，为所请求的周次排序会议候选时间。
 * 排序和返回的回复状态都来自这一快照，客户端无需再发请求即可解释每个候选。不读取拟议会议。
 */
export async function readMeetingCandidates(projectId: string, userId: string, week: CalendarWeek,
                                            { durationMinutes, inviteeIds, limit }: CandidateQuery) {
  const snapshot = await prisma.$transaction((tx) => readWeekSnapshot(tx, projectId, userId, week),
    { isolationLevel: "RepeatableRead" });
  if (!snapshot) return null;

  // Default to the whole roster. Explicit invitees must belong to this project.
  // 默认邀请全体成员。显式指定的受邀成员必须属于本项目。
  const rosterIds = snapshot.members.map((member) => member.userId);
  const invitees = inviteeIds ?? rosterIds;
  if (invitees.some((id) => !rosterIds.includes(id))) {
    throw new CalendarInputError("Every userId must belong to this project.");
  }

  // Build the overlap segments once; every half-hour start reuses them.
  // 只生成一次重叠片段，所有半小时起点共用。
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
    // 全组成员及本周回复状态，与排序来自同一快照，即使只邀请了部分成员也返回全组。
    // 客户端用它解释每个候选，并列出可筛选的成员。
    members: snapshot.members,
    // Tell the client explicitly when no start lets every invitee attend for the full duration.
    // This is computed before the list is cut to the limit.
    // 没有任何起点能让全体受邀成员全程参加时，明确告知客户端。在按 limit 截断之前计算。
    hasFullAttendance: ranked.some((candidate) => candidate.fullAttendance),
    candidates: ranked.slice(0, limit),
  };
}
