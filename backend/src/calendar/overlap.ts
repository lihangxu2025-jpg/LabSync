import type { TimeInterval } from "./time.js";

// Each input interval belongs to one member. The calendar service supplies one project and week.
// 每条输入区间属于一名成员。周历服务传入同一个项目、同一周的空闲记录。
export type MemberInterval = TimeInterval & { userId: string };
// Each output segment lists the members who are free throughout that entire segment.
// 每条输出片段列出在这整段时间内都有空的成员。
export type OverlapSegment = TimeInterval & { availableUserIds: string[] };

/**
 * Sweep the interval endpoints in time order. Between two consecutive endpoints, no member
 * starts or ends an interval, so the set of available members stays constant throughout that span.
 * 按时间顺序扫描区间端点。两个相邻端点之间没有区间开始或结束，因此整段内有空的成员集合相同。
 *
 * For example, A is free from 10:00 to 11:00, B from 10:30 to 11:30, and C from 11:00 to 12:00.
 * The four spans contain A, A and B, B and C, then C. Each span includes its start and excludes its end.
 * 例如 A 有空 10:00–11:00，B 有空 10:30–11:30，C 有空 11:00–12:00。
 * 四段依次是 A、A 和 B、B 和 C、C。每段左闭右开，结束时刻以该端点处理后的成员集合为准。
 */
export function computeOverlapSegments(intervals: readonly MemberInterval[]): OverlapSegment[] {
  // The outer map is keyed by epoch milliseconds. The inner map stores the net change per member at that instant.
  // 外层按时间戳毫秒值索引，内层记录每位成员在该时刻的区间数量净变化。
  // A start adds one and an end subtracts one. An end and a start for the same member at the same time sum to zero.
  // 开始记 +1，结束记 -1。同一成员恰好在同一时刻结束一段并开始另一段时，净变化为 0。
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
  // 即使多条区间在同一时刻开始或结束，该时间点也只出现在 boundaries 中一次。
  const boundaries = [...changesByTime].sort(([left], [right]) => left - right);
  // active stores a coverage count per member. If A has two overlapping intervals, ending one leaves A active.
  // active 保存每位成员的覆盖计数。若 A 有两条相互重叠的区间，其中一条结束后 A 仍有空。
  const active = new Map<string, number>();
  const segments: OverlapSegment[] = [];

  // Stop at the second-to-last boundary because an emitted span needs a following endpoint.
  // 扫描到倒数第二个端点即可，因为生成片段需要下一个端点作为结束时间。
  for (let index = 0; index + 1 < boundaries.length; index++) {
    const [start, changes] = boundaries[index];

    // Apply every change at the current boundary before emitting its following span.
    // At 11:00 in the example, remove A and add C before emitting 11:00–11:30 with B and C.
    // 先应用当前端点的全部变化，再生成后续片段。示例中先在 11:00 移除 A、加入 C，
    // 然后生成由 B 和 C 覆盖的 11:00–11:30。
    for (const [userId, change] of changes) {
      const count = (active.get(userId) ?? 0) + change;
      if (count > 0) active.set(userId, count);
      else active.delete(userId);
    }
    // Omit gaps where nobody is available. If no interval produced a span, the result stays empty.
    // 跳过无人有空的间隙。若没有可输出的片段，结果就是空数组。
    if (active.size === 0) continue;

    // Map keys give one entry per member. Sorting makes the response deterministic and lets us compare IDs by position.
    // Map 的键保证每位成员只出现一次。排序让返回顺序固定，也便于逐个对比成员 ID。
    const availableUserIds = [...active.keys()].sort();
    const endsAt = new Date(boundaries[index + 1][0]);
    const previous = segments.at(-1);

    // Extend the previous span only when it touches this one and both have the same members.
    // Two spans can have the same number of members and still represent different availability, as with A/B and B/C.
    // 只有首尾相接且成员集合完全相同时，才延长上一段。同样是两个人，A、B 和 B、C 代表不同的空闲情况。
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
