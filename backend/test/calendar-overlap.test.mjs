import assert from "node:assert/strict";
import { test } from "node:test";
import { computeOverlapSegments } from "../dist/calendar/overlap.js";

// Use minute offsets so the expected times and shared boundaries are easy to compare.
// 用分钟偏移表示时间，方便核对区间及相接的端点。
const time = (minutes) => new Date(Date.UTC(2026, 10, 24, 15, minutes));
const interval = (userId, start, end) => ({ userId, startsAt: time(start), endsAt: time(end) });
const segment = (start, end, ...availableUserIds) => ({ startsAt: time(start), endsAt: time(end), availableUserIds });

// Equal attendance counts can have different members and must remain separate.
// 人数相同但成员不同时，应返回两个独立片段。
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
// 首尾相接的区间没有共同空闲，无人有空的间隙不生成片段。
test("uses half-open boundaries and omits gaps and empty input", () => {
  assert.deepEqual(computeOverlapSegments([]), []);
  assert.deepEqual(computeOverlapSegments([
    interval("A", 0, 30), interval("B", 30, 60), interval("B", 90, 120),
  ]), [segment(0, 30, "A"), segment(30, 60, "B"), segment(90, 120, "B")]);
});

// Duplicate and nested intervals count once, and an unchanged roster can span multiple endpoints.
// 同一成员的重复和嵌套区间只计一次，成员集合不变时可跨多个端点合并。
test("merges adjacent spans and keeps a member active through nested intervals", () => {
  assert.deepEqual(computeOverlapSegments([
    interval("A", 0, 120), interval("A", 0, 120), interval("A", 30, 60),
    interval("B", 30, 60), interval("B", 60, 90),
  ]), [segment(0, 30, "A"), segment(30, 90, "A", "B"), segment(90, 120, "A")]);
});
