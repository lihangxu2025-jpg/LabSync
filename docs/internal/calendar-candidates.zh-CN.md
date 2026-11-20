# 周历后端 会议候选时间与排序

候选接口实现项目提案中的可解释会议匹配。给定周次、会议时长和受邀成员后，服务器枚举每个半小时起点，对受邀成员能全程参加的会议排序，并列出每个候选谁能参加、谁不能参加。 [第三阶段重叠计算](calendar-overlap.zh-CN.md) · [English developer guide](../public/calendar-candidates.md)

## 请求

`GET /api/projects/:projectId/calendar/candidates?weekStart=YYYY-MM-DD&durationMinutes=60` 沿用周历读取的会话和项目成员校验。 [周历路由](../../backend/src/calendar/routes.ts)

| 查询参数 | 规则 |
| --- | --- |
| `weekStart` | 必填。周一日期，校验方式与周历读取相同。 |
| `durationMinutes` | 必填。30 到 1440 之间且为 30 的倍数。 |
| `userIds` | 可选，逗号分隔的成员 ID，默认全体成员。重复 ID 只计一次，不属于本项目的 ID 返回 `400`。 |
| `limit` | 可选，1 到 100，默认 10。 |

会话缺失或过期返回 `401`，非组员返回 `403`，输入无效返回 `400`。

## 计算与排序

服务先从与 `GET /calendar` 相同的快照读取周历，再调用 `rankMeetingCandidates`。每位受邀成员的区间先合并，首尾相接的多段视为连续空闲。从多伦多周一零点起每 30 分钟取一个起点，会议须在下周一零点前结束。只有某段合并后的区间覆盖整场会议时，该成员才算能参加。无人能参加的起点略过。 [候选计算](../../backend/src/calendar/candidates.ts) · [周历服务](../../backend/src/calendar/service.ts)

排序依次为：全员可到优先，可到人数多者优先，开始时间早者优先。A 有空 10:00–11:00、B 有空 10:30–11:30、C 有空 11:00–12:00 时，10:30 开始的一小时会议只有 B 能全程参加，A 和 C 各只覆盖一半。

步进按绝对时间进行。多伦多偏移为整小时，所有起点都落在当地整点或半点。回拨时钟的那一周共 169 小时，有 338 个半小时起点。

| 返回字段 | 含义 |
| --- | --- |
| `durationMinutes`、`inviteeIds` | 本次计算的时长，以及去重排序后的受邀成员。 |
| `hasFullAttendance` | 整周没有任何起点能让全体受邀成员参加时为 `false`，前端应明确提示。 |
| `candidates[].startsAt`、`endsAt` | 会议起止，UTC ISO 8601 时间戳。 |
| `candidates[].availableUserIds`、`unavailableUserIds` | 能和不能全程参加的受邀成员，已排序。未提交空闲的成员计为不能参加。 |
| `candidates[].fullAttendance` | 全体受邀成员都能参加时为 `true`。 |

`evaluateAttendance` 对单场指定会议返回同样的出席划分。第四阶段提交拟议会议时可调用它，按最新数据重新核对出席情况，而不依赖浏览器预览。

未提交空闲的成员在排序中计为不能参加。结果页应使用周历读取返回的 `hasSubmitted`，将其显示为「尚未回复」，避免用户把「还没填」理解为「确认不能来」。

## 本次交付范围

本接口在单个周历周内排序候选，是 proposal 投票流程的阶段性交付，并非完整流程。

- 会议须在下周一零点前结束。周日 23:30 开始的 30 分钟会议可以入选，同一时刻开始的 60 分钟会议会被排除。
- Proposal 允许最长 14 天的范围、每日时段，以及 30、60、90 分钟的会议时长。本接口只查一周，没有每日时段参数，接受 30 到 1440 分钟内 30 的任意倍数。
- 投票创建、受邀人回复和会议确认不在本次交付范围内。

## 验证结果

使用 Docker Compose 的 PostgreSQL 18 运行 `npm test`，26 项全部通过。单元测试覆盖全程覆盖要求、排序规则、空结果、首尾相接的区间、范围末端、查询校验、`evaluateAttendance` 与前端预览规则的固定种子对照（前端尚未实现，规则在测试中重写），共 19,200 场生成的会议，并断言多人重叠、首尾相接和断档均有出现，以及回拨时钟的那一周，包括重叠计算在重复小时内的结果。集成测试覆盖指定和默认受邀成员、`limit`、小组隔离，以及 `400`、`401`、`403` 响应。 [单元测试](../../backend/test/calendar-candidates.test.mjs) · [集成测试](../../backend/test/support/calendar-availability.mjs)
