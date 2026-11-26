import assert from "node:assert/strict";
import { test } from "node:test";
import { ProjectAccessError, projectAccessIssue, recheckProjectAccess, throwIfProjectAccessLost } from "../src/lib/project-access.ts";

// The helper runs in the browser, where same-origin API responses carry the page's origin.
// 该函数在浏览器中运行，同源接口响应的地址带有页面的源地址。
Object.defineProperty(globalThis, "window", { value: { location: { origin: "http://localhost:3000" } }, configurable: true });

const PROJECT = "project 1";
const api = `http://localhost:3000/api/projects/${encodeURIComponent(PROJECT)}`;

function response(status: number, url: string, error?: string): Response {
  const result = new Response(status === 204 ? null : JSON.stringify(error ? { error } : {}), {
    status,
    headers: { "Content-Type": "application/json" },
  });
  Object.defineProperty(result, "url", { value: url });
  return result;
}

/** A fake fetch for the membership check that records the URLs it was asked for. */
function membersRead(status: number | "network-error") {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetchImpl = async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (status === "network-error") throw new TypeError("fetch failed");
    return response(status, `http://localhost:3000${url}`);
  };
  return { fetchImpl, calls };
}

test("401 from a project write means the session is gone, without a membership check", async () => {
  const check = membersRead(200);
  assert.equal(await projectAccessIssue(PROJECT, response(401, `${api}/calendar/availability`), check.fetchImpl), "unauthorized");
  assert.equal(check.calls.length, 0);
});

test("403 confirmed by the protected member read means membership was lost", async () => {
  // Alice saw the calendar, was removed from the project, then pressed Save.
  const check = membersRead(403);
  const save = response(403, `${api}/calendar/availability`, "Project membership is required.");
  assert.equal(await projectAccessIssue(PROJECT, save, check.fetchImpl), "forbidden");
  assert.equal(check.calls.length, 1);
  assert.equal(check.calls[0].url, `/api/projects/${encodeURIComponent(PROJECT)}/members`);
  assert.equal(check.calls[0].init?.credentials, "same-origin");
  assert.equal(check.calls[0].init?.cache, "no-store");
});

test("403 for an action limited to another member keeps the page when the member read succeeds", async () => {
  const cases = [
    response(403, `${api}/calendar/meetings/m1`, "Only a current project member who proposed the meeting can cancel it."),
    response(403, `${api}/calendar/availability`, "A trusted request origin is required."),
    response(403, `${api}/resources/r1`, "Only the uploader can delete this resource."),
    response(403, `${api}/resources/r1/complete`, "Only the uploader can complete this upload."),
  ];
  for (const failed of cases) {
    const check = membersRead(200);
    assert.equal(await projectAccessIssue(PROJECT, failed, check.fetchImpl), null, failed.url);
    assert.equal(check.calls.length, 1, failed.url);
  }
});

test("a 403 whose membership check finds no session is reported as signed out", async () => {
  const check = membersRead(401);
  assert.equal(await projectAccessIssue(PROJECT, response(403, `${api}/calendar/meetings`), check.fetchImpl), "unauthorized");
});

test("a failed membership check keeps the operation error instead of hiding the page", async () => {
  for (const status of [500, 503, "network-error"] as const) {
    const check = membersRead(status);
    assert.equal(await projectAccessIssue(PROJECT, response(403, `${api}/resources/r1`), check.fetchImpl), null, String(status));
  }
});

test("cloud storage 403s are not project permission errors", async () => {
  const check = membersRead(403);
  const storage = response(403, "https://labsync.nyc3.digitaloceanspaces.com/projects/p/file?X-Amz-Signature=x");
  assert.equal(await projectAccessIssue(PROJECT, storage, check.fetchImpl), null);
  assert.equal(await projectAccessIssue(PROJECT, response(401, "https://bucket.s3.amazonaws.com/key"), check.fetchImpl), null);
  assert.equal(check.calls.length, 0);
});

test("responses from another project's API or without a URL are not classified", async () => {
  const check = membersRead(403);
  assert.equal(await projectAccessIssue(PROJECT, response(403, "http://localhost:3000/api/projects/other/resources"), check.fetchImpl), null);
  assert.equal(await projectAccessIssue(PROJECT, response(403, ""), check.fetchImpl), null);
  assert.equal(check.calls.length, 0);
});

test("successes and other failures are not access issues", async () => {
  const check = membersRead(403);
  for (const status of [200, 204, 400, 404, 409, 503]) {
    assert.equal(await projectAccessIssue(PROJECT, response(status, `${api}/resources/r1`), check.fetchImpl), null, String(status));
  }
  assert.equal(check.calls.length, 0);
});

test("recheckProjectAccess maps the member read to an access issue", async () => {
  assert.equal(await recheckProjectAccess(PROJECT, membersRead(200).fetchImpl), null);
  assert.equal(await recheckProjectAccess(PROJECT, membersRead(401).fetchImpl), "unauthorized");
  assert.equal(await recheckProjectAccess(PROJECT, membersRead(403).fetchImpl), "forbidden");
  assert.equal(await recheckProjectAccess(PROJECT, membersRead("network-error").fetchImpl), null);
});

test("throwIfProjectAccessLost throws only for lost access", async () => {
  await assert.rejects(
    throwIfProjectAccessLost(PROJECT, response(403, `${api}/experiments`), membersRead(403).fetchImpl),
    (error) => error instanceof ProjectAccessError && error.issue === "forbidden",
  );
  await assert.rejects(
    throwIfProjectAccessLost(PROJECT, response(401, `${api}/experiments`), membersRead(200).fetchImpl),
    (error) => error instanceof ProjectAccessError && error.issue === "unauthorized",
  );
  await throwIfProjectAccessLost(PROJECT, response(403, `${api}/resources/r1`), membersRead(200).fetchImpl);
});
