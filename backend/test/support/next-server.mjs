import { once } from "node:events";
import { createServer } from "node:http";
import next from "next";

// Exit if the test runner stops before it can tear down the frontend.
process.once("disconnect", () => process.exit());

// Bind an OS-assigned loopback port and share the origin used by Better Auth.
const hostname = "127.0.0.1";
const server = createServer();
server.listen(0, hostname);
await once(server, "listening");
const { port } = server.address();
const backend = once(process, "message");
process.send(`http://${hostname}:${port}`);

// Load the project's rewrite configuration after Express has bound its port.
const [backendUrl] = await backend;
process.env.BACKEND_URL = backendUrl;
const app = next({ dev: true, dir: process.argv[2], hostname, port, httpServer: server, webpack: true });
await app.prepare();
server.on("request", app.getRequestHandler());
process.send("ready");
