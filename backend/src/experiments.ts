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
    publishResourcesChange(projectId);
  } catch (error) {
    console.error("Failed to create experiment", error);
    response.status(503).json({ error: "Failed to create experiment." });
  }
};
