import assert from "node:assert/strict";
import { test } from "node:test";
import { tsImport } from "tsx/esm/api";
import {
  attendanceFromSegments, evaluateAttendance, parseCandidateQuery, rankMeetingCandidates,
} from "../dist/calendar/candidates.js";
import { computeOverlapSegments } from "../dist/calendar/overlap.js";
import { parseCalendarWeek } from "../dist/calendar/time.js";

// Use minute offsets from 10:00 Toronto (15:00 UTC in November) so shared boundaries are easy to compare.
const time = (minutes) => new Date(Date.UTC(2026, 10, 24, 15, minutes));
const interval = (userId, start, end) => ({ userId, startsAt: time(start), endsAt: time(end) });
const rank = (intervals, inviteeIds, durationMinutes, rangeStart = 0, rangeEnd = 180) => rankMeetingCandidates({
  segments: computeOverlapSegments(intervals), inviteeIds, durationMinutes,
  rangeStartsAt: time(rangeStart), rangeEndsAt: time(rangeEnd),
});
const attend = (intervals, inviteeIds, start, end) =>
  attendanceFromSegments(computeOverlapSegments(intervals), inviteeIds, time(start), time(end));
const halfHour = 30 * 60 * 1000;

const {
  buildTorontoWeekGrid, calendarCellsPerDay, meetingTimeFromInstant,
  resolveTorontoMeetingTime, selectTorontoMeetingRange, torontoInstants,
} = await tsImport("../../frontend/src/lib/toronto-time.ts", import.meta.url);

test("Toronto meeting input preserves nonexistent wall times and distinguishes repeated candidates", () => {
  assert.deepEqual(resolveTorontoMeetingTime("2027-03-14T02:30"), { input: "2027-03-14T02:30", iso: null });
  assert.equal(resolveTorontoMeetingTime("2027-03-14T03:00").iso, "2027-03-14T07:00:00.000Z");
  const repeated = "2027-11-07T01:30";
  const first = "2027-11-07T05:30:00.000Z";
  const second = "2027-11-07T06:30:00.000Z";
  assert.deepEqual(torontoInstants(repeated), [Date.parse(first), Date.parse(second)]);
  assert.deepEqual(resolveTorontoMeetingTime(repeated), { input: repeated, iso: first, zone: "EDT" });
  assert.deepEqual(meetingTimeFromInstant(second), { input: repeated, iso: second, zone: "EST" });
});

test("Toronto grid displays real half-hours and refuses drags over clock-change slots", () => {
  const sunday = 6 * calendarCellsPerDay;
  const spring = buildTorontoWeekGrid("2027-03-08").cells;
  assert.equal(spring.length, 336);
  assert.equal(spring.flatMap(({ ranges }) => ranges).length, 334);
  assert.deepEqual(spring[sunday + 4], { ranges: [], editable: null });
  assert.deepEqual(spring[sunday + 3], {
    ranges: [{ start: Date.parse("2027-03-14T06:30Z"), end: Date.parse("2027-03-14T07:00Z") }],
    editable: null,
  });
  assert.equal(selectTorontoMeetingRange(spring, sunday + 2, sunday + 6), null);
  assert.equal(selectTorontoMeetingRange(spring, sunday + 6, sunday + 2), null);
  assert.deepEqual(selectTorontoMeetingRange(spring, sunday + 6, sunday + 7), {
    startsAt: "2027-03-14T07:00:00.000Z", endsAt: "2027-03-14T08:00:00.000Z",
  });
  const fall = buildTorontoWeekGrid("2027-11-01").cells;
  assert.equal(fall.flatMap(({ ranges }) => ranges).length, 338);
  assert.equal(fall[sunday + 3].editable, null);
  assert.deepEqual(fall[sunday + 3].ranges.map(({ start }) => new Date(start).toISOString()),
    ["2027-11-07T05:30:00.000Z", "2027-11-07T06:30:00.000Z"]);
  assert.equal(selectTorontoMeetingRange(fall, sunday + 2, sunday + 4), null);
});

/**
 * Independent reference that never builds segments or merges intervals: a member can attend when every
 * half-hour cell of the meeting lies inside one of that member's own raw intervals. Ranking repeats the
 * documented rule. Production code shares nothing with this, so both cannot be wrong in the same way.
 */
