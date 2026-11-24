import { fromNodeHeaders } from "better-auth/node";
import { auth } from "../auth.js";
import { findProjectMembership, type ProjectHandler } from "../project-access.js";

const subscriptions = new Map<string, Set<() => void>>();
const heartbeatMs = 20_000;
const meetingChanged = 'event: calendar.changed\ndata: {"change":"meeting"}\n\n';

/**
 * Broadcast after a meeting creation or cancellation commits.
 * 会议新建或取消提交到数据库后广播给同组成员。
 */
export function publishMeetingChange(projectId: string) {
  for (const notify of subscriptions.get(projectId) ?? []) {
    notify();
  }
}

/**
 * Keep a project event stream open as long as its session and membership are valid.
 * 在会话和项目成员资格有效期间维持项目事件流。
 */
export const subscribeToCalendar: ProjectHandler = (request, response) => {
  if (response.destroyed) return;
  const { projectId, userId } = response.locals.projectAccess;
  const subscribers = subscriptions.get(projectId) ?? new Set<() => void>();
  let heartbeat: ReturnType<typeof setTimeout>;
  let closed = false;
  let waitingForDrain = false;
  let pendingMeetingChange = false;

  function send(frame: string) {
    if (!closed && !response.destroyed && !response.writableEnded) {
      // Node has accepted this frame. A false return pauses subsequent writes until drain.
      // 当前帧已交给 Node，返回 false 时等 drain 后再继续写入。
      waitingForDrain = !response.write(frame);
    }
  }

  function notify() {
    if (waitingForDrain) {
      // All meeting events invalidate the same calendar snapshot, so keep just one.
      // 会议变更都只通知客户端重读周历，积压时合并为一条。
      pendingMeetingChange = true;
      return;
    }
    send(meetingChanged);
  }

  function resumeWrites() {
    waitingForDrain = false;
    if (pendingMeetingChange) {
      // Flush the change accumulated while paused. The earlier frame was already handed to Node.
      // 补发暂停期间积累的变更。之前的帧已交给 Node。
      pendingMeetingChange = false;
      notify();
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
