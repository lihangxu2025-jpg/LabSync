"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import SignInLink from "@/components/auth/SignInLink";
import { Card, CardContent } from "@/components/ui/card";
import { affectsCandidates, parseCalendarChange } from "@/lib/calendar-events";
import { isRetryableProjectStatus, readProjectUpdate } from "@/lib/project-read";
import {
  candidateResultsRequest,
  candidateSelectionFromQuery,
  currentCandidateView,
  keepsCandidateSubscription,
  nextCandidatePage,
  readCandidatePage,
  recoverCandidateInvitees,
  type CandidatePageOutcome,
  type CandidatePageState,
  type CandidateView,
} from "@/lib/candidate-view";
import { cn } from "@/lib/utils";
import { groupCandidateMembers, type AttendanceGroup, type MemberStatus } from "@/lib/candidate-attendance";
import {
  formatMeetingRange,
  formatWeekRange,
  parseMonday,
  shiftWeek,
  snapToMonday,
} from "@/lib/toronto-time";

/** Rankings and member reply status come from the same candidates response. */
type Candidate = {
  startsAt: string;
  endsAt: string;
  availableUserIds: string[];
  unavailableUserIds: string[];
  fullAttendance: boolean;
};
type CandidatesResponse = { inviteeIds: string[]; members: MemberStatus[]; hasFullAttendance: boolean; candidates: Candidate[] };

const durations = [30, 60, 90] as const;
type Duration = (typeof durations)[number];

function initialDuration(value: string | null): Duration {
  const parsed = Number(value);
  return durations.includes(parsed as Duration) ? parsed as Duration : 60;
}

type ViewState = CandidateView<CandidatesResponse>;

