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
const projectInviteMigration = "20261206000000_add_project_invite_code";

/**
 * Release test resources in reverse order, even when one cleanup fails.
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
 */
function closeServer(server) {
  return new Promise((done, reject) => {
    server.close((error) => (error ? reject(error) : done()));
    server.closeAllConnections();
  });
}

/**
 * Run the real Express entry point and the project's Next.js rewrites on ephemeral ports.
 */
async function startWebStack(onCleanup, databaseUrl) {
  // Use a separate Next.js directory to isolate its development output.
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
  const frontend = fork(new URL("./support/next-server.mjs", import.meta.url), [nextDir], {
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" },
    stdio: ["ignore", "inherit", "inherit", "ipc"],
  });
  // Wait for Next.js to stop before removing its directory and development cache.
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
  const composeEnvPath = resolve(backendDir, "../.env");
  const composeEnv = existsSync(composeEnvPath) ? parseEnv(await readFile(composeEnvPath, "utf8")) : {};
  const port = (process.env.LABSYNC_DB_PORT ?? composeEnv.LABSYNC_DB_PORT) || "5432";

  // Connect to the maintenance database only to provision isolated test databases.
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
      assert.ok(applied.includes(projectInviteMigration));
    });

    await t.test("upgrades the scaffold and protects project data", async (upgrade) => {
      const onCleanup = cleanupAfter(upgrade);
      const databaseUrl = await createDatabase(onCleanup, admin, maintenanceUrl, "upgrade");
      const db = new pg.Client({ connectionString: databaseUrl });
      await db.connect();
      onCleanup(() => db.end());

      await upgrade.test("preserves an existing project and allows migration to be rerun", async () => {
        // Reconstruct the existing scaffold before applying the foundation migration.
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
        const { rows: [upgradedProject] } = await db.query('SELECT * FROM "Project" WHERE "slug" = $1', [project.slug]);
        const { inviteCode, ...existingFields } = upgradedProject;
        assert.match(inviteCode, /^[0-9a-f-]{36}$/);
        assert.deepEqual(existingFields, project);
        await prismaCommand(databaseUrl, "migrate", "deploy");
        const { rows } = await db.query('SELECT * FROM "Project" WHERE "slug" = $1', [project.slug]);
        assert.deepEqual(rows, [upgradedProject]);
        const { rows: existingMeetings } = await db.query('SELECT * FROM "MeetingSlot" WHERE id = $1', [legacyMeeting.id]);
        assert.deepEqual(existingMeetings, [{ ...legacyMeeting, cancelledAt: null }]);
      });

      const origin = await startWebStack(onCleanup, databaseUrl);
      const demo = await fetch(`${origin}/api/demo/project`, { signal: AbortSignal.timeout(10_000) });
      assert.equal(demo.status, 200);
      const { project } = await demo.json();
      assert.equal(project.slug, "labsync-demo");

      // Use real Better Auth users and sessions, with two distinct project rosters.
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

      await upgrade.test("lists, creates and joins projects through independent sessions", async () => {
        function request(path, cookie, body, requestOrigin = origin) {
          const headers = new Headers(cookie ? { cookie } : {});
          if (body) {
            headers.set("Origin", requestOrigin);
            headers.set("Content-Type", "application/json");
          }
          return fetch(`${origin}/api/projects${path}`, {
            method: body ? "POST" : "GET",
            headers,
            body: body ? JSON.stringify(body) : undefined,
            signal: AbortSignal.timeout(10_000),
          });
        }

        assert.equal((await request("", undefined)).status, 401);
        assert.equal((await request("", undefined, { name: "Closed" })).status, 401);
        assert.equal((await request("", a.cookie, { name: "Wrong origin" }, "http://example.test")).status, 403);
        assert.equal((await request("", a.cookie, { name: " " })).status, 400);

        const created = await request("", a.cookie, { name: " Demo from the UI ", description: " A shared lab " });
        assert.equal(created.status, 201);
        const { project: createdProject } = await created.json();
        const { id } = createdProject;
        assert.deepEqual(createdProject, { id, name: "Demo from the UI", description: "A shared lab" });
        await assertMembers(origin, id, a.cookie, 200, [{ userId: a.userId, name: "A" }]);
        await assertMembers(origin, id, b.cookie, 403);

        const beforeJoin = await request("", b.cookie);
        assert.equal(beforeJoin.status, 200);
        assert.equal(beforeJoin.headers.get("cache-control"), "no-store");
        assert.equal((await beforeJoin.json()).projects.some((project) => project.id === id), false);
        assert.equal((await request(`/${id}`, b.cookie)).status, 403);

        const detail = await request(`/${id}`, a.cookie);
        assert.equal(detail.status, 200);
        const { project: { inviteCode } } = await detail.json();
        assert.match(inviteCode, /^[0-9a-f-]{36}$/);
        assert.equal((await request("/join", b.cookie, { inviteCode: "wrong" })).status, 400);
        assert.equal((await request("/join", b.cookie, { inviteCode: "00000000-0000-4000-8000-000000000000" })).status, 404);
        const joins = await Promise.all([
          request("/join", b.cookie, { inviteCode }),
          request("/join", b.cookie, { inviteCode: ` ${inviteCode.toUpperCase()} ` }),
        ]);
        for (const joined of joins) {
          assert.equal(joined.status, 200);
          assert.deepEqual(await joined.json(), { project: createdProject });
        }
        const afterJoin = await request("", b.cookie);
        assert.equal(afterJoin.status, 200);
        assert.deepEqual((await afterJoin.json()).projects.find((project) => project.id === id), createdProject);
        await assertMembers(origin, id, b.cookie, 200, [{ userId: a.userId, name: "A" }, { userId: b.userId, name: "B" }]);
      });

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
        await db.query(`UPDATE "session" SET "expiresAt" = now() - INTERVAL '1 minute' WHERE "userId" = $1`, [c.userId]);
        await assertMembers(origin, groupB, c.cookie, 401);
      });

      await upgrade.test("enforces membership, weekly uniqueness, and valid time ranges in PostgreSQL", async () => {
        // The same week is independent across projects, even for the same user.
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
      await testCalendarAvailability(upgrade, { db, origin, groupA, groupB, a, b, register });
    });
  } finally {
    await admin.end();
  }
});
