import { prismaAdapter } from "@better-auth/prisma-adapter";
import { betterAuth } from "better-auth";
import { prisma } from "./db.js";

const secret = process.env.BETTER_AUTH_SECRET;
// Use the browser-facing origin because Next.js forwards the auth requests to Express.
export const authBaseURL = process.env.BETTER_AUTH_URL ?? "http://localhost:3000";

/**
 * Share one Better Auth instance between the auth routes and project authorization.
 * With no configured secret, the demo route stays available and auth routes return 503.
 */
export const auth = secret
  ? betterAuth({
      baseURL: authBaseURL,
      secret,
      // Store users, accounts, and sessions through the existing Prisma client.
      database: prismaAdapter(prisma, { provider: "postgresql" }),
      // Enable the email and password registration and sign-in endpoints.
      emailAndPassword: { enabled: true },
    })
  : null;
