import type { RequestHandler } from "express";

import { prisma } from "./db.js";

type ProjectParams = { projectId: string };

type ProjectLocals = {
  projectAccess: { projectId: string; userId: string };
};

type ExperimentHandler = RequestHandler<
  ProjectParams,
  unknown,
  unknown,
  unknown,
  ProjectLocals
>;

/**
 * List experiments belonging to the authorized project.
 */
export const listExperiments: ExperimentHandler = async (_request, response) => {
  const { projectId } = response.locals.projectAccess;

  try {
    const experiments = await prisma.experiment.findMany({
      where: { projectId },
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      select: {
        id: true,
        name: true,
        description: true,
        createdAt: true,
      },
    });

    response.json({ experiments });
  } catch (error) {
    console.error("Failed to list experiments", error);
    response.status(503).json({ error: "Failed to load experiments." });
  }
};

/**
 * Create an experiment inside the authorized project.
 */
export const createExperiment: ExperimentHandler = async (request, response) => {
  const { projectId } = response.locals.projectAccess;
  const body: unknown = request.body;

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    response.status(400).json({ error: "A JSON object is required." });
    return;
  }

  const data = body as Record<string, unknown>;
  const { name, description } = data;

  if (
    typeof name !== "string" ||
    !name.trim() ||
    name.trim().length > 200 ||
    (description !== undefined &&
      description !== null &&
      (typeof description !== "string" || description.length > 2000))
  ) {
    response.status(400).json({ error: "Invalid experiment details." });
    return;
  }

  try {
    const experiment = await prisma.experiment.create({
      data: {
        projectId,
        name: name.trim(),
        description:
          typeof description === "string" ? description.trim() || null : null,
      },
      select: {
        id: true,
        name: true,
        description: true,
        createdAt: true,
      },
    });

    response.status(201).json({ experiment });
  } catch (error) {
    console.error("Failed to create experiment", error);
    response.status(503).json({ error: "Failed to create experiment." });
  }
};

type ExperimentParams = ProjectParams & { experimentId: string };

/**
 * Delete an empty experiment from the authorized project. Any project member may delete one, like creating it.
 * An experiment that still groups files is refused with 409, because only each file's uploader may delete it.
 * Rows left as DELETING tombstones by file deletion no longer count as files; they are detached first.
 */
export const deleteExperiment: RequestHandler<
  ExperimentParams,
  unknown,
  unknown,
  unknown,
  ProjectLocals
> = async (request, response) => {
  const { projectId } = response.locals.projectAccess;
  const { experimentId } = request.params;

  try {
    const result = await prisma.$transaction(async (tx) => {
      // Lock the experiment so an upload that is attaching a file to it either commits first and is
      // counted below, or waits and then fails its foreign-key check after the experiment is gone.
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "Experiment"
        WHERE "id" = ${experimentId} AND "projectId" = ${projectId}
        FOR UPDATE
      `;
      if (rows.length === 0) return { status: 404, error: "Experiment not found." } as const;

      const files = await tx.resource.count({
        where: { experimentId, projectId, status: { not: "DELETING" } },
      });
      if (files > 0) {
        return {
          status: 409,
          error: "This experiment still has files. Delete them before deleting the experiment.",
        } as const;
      }

      await tx.resource.updateMany({
        where: { experimentId, projectId, status: "DELETING" },
        data: { experimentId: null },
      });
      await tx.experiment.delete({ where: { id: experimentId } });
      return { status: 204 } as const;
    });

    if (result.status !== 204) {
      response.status(result.status).json({ error: result.error });
      return;
    }
    response.status(204).end();
  } catch (error) {
    console.error("Failed to delete experiment", error);
    response.status(503).json({ error: "Failed to delete experiment." });
  }
};