export default function CandidateResults({ projectId, defaultWeekStart }: {
  projectId: string;
  defaultWeekStart: string;
}) {
  // The URL is the only source of the week. Week buttons, links from a calendar page, and back/forward
  // navigation all change ?weekStart=, and the page follows without being remounted.
  const searchParams = useSearchParams();
  const urlWeekStart = parseMonday(searchParams.get("weekStart"));
  const weekStart = urlWeekStart ?? defaultWeekStart;
  const [duration, setDuration] = useState<Duration>(() => initialDuration(searchParams.get("durationMinutes")));
  const [selection, setSelection] = useState(() => candidateSelectionFromQuery(searchParams.get("userIds")));
  const [{ roster, view }, setPage] = useState<CandidatePageState<CandidatesResponse>>({ roster: null, view: null });
  const [attempt, setAttempt] = useState(0);
  // Bumped by live updates. It refetches with the current filters but is not part of the view key,
  // so the results on screen stay until the refreshed ones arrive.
  const [liveRevision, setLiveRevision] = useState(0);

  const { kind: requestKind, path: requestPath, key: requestKey } = candidateResultsRequest(projectId, weekStart, duration, selection);
  const noneSelected = requestKind === "roster";
  const key = `${requestKey}|${attempt}`;

  /**
   * Change the week by rewriting ?weekStart=. Next.js integrates replaceState with useSearchParams.
   */
  function setWeekStart(next: string) {
    const url = new URL(window.location.href);
    url.searchParams.set("weekStart", next);
    // Pass null as in the Next.js docs. Reusing history.state carries the router's own entry,
    // and Next.js then treats the call as no change, so useSearchParams would keep the old week.
    window.history.replaceState(null, "", url);
  }

  // Write the default week into a URL that has none or an invalid one, so reloading keeps the same week.
  useEffect(() => {
    if (urlWeekStart === null) setWeekStart(weekStart);
  }, [urlWeekStart, weekStart]);

  // Mirror the chosen length and invitees into the URL, so reloading or signing in from this page
  // keeps them. "Whole group" omits userIds; a custom choice, even an empty one, writes it.
  useEffect(() => {
    const url = new URL(window.location.href);
    url.searchParams.set("durationMinutes", String(duration));
    if (selection.mode === "all") url.searchParams.delete("userIds");
    else url.searchParams.set("userIds", selection.ids.join(","));
    if (url.href !== window.location.href) window.history.replaceState(null, "", url);
  }, [duration, selection]);

  useEffect(() => {
    const controller = new AbortController();
    const finish = (outcome: CandidatePageOutcome<CandidatesResponse>) =>
      setPage((previous) => nextCandidatePage(previous, key, outcome));
    readCandidatePage<CandidatesResponse>({ kind: requestKind, path: requestPath }, controller.signal, readProjectUpdate).then((outcome) => {
      // Ignore late responses from superseded filters, including their access denials.
      if (controller.signal.aborted) return;
      if (outcome.kind !== "httpError") {
        finish(outcome);
        return;
      }

      const { status, payload } = outcome;
      const recovery = requestKind === "candidates" && selection.mode === "custom" &&
        recoverCandidateInvitees(status, payload, selection.ids);
      if (recovery) {
        setPage((previous) => ({ roster: recovery.members, view: previous.view?.key === key ? null : previous.view }));
        setSelection((current) => current === selection ? { mode: "custom", ids: recovery.ids } : current);
        return;
      }
      const message = typeof payload?.error === "string" ? payload.error : `Request failed (${status}).`;
      finish({ kind: isRetryableProjectStatus(status) ? "failure" : "rejected", message });
    }, () => {
      if (!controller.signal.aborted) {
        finish({ kind: "failure", message: "Could not reach the server. Check your connection and try again." });
      }
    });
    // Abort the previous request whenever a filter changes or the page unmounts.
    return () => controller.abort();
    // The request key includes the selected week even when the roster URL stays the same.
  }, [key, requestKind, requestPath, selection, liveRevision]);

  const current = currentCandidateView(view, key);
  const accessDenied = current?.status === "unauthorized" || current?.status === "forbidden";
  // Availability events refresh rankings. An empty selection only needs the roster read.
  const canSubscribe = !noneSelected && keepsCandidateSubscription(view);
  const weekStartRef = useRef(weekStart);
  weekStartRef.current = weekStart;

  useEffect(() => {
    if (!canSubscribe) return;
    const stream = new EventSource(`/api/projects/${encodeURIComponent(projectId)}/events`);
    const refetch = () => setLiveRevision((revision) => revision + 1);
    // The first connection and every reconnect reread, covering changes made while disconnected.
    stream.addEventListener("open", refetch);
    // Rankings use saved availability only, so reread for this week's availability, not for meetings.
    stream.addEventListener("calendar.changed", (event) => {
      if (affectsCandidates(parseCalendarChange(event.data), weekStartRef.current)) refetch();
    });
    // Retry when the device comes back online, in case a reread failed while offline.
    window.addEventListener("online", refetch);
    return () => {
      stream.close();
      window.removeEventListener("online", refetch);
    };
  }, [canSubscribe, projectId]);

  function toggleMember(userId: string) {
    setSelection((previous) => {
      const ids = previous.mode === "all" ? (roster ?? []).map((member) => member.userId) : previous.ids;
      const next = ids.includes(userId) ? ids.filter((id) => id !== userId) : [...ids, userId];
      return { mode: "custom", ids: next.sort() };
    });
  }

  return (
    <div className="space-y-6">
      <header>
        <Link href={`/projects/${encodeURIComponent(projectId)}/calendar/availability?weekStart=${weekStart}`}
          className="text-sm text-slate-600 hover:underline">← Back to calendar</Link>
        <h1 className="mt-4 text-2xl font-semibold tracking-tight">Meeting results</h1>
        <p className="mt-2 text-slate-600">
          Suggested times for one week, based on the availability members have submitted.
        </p>
      </header>
      <Card className="border-slate-200">
        <CardContent className="space-y-6">
          <section aria-labelledby="week-heading">
            <h2 id="week-heading" className="text-sm font-medium text-slate-700">Week (Toronto time)</h2>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button type="button" aria-label="Previous week" onClick={() => setWeekStart(shiftWeek(weekStart, -1))}
                className="rounded-md border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-100">
                Previous
              </button>
              <p className="min-w-44 text-center font-medium" aria-live="polite">{formatWeekRange(weekStart)}</p>
              <button type="button" aria-label="Next week" onClick={() => setWeekStart(shiftWeek(weekStart, 1))}
                className="rounded-md border border-slate-300 px-3 py-1.5 text-sm hover:bg-slate-100">
                Next
              </button>
              <label className="flex items-center gap-2 text-sm text-slate-600">
                <span className="sr-only">Pick a date in the week</span>
                <input type="date" value={weekStart} className="rounded-md border border-slate-300 px-2 py-1"
                  onChange={(event) => {
                    const monday = snapToMonday(event.target.value);
                    if (monday) setWeekStart(monday);
                  }} />
              </label>
            </div>
          </section>

          <fieldset>
            <legend className="text-sm font-medium text-slate-700">Meeting length</legend>
            <div className="mt-2 flex gap-2">
              {durations.map((minutes) => (
                <label key={minutes} className={cn(
                  "cursor-pointer rounded-md border px-3 py-1.5 text-sm",
                  minutes === duration ? "border-slate-900 bg-slate-900 text-white" : "border-slate-300 hover:bg-slate-100",
                )}>
                  <input type="radio" name="duration" value={minutes} checked={minutes === duration}
                    onChange={() => setDuration(minutes)} className="sr-only" />
                  {minutes} min
                </label>
              ))}
            </div>
          </fieldset>

          {/* Hide the member controls entirely without access, so no earlier names stay on screen. */}
          {!accessDenied && (
            <fieldset>
              <legend className="text-sm font-medium text-slate-700">Invitees</legend>
              {roster === null ? (
                // Only claim to be loading while a request is actually in flight.
                <p className="mt-2 text-sm text-slate-500">
                  {current === null ? "Loading members…" : "Members could not be loaded."}
                </p>
              ) : (
                <>
                  <div className="mt-2 flex flex-wrap items-center gap-3 text-sm">
                    <button type="button" onClick={() => setSelection({ mode: "all" })}
                      className={cn("rounded-md border px-3 py-1.5",
                        selection.mode === "all" ? "border-slate-900 bg-slate-900 text-white" : "border-slate-300 hover:bg-slate-100")}>
                      Whole group
                    </button>
                    <button type="button" onClick={() => setSelection({ mode: "custom", ids: [] })}
                      className="rounded-md border border-slate-300 px-3 py-1.5 hover:bg-slate-100">
                      Clear
                    </button>
                    <span className="text-slate-500">
                      {selection.mode === "all" ? "Everyone in the project is invited." : `${selection.ids.length} selected`}
                    </span>
                  </div>
                  <ul className="mt-3 grid gap-2 sm:grid-cols-2">
                    {roster.map((member) => {
                      const checked = selection.mode === "all" || selection.ids.includes(member.userId);
                      // Reply status is week-specific, so show it only when it belongs to the current filters.
                      const status = current?.status === "ready"
                        ? current.results.members.find(({ userId }) => userId === member.userId)
                        : undefined;
                      return (
                        <li key={member.userId}>
                          <label className="flex items-center gap-2 rounded-md border border-slate-200 px-3 py-2">
                            <input type="checkbox" checked={checked} onChange={() => toggleMember(member.userId)} />
                            <span className="min-w-0 flex-1 break-words">{member.name}</span>
                            {status && !status.hasSubmitted && <span className="text-xs text-amber-700">Not yet replied</span>}
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
            </fieldset>
          )}
        </CardContent>
      </Card>

      <section aria-labelledby="results-heading" aria-live="polite">
        <h2 id="results-heading" className="text-xl font-semibold">Suggested times</h2>
        {!noneSelected && current?.status === "ready" && current.refreshError && (
          <p className="mt-2 text-sm text-amber-800">
            Suggested times may be out of date. {" "}
            <button type="button" className="font-medium underline" onClick={() => setLiveRevision((revision) => revision + 1)}>
              Retry update
            </button>
          </p>
        )}
        <Results noneSelected={noneSelected} current={current} onRetry={() => setAttempt((count) => count + 1)} />
      </section>
    </div>
  );
}

function Results({ noneSelected, current, onRetry }: {
  noneSelected: boolean;
  current: ViewState | null;
  onRetry: () => void;
}) {
  if (current?.status === "unauthorized") {
    return (
      <div role="alert" className="mt-3 text-red-700">
        <p>You are not signed in. Sign in to see suggested times for this week.</p>
        {/* Returns here with the same project, week, and filters after signing in. */}
        <SignInLink className="mt-3" />
      </div>
    );
  }
  if (current?.status === "forbidden") {
    return (
      <p role="alert" className="mt-3 text-red-700">
        You are signed in, but your account does not have access to this project.
      </p>
    );
  }
  if (current?.status === "error") {
    return (
      <div role="alert" className="mt-3 text-red-700">
        <p>Could not load suggested times. {current.message}</p>
        <button type="button" onClick={onRetry}
          className="mt-2 rounded-md border border-red-300 px-3 py-1.5 text-sm hover:bg-red-50">
          Try again
        </button>
      </div>
    );
  }

  if (noneSelected) {
    return <p role="alert" className="mt-3 text-amber-800">Select at least one invitee to see suggested times.</p>;
  }
  if (!current) return <p className="mt-3 text-slate-600">Loading suggested times…</p>;

  const { results } = current;
  if (results.candidates.length === 0) {
    return <p className="mt-3 text-slate-600">No meeting times found for this duration.</p>;
  }

  return (
    <>
      <p className={cn("mt-3", results.hasFullAttendance ? "text-emerald-800" : "text-amber-800")}>
        {results.hasFullAttendance
          ? "Times that work for everyone are listed first."
          : "No time works for everyone this week."}
      </p>
      <p className="mt-1 text-sm text-slate-500">
        Top {results.candidates.length} {results.candidates.length === 1 ? "time" : "times"}, ranked by full
        attendance, then number of attendees, then earliest start.
      </p>
      <ol className="mt-4 space-y-3">
        {results.candidates.map((candidate, index) => {
          const { day, time } = formatMeetingRange(candidate.startsAt, candidate.endsAt);
          // Explain attendance with the reply status from the same response as this candidate.
          const groups = groupCandidateMembers(candidate, results.members);
          return (
            <li key={candidate.startsAt}>
              <Card className={cn("border-slate-200", candidate.fullAttendance && "border-emerald-400 ring-1 ring-emerald-200")}>
                <CardContent className="space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <p className="text-sm text-slate-500">#{index + 1}</p>
                      <p className="font-semibold">{day}</p>
                      <p>{time} <span className="text-sm text-slate-500">(Toronto time)</span></p>
                    </div>
                    <div className="text-right">
                      <p className="font-medium">
                        {candidate.availableUserIds.length} of {results.inviteeIds.length} can attend
                      </p>
                      {candidate.fullAttendance && (
                        <span className="mt-1 inline-block rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800">
                          Everyone can attend
                        </span>
                      )}
                    </div>
                  </div>
                  {groups.map((group) => <MemberGroup key={group.kind} group={group} />)}
                </CardContent>
              </Card>
            </li>
          );
        })}
      </ol>
    </>
  );
}

const groupTones: Record<AttendanceGroup["kind"], string> = {
  available: "text-emerald-800",
  unavailable: "text-slate-700",
  notReplied: "text-amber-800",
};

function MemberGroup({ group: { kind, label, members } }: { group: AttendanceGroup }) {
  if (members.length === 0) return null;
  return (
    <div className="text-sm">
      <p className={cn("font-medium", groupTones[kind])}>{label}</p>
      <ul className="mt-1 flex flex-wrap gap-1.5">
        {members.map((member) => (
          <li key={member.userId} className="max-w-full break-words rounded-full bg-slate-100 px-2 py-0.5">
            {member.name}
          </li>
        ))}
      </ul>
    </div>
  );
}
