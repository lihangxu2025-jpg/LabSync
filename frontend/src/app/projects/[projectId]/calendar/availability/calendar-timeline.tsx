import type { CSSProperties, KeyboardEvent } from "react";
import { useRef, useState } from "react";
import {
  calendarCellsPerDay as CELLS_PER_DAY,
  calendarTimeLabel as timeLabel,
  calendarTimeZone as TIME_ZONE,
  type CalendarGridRange,
  type TorontoGridCell,
} from "@/lib/toronto-time";
import styles from "./calendar-timeline.module.css";

const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const COVERAGE_COLORS = ["bg-violet-500/12", "bg-violet-500/22", "bg-violet-500/34", "bg-violet-500/46"];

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
  /** First and one-past-last half-hour slot shown for each day. 每天显示的第一个半小时格，以及最后一格的下一格。 */
  visibleSlots: SlotSpan;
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

/**
 * Clip whole-day spans to the visible slots and convert them to 1-based grid columns.
 * 将整天的时段裁剪到可见范围内，并换算为从 1 开始的网格列。
 */
function clipSpans<T extends SlotSpan>(spans: readonly T[], { start: from, end: to }: SlotSpan) {
  return spans.flatMap((span) => {
    const start = Math.max(span.start, from);
    const end = Math.min(span.end, to);
    return start < end ? [{ ...span, start, end, column: `${start - from + 1} / ${end - from + 1}` }] : [];
  });
}

function overlaps(ranges: readonly CalendarGridRange[], interval: CalendarGridRange | null) {
  return interval !== null && ranges.some(({ start, end }) => interval.start < end && interval.end > start);
}

/** Today's date in Toronto as YYYY-MM-DD. 多伦多当天日期（YYYY-MM-DD）。 */
function torontoToday() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" })
    .format(new Date());
}

