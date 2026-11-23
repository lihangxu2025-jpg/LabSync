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

候选服务在本次请求自己的 `RepeatableRead` 事务中调用 `readWeekSnapshot()`，复核成员身份，读取成员名单、本周回复状态和空闲区间，不读取拟议会议。事务结束后用这批区间生成一次 PR #5 的 `overlapSegments`，交给 `rankMeetingCandidates` 供所有起点共用。从多伦多周一零点起每 30 分钟取一个起点，会议须在下周一零点前结束。每个起点调用 `attendanceFromSegments` 判断全程出席，无人能参加的起点略过。 [候选计算](../../backend/src/calendar/candidates.ts) · [周历服务](../../backend/src/calendar/service.ts)

`attendanceFromSegments` 同时检查两条规则。时间连续：从会议开始沿相交片段向后推进，必须无缝推进到会议结束。扫描会省略无人有空的空档，开头、中间或结尾任一处断开，全程可参加名单即为空。人员连续：受邀成员必须出现在每一段相交片段中，会议从某段中间开始、在另一段中间结束同样适用。恰好结束于会议开始或开始于会议结束的片段不参与计算。10:00–10:30 是 A、B，10:30–11:00 是 B、C 时，10:00 开始的一小时只有 B 能全程参加。A 在 10:00–10:30 和 11:00–11:30 有空、中间无人有空时，10:00 开始的 90 分钟无人能全程参加。

排序依次为：全员可到优先，可到人数多者优先，开始时间早者优先。A 有空 10:00–11:00、B 有空 10:30–11:30、C 有空 11:00–12:00 时，10:30 开始的一小时会议只有 B 能全程参加，A 和 C 各只覆盖一半。

步进按绝对时间进行。多伦多偏移为整小时，所有起点都落在当地整点或半点。回拨时钟的那一周共 169 小时，有 338 个半小时起点。

| 返回字段 | 含义 |
| --- | --- |
| `durationMinutes`、`inviteeIds` | 本次计算的时长，以及去重排序后的受邀成员。 |
| `members` | 本项目全体成员的 `userId`、`name`、`hasSubmitted`，按姓名排序，与排序结果来自同一事务快照。只邀请部分成员时也返回全组。本周有提交记录即为 `true`，提交空列表也算。 |
| `hasFullAttendance` | 整周没有任何起点能让全体受邀成员参加时为 `false`，前端应明确提示。 |
| `candidates[].startsAt`、`endsAt` | 会议起止，UTC ISO 8601 时间戳。 |
| `candidates[].availableUserIds`、`unavailableUserIds` | 能和不能全程参加的受邀成员，已排序。未提交空闲的成员计为不能参加。 |
| `candidates[].fullAttendance` | 全体受邀成员都能参加时为 `true`。 |

`evaluateAttendance` 对单场指定会议返回同样的出席划分。它接收原始区间，生成一次片段后调用同一个 `attendanceFromSegments`；结束时间不晚于开始时间时抛出 `RangeError`。第四阶段提交拟议会议时可调用它，按最新数据重新核对出席情况，而不依赖浏览器预览。批量排序不经过它。

未提交空闲的成员在排序中计为不能参加。PR #7 的结果页只发送候选请求，用同一份响应的 `members` 解释每张卡片：不能参加且未提交的成员显示「Not yet replied」，已提交但不能覆盖整场的显示「Unavailable for this time」。筛选名单也取自这份 `members`，页面不再请求周历，因此不会用新的回复状态解读旧的出席结果。 [Issue #8](https://github.com/lihangxu2025-jpg/LabSync/issues/8) · [结果卡片分组](../../frontend/src/lib/candidate-attendance.ts)

## 本次交付范围

本接口在单个周历周内排序候选，是 proposal 投票流程的阶段性交付，并非完整流程。

- 会议须在下周一零点前结束。周日 23:30 开始的 30 分钟会议可以入选，同一时刻开始的 60 分钟会议会被排除。
- Proposal 允许最长 14 天的范围、每日时段，以及 30、60、90 分钟的会议时长。本接口只查一周，没有每日时段参数，接受 30 到 1440 分钟内 30 的任意倍数。
- 投票创建、受邀人回复和会议确认不在本次交付范围内。

## PR #5 与 PR #6 的合并重构

本次重构统一了**单周**周历重叠和会议候选的全程覆盖计算，并修复了候选与回复状态的快照错配。重构前，PR #6 调用完整的 `readCalendar()`，读取拟议会议并计算 `overlapSegments`，再从原始空闲记录按成员合并（`mergeByMember`）检查全程覆盖；PR #7 另从周历请求取得回复状态。 [周历服务](../../backend/src/calendar/service.ts) · [Issue #8](https://github.com/lihangxu2025-jpg/LabSync/issues/8)

