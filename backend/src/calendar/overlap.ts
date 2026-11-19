import type { TimeInterval } from "./time.js";

type MemberInterval = TimeInterval & { userId: string };
type OverlapSegment = TimeInterval & { availableUserIds: string[] };

/**
 * Split availability at interval boundaries and report the members covering each span.
 * 按区间端点切分空闲时间，并列出覆盖每个片段的成员。
 */
export function computeOverlapSegments(intervals: readonly MemberInterval[]): OverlapSegment[] {
  // Combine all changes at each instant so shared endpoints follow half-open bounds.
  // 合并同一时刻的变化，按左闭右开的规则处理相接区间。
  const changesByTime = new Map<number, Map<string, number>>();
  for (const { userId, startsAt, endsAt } of intervals) {
    const events = [[startsAt.getTime(), 1], [endsAt.getTime(), -1]];
    for (const [time, change] of events) {
      const changes = changesByTime.get(time) ?? new Map<string, number>();
      changes.set(userId, (changes.get(userId) ?? 0) + change);
      changesByTime.set(time, changes);
    }
  }

  // Counts keep a member active until all of their overlapping intervals have ended.
  // 用计数跟踪同一成员的重叠区间，所有区间结束后才移除该成员。
  const boundaries = [...changesByTime].sort(([left], [right]) => left - right);
  const active = new Map<string, number>();
  const segments: OverlapSegment[] = [];
  for (let index = 0; index + 1 < boundaries.length; index++) {
    const [start, changes] = boundaries[index];
    for (const [userId, change] of changes) {
      const count = (active.get(userId) ?? 0) + change;
      if (count > 0) active.set(userId, count);
      else active.delete(userId);
    }
    if (active.size === 0) continue;

    // Merge only contiguous spans with exactly the same sorted member IDs.
    // 仅合并首尾相接且排序后的成员 ID 完全相同的片段。
    const availableUserIds = [...active.keys()].sort();
    const endsAt = new Date(boundaries[index + 1][0]);
    const previous = segments.at(-1);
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
