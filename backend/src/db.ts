import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/prisma/client.js";

// Backend workspace scripts run from backend/, where dotenv loads the local .env.
// 后端 workspace 脚本在 backend/ 下运行，dotenv 从该目录加载 .env。
const connectionString = process.env.DATABASE_URL;

// Fail during startup with a configuration error if the connection is missing.
// 缺少连接地址时，在启动阶段抛出明确的配置错误。
if (!connectionString) {
  throw new Error("Set DATABASE_URL in backend/.env or in the environment.");
}

/**
 * Shared Prisma client and PostgreSQL connection pool for the current process.
 * 当前进程共用的 Prisma 客户端及 PostgreSQL 连接池。
 */
export const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString }),
});
