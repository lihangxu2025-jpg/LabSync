# LabSync

A full-stack laboratory management platform for ECE1724.

See the [project documentation](docs/README.md) for the proposal, technology stack, and backend implementation notes.

## Run the Development Scaffold

Use Node.js 22.12 or later in the 22 series, or Node.js 24, with npm. The repository contains a Next.js frontend in `frontend/` and an Express API in `backend/`.

Start the PostgreSQL container from the repository root. If port 5432 is in use, set `LABSYNC_DB_PORT=55432` in the root `.env` before starting the container.

```sh
docker compose up -d --wait db
```

For first-time setup, install dependencies and run the initialization command.

```sh
npm ci
npm run setup
```

Setup creates missing environment files, generates Prisma Client, applies migrations, and seeds the demo project. A new `backend/.env` uses `LABSYNC_DB_PORT` when configured. If you change the Compose port after setup, update the port in the existing `backend/.env` as well. To use your own PostgreSQL instance, create a dedicated `labsync` database and configure `DATABASE_URL` in `backend/.env` before running setup.

Start the API and frontend in separate terminals.

```sh
npm run dev:backend
```

```sh
npm run dev:frontend
```

Open [http://localhost:3000](http://localhost:3000). The page requests `/api/demo/project`, which Next.js forwards to Express. Express reads the seeded `labsync-demo` project from PostgreSQL, and the page displays **LabSync Demo Project**. To inspect the JSON response directly, open the [Express endpoint](http://127.0.0.1:4000/api/demo/project).

For daily development, start PostgreSQL and run the two application commands in separate terminals. Run `npm run db:migrate` when new migrations are available. Run `npm run build` to build both workspaces. If the API port changes, update `BACKEND_URL` in `frontend/.env.local` before running the frontend.

Press `Ctrl+C` in each application terminal to stop its server. Stop the database separately with `docker compose stop db` to retain its data for the next run.

### Project Member API

To enable session authentication, generate a local secret with `node -p "require('node:crypto').randomBytes(32).toString('base64url')"` and set it as `BETTER_AUTH_SECRET` in `backend/.env`. `BETTER_AUTH_URL` defaults to `http://localhost:3000`. Set it to the browser-facing origin if you use a different host or port. Apply the migrations before starting the API.

The same-origin `/api/auth/sign-up/email` and `/api/auth/sign-in/email` endpoints issue a session cookie. `GET /api/projects/:projectId/members` requires that cookie and a matching `ProjectMember` record. For local testing, add membership records in the development database for the registered test users.

### Backend Integration Tests

Start PostgreSQL with `docker compose up -d --wait db`, install dependencies with `npm ci`, and run `npm test` from the repository root. The suite builds the backend and starts Express and Next.js on temporary loopback ports.

By default, the suite connects to the Compose instance's `postgres` maintenance database on port 5432. For another instance or port, set `TEST_DATABASE_URL` to a maintenance database URL for a role with `CREATEDB` permission. With the standard Compose credentials, you can also set `LABSYNC_DB_PORT` in the command environment. The suite creates and drops its own databases for the fresh install and upgrade scenarios.

The tests cover migrations, same-origin session cookies, project member authorization, and the database constraints for availability and proposed meeting times. [Calendar backend foundation](docs/public/calendar-backend-foundation.md)
