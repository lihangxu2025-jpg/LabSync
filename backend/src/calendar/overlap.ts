import type { TimeInterval } from "./time.js";

// Each input interval belongs to one member. The calendar service supplies one project and week.
export type MemberInterval = TimeInterval & { userId: string };
// Each output segment lists the members who are free throughout that entire segment.
export type OverlapSegment = TimeInterval & { availableUserIds: string[] };

/**
 * Sweep the interval endpoints in time order. Between two consecutive endpoints, no member
 * starts or ends an interval, so the set of available members stays constant throughout that span.
 *
 * For example, A is free from 10:00 to 11:00, B from 10:30 to 11:30, and C from 11:00 to 12:00.
 * The four spans contain A, A and B, B and C, then C. Each span includes its start and excludes its end.
 */
export function computeOverlapSegments(intervals: readonly MemberInterval[]): OverlapSegment[] {
  // The outer map is keyed by epoch milliseconds. The inner map stores the net change per member at that instant.
  // A start adds one and an end subtracts one. An end and a start for the same member at the same time sum to zero.
  const changesByTime = new Map<number, Map<string, number>>();
  for (const { userId, startsAt, endsAt } of intervals) {
    const events = [[startsAt.getTime(), 1], [endsAt.getTime(), -1]];
    for (const [time, change] of events) {
      const changes = changesByTime.get(time) ?? new Map<string, number>();
      changes.set(userId, (changes.get(userId) ?? 0) + change);
      changesByTime.set(time, changes);
    }
  }

  // Each timestamp appears once in boundaries, even when several intervals start or end there.
  const boundaries = [...changesByTime].sort(([left], [right]) => left - right);
  // active stores a coverage count per member. If A has two overlapping intervals, ending one leaves A active.
  const active = new Map<string, number>();
  const segments: OverlapSegment[] = [];

  // Stop at the second-to-last boundary because an emitted span needs a following endpoint.
  for (let index = 0; index + 1 < boundaries.length; index++) {
    const [start, changes] = boundaries[index];

    // Apply every change at the current boundary before emitting its following span.
    // At 11:00 in the example, remove A and add C before emitting 11:00–11:30 with B and C.
    for (const [userId, change] of changes) {
      const count = (active.get(userId) ?? 0) + change;
      if (count > 0) active.set(userId, count);
      else active.delete(userId);
    }
    // Omit gaps where nobody is available. If no interval produced a span, the result stays empty.
    if (active.size === 0) continue;

    // Map keys give one entry per member. Sorting makes the response deterministic and lets us compare IDs by position.
    const availableUserIds = [...active.keys()].sort();
    const endsAt = new Date(boundaries[index + 1][0]);
    const previous = segments.at(-1);

    // Extend the previous span only when it touches this one and both have the same members.
    // Two spans can have the same number of members and still represent different availability, as with A/B and B/C.
    if (previous?.endsAt.getTime() === start &&
        previous.availableUserIds.length === availableUserIds.length &&
        previous.availableUserIds.every((id, position) => id === availableUserIds[position])) {
      previous.endsAt = endsAt;
    } else {
      segments.push({ startsAt: new Date(start), endsAt, availableUserIds });
    }
  }
  return segments;
}
