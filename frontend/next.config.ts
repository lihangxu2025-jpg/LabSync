import type { NextConfig } from "next";

// Normalize the API origin so joining it with /api produces a valid path.
// 统一后端地址格式，确保与 /api 拼接后得到正确的路径。
const backendUrl = (process.env.BACKEND_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");

const config: NextConfig = {
  /**
   * Forward browser API requests to Express through the frontend origin.
   * Express handles the matched route and supplies the response body.
   * 将浏览器的 API 请求通过前端地址转发给 Express。
   * Express 执行匹配路由并返回响应内容。
   */
  async rewrites() {
    return [
      {
        source: "/api/:path*",
        destination: `${backendUrl}/api/:path*`,
      },
    ];
  },
};

export default config;
