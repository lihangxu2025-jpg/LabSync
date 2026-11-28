import { fromNodeHeaders } from "better-auth/node";
import { auth } from "../auth.js";
import { findProjectMembership, type ProjectHandler } from "../project-access.js";

type CalendarClient = { userId: string; clientId: string };
type AvailabilitySource = CalendarClient & { saveId?: string };
type Notify = (frame: string, source?: CalendarClient & { ownFrame?: string }) => void;

const subscriptions = new Map<string, Set<Notify>>();
const heartbeatMs = 20_000;

export function parseCalendarEventId(value: unknown) {
  return typeof value === "string" && /^[0-9a-f]{32}$/.test(value) ? value : undefined;
}

/**
 * Calendar changes use the calendar.changed event; data.change says what changed so clients can choose what to
 * reread. Meeting changes can span weeks, so they carry no week. Availability belongs to one week.
 * 周历变更使用 calendar.changed 事件，data.change 说明变更类型，客户端据此决定重新读取哪些数据。
 * 会议可能跨周，因此不带周次；空闲时间属于某一周，因此带上 weekStart。
 */
const meetingChanged = 'event: calendar.changed\ndata: {"change":"meeting"}\n\n';
const resourcesChanged = "event: resources.changed\ndata: {}\n\n";
const availabilityChanged = (weekStart: string, saveId?: string) =>
  `event: calendar.changed\ndata: ${JSON.stringify({ change: "availability", weekStart, saveId })}\n\n`;

function publish(projectId: string, frame: string, source?: Parameters<Notify>[1]) {
  for (const notify of subscriptions.get(projectId) ?? []) {
    notify(frame, source);
  }
}

/** Invalidate the resource view after an experiment is created or an upload becomes available. */
export function publishResourcesChange(projectId: string) {
  publish(projectId, resourcesChanged);
}

/**
 * Broadcast after a meeting creation or cancellation commits.
 * 会议新建或取消提交到数据库后广播给同组成员。
 */
export function publishMeetingChange(projectId: string) {
  publish(projectId, meetingChanged);
}

/**
 * Broadcast after a member's availability for one week commits. Callers publish only after a successful write.
 * 某位成员某一周的空闲时间提交到数据库后广播。调用方只在写入成功后发布。
 */
export function publishAvailabilityChange(projectId: string, weekStart: string, source?: AvailabilitySource) {
  const origin = source && {
    userId: source.userId,
    clientId: source.clientId,
    ownFrame: source.saveId ? availabilityChanged(weekStart, source.saveId) : undefined,
  };
  publish(projectId, availabilityChanged(weekStart), origin);
}

/**
 * Keep a project event stream open as long as its session and membership are valid.
 * 在会话和项目成员资格有效期间维持项目事件流。
 */
export const subscribeToCalendar: ProjectHandler = (request, response) => {
  if (response.destroyed) return;
  const { projectId, userId } = response.locals.projectAccess;
  const clientId = parseCalendarEventId((request.query as { clientId?: unknown }).clientId);
  const subscribers = subscriptions.get(projectId) ?? new Set<Notify>();
  let heartbeat: ReturnType<typeof setTimeout>;
  let closed = false;
  let waitingForDrain = false;
  // Frames held back while writes are paused. Identical frames ask for the same reread, so a Set keeps one each:
  // one resource change, one meeting change, and one availability change per week, in first-seen order.
  // 写入暂停期间积压的帧。相同的帧对应同一次重新读取，因此用 Set 去重：
  // 最多保留一条资源变更、一条会议变更，以及每周一条空闲变更，并按首次出现的顺序补发。
  const pending = new Set<string>();

  function send(frame: string) {
    if (!closed && !response.destroyed && !response.writableEnded) {
      // Node has accepted this frame. A false return pauses subsequent writes until drain.
      // 当前帧已交给 Node，返回 false 时等 drain 后再继续写入。
      waitingForDrain = !response.write(frame);
    }
  }

  const notify: Notify = (frame, source) => {
    const fromThisTab = source?.userId === userId && source.clientId === clientId;
    // Older clients only accept untagged writes from other tabs. A client with a save ID decides if
    // it still needs a reread, even when the write's HTTP response was lost.
    // 旧客户端只接收其他窗口发起的变更；携带保存 ID 的客户端在保存响应丢失时仍能按通知补读。
    if (fromThisTab && !source.ownFrame) return;
    if (waitingForDrain) {
      // A queued invalidation stays untagged so repeated saves can coalesce by week.
      // 积压期间按周合并通知，因而不携带单次保存 ID。
      pending.add(frame);
      return;
    }
    send(fromThisTab ? source.ownFrame ?? frame : frame);
  };

  function resumeWrites() {
    waitingForDrain = false;
    // Flush the changes accumulated while paused, stopping again if Node asks to wait.
    // The earlier frame was already handed to Node.
    // 补发暂停期间积累的变更，如果 Node 再次要求等待就暂停。之前的帧已交给 Node。
    for (const frame of pending) {
      pending.delete(frame);
      send(frame);
      if (waitingForDrain) break;
    }
  }

  subscribers.add(notify);
  subscriptions.set(projectId, subscribers);
  response.on("drain", resumeWrites);
  response.once("close", () => {
    closed = true;
    clearTimeout(heartbeat);
    response.off("drain", resumeWrites);
    subscribers.delete(notify);
    if (subscribers.size === 0) subscriptions.delete(projectId);
  });
  response.once("error", () => response.destroy());

  async function keepAlive() {
    try {
      const session = await auth?.api.getSession({
        headers: fromNodeHeaders(request.headers),
        query: { disableRefresh: true, disableCookieCache: true },
      });
      if (closed) return;
      if (session?.user.id !== userId || !(await findProjectMembership(projectId, userId))) {
        response.end();
        return;
      }
      if (closed) return;
      // Session and membership checks run on schedule, even while heartbeat writes are paused.
      // 暂停写心跳期间仍按时检查会话和项目成员资格。
      if (!waitingForDrain) send(": heartbeat\n\n");
      heartbeat = setTimeout(keepAlive, heartbeatMs);
    } catch {
      response.end();
    }
  }

  response.set({
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-store, no-transform",
    "X-Accel-Buffering": "no",
  });
  response.flushHeaders();
  heartbeat = setTimeout(keepAlive, heartbeatMs);
  send(": connected\n\n");
};
