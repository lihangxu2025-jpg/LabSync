import { randomUUID } from "node:crypto";
import type { RequestHandler } from "express";
import { prisma } from "./db.js";
import { requireSessionUserId, type ProjectHandler } from "./project-access.js";

// List, create and join return the same summary. The detail route adds the invite code after checking membership.
const projectSummary = { id: true, name: true, description: true } as const;
const inviteCodeFormat = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export const listMyProjects: RequestHandler = async (request, response) => {
  const userId = await requireSessionUserId(request, response);
  if (!userId) return;

  const projects = await prisma.project.findMany({
    where: { members: { some: { userId } } },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    select: projectSummary,
  });
  response.json({ projects });
};

export const createProject: RequestHandler = async (request, response) => {
  const userId = await requireSessionUserId(request, response);
  if (!userId) return;

  const { name, description = "" } = request.body ?? {};
  const projectName = typeof name === "string" ? name.trim() : "";
  if (!projectName || projectName.length > 100) {
    response.status(400).json({ error: "Enter a project name between 1 and 100 characters." });
    return;
  }
  if (typeof description !== "string" || description.trim().length > 500) {
    response.status(400).json({ error: "Use at most 500 characters for the description." });
    return;
  }

  // The nested write commits the project and its creator's membership in one transaction.
  const project = await prisma.project.create({
    data: {
      slug: `project-${randomUUID()}`,
      name: projectName,
      description: description.trim(),
      members: { create: { userId } },
    },
    select: projectSummary,
  });
  response.status(201).json({ project });
};

export const joinProject: RequestHandler = async (request, response) => {
  const userId = await requireSessionUserId(request, response);
  if (!userId) return;

  const code = request.body?.inviteCode;
  const inviteCode = typeof code === "string" ? code.trim() : "";
  // Validate the format before querying PostgreSQL's UUID column so malformed codes get a form error.
  if (!inviteCodeFormat.test(inviteCode)) {
    response.status(400).json({ error: "Enter the full invite code shared by a project member." });
    return;
  }

  const project = await prisma.project.findUnique({
    where: { inviteCode },
    select: projectSummary,
  });
  if (!project) {
    response.status(404).json({ error: "This invite code does not match a project. Check the code and try again." });
    return;
  }

  // A retry or simultaneous join for the same user reuses the existing membership.
  await prisma.projectMember.createMany({ data: { projectId: project.id, userId }, skipDuplicates: true });
  response.json({ project });
};

export const getProject: ProjectHandler = async (_request, response) => {
  const { projectId } = response.locals.projectAccess;
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { ...projectSummary, inviteCode: true },
  });
  if (!project) {
    response.status(404).json({ error: "Project not found." });
    return;
  }
  response.json({ project });
};
