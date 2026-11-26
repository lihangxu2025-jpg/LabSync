import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ProjectAccessError, projectAccessIssue, recheckProjectAccess, throwIfProjectAccessLost } from "../src/lib/project-access.ts";

// The backend's membership error. The last test checks that the frontend module and the backend use this text.
// 后端的成员资格错误原文。最后一项测试确认前端模块和后端使用的是同一段文字。
const MEMBERSHIP_REQUIRED_ERROR = "Project membership is required.";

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

test("an ambiguous 403 confirmed by the protected member read means membership was lost", async () => {
  // Alice was removed from the project, then tried to cancel her meeting. The cancel 403 alone could also
  // mean "not the proposer", so the member read decides.
  const check = membersRead(403);
  const cancel = response(403, `${api}/calendar/meetings/m1`, "Only a current project member who proposed the meeting can cancel it.");
  assert.equal(await projectAccessIssue(PROJECT, cancel, check.fetchImpl), "forbidden");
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

// Review 4712654660: a write that explicitly denies membership must not depend on the /members check.
// Review 4712654660：明确拒绝成员资格的写请求不能依赖 /members 复核。

const calendarWrites = [
  `${api}/calendar/availability`,
  `${api}/calendar/meetings`,
  `${api}/calendar/meetings/m1`,
];
const resourceWrites = [
  `${api}/experiments`,
  `${api}/resources/uploads`,
  `${api}/resources/r1/complete`,
  `${api}/resources/r1`,
  `${api}/resources/r1/download`,
  `${api}/resources`,
];

test("an explicit membership 403 is forbidden without calling /members, even when /members would fail", async () => {
  for (const failure of [503, "network-error"] as const) {
    for (const url of [...calendarWrites, ...resourceWrites]) {
      const check = membersRead(failure);
      const denied = response(403, url, MEMBERSHIP_REQUIRED_ERROR);
      assert.equal(await projectAccessIssue(PROJECT, denied, check.fetchImpl), "forbidden", `${failure} ${url}`);
      assert.equal(check.calls.length, 0, `/members must not be called: ${failure} ${url}`);
    }
  }
});

test("calendar and resource callers get ProjectAccessError(forbidden), which sends them to their clearing path", async () => {
  // Both pages call throwIfProjectAccessLost and route ProjectAccessError to showAccessIssue, which clears the
  // roster, calendar, and suggestions (calendar) or experiments and files (resources).
  for (const url of [...calendarWrites, ...resourceWrites]) {
    const check = membersRead(503);
    await assert.rejects(
      throwIfProjectAccessLost(PROJECT, response(403, url, MEMBERSHIP_REQUIRED_ERROR), check.fetchImpl),
      (error) => error instanceof ProjectAccessError && error.issue === "forbidden",
      url,
    );
    assert.equal(check.calls.length, 0, url);
  }
});

test("classifying a 403 leaves the original body readable for the operation's own message", async () => {
  const denied = response(403, `${api}/calendar/availability`, MEMBERSHIP_REQUIRED_ERROR);
  await projectAccessIssue(PROJECT, denied, membersRead(503).fetchImpl);
  assert.deepEqual(await denied.json(), { error: MEMBERSHIP_REQUIRED_ERROR });

  const refused = response(403, `${api}/resources/r1`, "Only the uploader can delete this resource.");
  await projectAccessIssue(PROJECT, refused, membersRead(200).fetchImpl);
  assert.deepEqual(await refused.json(), { error: "Only the uploader can delete this resource." });
});

test("an ambiguous 403 still uses the /members check, and a failing check keeps the operation error", async () => {
  const ambiguous: [string, () => Response][] = [
    ["origin", () => response(403, `${api}/calendar/availability`, "A trusted request origin is required.")],
    ["cancel", () => response(403, `${api}/calendar/meetings/m1`, "Only a current project member who proposed the meeting can cancel it.")],
    ["delete", () => response(403, `${api}/resources/r1`, "Only the uploader can delete this resource.")],
    ["complete", () => response(403, `${api}/resources/r1/complete`, "Only the uploader can complete this upload.")],
    ["no error field", () => response(403, `${api}/calendar/availability`)],
    ["non-JSON body", () => Object.defineProperty(new Response("<html>Forbidden</html>", { status: 403 }), "url", { value: `${api}/experiments` })],
  ];
  for (const [name, make] of ambiguous) {
    for (const [members, expected] of [[403, "forbidden"], [200, null], [503, null], ["network-error", null]] as const) {
      const check = membersRead(members);
      assert.equal(await projectAccessIssue(PROJECT, make(), check.fetchImpl), expected, `${name} members=${members}`);
      assert.equal(check.calls.length, 1, `${name} members=${members}`);
    }
  }
});

test("the membership error text matches what the backend sends and what the frontend compares", () => {
  // If either side's wording changes, explicit membership 403s would silently fall back to the /members check.
  // 若任一侧文案改变，明确的成员资格 403 会悄悄退回 /members 复核。
  for (const file of ["../../backend/src/project-access.ts", "../../backend/src/calendar/routes.ts"]) {
    const source = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.ok(source.includes(`error: "${MEMBERSHIP_REQUIRED_ERROR}"`), file);
  }
  const frontend = readFileSync(new URL("../src/lib/project-access.ts", import.meta.url), "utf8");
  assert.ok(frontend.includes(`MEMBERSHIP_REQUIRED_ERROR = "${MEMBERSHIP_REQUIRED_ERROR}"`));
});
