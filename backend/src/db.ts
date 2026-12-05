import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/prisma/client.js";

// Backend workspace scripts run from backend/, where dotenv loads the local .env.
const connectionString = process.env.DATABASE_URL;

// Fail during startup with a configuration error if the connection is missing.
if (!connectionString) {
  throw new Error("Set DATABASE_URL in backend/.env or in the environment.");
}

/**
 * Shared Prisma client and PostgreSQL connection pool for the current process.
 */
export const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString }),
});
