import type { CSSProperties, KeyboardEvent } from "react";
import { useRef, useState } from "react";
import {
  calendarCellsPerDay as CELLS_PER_DAY,
  calendarTimeLabel as timeLabel,
  type CalendarGridRange,
  type TorontoGridCell,
} from "@/lib/toronto-time";
import styles from "./calendar-timeline.module.css";

const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const TICKS = Array.from({ length: 9 }, (_, index) => index * 6);
const COVERAGE_COLORS = ["bg-violet-600/14", "bg-violet-600/24", "bg-violet-600/34", "bg-violet-600/46"];

type TimelineMeeting = { id: string; createdByName: string };
type Teammate = { userId: string; name: string };
type SlotSpan = { start: number; end: number };
type MeetingSegment = SlotSpan & { meetings: readonly TimelineMeeting[] };
type Highlight = CalendarGridRange & { fullAttendance: boolean };

type TimelineProps = {
  dates: string[];
  cells: TorontoGridCell[];
  selected: ReadonlySet<number>;
  selectionMode: "availability" | "meeting";
  draft: CalendarGridRange | null;
  candidate: Highlight | null;
  disabled: boolean;
  selectionDisabled: boolean;
  meetingsByCell: ReadonlyMap<number, readonly TimelineMeeting[]>;
  otherAvailabilityByCell: ReadonlyMap<number, readonly Teammate[]>;
  onBeginSelection: (index: number) => void;
  onContinueSelection: (index: number, buttons: number) => void;
  onActivateSlot: (index: number) => void;
  onEditDay: (day: number, trigger: HTMLButtonElement) => void;
  onOpenMeetings: (meetingIds: string[], trigger: HTMLButtonElement) => void;
};

function getMeetingSegments(first: number, meetingsByCell: TimelineProps["meetingsByCell"]) {
  const segments: MeetingSegment[] = [];
  for (let slot = 0; slot < CELLS_PER_DAY; slot += 1) {
    const meetings = meetingsByCell.get(first + slot);
    if (!meetings?.length) continue;
    const previous = segments.at(-1);
    if (previous?.end === slot && previous.meetings.length === meetings.length
      && previous.meetings.every((meeting, index) => meeting.id === meetings[index].id)) {
      previous.end += 1;
    } else {
      segments.push({ start: slot, end: slot + 1, meetings });
    }
  }
  return segments;
}

function getSlotSpans<T extends string | number>(states: readonly (T | null)[]) {
  const spans: Array<SlotSpan & { state: T }> = [];
  for (const [slot, state] of states.entries()) {
    if (state === null) continue;
    const previous = spans.at(-1);
    if (previous?.end === slot && previous.state === state) {
      previous.end += 1;
    } else {
      spans.push({ start: slot, end: slot + 1, state });
    }
  }
  return spans;
}

function overlaps(ranges: readonly CalendarGridRange[], interval: CalendarGridRange | null) {
  return interval !== null && ranges.some(({ start, end }) => interval.start < end && interval.end > start);
}

