import type { NextConfig } from "next";

// Normalize the API origin so joining it with /api produces a valid path.
const backendUrl = (process.env.BACKEND_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");

const config: NextConfig = {
  /**
   * Forward browser API requests to Express through the frontend origin.
   * Express handles the matched route and supplies the response body.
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
