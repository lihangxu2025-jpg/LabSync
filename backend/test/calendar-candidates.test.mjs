import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateAttendance, parseCandidateQuery, rankMeetingCandidates } from "../dist/calendar/candidates.js";
import { computeOverlapSegments } from "../dist/calendar/overlap.js";
import { parseCalendarWeek } from "../dist/calendar/time.js";

// Use minute offsets from 10:00 Toronto (15:00 UTC in November) so shared boundaries are easy to compare.
// 以多伦多 10:00（十一月为 UTC 15:00）为基准的分钟偏移表示时间，方便核对相接的端点。
const time = (minutes) => new Date(Date.UTC(2026, 10, 24, 15, minutes));
const interval = (userId, start, end) => ({ userId, startsAt: time(start), endsAt: time(end) });
const rank = (intervals, inviteeIds, durationMinutes, rangeStart = 0, rangeEnd = 180) => rankMeetingCandidates({
  intervals, inviteeIds, durationMinutes, rangeStartsAt: time(rangeStart), rangeEndsAt: time(rangeEnd),
});
const summary = (candidates) => candidates.map(({ startsAt, availableUserIds, fullAttendance }) =>
  [(startsAt.getTime() - time(0).getTime()) / 60000, availableUserIds.join(""), fullAttendance]);

// A, B, and C are free 10:00–11:00, 10:30–11:30, and 11:00–12:00.
// A、B、C 分别在 10:00–11:00、10:30–11:30、11:00–12:00 有空。
const staggered = [interval("A", 0, 60), interval("B", 30, 90), interval("C", 60, 120)];

test("counts a member only when they cover the full meeting duration", () => {
  // At 10:30, A and C each cover half of the hour, so only B can attend throughout.
  // 10:30 开始时 A、C 各覆盖半小时，只有 B 能全程参加。
  const atHalfPast = rank(staggered, ["A", "B", "C"], 60).find(({ startsAt }) => startsAt.getTime() === time(30).getTime());
  assert.deepEqual(atHalfPast.availableUserIds, ["B"]);
  assert.deepEqual(atHalfPast.unavailableUserIds, ["A", "C"]);
  assert.equal(atHalfPast.fullAttendance, false);
});

test("ranks full attendance, then attendee count, then the earlier start", () => {
  const intervals = [...staggered, interval("A", 120, 180), interval("B", 120, 180), interval("C", 150, 180)];
  assert.deepEqual(summary(rank(intervals, ["A", "B", "C"], 30)), [
    [150, "ABC", true],
    [30, "AB", false], [60, "BC", false], [120, "AB", false],
    [0, "A", false], [90, "C", false],
  ]);
});

test("reports no full-attendance option and omits starts where nobody can attend", () => {
  const hour = rank(staggered, ["A", "B", "C"], 60);
  assert.ok(hour.length > 0 && hour.every(({ fullAttendance }) => !fullAttendance));
  // Each member is free for exactly one hour, so nobody can cover 90 minutes.
  // 每人只连续空闲一小时，没有人能覆盖 90 分钟，因此结果为空。
  assert.deepEqual(rank(staggered, ["A", "B", "C"], 90), []);
});

test("joins back-to-back intervals of one member and ignores members who were not invited", () => {
  const intervals = [interval("A", 0, 30), interval("A", 30, 60), interval("B", 0, 60)];
  assert.deepEqual(summary(rank(intervals, ["A"], 60, 0, 60)), [[0, "A", true]]);
  // Duplicate invitee IDs count once and stay sorted.
  // 重复的受邀成员 ID 只计一次，并按顺序返回。
  assert.deepEqual(evaluateAttendance(intervals, ["B", "A", "B", "Z"], time(0), time(60)), {
    availableUserIds: ["A", "B"], unavailableUserIds: ["Z"],
  });
});