function referenceAttendance(intervals, inviteeIds, startsAt, endsAt) {
  const covers = (userId) => {
    for (let cell = startsAt.getTime(); cell < endsAt.getTime(); cell += halfHour) {
      if (!intervals.some((own) => own.userId === userId &&
          own.startsAt.getTime() <= cell && own.endsAt.getTime() >= cell + halfHour)) return false;
    }
    return true;
  };
  const invitees = [...new Set(inviteeIds)].sort();
  return { availableUserIds: invitees.filter(covers), unavailableUserIds: invitees.filter((id) => !covers(id)) };
}
function referenceRank(intervals, inviteeIds, durationMinutes, rangeStartsAt, rangeEndsAt) {
  const candidates = [];
  for (let start = rangeStartsAt.getTime(); start + durationMinutes * 60000 <= rangeEndsAt.getTime(); start += halfHour) {
    const [startsAt, endsAt] = [new Date(start), new Date(start + durationMinutes * 60000)];
    const attendance = referenceAttendance(intervals, inviteeIds, startsAt, endsAt);
    if (attendance.availableUserIds.length) {
      candidates.push({ startsAt, endsAt, ...attendance, fullAttendance: !attendance.unavailableUserIds.length });
    }
  }
  return candidates.sort((left, right) => Number(right.fullAttendance) - Number(left.fullAttendance) ||
    right.availableUserIds.length - left.availableUserIds.length || left.startsAt - right.startsAt);
}
const summary = (candidates) => candidates.map(({ startsAt, availableUserIds, fullAttendance }) =>
  [(startsAt.getTime() - time(0).getTime()) / 60000, availableUserIds.join(""), fullAttendance]);

// A, B, and C are free 10:00–11:00, 10:30–11:30, and 11:00–12:00.
const staggered = [interval("A", 0, 60), interval("B", 30, 90), interval("C", 60, 120)];

test("counts a member only when they cover the full meeting duration", () => {
  // At 10:30, A and C each cover half of the hour, so only B can attend throughout.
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
  assert.deepEqual(rank(staggered, ["A", "B", "C"], 90), []);
});

test("joins back-to-back intervals of one member and ignores members who were not invited", () => {
  const intervals = [interval("A", 0, 30), interval("A", 30, 60), interval("B", 0, 60)];
  assert.deepEqual(summary(rank(intervals, ["A"], 60, 0, 60)), [[0, "A", true]]);
  // Duplicate invitee IDs count once and stay sorted.
  assert.deepEqual(evaluateAttendance(intervals, ["B", "A", "B", "Z"], time(0), time(60)), {
    availableUserIds: ["A", "B"], unavailableUserIds: ["Z"],
  });
});

test("reuses segment member sets within each ranking and preserves order and attendance", () => {
  const intervals = [
    interval("A", 0, 180), interval("B", 30, 150),
    interval("C", 0, 30), interval("C", 60, 90),
    interval("D", 30, 60), interval("D", 120, 180),
  ];
  const inviteeIds = ["B", "A"];
  const overlaps = computeOverlapSegments(intervals);
  const memberReads = overlaps.map(() => 0);
  // Count membership reads while using the same real overlap segments as the normal ranking path.
  const segments = overlaps.map(({ availableUserIds, ...segment }, index) => ({
    ...segment,
    get availableUserIds() {
      memberReads[index]++;
      return availableUserIds;
    },
  }));
  const input = { segments, inviteeIds, durationMinutes: 90, rangeStartsAt: time(0), rangeEndsAt: time(180) };
  const expected = referenceRank(intervals, inviteeIds, 90, time(0), time(180));
  assert.deepEqual(expected.map(({ startsAt }) => startsAt), [time(30), time(60), time(0), time(90)]);

  assert.deepEqual(rankMeetingCandidates(input), expected);
  assert.deepEqual(memberReads, overlaps.map(() => 1));

  // A second ranking with the same input starts with a fresh cache.
  assert.deepEqual(rankMeetingCandidates(input), expected);
  assert.deepEqual(memberReads, overlaps.map(() => 2));
});

test("never starts a meeting that would run past the end of the range", () => {
  const candidates = rank([interval("A", 0, 180)], ["A"], 60, 0, 90);
  assert.deepEqual(summary(candidates), [[0, "A", true], [30, "A", true]]);
});