| 步骤 | 实现 |
| --- | --- |
| 共用读取 | `readWeekSnapshot(tx, …)` 在调用方的事务中复核成员身份，读取成员名单、本周提交状态和空闲区间，自身不开事务。两个接口各用一次 `RepeatableRead` 事务。`readCalendar()` 在同一事务内额外读取 `MeetingSlot`，候选接口不读取。 |
| 全程覆盖 | 候选请求生成一次 `overlapSegments`，每个起点调用 `attendanceFromSegments`。`evaluateAttendance` 是同一判断的薄包装。候选独有的 `mergeByMember` 与按成员覆盖路径已删除。写入时 `parseAvailability()` 对个人提交的校验与合并保持不变。 |
| 同一快照的回复状态 | 候选响应新增顶层 `members`。其余字段、参数、状态码、UTC 时间格式、成员 ID 顺序，以及在截断前计算 `hasFullAttendance` 的行为不变。 |
| 结果卡片 | 结果页只请求候选接口，卡片和筛选名单都读取这份响应的 `members`。清空后重新勾选、`401`/`403` 后清除姓名、快速切换时旧响应不覆盖新响应、URL 周次同步的行为保留。 |

## 后续开发

| 开发项 | 范围 |
| --- | --- |
| 跨周匹配 | 支持 Proposal 中最长 14 天的日期范围。读取涉及的周次，对跨周界的候选按同一条连续覆盖规则核算出席。 |
| 每日时段 | 支持按多伦多当地日期设置每天的可选时间窗口，明确跨午夜窗口和夏令时边界的行为。 |
| 会议确认 | 组织者确认时，在写入事务内核对投票版本，用最新空闲数据重新计算出席，检查已确认会议冲突，并防止同一投票重复确认。 |

## 验证结果

使用 Docker Compose 的 PostgreSQL 18 运行 `npm test`，32 项全部通过。`npm run build --workspace=frontend` 构建通过。

- **单元测试。** `attendanceFromSegments` 的用例覆盖相邻片段成员变化（`{A, B}` 接 `{B, C}`）、从片段中间开始和结束、首尾相接的片段不参与计算、开头／中间／结尾的空档、空输入、受邀人子集与未知受邀人，以及多伦多春季跳时周（167 小时、334 个半小时起点）和恰好在周界结束的候选。回拨周和重复小时的用例保留。固定种子的 19,200 场会议除与读取 `overlapSegments` 的前端预览规则对照外，还与不生成片段、不合并区间的逐格原始区间参考实现对照，每轮也对 30–120 分钟的完整排序做同样对照。 [单元测试](../../backend/test/calendar-candidates.test.mjs)
- **集成测试。** 候选响应只新增 `members`，限定部分受邀人时仍返回全组。Issue #8 用例先在 B 未提交时取得候选，再让 B 提交覆盖整场的空闲。之后的周历已显示 B 已提交，若把它套到旧候选上，B 会被标为不可参加，即复现原错误。用旧候选自己的 `members` 分组时，B 仍为「Not yet replied」；刷新候选后 B 为「Can attend the full meeting」，提交空列表的成员为「Unavailable for this time」。卡片分组直接导入前端代码。查询记录用例确认候选请求不查询 `MeetingSlot`、周历请求会查询，两个接口各只开一个 `REPEATABLE READ` 事务，周历的成员、空闲和会议查询都在同一连接的 `BEGIN` 与 `COMMIT` 之间。项目／周次隔离与 `400`、`401`、`403` 的回归保留。 [集成测试](../../backend/test/support/calendar-availability.mjs)
- **新旧实现对照。** 以重构前提交 `ccaccd5` 编译出的旧实现为基线，用同一组输入一次性对照，对照脚本未提交到仓库。纯函数层面，在春季、秋季切换周和普通周生成 400 组空闲，11,116 次排序共 463,806 个候选逐项一致，另有 20,000 次 `evaluateAttendance` 结果一致。服务层面在同一数据库中比较 420 个候选响应（10,665 个候选），除新增的 `members` 外完全一致，字段顺序相同，`members` 与旧周历返回的成员状态一致；8 个周历响应完全一致。旧候选路径每次请求查询一次 `MeetingSlot`（共 420 次），新路径为 0 次。
- **浏览器检查。** 在隔离的临时数据库、后端和 Next.js 开发服务上，用无头 Chrome 打开结果页，13 项检查通过：首次加载和刷新都只请求候选接口；未提交的 B 显示「Not yet replied」，提交空列表的 C 显示「Unavailable for this time」；B 提交后已加载的卡片保持不变，切换时长刷新后 B 变为可全程参加；清空后可重新勾选，限定一人时筛选名单仍列出全组；周次按钮同步 URL；`401` 后页面不再显示成员姓名；没有未捕获的异常。`403` 与快速切换竞态未在浏览器中复现，相关代码未改动。

PR #6 交付时的手动检查：Postman CLI 通过本地 Next.js 转发向 API 发送了 6 个请求，13 项断言全部通过。A 有空 10:00–12:00，B 有空 10:30–11:30，60 分钟候选依次为 10:30（A、B）、10:00（A）、11:00（A），时间均为多伦多当地时间。默认邀请未提交的 C 时，`hasFullAttendance` 为 `false`，`limit=1` 保留 10:30 的候选并把 C 计入不可参加名单。180 分钟查询返回空列表，缺少会话返回 `401`。
