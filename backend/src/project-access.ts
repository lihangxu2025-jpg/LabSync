import { fromNodeHeaders } from "better-auth/node";
import type { RequestHandler } from "express";
import { auth } from "./auth.js";
import { prisma } from "./db.js";

// Downstream handlers receive verified project and user IDs through Express locals.
// 后续处理函数通过 Express 的 response.locals 取得已校验的项目和用户 ID。
type ProjectPath = { projectId: string };
type ProjectLocals = { projectAccess: { projectId: string; userId: string } };
export type ProjectHandler<ExtraParams extends object = Record<never, never>> =
  RequestHandler<ProjectPath & ExtraParams, unknown, unknown, unknown, ProjectLocals>;

export function findProjectMembership(projectId: string, userId: string) {
  return prisma.projectMember.findUnique({
    where: { projectId_userId: { projectId, userId } },
    select: { userId: true },
  });
}

/**
 * Authenticate the request and require membership in the project named in its path.
 * Return 503 when auth is unavailable, 401 for an invalid session, or 403 for a nonmember.
 * 校验请求会话，并要求当前用户属于路径指定的项目。
 * 认证未配置时返回 503，会话无效时返回 401，缺少项目成员资格时返回 403。
 */
export const requireProjectMember: ProjectHandler = async (request, response, next) => {
  // Prevent caches from storing membership-dependent responses.
  // 禁止缓存依赖成员身份的响应。
  response.setHeader("Cache-Control", "no-store");

  // Stop before reading a session when Better Auth is unconfigured.
  // 未配置 Better Auth 时，在读取会话前结束请求。
  if (!auth) {
    response.status(503).json({ error: "Authentication is not configured." });
    return;
  }

  // Pass the browser's headers to Better Auth for session validation.
  // 将浏览器请求头交给 Better Auth 校验会话。
  const { response: session, headers } = await auth.api.getSession({
    headers: fromNodeHeaders(request.headers),
    returnHeaders: true,
  });
  // Forward cookie refreshes and clears before returning or continuing.
  // 在返回响应或继续处理请求前，把更新或清除 Cookie 的响应头发回浏览器。
  for (const cookie of headers.getSetCookie()) response.append("Set-Cookie", cookie);
  if (!session) {
    response.status(401).json({ error: "A valid session is required." });
    return;
  }

  // Resolve membership by the URL project ID and the authenticated user's ID.
  // 用 URL 中的项目 ID 和会话认证得到的用户 ID 查询成员关系。
  const { projectId } = request.params;
  const userId = session.user.id;
  const membership = await findProjectMembership(projectId, userId);

  if (!membership) {
    response.status(403).json({ error: "Project membership is required." });
    return;
  }

  // Share the authorized IDs with the next project handler.
  // 将通过授权的 ID 交给后续项目处理函数。
  response.locals.projectAccess = { projectId, userId };
  next();
};

/**
 * Return display identities for members of the project authorized by requireProjectMember.
 * 返回 requireProjectMember 已授权项目的成员 ID 和显示名。
 */
export const listProjectMembers: ProjectHandler = async (_request, response) => {
  // Scope the query to the authorized project and use user IDs to break name ties.
  // 仅查询已授权项目，同名成员按用户 ID 排序。
  const { projectId } = response.locals.projectAccess;
  const members = await prisma.projectMember.findMany({
    where: { projectId },
    orderBy: [{ user: { name: "asc" } }, { userId: "asc" }],
    select: { user: { select: { id: true, name: true } } },
  });

  // Flatten the selected user fields into the member-list response.
  // 将查询到的用户字段展开为成员列表的响应格式。
  response.json({ members: members.map(({ user }) => ({ userId: user.id, name: user.name })) });
};
