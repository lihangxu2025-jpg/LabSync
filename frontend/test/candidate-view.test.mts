import assert from "node:assert/strict";
import { test } from "node:test";
import {
  candidateResultsRequest,
  candidateSelectionFromQuery,
  currentCandidateView,
  keepsCandidateSubscription,
  nextCandidatePage,
  nextCandidateView,
  readCandidatePage,
  recoverCandidateInvitees,
  type CandidateOutcome,
  type CandidatePageState,
  type CandidateView,
} from "../src/lib/candidate-view.ts";
import { readProjectUpdate } from "../src/lib/project-read.ts";

type Results = { label: string };
const oneOfTwo: Results = { label: "Tue, Dec 15 10:00 · 1 of 2 can attend" };
const twoOfTwo: Results = { label: "Tue, Dec 15 10:00 · 2 of 2 can attend" };
const serverError: CandidateOutcome<Results> = { kind: "failure", message: "Calendar request failed." };
const networkError: CandidateOutcome<Results> = { kind: "failure", message: "Could not reach the server." };

/**
 * The results page as a sequence of finished requests: each request belongs to the filter key it was made for,
 * the page shows only the view for its current key, and it listens for events only while subscribed.
 */
class ResultsPage {
  view: CandidateView<Results> | null = null;
  key: string;
  constructor(key: string) {
    this.key = key;
  }
  finish(outcome: CandidateOutcome<Results>, key = this.key) {
    this.view = nextCandidateView(this.view, key, outcome);
  }
  /** A live event reaches the page only while it keeps its event stream open. */
  receivesEvents() {
    return keepsCandidateSubscription(this.view);
  }
  shown() {
    const current = currentCandidateView(this.view, this.key);
    return current?.status === "ready" ? current.results.label : current?.status ?? "loading";
  }
}

test("a failed background refresh keeps 1/2 and the next event shows 2/2, with no reload or Try again", () => {
  const page = new ResultsPage("2026-12-14|60|alice,bob|0");

  // First load succeeds: 1 of 2 can attend.
  page.finish({ kind: "success", results: oneOfTwo });
  assert.equal(page.shown(), oneOfTwo.label);
  assert.equal(page.receivesEvents(), true);

  // An event triggers a reread that returns 500. The last good result stays and the page keeps listening.
  page.finish(serverError);
  assert.equal(page.shown(), oneOfTwo.label);
  assert.equal(page.receivesEvents(), true, "the event stream must stay open after a failed background refresh");

  // The next relevant event rereads successfully with the same filters: 2 of 2 appears automatically.
  page.finish({ kind: "success", results: twoOfTwo });
  assert.equal(page.shown(), twoOfTwo.label);
  assert.equal(page.receivesEvents(), true);
});

test("a network error during a background refresh also keeps the last results and the subscription", () => {
  const page = new ResultsPage("2026-12-14|60|all|0");
  page.finish({ kind: "success", results: oneOfTwo });
  page.finish(networkError);
  page.finish(networkError);
  assert.equal(page.shown(), oneOfTwo.label);
  assert.equal(page.receivesEvents(), true);
  assert.equal(page.view?.status === "ready" && page.view.refreshError, networkError.message);
  page.finish({ kind: "success", results: twoOfTwo });
  assert.equal(page.view?.status === "ready" && page.view.refreshError, undefined);
});

test("an invalid filter removes old suggestions instead of keeping them like a transient failure", () => {
  const page = new ResultsPage("2026-12-14|60|alice,bob|0");
  page.finish({ kind: "success", results: twoOfTwo });
  page.finish({ kind: "rejected", message: "Every userId must belong to this project." });
  assert.equal(page.shown(), "error");
  assert.equal(page.receivesEvents(), false);
});

test("an invalid invitee response removes withdrawn members and preserves the other selections", () => {
  const members = [
    { userId: "alice", name: "Alice", hasSubmitted: true },
    { userId: "claire", name: "Claire", hasSubmitted: false },
  ];
  const payload = { code: "INVALID_INVITEES", members };
  assert.deepEqual(recoverCandidateInvitees(400, payload, ["alice", "bob"]), { ids: ["alice"], members });
  assert.deepEqual(recoverCandidateInvitees(400, payload, ["bob"]), { ids: [], members });
  assert.equal(recoverCandidateInvitees(400, payload, ["alice"]), null);
  assert.equal(recoverCandidateInvitees(400, { error: "Invalid duration." }, ["alice", "bob"]), null);
  assert.equal(recoverCandidateInvitees(500, payload, ["alice", "bob"]), null);
});

test("a failed first load still shows the error with Try again", () => {
  const page = new ResultsPage("2026-12-14|60|all|0");
  page.finish(serverError);
  assert.equal(page.shown(), "error");
  // Try again changes the key's attempt counter and loads normally.
  page.key = "2026-12-14|60|all|1";
  assert.equal(page.shown(), "loading");
  page.finish({ kind: "success", results: oneOfTwo });
  assert.equal(page.shown(), oneOfTwo.label);
  assert.equal(page.receivesEvents(), true);
});

