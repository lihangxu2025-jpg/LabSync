import { toNodeHandler } from "better-auth/node";
import express from "express";
import { auth } from "./auth.js";
import { calendarRouter } from "./calendar/routes.js";
import { prisma } from "./db.js";
import { createExperiment, deleteExperiment, listExperiments } from "./experiments.js";
import { DEMO_PROJECT_SLUG } from "./demo-project.js";
import { listProjectMembers, requireFrontendOrigin, requireProjectMember } from "./project-access.js";
import { createProject, getProject, joinProject, listMyProjects } from "./projects.js";
import { completeResourceUpload, deleteResource, downloadResource, initializeResourceUpload, listResources } from "./resources.js";

// Configure Express after the database module has loaded environment values.
const app = express();
const port = Number(process.env.PORT ?? 4000);

app.disable("x-powered-by");

// Mount Better Auth on the wildcard route before any middleware that consumes request bodies.
if (auth) {
  app.all("/api/auth/*splat", toNodeHandler(auth));
} else {
  // Return a setup error for auth requests while serving the rest of the application.
  app.all("/api/auth/*splat", (_request, response) => {
    response.status(503).json({ error: "Authentication is not configured." });
  });
}

// Prevent caching of project API responses, including JSON parsing errors.
app.use("/api/projects", (_request, response, next) => {
  response.setHeader("Cache-Control", "no-store");
  next();
});

// Parse JSON for project APIs after Better Auth handles its own requests.
const parseProjectJson = express.json({ limit: "64kb" });

// Listing, creating and joining use the session. Project details also require membership.
app.get("/api/projects", listMyProjects);
app.post("/api/projects", requireFrontendOrigin, parseProjectJson, createProject);
app.post("/api/projects/join", requireFrontendOrigin, parseProjectJson, joinProject);
app.get("/api/projects/:projectId", requireProjectMember, getProject);

// Authorize project membership before querying the member list.
app.get("/api/projects/:projectId/members", requireProjectMember, listProjectMembers);
app.get("/api/projects/:projectId/experiments", requireProjectMember, listExperiments);
app.post("/api/projects/:projectId/experiments", requireProjectMember, parseProjectJson, createExperiment);
app.delete("/api/projects/:projectId/experiments/:experimentId", requireProjectMember, deleteExperiment);
app.get("/api/projects/:projectId/resources", requireProjectMember, listResources);
app.post("/api/projects/:projectId/resources/uploads", requireProjectMember, parseProjectJson, initializeResourceUpload);
app.post("/api/projects/:projectId/resources/:resourceId/complete", requireProjectMember, completeResourceUpload);
app.get("/api/projects/:projectId/resources/:resourceId/download", requireProjectMember, downloadResource);
app.delete("/api/projects/:projectId/resources/:resourceId", requireProjectMember, deleteResource);

// Calendar requests use their own JSON parser, after Better Auth's routes.
app.use("/api/projects", calendarRouter);

/**
 * Read public metadata for the seeded project used in setup and integration checks.
 * Return 404 for a missing seed and 503 when the database query fails.
 */
app.get("/api/demo/project", async (_request, response) => {
  // Refreshes should reflect the current row in PostgreSQL.
  response.setHeader("Cache-Control", "no-store");

  try {
    // Query by the shared demo key and select the public response fields explicitly.
    const project = await prisma.project.findUnique({
      where: { slug: DEMO_PROJECT_SLUG },
      select: { id: true, slug: true, name: true, description: true },
    });

    // Tell the caller when migrations have run but the demo row is absent.
    if (!project) {
      response.status(404).json({ error: "Demo project has not been seeded." });
      return;
    }

    response.json({ project });
  } catch (error) {
    // Keep diagnostic details in server logs and send a stable error to the client.
    console.error("Failed to query the demo project", error);
    response.status(503).json({ error: "Database query failed." });
  }
});

// Return JSON for malformed request bodies instead of Express's default HTML.
app.use((
  error: unknown,
  _request: express.Request,
  response: express.Response,
  next: express.NextFunction,
) => {
  if (
    typeof error === "object" &&
    error !== null &&
    "type" in error &&
    error.type === "entity.parse.failed"
  ) {
    response.status(400).json({ error: "Invalid JSON request body." });
    return;
  }

  next(error);
});

// Bind the local API and report readiness after the listening event fires.
export const server = app.listen(port, "127.0.0.1");
server.once("listening", () => {
  // Report the actual bound port when the OS assigns one for tests.
  const address = server.address();
  if (address && typeof address !== "string") {
    console.log(`LabSync API listening at http://127.0.0.1:${address.port}`);
  }
});
