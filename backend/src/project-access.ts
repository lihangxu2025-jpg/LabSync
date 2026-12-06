import { fromNodeHeaders } from "better-auth/node";
import type { Request, RequestHandler, Response } from "express";
import { auth, authBaseURL } from "./auth.js";
import { prisma } from "./db.js";

// Downstream handlers receive verified project and user IDs through Express locals.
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

/** Share session validation between project entry points and routes that also require membership. */
export async function requireSessionUserId(request: Pick<Request, "headers">, response: Response): Promise<string | null> {
  // Prevent caches from storing account-specific project responses.
  response.setHeader("Cache-Control", "no-store");

  // Stop before reading a session when Better Auth is unconfigured.
  if (!auth) {
    response.status(503).json({ error: "Authentication is not configured." });
    return null;
  }

  // Pass the browser's headers to Better Auth for session validation.
  const { response: session, headers } = await auth.api.getSession({
    headers: fromNodeHeaders(request.headers),
    returnHeaders: true,
  });
  // Forward cookie refreshes and clears before returning or continuing.
  for (const cookie of headers.getSetCookie()) response.append("Set-Cookie", cookie);
  if (!session) {
    response.status(401).json({ error: "A valid session is required." });
    return null;
  }

  return session.user.id;
}

/** Accept cookie-authenticated writes from the configured frontend origin. */
export const requireFrontendOrigin: RequestHandler = (request, response, next) => {
  if (request.get("Origin") !== new URL(authBaseURL).origin) {
    response.status(403).json({ error: "A trusted request origin is required." });
    return;
  }
  next();
};

/** Authenticate the request and require membership in the project named in its path. */
export const requireProjectMember: ProjectHandler = async (request, response, next) => {
  const userId = await requireSessionUserId(request, response);
  if (!userId) return;

  // Resolve membership by the URL project ID and the authenticated user's ID.
  const { projectId } = request.params;
  const membership = await findProjectMembership(projectId, userId);

  if (!membership) {
    response.status(403).json({ error: "Project membership is required." });
    return;
  }

  // Share the authorized IDs with the next project handler.
  response.locals.projectAccess = { projectId, userId };
  next();
};

/**
 * Return display identities for members of the project authorized by requireProjectMember.
 */
export const listProjectMembers: ProjectHandler = async (_request, response) => {
  // Scope the query to the authorized project and use user IDs to break name ties.
  const { projectId } = response.locals.projectAccess;
  const members = await prisma.projectMember.findMany({
    where: { projectId },
    orderBy: [{ user: { name: "asc" } }, { userId: "asc" }],
    select: { user: { select: { id: true, name: true } } },
  });

  // Flatten the selected user fields into the member-list response.
  response.json({ members: members.map(({ user }) => ({ userId: user.id, name: user.name })) });
};
