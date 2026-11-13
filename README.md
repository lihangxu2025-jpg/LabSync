# LabSync

A full-stack laboratory management platform for ECE1724.

See the [project documentation](docs/README.md) for the proposal and technology stack.

## Run the Development Scaffold

Use Node.js 22.12 or later in the 22 series, or Node.js 24, with npm. The repository contains a Next.js frontend in `frontend/` and an Express API in `backend/`. Docker Compose can start a local PostgreSQL 18 instance. If you already have PostgreSQL, create a dedicated `labsync` database and point `DATABASE_URL` in `backend/.env` to it.

From the repository root in Bash or PowerShell, install dependencies and set up the database.

```sh
npm ci
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env.local
docker compose up -d --wait db
npm run db:generate
npm run db:migrate
npm run db:seed
```

If another PostgreSQL instance is already using port 5432, set `LABSYNC_DB_PORT=55432` in the repository root `.env` and change the port in `backend/.env`'s `DATABASE_URL` to match. Run `docker compose up -d --wait db` again before applying migrations or running the seed.

Start the API and frontend in separate terminals.

```sh
npm run dev:backend
```

```sh
npm run dev:frontend
```

Open [http://localhost:3000](http://localhost:3000). The page requests `/api/demo/project`, which Next.js forwards to Express. Express reads the seeded `labsync-demo` project from PostgreSQL, and the page displays **LabSync Demo Project**. To inspect the JSON response directly, open the [Express endpoint](http://127.0.0.1:4000/api/demo/project).

Run `npm run build` to build both workspaces. If the API port changes, update `BACKEND_URL` in `frontend/.env.local` before running the frontend.
