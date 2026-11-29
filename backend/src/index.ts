import { toNodeHandler } from "better-auth/node";
import express from "express";
import { auth } from "./auth.js";
import { calendarRouter } from "./calendar/routes.js";
import { prisma } from "./db.js";
import { createExperiment, deleteExperiment, listExperiments } from "./experiments.js";
import { DEMO_PROJECT_SLUG } from "./demo-project.js";
import { listProjectMembers, requireProjectMember } from "./project-access.js";
import { completeResourceUpload, deleteResource, downloadResource, initializeResourceUpload, listResources } from "./resources.js";

// Configure Express after the database module has loaded environment values.
// 数据库模块加载环境变量后，配置 Express 应用。
const app = express();
const port = Number(process.env.PORT ?? 4000);

app.disable("x-powered-by");

// Mount Better Auth on the wildcard route before any middleware that consumes request bodies.
// 在读取请求体的中间件之前挂载 Better Auth 通配路由。
if (auth) {
  app.all("/api/auth/*splat", toNodeHandler(auth));
} else {
  // Return a setup error for auth requests while serving the rest of the application.
  // 认证请求返回配置错误，其余应用接口继续提供服务。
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

// Authorize project membership before querying the member list.
// 先验证项目成员资格，再查询成员名单。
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
// 周历接口使用独立的 JSON 解析器，挂载在 Better Auth 路由之后。
app.use("/api/projects", calendarRouter);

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
// 绑定本地 API 地址，在触发 listening 事件后输出就绪信息。
export const server = app.listen(port, "127.0.0.1");
server.once("listening", () => {
  // Report the actual bound port when the OS assigns one for tests.
  // 测试使用系统分配的端口时，输出实际监听端口。
  const address = server.address();
  if (address && typeof address !== "string") {
    console.log(`LabSync API listening at http://127.0.0.1:${address.port}`);
  }
});
