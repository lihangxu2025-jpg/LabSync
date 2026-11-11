import "dotenv/config";
import { defineConfig } from "prisma/config";

// Configure the schema and commands used by the backend's Prisma CLI scripts.
export default defineConfig({
  schema: "prisma/schema.prisma",
  // Apply versioned SQL migrations and execute the TypeScript seed explicitly.
  migrations: {
    path: "prisma/migrations",
    seed: "tsx src/seed.ts",
  },
  datasource: {
    // Read the CLI connection from the environment loaded by dotenv above.
    // Allow an unset value during client generation, which runs during builds.
    url: process.env.DATABASE_URL,
  },
});
