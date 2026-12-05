import type { RequestHandler } from "express";

import { publishResourcesChange } from "./calendar/events.js";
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
    publishResourcesChange(projectId, "experiments");
  } catch (error) {
    console.error("Failed to create experiment", error);
    response.status(503).json({ error: "Failed to create experiment." });
  }
};

type ExperimentParams = ProjectParams & { experimentId: string };
const pendingUploadRetentionMs = 24 * 60 * 60 * 1000;

/**
 * Delete an empty experiment from the authorized project. Any project member may delete one, like creating it.
 * Available files and recent uploads block deletion. Abandoned uploads become detached DELETING tombstones.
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

      // Give uploads time to finish or retry after their presigned URL expires. Lock expired rows
      // first so confirmation cannot publish them while deletion proceeds. The next statement
      // reads a fresh snapshot and sees any confirmation that committed while the lock waited.
      const expiredBefore = new Date(Date.now() - pendingUploadRetentionMs);
      const expiredUploads = await tx.$queryRaw<{ objectKey: string }[]>`
        SELECT "objectKey" FROM "Resource"
        WHERE "experimentId" = ${experimentId} AND "projectId" = ${projectId}
          AND "status" = 'PENDING' AND "createdAt" < ${expiredBefore}
        ORDER BY "id" FOR UPDATE
      `;
      const blocker = await tx.resource.findFirst({
        where: {
          experimentId,
          projectId,
          OR: [
            { status: "AVAILABLE" },
            { status: "PENDING", createdAt: { gte: expiredBefore } },
          ],
        },
        select: { id: true },
      });
      if (blocker) {
        return {
          status: 409,
          error: "This experiment still has files or pending uploads. Delete the files or wait for the uploads to finish or expire.",
        } as const;
      }

      // Only expired uploads and existing tombstones remain attached. Detach both before deleting the experiment.
      await tx.resource.updateMany({
        where: { experimentId, projectId },
        data: { status: "DELETING", experimentId: null },
      });
      await tx.experiment.delete({ where: { id: experimentId } });
      return { status: 204, expiredUploads } as const;
    }, { isolationLevel: "ReadCommitted" });

    if (result.status !== 204) {
      response.status(result.status).json({ error: result.error });
      return;
    }

    // The deleted experiment had no visible files, so only the experiment list needs refreshing.
    publishResourcesChange(projectId, "experiments");
    // The committed tombstones keep the object keys available for cleanup retries after the experiment is gone.
    for (const { objectKey } of result.expiredUploads) {
      try {
        const { deleteResourceObjects } = await import("./storage.js");
        await deleteResourceObjects(objectKey);
      } catch (error) {
        console.error("Failed to clean up expired upload", { objectKey, error });
      }
    }
    response.status(204).end();
  } catch (error) {
    console.error("Failed to delete experiment", error);
    response.status(503).json({ error: "Failed to delete experiment." });
  }
};
