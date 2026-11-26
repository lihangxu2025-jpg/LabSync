import { fromNodeHeaders } from "better-auth/node";
import { auth } from "../auth.js";
import { findProjectMembership, type ProjectHandler } from "../project-access.js";

type CalendarClient = { userId: string; clientId: string };
type Notify = (frame: string, source?: CalendarClient) => void;

const subscriptions = new Map<string, Set<Notify>>();
const heartbeatMs = 20_000;

export function parseCalendarClientId(value: unknown) {
  return typeof value === "string" && /^[0-9a-f]{32}$/.test(value) ? value : undefined;
}

/**
 * Every change uses the calendar.changed event; data.change says what changed so clients can choose what to
 * reread. Meeting changes can span weeks, so they carry no week. Availability belongs to one week.
 * 所有变更都使用 calendar.changed 事件，data.change 说明变更类型，客户端据此决定重新读取哪些数据。
 * 会议可能跨周，因此不带周次；空闲时间属于某一周，因此带上 weekStart。
 */
const meetingChanged = 'event: calendar.changed\ndata: {"change":"meeting"}\n\n';
const availabilityChanged = (weekStart: string) =>
  `event: calendar.changed\ndata: ${JSON.stringify({ change: "availability", weekStart })}\n\n`;

function publish(projectId: string, frame: string, source?: CalendarClient) {
  for (const notify of subscriptions.get(projectId) ?? []) {
    notify(frame, source);
  }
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
export function publishAvailabilityChange(projectId: string, weekStart: string, source?: CalendarClient) {
  publish(projectId, availabilityChanged(weekStart), source);
}

/**
 * Keep a project event stream open as long as its session and membership are valid.
 * 在会话和项目成员资格有效期间维持项目事件流。
 */
export const subscribeToCalendar: ProjectHandler = (request, response) => {
  if (response.destroyed) return;
  const { projectId, userId } = response.locals.projectAccess;
  const clientId = parseCalendarClientId((request.query as { clientId?: unknown }).clientId);
  const subscribers = subscriptions.get(projectId) ?? new Set<Notify>();
  let heartbeat: ReturnType<typeof setTimeout>;
  let closed = false;
  let waitingForDrain = false;
  // Frames held back while writes are paused. Identical frames ask for the same reread, so a Set keeps one each:
  // at most one meeting change and one availability change per week, in first-seen order.
  // 写入暂停期间积压的帧。相同的帧对应同一次重新读取，因此用 Set 去重：
  // 最多保留一条会议变更，以及每周一条空闲变更，并按首次出现的顺序补发。
  const pending = new Set<string>();

  function send(frame: string) {
    if (!closed && !response.destroyed && !response.writableEnded) {
      // Node has accepted this frame. A false return pauses subsequent writes until drain.
      // 当前帧已交给 Node，返回 false 时等 drain 后再继续写入。
      waitingForDrain = !response.write(frame);
    }
  }

  function notify(frame: string, source?: CalendarClient) {
    // The submitting tab uses the save response. Other tabs for the same user still need the event.
    // 提交窗口使用保存响应。同一账号的其他窗口仍需要收到事件。
    if (source?.userId === userId && source.clientId === clientId) return;
    if (waitingForDrain) {
      pending.add(frame);
      return;
    }
    send(frame);
  }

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