// Toronto falls back on Sunday 2026-11-01, so 01:00–02:00 local occurs twice and the week is 169 hours long.
test("handles the daylight saving week in absolute time", () => {
  const week = parseCalendarWeek("2026-10-26");
  assert.equal((week.endsAt - week.startsAt) / 3600000, 169);
  const everything = [{ userId: "A", startsAt: week.startsAt, endsAt: week.endsAt }];
  const all = rankMeetingCandidates({
    segments: computeOverlapSegments(everything), inviteeIds: ["A"], durationMinutes: 30,
    rangeStartsAt: week.startsAt, rangeEndsAt: week.endsAt,
  });
  assert.equal(all.length, 169 * 2);

  // A is free 00:00–03:00 local (04:00Z–08:00Z, four real hours). B is free during the repeated 01:30 EST.
  const intervals = [
    { userId: "A", startsAt: new Date("2026-11-01T04:00:00Z"), endsAt: new Date("2026-11-01T08:00:00Z") },
    { userId: "B", startsAt: new Date("2026-11-01T06:30:00Z"), endsAt: new Date("2026-11-01T07:30:00Z") },
  ];
  const ranked = rankMeetingCandidates({
    segments: computeOverlapSegments(intervals), inviteeIds: ["A", "B"], durationMinutes: 60,
    rangeStartsAt: week.startsAt, rangeEndsAt: week.endsAt,
  });
  assert.deepEqual(ranked, referenceRank(intervals, ["A", "B"], 60, week.startsAt, week.endsAt));
  assert.deepEqual(ranked.filter(({ fullAttendance }) => fullAttendance).map(({ startsAt }) => startsAt.toISOString()),
    ["2026-11-01T06:30:00.000Z"]);
  assert.equal(ranked.filter(({ availableUserIds }) => availableUserIds.includes("A")).length, 7);

  // The overlap sweep also works in absolute time across the repeated hour.
  assert.deepEqual(computeOverlapSegments(intervals).map(({ startsAt, endsAt, availableUserIds }) =>
    [startsAt.toISOString(), endsAt.toISOString(), availableUserIds.join("")]), [
    ["2026-11-01T04:00:00.000Z", "2026-11-01T06:30:00.000Z", "A"],
    ["2026-11-01T06:30:00.000Z", "2026-11-01T07:30:00.000Z", "AB"],
    ["2026-11-01T07:30:00.000Z", "2026-11-01T08:00:00.000Z", "A"],
  ]);
});

test("keeps only invitees present in every segment the meeting crosses", () => {
  // 10:00–10:30 has A and B, 10:30–11:00 has B and C. Only B is free for the hour at 10:00.
  const handOff = [interval("A", 0, 30), interval("B", 0, 60), interval("C", 30, 60)];
  assert.deepEqual(attend(handOff, ["A", "B", "C"], 0, 60), { availableUserIds: ["B"], unavailableUserIds: ["A", "C"] });

  // A meeting can start inside one segment and end inside another.
  const nested = [interval("A", 0, 120), interval("B", 30, 120), interval("C", 60, 90)];
  assert.deepEqual(attend(nested, ["A", "B", "C"], 45, 105), { availableUserIds: ["A", "B"], unavailableUserIds: ["C"] });
  assert.deepEqual(attend(nested, ["A", "B", "C"], 60, 90), { availableUserIds: ["A", "B", "C"], unavailableUserIds: [] });

  // Segments that end at startsAt or start at endsAt share no time and do not remove anyone.
  const touching = [interval("A", 0, 30), interval("B", 30, 60), interval("C", 60, 90), interval("B", 60, 90)];
  assert.deepEqual(attend(touching, ["A", "B", "C"], 30, 60), { availableUserIds: ["B"], unavailableUserIds: ["A", "C"] });
});

test("treats a gap at the start, middle, or end as unavailable for everyone", () => {
  // A is free at both ends of 10:00–11:30 but nobody is free 10:30–11:00, so nobody can attend 90 minutes.
  const split = [interval("A", 0, 30), interval("A", 60, 90)];
  assert.deepEqual(attend(split, ["A"], 0, 90), { availableUserIds: [], unavailableUserIds: ["A"] });
  assert.deepEqual(rank(split, ["A"], 90, 0, 90), []);

  const middle = [interval("A", 30, 60)];
  assert.deepEqual(attend(middle, ["A"], 0, 60).availableUserIds, [], "gap before the first segment");
  assert.deepEqual(attend(middle, ["A"], 30, 90).availableUserIds, [], "gap after the last segment");
  assert.deepEqual(attend([], ["A", "B"], 0, 30), { availableUserIds: [], unavailableUserIds: ["A", "B"] });
  assert.throws(() => attend(middle, ["A"], 30, 30), RangeError);
});

