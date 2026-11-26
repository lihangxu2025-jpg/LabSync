import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import { tsImport } from "tsx/esm/api";

const weekStart = "2026-11-23";
const morning = { startsAt: "2026-11-24T15:00:00.000Z", endsAt: "2026-11-24T16:00:00.000Z" };
const afternoon = { startsAt: "2026-11-24T19:00:00.000Z", endsAt: "2026-11-24T20:00:00.000Z" };
const evening = { startsAt: "2026-11-24T23:00:00.000Z", endsAt: "2026-11-25T00:00:00.000Z" };

// The result page's card grouping, imported from the frontend so the Issue #8 case checks the code users see.
// 从前端导入结果页的卡片分组逻辑，使 Issue #8 用例验证用户实际看到的代码。
const { groupCandidateMembers } = await tsImport("../../../frontend/src/lib/candidate-attendance.ts", import.meta.url);

/**
 * Exercise calendar APIs through the real same-origin Next.js rewrite.
 * 通过实际的 Next.js 同源转发验证周历接口。
 */
export async function testCalendarAvailability(t, { db, origin, groupA, groupB, a, b, register }) {
  /**
   * Send a cookie-authenticated request and assert its JSON status contract.
   * 使用 Cookie 发出请求并校验 JSON 响应和状态码。
   */
  async function request(projectId, suffix, user, status, options = {}) {
    const headers = new Headers(options.headers);
    if (user) headers.set("Cookie", user.cookie);
    const response = await fetch(`${origin}/api/projects/${projectId}/calendar${suffix}`, {
      ...options,
      headers,
      signal: AbortSignal.timeout(10_000),
    });
    assert.equal(response.status, status);
    assert.equal(response.headers.get("cache-control"), "no-store");
    if (status === 204) {
      assert.equal(await response.text(), "");
      return;
    }
    const result = await response.json();
    if (status >= 400) assert.equal(typeof result.error, "string");
    return result;
  }

  // Use one request builder to keep each case focused on the input under test.
  // 公用请求构造逻辑，让每个用例聚焦于要验证的输入。
  const read = (projectId, user, week = weekStart, status = 200) =>
    request(projectId, `?weekStart=${encodeURIComponent(week)}`, user, status);
  const write = (projectId, user, payload, status = 200, requestOrigin = origin) =>
    request(projectId, "/availability", user, status, {
      method: "PUT",
      headers: { "content-type": "application/json", ...(requestOrigin ? { Origin: requestOrigin } : {}) },
      body: JSON.stringify(payload),
    });
  const save = (projectId, user, intervals, week = weekStart) => write(projectId, user, { weekStart: week, intervals });
  const propose = (projectId, user, interval, status = 201, requestOrigin = origin) =>
    request(projectId, "/meetings", user, status, {
      method: "POST",
      headers: { "content-type": "application/json", ...(requestOrigin ? { Origin: requestOrigin } : {}) },
      body: JSON.stringify(interval),
    });
  const cancel = (projectId, user, meetingId, status = 204, requestOrigin = origin) =>
    request(projectId, `/meetings/${encodeURIComponent(meetingId)}`, user, status, {
      method: "DELETE",
      headers: requestOrigin ? { Origin: requestOrigin } : {},
    });

  await t.test("stores each member's weekly availability and distinguishes empty from unsubmitted", async () => {
    const blank = await read(groupA, a);
    assert.deepEqual(blank, {
      projectId: groupA,
      weekStart,
      timeZone: "America/Toronto",
      members: [
        { userId: a.userId, name: "A", hasSubmitted: false },
        { userId: b.userId, name: "B", hasSubmitted: false },
      ],
      availability: [],
      meetingSlots: [],
      overlapSegments: [],
    });

    // Send an unsorted mix of offset, duplicate, adjacent, and overlapping intervals.
    // 提交未排序的带偏移、重复、相邻和重叠区间。
    const extendedMorning = { ...morning, endsAt: "2026-11-24T17:00:00.000Z" };
    const saved = await save(groupA, a, [
      afternoon,
      { startsAt: "2026-11-24T11:30:00-05:00", endsAt: "2026-11-24T12:00:00-05:00" },
      morning,
      { startsAt: "2026-11-24T15:30Z", endsAt: "2026-11-24T16:30Z" },
      morning,
    ]);
    assert.equal(saved.weekStart, weekStart);
    assert.deepEqual(saved.intervals, [extendedMorning, afternoon]);
    assert.equal(new Date(saved.updatedAt).toISOString(), saved.updatedAt);
    await save(groupA, b, [evening]);
    assert.deepEqual((await read(groupA, b)).availability, [
      { userId: a.userId, ...extendedMorning }, { userId: a.userId, ...afternoon }, { userId: b.userId, ...evening },
    ]);

    await save(groupA, a, [morning]);
    assert.deepEqual((await read(groupA, b)).availability, [{ userId: a.userId, ...morning }, { userId: b.userId, ...evening }]);
    assert.deepEqual((await save(groupA, a, [])).intervals, []);
    const cleared = await read(groupA, b);
    assert.deepEqual(cleared.members.map(({ hasSubmitted }) => hasSubmitted), [true, true]);
    assert.deepEqual(cleared.availability, [{ userId: b.userId, ...evening }]);
  });

  await t.test("handles authentication before JSON parsing and returns JSON errors", async () => {
    const invalidJson = {
      method: "PUT",
      headers: { Origin: origin, "content-type": "application/json" },
      body: "{",
    };

    await request(groupA, "/availability", undefined, 401, invalidJson);
    await request(groupA, "/availability", a, 400, invalidJson);

    const largeJson = {
      method: "PUT",
      headers: { Origin: origin, "content-type": "application/json" },
      body: JSON.stringify({ weekStart, intervals: [], padding: "x".repeat(150_000) }),
    };

    const error = await request(groupA, "/availability", a, 413, largeJson);
    assert.equal(error.error, "Request body is too large.");
  });

  await t.test("validates dates, timestamps, and JSON without changing saved data", async () => {
    await save(groupA, a, [morning]);
    const before = await read(groupA, a);
    const invalidPayloads = [
      null, [], { weekStart }, { weekStart, intervals: {} }, { weekStart, intervals: [null] },
      { weekStart, intervals: [{ startsAt: morning.startsAt }] },
      ...["2026-02-30", "2026-11-24", "2026-1-12"].map((week) => ({ weekStart: week, intervals: [] })),
      ...[
        { ...morning, startsAt: morning.endsAt },
        { ...morning, startsAt: afternoon.startsAt },
        { ...morning, startsAt: "2026-11-24T15:00:00" },
        { ...morning, startsAt: "2026-11-24T15:00:00.000Z\n" },
        { ...morning, startsAt: "2026-02-30T10:00:00Z" },
        { ...morning, startsAt: "2026-11-24T24:00:00Z" },
        { ...morning, startsAt: "2026-11-23T04:59:59.999Z" },
        { ...morning, endsAt: "2026-11-30T05:00:00.001Z" },
      ].map((interval) => ({ weekStart, intervals: [interval] })),
    ];
    for (const payload of invalidPayloads) await write(groupA, a, payload, 400);
    await request(groupA, "/availability", a, 400, {
      method: "PUT", headers: { Origin: origin, "content-type": "application/json" }, body: "{",
    });
    await request(groupA, "", a, 400);
    await request(groupA, `?weekStart=${weekStart}&weekStart=${weekStart}`, a, 400);
    await read(groupA, a, "2026-11-24", 400);
    assert.deepEqual(await read(groupA, a), before);
  });

  await t.test("validates both endpoints on Toronto's half-hour grid before replacing availability", async () => {
    // The submitted offset can differ from Toronto's. Check where the actual instants land in Toronto.
    // 请求中的偏移可以与多伦多不同，应以实际时间点在多伦多的位置判断是否对齐。
    const aligned = { startsAt: "2026-11-24T15:30:00.000Z", endsAt: morning.endsAt };
    const saved = await save(groupA, a, [{
      startsAt: "2026-11-24T10:45:00-04:45", endsAt: "2026-11-24T11:15:00-04:45",
    }]);
    assert.deepEqual(saved.intervals, [aligned]);
    const before = await read(groupA, a);
    const misaligned = [
      { ...morning, startsAt: "2026-11-24T10:00:00-04:45" },
      { ...morning, endsAt: "2026-11-24T16:15:00Z" },
      { ...morning, startsAt: "2026-11-24T15:00:01Z" },
      { ...morning, endsAt: "2026-11-24T16:00:00.001Z" },
    ];
    for (const interval of misaligned) {
      const failure = await write(groupA, a, { weekStart, intervals: [interval] }, 400);
      assert.match(failure.error, /half hour/);
    }
    assert.deepEqual(await read(groupA, a), before);
  });

  await t.test("enforces membership, derives write ownership, and requires the trusted origin", async () => {
    const payload = { weekStart, intervals: [afternoon] };
    await read(groupA, undefined, weekStart, 401);
    await write(groupA, undefined, payload, 401);
    // Give this test its own member and session so it can verify access before and after expiration.
    // 为本用例创建独立成员和会话，验证过期前后的访问结果。
    const expiredMember = await register("Expired");
    await db.query('INSERT INTO "ProjectMember" ("projectId", "userId") VALUES ($1, $2)', [groupB, expiredMember.userId]);
    await read(groupB, expiredMember);
    await db.query(`UPDATE "session" SET "expiresAt" = now() - INTERVAL '1 minute' WHERE "userId" = $1`, [expiredMember.userId]);
    await read(groupB, expiredMember, weekStart, 401);
    await write(groupB, expiredMember, payload, 401);
    await read(groupB, b, weekStart, 403);
    await write(groupB, b, payload, 403);
    await write(groupA, a, payload, 403, "https://untrusted.example");
    await write(groupA, a, payload, 403, null);

    // IDs from the body cannot change the member or project resolved by the server.
    // 请求体中的 ID 无法覆盖服务端确认的成员和项目。
    await write(groupA, a, { ...payload, projectId: groupB, userId: b.userId });
    await save(groupB, a, [morning]);
    assert.deepEqual((await read(groupA, b)).availability, [{ userId: a.userId, ...afternoon }, { userId: b.userId, ...evening }]);
    assert.deepEqual((await read(groupB, a)).availability, [{ userId: a.userId, ...morning }]);
  });

  await t.test("saves and shares a proposed meeting before anyone submits availability", async () => {
    const week = "2027-02-01";
    const interval = { startsAt: "2027-02-02T15:30:00.000Z", endsAt: "2027-02-02T16:30:00.000Z" };
    const otherGroup = await read(groupB, a, week);
    const before = await read(groupA, b, week);
    assert.equal(before.members.every(({ hasSubmitted }) => !hasSubmitted), true);
    assert.deepEqual(before.meetingSlots, []);

    const meeting = await propose(groupA, a, {
      startsAt: "2027-02-02T10:30:00-05:00", endsAt: "2027-02-02T11:30:00-05:00",
      projectId: groupB, createdBy: b.userId,
    });
    assert.ok(meeting.id);
    assert.deepEqual(meeting, { id: meeting.id, createdBy: a.userId, createdByName: "A", ...interval });
    assert.deepEqual((await read(groupA, b, week)).meetingSlots, [meeting]);
    assert.deepEqual((await read(groupB, a, week)).meetingSlots, otherGroup.meetingSlots);

    await save(groupA, b, [interval], week);
    const after = await read(groupA, a, week);
    assert.equal(after.members.find(({ userId }) => userId === b.userId).hasSubmitted, true);
    assert.deepEqual(after.availability, [{ userId: b.userId, ...interval }]);
    assert.deepEqual(after.meetingSlots, [meeting]);
  });

  await t.test("rejects unauthorized or invalid meeting writes without adding records", async () => {
    const before = await read(groupA, a);
    await propose(groupA, undefined, morning, 401);
    await propose(groupB, b, morning, 403);
    await propose(groupA, a, morning, 403, "https://untrusted.example");
    await propose(groupA, a, morning, 403, null);

    for (const payload of [
      {},
      { startsAt: morning.startsAt },
      { ...morning, startsAt: morning.endsAt },
      { ...morning, startsAt: afternoon.startsAt },
      { ...morning, startsAt: "2026-11-24T15:00:00" },
      { ...morning, startsAt: "2026-11-31T15:00:00Z" },
      { ...morning, startsAt: "2026-11-24T15:15:00Z" },
      { ...morning, endsAt: "2026-11-24T16:00:00.001Z" },
    ]) await propose(groupA, a, payload, 400);
    assert.deepEqual((await read(groupA, a)).meetingSlots, before.meetingSlots);
  });

  await t.test("handles both Toronto clock changes when reading and saving availability", async () => {
    // A spring week is 167 hours and a fall week is 169 hours in UTC.
    // 夏令时开始的一周对应 167 个 UTC 小时，结束的一周对应 169 小时。
    const spring = "2026-03-02";
    const fall = "2026-10-26";
    const springStart = "2026-03-02T05:00:00.000Z";
    const springEnd = "2026-03-09T04:00:00.000Z";
    const fallStart = "2026-10-26T04:00:00.000Z";
    const fallEnd = "2026-11-02T05:00:00.000Z";
    for (const [week, startsAt, endsAt] of [[spring, springStart, springEnd], [fall, fallStart, fallEnd]]) {
      const interval = { startsAt, endsAt };
      assert.deepEqual((await save(groupA, a, [interval], week)).intervals, [interval]);
      const pastBoundary = new Date(Date.parse(endsAt) + 1).toISOString();
      await write(groupA, a, { weekStart: week, intervals: [{ startsAt, endsAt: pastBoundary }] }, 400);
      assert.deepEqual((await read(groupA, a, week)).availability, [{ userId: a.userId, ...interval }]);
    }
  });

  await t.test("reads the same proposed meeting across weeks with half-open boundaries", async () => {
    const boundary = "2027-02-15T05:00:00.000Z";
    const startsAt = "2027-02-15T04:30:00.000Z";
    const endsAt = "2027-02-15T05:30:00.000Z";
    const before = await propose(groupA, a, { startsAt, endsAt: boundary });
    const crossing = await propose(groupA, a, { startsAt: "2027-02-15T04:00:00.000Z", endsAt });
    const after = await propose(groupA, a, { startsAt: boundary, endsAt });
    assert.deepEqual((await read(groupA, b, "2027-02-08")).meetingSlots, [crossing, before]);
    assert.deepEqual((await read(groupA, b, "2027-02-15")).meetingSlots, [crossing, after]);
  });

  await t.test("only the proposer can cancel a meeting, and the cancellation hides it across weeks", async () => {
    const interval = { startsAt: "2027-03-01T04:30:00.000Z", endsAt: "2027-03-01T05:30:00.000Z" };
    const meeting = await propose(groupA, a, interval);

    await cancel(groupA, undefined, meeting.id, 401);
    await cancel(groupA, b, meeting.id, 403);
    await cancel(groupB, b, meeting.id, 403);
    await cancel(groupB, a, meeting.id, 404);
    await cancel(groupA, a, "missing-meeting", 404);
    await cancel(groupA, a, meeting.id, 403, "https://untrusted.example");
    await cancel(groupA, a, meeting.id, 403, null);
    assert.deepEqual((await read(groupA, b, "2027-02-22")).meetingSlots, [meeting]);
    assert.deepEqual((await read(groupA, b, "2027-03-01")).meetingSlots, [meeting]);

    await cancel(groupA, a, meeting.id);
    assert.deepEqual((await read(groupA, b, "2027-02-22")).meetingSlots, []);
    assert.deepEqual((await read(groupA, b, "2027-03-01")).meetingSlots, []);

    const savedMeeting = async () => {
      const { rows: [record] } = await db.query(
        'SELECT "createdBy", "startsAt", "endsAt", "cancelledAt" FROM "MeetingSlot" WHERE id = $1',
        [meeting.id],
      );
      return record;
    };
    const cancelled = await savedMeeting();
    assert.equal(cancelled.createdBy, a.userId);
    assert.equal(cancelled.startsAt.toISOString(), interval.startsAt);
    assert.equal(cancelled.endsAt.toISOString(), interval.endsAt);
    assert.ok(cancelled.cancelledAt instanceof Date);
    await cancel(groupA, a, meeting.id);
    assert.deepEqual(await savedMeeting(), cancelled);
  });

  await t.test("publishes committed meeting changes to members of the same project over SSE", async (live) => {
    const requestEvents = (projectId, user, signal = AbortSignal.timeout(10_000)) =>
      fetch(`${origin}/api/projects/${projectId}/events`, {
        headers: user ? { Cookie: user.cookie } : {},
        signal,
      });
    assert.equal((await requestEvents(groupA)).status, 401);
    assert.equal((await requestEvents(groupB, b)).status, 403);

    async function connect(projectId, user) {
      const controller = new AbortController();
      live.after(() => controller.abort());
      const response = await requestEvents(projectId, user, AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]));
      assert.equal(response.status, 200);
      assert.match(response.headers.get("content-type"), /^text\/event-stream/);
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      async function readFrame() {
        while (!buffer.includes("\n\n")) {
          const { value, done } = await reader.read();
          assert.equal(done, false, "the event stream should remain open");
          buffer += value;
        }
        const end = buffer.indexOf("\n\n");
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        return frame;
      }
      assert.equal(await readFrame(), ": connected");
      return readFrame;
    }

    const readGroupA = await connect(groupA, b);
    const readGroupB = await connect(groupB, a);
    const silence = Symbol("no event");
    const week = "2027-03-01";
    const interval = { startsAt: "2027-03-02T15:00:00.000Z", endsAt: "2027-03-02T16:00:00.000Z" };
    await propose(groupA, a, { ...interval, endsAt: interval.startsAt }, 400);
    const nextGroupA = readGroupA();
    assert.equal(await Promise.race([nextGroupA, delay(120, silence)]), silence);

    const meeting = await propose(groupA, a, interval);
    const meetingChanged = 'event: calendar.changed\ndata: {"change":"meeting"}';
    assert.equal(await nextGroupA, meetingChanged);
    assert.deepEqual((await read(groupA, b, week)).meetingSlots, [meeting]);

    await cancel(groupA, b, meeting.id, 403);
    const nextCancellation = readGroupA();
    assert.equal(await Promise.race([nextCancellation, delay(120, silence)]), silence);
    await Promise.all([cancel(groupA, a, meeting.id), cancel(groupA, a, meeting.id)]);
    assert.equal(await nextCancellation, meetingChanged);
    assert.deepEqual((await read(groupA, b, week)).meetingSlots, []);
    const noMoreEvents = await Promise.all([
      Promise.race([readGroupA(), delay(120, silence)]),
      Promise.race([readGroupB(), delay(120, silence)]),
    ]);
    assert.deepEqual(noMoreEvents, [silence, silence]);
  });

  await t.test("an SSE subscriber waits for drain and coalesces meeting updates", async () => {
    const { publishMeetingChange, subscribeToCalendar } = await import("../../dist/calendar/events.js");
    const projectId = "sse-backpressure-test";
    const frames = [];
    let writable = true;
    const response = Object.assign(new EventEmitter(), {
      locals: { projectAccess: { projectId, userId: a.userId } },
      destroyed: false,
      writableEnded: false,
      set() {},
      flushHeaders() {},
      write(frame) { frames.push(frame); return writable; },
      destroy() { this.destroyed = true; this.emit("close"); },
    });
    const meetingChanged = 'event: calendar.changed\ndata: {"change":"meeting"}\n\n';
    subscribeToCalendar({ headers: {}, query: {} }, response);
    try {
      writable = false;
      publishMeetingChange(projectId);
      publishMeetingChange(projectId);
      publishMeetingChange(projectId);
      assert.equal(response.destroyed, false);
      assert.deepEqual(frames, [": connected\n\n", meetingChanged]);

      writable = true;
      response.emit("drain");
      response.emit("drain");
      assert.deepEqual(frames, [": connected\n\n", meetingChanged, meetingChanged]);
      publishMeetingChange(projectId);
      assert.equal(frames.length, 4);
    } finally {
      response.emit("close");
    }
    assert.equal(response.listenerCount("drain"), 0);
    publishMeetingChange(projectId);
    assert.equal(frames.length, 4);
  });

  await t.test("publishes committed availability changes to other tabs in the same project", async (live) => {
    async function connect(projectId, user, clientId) {
      const controller = new AbortController();
      live.after(() => controller.abort());
      const suffix = clientId ? `?clientId=${clientId}` : "";
      const response = await fetch(`${origin}/api/projects/${projectId}/events${suffix}`, {
        headers: { Cookie: user.cookie },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
      });
      assert.equal(response.status, 200);
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      async function readFrame() {
        while (!buffer.includes("\n\n")) {
          const { value, done } = await reader.read();
          assert.equal(done, false, "the event stream should remain open");
          buffer += value;
        }
        const end = buffer.indexOf("\n\n");
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        return frame;
      }
      assert.equal(await readFrame(), ": connected");
      return readFrame;
    }

    const week = "2027-04-05";
    const slot = { startsAt: "2027-04-06T14:00:00.000Z", endsAt: "2027-04-06T15:00:00.000Z" };
    const availabilityChanged = `event: calendar.changed\ndata: {"change":"availability","weekStart":"${week}"}`;
    const silence = Symbol("no event");
    const clientId = "a".repeat(32);
    const readGroupA = await connect(groupA, b, clientId);
    const readGroupB = await connect(groupB, a);
    const readSubmittingTab = await connect(groupA, a, clientId);
    const readOtherTab = await connect(groupA, a, "b".repeat(32));
    const nextGroupA = readGroupA();
    const nextGroupB = readGroupB();
    const nextSubmittingTab = readSubmittingTab();

    // Rejected saves publish nothing: bad input, a nonmember, an untrusted origin, and a rolled-back transaction.
    // 被拒绝的保存不发通知：输入无效、非成员、来源不受信任，以及事务回滚。
    await write(groupA, a, { weekStart: "2027-04-06", intervals: [slot] }, 400);
    await write(groupB, b, { weekStart: week, intervals: [slot] }, 403);
    await write(groupA, a, { weekStart: week, intervals: [slot] }, 403, "http://evil.example");
    await db.query(`ALTER TABLE "AvailabilityInterval" ADD CONSTRAINT "test_availability_event_rollback"
      CHECK ("startsAt" <> '${slot.startsAt}'::timestamptz) NOT VALID`);
    const log = live.mock.method(console, "error", () => {});
    try {
      await write(groupA, a, { weekStart: week, intervals: [slot] }, 500);
      assert.equal(log.mock.callCount(), 1);
    } finally {
      await db.query('ALTER TABLE "AvailabilityInterval" DROP CONSTRAINT "test_availability_event_rollback"');
    }
    assert.equal(await Promise.race([nextGroupA, delay(150, silence)]), silence);

    // A committed save notifies the same project's peers, including the same user's other tab.
    // 成功保存后通知同一项目的其他窗口，包括提交者的另一个窗口。
    await request(groupA, "/availability", a, 200, {
      method: "PUT",
      headers: { "content-type": "application/json", Origin: origin, "X-Calendar-Client-Id": clientId },
      body: JSON.stringify({ weekStart: week, intervals: [slot] }),
    });
    assert.equal(await nextGroupA, availabilityChanged);
    assert.equal(await readOtherTab(), availabilityChanged);
    assert.deepEqual((await read(groupA, b, week)).availability, [{ userId: a.userId, ...slot }]);
    await Promise.all([nextGroupB, nextSubmittingTab].map(async (frame) => {
      assert.equal(await Promise.race([frame, delay(150, silence)]), silence);
    }));

    // A client without an ID still notifies every tab when it clears the week.
    // 没有窗口 ID 的客户端清空某周时，仍通知该项目的所有窗口。
    await save(groupA, a, [], week);
    assert.equal(await readGroupA(), availabilityChanged);
    assert.equal(await readOtherTab(), availabilityChanged);
    assert.equal(await nextSubmittingTab, availabilityChanged);
    assert.deepEqual((await read(groupA, b, week)).availability, []);

    // The originating tab receives its save ID so it can recover after a lost HTTP response.
    // 提交窗口收到保存 ID，以便在 HTTP 响应丢失后补读。
    const saveId = "c".repeat(32);
    await request(groupA, "/availability", a, 200, {
      method: "PUT",
      headers: { "content-type": "application/json", Origin: origin, "X-Calendar-Client-Id": clientId, "X-Calendar-Save-Id": saveId },
      body: JSON.stringify({ weekStart: week, intervals: [slot] }),
    });
    assert.equal(await readSubmittingTab(), `event: calendar.changed\ndata: {"change":"availability","weekStart":"${week}","saveId":"${saveId}"}`);
    assert.equal(await readGroupA(), availabilityChanged);
    assert.equal(await readOtherTab(), availabilityChanged);
    assert.deepEqual((await read(groupA, b, week)).availability, [{ userId: a.userId, ...slot }]);
  });

  await t.test("an SSE subscriber coalesces availability and meeting updates by frame while paused", async () => {
    const { publishAvailabilityChange, publishMeetingChange, subscribeToCalendar } = await import("../../dist/calendar/events.js");
    const projectId = "sse-mixed-backpressure-test";
    const frames = [];
    let writable = true;
    const response = Object.assign(new EventEmitter(), {
      locals: { projectAccess: { projectId, userId: a.userId } },
      destroyed: false,
      writableEnded: false,
      set() {},
      flushHeaders() {},
      write(frame) { frames.push(frame); return writable; },
      destroy() { this.destroyed = true; this.emit("close"); },
    });
    const meeting = 'event: calendar.changed\ndata: {"change":"meeting"}\n\n';
    const week = (weekStart) => `event: calendar.changed\ndata: {"change":"availability","weekStart":"${weekStart}"}\n\n`;
    const clientId = "a".repeat(32);
    subscribeToCalendar({ headers: {}, query: { clientId } }, response);
    try {
      writable = false;
      publishAvailabilityChange(projectId, "2027-04-05");
      publishAvailabilityChange(projectId, "2027-04-05", { userId: a.userId, clientId, saveId: "b".repeat(32) });
      publishMeetingChange(projectId);
      publishAvailabilityChange(projectId, "2027-04-12");
      publishMeetingChange(projectId);
      publishAvailabilityChange(projectId, "2027-04-05", { userId: a.userId, clientId, saveId: "c".repeat(32) });
      assert.deepEqual(frames, [": connected\n\n", week("2027-04-05")]);

      // Still paused after the first flushed frame: the rest wait for the next drain.
      // 补发第一帧后仍需等待：其余帧留到下一次 drain。
      response.emit("drain");
      assert.deepEqual(frames.slice(2), [week("2027-04-05")]);
      writable = true;
      response.emit("drain");
      // One frame per distinct change, in first-seen order, and nothing lost.
      // 每种变更各一帧，按首次出现的顺序补发，不丢失。
      assert.deepEqual(frames.slice(2), [week("2027-04-05"), meeting, week("2027-04-12")]);
      response.emit("drain");
      assert.equal(frames.length, 5);
    } finally {
      response.emit("close");
    }
    publishAvailabilityChange(projectId, "2027-04-05");
    assert.equal(frames.length, 5);
  });

  await t.test("serializes first submissions and replacements while preserving different members' writes", async () => {
    const week = "2026-11-30";
    const first = { startsAt: "2026-12-01T15:00:00.000Z", endsAt: "2026-12-01T16:00:00.000Z" };
    const second = { startsAt: "2026-12-01T17:00:00.000Z", endsAt: "2026-12-01T18:00:00.000Z" };
    const third = { startsAt: "2026-12-01T19:00:00.000Z", endsAt: "2026-12-01T20:00:00.000Z" };
    for (const [left, right] of [[[first, third], [second]], [[second, third], [first]]]) {
      const saved = await Promise.all([save(groupA, a, left, week), save(groupA, a, right, week)]);
      assert.deepEqual(saved.map(({ intervals }) => intervals), [left, right]);
      const found = (await read(groupA, a, week)).availability;
      // Either transaction may commit last. The result must match one complete payload.
      // 任一事务都可能最后提交，读取结果必须完整匹配其中一份请求。
      const expected = (found[0].startsAt === left[0].startsAt ? left : right).map((interval) => ({ userId: a.userId, ...interval }));
      assert.deepEqual(found, expected);
    }
    await Promise.all([save(groupA, a, [first], week), save(groupA, b, [third], week)]);
    assert.deepEqual((await read(groupA, b, week)).availability, [{ userId: a.userId, ...first }, { userId: b.userId, ...third }]);
  });

  await t.test("rolls back both the interval replacement and the submission timestamp on insert failure", async (test) => {
    const before = await save(groupA, a, [morning]);
    // Reject a known-valid interval after old rows are deleted to force a transaction rollback.
    // 让本身合法的区间在删除旧区间后写入失败，以触发事务回滚。
    await db.query(`ALTER TABLE "AvailabilityInterval" ADD CONSTRAINT "test_availability_rollback"
      CHECK ("startsAt" <> '2026-11-24T19:00:00Z'::timestamptz) NOT VALID`);
    // Capture the expected database error and check that the response keeps its details private.
    // 捕获预期的数据库错误，并确保响应只包含通用错误信息。
    const log = test.mock.method(console, "error", () => {});
    try {
      const failure = await write(groupA, a, { weekStart, intervals: [afternoon] }, 500);
      assert.deepEqual(failure, { error: "Calendar request failed." });
      assert.equal(log.mock.callCount(), 1);
      const calendar = await read(groupA, a);
      assert.deepEqual(calendar.availability, [{ userId: a.userId, ...morning }, { userId: b.userId, ...evening }]);
      const { rows: [submission] } = await db.query(`SELECT "updatedAt" AT TIME ZONE 'UTC' AS "updatedAt"
        FROM "AvailabilitySubmission" WHERE "projectId" = $1 AND "userId" = $2 AND "weekStart" = $3`,
      [groupA, a.userId, weekStart]);
      assert.equal(submission.updatedAt.toISOString(), before.updatedAt);
    } finally {
      await db.query('ALTER TABLE "AvailabilityInterval" DROP CONSTRAINT "test_availability_rollback"');
    }
  });

  await t.test("derives overlap from the requested project and week on each calendar read", async () => {
    // Use a separate week so this test starts with no submissions in either of the two projects.
    // 使用独立周次，使本用例开始时两个项目都没有该周的提交。
    const week = "2026-12-07";
    const third = await register("Overlap");
    await db.query('INSERT INTO "ProjectMember" ("projectId", "userId") VALUES ($1, $2)', [groupA, third.userId]);
    const time = (clock) => `2026-12-08T${clock}:00.000Z`;
    const interval = (start, end) => ({ startsAt: time(start), endsAt: time(end) });
    const segment = (start, end, ...availableUserIds) => ({ ...interval(start, end), availableUserIds: availableUserIds.sort() });
    await save(groupA, a, [interval("15:00", "16:00")], week);
    await save(groupA, b, [interval("15:30", "16:30")], week);
    await save(groupA, third, [interval("16:00", "17:00")], week);
    await save(groupB, a, [interval("18:00", "19:00")], week);

    assert.deepEqual((await read(groupA, b, week)).overlapSegments, [
      segment("15:00", "15:30", a.userId), segment("15:30", "16:00", a.userId, b.userId),
      segment("16:00", "16:30", b.userId, third.userId), segment("16:30", "17:00", third.userId),
    ]);
    assert.deepEqual((await read(groupB, a, week)).overlapSegments, [segment("18:00", "19:00", a.userId)]);
    assert.deepEqual((await read(groupA, a, "2026-12-14")).overlapSegments, []);

    // A replacement changes the next GET, and clearing all inputs leaves no segments.
    // 替换区间后下次 GET 返回新结果，清空所有区间后返回空数组。
    await save(groupA, a, [interval("16:30", "17:00")], week);
    assert.deepEqual((await read(groupA, b, week)).overlapSegments, [
      segment("15:30", "16:00", b.userId), segment("16:00", "16:30", b.userId, third.userId),
      segment("16:30", "17:00", a.userId, third.userId),
    ]);
    for (const member of [a, b, third]) await save(groupA, member, [], week);
    const cleared = await read(groupA, a, week);
    assert.ok(cleared.members.every(({ hasSubmitted }) => hasSubmitted));
    assert.deepEqual(cleared.overlapSegments, []);
  });

  await t.test("ranks full-duration meeting candidates for the requested invitees and project", async () => {
    // Use a separate week. Group A now has A, B, and the member added by the overlap case; group B has A and C.
    // 使用独立周次。小组 A 此时有 A、B 及重叠用例加入的成员，小组 B 有 A 和 C。
    const week = "2026-12-21";
    const time = (clock) => `2026-12-22T${clock}:00.000Z`;
    const interval = (start, end) => ({ startsAt: time(start), endsAt: time(end) });
    const candidates = (projectId, user, query, status = 200) =>
      request(projectId, `/candidates?weekStart=${week}&${query}`, user, status);
    await save(groupA, a, [interval("15:00", "17:00")], week);
    await save(groupA, b, [interval("15:30", "16:30")], week);
    await save(groupB, a, [interval("18:00", "19:00")], week);

    // Only 15:30 gives A and B a full hour together. A alone can start at 15:00 or 16:00.
    // 只有 15:30 开始时 A、B 能一起参加整整一小时。A 单独可在 15:00 或 16:00 开始。
    const pair = await candidates(groupA, b, `durationMinutes=60&userIds=${b.userId},${a.userId}`);
    assert.equal(pair.hasFullAttendance, true);
    assert.deepEqual(pair.inviteeIds, [a.userId, b.userId].sort());
    // The existing fields keep their names, and the only addition is the whole roster's reply status.
    // 原有字段保持不变，唯一新增的是全组的回复状态。
    assert.deepEqual(Object.keys(pair).sort(), ["candidates", "durationMinutes", "hasFullAttendance", "inviteeIds",
      "members", "projectId", "timeZone", "weekStart"]);
    assert.deepEqual(pair.members, (await read(groupA, b, week)).members, "subset invitees still get the whole roster");
    assert.deepEqual(pair.candidates.map(({ startsAt, endsAt, fullAttendance, unavailableUserIds }) =>
      ({ startsAt, endsAt, fullAttendance, unavailableUserIds })), [
      { ...interval("15:30", "16:30"), fullAttendance: true, unavailableUserIds: [] },
      { ...interval("15:00", "16:00"), fullAttendance: false, unavailableUserIds: [b.userId] },
      { ...interval("16:00", "17:00"), fullAttendance: false, unavailableUserIds: [b.userId] },
    ]);

    // By default the whole roster is invited. The member without a submission makes full attendance impossible.
    // 默认邀请全体成员。未提交的成员使全员到场无法实现。
    const roster = await candidates(groupA, a, "durationMinutes=60&limit=1");
    const members = (await read(groupA, a, week)).members;
    assert.ok(members.some(({ hasSubmitted }) => !hasSubmitted));
    assert.equal(roster.hasFullAttendance, false);
    assert.deepEqual(roster.inviteeIds, members.map(({ userId }) => userId).sort());
    assert.equal(roster.candidates.length, 1);
    assert.deepEqual(roster.candidates[0].availableUserIds, [a.userId, b.userId].sort());

    // Group B only sees its own availability for the same member and week.
    // 小组 B 对同一成员、同一周只读取本组的空闲记录。
    const other = await candidates(groupB, a, "durationMinutes=60");
    assert.deepEqual(other.candidates.map(({ startsAt, endsAt }) => ({ startsAt, endsAt })), [interval("18:00", "19:00")]);

    await candidates(groupA, undefined, "durationMinutes=60", 401);
    await candidates(groupB, b, "durationMinutes=60", 403);
    await candidates(groupA, a, "durationMinutes=45", 400);
    await candidates(groupB, a, `durationMinutes=60&userIds=${b.userId}`, 400);
    await request(groupA, "/candidates?weekStart=2026-12-22&durationMinutes=60", a, 400);
  });

  await t.test("returns the current roster when a selected invitee leaves the project", async () => {
    const withdrawn = await register("Withdrawn");
    const week = "2027-04-19";
    const query = `/candidates?weekStart=${week}&durationMinutes=60&userIds=${a.userId},${withdrawn.userId}`;
    await db.query('INSERT INTO "ProjectMember" ("projectId", "userId") VALUES ($1, $2)', [groupA, withdrawn.userId]);
    try {
      const before = await request(groupA, query, a, 200);
      assert.deepEqual(before.inviteeIds, [a.userId, withdrawn.userId].sort());
    } finally {
      await db.query('DELETE FROM "ProjectMember" WHERE "projectId" = $1 AND "userId" = $2', [groupA, withdrawn.userId]);
    }

    const rejected = await request(groupA, query, a, 400);
    assert.equal(rejected.code, "INVALID_INVITEES");
    assert.deepEqual(rejected.members, (await read(groupA, a, week)).members);
    assert.ok(rejected.members.every(({ userId }) => userId !== withdrawn.userId));
    const repaired = await request(groupA, `/candidates?weekStart=${week}&durationMinutes=60&userIds=${a.userId}`, a, 200);
    assert.deepEqual(repaired.inviteeIds, [a.userId]);
  });

  await t.test("explains stale candidates with the reply status of their own snapshot (Issue #8)", async () => {
    // Group A has A, B, "Overlap" (added earlier), and a new member who will submit an empty week.
    // Nobody has submitted for this week yet.
    // 小组 A 有 A、B、之前加入的 "Overlap"，以及本用例新加入、将提交空列表的成员。本周尚无人提交。
    const week = "2027-01-04";
    const time = (clock) => `2027-01-05T${clock}:00.000Z`;
    const interval = (start, end) => ({ startsAt: time(start), endsAt: time(end) });
    const candidates = () => request(groupA, `/candidates?weekStart=${week}&durationMinutes=60`, a, 200);
    const third = await register("Silent");
    await db.query('INSERT INTO "ProjectMember" ("projectId", "userId") VALUES ($1, $2)', [groupA, third.userId]);
    await save(groupA, a, [interval("15:00", "17:00")], week);
    // An explicit empty submission counts as a reply.
    // 明确提交空列表也算已回复。
    await save(groupA, third, [], week);

    const label = (response, userId, members = response.members) => {
      const candidate = response.candidates.find(({ startsAt }) => startsAt === time("15:00"));
      return groupCandidateMembers(candidate, members).find((group) => group.members.some((m) => m.userId === userId))?.label;
    };
    const stale = await candidates();
    assert.deepEqual(stale.members.map(({ name, hasSubmitted }) => [name, hasSubmitted]),
      [["A", true], ["B", false], ["Overlap", false], ["Silent", true]]);
    assert.equal(label(stale, b.userId), "Not yet replied");
    assert.equal(label(stale, third.userId), "Unavailable for this time");

    // B now submits availability that covers the whole 15:00 meeting, and a later calendar read sees it.
    // B 随后提交了覆盖 15:00 整场会议的空闲，之后的周历读取已能看到这次提交。
    await save(groupA, b, [interval("15:00", "16:00")], week);
    const calendar = await read(groupA, a, week);
    assert.equal(calendar.members.find(({ userId }) => userId === b.userId).hasSubmitted, true);
    // Mixing that newer status into the older candidate is the Issue #8 bug: B would be called unavailable.
    // 把较新的状态套到较旧的候选上正是 Issue #8 的错误：B 会被显示为不可参加。
    assert.equal(label(stale, b.userId, calendar.members), "Unavailable for this time");
    // The page reads status only from the candidate response, so the old card still says B has not replied.
    // 页面只从候选响应读取状态，因此旧卡片仍显示 B 尚未回复。
    assert.equal(label(stale, b.userId), "Not yet replied");

    // Refreshing the candidates shows B attending the full meeting.
    // 刷新候选后，B 显示为可全程参加。
    const fresh = await candidates();
    assert.equal(label(fresh, b.userId), "Can attend the full meeting");
    assert.equal(label(fresh, third.userId), "Unavailable for this time");
    assert.equal(fresh.members.find(({ userId }) => userId === b.userId).hasSubmitted, true);
  });

  await t.test("reads MeetingSlot only for the calendar, in the same transaction as availability", async (test) => {
    // Record SQL text sent through pg while each request runs. The mock is restored when this test ends.
    // 记录每个请求期间经 pg 发出的 SQL 文本。本用例结束后自动恢复。
    const original = pg.Client.prototype.query;
    let recorded = [];
    test.mock.method(pg.Client.prototype, "query", function (config, ...rest) {
      recorded.push({ client: this, text: typeof config === "string" ? config : config?.text ?? "" });
      return original.call(this, config, ...rest);
    });
    const capture = async (send) => {
      recorded = [];
      await send();
      return recorded;
    };
    const week = "2026-12-21";
    const calendarQueries = await capture(() => read(groupA, a, week));
    const candidateQueries = await capture(() =>
      request(groupA, `/candidates?weekStart=${week}&durationMinutes=60`, a, 200));

    const touches = (queries, table) => queries.filter(({ text }) => text.includes(`"${table}"`));
    assert.equal(touches(candidateQueries, "MeetingSlot").length, 0, "candidates must not read MeetingSlot");
    assert.ok(touches(candidateQueries, "AvailabilityInterval").length > 0);
    const [meeting] = touches(calendarQueries, "MeetingSlot");
    assert.ok(meeting, "the calendar still reads MeetingSlot");

    // Each endpoint reads inside one REPEATABLE READ transaction. For the calendar, the roster, availability,
    // and meeting reads run on one connection between that transaction's BEGIN and COMMIT.
    // 每个接口都在一个 REPEATABLE READ 事务中读取。周历的成员、空闲和会议查询在同一连接上，
    // 位于该事务的 BEGIN 与 COMMIT 之间。
    for (const [queries, tables] of [[calendarQueries, ["ProjectMember", "AvailabilityInterval", "MeetingSlot"]],
                                     [candidateQueries, ["ProjectMember", "AvailabilityInterval"]]]) {
      const reads = tables.map((table) => queries.indexOf(touches(queries, table).at(-1)));
      const { client } = queries[reads[0]];
      const own = (index) => queries[index].client === client;
      const begin = queries.findLastIndex(({ text }, index) => index < reads[0] && own(index) && /^BEGIN/i.test(text));
      const commit = queries.findIndex(({ text }, index) => index > reads.at(-1) && own(index) && /^COMMIT/i.test(text));
      assert.ok(begin >= 0 && commit > begin, "reads are wrapped in a transaction");
      assert.ok(queries.slice(begin, reads[0]).some(({ text }) => /REPEATABLE READ/i.test(text)));
      assert.ok(reads.every((index) => own(index) && index > begin && index < commit));
      assert.equal(queries.filter(({ text }) => /^BEGIN/i.test(text)).length, 1, "one transaction per request");
    }
  });
}
