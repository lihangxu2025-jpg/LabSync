"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  buildTorontoWeekGrid, calendarCellMinutes as CELL_MINUTES, calendarCellsPerDay as CELLS_PER_DAY,
  calendarDaysPerWeek as DAYS_PER_WEEK, calendarTimeLabel as timeLabel, calendarTimeZone as TIME_ZONE,
  currentTorontoMonday, formatMeetingRange, meetingTimeFromInstant, resolveTorontoMeetingTime,
  selectTorontoMeetingRange, shiftWeek, type CalendarGridRange, type TorontoGridCell, type TorontoMeetingTime,
} from "@/lib/toronto-time";

const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const DURATIONS = [30, 60, 90] as const;
const cellMilliseconds = CELL_MINUTES * 60_000;

type Duration = (typeof DURATIONS)[number];
type LoadState = "loading" | "ready" | "error";
type SaveState = "idle" | "saving" | "saved" | "error";
type CandidateState = "idle" | "loading" | "ready" | "error";
type CalendarMode = "availability" | "meeting";
type CalendarDrag = { mode: "availability"; value: boolean } | { mode: "meeting"; anchor: number };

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
type CandidateMarker = {
  rank: number;
  fullAttendance: boolean;
  availableCount: number;
  inviteeCount: number;
};
type CandidateCell = {
  highlight: CandidateMarker;
  starts: CandidateMarker[];
};
const emptyMeetingDraft: MeetingDraft = { startsAt: { input: "", iso: null }, endsAt: { input: "", iso: null } };

function draftFromRange({ startsAt, endsAt }: TimeRange): MeetingDraft {
  return { startsAt: meetingTimeFromInstant(startsAt), endsAt: meetingTimeFromInstant(endsAt) };
}

