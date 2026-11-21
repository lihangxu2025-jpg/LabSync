# Changelog

Commit times are shown in Eastern Time, with the newest entries first.

## 2026-11-21

- **14:08:34 (Chengxi Xiong)** Reused calendar overlap segments to rank meeting candidates and fixed stale reply labels on the results page.

## 2026-11-19

- **21:55:13 (Chengxi Xiong)** Added `GET /api/projects/:projectId/calendar/candidates`, which ranks half-hour meeting starts for a given duration and invitee list. Members count only when they are free for the whole meeting. Results put full attendance first, then attendee count, then the earlier start, and list who can and cannot attend. Added daylight saving week tests for candidates and overlap. All 26 tests passed with Docker Compose and PostgreSQL 18. [English developer guide](docs/public/calendar-candidates.md) · [Chinese developer guide](docs/internal/calendar-candidates.zh-CN.md)
- **18:49:35 (Jinxi Hu)** Added `overlapSegments` to weekly calendar reads and required availability endpoints to align to Toronto's half-hour grid. The server computes overlaps from saved intervals and returns the member IDs that cover each segment. All 17 tests passed with Docker Compose and PostgreSQL 18. [English developer guide](docs/public/calendar-overlap.md) · [Chinese developer guide](docs/internal/calendar-overlap.zh-CN.md)

## 2026-11-18

- **13:57:45 (Jinxi Hu)** Added English and Chinese developer guides for the weekly availability and calendar APIs. The guides cover request validation, Toronto week boundaries, transaction behavior, and frontend integration. All 12 tests passed with Docker Compose and PostgreSQL 18. [English guide](docs/public/calendar-availability.md) · [Chinese guide](docs/internal/calendar-availability.zh-CN.md)

## 2026-11-17

- **18:54:39 (Jinxi Hu)** Added APIs for project members to replace their own weekly availability and read the group's calendar. Saves merge overlapping and adjacent intervals, preserve empty submissions, and roll back on failure. Calendar reads return member submission status, availability, and saved proposed meetings from one database snapshot. Added integration tests for project isolation, daylight saving boundaries, concurrent saves, and rollback. [Test cases](backend/test/support/calendar-availability.mjs)

## 2026-11-13

- **13:47:10 (Jinxi Hu)** Added `npm run setup` to create missing environment files, generate Prisma Client, apply migrations, and seed the demo project. Updated the README with separate Docker, frontend, and backend commands. Verified setup on a fresh database, repeatable seeding, and the project query through Express and Next.js. [Development setup](README.md#run-the-development-scaffold)
- **13:27:28 (Jinxi Hu)** Made the Docker Compose host port for PostgreSQL configurable through `LABSYNC_DB_PORT`. When another instance is using port 5432, developers can use port 55432 and point Prisma to the LabSync database. Verified the migration, seed, and project query through Express and Next.js on the alternate port. [Development setup](README.md#run-the-development-scaffold)

## 2026-11-11

- **14:10:46 (Jinxi Hu)** Added the English project changelog.

## 2026-11-10

- **22:24:03 (Jinxi Hu)** Added the team implementation guide covering the browser-to-database request flow, scaffold files, development commands, and verification results. Added an index for internal documentation. [Implementation guide](docs/internal/scaffold-implementation.zh-CN.md)
- **22:22:40 (Jinxi Hu)** Added English and Chinese comments to the scaffold source and configuration, including function documentation, API request handling, and database setup.
- **22:16:18 (Jinxi Hu)** Added the Next.js frontend and Express backend as npm workspaces. Added PostgreSQL development configuration, a Prisma migration, and a repeatable seed. The home page loads the seeded project from Express through a Next.js API rewrite. [Development setup](README.md#run-the-development-scaffold)
- **21:56:51 (Jinxi Hu)** Organized public and internal documentation. Added an English technology stack for external readers and a Chinese version for the team. [Public documentation](docs/README.md)
- **01:06:02 (Jinxi Hu)** Added the internal implementation plan for adapting CourseHub and developing meeting coordination.

## 2026-11-09

- **12:34:10 (Jinxi Hu)** Added the team project proposal to the repository. It describes the planned features, architecture, milestones, and team responsibilities. [Project proposal](docs/public/LabSync_Project_Proposal.md)
