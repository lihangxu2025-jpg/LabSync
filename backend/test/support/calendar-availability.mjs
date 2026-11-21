import assert from "node:assert/strict";

const weekStart = "2026-11-23";
const morning = { startsAt: "2026-11-24T15:00:00.000Z", endsAt: "2026-11-24T16:00:00.000Z" };
const afternoon = { startsAt: "2026-11-24T19:00:00.000Z", endsAt: "2026-11-24T20:00:00.000Z" };
const evening = { startsAt: "2026-11-24T23:00:00.000Z", endsAt: "2026-11-25T00:00:00.000Z" };

/**
 * Exercise both calendar endpoints through the real same-origin Next.js rewrite.
 * 通过实际的 Next.js 同源转发验证两个周历接口。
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

  await t.test("handles both Toronto clock changes and half-open meeting boundaries", async () => {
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

    // Seed meetings directly so the GET can be checked before the meeting write API is added.
    // 在会议写接口接入前，直接准备会议测试数据以验证读取。
    await db.query(`INSERT INTO "MeetingSlot" (id, "projectId", "createdBy", "startsAt", "endsAt") VALUES
      ('spring-before', $1, $3, '2026-03-02T04:00:00Z', $4),
      ('spring-crossing', $1, $3, '2026-03-09T03:30:00Z', '2026-03-09T04:30:00Z'),
      ('spring-next', $1, $3, $5, '2026-03-09T05:00:00Z'),
      ('spring-other-group', $2, $3, '2026-03-05T12:00:00Z', '2026-03-05T13:00:00Z')`,
    [groupA, groupB, a.userId, springStart, springEnd]);
    assert.deepEqual((await read(groupA, b, spring)).meetingSlots, [{
      id: "spring-crossing", createdBy: a.userId, createdByName: "A",
      startsAt: "2026-03-09T03:30:00.000Z", endsAt: "2026-03-09T04:30:00.000Z",
    }]);
    assert.deepEqual((await read(groupA, b, "2026-03-09")).meetingSlots.map(({ id }) => id), ["spring-crossing", "spring-next"]);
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
}
