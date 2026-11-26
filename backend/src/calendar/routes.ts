import { Router, json, type ErrorRequestHandler } from "express";
import { authBaseURL } from "../auth.js";
import { requireProjectMember, type ProjectHandler } from "../project-access.js";
import { parseCandidateQuery } from "./candidates.js";
import { parseCalendarEventId, publishAvailabilityChange, publishMeetingChange, subscribeToCalendar } from "./events.js";
import { cancelMeetingSlot, createMeetingSlot, readCalendar, readMeetingCandidates, replaceAvailability } from "./service.js";
import { CalendarInputError, parseAvailability, parseCalendarWeek, parseTimeInterval } from "./time.js";

/**
 * Accept cookie-authenticated writes from the configured frontend origin.
 * 仅允许配置的前端源地址发起使用会话 Cookie 的写请求。
 */
const requireCalendarOrigin: ProjectHandler = (request, response, next) => {
  if (request.get("Origin") !== new URL(authBaseURL).origin) {
    response.status(403).json({ error: "A trusted request origin is required." });
    return;
  }
  next();
};

/**
 * Validate and replace availability for the project member identified by the server.
 * 校验并替换由服务端确认身份的项目成员的空闲区间。
 */
const putAvailability: ProjectHandler = async (request, response) => {
  const { week, intervals } = parseAvailability(request.body);
  const { projectId, userId } = response.locals.projectAccess;
  const saved = await replaceAvailability(projectId, userId, week, intervals);
  if (!saved) {
    response.status(403).json({ error: "Project membership is required." });
    return;
  }
  response.json(saved);
  // The transaction has committed; failed or rolled-back saves throw before this line and send nothing.
  // 事务已提交；失败或回滚的保存会在此之前抛出异常，不发送通知。
  const clientId = parseCalendarEventId(request.get("X-Calendar-Client-Id"));
  const saveId = parseCalendarEventId(request.get("X-Calendar-Save-Id"));
  publishAvailabilityChange(projectId, saved.weekStart, clientId ? { userId, clientId, saveId } : undefined);
};

/**
 * Save a proposed meeting for the authorized project and submitter.
 * 为已授权的项目及提交者保存拟议会议。
 */
const postMeeting: ProjectHandler = async (request, response) => {
  const interval = parseTimeInterval(request.body);
  const { projectId, userId } = response.locals.projectAccess;
  const meeting = await createMeetingSlot(projectId, userId, interval);
  if (!meeting) {
    response.status(403).json({ error: "Project membership is required." });
    return;
  }
  response.status(201).json(meeting);
  publishMeetingChange(projectId);
};

/**
 * Cancel a proposed meeting owned by the authorized project member.
 * 取消当前已授权项目成员提出的会议。
 */
const deleteMeeting: ProjectHandler<{ meetingId: string }> = async (request, response) => {
  const { projectId, userId } = response.locals.projectAccess;
  const result = await cancelMeetingSlot(projectId, userId, request.params.meetingId);
  if (result === "not-found") {
    response.status(404).json({ error: "Proposed meeting not found in this project." });
    return;
  }
  if (result === "forbidden") {
    response.status(403).json({ error: "Only a current project member who proposed the meeting can cancel it." });
    return;
  }
  response.status(204).end();
  if (result === "cancelled") publishMeetingChange(projectId);
};

/**
 * Return the requested week's roster, availability, and overlapping meeting slots.
 * 返回所请求周次的成员、空闲区间和与该周相交的拟议会议。
 */
const getCalendar: ProjectHandler = async (request, response) => {
  const week = parseCalendarWeek((request.query as { weekStart?: unknown }).weekStart);
  const { projectId, userId } = response.locals.projectAccess;
  const calendar = await readCalendar(projectId, userId, week);
  if (!calendar) {
    response.status(403).json({ error: "Project membership is required." });
    return;
  }
  response.json(calendar);
};

/**
 * Return ranked meeting start times for the requested week, duration, and invitees.
 * 按所请求的周次、时长和受邀成员返回排序后的会议候选时间。
 */
const getCandidates: ProjectHandler = async (request, response) => {
  const query = request.query as Record<string, unknown>;
  const week = parseCalendarWeek(query.weekStart);
  const options = parseCandidateQuery(query);
  const { projectId, userId } = response.locals.projectAccess;
  const candidates = await readMeetingCandidates(projectId, userId, week, options);
  if (!candidates) {
    response.status(403).json({ error: "Project membership is required." });
    return;
  }
  if ("invalidInvitees" in candidates) {
    response.status(400).json({
      error: "Every userId must belong to this project.",
      code: "INVALID_INVITEES",
      members: candidates.members,
    });
    return;
  }
  response.json(candidates);
};

/**
 * Return JSON errors and keep database details in the server log.
 * 返回 JSON 错误，并将数据库错误详情留在服务端日志。
 */
const handleCalendarError: ErrorRequestHandler = (error, _request, response, next) => {
  if (response.headersSent) {
    next(error);
    return;
  }
  if (error instanceof CalendarInputError) {
    response.status(400).json({ error: error.message });
    return;
  }
  // Use safe messages for errors raised while Express reads the JSON body.
  // Express 读取 JSON 请求体失败时，返回对应的简洁错误消息。
  switch (error.status) {
    case 400:
      response.status(400).json({ error: "Invalid JSON request body." });
      return;
    case 413:
      response.status(413).json({ error: "Request body is too large." });
      return;
    case 415:
      response.status(415).json({ error: "Unsupported JSON encoding." });
      return;
  }
  console.error("Calendar request failed", error);
  response.status(500).json({ error: "Calendar request failed." });
};

export const calendarRouter = Router();
calendarRouter.get("/:projectId/events", requireProjectMember, subscribeToCalendar);
calendarRouter.get("/:projectId/calendar", requireProjectMember, getCalendar);
calendarRouter.get("/:projectId/calendar/candidates", requireProjectMember, getCandidates);
calendarRouter.put("/:projectId/calendar/availability", requireProjectMember, requireCalendarOrigin, json(), putAvailability);
calendarRouter.post("/:projectId/calendar/meetings", requireProjectMember, requireCalendarOrigin, json(), postMeeting);
calendarRouter.delete("/:projectId/calendar/meetings/:meetingId", requireProjectMember, requireCalendarOrigin, deleteMeeting);
calendarRouter.use(handleCalendarError);
