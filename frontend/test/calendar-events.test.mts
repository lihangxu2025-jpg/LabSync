import assert from "node:assert/strict";
import { test } from "node:test";
import { affectsCalendarWeek, affectsCandidates, availabilitySaveAction, parseCalendarChange } from "../src/lib/calendar-events.ts";

test("parses the meeting and availability events the backend sends", () => {
  assert.deepEqual(parseCalendarChange('{"change":"meeting"}'), { change: "meeting" });
  assert.deepEqual(parseCalendarChange('{"change":"availability","weekStart":"2026-11-16"}'),
    { change: "availability", weekStart: "2026-11-16" });
});

test("treats anything else as unknown so the page rereads instead of missing a change", () => {
  for (const data of [undefined, "", "not json", "null", "[]", '{"change":"other"}', '{"change":"availability"}',
    '{"change":"availability","weekStart":"next week"}', '{"change":"availability","weekStart":5}']) {
    assert.deepEqual(parseCalendarChange(data), { change: "unknown" }, String(data));
  }
});

test("the weekly calendar rereads for meetings, unknown changes, and availability of its own week", () => {
  const week = "2026-11-16";
  assert.equal(affectsCalendarWeek({ change: "meeting" }, week), true);
  assert.equal(affectsCalendarWeek({ change: "unknown" }, week), true);
  assert.equal(affectsCalendarWeek({ change: "availability", weekStart: week }, week), true);
  assert.equal(affectsCalendarWeek({ change: "availability", weekStart: "2026-11-23" }, week), false);
});

test("suggested times reread only for saved availability of their week, or an unknown change", () => {
  const week = "2026-11-16";
  assert.equal(affectsCandidates({ change: "availability", weekStart: week }, week), true);
  assert.equal(affectsCandidates({ change: "unknown" }, week), true);
  assert.equal(affectsCandidates({ change: "availability", weekStart: "2026-11-23" }, week), false);
  assert.equal(affectsCandidates({ change: "meeting" }, week), false);
});

test("an uncertain save reconciles the reopened week without applying the old view's result", () => {
  const saved = { key: "project|2026-11-16", load: 1 };
  const otherWeek = { key: "project|2026-11-23", load: 2 };
  const reopened = { key: saved.key, load: 3 };
  assert.equal(availabilitySaveAction(saved, saved, "saved"), "apply");
  assert.equal(availabilitySaveAction(saved, saved, "failed"), "report-and-refresh");
  assert.equal(availabilitySaveAction(saved, otherWeek, "failed"), "ignore");
  assert.equal(availabilitySaveAction(saved, reopened, "failed"), "refresh");
  assert.equal(availabilitySaveAction(saved, reopened, "saved"), "refresh");
});
