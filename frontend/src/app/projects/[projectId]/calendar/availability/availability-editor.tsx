"use client";

import Link from "next/link";
import { useSearchParams, useSelectedLayoutSegments } from "next/navigation";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  buildTorontoWeekGrid, calendarCellMinutes as CELL_MINUTES, calendarCellsPerDay as CELLS_PER_DAY,
  calendarDaysPerWeek as DAYS_PER_WEEK, calendarTimeLabel as timeLabel, calendarTimeZone as TIME_ZONE,
  currentTorontoMonday, formatMeetingRange, formatWeekRange, meetingTimeFromInstant, parseMonday, resolveTorontoMeetingTime,
  selectTorontoMeetingRange, shiftWeek, type CalendarGridRange, type TorontoGridCell, type TorontoMeetingTime,
} from "@/lib/toronto-time";
import SignInLink from "@/components/auth/SignInLink";
import { AvailabilitySaveEvents, availabilitySaveAction, parseCalendarChange } from "@/lib/calendar-events";
import { isRetryableCalendarStatus, readCalendarUpdate } from "@/lib/calendar-read";
import { recoverCandidateInvitees, type CandidateErrorResponse } from "@/lib/candidate-view";
import { ProjectAccessError, throwIfProjectAccessLost, type AccessIssue } from "@/lib/project-access";
import CalendarTimeline from "./calendar-timeline";
import styles from "./calendar-timeline.module.css";

const DURATIONS = [30, 60, 90] as const;
const cellMilliseconds = CELL_MINUTES * 60_000;
const savingNoticeDelayMs = 250;
// Half-hour slots shown by default (8:00–22:00) and in the full-day view.
// 默认显示的半小时格范围（8:00–22:00）以及全天视图的范围。
const WORKING_SLOTS = { start: 16, end: 44 };
const FULL_DAY_SLOTS = { start: 0, end: CELLS_PER_DAY };
const secondaryButton = "inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 enabled:hover:bg-slate-50 disabled:opacity-50";
const primaryButton = "inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 text-sm font-medium text-white enabled:hover:bg-blue-700 disabled:opacity-50";
const field = "min-h-9 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-normal";
const calendarFooter = "shrink-0 rounded-b-xl border-t border-slate-200 bg-slate-50/70 px-3 py-2.5 sm:px-4 min-[1180px]:[@media(min-height:32rem)]:min-h-[4.75rem]";
const chip = "rounded-full border px-3 py-1 text-xs font-medium disabled:opacity-50";
const chipOn = "border-blue-200 bg-blue-50 text-blue-800";
const chipOff = "border-slate-300 bg-white text-slate-600 enabled:hover:bg-slate-50";
const textLink = "rounded py-1 text-sm font-medium text-blue-700 enabled:hover:underline disabled:opacity-50";
const timeSlots = Array.from({ length: CELLS_PER_DAY + 1 }, (_, index) => index);

type Duration = (typeof DURATIONS)[number];
type LoadState = "loading" | "ready" | "error";
type SaveState = "idle" | "saving" | "saved" | "error";
type CandidateState = "idle" | "loading" | "ready" | "error";
type CalendarMode = "availability" | "meeting";
type CalendarDrag = { mode: "availability"; value: boolean; last: number } | { mode: "meeting"; anchor: number };
type CalendarPanel =
  | { kind: "finder" }
  | { kind: "members" }
  | { kind: "meetings"; meetingIds?: string[] }
  | { kind: "day"; day: number };

type CalendarMember = { userId: string; name: string; hasSubmitted: boolean };
type TimeRange = { startsAt: string; endsAt: string };
type MeetingDraft = { startsAt: TorontoMeetingTime; endsAt: TorontoMeetingTime; selectionError?: string };
type CalendarInterval = TimeRange & { userId: string };
type MeetingSlot = TimeRange & { id: string; createdBy: string; createdByName: string };
type MeetingCancellation = { meeting: MeetingSlot; pending: boolean; error?: string };
type CalendarResponse = {
  projectId: string;
  weekStart: string;
  timeZone: string;
  members: CalendarMember[];
  availability: CalendarInterval[];
  meetingSlots: MeetingSlot[];
};
type Candidate = TimeRange & {
  availableUserIds: string[];
  unavailableUserIds: string[];
  fullAttendance: boolean;
};
type CandidatesResponse = { inviteeIds: string[]; hasFullAttendance: boolean; candidates: Candidate[] };
type SessionResponse = { user?: { id?: string } };

/**
 * A calendar load that failed because the session is missing (401) or lacks membership (403).
 * 因缺少会话（401）或缺少项目成员资格（403）而失败的周历加载。
 */
class CalendarAccessError extends Error {
  constructor(readonly issue: AccessIssue) {
    super(issue === "unauthorized"
      ? "You are not signed in. Sign in to view and edit this calendar."
      : "You are signed in, but your account is not a member of this project.");
  }
}

function accessIssueOf(error: unknown): AccessIssue | null {
  return error instanceof CalendarAccessError || error instanceof ProjectAccessError ? error.issue : null;
}

async function readCalendarUser(signal: AbortSignal) {
  const response = await fetch("/api/auth/get-session", { cache: "no-store", signal });
  if (response.status === 401 || response.status === 403) {
    throw new CalendarAccessError(response.status === 401 ? "unauthorized" : "forbidden");
  }
  if (!response.ok) throw new Error(responseMessage(response.status, "Could not read your session."));
  const session = (await response.json()) as SessionResponse | null;
  if (!session?.user?.id) throw new CalendarAccessError("unauthorized");
  return session.user.id;
}

const emptyMeetingDraft: MeetingDraft = { startsAt: { input: "", iso: null }, endsAt: { input: "", iso: null } };

function draftFromRange({ startsAt, endsAt }: TimeRange): MeetingDraft {
  return { startsAt: meetingTimeFromInstant(startsAt), endsAt: meetingTimeFromInstant(endsAt) };
}

function createCalendarEventId() {
  return Array.from(crypto.getRandomValues(new Uint32Array(4)), (value) => value.toString(16).padStart(8, "0")).join("");
}

function cellsFromIntervals(cells: readonly TorontoGridCell[], intervals: TimeRange[]) {
  // Key saved selections by UTC start so both occurrences survive edits to other slots.
  // 用实际的 UTC 起点记录空闲，编辑其他时段时能保留回拨期间已保存的两次时段。
  const selected = new Set<number>();
  const saved = intervals.map(({ startsAt, endsAt }) => ({ start: Date.parse(startsAt), end: Date.parse(endsAt) }));
  for (const { ranges } of cells) {
    for (const range of ranges) {
      if (saved.some(({ start, end }) => start <= range.start && end >= range.end)) selected.add(range.start);
    }
  }
  return selected;
}

function sameCells(left: ReadonlySet<number>, right: ReadonlySet<number>) {
  return left.size === right.size && [...left].every((cell) => right.has(cell));
}

function previewAttendance(range: TimeRange, inviteeIds: readonly string[], availability: CalendarInterval[]): Candidate {
  const start = Date.parse(range.startsAt);
  const end = Date.parse(range.endsAt);
  const availableUserIds: string[] = [];
  const unavailableUserIds: string[] = [];
  for (const userId of inviteeIds) {
    const intervals = availability.filter((interval) => interval.userId === userId)
      .sort((left, right) => left.startsAt.localeCompare(right.startsAt));
    let coveredUntil = start;
    for (const interval of intervals) {
      if (Date.parse(interval.startsAt) > coveredUntil) break;
      coveredUntil = Math.max(coveredUntil, Date.parse(interval.endsAt));
      if (coveredUntil >= end) break;
    }
    (coveredUntil >= end ? availableUserIds : unavailableUserIds).push(userId);
  }
  return { ...range, availableUserIds, unavailableUserIds, fullAttendance: unavailableUserIds.length === 0 };
}

function intervalsFromCells(selected: Set<number>) {
  const starts = [...selected].sort((left, right) => left - right);
  const ranges: CalendarGridRange[] = [];
  for (const start of starts) {
    const previous = ranges.at(-1);
    const end = start + cellMilliseconds;
    if (previous && previous.end === start) previous.end = end;
    else ranges.push({ start, end });
  }
  return ranges.map((range) => ({
    startsAt: new Date(range.start).toISOString(),
    endsAt: new Date(range.end).toISOString(),
  }));
}

function responseMessage(status: number, fallback: string) {
  if (status === 401) return "Please sign in before editing availability.";
  if (status === 403) return "You are not a member of this project.";
  return fallback;
}

function formatCandidate(candidate: Candidate) {
  const { day, time } = formatMeetingRange(candidate.startsAt, candidate.endsAt);
  return `${day}, ${time}`;
}

