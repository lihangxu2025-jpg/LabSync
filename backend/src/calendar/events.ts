import { fromNodeHeaders } from "better-auth/node";
import type { Response } from "express";
import { auth } from "../auth.js";
import { findProjectMembership, type ProjectHandler } from "../project-access.js";

const subscriptions = new Map<string, Set<Response>>();
const heartbeatMs = 20_000;
const meetingChanged = 'event: calendar.changed\ndata: {"change":"meeting"}\n\n';

function send(response: Response, frame: string) {
  if (!response.destroyed && !response.writableEnded && !response.write(frame)) {
    response.destroy();
  }
}

/**
 * Broadcast after a meeting creation or cancellation commits.
 * 会议新建或取消提交到数据库后广播给同组成员。
 */
export function publishMeetingChange(projectId: string) {
  for (const response of subscriptions.get(projectId) ?? []) {
    send(response, meetingChanged);
  }
}

/**
 * Keep a project event stream open as long as its session and membership are valid.
 * 在会话和项目成员资格有效期间维持项目事件流。
 */
export const subscribeToCalendar: ProjectHandler = (request, response) => {
  if (response.destroyed) return;
  const { projectId, userId } = response.locals.projectAccess;
  const subscribers = subscriptions.get(projectId) ?? new Set<Response>();
  subscribers.add(response);
  subscriptions.set(projectId, subscribers);

  let heartbeat: ReturnType<typeof setTimeout>;
  let closed = false;
  response.once("close", () => {
    closed = true;
    clearTimeout(heartbeat);
    subscribers.delete(response);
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
      send(response, ": heartbeat\n\n");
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
  send(response, ": connected\n\n");
};
