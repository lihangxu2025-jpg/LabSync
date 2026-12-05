import assert from "node:assert/strict";
import { execFile, fork } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseEnv, promisify } from "node:util";
import nock from "nock";
import pg from "pg";

const backendDir = fileURLToPath(new URL("../", import.meta.url));
const frontendDir = resolve(backendDir, "../frontend");
const cacheDir = resolve(backendDir, "../.cache");
const prismaCli = join(dirname(fileURLToPath(import.meta.resolve("prisma/package.json"))), "build/index.js");
const runFile = promisify(execFile);
const loopback = "127.0.0.1";
const initialMigration = "20261110000000_create_project";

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

  // Keep local cloud credentials out of the isolated test environment.
  for (const key of [
    "S3_REGION",
    "S3_ENDPOINT",
    "S3_BUCKET",
    "S3_ACCESS_KEY_ID",
    "S3_SECRET_ACCESS_KEY",
  ]) {
    process.env[key] = "";
  }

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

test("resource list API", { timeout: 120_000 }, async (t) => {
  const composeEnvPath = resolve(backendDir, "../.env");
  const composeEnv = existsSync(composeEnvPath)
    ? parseEnv(await readFile(composeEnvPath, "utf8"))
    : {};

  const port = (process.env.LABSYNC_DB_PORT ?? composeEnv.LABSYNC_DB_PORT) || "5432";
  const maintenanceUrl =
    process.env.TEST_DATABASE_URL ??
    `postgresql://labsync:labsync@127.0.0.1:${port}/postgres`;

  const admin = new pg.Client({
    connectionString: maintenanceUrl,
    connectionTimeoutMillis: 5_000,
  });

  const onCleanup = cleanupAfter(t);

  await admin.connect();
  onCleanup(() => admin.end());

  try {

    const databaseUrl = await createDatabase(
      onCleanup,
      admin,
      maintenanceUrl,
      "resources",
    );

    await prismaCommand(databaseUrl, "migrate", "deploy");
    await prismaCommand(databaseUrl, "db", "seed");

    const db = new pg.Client({ connectionString: databaseUrl });
    await db.connect();
    onCleanup(() => db.end());

    const origin = await startWebStack(onCleanup, databaseUrl);

    const password = randomBytes(24).toString("base64url");

    const member = await authenticate(origin, "sign-up", {
      name: "Resource Member",
      email: "resource-member@example.test",
      password,
    });

    const outsider = await authenticate(origin, "sign-up", {
      name: "Resource Outsider",
      email: "resource-outsider@example.test",
      password,
    });

    const projectA = "resource-project-a";
    const projectB = "resource-project-b";

    await db.query(
      `INSERT INTO "Project" (id, slug, name, description)
       VALUES ($1, $1, 'Project A', 'Test'),
              ($2, $2, 'Project B', 'Test')`,
      [projectA, projectB],
    );

    await db.query(
      `INSERT INTO "ProjectMember" ("projectId", "userId")
       VALUES ($1, $3), ($2, $3), ($2, $4)`,
      [projectA, projectB, member.userId, outsider.userId],
    );

    await db.query(
      `INSERT INTO "Experiment" (id, "projectId", name)
       VALUES ('experiment-a', $1, 'Experiment A'),
              ('experiment-b', $2, 'Experiment B')`,
      [projectA, projectB],
    );

    const insertResource = (
      id,
      projectId,
      experimentId,
      title,
      type,
      status,
      sizeBytes,
    ) =>
      db.query(
        `INSERT INTO "Resource"
         (id, "projectId", "experimentId", "uploadedBy",
          title, type, "mimeType", "objectKey", status, "sizeBytes")
         VALUES ($1, $2, $3, $4, $5, $6, 'application/pdf', $1, $7, $8)`,
        [
          id,
          projectId,
          experimentId,
          member.userId,
          title,
          type,
          status,
          sizeBytes,
        ],
      );

    await insertResource(
      "resource-a",
      projectA,
      "experiment-a",
      "Protocol A",
      "PROTOCOL",
      "AVAILABLE",
      12345,
    );

    await insertResource(
      "resource-pending",
      projectA,
      "experiment-a",
      "Pending File",
      "DATA",
      "PENDING",
      null,
    );

    await insertResource(
      "resource-b",
      projectB,
      "experiment-b",
      "Protocol B",
      "PROTOCOL",
      "AVAILABLE",
      98765,
    );

    const getResources = (projectId, cookie, query = "") =>
      fetch(`${origin}/api/projects/${projectId}/resources${query}`, {
        headers: cookie ? { cookie } : {},
        signal: AbortSignal.timeout(10_000),
      });

    await t.test("validates upload initialization", async (upload) => {
      const endpoint = `${origin}/api/projects/${projectA}/resources/uploads`;

      const payload = {
        title: "New Protocol",
        type: "PROTOCOL",
        mimeType: "application/pdf",
        experimentId: "experiment-a",
      };

      const postUpload = (cookie, body) =>
        fetch(endpoint, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(cookie ? { cookie } : {}),
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(10_000),
        });

      await upload.test("requires login", async () => {
        const response = await postUpload(undefined, payload);
        assert.equal(response.status, 401);
      });

      await upload.test("requires project membership", async () => {
        const response = await postUpload(outsider.cookie, payload);
        assert.equal(response.status, 403);
      });

      await upload.test("rejects invalid metadata", async () => {
        const response = await postUpload(member.cookie, {
          ...payload,
          title: "",
        });
        assert.equal(response.status, 400);
      });

      await upload.test("rejects a cross-project experiment", async () => {
        const response = await postUpload(member.cookie, {
          ...payload,
          experimentId: "experiment-b",
        });
        assert.equal(response.status, 404);
      });

      await upload.test("does not save a resource without S3 configuration", async () => {
        const response = await postUpload(member.cookie, payload);
        assert.equal(response.status, 503);

        const { rows } = await db.query(
          'SELECT id FROM "Resource" WHERE title = $1',
          ["New Protocol"],
        );
        assert.equal(rows.length, 0);
      });
    });

    await t.test("rejects another member completing an upload", async () => {
      await db.query(
        'INSERT INTO "ProjectMember" ("projectId", "userId") VALUES ($1, $2)',
        [projectA, outsider.userId],
      );

      const response = await fetch(
        `${origin}/api/projects/${projectA}/resources/resource-pending/complete`,
        {
          method: "POST",
          headers: { cookie: outsider.cookie },
          signal: AbortSignal.timeout(10_000),
        },
      );

      assert.equal(response.status, 403);

      await db.query(
        'DELETE FROM "ProjectMember" WHERE "projectId" = $1 AND "userId" = $2',
        [projectA, outsider.userId],
      );
    });

    await t.test("returns 409 when the cloud file is missing", async () => {
      const previous = Object.fromEntries(
        ["S3_REGION", "S3_ENDPOINT", "S3_BUCKET",
         "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"].map(
          (key) => [key, process.env[key]],
        ),
      );

      const endpoint = "http://127.0.0.1:19090";

      try {
        Object.assign(process.env, {
          S3_REGION: "us-east-1",
          S3_ENDPOINT: endpoint,
          S3_BUCKET: "labsync-test",
          S3_ACCESS_KEY_ID: "test-key",
          S3_SECRET_ACCESS_KEY: "test-secret",
        });

        const destination = nock(endpoint)
          .head("/labsync-test/resource-pending")
          .reply(404, "", { "x-amz-error-code": "NoSuchKey" });

        const mock = nock(endpoint)
          .head("/labsync-test/staging/resource-pending")
          .reply(404, "", {
            "x-amz-error-code": "NoSuchKey",
          });

        const response = await fetch(
          `${origin}/api/projects/${projectA}/resources/resource-pending/complete`,
          {
            method: "POST",
            headers: { cookie: member.cookie },
            signal: AbortSignal.timeout(10_000),
          },
        );

        assert.equal(response.status, 409);
        assert.ok(destination.isDone());
        assert.ok(mock.isDone());

        const { rows } = await db.query(
          'SELECT status FROM "Resource" WHERE id = $1',
          ["resource-pending"],
        );
        assert.equal(rows[0].status, "PENDING");
      } finally {
        nock.cleanAll();
        for (const [key, value] of Object.entries(previous)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    });

    await t.test("keeps the resource pending when S3 copy fails", async () => {
      const keys = [
        "S3_REGION", "S3_ENDPOINT", "S3_BUCKET",
        "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY",
      ];
      const previous = Object.fromEntries(
        keys.map((key) => [key, process.env[key]]),
      );
      const endpoint = "http://127.0.0.1:19090";

      try {
        Object.assign(process.env, {
          S3_REGION: "us-east-1",
          S3_ENDPOINT: endpoint,
          S3_BUCKET: "labsync-test",
          S3_ACCESS_KEY_ID: "test-key",
          S3_SECRET_ACCESS_KEY: "test-secret",
        });

        const destination = nock(endpoint)
          .head("/labsync-test/resource-pending")
          .reply(404, "", {
            "x-amz-error-code": "NoSuchKey",
          });

        const head = nock(endpoint)
          .head("/labsync-test/staging/resource-pending")
          .reply(200, "", {
            etag: '"test-etag"',
            "content-length": "23",
            "content-type": "application/pdf",
          });

        const copy = nock(endpoint)
          .put("/labsync-test/resource-pending")
          .query(true)
          .reply(403, "<Error><Code>AccessDenied</Code></Error>", {
            "content-type": "application/xml",
          });

        const response = await fetch(
          `${origin}/api/projects/${projectA}/resources/resource-pending/complete`,
          {
            method: "POST",
            headers: { cookie: member.cookie },
            signal: AbortSignal.timeout(10_000),
          },
        );

        assert.equal(response.status, 503);
        assert.ok(destination.isDone());
        assert.ok(head.isDone());
        assert.ok(copy.isDone());

        const { rows } = await db.query(
          'SELECT status FROM "Resource" WHERE id = $1',
          ["resource-pending"],
        );
        assert.equal(rows[0].status, "PENDING");
      } finally {
        nock.cleanAll();
        for (const [key, value] of Object.entries(previous)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    });

    await t.test("serializes concurrent upload confirmations", async () => {
      const keys = [
        "S3_REGION", "S3_ENDPOINT", "S3_BUCKET",
        "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY",
      ];
      const previous = Object.fromEntries(
        keys.map((key) => [key, process.env[key]]),
      );
      const endpoint = "http://127.0.0.1:19090";

      await insertResource(
        "resource-concurrent",
        projectA,
        "experiment-a",
        "Concurrent Upload",
        "DATA",
        "PENDING",
        null,
      );

      try {
        Object.assign(process.env, {
          S3_REGION: "us-east-1",
          S3_ENDPOINT: endpoint,
          S3_BUCKET: "labsync-test",
          S3_ACCESS_KEY_ID: "test-key",
          S3_SECRET_ACCESS_KEY: "test-secret",
        });

        const destination = nock(endpoint)
          .head("/labsync-test/resource-concurrent")
          .reply(404, "", {
            "x-amz-error-code": "NoSuchKey",
          });

        const head = nock(endpoint)
          .head("/labsync-test/staging/resource-concurrent")
          .once()
          .reply(200, "", {
            etag: '"concurrent-etag"',
            "content-length": "23",
            "content-type": "application/pdf",
          });

        const copy = nock(endpoint)
          .put("/labsync-test/resource-concurrent")
          .matchHeader("content-type", "application/pdf")
          .query(true)
          .once()
          .reply(200, `<?xml version="1.0" encoding="UTF-8"?>
            <CopyObjectResult>
              <ETag>"concurrent-etag"</ETag>
              <LastModified>2026-11-23T00:00:00.000Z</LastModified>
            </CopyObjectResult>`, {
            "content-type": "application/xml",
          });

        const url =
          `${origin}/api/projects/${projectA}/resources/resource-concurrent/complete`;

        const confirm = () => fetch(url, {
          method: "POST",
          headers: { cookie: member.cookie },
          signal: AbortSignal.timeout(10_000),
        });

        const responses = await Promise.all([confirm(), confirm()]);
        const statuses = responses.map((response) => response.status).sort();

        assert.deepEqual(statuses, [200, 409]);
        assert.ok(destination.isDone());
        assert.ok(head.isDone());
        assert.ok(copy.isDone());

        const { rows } = await db.query(
          'SELECT status, "sizeBytes" FROM "Resource" WHERE id = $1',
          ["resource-concurrent"],
        );
        assert.equal(rows[0].status, "AVAILABLE");
        assert.equal(rows[0].sizeBytes, "23");
      } finally {
        nock.cleanAll();
        await db.query(
          'DELETE FROM "Resource" WHERE id = $1',
          ["resource-concurrent"],
        );
        for (const [key, value] of Object.entries(previous)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    });

    await t.test("recovers publication after the database update fails", async () => {
      const keys = ["S3_REGION", "S3_ENDPOINT", "S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"];
      const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
      const endpoint = "http://127.0.0.1:19090";
      const id = "resource-retry";
      const path = `/labsync-test/${id}`;
      const complete = () => fetch(`${origin}/api/projects/${projectA}/resources/${id}/complete`, {
        method: "POST",
        headers: { cookie: member.cookie },
        signal: AbortSignal.timeout(10_000),
      });

      await insertResource(id, projectA, "experiment-a", "Retry upload", "DATA", "PENDING", null);
      try {
        Object.assign(process.env, {
          S3_REGION: "us-east-1", S3_ENDPOINT: endpoint, S3_BUCKET: "labsync-test",
          S3_ACCESS_KEY_ID: "test-key", S3_SECRET_ACCESS_KEY: "test-secret",
        });
        await db.query(`
          CREATE OR REPLACE FUNCTION fail_resource_publication() RETURNS trigger AS $$
          BEGIN
            IF NEW.status = 'AVAILABLE' AND OLD.status = 'PENDING' THEN
              RAISE EXCEPTION 'simulated database failure';
            END IF;
            RETURN NEW;
          END;
          $$ LANGUAGE plpgsql
        `);
        await db.query(`CREATE TRIGGER fail_resource_publication
          BEFORE UPDATE ON "Resource" FOR EACH ROW EXECUTE FUNCTION fail_resource_publication()`);

        const firstCheck = nock(endpoint).head(path).reply(404, "", {
          "x-amz-error-code": "NoSuchKey",
        });
        const source = nock(endpoint).head(`/labsync-test/staging/${id}`).reply(200, "", {
          etag: '"retry-etag"', "content-length": "23",
            "content-type": "application/pdf",
        });
        const copy = nock(endpoint).put(path).matchHeader("content-type", "application/pdf").query(true)
          .reply(200, `<?xml version="1.0" encoding="UTF-8"?>
            <CopyObjectResult><ETag>"retry-etag"</ETag>
            <LastModified>2026-11-23T00:00:00.000Z</LastModified></CopyObjectResult>`, {
            "content-type": "application/xml",
          });

        const first = await complete();
        assert.equal(first.status, 503);
        assert.ok(firstCheck.isDone() && source.isDone() && copy.isDone());
        const pending = await db.query('SELECT status FROM "Resource" WHERE id = $1', [id]);
        assert.equal(pending.rows[0].status, "PENDING");

        await db.query('DROP TRIGGER fail_resource_publication ON "Resource"');
        const published = nock(endpoint).head(path).reply(200, "", {
          "content-length": "23",
            "content-type": "application/pdf", "x-amz-meta-labsync-resource-id": id,
        });
        const second = await complete();
        assert.equal(second.status, 200);
        assert.equal((await second.json()).resource.sizeBytes, "23");
        assert.ok(published.isDone());
        const available = await db.query('SELECT status FROM "Resource" WHERE id = $1', [id]);
        assert.equal(available.rows[0].status, "AVAILABLE");
      } finally {
        nock.cleanAll();
        await db.query('DROP TRIGGER IF EXISTS fail_resource_publication ON "Resource"');
        await db.query('DROP FUNCTION IF EXISTS fail_resource_publication()');
        await db.query('DELETE FROM "Resource" WHERE id = $1', [id]);
        for (const [key, value] of Object.entries(previous)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    });

    await t.test("preserves text/csv MIME type in the published S3 object", async () => {
      const keys = ["S3_REGION", "S3_ENDPOINT", "S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"];
      const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
      const endpoint = "http://127.0.0.1:19090";
      const id = "resource-csv";
      try {
        Object.assign(process.env, {
          S3_REGION: "us-east-1", S3_ENDPOINT: endpoint, S3_BUCKET: "labsync-test",
          S3_ACCESS_KEY_ID: "test-key", S3_SECRET_ACCESS_KEY: "test-secret",
        });
        const missing = nock(endpoint).head(`/labsync-test/${id}`)
          .reply(404, "", { "x-amz-error-code": "NoSuchKey" });
        const source = nock(endpoint).head(`/labsync-test/staging/${id}`)
          .reply(200, "", { etag: '"csv-etag"', "content-length": "14", "content-type": "text/csv" });
        const copy = nock(endpoint).put(`/labsync-test/${id}`)
          .matchHeader("content-type", "text/csv")
          .matchHeader("x-amz-metadata-directive", "REPLACE")
          .query(true)
          .reply(200, `<CopyObjectResult><ETag>"csv-etag"</ETag><LastModified>2026-11-23T00:00:00.000Z</LastModified></CopyObjectResult>`, { "content-type": "application/xml" });
        const { copyStoredFile } = await import("../dist/storage.js");
        const size = await copyStoredFile(`staging/${id}`, id);
        assert.equal(size, 14n);
        assert.ok(missing.isDone() && source.isDone() && copy.isDone());
      } finally {
        nock.cleanAll();
        for (const [key, value] of Object.entries(previous)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    });

    await t.test("does not treat S3 access denied as a missing destination", async () => {
      const keys = ["S3_REGION", "S3_ENDPOINT", "S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"];
      const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
      const endpoint = "http://127.0.0.1:19090";
      try {
        Object.assign(process.env, {
          S3_REGION: "us-east-1", S3_ENDPOINT: endpoint, S3_BUCKET: "labsync-test",
          S3_ACCESS_KEY_ID: "test-key", S3_SECRET_ACCESS_KEY: "test-secret",
        });
        const denied = nock(endpoint).head("/labsync-test/resource-pending")
          .reply(403, "", { "x-amz-error-code": "AccessDenied" });
        const response = await fetch(
          `${origin}/api/projects/${projectA}/resources/resource-pending/complete`,
          { method: "POST", headers: { cookie: member.cookie }, signal: AbortSignal.timeout(10_000) },
        );
        assert.equal(response.status, 503);
        assert.ok(denied.isDone());
      } finally {
        nock.cleanAll();
        for (const [key, value] of Object.entries(previous)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    });

    await t.test("validates upload completion", async (completion) => {
      const complete = (resourceId, cookie, projectId = projectA) =>
        fetch(
          `${origin}/api/projects/${projectId}/resources/${resourceId}/complete`,
          {
            method: "POST",
            headers: cookie ? { cookie } : {},
            signal: AbortSignal.timeout(10_000),
          },
        );

      await completion.test("requires login", async () => {
        const response = await complete("resource-pending");
        assert.equal(response.status, 401);
      });

      await completion.test("requires project membership", async () => {
        const response = await complete("resource-pending", outsider.cookie);
        assert.equal(response.status, 403);
      });

      await completion.test("does not expose other project resources", async () => {
        const response = await complete("resource-b", member.cookie);
        assert.equal(response.status, 404);
      });

      await completion.test("rejects an already available resource", async () => {
        const response = await complete("resource-a", member.cookie);
        assert.equal(response.status, 409);
      });

      await completion.test("requires cloud storage for pending uploads", async () => {
        const response = await complete("resource-pending", member.cookie);
        assert.equal(response.status, 503);
        assert.deepEqual(await response.json(), {
          error: "Cloud storage is not configured.",
        });

        const { rows } = await db.query(
          'SELECT status FROM "Resource" WHERE id = $1',
          ["resource-pending"],
        );
        assert.equal(rows[0].status, "PENDING");
      });
    });

    await t.test("generates a signed download URL with the resource filename", async (download) => {
      const keys = [
        "S3_REGION", "S3_ENDPOINT", "S3_BUCKET",
        "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY",
      ];
      const previous = Object.fromEntries(
        keys.map((key) => [key, process.env[key]]),
      );

      try {
        Object.assign(process.env, {
          S3_REGION: "us-east-1",
          S3_ENDPOINT: "http://127.0.0.1:19090",
          S3_BUCKET: "labsync-test",
          S3_ACCESS_KEY_ID: "test-key",
          S3_SECRET_ACCESS_KEY: "test-secret",
        });

        // The object keys differ from the titles so these cases catch downloads named after storage IDs.
        for (const { id, title, fallback } of [
          { id: "download-ascii", title: "labsync-storage-check.log", fallback: "labsync-storage-check.log" },
          { id: "download-unicode", title: "实验 数据.csv", fallback: "__ __.csv" },
        ]) {
          await download.test(`preserves ${title}`, async (testCase) => {
            await insertResource(id, projectA, null, title, "DATA", "AVAILABLE", 32);
            testCase.after(() => db.query('DELETE FROM "Resource" WHERE id = $1', [id]));

            const response = await fetch(
              `${origin}/api/projects/${projectA}/resources/${id}/download`,
              {
                headers: { cookie: member.cookie },
                signal: AbortSignal.timeout(10_000),
              },
            );

            assert.equal(response.status, 200);

            const { resourceId, downloadUrl, expiresIn } = await response.json();
            assert.equal(resourceId, id);
            assert.equal(expiresIn, 300);

            const url = new URL(downloadUrl);
            assert.equal(url.hostname, "127.0.0.1");
            assert.equal(url.pathname, `/labsync-test/${id}`);
            assert.equal(url.searchParams.get("X-Amz-Expires"), "300");
            assert.ok(url.searchParams.has("X-Amz-Signature"));
            assert.equal(
              url.searchParams.get("response-content-disposition"),
              `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(title)}`,
            );
          });
        }
      } finally {
        for (const [key, value] of Object.entries(previous)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    });

    await t.test("validates resource downloads", async (download) => {
      const getDownload = (resourceId, cookie) =>
        fetch(
          `${origin}/api/projects/${projectA}/resources/${resourceId}/download`,
          {
            headers: cookie ? { cookie } : {},
            signal: AbortSignal.timeout(10_000),
          },
        );

      await download.test("requires login", async () => {
        const response = await getDownload("resource-a");
        assert.equal(response.status, 401);
      });

      await download.test("rejects nonmembers", async () => {
        const response = await getDownload("resource-a", outsider.cookie);
        assert.equal(response.status, 403);
      });

      await download.test("hides resources from other projects", async () => {
        const response = await getDownload("resource-b", member.cookie);
        assert.equal(response.status, 404);
      });

      await download.test("rejects pending resources", async () => {
        const response = await getDownload("resource-pending", member.cookie);
        assert.equal(response.status, 404);
      });

      await download.test("requires cloud storage configuration", async () => {
        const response = await getDownload("resource-a", member.cookie);
        assert.equal(response.status, 503);
        assert.deepEqual(await response.json(), {
          error: "Cloud storage is not configured.",
        });
      });
    });

    await t.test("preserves records when S3 deletion fails", async () => {
      const keys = [
        "S3_REGION", "S3_ENDPOINT", "S3_BUCKET",
        "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY",
      ];
      const previous = Object.fromEntries(
        keys.map((key) => [key, process.env[key]]),
      );

      const endpoint = "http://127.0.0.1:19090";

      try {
        Object.assign(process.env, {
          S3_REGION: "us-east-1",
          S3_ENDPOINT: endpoint,
          S3_BUCKET: "labsync-test",
          S3_ACCESS_KEY_ID: "test-key",
          S3_SECRET_ACCESS_KEY: "test-secret",
        });

        const staged = nock(endpoint)
          .delete("/labsync-test/staging/resource-a")
          .query(true)
          .reply(204);
        const mock = nock(endpoint)
          .delete("/labsync-test/resource-a")
          .query(true)
          .reply(
            403,
            "<Error><Code>AccessDenied</Code><Message>Access denied</Message></Error>",
            { "Content-Type": "application/xml" },
          );

        const response = await fetch(
          `${origin}/api/projects/${projectA}/resources/resource-a`,
          {
            method: "DELETE",
            headers: { cookie: member.cookie },
            signal: AbortSignal.timeout(10_000),
          },
        );

        assert.equal(response.status, 503);
        assert.ok(staged.isDone());
        assert.ok(mock.isDone());

        const { rows } = await db.query(
          'SELECT id FROM "Resource" WHERE id = $1',
          ["resource-a"],
        );
        assert.equal(rows.length, 1);
        const state = await db.query('SELECT status FROM "Resource" WHERE id = $1', ["resource-a"]);
        assert.equal(state.rows[0].status, "DELETING");
      } finally {
        nock.cleanAll();
        await db.query('UPDATE "Resource" SET status = $1 WHERE id = $2', ["AVAILABLE", "resource-a"]);

        for (const [key, value] of Object.entries(previous)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    });

    await t.test("validates resource deletion", async (deletion) => {
      const remove = (resourceId, cookie) =>
        fetch(
          `${origin}/api/projects/${projectA}/resources/${resourceId}`,
          {
            method: "DELETE",
            headers: cookie ? { cookie } : {},
            signal: AbortSignal.timeout(10_000),
          },
        );

      await deletion.test("requires login", async () => {
        const response = await remove("resource-a");
        assert.equal(response.status, 401);
      });

      await deletion.test("rejects nonmembers", async () => {
        const response = await remove("resource-a", outsider.cookie);
        assert.equal(response.status, 403);
      });

      await deletion.test("hides resources from other projects", async () => {
        const response = await remove("resource-b", member.cookie);
        assert.equal(response.status, 404);
      });

      await deletion.test("rejects deletion by another project member", async () => {
        await db.query(
          'INSERT INTO "ProjectMember" ("projectId", "userId") VALUES ($1, $2)',
          [projectA, outsider.userId],
        );

        try {
          const response = await remove("resource-a", outsider.cookie);
          assert.equal(response.status, 403);
        } finally {
          await db.query(
            'DELETE FROM "ProjectMember" WHERE "projectId" = $1 AND "userId" = $2',
            [projectA, outsider.userId],
          );
        }
      });

      await deletion.test("preserves records when storage is unconfigured", async () => {
        const response = await remove("resource-a", member.cookie);
        assert.equal(response.status, 503);
        assert.deepEqual(await response.json(), {
          error: "Cloud storage is not configured.",
        });

        const { rows } = await db.query(
          'SELECT id FROM "Resource" WHERE id = $1',
          ["resource-a"],
        );
        assert.equal(rows.length, 1);
      });
    });

    await t.test("deletes the database record after S3 succeeds", async () => {
      const keys = [
        "S3_REGION", "S3_ENDPOINT", "S3_BUCKET",
        "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY",
      ];
      const previous = Object.fromEntries(
        keys.map((key) => [key, process.env[key]]),
      );

      const endpoint = "http://127.0.0.1:19090";

      try {
        Object.assign(process.env, {
          S3_REGION: "us-east-1",
          S3_ENDPOINT: endpoint,
          S3_BUCKET: "labsync-test",
          S3_ACCESS_KEY_ID: "test-key",
          S3_SECRET_ACCESS_KEY: "test-secret",
        });

        const staged = nock(endpoint)
          .delete("/labsync-test/staging/resource-pending")
          .query(true)
          .reply(204);
        const mock = nock(endpoint)
          .delete("/labsync-test/resource-pending")
          .query(true)
          .reply(204);

        const url = `${origin}/api/projects/${projectA}/resources/resource-pending`;
        const headers = { cookie: member.cookie };

        const response = await fetch(url, {
          method: "DELETE",
          headers,
          signal: AbortSignal.timeout(10_000),
        });

        assert.equal(response.status, 204);
        assert.equal(await response.text(), "");
        assert.ok(staged.isDone());
        assert.ok(mock.isDone());

        const { rows } = await db.query(
          'SELECT id FROM "Resource" WHERE id = $1',
          ["resource-pending"],
        );
        assert.equal(rows.length, 1);
        assert.equal((await db.query('SELECT status FROM "Resource" WHERE id = $1', ["resource-pending"])).rows[0].status, "DELETING");

        // The row stays as a tombstone for late-copy reconciliation.
        // A later maintenance sweep may repeat the object deletions.
      } finally {
        nock.cleanAll();

        for (const [key, value] of Object.entries(previous)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    });

    await t.test("retries deletion after a storage failure", async () => {
      const keys = ["S3_REGION", "S3_ENDPOINT", "S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"];
      const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
      const endpoint = "http://127.0.0.1:19090";
      const id = "resource-delete-retry";
      await insertResource(id, projectA, "experiment-a", "Delete retry", "DATA", "AVAILABLE", 23);
      const url = `${origin}/api/projects/${projectA}/resources/${id}`;
      const remove = () => fetch(url, {
        method: "DELETE", headers: { cookie: member.cookie }, signal: AbortSignal.timeout(10000),
      });
      try {
        Object.assign(process.env, {
          S3_REGION: "us-east-1", S3_ENDPOINT: endpoint, S3_BUCKET: "labsync-test",
          S3_ACCESS_KEY_ID: "test-key", S3_SECRET_ACCESS_KEY: "test-secret",
        });
        const staged = nock(endpoint).delete(`/labsync-test/staging/${id}`).query(true).twice().reply(204);
        const firstPublished = nock(endpoint).delete(`/labsync-test/${id}`).query(true)
          .reply(403, "<Error><Code>AccessDenied</Code></Error>", { "content-type": "application/xml" });
        const secondPublished = nock(endpoint).delete(`/labsync-test/${id}`).query(true).reply(204);
        assert.equal((await remove()).status, 503);
        assert.ok(firstPublished.isDone());
        const hidden = await db.query('SELECT status FROM "Resource" WHERE id = $1', [id]);
        assert.equal(hidden.rows[0].status, "DELETING");
        const listing = await getResources(projectA, member.cookie);
        assert.equal((await listing.json()).resources.some((resource) => resource.id === id), false);
        const download = await fetch(`${url}/download`, {
          headers: { cookie: member.cookie }, signal: AbortSignal.timeout(10000),
        });
        assert.equal(download.status, 404);

        assert.equal((await remove()).status, 204);
        assert.ok(staged.isDone() && secondPublished.isDone());
        const retained = await db.query('SELECT status FROM "Resource" WHERE id = $1', [id]);
        assert.equal(retained.rows[0].status, "DELETING");
      } finally {
        nock.cleanAll();
        await db.query('DELETE FROM "Resource" WHERE id = $1', [id]);
        for (const [key, value] of Object.entries(previous)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    });

    await t.test("serializes confirmation with concurrent resource deletion", async () => {
      const envKeys = ["S3_REGION", "S3_ENDPOINT", "S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"];
      const previous = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
      const endpoint = "http://127.0.0.1:19090";
      const id = "resource-delete-race";
      await insertResource(id, projectA, "experiment-a", "Deletion race", "DATA", "PENDING", null);
      let markCopyStarted;
      const copyStarted = new Promise((resolve) => { markCopyStarted = resolve; });
      const base = `${origin}/api/projects/${projectA}/resources/${id}`;
      try {
        Object.assign(process.env, {
          S3_REGION: "us-east-1", S3_ENDPOINT: endpoint, S3_BUCKET: "labsync-test",
          S3_ACCESS_KEY_ID: "test-key", S3_SECRET_ACCESS_KEY: "test-secret",
        });
        const missing = nock(endpoint).head(`/labsync-test/${id}`)
          .reply(404, "", { "x-amz-error-code": "NoSuchKey" });
        const source = nock(endpoint).head(`/labsync-test/staging/${id}`)
          .reply(200, "", { etag: '"race-etag"', "content-length": "23", "content-type": "application/pdf" });
        const copy = nock(endpoint).put(`/labsync-test/${id}`).matchHeader("content-type", "application/pdf").query(true)
          .delay(150)
          .reply(() => {
            markCopyStarted();
            return [200, '<CopyObjectResult><ETag>"race-etag"</ETag><LastModified>2026-11-23T00:00:00.000Z</LastModified></CopyObjectResult>', { "content-type": "application/xml" }];
          });
        const stagedDelete = nock(endpoint).delete(`/labsync-test/staging/${id}`).query(true).reply(204);
        const publishedDelete = nock(endpoint).delete(`/labsync-test/${id}`).query(true).reply(204);

        const confirmation = fetch(`${base}/complete`, {
          method: "POST", headers: { cookie: member.cookie }, signal: AbortSignal.timeout(10000),
        });
        await Promise.race([
          copyStarted,
          new Promise((_, reject) => setTimeout(() => reject(new Error("S3 copy did not start")), 5000)),
        ]);
        const deletion = fetch(base, {
          method: "DELETE", headers: { cookie: member.cookie }, signal: AbortSignal.timeout(10000),
        });
        const [confirmed, deleted] = await Promise.all([confirmation, deletion]);
        assert.equal(confirmed.status, 200);
        assert.equal(deleted.status, 204);
        assert.ok(missing.isDone() && source.isDone() && copy.isDone());
        assert.ok(stagedDelete.isDone() && publishedDelete.isDone());
        const remaining = await db.query('SELECT status FROM "Resource" WHERE id = $1', [id]);
        assert.equal(remaining.rows[0].status, "DELETING");
      } finally {
        nock.cleanAll();
        await db.query('DELETE FROM "Resource" WHERE id = $1', [id]);
        for (const [key, value] of Object.entries(previous)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    });

    await t.test("keeps a cleanup tombstone when S3 copy finishes after confirmation timeout", { timeout: 60_000 }, async () => {
      const keys = ["S3_REGION", "S3_ENDPOINT", "S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"];
      const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
      const endpoint = "http://127.0.0.1:19090";
      const id = "resource-late-copy";
      await insertResource(id, projectA, "experiment-a", "Late copy", "DATA", "PENDING", null);
      let started;
      const copyStarted = new Promise((resolve) => { started = resolve; });
      const base = `${origin}/api/projects/${projectA}/resources/${id}`;
      try {
        Object.assign(process.env, {
          S3_REGION: "us-east-1", S3_ENDPOINT: endpoint, S3_BUCKET: "labsync-test",
          S3_ACCESS_KEY_ID: "test-key", S3_SECRET_ACCESS_KEY: "test-secret",
        });
        const missing = nock(endpoint).head(`/labsync-test/${id}`)
          .reply(404, "", { "x-amz-error-code": "NoSuchKey" });
        const source = nock(endpoint).head(`/labsync-test/staging/${id}`)
          .reply(200, "", {
            etag: '"late-etag"', "content-length": "23", "content-type": "application/pdf",
          });
        const copy = nock(endpoint).put(`/labsync-test/${id}`)
          .matchHeader("content-type", "application/pdf")
          .query(true)
          .delay(17_000)
          .reply(() => {
            started();
            return [200, '<CopyObjectResult><ETag>"late-etag"</ETag><LastModified>2026-11-23T00:00:00.000Z</LastModified></CopyObjectResult>', { "content-type": "application/xml" }];
          });

        const confirm = fetch(`${base}/complete`, {
          method: "POST", headers: { cookie: member.cookie }, signal: AbortSignal.timeout(35_000),
        });
        await Promise.race([
          copyStarted,
          new Promise((_, reject) => setTimeout(() => reject(new Error("Copy did not start")), 5000)),
        ]);
        // Allow the Prisma 15-second transaction to time out before DELETE begins.
        await new Promise((resolve) => setTimeout(resolve, 15_600));
        const firstStagedDelete = nock(endpoint).delete(`/labsync-test/staging/${id}`).query(true).reply(204);
        const firstPublishedDelete = nock(endpoint).delete(`/labsync-test/${id}`).query(true).reply(204);
        const removed = await fetch(base, {
          method: "DELETE", headers: { cookie: member.cookie }, signal: AbortSignal.timeout(10_000),
        });
        assert.equal(removed.status, 204);
        assert.ok(firstStagedDelete.isDone() && firstPublishedDelete.isDone());
        const confirmation = await confirm;
        assert.equal(confirmation.status, 503);
        assert.ok(missing.isDone() && source.isDone() && copy.isDone());

        // The late copy can republish after DELETE. The row must still be
        // present so a subsequent cleanup pass can identify this object key.
        const row = await db.query('SELECT status, "objectKey" FROM "Resource" WHERE id = $1', [id]);
        assert.equal(row.rows[0].status, "DELETING");
        const repeatedStaged = nock(endpoint).delete(`/labsync-test/staging/${id}`).query(true).reply(204);
        const repeatedPublished = nock(endpoint).delete(`/labsync-test/${id}`).query(true).reply(204);
        const retry = await fetch(base, {
          method: "DELETE", headers: { cookie: member.cookie }, signal: AbortSignal.timeout(10_000),
        });
        assert.equal(retry.status, 204);
        assert.ok(repeatedStaged.isDone() && repeatedPublished.isDone());
        const retained = await db.query('SELECT status FROM "Resource" WHERE id = $1', [id]);
        assert.equal(retained.rows[0].status, "DELETING");
      } finally {
        nock.cleanAll();
        await db.query('DELETE FROM "Resource" WHERE id = $1', [id]);
        for (const [key, value] of Object.entries(previous)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    });

    await t.test("validates experiment APIs", async (suite) => {
      const endpoint = `${origin}/api/projects/${projectA}/experiments`;

      const getExperiments = (cookie, projectId = projectA) =>
        fetch(`${origin}/api/projects/${projectId}/experiments`, {
          headers: cookie ? { cookie } : {},
          signal: AbortSignal.timeout(10_000),
        });

      await suite.test("requires login", async () => {
        const response = await getExperiments();
        assert.equal(response.status, 401);
      });

      await suite.test("rejects nonmembers", async () => {
        const response = await getExperiments(outsider.cookie);
        assert.equal(response.status, 403);
      });

      await suite.test("isolates project experiments", async () => {
        const response = await getExperiments(member.cookie);
        assert.equal(response.status, 200);

        const { experiments } = await response.json();
        assert.deepEqual(experiments.map(({ id }) => id), ["experiment-a"]);

        const other = await getExperiments(member.cookie, projectB);
        assert.equal(other.status, 200);
        assert.deepEqual(
          (await other.json()).experiments.map(({ id }) => id),
          ["experiment-b"],
        );
      });

      await suite.test("creates an experiment", async () => {
        const response = await fetch(endpoint, {
          method: "POST",
          headers: {
            cookie: member.cookie,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            name: "New Experiment",
            description: "Testing resource management",
          }),
          signal: AbortSignal.timeout(10_000),
        });

        assert.equal(response.status, 201);

        const { experiment } = await response.json();
        assert.equal(experiment.name, "New Experiment");
        assert.equal(experiment.description, "Testing resource management");

        const { rows } = await db.query(
          'SELECT "projectId" FROM "Experiment" WHERE id = $1',
          [experiment.id],
        );
        assert.equal(rows[0].projectId, projectA);
      });

      await suite.test("rejects invalid experiment details", async () => {
        const response = await fetch(endpoint, {
          method: "POST",
          headers: {
            cookie: member.cookie,
            "content-type": "application/json",
          },
          body: JSON.stringify({ name: "   " }),
          signal: AbortSignal.timeout(10_000),
        });

        assert.equal(response.status, 400);
      });

      const deleteExperiment = (cookie, experimentId, projectId = projectA) =>
        fetch(`${origin}/api/projects/${projectId}/experiments/${encodeURIComponent(experimentId)}`, {
          method: "DELETE",
          headers: cookie ? { cookie } : {},
          signal: AbortSignal.timeout(10_000),
        });
      const insertExperiment = (id) =>
        db.query(
          `INSERT INTO "Experiment" (id, "projectId", name) VALUES ($1, $2, $1)`,
          [id, projectA],
        );
      const experimentExists = async (id) =>
        (await db.query('SELECT 1 FROM "Experiment" WHERE id = $1', [id])).rows.length === 1;
      const expireUpload = (id) => db.query(
        'UPDATE "Resource" SET "createdAt" = $2 WHERE id = $1',
        [id, new Date(Date.now() - 25 * 60 * 60 * 1000)],
      );

      await suite.test("deleting an experiment requires login and membership", async () => {
        await insertExperiment("experiment-delete-auth");
        assert.equal((await deleteExperiment(undefined, "experiment-delete-auth")).status, 401);
        assert.equal((await deleteExperiment(outsider.cookie, "experiment-delete-auth")).status, 403);
        assert.equal(await experimentExists("experiment-delete-auth"), true);
        await db.query('DELETE FROM "Experiment" WHERE id = $1', ["experiment-delete-auth"]);
      });

      await suite.test("deletes an empty experiment", async () => {
        await insertExperiment("experiment-delete-empty");
        const response = await deleteExperiment(member.cookie, "experiment-delete-empty");
        assert.equal(response.status, 204);
        assert.equal(await experimentExists("experiment-delete-empty"), false);

        const list = await getExperiments(member.cookie);
        assert.equal(
          (await list.json()).experiments.some(({ id }) => id === "experiment-delete-empty"),
          false,
        );
        // Deleting it again reports that it is gone.
        assert.equal((await deleteExperiment(member.cookie, "experiment-delete-empty")).status, 404);
      });

      await suite.test("does not delete another project's experiment", async () => {
        const response = await deleteExperiment(member.cookie, "experiment-b");
        assert.equal(response.status, 404);
        assert.equal(await experimentExists("experiment-b"), true);
      });

      await suite.test("refuses to delete an experiment that still has files", async () => {
        for (const status of ["AVAILABLE", "PENDING"]) {
          const experimentId = `experiment-delete-${status.toLowerCase()}`;
          const resourceId = `resource-delete-${status.toLowerCase()}`;
          await insertExperiment(experimentId);
          await insertResource(resourceId, projectA, experimentId, "Keeps experiment", "DATA", status, null);

          const response = await deleteExperiment(member.cookie, experimentId);
          assert.equal(response.status, 409, status);
          assert.match((await response.json()).error, /files/);
          assert.equal(await experimentExists(experimentId), true, status);
          const { rows } = await db.query('SELECT "experimentId" FROM "Resource" WHERE id = $1', [resourceId]);
          assert.equal(rows[0].experimentId, experimentId, status);

          await db.query('DELETE FROM "Resource" WHERE id = $1', [resourceId]);
          await db.query('DELETE FROM "Experiment" WHERE id = $1', [experimentId]);
        }
      });

      await suite.test("deleted files left as DELETING records do not block deletion", async () => {
        await insertExperiment("experiment-delete-tombstone");
        await insertResource("resource-delete-tombstone", projectA, "experiment-delete-tombstone", "Deleted file", "DATA", "DELETING", null);

        const response = await deleteExperiment(member.cookie, "experiment-delete-tombstone");
        assert.equal(response.status, 204);
        assert.equal(await experimentExists("experiment-delete-tombstone"), false);
        // The tombstone stays for storage reconciliation, detached from the deleted experiment.
        const { rows } = await db.query('SELECT status, "experimentId" FROM "Resource" WHERE id = $1', ["resource-delete-tombstone"]);
        assert.deepEqual(rows[0], { status: "DELETING", experimentId: null });

        await db.query('DELETE FROM "Resource" WHERE id = $1', ["resource-delete-tombstone"]);
      });

      await suite.test("deletes an experiment with an abandoned upload and keeps a cleanup record", async () => {
        const experimentId = "experiment-delete-expired";
        const resourceId = "resource-delete-expired";
        const storageOrigin = "http://127.0.0.1:19090";
        const storageEnv = {
          S3_REGION: "us-east-1", S3_ENDPOINT: storageOrigin, S3_BUCKET: "labsync-test",
          S3_ACCESS_KEY_ID: "test-key", S3_SECRET_ACCESS_KEY: "test-secret",
        };
        const previous = Object.fromEntries(Object.keys(storageEnv).map((key) => [key, process.env[key]]));
        await insertExperiment(experimentId);
        await insertResource(resourceId, projectA, experimentId, "Abandoned upload", "DATA", "PENDING", null);
        await expireUpload(resourceId);

        try {
          Object.assign(process.env, storageEnv);
          const cleanup = nock(storageOrigin)
            .delete(`/labsync-test/staging/${resourceId}`).query(true).reply(204)
            .delete(`/labsync-test/${resourceId}`).query(true).reply(204);

          assert.equal((await deleteExperiment(member.cookie, experimentId)).status, 204);
          assert.equal(await experimentExists(experimentId), false);
          assert.ok(cleanup.isDone());
          const { rows } = await db.query(
            'SELECT status, "experimentId", "objectKey" FROM "Resource" WHERE id = $1', [resourceId],
          );
          assert.deepEqual(rows[0], { status: "DELETING", experimentId: null, objectKey: resourceId });

          const confirmation = await fetch(`${origin}/api/projects/${projectA}/resources/${resourceId}/complete`, {
            method: "POST", headers: { cookie: member.cookie }, signal: AbortSignal.timeout(10_000),
          });
          assert.equal(confirmation.status, 409);
        } finally {
          nock.cleanAll();
          for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
          }
          await db.query('DELETE FROM "Resource" WHERE id = $1', [resourceId]);
        }
      });
    });

    await t.test("requires a valid session", async () => {
      const response = await getResources(projectA);
      assert.equal(response.status, 401);
    });

    await t.test("rejects nonmembers", async () => {
      const response = await getResources(projectA, outsider.cookie);
      assert.equal(response.status, 403);
    });

    await t.test("isolates projects and hides pending files", async () => {
      const response = await getResources(projectA, member.cookie);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "no-store");

      const { resources } = await response.json();
      assert.equal(resources.length, 1);
      assert.equal(resources[0].id, "resource-a");
      assert.equal(resources[0].sizeBytes, "12345");
      assert.equal(resources[0].title, "Protocol A");
      assert.equal(resources[0].objectKey, undefined);
    });

    await t.test("filters resources by type and experiment", async () => {
      const matching = await getResources(
        projectA,
        member.cookie,
        "?type=PROTOCOL&experimentId=experiment-a",
      );

      assert.equal(matching.status, 200);
      assert.equal((await matching.json()).resources.length, 1);

      const missing = await getResources(
        projectA,
        member.cookie,
        "?experimentId=experiment-b",
      );

      assert.equal(missing.status, 200);
      assert.deepEqual(await missing.json(), { resources: [] });
    });

    await t.test("publishes resource changes only after writes commit and only to their project", async (live) => {
      const onCleanup = cleanupAfter(live);
      const request = (projectId, path, cookie, options = {}) =>
        fetch(`${origin}/api/projects/${projectId}/${path}`, {
          signal: AbortSignal.timeout(10_000),
          ...options,
          headers: { ...(cookie ? { cookie } : {}), ...options.headers },
        });

      assert.equal((await request(projectB, "events")).status, 401);
      assert.equal((await request(projectA, "events", outsider.cookie)).status, 403);

      async function connect(projectId) {
        const controller = new AbortController();
        onCleanup(() => controller.abort());
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
        const response = await request(projectId, "events", member.cookie, { signal });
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

      const readSameProject = await connect(projectB);
      const readOtherProject = await connect(projectA);
      const otherProjectEvent = readOtherProject();
      const experimentsChanged = 'event: resources.changed\ndata: {"change":"experiments"}';
      const resourcesChanged = 'event: resources.changed\ndata: {"change":"resources"}';
      const silence = Symbol("no event");
      const post = (path, body) => request(projectB, path, outsider.cookie, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });

      const experimentEvent = readSameProject();
      assert.equal((await post("experiments", { name: " " })).status, 400);
      assert.equal(await Promise.race([experimentEvent, delay(120, silence)]), silence);
      const created = await post("experiments", { name: "Shared experiment" });
      assert.equal(created.status, 201);
      const { experiment } = await created.json();
      assert.equal(await experimentEvent, experimentsChanged);
      const experiments = await request(projectB, "experiments", member.cookie);
      assert.ok((await experiments.json()).experiments.some(({ id }) => id === experiment.id));

      const endpoint = "http://127.0.0.1:19090";
      const storageEnv = {
        S3_REGION: "us-east-1", S3_ENDPOINT: endpoint, S3_BUCKET: "labsync-test",
        S3_ACCESS_KEY_ID: "test-key", S3_SECRET_ACCESS_KEY: "test-secret",
      };
      const previous = Object.fromEntries(Object.keys(storageEnv).map((key) => [key, process.env[key]]));
      onCleanup(() => {
        nock.cleanAll();
        for (const [key, value] of Object.entries(previous)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      });
      Object.assign(process.env, storageEnv);

      const uploadEvent = readSameProject();
      const initialized = await post("resources/uploads", {
        title: "Shared file", type: "DATA", mimeType: "text/plain", experimentId: experiment.id,
      });
      assert.equal(initialized.status, 201);
      const { resource } = await initialized.json();
      const key = `projects/${projectB}/resources/${resource.id}`;
      const destination = nock(endpoint)
        .head(`/labsync-test/${key}`).reply(404, "", { "x-amz-error-code": "NoSuchKey" });
      const staging = nock(endpoint)
        .head(`/labsync-test/staging/${key}`).reply(200, "", {
          etag: '"test-etag"', "content-length": "23", "content-type": "text/plain",
        });
      const copy = nock(endpoint)
        .put(`/labsync-test/${key}`).query(true)
        .reply(200, '<CopyObjectResult><ETag>"test-etag"</ETag></CopyObjectResult>', { "content-type": "application/xml" });
      assert.equal(await Promise.race([uploadEvent, delay(120, silence)]), silence);
      const completed = await post(`resources/${resource.id}/complete`);
      assert.equal(completed.status, 200);
      assert.ok(destination.isDone() && staging.isDone() && copy.isDone());
      assert.equal(await uploadEvent, resourcesChanged);
      const listing = await getResources(projectB, member.cookie, `?experimentId=${experiment.id}`);
      assert.deepEqual((await listing.json()).resources.map(({ id }) => id), [resource.id]);

      const remove = (path) => request(projectB, path, outsider.cookie, { method: "DELETE" });
      const fileDeletionEvent = readSameProject();
      assert.equal((await remove(`experiments/${experiment.id}`)).status, 409);
      assert.equal(await Promise.race([fileDeletionEvent, delay(120, silence)]), silence);

      const failedCleanup = nock(endpoint)
        .delete(`/labsync-test/staging/${key}`).query(true)
        .reply(403, "<Error><Code>AccessDenied</Code></Error>", { "content-type": "application/xml" });
      const failedRemoval = remove(`resources/${resource.id}`);
      assert.equal(await fileDeletionEvent, resourcesChanged);
      const afterRemoval = await getResources(projectB, member.cookie, `?experimentId=${experiment.id}`);
      assert.deepEqual((await afterRemoval.json()).resources, []);
      assert.equal((await failedRemoval).status, 503);
      assert.ok(failedCleanup.isDone());

      const experimentDeletionEvent = readSameProject();
      const cleanup = nock(endpoint)
        .delete(`/labsync-test/staging/${key}`).query(true).reply(204)
        .delete(`/labsync-test/${key}`).query(true).reply(204);
      assert.equal((await remove(`resources/${resource.id}`)).status, 204);
      assert.ok(cleanup.isDone());
      assert.equal(await Promise.race([experimentDeletionEvent, delay(120, silence)]), silence);

      assert.equal((await remove(`experiments/${experiment.id}`)).status, 204);
      assert.equal(await experimentDeletionEvent, experimentsChanged);
      const afterExperimentDeletion = await request(projectB, "experiments", member.cookie);
      assert.ok((await afterExperimentDeletion.json()).experiments.every(({ id }) => id !== experiment.id));
      assert.equal(await Promise.race([otherProjectEvent, delay(120, silence)]), silence);
    });
  } finally {
    // Database cleanup is handled by the registered test hooks.
  }
});
