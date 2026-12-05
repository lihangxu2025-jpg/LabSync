import assert from "node:assert/strict";
import { test } from "node:test";
import { readProjectList, readProjectUpdate } from "../src/lib/project-read.ts";

const url = "/api/projects/project/calendar?weekStart=2026-11-16";

test("the only live update is recovered after a temporary HTTP failure", async () => {
  let reads = 0;
  const signal = new AbortController().signal;
  const response = await readProjectUpdate(url, signal, async (input, options) => {
    assert.equal(input, url);
    assert.equal(options?.signal, signal);
    assert.equal(options?.cache, "no-store");
    reads += 1;
    return reads === 1 ? new Response(null, { status: 500 }) : Response.json({ updated: true });
  });
  assert.deepEqual(response.payload, { updated: true });
  assert.equal(reads, 2);
});

test("the only live update is recovered after a network failure", async () => {
  let reads = 0;
  const response = await readProjectUpdate(url, new AbortController().signal, async () => {
    reads += 1;
    if (reads === 1) throw new TypeError("Connection reset");
    return Response.json({ updated: true });
  });
  assert.deepEqual(response.payload, { updated: true });
  assert.equal(reads, 2);
});

test("a live read retries when the successful response body disconnects", async () => {
  let reads = 0;
  const result = await readProjectUpdate(url, new AbortController().signal, async () => {
    if (++reads > 1) return Response.json({ updated: true });
    const body = new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode('{"updated":')); },
      pull(controller) { controller.error(new TypeError("Connection closed mid-body")); },
    });
    return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
  });
  assert.deepEqual(result, { ok: true, status: 200, payload: { updated: true } });
  assert.equal(reads, 2);
});

test("a live read retries an incomplete JSON response", async () => {
  let reads = 0;
  const result = await readProjectUpdate(url, new AbortController().signal, async () =>
    ++reads === 1 ? new Response('{"updated":') : Response.json({ updated: true }));
  assert.deepEqual(result.payload, { updated: true });
  assert.equal(reads, 2);
});

test("invalid filters and access denials return immediately", async () => {
  for (const status of [400, 401, 403]) {
    let reads = 0;
    const response = await readProjectUpdate(url, new AbortController().signal, async () => {
      reads += 1;
      return new Response('{"error":', { status });
    });
    assert.equal(response.status, status);
    assert.equal(reads, 1);
  }
});

test("either list can report lost access and cancel the other pending list", async () => {
  const base = "/api/projects/project";
  for (const { denied, pending, status, issue } of [
    { denied: "experiments", pending: "resources", status: 401, issue: "unauthorized" },
    { denied: "resources", pending: "experiments", status: 403, issue: "forbidden" },
  ]) {
    const access = new AbortController();
    const reported: string[] = [];
    const report = (value: string) => reported.push(value);
    let pendingSignal: AbortSignal | null | undefined;
    const pendingRead = readProjectList(`${base}/${pending}`, new AbortController(), access, report,
      async (_input, options) => {
        pendingSignal = options?.signal;
        return new Promise<Response>((_resolve, reject) => {
          pendingSignal?.addEventListener("abort", () => reject(pendingSignal?.reason), { once: true });
        });
      });
    const cancelled = assert.rejects(pendingRead, { name: "AbortError" });

    const result = await readProjectList(`${base}/${denied}`, new AbortController(), access, report,
      async () => Response.json({ error: "Access denied" }, { status }));

    assert.equal(result.status, status);
    assert.deepEqual(reported, [issue]);
    assert.equal(pendingSignal?.aborted, true);
    await cancelled;
  }
});

test("list reads still work and cancel together when AbortSignal.any is unavailable", async (t) => {
  const descriptor = Object.getOwnPropertyDescriptor(AbortSignal, "any");
  if (descriptor) {
    Reflect.deleteProperty(AbortSignal, "any");
    t.after(() => { Object.defineProperty(AbortSignal, "any", descriptor); });
  }
  assert.equal(AbortSignal.any, undefined);

  const base = "/api/projects/project";
  const access = new AbortController();
  const reported: string[] = [];
  const report = (issue: string) => reported.push(issue);
  const experiments = await readProjectList(`${base}/experiments`, new AbortController(), access, report,
    async () => Response.json({ experiments: [] }));
  assert.deepEqual(experiments, { ok: true, status: 200, payload: { experiments: [] } });

  // Keep the file-list request pending so the denial must cancel it before this mock can settle.
  const resources = readProjectList(`${base}/resources`, new AbortController(), access, report,
    async (_input, options) => {
      const signal = options?.signal;
      assert.ok(signal);
      return new Promise<Response>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    });
  const cancelled = assert.rejects(resources, { name: "AbortError" });

  const denied = await readProjectList(`${base}/experiments`, new AbortController(), access, report,
    async () => Response.json({ error: "Access denied" }, { status: 403 }));
  assert.equal(denied.status, 403);
  assert.deepEqual(reported, ["forbidden"]);
  assert.equal(access.signal.aborted, true);
  await cancelled;
});

test("persistent failures stop after three retries and return the last response", async () => {
  let reads = 0;
  const response = await readProjectUpdate(url, new AbortController().signal, async () => {
    reads += 1;
    return Response.json({ reads }, { status: 503 });
  });
  assert.equal(response.status, 503);
  assert.deepEqual(response.payload, { reads: 4 });
  assert.equal(reads, 4);
});

test("changing filters or weeks aborts the pending retry", async () => {
  const controller = new AbortController();
  let reads = 0;
  const pending = readProjectUpdate(url, controller.signal, async () => {
    reads += 1;
    return new Response(null, { status: 500 });
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(reads, 1);
});
