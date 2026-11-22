"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatMeetingRange } from "@/lib/toronto-time";

const TIME_ZONE = "America/Toronto";
const CELLS_PER_DAY = 48;
const DAYS_PER_WEEK = 7;
const CELL_MINUTES = 30;
const WEEK_CELLS = CELLS_PER_DAY * DAYS_PER_WEEK;
const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const DURATIONS = [30, 60, 90] as const;
const torontoDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit",
});
const torontoClock = new Intl.DateTimeFormat("en-GB", {
  timeZone: TIME_ZONE, hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const torontoOffset = new Intl.DateTimeFormat("en-US", {
  timeZone: TIME_ZONE, timeZoneName: "longOffset",
});

type Duration = (typeof DURATIONS)[number];
type LoadState = "loading" | "ready" | "error";
type SaveState = "idle" | "saving" | "saved" | "error";
type CandidateState = "idle" | "loading" | "ready" | "error";
type CalendarMode = "availability" | "meeting";
type CalendarDrag = { mode: "availability"; value: boolean } | { mode: "meeting"; anchor: number };

type CalendarMember = { userId: string; name: string; hasSubmitted: boolean };
type TimeRange = { startsAt: string; endsAt: string };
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
const emptyMeetingDraft: TimeRange = { startsAt: "", endsAt: "" };

function formatDate(date: Date) {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(
    date.getUTCDate(),
  ).padStart(2, "0")}`;
}

function addDays(dateLabel: string, days: number) {
  const [year, month, day] = dateLabel.split("-").map(Number);
  return formatDate(new Date(Date.UTC(year, month - 1, day + days)));
}

function torontoDateLabel(date: Date) {
  const parts = torontoDate.formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function currentMonday() {
  const today = torontoDateLabel(new Date());
  const [year, month, day] = today.split("-").map(Number);
  const utcDate = new Date(Date.UTC(year, month - 1, day));
  const weekday = utcDate.getUTCDay();
  return addDays(today, -(weekday === 0 ? 6 : weekday - 1));
}

function offsetMinutesAt(instant: Date) {
  const part = torontoOffset.formatToParts(instant).find((entry) => entry.type === "timeZoneName")?.value;
  const match = part?.match(/^GMT([+-])(\d{2}):(\d{2})$/);
  if (!match) throw new Error("Unable to determine the Toronto time offset.");
  const amount = Number(match[2]) * 60 + Number(match[3]);
  return match[1] === "+" ? amount : -amount;
}

function localBoundaryToIso(dateLabel: string, minutes: number) {
  const boundaryDate = addDays(dateLabel, Math.floor(minutes / 1440));
  const minutesInDay = minutes % 1440;
  const [year, month, day] = boundaryDate.split("-").map(Number);
  const localAsUtc = Date.UTC(year, month - 1, day, Math.floor(minutesInDay / 60), minutesInDay % 60);
  let offset = offsetMinutesAt(new Date(localAsUtc));
  let instant = new Date(localAsUtc - offset * 60_000);
  const correctedOffset = offsetMinutesAt(instant);
  if (correctedOffset !== offset) {
    offset = correctedOffset;
    instant = new Date(localAsUtc - offset * 60_000);
  }
  return instant.toISOString();
}

function cellBoundaryToIso(weekStart: string, cellBoundary: number) {
  const dayIndex = Math.floor(cellBoundary / CELLS_PER_DAY);
  const cellInDay = cellBoundary % CELLS_PER_DAY;
  return localBoundaryToIso(addDays(weekStart, dayIndex), cellInDay * CELL_MINUTES);
}

function toDateTimeInput(value: string) {
  if (!value) return "";
  const instant = new Date(value);
  return `${torontoDateLabel(instant)}T${torontoClock.format(instant)}`;
}

function fromDateTimeInput(value: string) {
  if (!value) return "";
  const [day, time] = value.split("T");
  const [hours, minutes] = time.split(":").map(Number);
  return localBoundaryToIso(day, hours * 60 + minutes);
}

function cellsFromIntervals(weekStart: string, intervals: CalendarInterval[]) {
  const selected = new Set<number>();
  for (let index = 0; index < WEEK_CELLS; index += 1) {
    const cellStart = Date.parse(cellBoundaryToIso(weekStart, index));
    const cellEnd = Date.parse(cellBoundaryToIso(weekStart, index + 1));
    if (intervals.some((interval) => cellStart >= Date.parse(interval.startsAt) && cellEnd <= Date.parse(interval.endsAt))) {
      selected.add(index);
    }
  }
  return selected;
}

function intervalsFromCells(weekStart: string, selected: Set<number>) {
  const indexes = [...selected].sort((left, right) => left - right);
  const ranges: Array<{ start: number; end: number }> = [];
  for (const index of indexes) {
    const previous = ranges.at(-1);
    if (previous && previous.end === index) previous.end = index + 1;
    else ranges.push({ start: index, end: index + 1 });
  }
  return ranges.map((range) => ({
    startsAt: cellBoundaryToIso(weekStart, range.start),
    endsAt: cellBoundaryToIso(weekStart, range.end),
  }));
}

function timeLabel(cell: number) {
  const minutes = cell * CELL_MINUTES;
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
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
  const start = new Intl.DateTimeFormat("en-US", {
    timeZone: TIME_ZONE,
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  });
  const end = new Intl.DateTimeFormat("en-US", {
    timeZone: TIME_ZONE,
    hour: "numeric",
    minute: "2-digit",
  });
  return `${start.format(new Date(candidate.startsAt))}–${end.format(new Date(candidate.endsAt))}`;
}

export default function AvailabilityEditor({ projectId }: { projectId: string }) {
  const [weekStart, setWeekStart] = useState(currentMonday);
  const [mode, setMode] = useState<CalendarMode>("availability");
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [members, setMembers] = useState<CalendarMember[]>([]);
  const [availability, setAvailability] = useState<CalendarInterval[]>([]);
  const [meetingSlots, setMeetingSlots] = useState<MeetingSlot[]>([]);
  const [meetingRefresh, setMeetingRefresh] = useState(0);
  const [meetingDrafts, setMeetingDrafts] = useState<Record<string, TimeRange>>({});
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

  const dates = useMemo(
    () => Array.from({ length: DAYS_PER_WEEK }, (_, index) => addDays(weekStart, index)),
    [weekStart],
  );
  const cellBoundaries = useMemo(
    () => Array.from({ length: WEEK_CELLS + 1 }, (_, index) => Date.parse(cellBoundaryToIso(weekStart, index))),
    [weekStart],
  );
  const meetingDraft = meetingDrafts[weekStart] ?? emptyMeetingDraft;
  const draftStart = Date.parse(meetingDraft.startsAt);
  const draftEnd = Date.parse(meetingDraft.endsAt);
  const hasMeetingDraft = Boolean(meetingDraft.startsAt || meetingDraft.endsAt);
  const hasMeetingRange = Boolean(meetingDraft.startsAt && meetingDraft.endsAt);
  const validMeetingRange = hasMeetingRange && draftStart < draftEnd;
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
      setSelected(cellsFromIntervals(requestedWeek, calendar.availability.filter((interval) => interval.userId === userId)));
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
  }, [applyMeetingSlots, calendarPath, projectId, weekStart]);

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
    const visibleIntervals = availability.filter((interval) =>
      interval.userId !== currentUserId && visibleMemberIds.includes(interval.userId));
    for (let index = 0; index < WEEK_CELLS; index += 1) {
      const cellStart = cellBoundaries[index];
      const cellEnd = cellBoundaries[index + 1];
      const ids = new Set(visibleIntervals
        .filter((interval) => cellStart >= Date.parse(interval.startsAt) && cellEnd <= Date.parse(interval.endsAt))
        .map((interval) => interval.userId));
      const availableMembers = [...ids].map((id) => memberById.get(id))
        .filter((member): member is CalendarMember => Boolean(member));
      if (availableMembers.length) result.set(index, availableMembers);
    }
    return result;
  }, [availability, cellBoundaries, currentUserId, members, visibleMemberIds]);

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
      for (let index = 0; index < WEEK_CELLS; index += 1) {
        const cellStart = cellBoundaries[index];
        const cellEnd = cellBoundaries[index + 1];
        if (cellStart >= startsAt && cellEnd <= endsAt) {
          const current = result.get(index);
          if (current) {
            if (cellStart === startsAt) current.starts.push(marker);
          } else {
            result.set(index, { highlight: marker, starts: cellStart === startsAt ? [marker] : [] });
          }
        }
      }
    });
    return result;
  }, [candidates, cellBoundaries]);

  const meetingsByCell = useMemo(() => {
    const result = new Map<number, MeetingSlot[]>();
    for (const meeting of meetingSlots) {
      const startsAt = Date.parse(meeting.startsAt);
      const endsAt = Date.parse(meeting.endsAt);
      for (let index = 0; index < WEEK_CELLS; index += 1) {
        if (startsAt < cellBoundaries[index + 1] && endsAt > cellBoundaries[index]) {
          const meetings = result.get(index);
          if (meetings) meetings.push(meeting);
          else result.set(index, [meeting]);
        }
      }
    }
    return result;
  }, [cellBoundaries, meetingSlots]);

  function changeWeek(nextWeek: string) {
    if (nextWeek === weekStart) return;
    drag.current = null;
    setMeetingSave({ state: "idle", message: "" });
    setCancellationMessage("");
    setLoadState("loading");
    setWeekStart(nextWeek);
  }

  function updateMeetingDraft(nextDraft: TimeRange) {
    setMeetingDrafts((current) => ({ ...current, [weekStart]: nextDraft }));
    setMeetingSave({ state: "idle", message: "" });
  }

  function selectMeetingCells(anchor: number, index: number) {
    const first = Math.min(anchor, index);
    const last = Math.max(anchor, index);
    updateMeetingDraft({
      startsAt: new Date(cellBoundaries[first]).toISOString(),
      endsAt: new Date(cellBoundaries[last + 1]).toISOString(),
    });
  }

  function useCandidate({ startsAt, endsAt }: Candidate) {
    setMode("meeting");
    updateMeetingDraft({ startsAt, endsAt });
    requestAnimationFrame(() => meetingStartInput.current?.focus());
  }

  function setCell(index: number, value: boolean) {
    setSelected((current) => {
      const next = new Set(current);
      if (value) next.add(index); else next.delete(index);
      return next;
    });
    setSaveState("idle");
    setMessage("");
  }

  function beginSelection(index: number) {
    if (mode === "meeting") {
      drag.current = { mode: "meeting", anchor: index };
      selectMeetingCells(index, index);
      return;
    }
    const value = !selected.has(index);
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
    const intervals = intervalsFromCells(savedWeek, selected);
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
        body: JSON.stringify(meetingDraft),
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
    <main className="mx-auto max-w-[1600px] px-4 py-8 sm:px-6">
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
              onClick={() => changeWeek(addDays(weekStart, -7))}>Previous week</button>
            <button type="button" className="rounded-md border border-slate-300 px-3 py-2 text-sm font-medium enabled:hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
              disabled={saving}
              onClick={() => changeWeek(currentMonday())}>This week</button>
            <button type="button" className="rounded-md border border-slate-300 px-3 py-2 text-sm font-medium enabled:hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
              disabled={saving}
              onClick={() => changeWeek(addDays(weekStart, 7))}>Next week</button>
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
                    Starts
                    <input ref={meetingStartInput} type="datetime-local" required step={CELL_MINUTES * 60}
                      min={`${weekStart}T00:00`} max={`${dates[DAYS_PER_WEEK - 1]}T23:30`}
                      value={toDateTimeInput(meetingDraft.startsAt)} disabled={saving}
                      className="rounded-md border border-slate-300 bg-white px-2.5 py-2 font-normal"
                      onChange={(event) => updateMeetingDraft({ ...meetingDraft, startsAt: fromDateTimeInput(event.target.value) })} />
                  </label>
                  <label className="grid gap-1 text-sm font-medium">
                    Ends
                    <input type="datetime-local" required step={CELL_MINUTES * 60}
                      value={toDateTimeInput(meetingDraft.endsAt)} disabled={saving}
                      className="rounded-md border border-slate-300 bg-white px-2.5 py-2 font-normal"
                      onChange={(event) => updateMeetingDraft({ ...meetingDraft, endsAt: fromDateTimeInput(event.target.value) })} />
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
                {hasMeetingRange && !validMeetingRange && (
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
          <div className="mt-5 grid items-start gap-5 xl:grid-cols-[280px_minmax(0,1fr)]">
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
              <div className="overflow-x-auto rounded-lg border border-slate-200">
                <div className="grid min-w-[760px] grid-cols-[72px_repeat(7,minmax(96px,1fr))] select-none">
                  <div className="sticky left-0 z-20 border-b border-r border-slate-200 bg-slate-50" />
                  {dates.map((date, index) => (
                    <div key={date} className="border-b border-r border-slate-200 bg-slate-50 px-2 py-3 text-center text-sm font-semibold last:border-r-0">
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
                        const active = selected.has(index);
                        const draftCell = mode === "meeting" && validMeetingRange
                          && draftStart < cellBoundaries[index + 1] && draftEnd > cellBoundaries[index];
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
                        const tone = active
                          ? "bg-blue-600 text-white hover:bg-blue-700"
                          : candidate?.fullAttendance
                            ? "bg-emerald-100 hover:bg-emerald-200"
                            : candidate
                              ? "bg-amber-100 hover:bg-amber-200"
                              : "bg-white hover:bg-blue-50";
                        const ring = candidate?.fullAttendance
                          ? "ring-1 ring-inset ring-emerald-400"
                          : candidate ? "ring-1 ring-inset ring-amber-400" : "";

                        return (
                          <button key={`${date}-${cell}`} type="button"
                            aria-label={`${label}.${active ? " Selected as your availability." : ""}${draftCell ? " Selected for the meeting draft." : ""}${candidateLabel}${teammateLabel}${proposalLabel}`}
                            aria-pressed={mode === "meeting" ? draftCell : active} disabled={saving}
                            className={`relative h-7 border-b border-r border-slate-200 last:border-r-0 focus:z-10 focus:outline-none focus:ring-2 focus:ring-blue-600 ${tone} ${ring}`}
                            onPointerDown={(event) => {
                              if (event.button !== 0) return;
                              event.preventDefault();
                              beginSelection(index);
                            }}
                            onPointerEnter={(event) => continueSelection(index, event.buttons)}
                            onKeyDown={(event) => {
                              if (event.key === " " || event.key === "Enter") {
                                event.preventDefault();
                                if (mode === "meeting") selectMeetingCells(index, index);
                                else setCell(index, !selected.has(index));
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

              {mode === "availability" && (
                <div className="mt-5 flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <p className="font-medium">{selected.size} half-hour blocks selected</p>
                    <p className="text-sm text-slate-600">Saving an empty grid records that you have no availability this week.</p>
                  </div>
                  <div className="flex items-center gap-3">
                    <button type="button" className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium hover:bg-slate-50 disabled:opacity-50"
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
                <p className={`mt-4 rounded-md p-3 text-sm ${saveState === "error" ? "bg-red-50 text-red-800" : "bg-green-50 text-green-800"}`}
                  role={saveState === "error" ? "alert" : "status"}>{message}</p>
              )}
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
