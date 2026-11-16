# LabSync 项目骨架实现说明

LabSync 的初始骨架已经打通 Next.js 页面、Express API、Prisma 和 PostgreSQL。组员可以从同一套启动步骤开始开发，并用示例项目检查前端、后端和数据库之间的数据流。当前交付包含两个 npm workspace、数据库迁移、可重复执行的 seed，以及带中英双语注释的源码和配置。

骨架实现对应提交 `74a2ca9`，中英双语注释对应提交 `a4cc604`。技术选型见[组内技术栈](technology-stack.zh-CN.md)，可执行的启动步骤见[仓库 README](../../README.md)。

浏览器中的一次数据请求按照以下顺序执行。

```mermaid
sequenceDiagram
    participant U as 浏览器
    participant N as Next.js 3000
    participant E as Express 4000
    participant P as Prisma
    participant D as PostgreSQL
    U->>N: 打开首页
    N-->>U: 返回页面和客户端脚本
    U->>N: GET /api/demo/project
    N->>E: 转发 API 请求
    E->>P: 按 slug 查询 Project
    P->>D: 执行数据库查询
    D-->>P: 返回项目记录
    P-->>E: 返回项目对象
    E-->>N: 返回 JSON
    N-->>U: 返回 JSON
    U->>U: 更新 React 状态并显示项目
```

数据库初始化先通过迁移创建表，再通过 seed 写入示例项目。页面加载后，客户端请求同源路径 `/api/demo/project`。Next.js 的 rewrite 将请求转发到 Express，Express 通过 Prisma 读取当前数据库记录，最终由 React 更新页面。

根目录通过 npm workspaces 统一管理两个应用的依赖和命令。前后端分别保留自己的运行入口和构建配置。

| 文件 | 实现和作用 |
| --- | --- |
| [package.json](../../package.json) | 声明 `frontend` 和 `backend` 两个 workspace，提供仓库级开发、数据库和构建命令。支持 Node.js 22.12 起的 22 系列和 Node.js 24。`private: true` 防止把仓库作为 npm 包发布。 |
| [package-lock.json](../../package-lock.json) | 锁定直接和间接依赖的版本、下载地址及校验值。组员使用 `npm ci` 安装 lockfile 对应的依赖。该文件由 npm 维护。 |
| [.gitignore](../../.gitignore) | 排除依赖、实际环境变量文件和构建产物。生成的 Prisma Client、Next.js 类型声明和编译输出会在本机重新生成，环境变量示例文件纳入版本控制。 |
| [compose.yaml](../../compose.yaml) | 提供 PostgreSQL 18 开发服务。数据库名、用户名和开发密码为 `labsync`，数据库端口绑定 `127.0.0.1:5432`。命名 volume 保存数据库数据，healthcheck 检查数据库是否接受连接。 |
| [README.md](../../README.md) | 提供安装依赖、复制配置、启动数据库、迁移、seed、启动前后端和构建的步骤，并链接到对外英文文档索引。 |

后端使用 TypeScript 和 ESM。Prisma CLI 负责生成客户端、应用迁移和执行 seed，运行中的 Express 则使用共享的 Prisma Client 查询数据库。

| 文件 | 实现和作用 |
| --- | --- |
| [backend/package.json](../../backend/package.json) | 声明 Express、Prisma、PostgreSQL adapter、`pg` 和 `dotenv`。开发命令使用 `tsx watch` 监听源码变化，构建命令依次执行 `prisma generate` 和 `tsc`，生产启动入口为 `dist/index.js`。 |
| [backend/tsconfig.json](../../backend/tsconfig.json) | 开启严格类型检查，采用 `NodeNext` 模块规则，将 `src/` 编译为 `dist/` 下的 JavaScript。源码中相对导入使用 `.js` 扩展名，以对应编译后的 ESM 文件。 |
| [backend/.env.example](../../backend/.env.example) | 提供 `DATABASE_URL` 和 `PORT`。数据库连接地址供 Prisma CLI、seed 和 Express 共用，Express 默认端口为 4000。 |
| [backend/prisma.config.ts](../../backend/prisma.config.ts) | 加载环境变量，指定 schema 和迁移目录，并将 seed 命令设为 `tsx src/seed.ts`。客户端生成可以在缺少数据库地址时执行，迁移和数据库访问需要有效的连接配置。 |
| [backend/prisma/schema.prisma](../../backend/prisma/schema.prisma) | 声明 PostgreSQL 数据源和 `Project` 模型，并配置 TypeScript Prisma Client 的生成位置与导入扩展名。模型包含 `id`、`slug`、`name` 和 `description`。 |
| [migration.sql](../../backend/prisma/migrations/20261110000000_create_project/migration.sql) | 创建实际的 `Project` 表、主键和 `slug` 唯一索引。`id` 值由 Prisma 的 `cuid()` 默认值在创建记录时生成。 |
| [migration_lock.toml](../../backend/prisma/migrations/migration_lock.toml) | 记录迁移使用的数据库 provider 为 `postgresql`，供 Prisma 管理迁移历史。 |
| [backend/src/db.ts](../../backend/src/db.ts) | 加载环境变量、检查数据库地址，并通过 `PrismaPg` 创建共享的 Prisma Client 和 PostgreSQL 连接池。 |
| [backend/src/demo-project.ts](../../backend/src/demo-project.ts) | 导出 `DEMO_PROJECT_SLUG = "labsync-demo"`，让 seed 和查询接口使用同一个项目键。 |
| [backend/src/seed.ts](../../backend/src/seed.ts) | 通过 `upsert()` 创建或复用示例项目，并在执行结束后释放数据库连接。 |
| [backend/src/index.ts](../../backend/src/index.ts) | 创建 Express 应用，注册项目查询接口，处理查询失败，并在本机回环地址上启动服务。 |

