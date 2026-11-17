import { Router, json, type ErrorRequestHandler } from "express";
import { authBaseURL } from "../auth.js";
import { requireProjectMember, type ProjectHandler } from "../project-access.js";
import { readCalendar, replaceAvailability } from "./service.js";
import { CalendarInputError, parseAvailability, parseCalendarWeek } from "./time.js";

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
calendarRouter.get("/:projectId/calendar", requireProjectMember, getCalendar);
calendarRouter.put("/:projectId/calendar/availability", requireProjectMember, requireCalendarOrigin, json(), putAvailability);
calendarRouter.use(handleCalendarError);
