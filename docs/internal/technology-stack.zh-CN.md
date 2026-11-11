# LabSync 技术栈

LabSync 采用 ECE1724 的 Option B 前后端分离架构。浏览器通过 Express REST API 读取和修改业务数据。Express 负责会话验证、项目权限、会议排期和数据库访问。 [ECE1724 课程技术要求](https://www.eecg.utoronto.ca/~cying/courses/ece1724-web/project/handout/#core-technical-requirements)

## 项目提案已确定的技术栈

| 层 | 技术 | 在 LabSync 中的用途 |
| --- | --- | --- |
| 前端 | React、TypeScript、Tailwind CSS、shadcn/ui | 构建适配桌面和移动端的项目、资源与会议界面。 |
| 后端 | Express.js、TypeScript | 提供有文档的 REST API，处理业务数据读写。 |
| 数据库 | PostgreSQL | 保存项目成员、资源元数据、成员可用时间和会议记录。会议确认使用数据库事务。 |
| 文件存储 | 云对象存储 | 保存文件内容。Express 校验权限后签发短期 URL，浏览器直接上传或下载。PostgreSQL 保存对象键和资源元数据。 |
| 认证与授权 | 会话认证、项目权限 | 控制项目数据访问、文件操作、会议操作和事件订阅。 |
| 实时更新 | Server-Sent Events（SSE） | 项目数据变化时通知客户端。客户端收到事件或重连后通过 REST 获取最新状态。 |

项目提案选定的两项课程高级功能为会话认证与项目授权，以及基于 SSE 的实时更新。 [项目提案](../public/LabSync_Project_Proposal.md)

## 建议采用的实现工具

- **Next.js App Router** 用于前端路由和页面布局。React 页面通过 Express API 获取数据并提交操作。
- **Node.js 和 npm** 用于应用运行和依赖管理。
- **Prisma** 用于 PostgreSQL 数据建模、访问和迁移。
- **Better Auth** 用于管理登录会话。Express 校验项目成员身份和操作权限。
- **DigitalOcean Spaces** 用于兼容 S3 的云对象存储和签名 URL 文件传输。

## 语言与数据约定

- 前后端应用代码统一使用 TypeScript，从 CourseHub 复用的业务代码也按此要求迁移。React 组件使用 `.tsx`，业务逻辑和 API 类型使用 `.ts`。
- 在 Prisma schema 中定义数据库模型，通过纳入版本控制的 SQL 迁移管理数据库变更。
- API 使用 UTC 的 ISO 8601 字符串传递时间点。保留排期所用的时区，首版界面按 `America/Toronto` 显示时间。

[对外英文版](../public/technology-stack.md)