`db.ts` 在模块加载时执行。后端 workspace 命令以 `backend/` 为工作目录，`dotenv/config` 因此会加载该目录下的 `.env`。缺少 `DATABASE_URL` 时，程序在启动阶段抛出明确错误。API 和 seed 都导入同一个 `prisma` 实例，以统一数据库连接配置。

`seed.ts` 使用 `slug` 唯一键执行 `prisma.project.upsert()`。首次运行会创建名称为 `LabSync Demo Project` 的记录，再次运行会复用这条记录。`update: {}` 使已有名称和简介得到保留。`finally` 中的 `$disconnect()` 在脚本成功或失败后释放连接，确保脚本能够结束。

`index.ts` 注册的 `GET /api/demo/project` 使用 `findUnique()` 按共享 slug 查询，并显式选择 `id`、`slug`、`name` 和 `description`。响应设置 `Cache-Control: no-store`，使页面刷新时可以观察数据库中的当前内容。

| 查询结果 | HTTP 状态和响应 |
| --- | --- |
| 找到示例项目 | 返回 `200` 和包含项目对象的 `{ project: ... }`。 |
| 缺少示例项目 | 返回 `404` 和缺少 seed 数据的提示。 |
| 数据库查询失败 | 返回 `503` 和统一错误消息，详细诊断信息写入服务端日志。 |

应用通过 `app.listen()` 绑定 `127.0.0.1`。注册的 `listening` 回调在端口绑定成功后打印访问地址。后续业务路由可以从这一入口扩展，认证、项目权限、排期和文件操作需要各自加入业务实现。

前端通过 Next.js App Router 组织页面和布局。页面的项目请求由浏览器执行，Express 负责数据查询。

| 文件 | 实现和作用 |
| --- | --- |
| [frontend/package.json](../../frontend/package.json) | 声明 Next.js、React、Tailwind 和样式辅助依赖。开发与构建命令使用 `--webpack`。本机验证中 Turbopack 工作进程提前退出，因此采用 Next.js 的 Webpack 模式完成构建和开发验证。 |
| [frontend/tsconfig.json](../../frontend/tsconfig.json) | 开启严格类型检查，采用 `bundler` 模块解析。`noEmit` 将文件输出交给 Next.js，`@/*` 映射到 `src/*`，`allowJs: false` 约束应用源码使用 TypeScript。 |
| [frontend/.env.example](../../frontend/.env.example) | 提供 Express 的 `BACKEND_URL`。开发时复制为 `.env.local`，Next.js 配置从中读取 API 转发地址。 |
| [frontend/next.config.ts](../../frontend/next.config.ts) | 读取并规范化后端地址，`rewrites()` 将 `/api/:path*` 转发至 Express 的对应路径。 |
| [frontend/postcss.config.mjs](../../frontend/postcss.config.mjs) | 注册 `@tailwindcss/postcss`，使 Next.js 构建流程可以处理 Tailwind 样式。 |
| [frontend/src/app/globals.css](../../frontend/src/app/globals.css) | 导入 Tailwind，并定义 Card 组件使用的背景和文字颜色变量。 |
| [frontend/src/app/layout.tsx](../../frontend/src/app/layout.tsx) | 设置页面 metadata、英文 HTML 语言标记和全局样式，通过 `RootLayout()` 包裹当前路由页面。 |
| [frontend/src/app/page.tsx](../../frontend/src/app/page.tsx) | 实现首页、项目请求和加载、成功、失败三种界面状态。 |
| [frontend/src/components/ui/card.tsx](../../frontend/src/components/ui/card.tsx) | 提供从 CourseHub 的 shadcn/ui Card 适配而来的卡片容器和内容区，接受标准 div 属性与自定义样式。 |
| [frontend/src/lib/utils.ts](../../frontend/src/lib/utils.ts) | 提供 `cn()`，使用 `clsx` 拼接条件类名，再通过 `tailwind-merge` 处理 Tailwind 工具类冲突。 |
| [frontend/AGENTS.md](../../frontend/AGENTS.md) | Next.js 开发命令生成的代理开发说明，要求后续维护参考当前安装版本的本地文档。 |

