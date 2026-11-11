import express from "express";
import { prisma } from "./db.js";
import { DEMO_PROJECT_SLUG } from "./demo-project.js";

// Configure Express after the database module has loaded environment values.
// 数据库模块加载环境变量后，配置 Express 应用。
const app = express();
const port = Number(process.env.PORT ?? 4000);

app.disable("x-powered-by");

/**
 * Read the seeded project for the frontend connectivity check.
 * Return 404 for a missing seed and 503 when the database query fails.
 * 读取 seed 项目，用于验证前端到数据库的连接流程。
 * 缺少 seed 项目时返回 404，数据库查询失败时返回 503。
 */
app.get("/api/demo/project", async (_request, response) => {
  // Refreshes should reflect the current row in PostgreSQL.
  // 页面刷新时应获取 PostgreSQL 中该记录的当前内容。
  response.setHeader("Cache-Control", "no-store");

  try {
    // Query by the shared demo key and select the public response fields explicitly.
    // 使用共用的示例项目键查询，并显式选择接口返回的字段。
    const project = await prisma.project.findUnique({
      where: { slug: DEMO_PROJECT_SLUG },
      select: { id: true, slug: true, name: true, description: true },
    });

    // Tell the caller when migrations have run but the demo row is absent.
    // 数据表已建立但缺少示例记录时，向调用方返回明确提示。
    if (!project) {
      response.status(404).json({ error: "Demo project has not been seeded." });
      return;
    }

    response.json({ project });
  } catch (error) {
    // Keep diagnostic details in server logs and send a stable error to the client.
    // 将诊断详情写入服务端日志，并向客户端返回统一的错误消息。
    console.error("Failed to query the demo project", error);
    response.status(503).json({ error: "Database query failed." });
  }
});

// Bind the local API and report readiness after the listening event fires.
// 绑定本地 API 地址，在触发 listening 事件后输出就绪信息。
const server = app.listen(port, "127.0.0.1");
server.once("listening", () => {
  console.log(`LabSync API listening at http://127.0.0.1:${port}`);
});
