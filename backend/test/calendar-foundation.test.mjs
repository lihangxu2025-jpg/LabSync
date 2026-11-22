import assert from "node:assert/strict";
import { execFile, fork } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseEnv, promisify } from "node:util";
import pg from "pg";
import { testCalendarAvailability } from "./support/calendar-availability.mjs";

const backendDir = fileURLToPath(new URL("../", import.meta.url));
const frontendDir = resolve(backendDir, "../frontend");
const cacheDir = resolve(backendDir, "../.cache");
const prismaCli = join(dirname(fileURLToPath(import.meta.resolve("prisma/package.json"))), "build/index.js");
const runFile = promisify(execFile);
const loopback = "127.0.0.1";
const initialMigration = "20261110000000_create_project";
const calendarFoundationMigration = "20261114000000_add_calendar_foundation";
const meetingCancellationMigration = "20261122000000_add_meeting_cancellation";

/**
 * Release test resources in reverse order, even when one cleanup fails.
 * 按创建顺序的逆序释放测试资源，单项清理失败时继续清理其余资源。
 */
function cleanupAfter(t) {
  const tasks = [];
  t.after(async () => {
    const errors = [];
    for (const cleanup of tasks.reverse()) {
      try {
        await cleanup();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw new AggregateError(errors, "Test cleanup failed");
  });
  return (cleanup) => tasks.push(cleanup);
}

/**
 * Run a Prisma command with the database URL for the current test case.
 * 使用当前用例的数据库地址运行 Prisma 命令。
 */
async function prismaCommand(databaseUrl, ...args) {
  return runFile(process.execPath, [prismaCli, ...args], {
    cwd: backendDir,
    env: { ...process.env, DATABASE_URL: databaseUrl },
    timeout: 30_000,
  });
}

/**
 * Create a uniquely named database and register cleanup after it is created.
 * 创建名称唯一的测试数据库，并在创建成功后注册清理操作。
 */
async function createDatabase(onCleanup, admin, maintenanceUrl, purpose) {
  const name = `labsync_test_${purpose}_${randomBytes(8).toString("hex")}`;
  await admin.query(`CREATE DATABASE "${name}"`);
  onCleanup(() => admin.query(`DROP DATABASE "${name}"`));

  const database = new URL(maintenanceUrl);
  database.pathname = `/${name}`;
  return database.href;
}

/**
 * Close the HTTP listener and any keep-alive connections opened by fetch.
 * 关闭 HTTP 监听及 fetch 打开的持久连接。
 */
function closeServer(server) {
  return new Promise((done, reject) => {
    server.close((error) => (error ? reject(error) : done()));
    server.closeAllConnections();
  });
}

/**
 * Run the real Express entry point and the project's Next.js rewrites on ephemeral ports.
 * 在临时端口运行实际的 Express 入口和项目的 Next.js 路径转发。
 */
async function startWebStack(onCleanup, databaseUrl) {
  // Use a separate Next.js directory to isolate its development output.
  // 使用独立的 Next.js 目录隔离开发产物。
  await mkdir(cacheDir, { recursive: true });
  const resolvedCache = await realpath(cacheDir);
  const nextDir = await mkdtemp(join(resolvedCache, "foundation-next-"));
  onCleanup(async () => {
    const target = await realpath(nextDir);
    const name = relative(resolvedCache, target);
    assert.match(name, /^foundation-next-[a-zA-Z0-9]+$/);
    assert.equal(target, `${resolvedCache}${sep}${name}`);
    await rm(target, { recursive: true, force: true, maxRetries: 3 });
  });
  for (const entry of ["next.config.ts", "postcss.config.mjs", "tsconfig.json", "src"]) {
    await cp(join(frontendDir, entry), join(nextDir, entry), { recursive: true });
  }

  // Reserve the frontend origin before loading Better Auth from the backend entry point.
  // 先取得前端监听地址，再从后端入口加载 Better Auth。
  const frontend = fork(new URL("./support/next-server.mjs", import.meta.url), [nextDir], {
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" },
    stdio: ["ignore", "inherit", "inherit", "ipc"],
  });
  // Wait for Next.js to stop before removing its directory and development cache.
  // 等待 Next.js 进程退出后，再删除其工作目录和开发缓存。
  onCleanup(async () => {
    if (frontend.exitCode !== null || frontend.signalCode !== null) return;
    const exited = once(frontend, "exit");
    frontend.kill();
    await exited;
  });
  const [origin] = await once(frontend, "message", { signal: AbortSignal.timeout(10_000) });
  process.env.DATABASE_URL = databaseUrl;
  process.env.PORT = "0";
  process.env.BETTER_AUTH_URL = origin;
  process.env.BETTER_AUTH_SECRET = randomBytes(32).toString("base64url");

  const { prisma } = await import("../dist/db.js");
  onCleanup(() => prisma.$disconnect());
  const { server } = await import("../dist/index.js");
  if (!server.listening) await once(server, "listening");
  onCleanup(() => closeServer(server));
  const ready = once(frontend, "message", { signal: AbortSignal.timeout(30_000) });
  frontend.send(`http://${loopback}:${server.address().port}`);
  const [status] = await ready;
  assert.equal(status, "ready");
  return origin;
}

/**
 * Register or sign in through Next.js and return the session cookie for subsequent requests.
 * 通过 Next.js 注册或登录，并返回后续请求使用的会话 Cookie。
 */
async function authenticate(origin, operation, body) {
  const response = await fetch(`${origin}/api/auth/${operation}/email`, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(response.status, 200, `${operation} should succeed`);
  const { user } = await response.json();
  const cookie = response.headers.getSetCookie().find((value) => value.includes("session_token="));
  assert.ok(cookie, "Expected a session cookie");
  assert.match(cookie, /;\s*HttpOnly\b/i);
  return { userId: user.id, cookie: cookie.split(";", 1)[0] };
}

/**
 * Assert authorization status and the exact public shape of a successful member list.
 * 验证鉴权状态，以及成员列表成功返回时的完整公开字段。
 */
async function assertMembers(origin, projectId, cookie, status, expectedMembers) {
  const response = await fetch(`${origin}/api/projects/${projectId}/members`, {
    headers: cookie ? { cookie } : {},
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(response.status, status);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const body = await response.json();
  if (expectedMembers) assert.deepEqual(body, { members: expectedMembers });
}

test("calendar backend foundation", { timeout: 120_000 }, async (t) => {
  // Match the Compose port from the shell or repository .env, as setup-env does.
  // 和 setup-env 一样，从命令环境或仓库根目录的 .env 获取 Compose 端口。
  const composeEnvPath = resolve(backendDir, "../.env");
  const composeEnv = existsSync(composeEnvPath) ? parseEnv(await readFile(composeEnvPath, "utf8")) : {};
  const port = (process.env.LABSYNC_DB_PORT ?? composeEnv.LABSYNC_DB_PORT) || "5432";

  // Connect to the maintenance database only to provision isolated test databases.
  // 维护库连接仅用于创建和清理独立测试库。
  const maintenanceUrl = process.env.TEST_DATABASE_URL ?? `postgresql://labsync:labsync@127.0.0.1:${port}/postgres`;
  const admin = new pg.Client({ connectionString: maintenanceUrl, connectionTimeoutMillis: 5_000 });
  try {
    try {
      await admin.connect();
    } catch (cause) {
      throw new Error("Start the Compose database or set TEST_DATABASE_URL to a reachable PostgreSQL maintenance database.", { cause });
    }
    await t.test("applies the migrations to an empty database", async (fresh) => {
      const onCleanup = cleanupAfter(fresh);
      const databaseUrl = await createDatabase(onCleanup, admin, maintenanceUrl, "fresh");
      await prismaCommand(databaseUrl, "migrate", "deploy");
      const db = new pg.Client({ connectionString: databaseUrl });
      await db.connect();
      onCleanup(() => db.end());
      const { rows } = await db.query('SELECT "migration_name" FROM "_prisma_migrations" WHERE "finished_at" IS NOT NULL');
      const applied = rows.map(({ migration_name }) => migration_name);
      assert.ok(applied.includes(initialMigration));
      assert.ok(applied.includes(calendarFoundationMigration));
      assert.ok(applied.includes(meetingCancellationMigration));
    });

    await t.test("upgrades the scaffold and protects project data", async (upgrade) => {
      const onCleanup = cleanupAfter(upgrade);
      const databaseUrl = await createDatabase(onCleanup, admin, maintenanceUrl, "upgrade");
      const db = new pg.Client({ connectionString: databaseUrl });
      await db.connect();
      onCleanup(() => db.end());

      await upgrade.test("preserves an existing project and allows migration to be rerun", async () => {
        // Reconstruct the existing scaffold before applying the foundation migration.
        // 先恢复已有骨架，再应用第一阶段迁移。
        const baseline = await readFile(join(backendDir, "prisma/migrations", initialMigration, "migration.sql"), "utf8");
        await db.query(baseline);
        await prismaCommand(databaseUrl, "migrate", "resolve", "--applied", initialMigration);
        await prismaCommand(databaseUrl, "db", "seed");
        const { rows: [project] } = await db.query('SELECT * FROM "Project" WHERE "slug" = $1', ["labsync-demo"]);
        assert.ok(project);

        const calendarBaseline = await readFile(join(backendDir, "prisma/migrations", calendarFoundationMigration, "migration.sql"), "utf8");
        await db.query(calendarBaseline);
        await prismaCommand(databaseUrl, "migrate", "resolve", "--applied", calendarFoundationMigration);
        await db.query(`INSERT INTO "user" (id, name, email, "updatedAt")
                        VALUES ('legacy-proposer', 'Legacy Proposer', 'legacy@example.test', now())`);
        const { rows: [legacyMeeting] } = await db.query(`
          INSERT INTO "MeetingSlot" (id, "projectId", "createdBy", "startsAt", "endsAt")
          VALUES ('legacy-meeting', $1, 'legacy-proposer', '2026-11-02T15:00:00Z', '2026-11-02T16:00:00Z')
          RETURNING *
        `, [project.id]);

        await prismaCommand(databaseUrl, "migrate", "deploy");
        await prismaCommand(databaseUrl, "migrate", "deploy");
        const { rows } = await db.query('SELECT * FROM "Project" WHERE "slug" = $1', [project.slug]);
        assert.deepEqual(rows, [project]);
        const { rows: existingMeetings } = await db.query('SELECT * FROM "MeetingSlot" WHERE id = $1', [legacyMeeting.id]);
        assert.deepEqual(existingMeetings, [{ ...legacyMeeting, cancelledAt: null }]);
      });

      const origin = await startWebStack(onCleanup, databaseUrl);
      const demo = await fetch(`${origin}/api/demo/project`, { signal: AbortSignal.timeout(10_000) });
      assert.equal(demo.status, 200);
      const { project } = await demo.json();
      assert.equal(project.slug, "labsync-demo");

      // Use real Better Auth users and sessions, with two distinct project rosters.
      // 使用 Better Auth 的实际用户和会话，建立两个不同的小组名单。
      const password = randomBytes(24).toString("base64url");
      const register = (name) => authenticate(origin, "sign-up", { name, email: `${name.toLowerCase()}@example.test`, password });
      const a = await register("A");
      const b = await register("B");
      const c = await register("C");
      const groupA = project.id;
      const groupB = "test-group-b";
      await db.query(`INSERT INTO "Project" (id, slug, name, description) VALUES ($1, $1, 'Group B', 'Test fixture')`, [groupB]);
      await db.query(`INSERT INTO "ProjectMember" ("projectId", "userId") VALUES ($1,$3),($1,$4),($2,$3),($2,$5)`, [
        groupA, groupB, a.userId, b.userId, c.userId,
      ]);

      await upgrade.test("validates Cookie sessions and isolates member lists through Next.js", async () => {
        const signedIn = await authenticate(origin, "sign-in", { email: "a@example.test", password });
        assert.equal(signedIn.userId, a.userId);
        const rosterA = [{ name: "A", userId: a.userId }, { name: "B", userId: b.userId }];
        const rosterB = [{ name: "A", userId: a.userId }, { name: "C", userId: c.userId }];
        await assertMembers(origin, groupA, signedIn.cookie, 200, rosterA);
        await assertMembers(origin, groupB, signedIn.cookie, 200, rosterB);
        await assertMembers(origin, groupA, b.cookie, 200, rosterA);
        await assertMembers(origin, groupB, b.cookie, 403);
        await assertMembers(origin, groupB, c.cookie, 200, rosterB);
        await assertMembers(origin, groupA, c.cookie, 403);
        await assertMembers(origin, groupA, undefined, 401);

        // Move C's expiration into the past so the test needs no time-based wait.
        // 直接将 C 的会话设为已过期，测试无需等待。
        await db.query(`UPDATE "session" SET "expiresAt" = now() - INTERVAL '1 minute' WHERE "userId" = $1`, [c.userId]);
        await assertMembers(origin, groupB, c.cookie, 401);
      });

      await upgrade.test("enforces membership, weekly uniqueness, and valid time ranges in PostgreSQL", async () => {
        // The same week is independent across projects, even for the same user.
        // 同一用户在两个项目的同一周可以分别提交。
        const submit = (id, projectId, userId) => db.query(
          `INSERT INTO "AvailabilitySubmission" (id, "projectId", "userId", "weekStart", "updatedAt")
           VALUES ($1, $2, $3, '2026-11-16', now())`,
          [id, projectId, userId],
        );
        await submit("submission-a", groupA, a.userId);
        await submit("submission-b", groupB, a.userId);
        await assert.rejects(submit("duplicate", groupA, a.userId), { code: "23505" });
        await assert.rejects(submit("not-a-member", groupB, b.userId), { code: "23503" });

        // Pair rejected time ranges with valid inserts to check both sides of each constraint.
        // 同时验证无效时间被拒绝、有效时间可写入。
        const start = "2026-11-16T15:00:00Z";
        const end = "2026-11-16T16:00:00Z";
        const interval = (finish) => db.query(
          'INSERT INTO "AvailabilityInterval" ("submissionId", "startsAt", "endsAt") VALUES ($1, $2, $3)',
          ["submission-a", start, finish],
        );
        const meeting = (finish) => db.query(
          'INSERT INTO "MeetingSlot" (id, "projectId", "createdBy", "startsAt", "endsAt") VALUES ($1, $2, $3, $4, $5)',
          ["meeting-a", groupA, a.userId, start, finish],
        );
        await assert.rejects(interval(start), { code: "23514" });
        await interval(end);
        await assert.rejects(meeting("2026-11-16T14:30:00Z"), { code: "23514" });
        await meeting(end);
      });

      // Exercise the phase-two HTTP routes with the same isolated stack and real sessions.
      // 使用同一套隔离环境及真实会话，验证第二阶段的 HTTP 路由。
      await testCalendarAvailability(upgrade, { db, origin, groupA, groupB, a, b, register });
    });
  } finally {
    await admin.end();
  }
});