`RootLayout()` 接收 `children`，它是当前路由对应的页面内容。布局负责共用的 `<html>`、`<body>` 和外观，`metadata` 提供浏览器标题及页面描述。

`page.tsx` 中的 `Home()` 使用 React 状态和 effect。文件开头的 `"use client"` 声明组件的客户端边界。`Project` 类型描述页面展示的字段，`ProjectState` 用联合类型将项目数据与成功状态关联。

```ts
type ProjectState =
  | { status: "loading" }
  | { status: "ready"; project: Project }
  | { status: "error" };
```

这使 TypeScript 能够在 `ready` 分支中确认项目数据存在。请求过程按以下步骤执行。

1. `Home()` 初始显示加载状态，挂载后由 `useEffect()` 创建 `AbortController`。
2. 内部函数 `loadProject()` 请求 `/api/demo/project`，Next.js 将请求转发至 Express。
3. 函数先检查 HTTP 状态，再解析成功响应中的项目对象。
4. 请求仍有效时更新为 `ready`，发生错误且请求仍有效时更新为 `error`。
5. effect 清理时调用 `abort()` 取消请求。读取响应体后再次检查取消状态，可以处理解析期间触发清理的情况。

界面根据三个状态显示加载提示、错误提示或项目字段。`aria-live="polite"` 帮助辅助技术获知异步变化，错误消息还使用了 `role="alert"`。

`Card()` 提供默认边框、圆角、背景和间距，并接受调用方传入的样式。`CardContent()` 提供内容区内边距，同时转发 `aria-live` 等属性。`cn()` 先合并条件类名，再解决同组 Tailwind utility 的冲突，因此调用方可以覆盖组件的默认样式。

环境初始化需要依次生成客户端、应用数据库迁移和写入 seed。三个仓库级命令分别委托给后端 workspace。

| 命令 | 作用 |
| --- | --- |
| `npm run db:generate` | 根据 schema 生成 Prisma Client 和类型。 |
| `npm run db:migrate` | 使用 `prisma migrate deploy` 应用已有 SQL 迁移。 |
| `npm run db:seed` | 根据 Prisma 配置执行 TypeScript seed。 |
| `npm run dev:backend` | 通过 `tsx watch` 启动 Express。 |
| `npm run dev:frontend` | 通过 Next.js Webpack 开发模式启动前端。 |
| `npm run build` | 构建前后端工作区，执行 Next.js 构建及后端客户端生成和 TypeScript 编译。 |

修改 Express 端口时，需要同步调整前端 `BACKEND_URL`，然后重新启动开发前端。生产构建也要使用对应的后端地址。根目录 `README.md` 给出了完整的环境文件复制和数据库启动步骤。

骨架的验证使用临时 PostgreSQL 18.6 实例。Prisma 迁移执行成功，连续运行 seed 两次后数据库中仍只有一条示例项目记录。无头 Chromium 成功显示 `LabSync Demo Project`。直接修改数据库中的项目名称后，刷新页面显示了新名称，项目 ID 保持一致，验证覆盖了浏览器、Next.js 转发、Express 查询和数据库读取。

中英双语注释完成后，完整构建、Compose 配置解析和差异空白检查通过。对 11 个源码与配置文件去除注释后比较编译输出，结果与补充注释之前一致。Compose 的验证范围为配置解析，实际数据库链路通过本机临时实例验证。

初始骨架交付本地启动、数据库初始化和示例项目查询。周历后端第一阶段已在此基础上接入会话认证、项目成员授权、周历数据表及集成测试。源码和配置采用中英双语注释，对外说明文档使用英文。 [第一阶段实现与测试](calendar-backend-foundation.zh-CN.md) · [对外文档索引](../README.md)
