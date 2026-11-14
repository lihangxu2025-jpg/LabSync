# 周历后端第一阶段实现与测试

第一阶段已完成数据库基础、Better Auth 登录会话和项目成员授权。一个 `Project` 对应一个排期小组。第二阶段接空闲提交和周历读取，后续阶段再接重叠计算、拟议会议提交、SSE 及周历界面。 [周历规划](availability-calendar-plan.zh-CN.md)

## 会话和项目成员接口

浏览器以同源方式调用 `/api`，由 Next.js 转发给 Express。`POST /api/auth/sign-up/email` 和 `POST /api/auth/sign-in/email` 签发会话 Cookie。手动联调时，在 `backend/.env` 配置本地生成的 `BETTER_AUTH_SECRET`。`BETTER_AUTH_URL` 默认是 `http://localhost:3000`，改动前端访问地址时同步设置。先应用数据库迁移，再注册测试用户并在开发库中添加对应的 `ProjectMember` 记录。 [本地运行说明](../../README.md#project-member-api)

`GET /api/projects/:projectId/members` 用路径中的 `projectId` 和已验证会话中的 `User.id` 查询成员关系。校验成功后，中间件把两项 ID 写入 `response.locals.projectAccess`，供后续周历路由复用。成员接口返回 `members` 数组，每项包含 `userId` 和 `name`，响应设置 `Cache-Control: no-store`。 [项目成员授权](../../backend/src/project-access.ts)

| HTTP 状态 | 含义 |
| --- | --- |
| `200` | 用户属于当前项目，可以读取成员名单。 |
| `401` | 会话缺失、无效或过期。 |
| `403` | 用户已登录，但缺少当前项目的成员关系。 |
| `503` | 后端尚未配置会话认证。 |

## 数据库迁移与数据归属

| 记录 | 归属和约束 |
| --- | --- |
| `ProjectMember` | 使用 `(projectId, userId)` 作主键。同一个用户可加入多个小组。 |
| `AvailabilitySubmission` | 通过复合外键关联具体的项目成员，项目、周次和用户组合唯一。提交存在且有零条区间表示成员明确提交了本周无空闲。 |
| `AvailabilityInterval` | 归属一份周提交，同一提交内的开始时间唯一。 |
| `MeetingSlot` | 归属项目，通过 `createdBy` 关联提交者。拟议时段存在期间，数据库保留其提交者引用。 |

迁移在现有骨架中新增 Better Auth 和周历所需的表。`weekStart` 存为 `DATE`，区间起止存为 `timestamptz`。PostgreSQL 拒绝结束时间等于或早于开始时间的空闲区间和拟议会议。 [Prisma 模型](../../backend/prisma/schema.prisma) · [第一阶段迁移](../../backend/prisma/migrations/20261114000000_add_calendar_foundation/migration.sql)

## 运行集成测试

在仓库根目录启动 PostgreSQL、安装依赖并运行测试。

```sh
docker compose up -d --wait db
npm ci
npm test
```

测试默认连接 Compose 中 `127.0.0.1:5432` 的 `postgres` 维护库。使用其他实例时，在命令环境设置 `TEST_DATABASE_URL`，连接角色需要 `CREATEDB` 权限。沿用 Compose 默认账号、只改端口时，也可以在命令环境设置 `LABSYNC_DB_PORT`。测试会生成自己的会话密钥，为空库安装和已有骨架升级分别创建独立数据库，以临时回环端口启动 Express 和 Next.js，并在结束时清理测试库与临时目录。 [英文运行说明](../../README.md#backend-integration-tests)

自动化验收会验证空库迁移、保留已有示例项目的升级及迁移重跑。接口测试通过 Next.js 转发完成真实注册与登录，检查两个小组的成员名单隔离及缺失或过期的会话。数据库测试验证同一人的跨组独立提交、同组每周唯一性、成员外键和无效区间约束。 [第一阶段集成测试](../../backend/test/calendar-foundation.test.mjs)