test("401 and 403 clear the results and stop listening, even after results were shown", () => {
  for (const kind of ["unauthorized", "forbidden"] as const) {
    const page = new ResultsPage("2026-12-14|60|all|0");
    page.finish({ kind: "success", results: oneOfTwo });
    page.finish({ kind });
    assert.equal(page.shown(), kind);
    assert.equal(page.receivesEvents(), false, kind);
  }
});

const projectId = "calendar-project";
const membersPath = `/api/projects/${projectId}/members`;
const firstWeek = "2026-12-14";
const members = [{ userId: "alice", name: "Alice" }];
const rankedResults = { ...oneOfTwo, members: [{ ...members[0], hasSubmitted: true }] };
type RankedResults = typeof rankedResults;

for (const { scenario, status, expected } of [
  { scenario: "the session expires", status: 401, expected: "unauthorized" },
  { scenario: "project membership is revoked", status: 403, expected: "forbidden" },
]) {
  test(`changing weeks with no invitees rechecks access when ${scenario}`, async () => {
    const requests: string[] = [];
    let accessStatus = 200;
    const read = <Payload,>(url: string, signal: AbortSignal) => readProjectUpdate<Payload>(url, signal, async (input) => {
      requests.push(String(input));
      if (accessStatus !== 200) return Response.json({ error: "Access denied" }, { status: accessStatus });
      return Response.json(input === membersPath ? { members } : rankedResults);
    });
    const signal = new AbortController().signal;
    let page: CandidatePageState<RankedResults> = { roster: null, view: null };

    const ranked = candidateResultsRequest(projectId, firstWeek, 60, { mode: "all" });
    const ready = await readCandidatePage<RankedResults>(ranked, signal, read);
    assert.equal(ready.kind, "success");
    page = nextCandidatePage(page, ranked.key, ready);
    assert.equal(page.view?.status, "ready");

    const empty = { mode: "custom" as const, ids: [] };
    const cleared = candidateResultsRequest(projectId, firstWeek, 60, empty);
    const roster = await readCandidatePage<RankedResults>(cleared, signal, read);
    assert.equal(roster.kind, "roster");
    const beforeSwitch = nextCandidatePage(page, cleared.key, roster);
    assert.deepEqual(beforeSwitch, { roster: members, view: null });

    // A different week must trigger another request to the same members URL.
    const nextWeek = candidateResultsRequest(projectId, "2026-12-21", 60, empty);
    assert.notEqual(nextWeek.key, cleared.key);
    accessStatus = status;
    const denial = await readCandidatePage<RankedResults>(nextWeek, signal, read);
    if (denial.kind !== "unauthorized" && denial.kind !== "forbidden") assert.fail("Expected access to be denied");
    assert.equal(denial.kind, expected);
    const afterDenial = { roster: null, view: { key: nextWeek.key, status: expected } };
    assert.deepEqual(nextCandidatePage(beforeSwitch, nextWeek.key, denial), afterDenial);
    assert.deepEqual(nextCandidatePage(page, nextWeek.key, denial), afterDenial);
    assert.deepEqual(requests, [
      `/api/projects/${projectId}/calendar/candidates?weekStart=${firstWeek}&durationMinutes=60`,
      membersPath,
      membersPath,
    ]);
  });
}

test("opening a results URL with userIds= loads only the member roster", async () => {
  const query = new URLSearchParams(`weekStart=${firstWeek}&userIds=`);
  const selection = candidateSelectionFromQuery(query.get("userIds"));
  const request = candidateResultsRequest(projectId, firstWeek, 60, selection);
  const requests: string[] = [];
  const read = <Payload,>(url: string, signal: AbortSignal) => readProjectUpdate<Payload>(url, signal, async (input) => {
    requests.push(String(input));
    return Response.json({ members });
  });
  const outcome = await readCandidatePage<RankedResults>(request, new AbortController().signal, read);
  assert.equal(outcome.kind, "roster");
  assert.deepEqual(nextCandidatePage<RankedResults>({ roster: null, view: null }, request.key, outcome), {
    roster: members,
    view: null,
  });
  assert.deepEqual(requests, [membersPath]);
});

test("results for earlier filters are never shown as results for new ones", () => {
  const page = new ResultsPage("2026-12-14|60|all|0");
  page.finish({ kind: "success", results: oneOfTwo });

  // Switch to 90 minutes: nothing from the 60-minute view is shown while it loads.
  page.key = "2026-12-14|90|all|0";
  assert.equal(page.shown(), "loading");

  // The 90-minute first load fails: show the error for the new filters, not the old 60-minute results.
  page.finish(serverError);
  assert.equal(page.shown(), "error");

  // Switching week behaves the same, and a late response for the previous filters stays off screen.
  page.key = "2026-12-21|90|all|0";
  page.finish({ kind: "success", results: twoOfTwo }, "2026-12-14|90|all|0");
  assert.equal(page.shown(), "loading");
});
