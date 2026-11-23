# 周历后端第三阶段 空闲重叠计算

第三阶段在周历响应中增加 `overlapSegments`，供前端按成员条件高亮时段。数据库保存区间起止时间，API 返回区间，前端将区间映射到每天固定 48 个半小时格的周历。 [第二阶段开发者文档](calendar-availability.zh-CN.md) · [English developer guide](../public/calendar-overlap.md)

## 重叠计算原理

`GET /api/projects/:projectId/calendar?weekStart=YYYY-MM-DD` 沿用项目成员授权。后端在读取事务结束后，用同一次查询取得并即将放进 `availability` 的区间计算重叠。个人空闲和重叠结果来自同一个项目、周次和数据库快照。 [周历服务](../../backend/src/calendar/service.ts)

`computeOverlapSegments` 按实际时间点排序。区间开始时给成员的当前覆盖数加一，结束时减一。同一时刻的变化一起生效，再生成该时刻至下一端点的片段。同一成员即使有多段区间重叠，也只在片段里出现一次。区间包含开始、截止于结束，所以一人的结束刚好等于另一人的开始时，两人没有共同空闲时长。 [重叠计算](../../backend/src/calendar/overlap.ts)

片段按开始时间排序，成员 ID 去重并稳定排序。首尾相接且成员集合完全相同的片段会合并。只有一人有空的片段会返回，无人有空的间隙略过。整周无空闲区间时返回 `[]`。

例如 A 有空 `10:00–11:00`、B 有空 `10:30–11:30`、C 有空 `11:00–12:00`，得到的四段成员依次是 A、A 和 B、B 和 C、C。中间两段各有两人，但 11:00 时成员变化，因此分开返回。

| `overlapSegments` 字段 | 含义 |
| --- | --- |
| `startsAt` | 包含该时刻，以 UTC ISO 8601 时间戳返回。 |
| `endsAt` | 区间止于该时刻，以 UTC ISO 8601 时间戳返回。 |
| `availableUserIds` | 在整段都有空的成员 ID，去重后排序。 |

## 半小时校验与前端对接

`PUT /api/projects/:projectId/calendar/availability` 将起止时间换算到 `America/Toronto` 后检查对齐。分钟必须为 `00` 或 `30`，秒和毫秒必须为零。任一端点不对齐时在开启替换事务前返回 `400`，保留原提交。 [时间校验](../../backend/src/calendar/time.ts)

前端按周历响应的 `timeZone`，将 `availability`、`meetingSlots` 和 `overlapSegments` 映射到可见格子。成员勾选和人数门槛在浏览器里即时计算。保存空闲后再次读取周历即可取得新片段。若选中多格作为一场会议，各格有空成员的交集就是能全程参加的成员。这些填格和预览规则属于前端规划。 [第三阶段规划](availability-calendar-plan.zh-CN.md#第三阶段具体实现方案)

## 验证结果

使用 Docker Compose 的 PostgreSQL 18 运行 `npm test`，17 项全部通过。单元测试覆盖端点相接、空隙、重复与嵌套区间及成员集合变化。集成测试覆盖半小时校验、项目和周次隔离，以及替换或清空提交后重新计算。 [单元测试](../../backend/test/calendar-overlap.test.mjs) · [集成测试](../../backend/test/support/calendar-availability.mjs) · [Docker 测试配置](../../README.md#backend-integration-tests)