test("never starts a meeting that would run past the end of the range", () => {
  const candidates = rank([interval("A", 0, 180)], ["A"], 60, 0, 90);
  assert.deepEqual(summary(candidates), [[0, "A", true], [30, "A", true]]);
});

// Toronto falls back on Sunday 2026-11-01, so 01:00–02:00 local occurs twice and the week is 169 hours long.
// 多伦多在 2026-11-01（周日）回拨时钟，当地 01:00–02:00 出现两次，这一周共 169 小时。
test("handles the daylight saving week in absolute time", () => {
  const week = parseCalendarWeek("2026-10-26");
  assert.equal((week.endsAt - week.startsAt) / 3600000, 169);
  const everything = [{ userId: "A", startsAt: week.startsAt, endsAt: week.endsAt }];
  const all = rankMeetingCandidates({
    intervals: everything, inviteeIds: ["A"], durationMinutes: 30, rangeStartsAt: week.startsAt, rangeEndsAt: week.endsAt,
  });
  assert.equal(all.length, 169 * 2);

  // A is free 00:00–03:00 local (04:00Z–08:00Z, four real hours). B is free during the repeated 01:30 EST.
  // A 在当地 00:00–03:00 有空（04:00Z–08:00Z，实际四小时）。B 在第二次出现的 01:30（EST）有空。
  const intervals = [
    { userId: "A", startsAt: new Date("2026-11-01T04:00:00Z"), endsAt: new Date("2026-11-01T08:00:00Z") },
    { userId: "B", startsAt: new Date("2026-11-01T06:30:00Z"), endsAt: new Date("2026-11-01T07:30:00Z") },
  ];
  const ranked = rankMeetingCandidates({
    intervals, inviteeIds: ["A", "B"], durationMinutes: 60, rangeStartsAt: week.startsAt, rangeEndsAt: week.endsAt,
  });
  assert.deepEqual(ranked.filter(({ fullAttendance }) => fullAttendance).map(({ startsAt }) => startsAt.toISOString()),
    ["2026-11-01T06:30:00.000Z"]);
  assert.equal(ranked.filter(({ availableUserIds }) => availableUserIds.includes("A")).length, 7);

  // The overlap sweep also works in absolute time across the repeated hour.
  // 重叠计算在重复的那一小时同样按绝对时间处理。
  assert.deepEqual(computeOverlapSegments(intervals).map(({ startsAt, endsAt, availableUserIds }) =>
    [startsAt.toISOString(), endsAt.toISOString(), availableUserIds.join("")]), [
    ["2026-11-01T04:00:00.000Z", "2026-11-01T06:30:00.000Z", "A"],
    ["2026-11-01T06:30:00.000Z", "2026-11-01T07:30:00.000Z", "AB"],
    ["2026-11-01T07:30:00.000Z", "2026-11-01T08:00:00.000Z", "A"],
  ]);
});