function DayAvailabilityForm({ cells, disabled, onApply }: {
  cells: readonly TorontoGridCell[];
  disabled: boolean;
  onApply: (start: number, end: number, available: boolean) => void;
}) {
  const [start, setStart] = useState(18);
  const [end, setEnd] = useState(20);
  const unavailable = cells.slice(start, end).some(({ editable }) => !editable);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-3">
        <label className="grid gap-1 text-sm font-medium">Start
          <select className={field} value={start} disabled={disabled} onChange={(event) => {
            const next = Number(event.currentTarget.value);
            setStart(next);
            setEnd((current) => Math.max(next + 1, current));
          }}>
            {timeSlots.slice(0, -1).map((slot) => <option key={slot} value={slot}>{timeLabel(slot)}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-sm font-medium">End
          <select className={field} value={end} disabled={disabled} onChange={(event) => setEnd(Number(event.currentTarget.value))}>
            {timeSlots.slice(start + 1).map((slot) => <option key={slot} value={slot}>{timeLabel(slot)}</option>)}
          </select>
        </label>
      </div>
      {unavailable && <p role="status" className="text-sm text-amber-800">Some slots cannot be edited during the Toronto clock change.</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={disabled || unavailable} className={primaryButton}
          onClick={() => onApply(start, end, true)}>Add availability</button>
        <button type="button" disabled={disabled || unavailable} className={secondaryButton}
          onClick={() => onApply(start, end, false)}>Remove availability</button>
      </div>
    </div>
  );
}

/**
 * Change ?weekStart= in place. Pass null as in the Next.js docs so useSearchParams picks up the change.
 * 原地修改 ?weekStart=。按 Next.js 文档传入 null，useSearchParams 才会同步这次变化。
 */
function replaceWeekInUrl(projectId: string, weekStart: string) {
  const url = new URL(window.location.href);
  if (url.pathname !== `/projects/${encodeURIComponent(projectId)}/calendar/availability`) return;
  url.searchParams.set("weekStart", weekStart);
  window.history.replaceState(null, "", url);
}

export default function ProjectCalendar({ projectId }: { projectId: string }) {
  const [section, page] = useSelectedLayoutSegments();
  const visible = section === "calendar" && page === "availability";
  const [visited, setVisited] = useState(visible);
  if (visible && !visited) setVisited(true);

  return visible || visited ? <AvailabilityEditor projectId={projectId} visible={visible} /> : null;
}

function AvailabilityEditor({ projectId, visible }: { projectId: string; visible: boolean }) {
  const searchParams = useSearchParams();
  // Explicit calendar links choose their week. A return through the Calendar tab restores the last week.
  // 周历链接指定的周次优先，从 Calendar 标签返回则恢复上次的周次。
  const urlWeekStart = visible ? parseMonday(searchParams.get("weekStart")) : null;
  const [shownWeekStart, setShownWeekStart] = useState(() => urlWeekStart ?? currentTorontoMonday());
  const weekStart = urlWeekStart ?? shownWeekStart;
  const [mode, setMode] = useState<CalendarMode>("availability");
  const [showFullDay, setShowFullDay] = useState(false);
  // The side panel shows Find time whenever no other view is open.
  // 侧边面板在没有打开其他视图时显示 Find time。
  const [panel, setPanel] = useState<CalendarPanel | null>(null);
  const [previewRange, setPreviewRange] = useState<TimeRange | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [members, setMembers] = useState<CalendarMember[]>([]);
  const [availability, setAvailability] = useState<CalendarInterval[]>([]);
  const [meetingSlots, setMeetingSlots] = useState<MeetingSlot[]>([]);
  const [calendarRefresh, setCalendarRefresh] = useState(0);
  const [checkingSession, setCheckingSession] = useState(false);
  const [sessionCheckAttempt, setSessionCheckAttempt] = useState(0);
  const [availabilitySaveEvents] = useState(() => new AvailabilitySaveEvents());
  const [meetingDrafts, setMeetingDrafts] = useState<Record<string, MeetingDraft>>({});
  const [meetingSave, setMeetingSave] = useState<{ state: SaveState; message: string }>({ state: "idle", message: "" });
  const [cancellation, setCancellation] = useState<MeetingCancellation | null>(null);
  const [cancellationMessage, setCancellationMessage] = useState("");
  const [currentUserId, setCurrentUserId] = useState("");
  const [visibleMemberIds, setVisibleMemberIds] = useState<string[] | null>(null);
  const [duration, setDuration] = useState<Duration>(60);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [hasFullAttendance, setHasFullAttendance] = useState(false);
  const [candidateState, setCandidateState] = useState<CandidateState>("idle");
  const [candidateMessage, setCandidateMessage] = useState("");
  const [candidateResultsHeight, setCandidateResultsHeight] = useState(0);
  const [calendarRevision, setCalendarRevision] = useState(0);
  const [loadState, setLoadState] = useState<LoadState>("loading");
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [savingNoticeReady, setSavingNoticeReady] = useState(false);
  const [message, setMessage] = useState("");
  const [accessIssue, setAccessIssue] = useState<AccessIssue | null>(null);
  // Reset per-week UI during render when the URL moves to another week, so no frame shows the
  // previous week's panel or messages with the new week's heading.
  // URL 切换到另一周时在渲染阶段重置按周的界面状态，避免新周标题旁出现上一周的面板或提示。
  if (shownWeekStart !== weekStart) {
    setShownWeekStart(weekStart);
    setPanel(null);
    setPreviewRange(null);
    setMeetingSave({ state: "idle", message: "" });
    setCancellation(null);
    setCancellationMessage("");
    setCandidateResultsHeight(0);
    setLoadState("loading");
  }
  const wasVisible = useRef(visible);
  const drag = useRef<CalendarDrag | null>(null);
  const panelContent = useRef<HTMLElement>(null);
  const panelScrollPositions = useRef(new Map<string, number>());
  const panelScrollWeek = useRef(weekStart);
  const panelHeading = useRef<HTMLHeadingElement>(null);
  const candidateResultsSection = useRef<HTMLElement>(null);
  const panelTrigger = useRef<HTMLButtonElement | null>(null);
  const meetingsButton = useRef<HTMLButtonElement>(null);
  const meetingStartInput = useRef<HTMLInputElement>(null);
  const meetingSaveInFlight = useRef(false);
  const cancellationDialog = useRef<HTMLDialogElement>(null);
  // One sequence for every read of the shared week (meetings, roster, saved availability) and for local
  // writes, so a slower read never replaces data from a later read or a confirmed write.
  // 共享周数据（会议、成员、已保存空闲）的每次读取和本地写入共用一个序号，
  // 较慢的读取不会覆盖之后读取或写入确认的数据。
  const calendarReads = useRef({ started: 0, applied: 0, latestLoad: 0 });
  const completedCalendarRefresh = useRef(0);
  const calendarClientId = useRef<string | null>(null);
  // The current user's last confirmed saved cells. A selection equal to this has no unsaved edits.
  // 当前用户最近一次确认已保存的格子。选择与之相同时表示没有未保存的修改。
  const ownSavedCells = useRef<Set<number>>(new Set());
  const candidateQueryLoaded = useRef<string | null>(null);
  const projectPath = `/api/projects/${encodeURIComponent(projectId)}`;
  const calendarPath = `${projectPath}/calendar`;
  const calendarWeekPath = `${calendarPath}?weekStart=${weekStart}`;
  const activeViewKey = `${projectId}|${weekStart}`;
  const activeViewKeyRef = useRef(activeViewKey);
  activeViewKeyRef.current = activeViewKey;
  const loadedUserId = useRef("");
  const weekStartRef = useRef(weekStart);
  weekStartRef.current = weekStart;
  const visibleMemberIdsRef = useRef(visibleMemberIds);
  visibleMemberIdsRef.current = visibleMemberIds;

  const { dates, cells } = useMemo(() => buildTorontoWeekGrid(weekStart), [weekStart]);
  const meetingDraft = meetingDrafts[weekStart] ?? emptyMeetingDraft;
  const draftStart = Date.parse(meetingDraft.startsAt.iso ?? "");
  const draftEnd = Date.parse(meetingDraft.endsAt.iso ?? "");
  const hasMeetingDraft = Boolean(meetingDraft.startsAt.input || meetingDraft.endsAt.input || meetingDraft.selectionError);
  const invalidStart = Boolean(meetingDraft.startsAt.input && !meetingDraft.startsAt.iso);
  const invalidEnd = Boolean(meetingDraft.endsAt.input && !meetingDraft.endsAt.iso);
  const hasMeetingRange = Boolean(meetingDraft.startsAt.iso && meetingDraft.endsAt.iso);
  const validMeetingRange = draftStart < draftEnd && !meetingDraft.selectionError;
  const savingAvailability = saveState === "saving";
  const showSavingNotice = savingAvailability && savingNoticeReady;
  const savingProposedMeeting = meetingSave.state === "saving";
  const showMeetingSavingNotice = savingProposedMeeting && savingNoticeReady;
  const savingDraft = savingAvailability || savingProposedMeeting;
  const cancellingMeeting = cancellation?.pending === true;
  const savingMeeting = savingProposedMeeting || cancellingMeeting;
  const saving = savingAvailability || savingMeeting;
  const selectionDisabled = savingMeeting || (mode === "availability" && savingAvailability);
  const cancellationRange = cancellation && formatMeetingRange(cancellation.meeting.startsAt, cancellation.meeting.endsAt);
  const activeTab = panel?.kind ?? "finder";
  const panelScrollKey = panel?.kind === "meetings" && panel.meetingIds
    ? `meetings:${panel.meetingIds.join(",")}`
    : activeTab;
  const finderOpen = activeTab === "finder";
  const candidateQuery = useMemo(() => new URLSearchParams({
    weekStart,
    durationMinutes: String(duration),
    userIds: [...(visibleMemberIds ?? [])].sort().join(","),
    limit: "5",
  }).toString(), [duration, visibleMemberIds, weekStart]);
  const candidateResultsCurrent = candidateState === "ready" && candidateQueryLoaded.current === candidateQuery;
  const candidateLoading = Boolean(visibleMemberIds?.length) && candidateState !== "error" && !candidateResultsCurrent;
  const visibleSlots = showFullDay ? FULL_DAY_SLOTS : WORKING_SLOTS;
  const previewCandidate = useMemo(() => previewRange && visibleMemberIds?.length
    ? previewAttendance(previewRange, visibleMemberIds, availability)
    : null, [previewRange, visibleMemberIds, availability]);

  useLayoutEffect(() => {
    if (wasVisible.current === visible) return;
    wasVisible.current = visible;
    if (visible) {
      if (loadState === "ready") setCalendarRefresh((revision) => revision + 1);
      if (loadState === "error") setLoadState("loading");
    } else {
      // Recheck the session before submitting a retained draft on the next visit.
      // 下次返回时先复核会话，再允许提交保留的草稿。
      setCheckingSession(true);
      drag.current = null;
      setCancellation((current) => current?.pending ? current : null);
    }
  }, [loadState, visible]);

  useLayoutEffect(() => {
    if (!visible) return;
    if (panelScrollWeek.current !== weekStart) {
      panelScrollPositions.current.clear();
      panelScrollWeek.current = weekStart;
    }
    if (panelContent.current) panelContent.current.scrollTop = panelScrollPositions.current.get(panelScrollKey) ?? 0;
  }, [loadState, panelScrollKey, visible, weekStart]);

  useLayoutEffect(() => {
    const section = candidateResultsSection.current;
    if (!visible || !section || !finderOpen || !candidateResultsCurrent) return;
    // Retain the result area's height while different filters are loading.
    // 请求不同筛选条件时保留候选结果区的高度，避免滚动位置被截断。
    const rememberHeight = () => setCandidateResultsHeight(section.offsetHeight);
    rememberHeight();
    const observer = new ResizeObserver(rememberHeight);
    observer.observe(section);
    return () => observer.disconnect();
  }, [finderOpen, candidateResultsCurrent, visible]);

  useEffect(() => {
    if (panel) panelHeading.current?.focus({ preventScroll: true });
  }, [panel]);

  useEffect(() => {
    if (!savingDraft) return;
    const timer = window.setTimeout(() => setSavingNoticeReady(true), savingNoticeDelayMs);
    return () => window.clearTimeout(timer);
  }, [savingDraft]);

  // Keep the displayed week in the URL so reloads and sign-in links return to it.
  // 把当前周次写入 URL，刷新页面或登录返回时仍是同一周。
  useEffect(() => {
    if (visible && urlWeekStart === null) replaceWeekInUrl(projectId, weekStart);
  }, [projectId, urlWeekStart, visible, weekStart]);

  // A drag in progress belongs to the week it started in.
  // 进行中的拖选只属于开始时的那一周。
  useEffect(() => {
    drag.current = null;
  }, [weekStart]);

  useLayoutEffect(() => {
    const dialog = cancellationDialog.current;
    if (!dialog) return;
    if (visible && cancellation && !dialog.open) dialog.showModal();
    if ((!visible || !cancellation) && dialog.open) dialog.close();
  }, [cancellation, visible]);

  /**
   * Apply the shared parts of a week read: meetings, roster with reply status, and everyone's saved availability.
   * Returns false when a later read or a confirmed write has already been applied.
   * 应用一次周读取中的共享数据：会议、带回复状态的成员名单，以及所有人已保存的空闲。
   * 若之后的读取或已确认的写入已经应用，则返回 false。
   */
  const applySharedWeek = useCallback((sequence: number, calendar: CalendarResponse) => {
    if (sequence < calendarReads.current.applied) return false;
    calendarReads.current.applied = sequence;
    const rosterIds = calendar.members.map((member) => member.userId);
    setMeetingSlots(calendar.meetingSlots);
    setMembers(calendar.members);
    setAvailability(calendar.availability);
    // Keep the member filter; drop only people who left the project.
    // 保留成员筛选，只移除已离开项目的成员。
    setVisibleMemberIds((current) => {
      if (current === null) return rosterIds;
      const remaining = current.filter((id) => rosterIds.includes(id));
      return remaining.length === current.length ? current : remaining;
    });
    // Suggested times are refetched from the server, which ranks saved availability only.
    // 推荐时段从服务端重新获取，服务端只根据已保存的空闲排序。
    setCalendarRevision((revision) => revision + 1);
    return true;
  }, []);

  const clearCalendarSession = useCallback(() => {
    drag.current = null;
    cancellationDialog.current?.close();
    panelScrollPositions.current.clear();
    setCancellation(null);
    setPanel(null);
    setPreviewRange(null);
    setMode("availability");
    setShowFullDay(false);
    setDuration(60);
    setMembers([]);
    setVisibleMemberIds(null);
    setAvailability([]);
    setMeetingSlots([]);
    setSelected(new Set());
    ownSavedCells.current = new Set();
    candidateQueryLoaded.current = null;
    setCandidateResultsHeight(0);
    setCandidates([]);
    setHasFullAttendance(false);
    setCandidateState("idle");
    setCandidateMessage("");
    setSaveState("idle");
    setMeetingDrafts({});
    setMeetingSave({ state: "idle", message: "" });
    setCancellationMessage("");
  }, []);

  const discardCalendarSession = useCallback(() => {
    const sequence = ++calendarReads.current.started;
    calendarReads.current.applied = sequence;
    calendarReads.current.latestLoad = sequence;
    clearCalendarSession();
    loadedUserId.current = "";
    setCurrentUserId("");
  }, [clearCalendarSession]);

  const showAccessIssue = useCallback((issue: AccessIssue) => {
    discardCalendarSession();
    setCheckingSession(false);
    setAccessIssue(issue);
    setMessage(new CalendarAccessError(issue).message);
    setLoadState("error");
  }, [discardCalendarSession]);

  const loadCalendar = useCallback(async (signal: AbortSignal) => {
    const sequence = ++calendarReads.current.started;
    calendarReads.current.latestLoad = sequence;
    const isCurrentView = () => !signal.aborted && activeViewKeyRef.current === activeViewKey;
    setSaveState("idle");
    setMessage("");
    try {
      const [userId, calendarResponse] = await Promise.all([
        readCalendarUser(signal),
        fetch(calendarWeekPath, { cache: "no-store", signal }),
      ]);
      if (calendarResponse.status === 401) throw new CalendarAccessError("unauthorized");
      if (calendarResponse.status === 403) throw new CalendarAccessError("forbidden");
      if (!calendarResponse.ok) {
        throw new Error(responseMessage(calendarResponse.status, "Could not load this week's calendar."));
      }

      const calendar = (await calendarResponse.json()) as CalendarResponse;
      if (calendar.timeZone !== TIME_ZONE) throw new Error(`Unsupported calendar time zone: ${calendar.timeZone}`);
      if (!isCurrentView()) return;

      if (loadedUserId.current && loadedUserId.current !== userId) clearCalendarSession();
      loadedUserId.current = userId;
      setCurrentUserId(userId);
      setCheckingSession(false);
      // A full load (opening a week or retrying) resets the grid to what is saved.
      // If a newer live read already applied, keep its shared data and its copy of this user's saved cells.
      // 完整加载（打开某周或重试）会把网格重置为已保存的内容。
      // 若较新的实时读取已经应用，则保留它的共享数据及其中当前用户已保存的格子。
      if (applySharedWeek(sequence, calendar)) {
        ownSavedCells.current = cellsFromIntervals(cells, calendar.availability.filter((interval) => interval.userId === userId));
      }
      setSelected(new Set(ownSavedCells.current));
      setAccessIssue(null);
      setLoadState("ready");
    } catch (error) {
      if (!isCurrentView()) return;
      if (error instanceof CalendarAccessError) {
        showAccessIssue(error.issue);
        return;
      }
      const detail = error instanceof Error ? error.message : "Could not load availability.";
      setCurrentUserId("");
      setAccessIssue(null);
      setLoadState("error");
      setMessage(detail);
    }
  }, [activeViewKey, applySharedWeek, calendarWeekPath, cells, clearCalendarSession, showAccessIssue]);

  useEffect(() => {
    if (!visible || loadState !== "loading") return;
    const controller = new AbortController();
    void loadCalendar(controller.signal);
    return () => controller.abort();
  }, [loadCalendar, loadState, visible]);

  useEffect(() => {
    if (!visible || loadState !== "ready" || !checkingSession) return;
    const controller = new AbortController();
    const isCurrentCheck = () => !controller.signal.aborted && wasVisible.current;
    // A verified session can submit drafts while the shared week is unavailable.
    // 会话复核成功后，即使共享周历暂时无法读取，也可以提交草稿。
    async function verifySession() {
      try {
        const userId = await readCalendarUser(controller.signal);
        if (!isCurrentCheck()) return;
        if (currentUserId !== userId) {
          discardCalendarSession();
          setLoadState("loading");
          return;
        }
        setCheckingSession(false);
      } catch (error) {
        if (isCurrentCheck() && error instanceof CalendarAccessError) showAccessIssue(error.issue);
      }
    }

    const retrySession = () => setSessionCheckAttempt((attempt) => attempt + 1);
    void verifySession();
    window.addEventListener("online", retrySession);
    return () => {
      controller.abort();
      window.removeEventListener("online", retrySession);
    };
  }, [checkingSession, currentUserId, discardCalendarSession, loadState, sessionCheckAttempt, showAccessIssue, visible]);

  /**
   * Reread the current week after a live change, a reconnect, or this user's meeting write.
   * Other members' saved availability, reply status, and meetings update; this user's unsaved grid edits stay.
   * 在实时变更、重新连接或本人会议写入后重新读取当前周。
   * 其他成员已保存的空闲、回复状态和会议会更新；当前用户在网格中尚未保存的修改保持不变。
   */
  const refreshCalendar = useCallback(async (signal: AbortSignal) => {
    const sequence = ++calendarReads.current.started;
    const isCurrentView = () => !signal.aborted && activeViewKeyRef.current === activeViewKey;
    try {
      const result = await readCalendarUpdate<CalendarResponse>(calendarWeekPath, signal);
      if (!isCurrentView()) return false;
      if (result.status === 401 || result.status === 403) {
        showAccessIssue(result.status === 401 ? "unauthorized" : "forbidden");
        return false;
      }
      if (!result.ok) return false;
      const calendar = result.payload;
      if (calendar.timeZone !== TIME_ZONE) return false;
      if (!applySharedWeek(sequence, calendar)) return true;
      const previousSaved = ownSavedCells.current;
      const saved = cellsFromIntervals(cells, calendar.availability.filter((interval) => interval.userId === currentUserId));
      ownSavedCells.current = saved;
      // Follow the server only when the grid has no unsaved edits (for example after saving in another tab).
      // A selection that differs from what was saved is a draft; never clear or submit it.
      // 只有网格没有未保存修改时才跟随服务端（例如在另一个标签页保存后）。
      // 与已保存内容不同的选择是草稿，不清除也不自动提交。
      setSelected((current) => sameCells(current, previousSaved) ? new Set(saved) : current);
      return true;
    } catch {
      return false;
    }
  }, [activeViewKey, applySharedWeek, calendarWeekPath, cells, currentUserId, showAccessIssue]);

  useEffect(() => {
    if (!visible || !currentUserId) return;
    const clientId = calendarClientId.current ??= createCalendarEventId();
    const stream = new EventSource(`${projectPath}/events?clientId=${clientId}`);
    const requestRefresh = () => setCalendarRefresh((current) => current + 1);
    // The initial connection and reconnects both close gaps where events could have been missed.
    // 首次连上和每次重连都补读，取回断开期间的空闲和会议变更。
    stream.addEventListener("open", requestRefresh);
    // Availability saved for another week does not change this view; meetings may span weeks.
    // 其他周的空闲保存不影响当前视图；会议可能跨周，因此总是补读。
    stream.addEventListener("calendar.changed", (event) => {
      if (availabilitySaveEvents.shouldRefresh(parseCalendarChange(event.data), weekStartRef.current, calendarReads.current.latestLoad)) {
        requestRefresh();
      }
    });
    // A reread that failed while the device was offline is retried when the connection comes back,
    // even if the event stream itself stayed open.
    // 设备离线期间失败的补读会在恢复联网后重试，即使事件流本身没有断开。
    window.addEventListener("online", requestRefresh);
    return () => {
      stream.close();
      window.removeEventListener("online", requestRefresh);
    };
  }, [availabilitySaveEvents, currentUserId, projectPath, visible]);

  useEffect(() => {
    if (!visible || loadState !== "ready" || checkingSession || savingDraft || calendarRefresh === completedCalendarRefresh.current) return;
    const controller = new AbortController();
    // Defer peer updates during a save and retry any read interrupted by that save.
    // 保存期间暂缓其他窗口的更新，保存结束后补读被打断的请求。
    void refreshCalendar(controller.signal).then((refreshed) => {
      if (refreshed && !controller.signal.aborted) completedCalendarRefresh.current = calendarRefresh;
    });
    return () => controller.abort();
  }, [loadState, checkingSession, savingDraft, calendarRefresh, refreshCalendar, visible]);

  useEffect(() => {
    if (loadState !== "ready" || visibleMemberIds === null) {
      candidateQueryLoaded.current = null;
      return;
    }
    // Reopening Find time keeps the results for matching filters while the API is checked again.
    // 重新打开 Find time 时，保留与当前筛选匹配的结果，并在后台重新读取。
    if (!visible || !finderOpen || checkingSession) return;
    if (visibleMemberIds.length === 0) {
      candidateQueryLoaded.current = null;
      setCandidateState("idle");
      setCandidates([]);
      setHasFullAttendance(false);
      setCandidateMessage("");
      return;
    }

    const controller = new AbortController();
    // A live refresh of the same week, length, and members keeps the current list until the new one arrives.
    // A changed filter shows the loading state, and aborting the previous request keeps its result off screen.
    // 同一周、时长和成员的实时刷新在新结果到达前保留当前列表。
    // 筛选变化时显示加载状态；上一次请求会被取消，其结果不会显示。
    const hasResults = candidateQueryLoaded.current === candidateQuery;
    if (!hasResults) {
      candidateQueryLoaded.current = null;
      setCandidateState("loading");
      setCandidateMessage("");
    }
    const showCandidateError = (message: string) => {
      candidateQueryLoaded.current = null;
      setCandidates([]);
      setHasFullAttendance(false);
      setCandidateState("error");
      setCandidateMessage(message);
    };
    readCalendarUpdate<CandidatesResponse>(`${calendarPath}/candidates?${candidateQuery}`, controller.signal).then((result) => {
      if (controller.signal.aborted) return null;
      // This read has no origin check, so 403 always means the membership is gone.
      // 该读取接口不做来源校验，因此 403 只表示成员资格已失效。
      if (result.status === 401) throw new CalendarAccessError("unauthorized");
      if (result.status === 403) throw new CalendarAccessError("forbidden");
      if (result.ok) return result.payload;
      const payload = result.payload as CandidateErrorResponse | null;
      const recovery = recoverCandidateInvitees(result.status, payload, visibleMemberIds);
      if (recovery) {
        candidateQueryLoaded.current = null;
        setMembers(recovery.members);
        setVisibleMemberIds((current) => current === visibleMemberIds ? recovery.ids : current);
        setCandidateState("idle");
        setCandidateMessage("");
        return null;
      }
      const message = responseMessage(result.status, payload?.error ?? "Could not load suggested times.");
      if (isRetryableCalendarStatus(result.status)) throw new Error(message);
      showCandidateError(message);
      return null;
    }).then((payload) => {
      if (!payload || controller.signal.aborted) return;
      candidateQueryLoaded.current = candidateQuery;
      setCandidates(payload.candidates);
      setHasFullAttendance(payload.hasFullAttendance);
      setCandidateState("ready");
      setCandidateMessage("");
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      if (error instanceof CalendarAccessError) {
        showAccessIssue(error.issue);
        return;
      }
      const message = error instanceof Error ? error.message : "Could not load suggested times.";
      if (hasResults) setCandidateMessage(message);
      else showCandidateError(message);
    });
    return () => controller.abort();
  }, [calendarPath, calendarRevision, candidateQuery, checkingSession, finderOpen, loadState, showAccessIssue, visible, visibleMemberIds]);

  useEffect(() => {
    if (!visible) return;
    const stopDragging = () => { drag.current = null; };
    window.addEventListener("pointerup", stopDragging);
    window.addEventListener("pointercancel", stopDragging);
    return () => {
      window.removeEventListener("pointerup", stopDragging);
      window.removeEventListener("pointercancel", stopDragging);
    };
  }, [visible]);

  const otherAvailabilityByCell = useMemo(() => {
    const result = new Map<number, CalendarMember[]>();
    if (visibleMemberIds === null) return result;
    const memberById = new Map(members.map((member) => [member.userId, member]));
    const visibleIntervals = availability.filter(({ userId }) => userId !== currentUserId && visibleMemberIds.includes(userId))
      .map(({ userId, startsAt, endsAt }) => ({ userId, start: Date.parse(startsAt), end: Date.parse(endsAt) }));
    for (const [index, { ranges }] of cells.entries()) {
      const ids = new Set(visibleIntervals
        .filter(({ start, end }) => ranges.some((range) => range.start >= start && range.end <= end))
        .map((interval) => interval.userId));
      const availableMembers = [...ids].map((id) => memberById.get(id))
        .filter((member): member is CalendarMember => Boolean(member));
      if (availableMembers.length) result.set(index, availableMembers);
    }
    return result;
  }, [availability, cells, currentUserId, members, visibleMemberIds]);

  const meetingsByCell = useMemo(() => {
    const result = new Map<number, MeetingSlot[]>();
    for (const meeting of meetingSlots) {
      const startsAt = Date.parse(meeting.startsAt);
      const endsAt = Date.parse(meeting.endsAt);
      for (const [index, { ranges }] of cells.entries()) {
        if (ranges.some(({ start, end }) => startsAt < end && endsAt > start)) {
          const meetings = result.get(index);
          if (meetings) meetings.push(meeting);
          else result.set(index, [meeting]);
        }
      }
    }
    return result;
  }, [cells, meetingSlots]);

  // Whether anything on the grid falls outside 8:00–22:00, so the working-hours view can say so.
  // 网格中是否有内容落在 8:00–22:00 之外，用于在工作时段视图中提示。
  const hasItemsOutsideWorkingHours = useMemo(() => {
    const draftRange = mode === "meeting" && draftStart < draftEnd ? { start: draftStart, end: draftEnd } : null;
    const previewRange = previewCandidate
      ? { start: Date.parse(previewCandidate.startsAt), end: Date.parse(previewCandidate.endsAt) }
      : null;
    return cells.some(({ ranges }, index) => {
      const slot = index % CELLS_PER_DAY;
      if (slot >= WORKING_SLOTS.start && slot < WORKING_SLOTS.end) return false;
      return ranges.some((range) => selected.has(range.start)
        || [draftRange, previewRange].some((item) => item !== null && item.start < range.end && item.end > range.start))
        || otherAvailabilityByCell.has(index) || meetingsByCell.has(index);
    });
  }, [cells, draftEnd, draftStart, meetingsByCell, mode, otherAvailabilityByCell, previewCandidate, selected]);

  function changeWeek(nextWeek: string) {
    if (nextWeek === weekStart) return;
    drag.current = null;
    replaceWeekInUrl(projectId, nextWeek);
  }

  function updateMeetingDraft(nextDraft: MeetingDraft) {
    setMeetingDrafts((current) => ({ ...current, [weekStart]: nextDraft }));
    setMeetingSave({ state: "idle", message: "" });
  }

  function editMeetingTime(field: "startsAt" | "endsAt", input: string) {
    updateMeetingDraft({
      startsAt: meetingDraft.startsAt,
      endsAt: meetingDraft.endsAt,
      [field]: resolveTorontoMeetingTime(input),
    });
  }

  function selectMeetingCells(anchor: number, index: number) {
    const range = selectTorontoMeetingRange(cells, anchor, index);
    // Keep the last input values and block saving until the user picks a valid range.
    // 拖选无效时保留最近的时段输入，等用户重新选时后再允许保存。
    updateMeetingDraft(range ? draftFromRange(range) : {
      ...meetingDraft,
      selectionError: "Select a range that avoids the disabled time slots during the clock change.",
    });
  }

  function changeMode(next: CalendarMode) {
    drag.current = null;
    if (panel?.kind === "day") setPanel(null);
    setPreviewRange(null);
    setMode(next);
  }

  function useCandidate(candidate: TimeRange) {
    changeMode("meeting");
    updateMeetingDraft(draftFromRange(candidate));
    requestAnimationFrame(() => meetingStartInput.current?.focus({ preventScroll: true }));
  }

  function openPanel(next: CalendarPanel, trigger: HTMLButtonElement) {
    drag.current = null;
    panelTrigger.current = trigger;
    setPanel(next);
  }

  function closePanel() {
    setPanel(null);
    const trigger = panelTrigger.current;
    (trigger?.isConnected && !trigger.disabled ? trigger : meetingsButton.current)?.focus({ preventScroll: true });
  }

  function setCells(first: number, last: number, value: boolean) {
    setSelected((current) => {
      const next = new Set(current);
      for (let index = first; index <= last; index += 1) {
        const range = cells[index].editable;
        if (!range) continue;
        if (value) next.add(range.start);
        else next.delete(range.start);
      }
      return next;
    });
    setSaveState("idle");
    setMessage("");
  }

  function beginSelection(index: number) {
    const range = cells[index].editable;
    if (!range) return;
    if (mode === "meeting") {
      drag.current = { mode: "meeting", anchor: index };
      selectMeetingCells(index, index);
      return;
    }
    const value = !selected.has(range.start);
    drag.current = { mode: "availability", value, last: index };
    setCells(index, index, value);
  }

  function continueSelection(index: number, buttons: number) {
    const selection = drag.current;
    if (buttons !== 1 || selectionDisabled || selection?.mode !== mode) return;
    if (selection.mode === "meeting") {
      selectMeetingCells(selection.anchor, index);
      return;
    }
    // Fill skipped slots during a fast horizontal drag without painting the rest of two different days.
    const previous = Math.floor(selection.last / CELLS_PER_DAY) === Math.floor(index / CELLS_PER_DAY)
      ? selection.last : index;
    selection.last = index;
    setCells(Math.min(previous, index), Math.max(previous, index), selection.value);
  }

  function activateSlot(index: number) {
    const range = cells[index].editable;
    if (!range) return;
    if (mode === "meeting") selectMeetingCells(index, index);
    else setCells(index, index, !selected.has(range.start));
  }

  function updateVisibleMembers(ids: string[]) {
    setVisibleMemberIds(ids);
    setPreviewRange(null);
    candidateQueryLoaded.current = null;
    setCandidateState("idle");
  }

  function toggleVisibleMember(userId: string) {
    const ids = visibleMemberIds ?? [];
    updateVisibleMembers(ids.includes(userId) ? ids.filter((id) => id !== userId) : [...ids, userId]);
  }

  function canWriteCalendar() {
    if (!checkingSession) return true;
    setSessionCheckAttempt((attempt) => attempt + 1);
    return false;
  }

  async function saveAvailability() {
    if (saving || !currentUserId || !canWriteCalendar()) return;
    const savedView = { key: activeViewKey, load: calendarReads.current.latestLoad };
    const saveAction = (outcome: "saved" | "failed") => availabilitySaveAction(savedView, {
      key: activeViewKeyRef.current, load: calendarReads.current.latestLoad,
    }, outcome);
    const clientId = calendarClientId.current ??= createCalendarEventId();
    const saveId = createCalendarEventId();
    const intervals = intervalsFromCells(selected);
    drag.current = null;
    setSavingNoticeReady(false);
    if (saveState === "error") setMessage("");
    setSaveState("saving");
    availabilitySaveEvents.start(saveId, savedView.load);
    let applied = false;
    try {
      const response = await fetch(`${calendarPath}/availability`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", "X-Calendar-Client-Id": clientId, "X-Calendar-Save-Id": saveId },
        body: JSON.stringify({ weekStart, intervals }),
      });
      // 401, or a 403 confirmed by the membership check, leaves the calendar; other 403s keep the server's reason.
      // 401 或经成员资格复核确认的 403 会退出周历；其他 403 显示服务端给出的原因。
      await throwIfProjectAccessLost(projectId, response);
      const payload = (await response.json().catch(() => null)) as { intervals?: TimeRange[]; error?: string } | null;
      if (!response.ok) throw new Error(payload?.error ?? "Could not save availability.");
      const action = saveAction("saved");
      if (action === "ignore") return;
      if (action === "refresh") {
        setCalendarRefresh((revision) => revision + 1);
        return;
      }
      if (!Array.isArray(payload?.intervals)) throw new Error("Availability was saved, but its response could not be read.");

      const saved = payload.intervals.map((interval) => ({ ...interval, userId: currentUserId }));
      calendarReads.current.applied = ++calendarReads.current.started;
      const savedCells = cellsFromIntervals(cells, saved);
      if (!sameCells(ownSavedCells.current, savedCells)) {
        setAvailability((current) => [...current.filter(({ userId }) => userId !== currentUserId), ...saved]);
        if (visibleMemberIdsRef.current?.includes(currentUserId)) setCalendarRevision((revision) => revision + 1);
      }
      ownSavedCells.current = savedCells;
      setSelected((current) => sameCells(current, savedCells) ? current : new Set(savedCells));
      setMembers((current) => current.some((member) => member.userId === currentUserId && !member.hasSubmitted)
        ? current.map((member) => member.userId === currentUserId ? { ...member, hasSubmitted: true } : member)
        : current);
      setSaveState("saved");
      setMessage(saved.length === 0 ? "Saved: no availability this week." : "Availability saved.");
      applied = true;
    } catch (error) {
      const action = saveAction("failed");
      if (action === "ignore") return;
      if (action === "report-and-refresh") {
        const issue = accessIssueOf(error);
        if (issue) {
          showAccessIssue(issue);
          return;
        }
        setSaveState("error");
        setMessage(error instanceof Error ? error.message : "Could not save availability.");
      }
      // A lost response can hide a committed save, including after reopening the same week.
      // 响应丢失时保存可能已经提交，切回同一周后也需要补读。
      setCalendarRefresh((revision) => revision + 1);
    } finally {
      availabilitySaveEvents.finish(saveId, applied);
    }
  }

  async function saveMeeting() {
    if (saving || meetingSaveInFlight.current || !validMeetingRange || !canWriteCalendar()) return;
    meetingSaveInFlight.current = true;
    const saveLoad = calendarReads.current.latestLoad;
    const isCurrentSave = () => activeViewKeyRef.current === activeViewKey && calendarReads.current.latestLoad === saveLoad;
    drag.current = null;
    setSavingNoticeReady(false);
    setMeetingSave({ state: "saving", message: "" });
    // Show only the latest meeting result.
    // 只显示最近一次会议操作的结果。
    setCancellationMessage("");
    try {
      const response = await fetch(`${calendarPath}/meetings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ startsAt: meetingDraft.startsAt.iso, endsAt: meetingDraft.endsAt.iso }),
      });
      await throwIfProjectAccessLost(projectId, response);
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(payload?.error ?? "Could not save the proposed meeting.");
      }
      const meeting = (await response.json()) as MeetingSlot;
      setMeetingDrafts((current) => current[weekStart] === meetingDraft
        ? { ...current, [weekStart]: emptyMeetingDraft }
        : current);
      if (!isCurrentSave()) return;
      calendarReads.current.applied = ++calendarReads.current.started;
      setMeetingSlots((current) => current.some(({ id }) => id === meeting.id)
        ? current
        : [...current, meeting].sort((left, right) => left.startsAt.localeCompare(right.startsAt)));
      setMeetingSave({ state: "saved", message: "Proposed meeting saved." });
    } catch (error) {
      if (!isCurrentSave()) return;
      const issue = accessIssueOf(error);
      if (issue) {
        showAccessIssue(issue);
      } else {
        setMeetingSave({ state: "error", message: error instanceof Error ? error.message : "Could not save the proposed meeting." });
      }
    } finally {
      meetingSaveInFlight.current = false;
    }
  }

  function confirmCancellation(meeting: MeetingSlot) {
    setCancellationMessage("");
    setCancellation({ meeting, pending: false });
  }

  function dismissCancellation() {
    cancellationDialog.current?.close();
    setCancellation(null);
  }

  async function cancelMeeting() {
    if (saving || !cancellation || !canWriteCalendar()) return;
    const { meeting } = cancellation;
    const cancelLoad = calendarReads.current.latestLoad;
    const isCurrentCancellation = () => activeViewKeyRef.current === activeViewKey && calendarReads.current.latestLoad === cancelLoad;
    setCancellation({ meeting, pending: true });

    try {
      const response = await fetch(`${calendarPath}/meetings/${encodeURIComponent(meeting.id)}`, { method: "DELETE" });
      // A member who did not propose this meeting also gets 403; the membership check keeps their calendar open.
      // 不是会议发起人的成员也会收到 403；成员资格复核会让其周历保持可用。
      await throwIfProjectAccessLost(projectId, response);
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(payload?.error ?? "Could not cancel the proposed meeting.");
      }
      if (!isCurrentCancellation()) return;
      calendarReads.current.applied = ++calendarReads.current.started;
      setMeetingSlots((current) => current.filter(({ id }) => id !== meeting.id));
      dismissCancellation();
      // Replace an earlier "Proposed meeting saved." so only the latest result is shown.
      // 替换之前的 "Proposed meeting saved."，只显示最近一次的结果。
      setMeetingSave({ state: "idle", message: "" });
      setCancellationMessage("Proposed meeting cancelled.");
      setCalendarRefresh((revision) => revision + 1);
    } catch (error) {
      if (!isCurrentCancellation()) return;
      const issue = accessIssueOf(error);
      if (issue) {
        showAccessIssue(issue);
      } else {
        setCancellation({
          meeting,
          pending: false,
          error: error instanceof Error ? error.message : "Could not cancel the proposed meeting.",
        });
      }
    }
  }

  const submittedCount = members.filter((member) => member.hasSubmitted).length;
  const visibleCount = visibleMemberIds?.length ?? 0;
  const detailsQuery = new URLSearchParams({
    weekStart,
    durationMinutes: String(duration),
  });
  const selectedForDetails = [...(visibleMemberIds ?? [])].sort();
  const wholeRoster = members.map((member) => member.userId).sort();
  if (selectedForDetails.length !== wholeRoster.length ||
      selectedForDetails.some((userId, index) => userId !== wholeRoster[index])) {
    detailsQuery.set("userIds", selectedForDetails.join(","));
  }
  const detailsHref = `/projects/${encodeURIComponent(projectId)}/calendar/results?${detailsQuery}`;

  const shownMeetings = panel?.kind === "meetings" && panel.meetingIds
    ? meetingSlots.filter(({ id }) => panel.meetingIds?.includes(id))
    : meetingSlots;
  const hasUnsavedEdits = !sameCells(selected, ownSavedCells.current);
  const panelTitle = activeTab === "finder" ? "Find time"
    : activeTab === "members" ? "Members"
    : activeTab === "meetings" ? "Proposed meetings"
    : panel?.kind === "day" ? "Edit availability · " + dates[panel.day] : "";

  /**
   * Show a suggested time on the grid, switching to the full day when it falls outside 8:00–22:00.
   * 在网格上预览推荐时段；时段在 8:00–22:00 之外时切换到全天视图。
   */
  function previewTime(candidate: Candidate) {
    const start = Date.parse(candidate.startsAt);
    const end = Date.parse(candidate.endsAt);
    const outside = cells.some(({ ranges }, index) => {
      const slot = index % CELLS_PER_DAY;
      return (slot < WORKING_SLOTS.start || slot >= WORKING_SLOTS.end)
        && ranges.some((range) => start < range.end && end > range.start);
    });
    if (outside) setShowFullDay(true);
    setMode("availability");
    setPreviewRange({ startsAt: candidate.startsAt, endsAt: candidate.endsAt });
    if (panel) closePanel();
  }

  return (
    <>
      <main hidden={!visible} className="mx-auto flex max-w-[1600px] flex-col px-3 py-3 sm:px-7 min-[1180px]:[@media(min-height:32rem)]:project-viewport"
        onKeyDown={(event) => {
          if (event.key === "Escape" && panel && !cancellationDialog.current?.open) {
            event.preventDefault();
            closePanel();
          }
        }}>
        <header className="mb-3 flex shrink-0 flex-wrap items-center justify-between gap-x-5 gap-y-2">
          <div className="min-w-0 lg:flex lg:flex-wrap lg:items-baseline lg:gap-x-4">
            <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">Weekly calendar</h1>
            <p className="text-sm text-slate-600">
              Mark when you&apos;re free. Teammates&apos; availability shows as a heatmap underneath.
            </p>
          </div>
          {loadState === "ready" && (
            <button type="button" className={`${mode === "meeting" ? secondaryButton : primaryButton} w-full sm:w-auto`}
              disabled={savingMeeting} aria-controls={mode === "meeting" ? "meeting-composer" : undefined}
              onClick={() => changeMode(mode === "meeting" ? "availability" : "meeting")}>
              {mode === "meeting" ? "Back to availability" : <><span aria-hidden="true">+</span> Propose meeting</>}
            </button>
          )}
        </header>

        <div className={loadState === "ready" ? "grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] items-start gap-4 min-[1180px]:grid-cols-[minmax(0,1fr)_340px] min-[1180px]:grid-rows-[minmax(0,1fr)]" : ""}>
          <section aria-label="Calendar workspace" className="flex min-h-0 min-w-0 flex-col rounded-xl border border-slate-200 bg-white shadow-sm min-[1180px]:max-h-full">
            <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2.5 border-b border-slate-200 px-3 py-3 sm:px-4 min-[1180px]:[@media(max-height:44rem)]:gap-y-1.5 min-[1180px]:[@media(max-height:44rem)]:py-2">
              <div role="group" aria-label="Week navigation" className="flex items-center gap-1">
                <button type="button" aria-label="Previous week" className={`${secondaryButton} w-9 px-0`} disabled={savingMeeting}
                  onClick={() => changeWeek(shiftWeek(weekStart, -1))}>‹</button>
                <button type="button" className={secondaryButton} disabled={savingMeeting}
                  onClick={() => changeWeek(currentTorontoMonday())}>This week</button>
                <button type="button" aria-label="Next week" className={`${secondaryButton} w-9 px-0`} disabled={savingMeeting}
                  onClick={() => changeWeek(shiftWeek(weekStart, 1))}>›</button>
              </div>
              <h2 aria-live="polite" className="text-sm font-semibold sm:text-base">{formatWeekRange(weekStart)}</h2>
              <p className="text-xs text-slate-500">
                {TIME_ZONE}
                {loadState === "ready" && <span> · {submittedCount} of {members.length} members submitted</span>}
              </p>

              {loadState === "ready" && (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2 min-[900px]:ml-auto min-[1180px]:contents">
                  <div role="group" aria-label="Visible hours" className="inline-flex overflow-hidden rounded-lg border border-slate-300 text-sm">
                    {([[false, "8:00 – 22:00"], [true, "Full day"]] as const).map(([fullDay, label]) => (
                      <button key={label} type="button" aria-pressed={showFullDay === fullDay}
                        className={`px-3 py-1.5 ${showFullDay === fullDay ? "bg-slate-100 font-medium text-slate-900" : "bg-white text-slate-600 hover:bg-slate-50"}`}
                        onClick={() => setShowFullDay(fullDay)}>{label}</button>
                    ))}
                  </div>
                  <ul aria-label="Legend" className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-xs text-slate-600 min-[1180px]:ml-auto">
                    <li className="flex items-center gap-1.5">
                      <span aria-hidden="true" className="h-2.5 w-3.5 rounded-sm border-2 border-blue-600 bg-blue-500/25" /> You
                    </li>
                    <li className="flex items-center gap-1.5">
                      <span aria-hidden="true" className="flex">
                        <span className="h-2.5 w-2 rounded-l-sm bg-violet-500/12" />
                        <span className="h-2.5 w-2 bg-violet-500/22" />
                        <span className="h-2.5 w-2 rounded-r-sm bg-violet-500/34" />
                      </span>
                      Teammates available
                    </li>
                    <li className="flex items-center gap-1.5"><span aria-hidden="true" className="h-1 w-3.5 rounded-full bg-rose-600" /> Proposed meeting</li>
                  </ul>
                </div>
              )}
            </div>

            {loadState === "loading" && <p className="px-4 py-12 text-center text-slate-600" role="status">Loading calendar…</p>}
            {loadState === "error" && (
              <div className="m-3 rounded-lg bg-red-50 p-4 text-red-800" role="alert">
                <p>{message}</p>
                {/* After signing in, the page reloads this calendar for the same project.
                    登录后回到同一项目的周历。 */}
                {accessIssue === "unauthorized" && <SignInLink className="mt-3" />}
                {accessIssue === null && (
                  <button type="button" className="mt-2 text-sm font-medium underline"
                    onClick={() => setLoadState("loading")}>Try again</button>
                )}
              </div>
            )}

            {loadState === "ready" && (
              <>
                {!showFullDay && hasItemsOutsideWorkingHours && (
                  <p className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900 sm:px-4 min-[1180px]:[@media(max-height:44rem)]:py-1.5">
                    Some availability or meetings this week fall outside 8:00–22:00.
                    <button type="button" className="font-medium underline" onClick={() => setShowFullDay(true)}>Show full day</button>
                  </p>
                )}

                <div className={`${styles.viewport} min-h-0 overflow-auto scroll-pt-8 min-[1180px]:overscroll-y-contain`}>
                  <CalendarTimeline
                    dates={dates} cells={cells} selected={selected} selectionMode={mode}
                    disabled={savingMeeting} selectionDisabled={selectionDisabled}
                    meetingsByCell={meetingsByCell} otherAvailabilityByCell={otherAvailabilityByCell}
                    visibleSlots={visibleSlots}
                    draft={mode === "meeting" && validMeetingRange ? { start: draftStart, end: draftEnd } : null}
                    candidate={previewCandidate ? {
                      start: Date.parse(previewCandidate.startsAt), end: Date.parse(previewCandidate.endsAt),
                      fullAttendance: previewCandidate.fullAttendance,
                    } : null}
                    onBeginSelection={beginSelection} onContinueSelection={continueSelection} onActivateSlot={activateSlot}
                    onEditDay={(day, trigger) => {
                      setMode("availability");
                      openPanel({ kind: "day", day }, trigger);
                    }}
                    onOpenMeetings={(meetingIds, trigger) => openPanel({ kind: "meetings", meetingIds }, trigger)}
                  />
                </div>

                {mode === "availability" ? (
                  <div className={`${calendarFooter} flex flex-wrap items-center justify-between gap-2.5`}>
                    <div className="min-w-0 text-sm min-[1180px]:flex min-[1180px]:flex-wrap min-[1180px]:items-center min-[1180px]:gap-x-3">
                      {previewCandidate ? (
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                          <p role="status" className="font-medium">
                            {formatCandidate(previewCandidate)}
                            <span className="ml-1.5 text-slate-600">
                              {previewCandidate.availableUserIds.length}/{previewCandidate.availableUserIds.length + previewCandidate.unavailableUserIds.length} can attend
                            </span>
                          </p>
                          <button type="button" className="rounded py-1 font-semibold text-blue-700 hover:underline"
                            onClick={() => useCandidate(previewCandidate)}>Use this time</button>
                          <button type="button" className="rounded py-1 text-slate-600 hover:underline"
                            onClick={() => setPreviewRange(null)}>Clear preview</button>
                        </div>
                      ) : (
                        <p className="flex flex-wrap items-center gap-x-2 font-medium text-slate-700">
                          <span aria-hidden="true" className={`size-2 rounded-full ${hasUnsavedEdits ? "bg-amber-500" : "bg-emerald-500"}`} />
                          {selected.size} half-hour blocks selected
                          <span className="font-normal text-slate-500">· {hasUnsavedEdits ? "Unsaved changes" : "No unsaved changes"}</span>
                        </p>
                      )}
                      <p className={`mt-0.5 min-h-5 min-[1180px]:mt-0 ${saveState === "error" ? "text-red-700"
                        : showSavingNotice ? "text-slate-600" : "text-emerald-700"}`}
                        role={saveState === "error" ? "alert" : "status"}>
                        {showSavingNotice ? "Saving availability…" : message}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button type="button" className={secondaryButton} disabled={savingMeeting || selected.size === 0}
                        aria-disabled={savingAvailability || undefined} onClick={() => {
                          if (saving) return;
                          setSelected(new Set());
                          setSaveState("idle");
                          setMessage("");
                        }}>Clear all</button>
                      <button type="button" className={primaryButton} disabled={savingMeeting}
                        aria-disabled={savingAvailability || checkingSession || undefined} onClick={() => void saveAvailability()}>
                        Save availability
                      </button>
                    </div>
                  </div>
                ) : (
                  <form id="meeting-composer" aria-label="Propose a meeting"
                    className={calendarFooter}
                    onSubmit={(event) => { event.preventDefault(); void saveMeeting(); }}>
                    <div className="flex flex-wrap items-end gap-x-2.5 gap-y-1.5">
                      <label className="grid w-44 max-w-full min-w-0 gap-0.5 text-xs font-medium">
                        <span className="flex flex-wrap items-center justify-between gap-x-1">
                          <span>{meetingDraft.startsAt.zone ? "Starts (" + meetingDraft.startsAt.zone + ")" : "Starts"}</span>
                          <span aria-hidden="true" className="flex items-center gap-1 font-normal text-slate-600">
                            <span className="h-2.5 w-3.5 rounded-sm border-2 border-indigo-600 bg-indigo-200/25" /> Meeting draft
                          </span>
                        </span>
                        <input ref={meetingStartInput} type="datetime-local" required step={CELL_MINUTES * 60}
                          min={weekStart + "T00:00"} max={dates[DAYS_PER_WEEK - 1] + "T23:30"}
                          className={`${field} min-w-0 w-full`} value={meetingDraft.startsAt.input}
                          disabled={cancellingMeeting} readOnly={savingProposedMeeting}
                          aria-invalid={invalidStart || undefined} aria-describedby={invalidStart ? "meeting-time-error" : undefined}
                          onChange={(event) => editMeetingTime("startsAt", event.currentTarget.value)} />
                      </label>
                      <label className="grid w-44 max-w-full min-w-0 gap-0.5 text-xs font-medium">
                        {meetingDraft.endsAt.zone ? "Ends (" + meetingDraft.endsAt.zone + ")" : "Ends"}
                        <input type="datetime-local" required step={CELL_MINUTES * 60} className={`${field} min-w-0 w-full`}
                          value={meetingDraft.endsAt.input} disabled={cancellingMeeting} readOnly={savingProposedMeeting}
                          aria-invalid={invalidEnd || undefined} aria-describedby={invalidEnd ? "meeting-time-error" : undefined}
                          onChange={(event) => editMeetingTime("endsAt", event.currentTarget.value)} />
                      </label>
                      <button type="submit" className={`${primaryButton}${validMeetingRange ? "" : " opacity-50"}`}
                        disabled={cancellingMeeting} aria-disabled={saving || checkingSession || !validMeetingRange || undefined}
                        onClick={(event) => { if (saving || !validMeetingRange) event.preventDefault(); }}>
                        Save proposed meeting
                      </button>
                      <button type="button" className={secondaryButton} disabled={cancellingMeeting || !hasMeetingDraft}
                        aria-disabled={savingProposedMeeting || undefined}
                        onClick={() => { if (!savingMeeting) updateMeetingDraft(emptyMeetingDraft); }}>Clear meeting time</button>
                      <p className={`min-h-5 w-full text-sm min-[1180px]:w-auto min-[1180px]:self-center ${meetingSave.state === "error" ? "text-red-700"
                        : showMeetingSavingNotice ? "text-slate-600" : "text-emerald-700"}`}
                        role={meetingSave.state === "error" ? "alert" : "status"}>
                        {showMeetingSavingNotice ? "Saving proposed meeting…" : meetingSave.message}
                      </p>
                    </div>
                    {meetingDraft.selectionError && <p className="mt-1 text-sm text-red-700" role="alert">{meetingDraft.selectionError}</p>}
                    {(invalidStart || invalidEnd) && <p id="meeting-time-error" className="mt-1 text-sm text-red-700" role="alert">
                      Choose a valid Toronto date and time.
                    </p>}
                    {hasMeetingRange && draftStart >= draftEnd && (
                      <p className="mt-1 text-sm text-red-700" role="alert">The meeting must end after it starts.</p>
                    )}
                  </form>
                )}
              </>
            )}
          </section>

          {loadState === "ready" && (
            <aside aria-label="Calendar tools" className="flex min-h-0 min-w-0 flex-col rounded-xl border border-slate-200 bg-white shadow-sm min-[1180px]:max-h-full min-[1180px]:[@media(min-height:32rem)]:h-full">
              <div className="flex shrink-0 border-b border-slate-200 px-1.5" role="group" aria-label="Calendar tools">
                {([
                  ["finder", "Find time", null],
                  ["meetings", "Meetings", meetingSlots.length],
                  ["members", "Members", `${visibleCount}/${members.length}`],
                ] as const).map(([kind, label, count]) => (
                  <button key={kind} type="button" disabled={savingMeeting}
                    ref={kind === "meetings" ? meetingsButton : undefined}
                    aria-pressed={activeTab === kind} aria-controls="calendar-panel"
                    className={`-mb-px flex flex-1 items-center justify-center gap-1.5 border-b-2 px-1 py-3 text-sm disabled:opacity-50 ${activeTab === kind
                      ? "border-blue-600 font-medium text-slate-900" : "border-transparent text-slate-600 enabled:hover:text-slate-900"}`}
                    onClick={(event) => {
                      if (kind === "finder") openPanel({ kind: "finder" }, event.currentTarget);
                      else if (kind === "meetings") openPanel({ kind: "meetings" }, event.currentTarget);
                      else openPanel({ kind: "members" }, event.currentTarget);
                    }}>
                    {label}
                    {count !== null && (
                      <span className={`rounded-full px-1.5 text-xs tabular-nums ${kind === "meetings" && meetingSlots.length > 0
                        ? "bg-rose-50 text-rose-700" : "bg-slate-100 text-slate-600"}`}>{count}</span>
                    )}
                  </button>
                ))}
              </div>

              <section ref={panelContent} id="calendar-panel" aria-labelledby="calendar-panel-title" tabIndex={0}
                onScroll={(event) => {
                  if (visible) panelScrollPositions.current.set(panelScrollKey, event.currentTarget.scrollTop);
                }}
                className="min-h-0 max-h-[65dvh] overflow-y-auto overscroll-y-contain rounded-b-xl p-4 [scrollbar-gutter:stable] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-blue-600 min-[1180px]:[@media(min-height:32rem)]:max-h-none min-[1180px]:[@media(min-height:32rem)]:flex-1">
                <div className={panel?.kind === "day" ? "mb-3 flex items-center justify-between gap-3" : "sr-only"}>
                  <h3 ref={panelHeading} id="calendar-panel-title" tabIndex={-1} className="text-sm font-semibold focus:outline-none">
                    {panelTitle}
                  </h3>
                  {panel?.kind === "day" && (
                    <button type="button" className="rounded-md px-2.5 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-100"
                      onClick={closePanel}>Close</button>
                  )}
                </div>

                {activeTab === "finder" && (
                  <div className="space-y-4">
                    <div role="group" aria-labelledby="meeting-length-label">
                      <p id="meeting-length-label" className="mb-1.5 text-xs font-medium text-slate-600">Meeting length</p>
                      <div className="flex flex-wrap gap-1.5">
                        {DURATIONS.map((minutes) => (
                          <button key={minutes} type="button" aria-pressed={duration === minutes}
                            className={`${chip} ${duration === minutes ? chipOn : chipOff}`}
                            onClick={() => {
                              setPreviewRange(null);
                              if (minutes === duration) return;
                              setDuration(minutes);
                              setCandidateState("idle");
                            }}>{minutes} min</button>
                        ))}
                      </div>
                    </div>
                    <div>
                      <p className="mb-1.5 text-xs font-medium text-slate-600">Who needs to attend</p>
                      <button type="button" className={`${chip} ${chipOn}`} disabled={savingMeeting}
                        onClick={(event) => openPanel({ kind: "members" }, event.currentTarget)}>
                        {visibleCount === members.length ? `Everyone · ${members.length}` : `${visibleCount} of ${members.length} people`}
                      </button>
                    </div>
                    <section ref={candidateResultsSection} aria-labelledby="suggested-times-title" aria-live="polite"
                      className="flow-root" style={candidateLoading && candidateResultsHeight ? { minHeight: candidateResultsHeight } : undefined}>
                      <div className="flex items-baseline justify-between gap-2">
                        <h4 id="suggested-times-title" className="text-xs font-medium text-slate-600">Suggested times</h4>
                        <Link href={detailsHref} className="text-xs font-medium text-blue-700 hover:underline">Candidate details</Link>
                      </div>
                      {visibleCount === 0 && <p className="mt-2 text-sm text-amber-800">Select at least one person in Members to see suggested times.</p>}
                      {candidateLoading && <p className="sticky top-0 mt-2 bg-white text-sm text-slate-600">Finding times…</p>}
                      {candidateState === "error" && <p className="mt-2 text-sm text-red-700" role="alert">{candidateMessage}</p>}
                      {candidateResultsCurrent && candidateMessage && (
                        <p className="mt-2 text-sm text-amber-800">
                          Suggested times may be out of date. {" "}
                          <button type="button" className="font-medium underline" onClick={() => setCalendarRevision((revision) => revision + 1)}>
                            Retry update
                          </button>
                        </p>
                      )}
                      {candidateResultsCurrent && candidates.length === 0 && (
                        <p className="mt-2 text-sm text-slate-600">No matching times found.</p>
                      )}
                      {candidateResultsCurrent && candidates.length > 0 && (
                        <>
                          {!hasFullAttendance && <p className="mt-2 text-sm text-amber-800">No time works for everyone this week.</p>}
                          <ol className="mt-2 space-y-2">
                            {candidates.map((candidate) => {
                              const { day, time } = formatMeetingRange(candidate.startsAt, candidate.endsAt);
                              const share = visibleCount ? Math.min(100, Math.round(candidate.availableUserIds.length / visibleCount * 100)) : 0;
                              return (
                                <li key={candidate.startsAt} className="rounded-xl border border-slate-200 p-3">
                                  <div className="flex items-start justify-between gap-2">
                                    <div className="min-w-0">
                                      <p className="text-sm font-semibold">{day}</p>
                                      <p className="text-xs text-slate-500">{time}</p>
                                    </div>
                                    <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium tabular-nums ${candidate.fullAttendance
                                      ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-800"}`}>
                                      {candidate.availableUserIds.length}/{visibleCount}
                                    </span>
                                  </div>
                                  <div className="mt-2 flex items-center gap-3">
                                    <div aria-hidden="true" className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100">
                                      <div className="h-full rounded-full bg-violet-500" style={{ width: `${share}%` }} />
                                    </div>
                                    <button type="button" className={`${secondaryButton} min-h-8 py-1`} disabled={savingMeeting}
                                      aria-label={"Preview " + formatCandidate(candidate)}
                                      onClick={() => previewTime(candidate)}>Preview</button>
                                  </div>
                                </li>
                              );
                            })}
                          </ol>
                        </>
                      )}
                    </section>
                  </div>
                )}

                {activeTab === "members" && (
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p role="status" className="text-sm text-slate-600">{visibleCount} of {members.length} selected</p>
                      <div className="flex gap-3">
                        <button type="button" className={textLink} disabled={savingMeeting || visibleCount === members.length}
                          onClick={() => updateVisibleMembers(members.map(({ userId }) => userId))}>Select all</button>
                        <button type="button" className={textLink} disabled={savingMeeting || visibleCount === 0}
                          onClick={() => updateVisibleMembers([])}>Clear</button>
                      </div>
                    </div>
                    <ul className="divide-y divide-slate-100">
                      {members.map((member) => (
                        <li key={member.userId}>
                          <label className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded px-1 text-sm hover:bg-slate-50">
                            <input type="checkbox" checked={visibleMemberIds?.includes(member.userId) ?? false} disabled={savingMeeting}
                              className="accent-blue-600" onChange={() => toggleVisibleMember(member.userId)} />
                            <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center rounded-full bg-slate-100 text-xs font-semibold text-slate-600">
                              {member.name.trim().charAt(0).toUpperCase()}
                            </span>
                            <span className="min-w-0 flex-1 break-words">
                              {member.name}{member.userId === currentUserId ? " (you)" : ""}
                            </span>
                            <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${member.hasSubmitted
                              ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-800"}`}>
                              {member.hasSubmitted ? "Ready" : "Pending"}
                            </span>
                          </label>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {activeTab === "meetings" && (
                  <div>
                    {panel?.kind === "meetings" && panel.meetingIds && (
                      <button type="button" className={`${textLink} mb-2`}
                        onClick={() => setPanel({ kind: "meetings" })}>All meetings</button>
                    )}
                    {shownMeetings.length === 0 ? (
                      <p className="text-sm text-slate-600">
                        {panel?.kind === "meetings" && panel.meetingIds ? "These meetings are no longer listed." : "No proposed meetings this week."}
                      </p>
                    ) : (
                      <ul className="space-y-2">
                        {shownMeetings.map((meeting) => {
                          const { day, time } = formatMeetingRange(meeting.startsAt, meeting.endsAt);
                          return (
                            <li key={meeting.id} className="rounded-r-xl border border-l-[3px] border-slate-200 border-l-rose-600 px-3 py-2.5 text-sm">
                              <p className="font-semibold">{day}</p>
                              <p>{time}</p>
                              <p className="mt-0.5 break-words text-xs text-slate-600">Proposed by {meeting.createdByName}</p>
                              {meeting.createdBy === currentUserId && (
                                <button type="button" disabled={savingMeeting} aria-label={"Cancel meeting on " + day + ", " + time}
                                  className="mt-1 rounded py-1 font-medium text-rose-700 enabled:hover:underline disabled:opacity-50"
                                  onClick={() => confirmCancellation(meeting)}>Cancel meeting</button>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                )}

                {panel?.kind === "day" && (
                  <DayAvailabilityForm key={dates[panel.day]}
                    cells={cells.slice(panel.day * CELLS_PER_DAY, (panel.day + 1) * CELLS_PER_DAY)} disabled={saving}
                    onApply={(first, end, available) => {
                      const offset = panel.day * CELLS_PER_DAY;
                      setCells(offset + first, offset + end - 1, available);
                      closePanel();
                    }}
                  />
                )}
              </section>
            </aside>
          )}
        </div>

        {loadState === "ready" && cancellationMessage && (
          <p role="status" className="mt-2.5 shrink-0 text-sm text-emerald-700">{cancellationMessage}</p>
        )}

        <dialog ref={cancellationDialog} aria-labelledby="cancel-meeting-heading" aria-describedby="cancel-meeting-range"
          className="m-auto w-[92vw] max-w-sm rounded-xl border border-slate-200 bg-white p-0 text-slate-900 shadow-xl backdrop:bg-slate-900/50"
          onCancel={(event) => { event.preventDefault(); if (!cancellation?.pending) dismissCancellation(); }}>
          {cancellation && cancellationRange && (
            <form className="space-y-4 p-5 sm:p-6"
              onSubmit={(event) => { event.preventDefault(); void cancelMeeting(); }}>
              <h2 id="cancel-meeting-heading" className="text-lg font-semibold">Cancel proposed meeting?</h2>
              <p id="cancel-meeting-range" className="rounded-md bg-slate-50 px-3 py-2 text-sm text-slate-700">
                <span className="block font-medium text-slate-900">{cancellationRange.day}</span>
                <span>{cancellationRange.time}</span>
              </p>
              {cancellation.error && <p className="text-sm text-rose-800" role="alert">{cancellation.error}</p>}
              <div className="flex flex-wrap justify-end gap-2">
                <button type="button" disabled={cancellation.pending}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold enabled:hover:bg-slate-50 disabled:opacity-50"
                  onClick={dismissCancellation}>
                  Keep meeting
                </button>
                <button type="submit" disabled={saving} aria-disabled={checkingSession || undefined}
                  className="rounded-lg bg-rose-700 px-3 py-2 text-sm font-semibold text-white enabled:hover:bg-rose-800 disabled:opacity-50">
                  {cancellation.pending ? "Cancelling…" : "Confirm cancellation"}
                </button>
              </div>
            </form>
          )}
        </dialog>
      </main>
    </>
  );
}
