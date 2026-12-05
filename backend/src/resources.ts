import type { RequestHandler } from "express";

import { publishResourcesChange } from "./calendar/events.js";
import { prisma } from "./db.js";

type ProjectParams = { projectId: string; resourceId?: string };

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

/**
 * Validate upload metadata and issue a temporary URL for direct cloud upload.
 */
export const initializeResourceUpload: ResourceHandler = async (request, response) => {
  const { projectId, userId } = response.locals.projectAccess;
  const body: unknown = request.body;

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    response.status(400).json({ error: "A JSON object is required." });
    return;
  }

  const data = body as Record<string, unknown>;
  const { title, type, mimeType, experimentId } = data;

  if (
    typeof title !== "string" ||
    !title.trim() ||
    title.length > 200 ||
    typeof type !== "string" ||
    !type.trim() ||
    type.length > 50 ||
    typeof mimeType !== "string" ||
    !/^[\w.+-]+\/[\w.+-]+$/.test(mimeType) ||
    (experimentId !== undefined &&
      experimentId !== null &&
      (typeof experimentId !== "string" || !experimentId.trim()))
  ) {
    response.status(400).json({ error: "Invalid resource metadata." });
    return;
  }

  try {
    if (typeof experimentId === "string") {
      const experiment = await prisma.experiment.findFirst({
        where: { id: experimentId, projectId },
        select: { id: true },
      });

      if (!experiment) {
        response.status(404).json({ error: "Experiment not found." });
        return;
      }
    }

    const { randomUUID } = await import("node:crypto");
    const { createUploadUrl } = await import("./storage.js");

    const resourceId = randomUUID();
    const objectKey = `projects/${projectId}/resources/${resourceId}`;
    const temporaryKey = `staging/${objectKey}`;
    const uploadUrl = await createUploadUrl(temporaryKey, mimeType);

    const resource = await prisma.resource.create({
      data: {
        id: resourceId,
        projectId,
        experimentId: typeof experimentId === "string" ? experimentId : null,
        uploadedBy: userId,
        title: title.trim(),
        type: type.trim(),
        mimeType,
        objectKey,
        status: "PENDING",
      },
      select: { id: true, status: true },
    });

    response.status(201).json({
      resource,
      uploadUrl,
      expiresIn: 300,
    });
  } catch (error) {
    if (error instanceof Error && error.message === "Cloud storage is not configured.") {
      response.status(503).json({ error: error.message });
      return;
    }

    console.error("Failed to initialize resource upload", error);
    response.status(503).json({ error: "Failed to initialize upload." });
  }
};

/**
 * Confirm an uploaded file exists in cloud storage before making it available.
 */
export const completeResourceUpload: ResourceHandler = async (request, response) => {
  const { projectId, userId } = response.locals.projectAccess;
  const resourceId = request.params.resourceId;

  if (!resourceId) {
    response.status(400).json({ error: "Resource ID is required." });
    return;
  }

  try {
    const result = await prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<
        { id: string; uploadedBy: string; status: string; objectKey: string }[]
      >`
        SELECT "id", "uploadedBy", "status", "objectKey"
        FROM "Resource"
        WHERE "id" = ${resourceId} AND "projectId" = ${projectId}
        FOR UPDATE
      `;

      const resource = rows[0];

      if (!resource) return { status: 404, error: "Resource not found." };
      if (resource.uploadedBy !== userId) {
        return { status: 403, error: "Only the uploader can complete this upload." };
      }
      if (resource.status !== "PENDING") {
        return { status: 409, error: "Resource cannot be confirmed in its current state." };
      }

      const { copyStoredFile } = await import("./storage.js");
      const sizeBytes = await copyStoredFile(
        `staging/${resource.objectKey}`,
        resource.objectKey,
      );

      await tx.resource.update({
        where: { id: resourceId },
        data: { status: "AVAILABLE", sizeBytes },
      });

      return { status: 200, resourceId, sizeBytes };
    }, { timeout: 15000, isolationLevel: "ReadCommitted" });

    if (result.sizeBytes === undefined) {
      response.status(result.status).json({ error: result.error });
      return;
    }

    const sizeBytes = result.sizeBytes;
    const resource = { id: result.resourceId };

    response.json({
      resource: {
        id: resource.id,
        status: "AVAILABLE",
        sizeBytes: sizeBytes.toString(),
      },
    });
    publishResourcesChange(projectId, "resources");
  } catch (error) {
    if (error instanceof Error && error.message === "Cloud storage is not configured.") {
      response.status(503).json({ error: error.message });
      return;
    }

    if (
      error instanceof Error &&
      (error.name === "NotFound" || error.name === "NoSuchKey")
    ) {
      response.status(409).json({ error: "Uploaded file not found in cloud storage." });
      return;
    }

    console.error("Failed to complete resource upload", error);
    response.status(503).json({ error: "Failed to verify uploaded file." });
  }
};

