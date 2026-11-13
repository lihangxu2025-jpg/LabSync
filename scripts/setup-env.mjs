import { constants, copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseEnv } from "node:util";

// Generate the backend configuration with the same host port used by Compose.
// 生成后端配置时，使用与 Compose 一致的宿主机端口。
if (!existsSync("backend/.env")) {
  const composeEnv = existsSync(".env") ? parseEnv(readFileSync(".env", "utf8")) : {};
  const port = (process.env.LABSYNC_DB_PORT ?? composeEnv.LABSYNC_DB_PORT) || "5432";
  if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
    throw new Error("LABSYNC_DB_PORT must be a port number between 1 and 65535.");
  }

  const template = readFileSync("backend/.env.example", "utf8");
  const config = template.replace("@127.0.0.1:5432/", `@127.0.0.1:${port}/`);
  writeFileSync("backend/.env", config, { flag: "wx" });
  console.log("Created backend/.env.");
}

// Create the frontend configuration when it is missing.
// 仅在缺少前端配置时复制模板。
if (!existsSync("frontend/.env.local")) {
  copyFileSync("frontend/.env.example", "frontend/.env.local", constants.COPYFILE_EXCL);
  console.log("Created frontend/.env.local.");
}
