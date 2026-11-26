import assert from "node:assert/strict";
import { test } from "node:test";
import { loginHref, safeReturnPath } from "../src/lib/auth-navigation.ts";

const resultsPath =
  "/projects/cmwoefmb30000l98opjgikzkd/calendar/results?weekStart=2026-11-16&durationMinutes=90&userIds=a%2Cb";
const calendarPath = "/projects/cmwoefmb30000l98opjgikzkd/calendar/availability?weekStart=2026-11-16";

test("keeps in-site calendar paths with their query strings", () => {
  assert.equal(safeReturnPath(resultsPath), resultsPath);
  assert.equal(safeReturnPath(calendarPath), calendarPath);
  assert.equal(safeReturnPath("/"), "/");
  assert.equal(safeReturnPath(["/projects/x/resources", "/other"]), "/projects/x/resources");
});

test("rejects values that are not single-slash in-site paths", () => {
  for (const value of [
    undefined, null, "", "https://example.com/x", "//example.com", "/\\example.com", "\\\\example.com",
    "javascript:alert(1)", "projects/x", "/\tx", `/${"a".repeat(2048)}`,
  ]) {
    assert.equal(safeReturnPath(value), "/", String(value));
  }
});

test("rejects paths that normalize to a protocol-relative URL", () => {
  for (const value of ["/.//evil.com", "/%2e//evil.com", "/%2E%2E//evil.com/x?y=1", "/a/..//evil.com", "/././/evil.com"]) {
    const result = safeReturnPath(value);
    assert.equal(result, "/", value);
    assert.ok(!result.startsWith("//"), value);
  }
});

test("never returns to the login page itself", () => {
  assert.equal(safeReturnPath("/login"), "/");
  assert.equal(safeReturnPath("/login?next=/x"), "/");
});

test("loginHref encodes the return path and omits it for the home page", () => {
  assert.equal(loginHref("/"), "/login");
  assert.equal(loginHref("/.//evil.com"), "/login");
  const href = new URL(loginHref(resultsPath), "http://localhost");
  assert.equal(href.pathname, "/login");
  assert.equal(href.searchParams.get("next"), resultsPath);
});
