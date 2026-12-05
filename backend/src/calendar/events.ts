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
 */
const meetingChanged = 'event: calendar.changed\ndata: {"change":"meeting"}\n\n';
const resourcesChanged = (change: "experiments" | "resources") =>
  `event: resources.changed\ndata: ${JSON.stringify({ change })}\n\n`;
const availabilityChanged = (weekStart: string, saveId?: string) =>
  `event: calendar.changed\ndata: ${JSON.stringify({ change: "availability", weekStart, saveId })}\n\n`;

function publish(projectId: string, frame: string, source?: Parameters<Notify>[1]) {
  for (const notify of subscriptions.get(projectId) ?? []) {
    notify(frame, source);
  }
}

/** Identify the affected list after a write commits. Clients fetch its contents through the authorized read. */
export function publishResourcesChange(projectId: string, change: "experiments" | "resources") {
  publish(projectId, resourcesChanged(change));
}

/**
 * Broadcast after a meeting creation or cancellation commits.
 */
export function publishMeetingChange(projectId: string) {
  publish(projectId, meetingChanged);
}

/**
 * Broadcast after a member's availability for one week commits. Callers publish only after a successful write.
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
  // one change per resource list, one meeting change, and one availability change per week, in first-seen order.
  const pending = new Set<string>();

  function send(frame: string) {
    if (!closed && !response.destroyed && !response.writableEnded) {
      // Node has accepted this frame. A false return pauses subsequent writes until drain.
      waitingForDrain = !response.write(frame);
    }
  }

  const notify: Notify = (frame, source) => {
    const fromThisTab = source?.userId === userId && source.clientId === clientId;
    // Older clients only accept untagged writes from other tabs. A client with a save ID decides if
    // it still needs a reread, even when the write's HTTP response was lost.
    if (fromThisTab && !source.ownFrame) return;
    if (waitingForDrain) {
      // A queued invalidation stays untagged so repeated saves can coalesce by week.
      pending.add(frame);
      return;
    }
    send(fromThisTab ? source.ownFrame ?? frame : frame);
  };

  function resumeWrites() {
    waitingForDrain = false;
    // Flush the changes accumulated while paused, stopping again if Node asks to wait.
    // The earlier frame was already handed to Node.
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
