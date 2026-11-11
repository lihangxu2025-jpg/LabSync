import express from "express";
import { prisma } from "./db.js";
import { DEMO_PROJECT_SLUG } from "./demo-project.js";

// Configure Express after the database module has loaded environment values.
const app = express();
const port = Number(process.env.PORT ?? 4000);

app.disable("x-powered-by");

/**
 * Read the seeded project for the frontend connectivity check.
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

// Bind the local API and report readiness after the listening event fires.
const server = app.listen(port, "127.0.0.1");
server.once("listening", () => {
  console.log(`LabSync API listening at http://127.0.0.1:${port}`);
});
