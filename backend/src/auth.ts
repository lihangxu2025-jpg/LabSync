import { prismaAdapter } from "@better-auth/prisma-adapter";
import { betterAuth } from "better-auth";
import { prisma } from "./db.js";

const secret = process.env.BETTER_AUTH_SECRET;
// Use the browser-facing origin because Next.js forwards the auth requests to Express.
// Next.js 会将认证请求转发给 Express，因此这里使用浏览器访问的源地址。
export const authBaseURL = process.env.BETTER_AUTH_URL ?? "http://localhost:3000";

/**
 * Share one Better Auth instance between the auth routes and project authorization.
 * With no configured secret, the demo route stays available and auth routes return 503.
 * 认证路由与项目授权共用一个 Better Auth 实例。
 * 未配置密钥时，示例接口仍可用，认证接口返回 503。
 */
export const auth = secret
  ? betterAuth({
      baseURL: authBaseURL,
      secret,
      // Store users, accounts, and sessions through the existing Prisma client.
      // 通过现有 Prisma Client 保存用户、登录账号和会话。
      database: prismaAdapter(prisma, { provider: "postgresql" }),
      // Enable the email and password registration and sign-in endpoints.
      // 启用邮箱和密码注册及登录接口。
      emailAndPassword: { enabled: true },
    })
  : null;
