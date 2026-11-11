import "dotenv/config";
import { defineConfig } from "prisma/config";

// Configure the schema and commands used by the backend's Prisma CLI scripts.
// 配置后端 Prisma CLI 脚本使用的 schema 和执行命令。
export default defineConfig({
  schema: "prisma/schema.prisma",
  // Apply versioned SQL migrations and execute the TypeScript seed explicitly.
  // 从指定目录应用版本化 SQL 迁移，并配置显式执行的 TypeScript seed 命令。
  migrations: {
    path: "prisma/migrations",
    seed: "tsx src/seed.ts",
  },
  datasource: {
    // Read the CLI connection from the environment loaded by dotenv above.
    // Allow an unset value during client generation, which runs during builds.
    // 从上方 dotenv 加载的环境变量读取 CLI 数据库连接地址。
    // 构建时生成客户端可以使用未设置连接地址的配置。
    url: process.env.DATABASE_URL,
  },
});