export default function CalendarTimeline({
  dates, cells, selected, selectionMode, draft, candidate, disabled, selectionDisabled, meetingsByCell, otherAvailabilityByCell,
  visibleSlots, onBeginSelection, onContinueSelection, onActivateSlot, onEditDay, onOpenMeetings,
}: TimelineProps) {
  const [focusedSlot, setFocusedSlot] = useState(0);
  const slots = useRef<Array<HTMLButtonElement | null>>([]);
  const { start: from, end: to } = visibleSlots;
  const visibleCount = to - from;
  const isVisible = (index: number) => index % CELLS_PER_DAY >= from && index % CELLS_PER_DAY < to;
  const tabStop = cells[focusedSlot]?.editable && isVisible(focusedSlot)
    ? focusedSlot
    : cells.findIndex(({ editable }, index) => editable !== null && isVisible(index));
  // Label every hour in the working-hours view and every three hours in the full-day view.
  // 工作时段视图每小时一个刻度，全天视图每三小时一个刻度。
  const tickStep = visibleCount > 32 ? 6 : 2;
  const ticks = Array.from({ length: visibleCount / tickStep }, (_, index) => from + index * tickStep);
  const today = torontoToday();

  function navigateSlots(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const dayStart = index - index % CELLS_PER_DAY;
    const first = dayStart + from;
    const last = dayStart + to - 1;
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
    <div className={styles.week} role="group"
      aria-label={`Weekly calendar, Monday through Sunday, ${timeLabel(from)} to ${timeLabel(to)}`}
      style={{ "--slots": visibleCount } as CSSProperties}>
      <div className={`${styles.row} sticky top-0 z-10 border-b border-slate-200 bg-white text-[11px] text-slate-500`}>
        <span aria-hidden="true" />
        <div className={styles.axis} aria-label="Toronto time">
          {ticks.map((slot) => (
            <span className={styles.tick} key={slot} style={{ left: `${(slot - from) / visibleCount * 100}%` }}>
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
        const isToday = date === today;
        const meetingSegments = clipSpans(getMeetingSegments(first, meetingsByCell), visibleSlots);
        const ownSpans = clipSpans(getSlotSpans(daySlots.map(({ active, savedReadOnly }) =>
          active ? "editable" : savedReadOnly ? "readOnly" : null)), visibleSlots);
        const coverageSpans = clipSpans(getSlotSpans(daySlots.map(({ teammates }) => teammates.length || null)), visibleSlots);
        const highlightSpans = clipSpans(getSlotSpans(daySlots.map(({ inDraft, inCandidate }) =>
          inDraft ? "draft" : inCandidate ? "candidate" : null)), visibleSlots);
        return (
          <div className={`${styles.row} ${styles.day}`} key={date} role="group" aria-label={dayLabel}>
            <button type="button" onClick={(event) => onEditDay(day, event.currentTarget)} disabled={disabled}
              aria-label={`Edit availability for ${dayLabel}`}
              className="min-w-0 px-2.5 text-left leading-tight enabled:hover:bg-blue-50 sm:px-4">
              <span className={`flex items-center gap-1.5 text-sm font-semibold min-[1180px]:leading-4 ${isToday ? "text-blue-600" : "text-slate-900"}`}>
                {DAYS[day].slice(0, 3)}
                {isToday && (
                  <span className="hidden rounded-full bg-blue-600 px-1.5 text-[10px] leading-4 font-medium text-white sm:inline">
                    Today
                  </span>
                )}
              </span>
              <span className={`block text-xs tabular-nums ${isToday ? "text-blue-600" : "text-slate-500"}`}>
                {MONTHS[Number(month) - 1]} {Number(dayOfMonth)}
              </span>
            </button>

            <div className={`${styles.track} ${day >= 5 ? styles.weekend : ""}`}>
              {daySlots.map(({ editable, active, savedReadOnly, inDraft, inCandidate, teammates }, slot) => {
                if (slot < from || slot >= to) return null;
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
                    style={{ gridColumn: slot - from + 1, gridRow: 1 }}
                    className={`${styles.slot} focus-visible:outline-2 focus-visible:outline-blue-600 ${editable ? "enabled:hover:bg-slate-900/5" : "bg-slate-200/65"}`}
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

              {coverageSpans.map(({ start, column, state: count }) => (
                <span key={start} aria-hidden="true" style={{ gridColumn: column }}
                  className={`${styles.availabilityBlock} ${styles.coverageBlock} ${COVERAGE_COLORS[Math.min(count, COVERAGE_COLORS.length) - 1]}`}>
                  <span className={`${styles.coverageCount} text-[11px] font-semibold tabular-nums text-violet-900/70`}>{count}</span>
                </span>
              ))}

              {ownSpans.map(({ start, column, state }) => (
                <span key={start} aria-hidden="true" style={{ gridColumn: column }}
                  className={`${styles.availabilityBlock} ${styles.ownBlock} ${state === "editable"
                    ? "border-blue-600 bg-blue-500/25" : "border-dashed border-blue-400 bg-blue-400/15"}`} />
              ))}

              {highlightSpans.map(({ start, column, state }) => (
                <span key={start} aria-hidden="true" style={{ gridColumn: column }}
                  className={`${styles.availabilityBlock} ${styles.highlightBlock} border-2 ${state === "draft"
                    ? "border-indigo-600 bg-indigo-200/25"
                    : candidate?.fullAttendance ? "border-emerald-600 bg-emerald-200/35" : "border-amber-600 bg-amber-200/35"}`} />
              ))}

              {meetingSegments.map(({ start, end, column, meetings }) => (
                <button key={start} type="button" style={{ gridColumn: column }}
                  className={`${styles.segment} group focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-rose-700`}
                  aria-label={`${meetings.length === 1 ? "Proposed meeting" : `${meetings.length} proposed meetings`}, ${dayLabel} ${timeLabel(start)}–${timeLabel(end)}`}
                  onClick={(event) => onOpenMeetings(meetings.map(({ id }) => id), event.currentTarget)}
                  disabled={disabled}>
                  <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-1 bg-rose-600 group-hover:bg-rose-800" />
                </button>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}
