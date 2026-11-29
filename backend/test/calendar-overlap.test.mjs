import assert from "node:assert/strict";
import { test } from "node:test";
import { computeOverlapSegments } from "../dist/calendar/overlap.js";

// Use minute offsets so the expected times and shared boundaries are easy to compare.
const time = (minutes) => new Date(Date.UTC(2026, 10, 24, 15, minutes));
const interval = (userId, start, end) => ({ userId, startsAt: time(start), endsAt: time(end) });
const segment = (start, end, ...availableUserIds) => ({ startsAt: time(start), endsAt: time(end), availableUserIds });

// Equal attendance counts can have different members and must remain separate.
test("returns stable member lists for three intersecting schedules", () => {
  const input = [interval("C", 60, 120), interval("B", 30, 90), interval("A", 0, 60)];
  assert.deepEqual(computeOverlapSegments(input), [
    segment(0, 30, "A"),
    segment(30, 60, "A", "B"),
    segment(60, 90, "B", "C"),
    segment(90, 120, "C"),
  ]);
  assert.deepEqual(computeOverlapSegments([...input].reverse()), computeOverlapSegments(input));
});

// Touching spans share no time, and a gap is not an available segment.
test("uses half-open boundaries and omits gaps and empty input", () => {
  assert.deepEqual(computeOverlapSegments([]), []);
  assert.deepEqual(computeOverlapSegments([
    interval("A", 0, 30), interval("B", 30, 60), interval("B", 90, 120),
  ]), [segment(0, 30, "A"), segment(30, 60, "B"), segment(90, 120, "B")]);
});

// Duplicate and nested intervals count once, and an unchanged roster can span multiple endpoints.
test("merges adjacent spans and keeps a member active through nested intervals", () => {
  assert.deepEqual(computeOverlapSegments([
    interval("A", 0, 120), interval("A", 0, 120), interval("A", 30, 60),
    interval("B", 30, 60), interval("B", 60, 90),
  ]), [segment(0, 30, "A"), segment(30, 90, "A", "B"), segment(90, 120, "A")]);
});
