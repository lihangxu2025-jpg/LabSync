# 周历后端第二阶段 空闲提交与周历读取

项目成员可以保存自己在指定周的空闲时间，并读取同组成员的提交状态、空闲区间和已有拟议会议。第二阶段复用第一阶段的 PostgreSQL 表和 Better Auth 会话。第三阶段文档说明重叠响应和当前的半小时校验规则。 [周历规划](availability-calendar-plan.zh-CN.md#后端实现规划) · [第三阶段开发者文档](calendar-overlap.zh-CN.md) · [English developer guide](../public/calendar-availability.md)

## 请求和权限

| 接口 | 作用 | 成功响应 |
| --- | --- | --- |
| `PUT /api/projects/:projectId/calendar/availability` | 保存当前用户在该项目、该周的完整空闲列表。 | `200`，返回 `weekStart`、规范化后的 `intervals` 和 `updatedAt`。 |
| `GET /api/projects/:projectId/calendar?weekStart=2026-11-23` | 读取指定项目和周次的周历。 | `200`，返回 `projectId`、`weekStart`、`timeZone`、`members`、`availability` 和 `meetingSlots`。 |

浏览器经 Next.js 的同源 `/api` 路径调用 Express。两个接口复用 `requireProjectMember`，用路径里的项目 ID 和会话里的用户 ID 查询 `ProjectMember`。会话缺失或过期时返回 `401`，非项目成员返回 `403`。`PUT` 另外要求 `Origin` 与 `BETTER_AUTH_URL` 的源地址完全一致。手动调用 API 时，需带上登录后的 Cookie 和该请求头。输入校验失败时返回 `400` 和 JSON `error`。 [路由](../../backend/src/calendar/routes.ts) · [成员授权](../../backend/src/project-access.ts)

## 时间校验与区间合并

以下请求保存多伦多当地时间 2026 年 11 月 24 日 10:00–11:00。`weekStart` 是该周周一的日期。`startsAt` 和 `endsAt` 是带 `Z` 或 UTC 偏移的 ISO 8601 时间戳。第三阶段要求它们对齐多伦多当地的整点或半点，秒和毫秒为零。成功响应中的时间点用 UTC 表示。 [半小时校验](calendar-overlap.zh-CN.md#半小时校验与前端对接)

```json
{
  "weekStart": "2026-11-23",
  "intervals": [
    { "startsAt": "2026-11-24T10:00:00-05:00", "endsAt": "2026-11-24T11:00:00-05:00" }
  ]
}
```

后端先验证周一日期真实存在，再分别将 `America/Toronto` 的本周周一和下周周一零点换成 UTC。两个周界分别换算，因此夏令时切换的一周可以对应 167 或 169 小时。每个区间须开始早于结束且完整落在周界内，允许跨午夜，也允许恰好在下周周一起点结束。校验完成后，按开始时间排序并合并同一份提交中的重复、相邻和重叠区间。 [周界与区间实现](../../backend/src/calendar/time.ts)

## 整周替换与事务

1. `AvailabilitySubmission` 按 `(projectId, weekStart, userId)` 唯一标识一份周提交。`AvailabilityInterval` 用 `submissionId` 关联该提交下的各段空闲时间。
2. 写事务先锁住成员关系，避免保存过程中成员关系被删除，然后用 PostgreSQL 的 `INSERT … ON CONFLICT DO UPDATE` 创建或更新提交行。同一成员并发首次提交时，唯一键让请求在同一行上依次执行。
3. 同一个事务删除旧区间、批量插入归并后的区间并保存更新时间。最后提交成功的事务决定完整列表。任何写入步骤失败都会回滚，旧区间和原更新时间仍然可读。

客户端每次都发送本人整周的最新列表。如果原来选了周二和周四，下一次只提交周二，周四就会被移除。提交 `intervals: []` 会清空子区间并保留周提交行，表示「已填写，本周无空闲」。 [数据库模型](../../backend/prisma/schema.prisma) · [保存事务](../../backend/src/calendar/service.ts)

## 周历读取与前端联调

`GET` 在一个 `Repeatable Read` 事务中读取小组成员、空闲提交和拟议会议，避免一次响应混入不同提交时点的数据。

| 响应字段 | 前端用法 |
| --- | --- |
| `members` | 每项包含 `userId`、`name`、`hasSubmitted`。没有周提交时为 `false`，提交了空列表时为 `true`。 |
| `availability` | 每段包含 `userId`、`startsAt`、`endsAt`，按开始时间和成员 ID 排序，可用于绘制成员的空闲时间块。 |
| `meetingSlots` | 每项包含 `id`、`createdBy`、`createdByName`、`startsAt`、`endsAt`。会议开始早于下周起点且结束晚于本周起点就会返回，跨周时段保留原始起止时间，前端按可见周裁切。 |

前端以响应中的 `timeZone` 显示时间，保存成功后可以重读周历。服务端沿用第一阶段的数据表、会话配置和项目成员规则。 [周历查询](../../backend/src/calendar/service.ts) · [第一阶段开发说明](calendar-backend-foundation.zh-CN.md)

## Docker 集成测试

在仓库根目录运行以下命令。测试使用 Compose 的 PostgreSQL 18，并从命令环境或根目录 `.env` 读取 `LABSYNC_DB_PORT`。测试自行创建和清理隔离数据库。

```sh
docker compose up -d --wait db
npm test
```

Docker 环境下 12 项全部通过。测试通过真实登录会话和 Next.js 转发覆盖多人读写、空提交、非法输入、跨组权限、夏令时和跨周会议。并发用例确认最终区间来自同一次提交。回滚用例在旧区间被删除后触发插入失败，并检查旧区间和原更新时间。 [测试用例](../../backend/test/support/calendar-availability.mjs) · [本地测试配置](../../README.md#backend-integration-tests)
