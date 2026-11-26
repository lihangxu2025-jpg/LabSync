"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import SignInLink from "@/components/auth/SignInLink";
import { Card, CardContent } from "@/components/ui/card";
import { affectsCandidates, parseCalendarChange } from "@/lib/calendar-events";
import { isRetryableCalendarStatus, readCalendarUpdate } from "@/lib/calendar-read";
import {
  currentCandidateView,
  keepsCandidateSubscription,
  nextCandidateView,
  recoverCandidateInvitees,
  type CandidateErrorResponse,
  type CandidateOutcome,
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

/**
 * Fields read from GET /calendar/candidates. One response carries the ranking and the whole roster's
 * reply status from the same database snapshot, so the page needs no separate GET /calendar.
 * 从 GET /calendar/candidates 读取的字段。同一份响应包含排序结果和全组回复状态，二者来自同一数据库快照，
 * 因此页面不再单独请求 GET /calendar。
 */
type Member = MemberStatus;
type Candidate = {
  startsAt: string;
  endsAt: string;
  availableUserIds: string[];
  unavailableUserIds: string[];
  fullAttendance: boolean;
};
type CandidatesResponse = { inviteeIds: string[]; members: Member[]; hasFullAttendance: boolean; candidates: Candidate[] };

const durations = [30, 60, 90] as const;
type Duration = (typeof durations)[number];

function initialDuration(value: string | null): Duration {
  const parsed = Number(value);
  return durations.includes(parsed as Duration) ? parsed as Duration : 60;
}

/**
 * "all" queries the whole roster by omitting userIds. "custom" sends exactly the listed IDs,
 * so clearing every box is a distinct state rather than a silent fallback to the whole group.
 * "all" 省略 userIds，查询全体成员；"custom" 只发送列出的 ID。
 * 因此取消所有勾选是独立状态，不会悄悄退回为查询全组。
 */
type Selection = { mode: "all" } | { mode: "custom"; ids: string[] };

type ViewState = CandidateView<CandidatesResponse>;

class RequestError extends Error {
  constructor(readonly status: number, message: string, readonly payload: CandidateErrorResponse | null) {
    super(message);
  }
}

/**
 * Fetch one same-origin API route with the session cookie and turn HTTP failures into RequestError.
 * 携带会话 Cookie 请求同源 API，并将 HTTP 失败转换为 RequestError。
 */
async function getJson<T>(url: string, signal: AbortSignal): Promise<T> {
  const result = await readCalendarUpdate<T>(url, signal);
  if (!result.ok) {
    const body = result.payload as CandidateErrorResponse | null;
    throw new RequestError(result.status, typeof body?.error === "string" ? body.error : `Request failed (${result.status}).`, body);
  }
  return result.payload;
}

export default function CandidateResults({ projectId, defaultWeekStart }: {
  projectId: string;
  defaultWeekStart: string;
}) {
  // The URL is the only source of the week. Week buttons, links from a calendar page, and back/forward
  // navigation all change ?weekStart=, and the page follows without being remounted.
  // URL 是周次的唯一来源。周次按钮、周历页面的链接以及前进后退都会修改 ?weekStart=，页面随之更新而无需重新挂载。
  const searchParams = useSearchParams();
  const urlWeekStart = parseMonday(searchParams.get("weekStart"));
  const weekStart = urlWeekStart ?? defaultWeekStart;
  const [duration, setDuration] = useState<Duration>(() => initialDuration(searchParams.get("durationMinutes")));
  const [selection, setSelection] = useState<Selection>(() => {
    if (!searchParams.has("userIds")) return { mode: "all" };
    const ids = [...new Set((searchParams.get("userIds") ?? "").split(",").filter(Boolean))].sort();
    return { mode: "custom", ids };
  });
  // Names for the member checkboxes. The page is keyed by project, so these always belong to this project.
  // They are cleared on 401 or 403 so that names never outlive the access that revealed them.
  // 成员复选框使用的姓名。页面按项目设置 key，因此这些姓名始终属于当前项目。
  // 收到 401 或 403 时清空，失去访问权限后不再显示之前看到的姓名。
  const [roster, setRoster] = useState<Member[] | null>(null);
  const [view, setView] = useState<ViewState | null>(null);
  const [attempt, setAttempt] = useState(0);
  // Bumped by live updates. It refetches with the current filters but is not part of the view key,
  // so the results on screen stay until the refreshed ones arrive.
  // 实时更新时递增。它按当前筛选重新获取，但不属于视图键，因此新结果到达前屏幕上的结果保持不变。
  const [liveRevision, setLiveRevision] = useState(0);

  const selectionKey = selection.mode === "all" ? "all" : selection.ids.join(",");
  const noneSelected = selection.mode === "custom" && selection.ids.length === 0;
  const key = `${weekStart}|${duration}|${selectionKey}|${attempt}`;

  /**
   * Change the week by rewriting ?weekStart=. Next.js integrates replaceState with useSearchParams.
   * 通过改写 ?weekStart= 切换周次。Next.js 会将 replaceState 同步到 useSearchParams。
   */
  function setWeekStart(next: string) {
    const url = new URL(window.location.href);
    url.searchParams.set("weekStart", next);
    // Pass null as in the Next.js docs. Reusing history.state carries the router's own entry,
    // and Next.js then treats the call as no change, so useSearchParams would keep the old week.
    // 按 Next.js 文档传入 null。若沿用 history.state 会带上路由器自己的记录，
    // Next.js 会视为没有变化，useSearchParams 仍停留在旧周次。
    window.history.replaceState(null, "", url);
  }

  // Write the default week into a URL that has none or an invalid one, so reloading keeps the same week.
  // URL 缺少周次或周次无效时写入默认周次，刷新后仍停留在同一周。
  useEffect(() => {
    if (urlWeekStart === null) setWeekStart(weekStart);
  }, [urlWeekStart, weekStart]);

  // Mirror the chosen length and invitees into the URL, so reloading or signing in from this page
  // keeps them. "Whole group" omits userIds; a custom choice, even an empty one, writes it.
  // 将所选时长和受邀成员同步到 URL，刷新或从本页登录后仍保留。"Whole group" 省略 userIds；
  // 自定义选择（包括全部取消）会写入 userIds。
  useEffect(() => {
    const url = new URL(window.location.href);
    url.searchParams.set("durationMinutes", String(duration));
    if (selection.mode === "all") url.searchParams.delete("userIds");
    else url.searchParams.set("userIds", selection.ids.join(","));
    if (url.href !== window.location.href) window.history.replaceState(null, "", url);
  }, [duration, selection]);

  useEffect(() => {
    if (noneSelected && roster !== null) return;
    const controller = new AbortController();
    const base = `/api/projects/${encodeURIComponent(projectId)}/calendar`;
    const query = new URLSearchParams({ weekStart, durationMinutes: String(duration) });
    if (selection.mode === "custom" && !noneSelected) query.set("userIds", selection.ids.join(","));

    // One request returns the candidates and the whole roster's reply status from the same snapshot,
    // even when only some members are invited. The cards read status only from this response.
    // 一次请求返回候选和全组回复状态，二者来自同一快照，即使只邀请了部分成员也包含全组。
    // 结果卡片只从这份响应读取回复状态。
    const finish = (outcome: CandidateOutcome<CandidatesResponse>) =>
      setView((previous) => nextCandidateView(previous, key, outcome));
    getJson<CandidatesResponse>(`${base}/candidates?${query}`, controller.signal).then((results) => {
      if (controller.signal.aborted) return;
      setRoster(results.members);
      finish({ kind: "success", results });
    }, (error: unknown) => {
      if (controller.signal.aborted) return;
      if (!(error instanceof RequestError)) {
        finish({ kind: "failure", message: "Could not reach the server. Check your connection and try again." });
        return;
      }
      if (error.status === 401 || error.status === 403) {
        // Names never outlive the access that revealed them.
        // 失去访问权限后不再保留之前看到的姓名。
        setRoster(null);
        finish({ kind: error.status === 401 ? "unauthorized" : "forbidden" });
        return;
      }
      const recovery = selection.mode === "custom" && recoverCandidateInvitees(error.status, error.payload, selection.ids);
      if (recovery) {
        setRoster(recovery.members);
        setView((previous) => previous?.key === key ? null : previous);
        setSelection((current) => current === selection ? { mode: "custom", ids: recovery.ids } : current);
        return;
      }
      finish({ kind: isRetryableCalendarStatus(error.status) ? "failure" : "rejected", message: error.message });
    });
    // Abort the previous request whenever a filter changes or the page unmounts.
    // 筛选条件变化或页面卸载时，取消上一次请求。
    return () => controller.abort();
    // The key already encodes every filter input, so the other values read above cannot be stale.
    // key 已包含全部筛选输入，因此上面读取的其他值不会过期。
  }, [key, projectId, liveRevision]);

  const current = currentCandidateView(view, key);
  const accessDenied = current?.status === "unauthorized" || current?.status === "forbidden";
  // Subscribe once results have loaded for a member; signed-out and nonmember views do not connect.
  // 成员的结果加载后才订阅；未登录或非成员的视图不建立连接。
  const canSubscribe = keepsCandidateSubscription(view);
  const weekStartRef = useRef(weekStart);
  weekStartRef.current = weekStart;

  useEffect(() => {
    if (!canSubscribe) return;
    const stream = new EventSource(`/api/projects/${encodeURIComponent(projectId)}/events`);
    const refetch = () => setLiveRevision((revision) => revision + 1);
    // The first connection and every reconnect reread, covering changes made while disconnected.
    // 首次连接和每次重连都重新读取，补上断开期间的变更。
    stream.addEventListener("open", refetch);
    // Rankings use saved availability only, so reread for this week's availability, not for meetings.
    // 排序只使用已保存的空闲，因此只在本周空闲变更时重新读取，会议变更不触发。
    stream.addEventListener("calendar.changed", (event) => {
      if (affectsCandidates(parseCalendarChange(event.data), weekStartRef.current)) refetch();
    });
    // Retry when the device comes back online, in case a reread failed while offline.
    // 设备恢复联网时重试，以防离线期间的重新读取失败。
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

          {/* Hide the member controls entirely without access, so no earlier names stay on screen.
              没有访问权限时完全隐藏成员控件，避免屏幕上残留之前看到的姓名。 */}
          {!accessDenied && (
            <fieldset>
              <legend className="text-sm font-medium text-slate-700">Invitees</legend>
              {roster === null ? (
                // Only claim to be loading while a request is actually in flight.
                // 仅在请求确实进行中时显示加载提示。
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
                      // 回复状态与周次相关，仅在与当前筛选一致时显示。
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
        {/* Returns here with the same project, week, and filters after signing in.
            登录后回到同一项目、同一周和相同筛选条件。 */}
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
          // 用与该候选同一份响应中的回复状态解释出席情况。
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
