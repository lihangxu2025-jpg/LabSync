"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

const TIME_ZONE = "America/Toronto";
const CELLS_PER_DAY = 48;
const DAYS_PER_WEEK = 7;
const CELL_MINUTES = 30;
const WEEK_CELLS = CELLS_PER_DAY * DAYS_PER_WEEK;

type CalendarMember = {
  userId: string;
  name: string;
  hasSubmitted: boolean;
};

type CalendarInterval = {
  userId: string;
  startsAt: string;
  endsAt: string;
};

type CalendarResponse = {
  projectId: string;
  weekStart: string;
  timeZone: string;
  members: CalendarMember[];
  availability: CalendarInterval[];
};

type SessionResponse = {
  user?: { id?: string };
};

type LoadState = "loading" | "ready" | "error";
type SaveState = "idle" | "saving" | "saved" | "error";

const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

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
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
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
  const part = new Intl.DateTimeFormat("en-US", {
    timeZone: TIME_ZONE,
    timeZoneName: "longOffset",
  })
    .formatToParts(instant)
    .find((entry) => entry.type === "timeZoneName")?.value;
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

export default function AvailabilityEditor({ projectId }: { projectId: string }) {
  const [weekStart, setWeekStart] = useState(currentMonday);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [members, setMembers] = useState<CalendarMember[]>([]);
  const [loadState, setLoadState] = useState<LoadState>("loading");
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [message, setMessage] = useState("");
  const dragValue = useRef<boolean | null>(null);

  const dates = useMemo(
    () => Array.from({ length: DAYS_PER_WEEK }, (_, index) => addDays(weekStart, index)),
    [weekStart],
  );

  const loadCalendar = useCallback(
    async (signal?: AbortSignal) => {
      setLoadState("loading");
      setSaveState("idle");
      setMessage("");

      try {
        const [sessionResponse, calendarResponse] = await Promise.all([
          fetch("/api/auth/get-session", { cache: "no-store", signal }),
          fetch(`/api/projects/${encodeURIComponent(projectId)}/calendar?weekStart=${weekStart}`, {
            cache: "no-store",
            signal,
          }),
        ]);

        if (!sessionResponse.ok) {
          throw new Error(responseMessage(sessionResponse.status, "Could not read your session."));
        }
        if (!calendarResponse.ok) {
          throw new Error(responseMessage(calendarResponse.status, "Could not load this week's calendar."));
        }

        const session = (await sessionResponse.json()) as SessionResponse | null;
        const calendar = (await calendarResponse.json()) as CalendarResponse;
        const userId = session?.user?.id;
        if (!userId) throw new Error("Please sign in before editing availability.");
        if (calendar.timeZone !== TIME_ZONE) throw new Error(`Unsupported calendar time zone: ${calendar.timeZone}`);

        const ownIntervals = calendar.availability.filter((interval) => interval.userId === userId);
        setMembers(calendar.members);
        setSelected(cellsFromIntervals(weekStart, ownIntervals));
        setLoadState("ready");
      } catch (error) {
        if (signal?.aborted) return;
        setLoadState("error");
        setMessage(error instanceof Error ? error.message : "Could not load availability.");
      }
    },
    [projectId, weekStart],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadCalendar(controller.signal);
    return () => controller.abort();
  }, [loadCalendar]);

  useEffect(() => {
    const stopDragging = () => {
      dragValue.current = null;
    };
    window.addEventListener("pointerup", stopDragging);
    window.addEventListener("pointercancel", stopDragging);
    return () => {
      window.removeEventListener("pointerup", stopDragging);
      window.removeEventListener("pointercancel", stopDragging);
    };
  }, []);

  function setCell(index: number, value: boolean) {
    setSelected((current) => {
      const next = new Set(current);
      if (value) next.add(index);
      else next.delete(index);
      return next;
    });
    setSaveState("idle");
    setMessage("");
  }

  function beginSelection(index: number) {
    const value = !selected.has(index);
    dragValue.current = value;
    setCell(index, value);
  }

  function continueSelection(index: number, buttons: number) {
    if (buttons === 1 && dragValue.current !== null) setCell(index, dragValue.current);
  }

  async function saveAvailability() {
    setSaveState("saving");
    setMessage("");

    try {
      const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}/calendar/availability`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ weekStart, intervals: intervalsFromCells(weekStart, selected) }),
      });
      const payload = (await response.json().catch(() => null)) as { error?: string } | null;
      if (!response.ok) {
        throw new Error(responseMessage(response.status, payload?.error ?? "Could not save availability."));
      }

      setSaveState("saved");
      setMessage(selected.size === 0 ? "Saved: no availability this week." : "Availability saved.");
      await loadCalendar();
      setSaveState("saved");
      setMessage(selected.size === 0 ? "Saved: no availability this week." : "Availability saved.");
    } catch (error) {
      setSaveState("error");
      setMessage(error instanceof Error ? error.message : "Could not save availability.");
    }
  }

  const submittedCount = members.filter((member) => member.hasSubmitted).length;

  return (
    <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm font-medium text-blue-700">LabSync calendar</p>
          <h1 className="mt-1 text-3xl font-semibold tracking-tight">My weekly availability</h1>
          <p className="mt-2 max-w-2xl text-sm text-slate-600">
            Select every 30-minute block when you are free. Drag across blocks on desktop or tap individual blocks on mobile.
          </p>
        </div>
        <div className="text-right text-sm text-slate-600">
          <p>America/Toronto</p>
          {loadState === "ready" && <p>{submittedCount} of {members.length} members submitted</p>}
        </div>
      </div>

      <section className="mt-6 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              className="rounded-md border border-slate-300 px-3 py-2 text-sm font-medium hover:bg-slate-50"
              onClick={() => setWeekStart((current) => addDays(current, -7))}
            >
              Previous week
            </button>
            <button
              type="button"
              className="rounded-md border border-slate-300 px-3 py-2 text-sm font-medium hover:bg-slate-50"
              onClick={() => setWeekStart(currentMonday())}
            >
              This week
            </button>
            <button
              type="button"
              className="rounded-md border border-slate-300 px-3 py-2 text-sm font-medium hover:bg-slate-50"
              onClick={() => setWeekStart((current) => addDays(current, 7))}
            >
              Next week
            </button>
          </div>
          <p className="font-medium">Week of {weekStart}</p>
        </div>

        {loadState === "loading" && <p className="mt-8 text-center text-slate-600">Loading availability…</p>}
        {loadState === "error" && (
          <div className="mt-6 rounded-lg border border-red-200 bg-red-50 p-4 text-red-800" role="alert">
            <p>{message}</p>
            <button type="button" className="mt-2 font-medium underline" onClick={() => void loadCalendar()}>
              Try again
            </button>
          </div>
        )}

        {loadState === "ready" && (
          <div className="mt-5 overflow-x-auto rounded-lg border border-slate-200">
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
                    const label = `${date} ${timeLabel(cell)}–${timeLabel(cell + 1)}`;
                    return (
                      <button
                        key={`${date}-${cell}`}
                        type="button"
                        aria-label={label}
                        aria-pressed={active}
                        disabled={saveState === "saving"}
                        className={`h-7 border-b border-r border-slate-200 last:border-r-0 focus:z-10 focus:outline-none focus:ring-2 focus:ring-blue-600 ${
                          active ? "bg-blue-600 hover:bg-blue-700" : "bg-white hover:bg-blue-100"
                        }`}
                        onPointerDown={(event) => {
                          event.preventDefault();
                          beginSelection(index);
                        }}
                        onPointerEnter={(event) => continueSelection(index, event.buttons)}
                        onKeyDown={(event) => {
                          if (event.key === " " || event.key === "Enter") {
                            event.preventDefault();
                            setCell(index, !selected.has(index));
                          }
                        }}
                      />
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
        )}

        {loadState === "ready" && (
          <div className="mt-5 flex flex-wrap items-center justify-between gap-4">
            <div>
              <p className="font-medium">{selected.size} half-hour blocks selected</p>
              <p className="text-sm text-slate-600">Saving an empty grid records that you have no availability this week.</p>
            </div>
            <div className="flex items-center gap-3">
              <button
                type="button"
                className="rounded-md border border-slate-300 px-4 py-2 text-sm font-medium hover:bg-slate-50 disabled:opacity-50"
                disabled={saveState === "saving" || selected.size === 0}
                onClick={() => {
                  setSelected(new Set());
                  setSaveState("idle");
                  setMessage("");
                }}
              >
                Clear all
              </button>
              <button
                type="button"
                className="rounded-md bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-60"
                disabled={saveState === "saving"}
                onClick={() => void saveAvailability()}
              >
                {saveState === "saving" ? "Saving…" : "Save availability"}
              </button>
            </div>
          </div>
        )}

        {message && loadState === "ready" && (
          <p
            className={`mt-4 rounded-md p-3 text-sm ${saveState === "error" ? "bg-red-50 text-red-800" : "bg-green-50 text-green-800"}`}
            role={saveState === "error" ? "alert" : "status"}
          >
            {message}
          </p>
        )}
      </section>
    </main>
  );
}