/**
 * Issue a temporary download URL for an available project resource.
 */
export const downloadResource: ResourceHandler = async (request, response) => {
  const { projectId } = response.locals.projectAccess;
  const resourceId = request.params.resourceId;

  if (!resourceId) {
    response.status(400).json({ error: "Resource ID is required." });
    return;
  }

  try {
    const resource = await prisma.resource.findFirst({
      where: { id: resourceId, projectId, status: "AVAILABLE" },
      select: { id: true, objectKey: true, title: true },
    });

    if (!resource) {
      response.status(404).json({ error: "Resource not found." });
      return;
    }

    const { createDownloadUrl } = await import("./storage.js");
    const downloadUrl = await createDownloadUrl(resource.objectKey, resource.title);

    response.json({
      resourceId: resource.id,
      downloadUrl,
      expiresIn: 300,
    });
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === "Cloud storage is not configured."
    ) {
      response.status(503).json({ error: error.message });
      return;
    }

    console.error("Failed to generate resource download URL", error);
    response.status(503).json({ error: "Failed to prepare download." });
  }
};

/**
 * Delete a resource owned by the current user.
 */
export const deleteResource: ResourceHandler = async (request, response) => {
  const { projectId, userId } = response.locals.projectAccess;
  const resourceId = request.params.resourceId;

  if (!resourceId) {
    response.status(400).json({ error: "Resource ID is required." });
    return;
  }

  try {
    // Commit a deletion intent before touching storage. PostgreSQL row updates
    // serialize with the FOR UPDATE lock in upload confirmation.
    const result = await prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<
        { id: string; uploadedBy: string; objectKey: string; status: string }[]
      >`
        SELECT "id", "uploadedBy", "objectKey", "status"
        FROM "Resource"
        WHERE "id" = ${resourceId} AND "projectId" = ${projectId}
        FOR UPDATE
      `;
      const resource = rows[0];
      if (!resource) return { status: 404, error: "Resource not found." };
      if (resource.uploadedBy !== userId) {
        return { status: 403, error: "Only the uploader can delete this resource." };
      }

      const { assertStorageConfigured } = await import("./storage.js");
      assertStorageConfigured();

      if (resource.status !== "DELETING") {
        await tx.resource.update({
          where: { id: resourceId },
          data: { status: "DELETING" },
        });
      }
      return { status: 204, objectKey: resource.objectKey, wasAvailable: resource.status === "AVAILABLE" };
    });

    if (!result.objectKey) {
      response.status(result.status).json({ error: result.error });
      return;
    }

    // The committed DELETING state already hides the file from readers.
    if (result.wasAvailable) publishResourcesChange(projectId, "resources");

    // A failed S3 operation leaves a DELETING row.
    // Retrying DELETE resumes cleanup without exposing missing files to readers.
    const { deleteResourceObjects } = await import("./storage.js");
    await deleteResourceObjects(result.objectKey);
    // Keep the DELETING tombstone after 204. An S3 copy started before
    // the confirmation transaction timed out may write the published key
    // after this request finishes. Scheduled reconciliation will find it.
    response.status(204).end();
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === "Cloud storage is not configured."
    ) {
      response.status(503).json({ error: error.message });
      return;
    }

    console.error("Failed to delete resource", error);
    response.status(503).json({ error: "Failed to delete resource." });
  }
};