test("evaluates only the requested invitees and keeps unknown invitees unavailable", () => {
  const intervals = [interval("A", 0, 60), interval("B", 0, 60), interval("C", 0, 30)];
  assert.deepEqual(summary(rank(intervals, ["C", "B"], 60, 0, 60)), [[0, "B", false]]);
  assert.deepEqual(rank(intervals, ["Z"], 30, 0, 60), []);
  assert.deepEqual(evaluateAttendance(intervals, ["Z", "A"], time(0), time(60)), {
    availableUserIds: ["A"], unavailableUserIds: ["Z"],
  });
});

// Toronto springs forward on Sunday 2026-03-08: 02:00–03:00 local does not exist and the week is 167 hours.
test("handles the spring-forward week and a meeting that ends exactly at the week boundary", () => {
  const week = parseCalendarWeek("2026-03-02");
  assert.equal((week.endsAt - week.startsAt) / 3600000, 167);
  const segments = computeOverlapSegments([{ userId: "A", startsAt: week.startsAt, endsAt: week.endsAt }]);
  const ranked = (durationMinutes) => rankMeetingCandidates({
    segments, inviteeIds: ["A"], durationMinutes, rangeStartsAt: week.startsAt, rangeEndsAt: week.endsAt,
  });
  assert.equal(ranked(30).length, 167 * 2);
  // The last 60-minute candidate ends exactly at next Monday 00:00 local.
  assert.equal(ranked(60).at(-1).endsAt.toISOString(), week.endsAt.toISOString());

  // A is free 01:00–04:00 local on the change day (06:00Z–08:00Z, two real hours); B 03:00–04:00 EDT.
  const intervals = [
    { userId: "A", startsAt: new Date("2026-03-08T06:00:00Z"), endsAt: new Date("2026-03-08T08:00:00Z") },
    { userId: "B", startsAt: new Date("2026-03-08T07:00:00Z"), endsAt: new Date("2026-03-08T08:00:00Z") },
  ];
  const result = rankMeetingCandidates({
    segments: computeOverlapSegments(intervals), inviteeIds: ["A", "B"], durationMinutes: 60,
    rangeStartsAt: week.startsAt, rangeEndsAt: week.endsAt,
  });
  assert.deepEqual(result.map(({ startsAt, availableUserIds }) => [startsAt.toISOString(), availableUserIds.join("")]), [
    ["2026-03-08T07:00:00.000Z", "AB"], ["2026-03-08T06:00:00.000Z", "A"], ["2026-03-08T06:30:00.000Z", "A"],
  ]);
  assert.deepEqual(result, referenceRank(intervals, ["A", "B"], 60, week.startsAt, week.endsAt));
});

// The frontend previews a meeting by intersecting the members of every half-hour cell it covers and
// subtracting them from the roster. This test restates that rule from the calendar plan because the
// frontend has not been written yet; it does not import frontend code.
test("matches the frontend preview rule on generated multi-member schedules", () => {
  // mulberry32 keeps every step within 32-bit integers, so the sequence is exact and repeatable.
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
    // Ranking over the same schedule must match the raw-interval reference for every duration.
    for (const minutes of [30, 60, 90, 120]) {
      assert.deepEqual(rank(intervals, roster, minutes, 0, 14 * 30), referenceRank(intervals, roster, minutes, time(0), time(14 * 30)));
    }

    for (let start = 0; start < 24; start++) {
      for (let cells = 1; cells <= 4; cells++) {
        let available = roster;
        for (let cell = start; cell < start + cells; cell++) {
          available = available.filter((id) => cellMembers(cell).includes(id));
        }
        const [meetingStart, meetingEnd] = [time(start * 30), time((start + cells) * 30)];
        const evaluated = evaluateAttendance(intervals, roster, meetingStart, meetingEnd);
        assert.deepEqual(evaluated, {
          availableUserIds: available, unavailableUserIds: roster.filter((id) => !available.includes(id)),
        });
        // The preview rule above also reads overlapSegments, as production now does. Check the raw intervals too.
        assert.deepEqual(evaluated, referenceAttendance(intervals, roster, meetingStart, meetingEnd));

        // Record which situations this meeting exercised.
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