export default function CalendarTimeline({
  dates, cells, selected, selectionMode, draft, candidate, disabled, selectionDisabled, meetingsByCell, otherAvailabilityByCell,
  onBeginSelection, onContinueSelection, onActivateSlot, onEditDay, onOpenMeetings,
}: TimelineProps) {
  const [focusedSlot, setFocusedSlot] = useState(0);
  const slots = useRef<Array<HTMLButtonElement | null>>([]);
  const tabStop = cells[focusedSlot]?.editable ? focusedSlot : cells.findIndex(({ editable }) => editable !== null);

  function navigateSlots(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const first = index - index % CELLS_PER_DAY;
    const last = first + CELLS_PER_DAY - 1;
    const targets: Record<string, [number, number, number, number]> = {
      ArrowLeft: [index - 1, -1, first, last],
      ArrowRight: [index + 1, 1, first, last],
      ArrowUp: [index - CELLS_PER_DAY, -CELLS_PER_DAY, 0, cells.length - 1],
      ArrowDown: [index + CELLS_PER_DAY, CELLS_PER_DAY, 0, cells.length - 1],
      Home: [first, 1, first, last],
      End: [last, -1, first, last],
    };
    const target = targets[event.key];
    if (!target) return;
    event.preventDefault();
    const [start, step, min, max] = target;
    for (let next = start; next >= min && next <= max; next += step) {
      if (cells[next].editable) {
        slots.current[next]?.focus();
        return;
      }
    }
  }

  return (
    <div className={styles.week} aria-label="Weekly calendar, Monday through Sunday, 00:00 to 24:00"
      role="group" style={{ "--slots": CELLS_PER_DAY } as CSSProperties}>
      <div className={`${styles.row} border-b border-slate-300 bg-slate-50/80 text-[11px] font-medium text-slate-600 sm:text-xs`}>
        <span className="self-center px-2.5 sm:px-4">Day</span>
        <div className={styles.axis} aria-label="Toronto time">
          {TICKS.map((slot) => (
            <span className={styles.tick} key={slot} style={{ left: `${slot / CELLS_PER_DAY * 100}%` }}>
              {timeLabel(slot)}
            </span>
          ))}
        </div>
      </div>

      {dates.map((date, day) => {
        const first = day * CELLS_PER_DAY;
        const daySlots = cells.slice(first, first + CELLS_PER_DAY).map(({ ranges, editable }, slot) => ({
          editable,
          active: editable !== null && selected.has(editable.start),
          savedReadOnly: ranges.some((range) => range !== editable && selected.has(range.start)),
          inDraft: overlaps(ranges, draft),
          inCandidate: overlaps(ranges, candidate),
          teammates: otherAvailabilityByCell.get(first + slot) ?? [],
        }));
        const [, month, dayOfMonth] = date.split("-");
        const dayLabel = `${DAYS[day]} ${month}/${dayOfMonth}`;
        const meetingSegments = getMeetingSegments(first, meetingsByCell);
        const ownSpans = getSlotSpans(daySlots.map(({ active, savedReadOnly }) =>
          active ? "editable" : savedReadOnly ? "readOnly" : null));
        const coverageSpans = getSlotSpans(daySlots.map(({ teammates }) => teammates.length || null));
        const highlightSpans = getSlotSpans(daySlots.map(({ inDraft, inCandidate }) =>
          inDraft ? "draft" : inCandidate ? "candidate" : null));
        return (
          <div className={`${styles.row} ${styles.day} ${day >= 5 ? "bg-slate-50/75" : ""}`}
            key={date} role="group" aria-label={dayLabel}>
            <button type="button" onClick={(event) => onEditDay(day, event.currentTarget)} disabled={disabled}
              aria-label={`Edit availability for ${dayLabel}`}
              className="min-w-0 px-2.5 text-left leading-tight enabled:hover:bg-blue-50 enabled:hover:text-blue-800 sm:px-4">
              <span className="block text-sm font-semibold">{DAYS[day].slice(0, 3)}</span>
              <span className="block text-xs tabular-nums text-slate-500">{Number(month)}/{Number(dayOfMonth)}</span>
            </button>

            <div className={styles.track}>
              {daySlots.map(({ editable, active, savedReadOnly, inDraft, inCandidate, teammates }, slot) => {
                const index = first + slot;
                const teammateNote = teammates.length
                  ? ` ${teammates.length} ${teammates.length === 1 ? "teammate" : "teammates"} available: ${teammates.map(({ name }) => name).join(", ")}.`
                  : "";
                const clockNote = editable ? "" : " Unavailable for selection during the Toronto clock change.";
                const span = `${timeLabel(slot)}–${timeLabel(slot + 1)}`;
                const label = `${date} ${span}.`
                  + (active ? " Selected as your availability." : "")
                  + (savedReadOnly ? " Saved availability during the clock change." : "")
                  + (inDraft ? " Selected for the meeting draft." : "")
                  + (inCandidate ? " Suggested meeting time." : "")
                  + teammateNote + clockNote;
                return (
                  <button key={slot} type="button"
                    ref={(button) => { slots.current[index] = button; }}
                    style={{ gridColumn: slot + 1, gridRow: 1 }}
                    className={`${styles.slot} focus-visible:outline-2 focus-visible:outline-blue-600 ${editable ? "enabled:hover:bg-slate-100/70" : "bg-slate-200/65"}`}
                    tabIndex={editable && index === tabStop ? 0 : -1}
                    aria-label={label} aria-disabled={!editable || undefined}
                    aria-pressed={selectionMode === "meeting" ? inDraft : active}
                    title={span + teammateNote + clockNote} disabled={selectionDisabled}
                    onFocus={() => setFocusedSlot(index)}
                    onKeyDown={(event) => navigateSlots(event, index)}
                    onPointerDown={(event) => {
                      if (!editable || event.button !== 0 || event.pointerType === "touch") return;
                      event.preventDefault();
                      onBeginSelection(index);
                    }}
                    onPointerEnter={(event) => onContinueSelection(index, event.buttons)}
                    onClick={(event) => {
                      if (!editable) return;
                      if (event.nativeEvent instanceof PointerEvent && event.nativeEvent.pointerType === "touch") {
                        if (selectionMode === "availability") onEditDay(day, event.currentTarget);
                        else onActivateSlot(index);
                      } else if (event.detail === 0) onActivateSlot(index);
                    }} />
                );
              })}

              {ownSpans.map(({ start, end, state }) => (
                <span key={start} aria-hidden="true" style={{ gridColumn: `${start + 1} / ${end + 1}` }}
                  className={`${styles.availabilityBlock} ${styles.ownBlock} ${state === "editable"
                    ? "bg-blue-300/85 text-blue-500/75" : "bg-blue-200/70 text-blue-400/60"}`} />
              ))}

              {coverageSpans.map(({ start, end, state: count }) => (
                <span key={start} aria-hidden="true" style={{ gridColumn: `${start + 1} / ${end + 1}` }}
                  className={`${styles.availabilityBlock} ${styles.coverageBlock} z-1 ${COVERAGE_COLORS[Math.min(count, COVERAGE_COLORS.length) - 1]}`}>
                  <span className={`${styles.coverageCount} text-xs font-semibold tabular-nums text-violet-950`}>{count}</span>
                </span>
              ))}

              {highlightSpans.map(({ start, end, state }) => (
                <span key={start} aria-hidden="true" style={{ gridColumn: `${start + 1} / ${end + 1}` }}
                  className={`${styles.availabilityBlock} ${styles.highlightBlock} z-3 border-2 ${state === "draft"
                    ? "border-indigo-600 bg-indigo-200/25"
                    : candidate?.fullAttendance ? "border-emerald-600 bg-emerald-200/35" : "border-amber-600 bg-amber-200/35"}`} />
              ))}

              {meetingSegments.map(({ start, end, meetings }) => (
                <button key={start} type="button" style={{ gridColumn: `${start + 1} / ${end + 1}` }}
                  className={`${styles.segment} group z-3 focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-rose-700`}
                  aria-label={`${meetings.length === 1 ? "Proposed meeting" : `${meetings.length} proposed meetings`}, ${dayLabel} ${timeLabel(start)}–${timeLabel(end)}`}
                  onClick={(event) => onOpenMeetings(meetings.map(({ id }) => id), event.currentTarget)}
                  disabled={disabled}>
                  <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 h-1 bg-rose-600 group-hover:bg-rose-800" />
                </button>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}