function cellsFromIntervals(cells: readonly TorontoGridCell[], intervals: CalendarInterval[]) {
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

function dateHeading(dateLabel: string, dayIndex: number) {
  const [, month, day] = dateLabel.split("-");
  return `${DAY_NAMES[dayIndex]} ${month}/${day}`;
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

export default function AvailabilityEditor({ projectId }: { projectId: string }) {
  const [weekStart, setWeekStart] = useState(currentTorontoMonday);
  const [mode, setMode] = useState<CalendarMode>("availability");
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [members, setMembers] = useState<CalendarMember[]>([]);
  const [availability, setAvailability] = useState<CalendarInterval[]>([]);
  const [meetingSlots, setMeetingSlots] = useState<MeetingSlot[]>([]);
  const [meetingRefresh, setMeetingRefresh] = useState(0);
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
  const [calendarRevision, setCalendarRevision] = useState(0);
  const [loadState, setLoadState] = useState<LoadState>("loading");
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [message, setMessage] = useState("");
  const drag = useRef<CalendarDrag | null>(null);
  const meetingStartInput = useRef<HTMLInputElement>(null);
  const cancellationDialog = useRef<HTMLDialogElement>(null);
  const meetingReads = useRef({ started: 0, applied: 0 });
  const projectPath = `/api/projects/${encodeURIComponent(projectId)}`;
  const calendarPath = `${projectPath}/calendar`;
  const calendarWeekPath = `${calendarPath}?weekStart=${weekStart}`;
  const activeViewKey = `${projectId}|${weekStart}`;
  const activeViewKeyRef = useRef(activeViewKey);
  activeViewKeyRef.current = activeViewKey;

  const { dates, cells } = useMemo(() => buildTorontoWeekGrid(weekStart), [weekStart]);
  const meetingDraft = meetingDrafts[weekStart] ?? emptyMeetingDraft;
  const draftStart = Date.parse(meetingDraft.startsAt.iso ?? "");
  const draftEnd = Date.parse(meetingDraft.endsAt.iso ?? "");
  const hasMeetingDraft = Boolean(meetingDraft.startsAt.input || meetingDraft.endsAt.input || meetingDraft.selectionError);
  const invalidStart = Boolean(meetingDraft.startsAt.input && !meetingDraft.startsAt.iso);
  const invalidEnd = Boolean(meetingDraft.endsAt.input && !meetingDraft.endsAt.iso);
  const hasMeetingRange = Boolean(meetingDraft.startsAt.iso && meetingDraft.endsAt.iso);
  const validMeetingRange = draftStart < draftEnd && !meetingDraft.selectionError;
  const saving = saveState === "saving" || meetingSave.state === "saving" || cancellation?.pending === true;
  const cancellationRange = cancellation && formatMeetingRange(cancellation.meeting.startsAt, cancellation.meeting.endsAt);

  useEffect(() => {
    const dialog = cancellationDialog.current;
    if (cancellation && dialog && !dialog.open) dialog.showModal();
  }, [cancellation]);

  // A slower read must not replace proposals loaded by a later read or confirmed by a write.
  // 较慢的读取结果不能覆盖后续读取或写入确认的会议。
  const applyMeetingSlots = useCallback((sequence: number, meetings: MeetingSlot[]) => {
    if (sequence < meetingReads.current.applied) return;
    meetingReads.current.applied = sequence;
    setMeetingSlots(meetings);
  }, []);

  const loadCalendar = useCallback(async (
    signal?: AbortSignal,
    requestedWeek = weekStart,
    afterSave = false,
  ): Promise<boolean> => {
    const meetingRead = ++meetingReads.current.started;
    const requestKey = `${projectId}|${requestedWeek}`;
    const isCurrentView = () => !signal?.aborted && activeViewKeyRef.current === requestKey;
    if (isCurrentView()) {
      setLoadState("loading");
      if (!afterSave) {
        setSaveState("idle");
        setMessage("");
      }
    }
    try {
      const [sessionResponse, calendarResponse] = await Promise.all([
        fetch("/api/auth/get-session", { cache: "no-store", signal }),
        fetch(`${calendarPath}?weekStart=${requestedWeek}`, {
          cache: "no-store",
          signal,
        }),
      ]);
      if (!sessionResponse.ok) throw new Error(responseMessage(sessionResponse.status, "Could not read your session."));
      if (!calendarResponse.ok) {
        throw new Error(responseMessage(calendarResponse.status, "Could not load this week's calendar."));
      }

      const session = (await sessionResponse.json()) as SessionResponse | null;
      const calendar = (await calendarResponse.json()) as CalendarResponse;
      const userId = session?.user?.id;
      if (!userId) throw new Error("Please sign in before editing availability.");
      if (calendar.timeZone !== TIME_ZONE) throw new Error(`Unsupported calendar time zone: ${calendar.timeZone}`);
      if (!isCurrentView()) return false;

      const rosterIds = calendar.members.map((member) => member.userId);
      setCurrentUserId(userId);
      setMembers(calendar.members);
      setAvailability(calendar.availability);
      applyMeetingSlots(meetingRead, calendar.meetingSlots);
      setSelected(cellsFromIntervals(cells, calendar.availability.filter((interval) => interval.userId === userId)));
      setVisibleMemberIds((current) => current === null ? rosterIds : current.filter((id) => rosterIds.includes(id)));
      setCalendarRevision((revision) => revision + 1);
      setLoadState("ready");
      return true;
    } catch (error) {
      if (!isCurrentView()) return false;
      const detail = error instanceof Error ? error.message : "Could not load availability.";
      setCurrentUserId("");
      setLoadState("error");
      if (afterSave) setSaveState("error");
      setMessage(afterSave ? `Availability was saved, but the calendar could not be refreshed. ${detail}` : detail);
      return false;
    }
  }, [applyMeetingSlots, calendarPath, cells, projectId, weekStart]);

  useEffect(() => {
    const controller = new AbortController();
    void loadCalendar(controller.signal, weekStart);
    return () => controller.abort();
  }, [loadCalendar, weekStart]);

  const refreshMeetingSlots = useCallback(async (signal?: AbortSignal) => {
    const sequence = ++meetingReads.current.started;
    const isCurrentView = () => !signal?.aborted && activeViewKeyRef.current === activeViewKey;
    try {
      const response = await fetch(calendarWeekPath, { cache: "no-store", signal });
      if (!isCurrentView()) return false;
      if (response.status === 401 || response.status === 403) {
        setCurrentUserId("");
        setMessage(responseMessage(response.status, "Could not refresh meetings."));
        setLoadState("error");
        return false;
      }
      if (!response.ok) return false;
      const calendar = (await response.json()) as CalendarResponse;
      if (!isCurrentView()) return false;
      applyMeetingSlots(sequence, calendar.meetingSlots);
      return true;
    } catch {
      return false;
    }
  }, [activeViewKey, applyMeetingSlots, calendarWeekPath]);

  useEffect(() => {
    if (!currentUserId) return;
    const stream = new EventSource(`${projectPath}/events`);
    const requestRefresh = () => setMeetingRefresh((current) => current + 1);
    // The initial connection and reconnects both close gaps where events could have been missed.
    // 首次连上和每次重连都补读，取回断开期间的会议记录。
    stream.addEventListener("open", requestRefresh);
    stream.addEventListener("calendar.changed", requestRefresh);
    return () => stream.close();
  }, [currentUserId, projectPath]);

  useEffect(() => {
    if (meetingRefresh === 0 || loadState !== "ready") return;
    const controller = new AbortController();
    void refreshMeetingSlots(controller.signal);
    return () => controller.abort();
  }, [loadState, meetingRefresh, refreshMeetingSlots]);

  useEffect(() => {
    if (loadState !== "ready" || visibleMemberIds === null) return;
    if (visibleMemberIds.length === 0) {
      setCandidateState("idle");
      setCandidates([]);
      setHasFullAttendance(false);
      setCandidateMessage("");
      return;
    }

    const controller = new AbortController();
    const query = new URLSearchParams({
      weekStart,
      durationMinutes: String(duration),
      userIds: [...visibleMemberIds].sort().join(","),
      limit: "5",
    });
    setCandidateState("loading");
    setCandidateMessage("");
    fetch(`${calendarPath}/candidates?${query}`, {
      cache: "no-store",
      signal: controller.signal,
    }).then(async (response) => {
      const payload = (await response.json().catch(() => null)) as (CandidatesResponse & { error?: string }) | null;
      if (!response.ok) {
        throw new Error(responseMessage(response.status, payload?.error ?? "Could not load suggested times."));
      }
      return payload as CandidatesResponse;
    }).then((payload) => {
      if (controller.signal.aborted) return;
      setCandidates(payload.candidates);
      setHasFullAttendance(payload.hasFullAttendance);
      setCandidateState("ready");
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      setCandidates([]);
      setHasFullAttendance(false);
      setCandidateState("error");
      setCandidateMessage(error instanceof Error ? error.message : "Could not load suggested times.");
    });
    return () => controller.abort();
  }, [calendarPath, calendarRevision, duration, loadState, visibleMemberIds, weekStart]);

  useEffect(() => {
    const stopDragging = () => { drag.current = null; };
    window.addEventListener("pointerup", stopDragging);
    window.addEventListener("pointercancel", stopDragging);
    return () => {
      window.removeEventListener("pointerup", stopDragging);
      window.removeEventListener("pointercancel", stopDragging);
    };
  }, []);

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

  const candidateByCell = useMemo(() => {
    const result = new Map<number, CandidateCell>();
    candidates.forEach((candidate, candidateIndex) => {
      const marker: CandidateMarker = {
        rank: candidateIndex + 1,
        fullAttendance: candidate.fullAttendance,
        availableCount: candidate.availableUserIds.length,
        inviteeCount: candidate.availableUserIds.length + candidate.unavailableUserIds.length,
      };
      const startsAt = Date.parse(candidate.startsAt);
      const endsAt = Date.parse(candidate.endsAt);
      for (const [index, { ranges }] of cells.entries()) {
        if (ranges.some(({ start, end }) => start >= startsAt && end <= endsAt)) {
          const startsHere = ranges.some(({ start }) => start === startsAt);
          const current = result.get(index);
          if (current) {
            if (startsHere) current.starts.push(marker);
          } else {
            result.set(index, { highlight: marker, starts: startsHere ? [marker] : [] });
          }
        }
      }
    });
    return result;
  }, [candidates, cells]);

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

  function changeWeek(nextWeek: string) {
    if (nextWeek === weekStart) return;
    drag.current = null;
    setMeetingSave({ state: "idle", message: "" });
    setCancellationMessage("");
    setLoadState("loading");
    setWeekStart(nextWeek);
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

  function useCandidate(candidate: Candidate) {
    setMode("meeting");
    updateMeetingDraft(draftFromRange(candidate));
    requestAnimationFrame(() => meetingStartInput.current?.focus());
  }

  function setCell(index: number, value: boolean) {
    const range = cells[index].editable;
    if (!range) return;
    setSelected((current) => {
      const next = new Set(current);
      if (value) next.add(range.start); else next.delete(range.start);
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
    drag.current = { mode: "availability", value };
    setCell(index, value);
  }

  function continueSelection(index: number, buttons: number) {
    const selection = drag.current;
    if (buttons !== 1 || saving || selection?.mode !== mode) return;
    if (selection.mode === "meeting") selectMeetingCells(selection.anchor, index);
    else setCell(index, selection.value);
  }

  function toggleVisibleMember(userId: string) {
    setVisibleMemberIds((current) => {
      const ids = current ?? [];
      return ids.includes(userId) ? ids.filter((id) => id !== userId) : [...ids, userId];
    });
  }

  async function saveAvailability() {
    const savedWeek = weekStart;
    const saveViewKey = `${projectId}|${savedWeek}`;
    const intervals = intervalsFromCells(selected);
    setSaveState("saving");
    setMessage("");
    try {
      const response = await fetch(`${calendarPath}/availability`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ weekStart: savedWeek, intervals }),
      });
      const payload = (await response.json().catch(() => null)) as { error?: string } | null;
      if (!response.ok) {
        throw new Error(responseMessage(response.status, payload?.error ?? "Could not save availability."));
      }
      if (activeViewKeyRef.current !== saveViewKey) return;
      const savedMessage = intervals.length === 0 ? "Saved: no availability this week." : "Availability saved.";
      const refreshed = await loadCalendar(undefined, savedWeek, true);
      if (!refreshed || activeViewKeyRef.current !== saveViewKey) return;
      setSaveState("saved");
      setMessage(savedMessage);
    } catch (error) {
      if (activeViewKeyRef.current !== saveViewKey) return;
      setSaveState("error");
      setMessage(error instanceof Error ? error.message : "Could not save availability.");
    }
  }

  async function saveMeeting() {
    if (saving || !validMeetingRange) return;
    const saveViewKey = activeViewKey;
    setMeetingSave({ state: "saving", message: "" });
    try {
      const response = await fetch(`${calendarPath}/meetings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ startsAt: meetingDraft.startsAt.iso, endsAt: meetingDraft.endsAt.iso }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(payload?.error ?? "Could not save the proposed meeting.");
      }
      const meeting = (await response.json()) as MeetingSlot;
      if (activeViewKeyRef.current !== saveViewKey) return;
      meetingReads.current.applied = ++meetingReads.current.started;
      setMeetingSlots((current) => current.some(({ id }) => id === meeting.id)
        ? current
        : [...current, meeting].sort((left, right) => left.startsAt.localeCompare(right.startsAt)));
      setMeetingDrafts((current) => ({ ...current, [weekStart]: emptyMeetingDraft }));
    } catch (error) {
      if (activeViewKeyRef.current === saveViewKey) {
        setMeetingSave({ state: "error", message: error instanceof Error ? error.message : "Could not save the proposed meeting." });
      }
      return;
    }

    const refreshed = await refreshMeetingSlots();
    if (activeViewKeyRef.current !== saveViewKey) return;
    setMeetingSave({
      state: "saved",
      message: refreshed ? "Proposed meeting saved." : "Proposed meeting saved. Reload the calendar to see other recent proposals.",
    });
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
    if (saving || !cancellation) return;
    const { meeting } = cancellation;
    const cancelViewKey = activeViewKey;
    setCancellation({ meeting, pending: true });

    try {
      const response = await fetch(`${calendarPath}/meetings/${encodeURIComponent(meeting.id)}`, { method: "DELETE" });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(payload?.error ?? "Could not cancel the proposed meeting.");
      }
      if (activeViewKeyRef.current !== cancelViewKey) return;
      meetingReads.current.applied = ++meetingReads.current.started;
      setMeetingSlots((current) => current.filter(({ id }) => id !== meeting.id));
      dismissCancellation();
      setCancellationMessage("Proposed meeting cancelled.");
      void refreshMeetingSlots();
    } catch (error) {
      if (activeViewKeyRef.current === cancelViewKey) {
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

  return (
    <main className="mx-auto max-w-[1440px] px-4 py-8 sm:px-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm font-medium text-blue-700">LabSync calendar</p>
          <h1 className="mt-1 text-3xl font-semibold tracking-tight">Weekly availability & meeting finder</h1>
        </div>
        <div className="text-right text-sm text-slate-600">
          <p>America/Toronto</p>
          {loadState === "ready" && <p>{submittedCount} of {members.length} members submitted</p>}
        </div>
      </div>

      <section className="mt-6 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="rounded-md border border-slate-300 px-3 py-2 text-sm font-medium enabled:hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
              disabled={saving}
              onClick={() => changeWeek(shiftWeek(weekStart, -1))}>Previous week</button>
            <button type="button" className="rounded-md border border-slate-300 px-3 py-2 text-sm font-medium enabled:hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
              disabled={saving}
              onClick={() => changeWeek(currentTorontoMonday())}>This week</button>
            <button type="button" className="rounded-md border border-slate-300 px-3 py-2 text-sm font-medium enabled:hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
              disabled={saving}
              onClick={() => changeWeek(shiftWeek(weekStart, 1))}>Next week</button>
          </div>
          <p className="font-medium">Week of {weekStart}</p>
        </div>

        {loadState === "loading" && <p className="mt-8 text-center text-slate-600">Loading calendar…</p>}
        {loadState === "error" && (
          <div className="mt-6 rounded-lg border border-red-200 bg-red-50 p-4 text-red-800" role="alert">
            <p>{message}</p>
            <button type="button" className="mt-2 font-medium underline"
              onClick={() => void loadCalendar(undefined, weekStart)}>Try again</button>
          </div>
        )}

        {loadState === "ready" && (
          <div className="mt-5 space-y-3">
            <div role="group" aria-label="Calendar mode" className="inline-flex flex-wrap gap-1 rounded-lg bg-slate-100 p-1">
              {(["availability", "meeting"] as const).map((option) => (
                <button key={option} type="button" aria-pressed={mode === option} disabled={saving}
                  className={`rounded-md px-3 py-1.5 text-sm font-medium disabled:opacity-60 ${mode === option
                    ? "bg-white text-slate-900 shadow-sm"
                    : "text-slate-600 hover:bg-white/60"}`}
                  onClick={() => setMode(option)}>
                  {option === "availability" ? "Edit availability" : "Propose meeting"}
                </button>
              ))}
            </div>
            {mode === "meeting" && (
              <form aria-label="Propose a meeting" className="space-y-3 rounded-lg border border-indigo-200 bg-indigo-50/60 p-4"
                onSubmit={(event) => { event.preventDefault(); void saveMeeting(); }}>
                <p className="text-sm text-slate-700">
                  Drag across the grid, enter a time range, or use a suggested time. Times are in Toronto.
                </p>
                <div className="flex flex-wrap items-end gap-3">
                  <label className="grid gap-1 text-sm font-medium">
                    {meetingDraft.startsAt.zone ? `Starts (${meetingDraft.startsAt.zone})` : "Starts"}
                    <input ref={meetingStartInput} type="datetime-local" required step={CELL_MINUTES * 60}
                      min={`${weekStart}T00:00`} max={`${dates[DAYS_PER_WEEK - 1]}T23:30`}
                      value={meetingDraft.startsAt.input} disabled={saving}
                      aria-invalid={invalidStart || undefined} aria-describedby={invalidStart ? "meeting-time-error" : undefined}
                      className="rounded-md border border-slate-300 bg-white px-2.5 py-2 font-normal"
                      onChange={(event) => editMeetingTime("startsAt", event.target.value)} />
                  </label>
                  <label className="grid gap-1 text-sm font-medium">
                    {meetingDraft.endsAt.zone ? `Ends (${meetingDraft.endsAt.zone})` : "Ends"}
                    <input type="datetime-local" required step={CELL_MINUTES * 60}
                      value={meetingDraft.endsAt.input} disabled={saving}
                      aria-invalid={invalidEnd || undefined} aria-describedby={invalidEnd ? "meeting-time-error" : undefined}
                      className="rounded-md border border-slate-300 bg-white px-2.5 py-2 font-normal"
                      onChange={(event) => editMeetingTime("endsAt", event.target.value)} />
                  </label>
                  <button type="submit" disabled={saving || !validMeetingRange}
                    className="rounded-md bg-indigo-700 px-4 py-2 text-sm font-semibold text-white enabled:hover:bg-indigo-800 disabled:opacity-60">
                    {meetingSave.state === "saving" ? "Saving…" : "Save proposed meeting"}
                  </button>
                  <button type="button" disabled={saving || !hasMeetingDraft}
                    className="rounded-md px-2 py-2 text-sm font-medium text-slate-700 enabled:hover:bg-indigo-100 disabled:opacity-50"
                    onClick={() => updateMeetingDraft(emptyMeetingDraft)}>
                    Clear meeting time
                  </button>
                </div>
                {(invalidStart || invalidEnd) && (
                  <p id="meeting-time-error" className="text-sm text-red-800" role="alert">
                    {invalidStart && invalidEnd ? "The start and end times do not exist in Toronto."
                      : invalidStart ? "The start time does not exist in Toronto." : "The end time does not exist in Toronto."}
                  </p>
                )}
                {meetingDraft.selectionError && (
                  <p className="text-sm text-red-800" role="alert">{meetingDraft.selectionError}</p>
                )}
                {hasMeetingRange && draftStart >= draftEnd && (
                  <p className="text-sm text-red-800" role="alert">The meeting must end after it starts.</p>
                )}
                {meetingSave.message && (
                  <p className={`text-sm ${meetingSave.state === "error" ? "text-red-800" : "text-emerald-800"}`}
                    role={meetingSave.state === "error" ? "alert" : "status"}>{meetingSave.message}</p>
                )}
              </form>
            )}
          </div>
        )}

        {loadState === "ready" && (
          <div className="mt-5 grid items-start gap-5 xl:grid-cols-[300px_minmax(0,1fr)]">
            <aside className="space-y-5 rounded-lg border border-slate-200 bg-slate-50 p-4">
              <section aria-labelledby="proposals-heading">
                <h2 id="proposals-heading" className="font-semibold">Proposed meetings</h2>
                {cancellationMessage && <p className="mt-2 text-sm text-emerald-800" role="status">{cancellationMessage}</p>}
                {meetingSlots.length === 0 ? (
                  <p className="mt-2 text-sm text-slate-600">No proposed meetings this week.</p>
                ) : (
                  <ul className="mt-2 space-y-2">
                    {meetingSlots.map((meeting) => {
                      const { day, time } = formatMeetingRange(meeting.startsAt, meeting.endsAt);
                      return (
                        <li key={meeting.id} className="rounded-md border border-rose-200 border-l-4 border-l-rose-600 bg-white px-3 py-2 text-sm">
                          <p className="font-medium">{day}</p>
                          <p>{time}</p>
                          <p className="mt-1 break-words text-xs text-slate-600">Proposed by {meeting.createdByName}</p>
                          {meeting.createdBy === currentUserId && (
                            <button type="button" disabled={saving}
                              aria-label={`Cancel meeting on ${day}, ${time}`}
                              className="mt-2 rounded py-1 text-xs font-semibold text-rose-700 enabled:hover:text-rose-900 enabled:hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-600 disabled:opacity-50"
                              onClick={() => confirmCancellation(meeting)}>
                              Cancel meeting
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>

              <section className="border-t border-slate-200 pt-4">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="font-semibold">Members</h2>
                  <span className="text-xs text-slate-500">{visibleCount} selected</span>
                </div>
                <p className="mt-1 text-xs text-slate-600">
                  Selected members are shown on the grid and included in meeting suggestions.
                </p>
                <div className="mt-3 flex gap-2">
                  <button type="button" className="rounded border border-slate-300 bg-white px-2 py-1 text-xs hover:bg-slate-100"
                    onClick={() => setVisibleMemberIds(members.map((member) => member.userId))}>Select all</button>
                  <button type="button" className="rounded border border-slate-300 bg-white px-2 py-1 text-xs hover:bg-slate-100"
                    onClick={() => setVisibleMemberIds([])}>Clear</button>
                </div>
                <ul className="mt-3 space-y-2">
                  {members.map((member) => (
                    <li key={member.userId}>
                      <label className="flex cursor-pointer items-center gap-2 rounded-md border border-slate-200 bg-white px-3 py-2 text-sm">
                        <input type="checkbox" checked={visibleMemberIds?.includes(member.userId) ?? false}
                          onChange={() => toggleVisibleMember(member.userId)} />
                        <span className="min-w-0 flex-1 break-words">
                          {member.name}{member.userId === currentUserId ? " (you)" : ""}
                        </span>
                        <span className={member.hasSubmitted ? "text-xs text-emerald-700" : "text-xs text-amber-700"}>
                          {member.hasSubmitted ? "Ready" : "Pending"}
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              </section>

              <section className="border-t border-slate-200 pt-4">
                <h2 className="font-semibold">Meeting length</h2>
                <div className="mt-2 grid grid-cols-3 gap-2">
                  {DURATIONS.map((minutes) => (
                    <button key={minutes} type="button" onClick={() => setDuration(minutes)}
                      className={`rounded-md border px-2 py-2 text-sm ${duration === minutes
                        ? "border-slate-900 bg-slate-900 text-white"
                        : "border-slate-300 bg-white hover:bg-slate-100"}`}>
                      {minutes} min
                    </button>
                  ))}
                </div>
              </section>

              <section className="border-t border-slate-200 pt-4" aria-live="polite">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="font-semibold">Suggested times</h2>
                  <Link href={detailsHref}
                    className="text-xs font-medium text-blue-700 hover:underline">Details</Link>
                </div>
                {visibleCount === 0 && <p className="mt-2 text-sm text-amber-800">Select at least one member.</p>}
                {candidateState === "loading" && <p className="mt-2 text-sm text-slate-600">Finding times…</p>}
                {candidateState === "error" && <p className="mt-2 text-sm text-red-700">{candidateMessage}</p>}
                {candidateState === "ready" && candidates.length === 0 && (
                  <p className="mt-2 text-sm text-slate-600">No matching times found.</p>
                )}
                {candidateState === "ready" && candidates.length > 0 && (
                  <>
                    <p className={`mt-2 text-sm ${hasFullAttendance ? "text-emerald-800" : "text-amber-800"}`}>
                      {hasFullAttendance ? "Full-attendance times are highlighted first." : "No time works for everyone this week."}
                    </p>
                    <ol className="mt-3 space-y-2">
                      {candidates.map((candidate, index) => (
                        <li key={candidate.startsAt} className="rounded-md border border-slate-200 bg-white px-3 py-2 text-xs">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold">#{index + 1} {formatCandidate(candidate)}</span>
                            <span className={candidate.fullAttendance ? "text-emerald-700" : "text-amber-700"}>
                              {candidate.availableUserIds.length}/{candidate.availableUserIds.length + candidate.unavailableUserIds.length}
                            </span>
                          </div>
                          <button type="button" disabled={saving}
                            aria-label={`Use this time, ${formatCandidate(candidate)}`}
                            className="mt-2 rounded px-1.5 py-1 font-semibold text-indigo-700 enabled:hover:bg-indigo-50 disabled:opacity-50"
                            onClick={() => useCandidate(candidate)}>
                            Use this time
                          </button>
                        </li>
                      ))}
                    </ol>
                  </>
                )}
              </section>

              <section className="border-t border-slate-200 pt-4 text-xs text-slate-600">
                <h2 className="font-semibold text-slate-800">Legend</h2>
                <div className="mt-2 space-y-2">
                  <p className="flex items-center gap-2"><span className="h-3 w-3 rounded-sm bg-blue-600" /> Your availability</p>
                  <p className="flex items-center gap-2"><span className="h-3 w-3 rounded-sm bg-emerald-200 ring-1 ring-emerald-400" /> Everyone selected can attend</p>
                  <p className="flex items-center gap-2"><span className="h-3 w-3 rounded-sm bg-amber-200 ring-1 ring-amber-400" /> Some selected members can attend</p>
                  <p className="flex items-center gap-2"><span className="h-3 w-1 rounded bg-rose-600" /> Proposed meeting</p>
                  {mode === "meeting" && (
                    <p className="flex items-center gap-2"><span className="h-3 w-3 rounded-sm border-2 border-indigo-600" /> Meeting draft</p>
                  )}
                  <p className="flex items-center gap-2">
                    <span className="flex gap-0.5"><span className="h-1.5 w-1.5 rounded-full bg-violet-500" /><span className="h-1.5 w-1.5 rounded-full bg-violet-500" /></span>
                    Teammates available
                  </p>
                </div>
              </section>
            </aside>

            <div className="min-w-0">
              {mode === "availability" && (
                <div className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-blue-100 bg-blue-50/60 px-3 py-2">
                  <div>
                    <p className="text-sm font-semibold text-slate-900">{selected.size} half-hour blocks selected</p>
                    <p className="text-xs text-slate-600">Drag across adjacent slots to create one continuous availability block.</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button type="button" className="rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium hover:bg-slate-50 disabled:opacity-50"
                      disabled={saving || selected.size === 0}
                      onClick={() => { setSelected(new Set()); setSaveState("idle"); setMessage(""); }}>
                      Clear all
                    </button>
                    <button type="button" className="rounded-md bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-60"
                      disabled={saving} onClick={() => void saveAvailability()}>
                      {saveState === "saving" ? "Saving…" : "Save availability"}
                    </button>
                  </div>
                </div>
              )}

              {mode === "availability" && message && (
                <p className={`mb-3 rounded-md p-3 text-sm ${saveState === "error" ? "bg-red-50 text-red-800" : "bg-green-50 text-green-800"}`}
                  role={saveState === "error" ? "alert" : "status"}>{message}</p>
              )}

              <div className="max-h-[72vh] overflow-auto rounded-lg border border-slate-200">
                <div className="grid min-w-[720px] grid-cols-[64px_repeat(7,minmax(92px,1fr))] select-none">
                  <div className="sticky left-0 top-0 z-30 border-b border-r border-slate-200 bg-slate-50" />
                  {dates.map((date, index) => (
                    <div key={date} className="sticky top-0 z-20 border-b border-r border-slate-200 bg-slate-50 px-2 py-3 text-center text-sm font-semibold last:border-r-0">
                      {dateHeading(date, index)}
                    </div>
                  ))}

                  {Array.from({ length: CELLS_PER_DAY }, (_, cell) => (
                    <div key={cell} className="contents">
                      <div className="sticky left-0 z-10 border-b border-r border-slate-200 bg-white px-2 py-1 text-right text-xs text-slate-500">
                        {cell % 2 === 0 ? timeLabel(cell) : ""}
                      </div>
                      {dates.map((date, dayIndex) => {
                        const index = dayIndex * CELLS_PER_DAY + cell;
                        const { ranges, editable } = cells[index];
                        const active = editable !== null && selected.has(editable.start);
                        const savedReadOnly = ranges.some((range) => range !== editable && selected.has(range.start));
                        const ownSelected = active || savedReadOnly;
                        const selectedAbove = cell > 0
                          && cells[index - 1].ranges.some((range) => selected.has(range.start));
                        const selectedBelow = cell < CELLS_PER_DAY - 1
                          && cells[index + 1].ranges.some((range) => selected.has(range.start));
                        const selectionShape = ownSelected
                          ? `${selectedAbove ? "" : "rounded-t-sm"} ${selectedBelow ? "" : "rounded-b-sm"}`
                          : "";
                        const cellBorders = ownSelected && selectedBelow ? "border-r" : "border-b border-r";
                        const draftCell = mode === "meeting" && validMeetingRange
                          && ranges.some(({ start, end }) => draftStart < end && draftEnd > start);
                        const proposed = meetingsByCell.get(index) ?? [];
                        const previousProposed = cell === 0 ? [] : meetingsByCell.get(index - 1) ?? [];
                        const showProposalMarker = proposed.some((meeting) => !previousProposed.includes(meeting));
                        const candidateCell = candidateByCell.get(index);
                        const candidate = candidateCell?.highlight;
                        const startMarker = candidateCell?.starts[0];
                        const availableMembers = otherAvailabilityByCell.get(index) ?? [];
                        const label = `${date} ${timeLabel(cell)}–${timeLabel(cell + 1)}`;
                        const candidateLabel = candidate
                          ? ` Suggested time #${candidate.rank}: ${candidate.availableCount} of ${candidate.inviteeCount} members can attend.`
                          : "";
                        const teammateLabel = availableMembers.length
                          ? ` Also available: ${availableMembers.map((member) => member.name).join(", ")}.`
                          : "";
                        const proposalLabel = proposed.map((meeting) => ` Proposed meeting by ${meeting.createdByName}.`).join("");
                        const clockChangeLabel = editable ? "" : " Unavailable for selection during the Toronto clock change.";
                        const readOnlyLabel = savedReadOnly ? " Saved availability during the clock change." : "";
                        const tone = active
                          ? "bg-blue-600 text-white hover:bg-blue-700"
                          : savedReadOnly ? "bg-blue-100"
                          : candidate?.fullAttendance
                            ? "bg-emerald-100 hover:bg-emerald-200"
                            : candidate
                              ? "bg-amber-100 hover:bg-amber-200"
                              : editable ? "bg-white hover:bg-blue-50" : "bg-slate-100";
                        const ring = ownSelected
                          ? ""
                          : candidate?.fullAttendance
                            ? "ring-1 ring-inset ring-emerald-400"
                            : candidate ? "ring-1 ring-inset ring-amber-400" : "";

                        return (
                          <button key={`${date}-${cell}`} type="button"
                            aria-label={`${label}.${active ? " Selected as your availability." : ""}${draftCell ? " Selected for the meeting draft." : ""}${candidateLabel}${teammateLabel}${proposalLabel}${readOnlyLabel}${clockChangeLabel}`}
                            aria-disabled={!editable || undefined} tabIndex={editable ? undefined : -1}
                            title={clockChangeLabel.trim() || undefined}
                            aria-pressed={mode === "meeting" ? draftCell : active} disabled={saving}
                            className={`relative h-7 ${cellBorders} border-slate-200 last:border-r-0 focus:z-10 focus:outline-none focus:ring-2 focus:ring-blue-600 ${tone} ${ring} ${selectionShape}`}
                            onPointerDown={(event) => {
                              if (event.button !== 0) return;
                              event.preventDefault();
                              beginSelection(index);
                            }}
                            onPointerEnter={(event) => continueSelection(index, event.buttons)}
                            onKeyDown={(event) => {
                              if (editable && (event.key === " " || event.key === "Enter")) {
                                event.preventDefault();
                                if (mode === "meeting") selectMeetingCells(index, index);
                                else setCell(index, !active);
                              }
                            }}>
                            {draftCell && (
                              <span aria-hidden="true" className="pointer-events-none absolute inset-0 border-2 border-indigo-600 bg-indigo-100/25" />
                            )}
                            {proposed.length > 0 && (
                              <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-0 w-1 bg-rose-600" />
                            )}
                            {showProposalMarker && (
                              <span aria-hidden="true" className="pointer-events-none absolute bottom-0 left-1.5 rounded-sm bg-rose-50 px-1 text-[9px] font-semibold text-rose-800">
                                {proposed.length > 1 ? `${proposed.length} proposals` : "Proposed"}
                              </span>
                            )}
                            {startMarker && (
                              <span className={`pointer-events-none absolute left-1 top-0.5 text-[9px] font-bold ${active ? "text-white" : "text-slate-800"}`}>
                                #{startMarker.rank} {startMarker.availableCount}/{startMarker.inviteeCount}
                              </span>
                            )}
                            {availableMembers.length > 0 && (
                              <span className="pointer-events-none absolute bottom-1 right-1 flex gap-0.5" aria-hidden="true">
                                {availableMembers.slice(0, 4).map((member) => (
                                  <span key={member.userId} className={`h-1.5 w-1.5 rounded-full ${active ? "bg-white" : "bg-violet-500"}`} />
                                ))}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  ))}
                </div>
              </div>

            </div>
          </div>
        )}
      </section>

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
                className="rounded-md border border-slate-300 px-3 py-2 text-sm font-semibold enabled:hover:bg-slate-50 disabled:opacity-50"
                onClick={dismissCancellation}>
                Keep meeting
              </button>
              <button type="submit" disabled={cancellation.pending}
                className="rounded-md bg-rose-700 px-3 py-2 text-sm font-semibold text-white enabled:hover:bg-rose-800 disabled:opacity-50">
                {cancellation.pending ? "Cancelling…" : "Confirm cancellation"}
              </button>
            </div>
          </form>
        )}
      </dialog>
    </main>
  );
}