// The frontend previews a meeting by intersecting the members of every half-hour cell it covers and
// subtracting them from the roster. This test restates that rule from the calendar plan because the
// frontend has not been written yet; it does not import frontend code.
// 前端预览会议时，对会议覆盖的每个半小时格取有空成员的交集，再用组员名单减去这些人得到来不了的成员。
// 前端代码尚未实现，本测试按周历规划重写了这条规则，并未调用实际前端代码。
test("matches the frontend preview rule on generated multi-member schedules", () => {
  // mulberry32 keeps every step within 32-bit integers, so the sequence is exact and repeatable.
  // mulberry32 每一步都在 32 位整数内运算，序列精确且可重复。
  let seed = 20261119;
  const random = (n) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let value = Math.imul(seed ^ (seed >>> 15), seed | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) % n;
  };
  const roster = ["A", "B", "C", "D"];
  const seen = { multiMember: 0, fullRoster: 0, joinedBackToBack: 0, brokenByGap: 0 };

  for (let round = 0; round < 200; round++) {
    // Each member gets a chain of one to three intervals. The step between intervals is zero
    // (back-to-back) or one to two cells (a gap), and lengths are one to four cells.
    // 每位成员生成一到三段相连的区间。相邻两段之间间隔零格（首尾相接）或一到两格（断档），每段长一到四格。
    const intervals = [];
    for (const userId of roster) {
      let cell = random(6);
      for (let count = 1 + random(3); count > 0; count--) {
        const length = 1 + random(4);
        intervals.push(interval(userId, cell * 30, (cell + length) * 30));
        cell += length + random(3);
      }
    }
    const segments = computeOverlapSegments(intervals);
    const cellMembers = (cell) => segments.find(({ startsAt, endsAt }) =>
      startsAt <= time(cell * 30) && endsAt >= time(cell * 30 + 30))?.availableUserIds ?? [];

    // Check every meeting of one to four cells that starts in the first 24 cells.
    // 检查前 24 格内起始、长度为一到四格的每一场会议。
    for (let start = 0; start < 24; start++) {
      for (let cells = 1; cells <= 4; cells++) {
        let available = roster;
        for (let cell = start; cell < start + cells; cell++) {
          available = available.filter((id) => cellMembers(cell).includes(id));
        }
        const [meetingStart, meetingEnd] = [time(start * 30), time((start + cells) * 30)];
        assert.deepEqual(evaluateAttendance(intervals, roster, meetingStart, meetingEnd), {
          availableUserIds: available, unavailableUserIds: roster.filter((id) => !available.includes(id)),
        });

        // Record which situations this meeting exercised.
        // 记录这场会议覆盖到的情形。
        const own = (id) => intervals.filter(({ userId }) => userId === id);
        if (available.length >= 2) seen.multiMember++;
        if (available.length === roster.length) seen.fullRoster++;
        if (available.some((id) => !own(id).some(({ startsAt, endsAt }) => startsAt <= meetingStart && endsAt >= meetingEnd))) {
          seen.joinedBackToBack++;
        }
        if (roster.some((id) => !available.includes(id) &&
            own(id).some(({ startsAt, endsAt }) => startsAt <= meetingStart && endsAt > meetingStart) &&
            own(id).some(({ startsAt, endsAt }) => startsAt > meetingStart && startsAt < meetingEnd))) {
          seen.brokenByGap++;
        }
      }
    }
  }

  // 19,200 meetings are checked. The fixed seed currently yields 2,241 / 99 / 982 / 996 of these situations.
  // The minimums sit near half of that, so a generator that stops producing them fails the test.
  // 共检查 19,200 场会议。当前固定种子下四种情形分别出现 2,241 / 99 / 982 / 996 次。
  // 下限约为实际次数的一半，生成器若不再产生这些情形，测试就会失败。
  const minimums = { multiMember: 1000, fullRoster: 50, joinedBackToBack: 500, brokenByGap: 500 };
  for (const [situation, minimum] of Object.entries(minimums)) {
    assert.ok(seen[situation] >= minimum, `${situation} occurred ${seen[situation]} times, expected at least ${minimum}`);
  }
});

test("validates the candidate query", () => {
  assert.deepEqual(parseCandidateQuery({ durationMinutes: "60" }), { durationMinutes: 60, inviteeIds: null, limit: 10 });
  assert.deepEqual(parseCandidateQuery({ durationMinutes: "90", userIds: "b, a,b", limit: "3" }),
    { durationMinutes: 90, inviteeIds: ["b", "a"], limit: 3 });
  for (const query of [
    {}, { durationMinutes: "0" }, { durationMinutes: "45" }, { durationMinutes: "1470" }, { durationMinutes: "6e1" },
    { durationMinutes: "60", userIds: "a,,b" }, { durationMinutes: "60", userIds: ["a", "b"] },
    { durationMinutes: "60", limit: "0" }, { durationMinutes: "60", limit: "101" },
  ]) {
    assert.throws(() => parseCandidateQuery(query), { name: "Error" }, JSON.stringify(query));
  }
});
