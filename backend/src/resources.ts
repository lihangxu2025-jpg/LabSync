import type { RequestHandler } from "express";

import { prisma } from "./db.js";

type ProjectParams = { projectId: string };

type ProjectLocals = {
  projectAccess: { projectId: string; userId: string };
};

type ResourceQuery = {
  experimentId?: string;
  type?: string;
};

type ResourceHandler = RequestHandler<
  ProjectParams,
  unknown,
  unknown,
  ResourceQuery,
  ProjectLocals
>;

/**
 * List available resources belonging to the authenticated user's project.
 * Optionally filter by experiment or resource type.
 */
export const listResources: ResourceHandler = async (request, response) => {
  const { projectId } = response.locals.projectAccess;
  const { experimentId, type } = request.query;

  if (
    (experimentId !== undefined && typeof experimentId !== "string") ||
    (type !== undefined && typeof type !== "string")
  ) {
    response.status(400).json({ error: "Invalid resource filters." });
    return;
  }

  try {
    const resources = await prisma.resource.findMany({
      where: {
        projectId,
        status: "AVAILABLE",
        ...(experimentId ? { experimentId } : {}),
        ...(type ? { type } : {}),
      },
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      select: {
        id: true,
        experimentId: true,
        uploadedBy: true,
        title: true,
        type: true,
        mimeType: true,
        sizeBytes: true,
        createdAt: true,
      },
    });

    response.json({
      resources: resources.map((resource) => ({
        ...resource,
        sizeBytes:
          resource.sizeBytes === null
            ? null
            : resource.sizeBytes.toString(),
      })),
    });
  } catch (error) {
    console.error("Failed to list resources", error);
    response.status(503).json({ error: "Failed to load resources." });
  }
};
