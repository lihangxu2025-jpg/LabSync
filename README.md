# LabSync

**Laboratory resource management & weekly meeting coordination** · ECE1724 Advanced Web Development · Group 6

[Run locally](#development-guide) · [User guide](#user-guide) · [Architecture](#technical-stack-and-architecture) · [API reference](#api-documentation) · [Demo video](#video-demo)

[![CI](https://github.com/lihangxu2025-jpg/LabSync/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/lihangxu2025-jpg/LabSync/actions/workflows/ci.yml)

LabSync is a project-based web application that combines laboratory resource management with weekly meeting coordination. Project members can organize experiment files, submit availability on a half-hour grid, compare duration-aware meeting options, and keep every open client up to date.

## Reviewer quick links

| To review | Start here |
| --- | --- |
| Final report and team details | [Team information](#team-information) · [Motivation](#motivation) · [Objectives](#objectives) |
| Working features and advanced requirements | [Features](#features) · [Authentication](#authentication-and-project-access-advanced-feature-1) · [Real-time updates](#real-time-updates-advanced-feature-2) |
| Run and test the project | [Setup](#first-time-setup) · [Demo accounts](#create-local-demo-accounts-and-memberships) · [Storage configuration](#object-storage-setup) · [Build and test](#build-and-test) |
| Technical implementation | [Architecture](#technical-stack-and-architecture) · [API reference](#api-documentation) · [Engineering and source map](docs/README.md) |
| Verification and contributions | [AI interaction record](ai-session.md) · [Individual contributions](#individual-contributions) · [Latest verified CI run](https://github.com/lihangxu2025-jpg/LabSync/actions/runs/47687906550) |
| Deployment and demonstration | [Deployment](#deployment-information) · [Video demo](#video-demo) |

## LabSync at a glance

| Workflow | What members can do |
| --- | --- |
| Shared resources | Organize experiments and upload, filter, download or delete files |
| Weekly availability | Mark half-hour slots, save responses and compare teammates' availability |
| Meeting coordination | Rank 30-, 60- or 90-minute options by full-duration attendance, then propose or cancel a meeting |
| Live collaboration | Receive authorized updates across open browser sessions |

**Evaluation environment:** Local Next.js and Express servers with Docker PostgreSQL. Resource file transfers additionally require a configured S3-compatible bucket. See [storage setup](#object-storage-setup) for the current verification requirements.

## Team Information

| Team member | Student number | Email | GitHub |
| --- | --- | --- | --- |
| Lihang Xu | 1007883337 | xulihang.xu@mail.utoronto.ca | [@lihangxu2025-jpg](https://github.com/lihangxu2025-jpg) |
| Zhuoxin Liu | 1013922490 | zhuoxin.liu@mail.utoronto.ca | [@Aries-bot-xin](https://github.com/Aries-bot-xin) |
| Chengxi Xiong | 1013879554 | chengxi.xiong@mail.utoronto.ca | [@JWX0824](https://github.com/JWX0824) |
| Jinxi Hu | 1013561405 | jinxi.hu@mail.utoronto.ca | [@RavenHu001](https://github.com/RavenHu001) |

## Motivation

Laboratory teams commonly keep experiment files in shared drives while arranging meetings in chats or separate scheduling tools. Members must switch between systems, availability responses become difficult to track, and a short overlap can be mistaken for enough time to hold a longer meeting.

LabSync places these tasks in one project workspace. It keeps files grouped by experiment, records each member's weekly availability, finds options that cover the full requested meeting length, and shows who can attend each option.

## Objectives

We set five goals for the project.

- Provide one clear entry point for project resources and scheduling.
- Store resource metadata, membership, availability, and meetings in a relational database.
- Transfer file contents through private S3-compatible object storage using short-lived signed URLs.
- Protect project data with session authentication, membership checks, and action-level authorization.
- Keep calendar and resource views current across clients through authenticated Server-Sent Events.

## Technical Stack and Architecture

| Layer | Technology | Purpose |
| --- | --- | --- |
| Frontend | Next.js 16, React 19, TypeScript, Tailwind CSS, shared shadcn/ui-derived Card components | Responsive pages, routing, state management, and reusable UI elements |
| Backend | Node.js, Express 5, TypeScript | REST APIs, input validation, authorization, scheduling logic, and SSE streams |
| Database | PostgreSQL 18, Prisma 7 | Relational data, versioned migrations, constraints, and transactions |
| Authentication | Better Auth | Email and password sign-in with cookie-based sessions |
| File storage | AWS S3 or DigitalOcean Spaces | Private object storage with five-minute signed upload and download URLs |
| Testing and CI | Node test runner, GitHub Actions, Docker Compose | Frontend tests, backend integration tests, builds, and reproducible PostgreSQL setup |

```mermaid
flowchart TB
    Browser["Next.js and React client"]
    API["Express REST API"]
    DB[(PostgreSQL)]
    Storage[(S3-compatible storage)]

    Browser -->|REST through /api| API
    API -->|SSE notifications| Browser
    API --> DB
    Browser -->|Signed file transfer| Storage
    API -->|Authorize and sign URLs| Storage
```

We use the course's Option B (separate frontend and backend). The frontend and backend are separate npm workspaces. Next.js rewrites same-origin `/api` requests to Express, so the browser can use secure session cookies without calling the API from a second origin. Express remains the authority for reads and writes. PostgreSQL stores application data and S3 stores file bytes.

Calendar timestamps are exchanged in UTC. The current interface displays a Monday-to-Sunday week in `America/Toronto`, including daylight-saving transitions. SSE is used because changes already travel to the server through REST and clients only need one-way notifications. After an event or reconnect, the client reads the current state from the server again through REST.

The proposal identified CourseHub as a source of reusable UI and application patterns. In the final repository, the shared [`Card` and `CardContent` components](frontend/src/components/ui/card.tsx) are explicitly adapted from its shadcn/ui Card. The weekly availability model, full-duration candidate ranking, proposed meetings and their live synchronization form the new laboratory scheduling workflow. We use proposed meetings rather than the multi-week poll and confirmed-meeting model originally described in the proposal.

## Features

### Authentication and project access (Advanced Feature 1)

- Email and password sign-up, sign-in, session display, and sign-out.
- List your projects, create one, or join with an invite code shared by a member.
- Project membership checks on every protected route.
- Clear `401`, `403`, validation, loading, retry, and empty-state feedback.
- Return-to-page navigation that preserves the selected week and meeting filters after sign-in.

### Resource management

- Create experiments and delete experiments that no longer contain active files.
- Upload a file directly to private object storage and publish it only after server verification.
- Filter resources by experiment or resource type.
- Download through a fresh five-minute signed URL.
- Allow only the original uploader to delete a file.
- Recover interrupted publication and deletion with `PENDING`, `AVAILABLE`, and persistent `DELETING` states.

### Weekly scheduling

- Select availability on a full 24-hour, seven-day, half-hour grid.
- Save an explicit response even when no time is available.
- View selected teammates and their submission status.
- Find 30, 60, or 90-minute candidates for the whole group or a custom invitee set.
- Rank full-attendance options first, followed by attendance count and earliest start time.
- Show which members are available, unavailable, or have not replied.
- Propose a meeting on the shared calendar and allow only its proposer to cancel it.

### Real-time updates (Advanced Feature 2)

- Notify open calendar views when availability or proposed meetings change.
- Notify resource views when experiments or files change.
- Reconnect and refetch after missed events, network recovery, or a temporary read failure.
- Preserve the last valid view during a failed background refresh.

## User Guide

[Sign in](#1-sign-in-and-open-a-project) → [Manage files](#2-manage-experiments-and-files) → [Submit availability](#3-submit-weekly-availability) → [Find a meeting](#4-find-and-propose-a-meeting)

### 1. Sign in and open a project

1. Open `http://localhost:3000`.
2. Select **Sign in** and use an existing LabSync account, or select **Create an account** to register and sign in.
3. Under **My projects**, select **Create project** or **Join project**. To invite a teammate, open **Invite** in the project header and select **Copy code**.
4. Open **Resources** or **Calendar** from the project card or the project header.

### 2. Manage experiments and files

1. Open **Resources**.
2. Select **New experiment** and enter a name and optional description.
3. Select **Upload**, choose a file, enter its title and type, and optionally assign an experiment.
4. Use the experiment list and type filter to narrow the file table.
5. Select **Download** to request a temporary link.
6. Select **Delete** to remove a file you uploaded. Delete an experiment after its active files have been removed.

### 3. Submit weekly availability

1. Open **Calendar** and choose a week.
2. Click or drag across half-hour cells. Selected cells are shown as your availability.
3. Select **Save availability**. Use **Clear all** to submit that no time is available.
4. Open **Members** to choose whose saved availability is displayed.

The saved availability is displayed on the weekly grid. See the [calendar implementation guide](docs/public/calendar-availability.md) for its API and data model.

### 4. Find and propose a meeting

1. Select **Find time** or open the meeting results page.
2. Choose a 30, 60, or 90-minute meeting length and select invitees.
3. Review the ranked suggestions and attendance explanation.
4. Preview a suggestion or select a time directly on the calendar.
5. Save the proposed meeting. It appears on every member's calendar after the live update.
6. Open **Meetings** to review it. The proposer can cancel it.

## Development Guide

[Prerequisites](#prerequisites) · [First-time setup](#first-time-setup) · [Demo accounts](#create-local-demo-accounts-and-memberships) · [Environment variables](#environment-variables) · [Object storage](#object-storage-setup) · [Build and test](#build-and-test)

### Prerequisites

- Node.js `22.12+` in the Node 22 series, or Node.js 24
- npm
- Docker with Docker Compose
- An S3-compatible private bucket for file upload and download features

The repository is an npm workspace with `frontend/` and `backend/` packages.

### First-time setup

If port `5432` is already in use, create a root `.env` file before starting PostgreSQL.

```dotenv
LABSYNC_DB_PORT=55432
```

Then run the following commands from the repository root.

```sh
docker compose up -d --wait db
npm ci
npm run setup
```

`npm run setup` creates missing local environment files, generates Prisma Client, applies all versioned migrations, and seeds `LabSync Demo Project` for setup checks. You do not need to open it; the walkthrough below creates a new project. Re-running it is safe. If you change `LABSYNC_DB_PORT` after the first setup, also update the port in the existing `backend/.env` database URL.

Generate a local authentication secret and place it in `backend/.env` as `BETTER_AUTH_SECRET`.

```sh
node -p "require('node:crypto').randomBytes(32).toString('base64url')"
```

Start the two application workspaces in separate terminals.

```sh
npm run dev:backend
```

```sh
npm run dev:frontend
```

Open `http://localhost:3000`. Express listens on `http://127.0.0.1:4000` by default.

### Create local demo accounts and memberships

With both servers running, open LabSync in two independent browser profiles and register one account in each. Use distinct email addresses such as `member-a@example.com` and `member-b@example.com`.

1. In the first profile, select **Create project** under **My projects** and enter a name. The creator becomes the first member, and the project opens to **Resources**.
2. Select **Invite** and copy the invite code. In the second profile, select **Join project**, paste the code, and select **Join**.
3. Open **Calendar** or **Resources** in either profile. The shared project now appears under **My projects** for both accounts.

Both browsers must connect to the same LabSync instance. You can run the entire walkthrough on one computer with a regular window and a private window.

### Environment variables

Copy values from `backend/.env.example` and `frontend/.env.example`. Do not commit local `.env` files or credentials.

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection used by Express and Prisma |
| `PORT` | Express port, default `4000` |
| `BETTER_AUTH_URL` | Browser-facing frontend origin, default `http://localhost:3000` |
| `BETTER_AUTH_SECRET` | Locally generated session secret |
| `S3_REGION` | Object storage region |
| `S3_ENDPOINT` | Custom endpoint for services such as DigitalOcean Spaces |
| `S3_BUCKET` | Private bucket name |
| `S3_ACCESS_KEY_ID` | Application storage access key |
| `S3_SECRET_ACCESS_KEY` | Application storage secret |
| `BACKEND_URL` | Express origin used by Next.js rewrites |
| `LABSYNC_DB_PORT` | Optional host port for the Compose PostgreSQL service |
| `TEST_DATABASE_URL` | Optional PostgreSQL maintenance URL used by integration tests |

### Object storage setup

Use a private bucket that has never had versioning enabled. Set the `S3_*` variables in `backend/.env` before starting the API. For AWS S3, leave `S3_ENDPOINT` empty; for a compatible provider, supply its service endpoint. The application identity needs `s3:GetObject`, `s3:PutObject` and `s3:DeleteObject` for `projects/` and `staging/projects/`, plus `s3:ListBucket` and `s3:GetBucketVersioning` on the bucket. A missing object must return 404, not an ambiguous access-denied response.

In the bucket's CORS settings, allow the actual frontend origin (normally `http://localhost:3000`), PUT and GET requests and the headers required by the signed requests (including `Content-Type`). Keep the bucket private; CORS does not grant storage access. See the [storage setup and recovery guide](docs/public/resource-management-handoff.md) for the full policy and lifecycle requirements.

Run the policy check with the actual application identity. Configure the staging lifecycle separately using an administrator identity with the required lifecycle permissions.

```sh
cd backend
node scripts/verify-storage-policy.mjs
node scripts/configure-staging-lifecycle.mjs --apply
```

The lifecycle command uses an administrator identity and expires `staging/` objects after one day. Do not grant the ordinary application identity administrator privileges just to run this command. Restore the restricted application credentials before running the API or cleanup job. These commands configure or verify the selected bucket; committing them does not configure a cloud service. The grading bucket is a private AWS S3 bucket in Canada (Central), with public access blocked, versioning never enabled, browser CORS configured, and a one-day expiration rule for staging objects. These settings were applied through AWS CLI. A restricted IAM identity is used for application access.

Run cleanup for retained deletion tombstones from a trusted scheduled job.

```sh
cd backend
npm run build
node scripts/retry-resource-cleanup.mjs --apply
```

**Credentials sent to TA.** The password-protected credentials archive and its password were sent separately on December 6, 2026 (Toronto time). Use the most recent credentials email from the team. Copy the supplied `S3_*` settings into `backend/.env`; no real credentials are included in this repository.

### Cloud storage verification

The final application was tested locally against the actual AWS S3 bucket on December 6, 2026 (Toronto time), using a dedicated IAM identity rather than administrator credentials.

| Check | Result |
| --- | --- |
| AWS CLI storage checks | Passed: upload, copy to permanent key, MIME preservation, download integrity, deletion and missing-object 404 |
| Application storage policy script | Passed: bucket versioning and missing-object 404 |
| Clean PostgreSQL setup | Passed: six migrations and seed |
| Browser resource workflow | Passed: project and experiment creation, CSV upload, download and removal from the resource list |
| Download integrity | Passed: byte-for-byte comparison (`cmp`) with the original 45-byte CSV |

These results cover the observed storage workflow, not every possible cloud failure scenario. See the [resource management guide](docs/public/resource-management-handoff.md#final-cloud-storage-verification) for details.

### Build and test

With PostgreSQL running, execute the complete repository checks.

```sh
npm run build
npm test
```

If PostgreSQL uses a non-default host port, keep `LABSYNC_DB_PORT` set or supply `TEST_DATABASE_URL` for the PostgreSQL maintenance database using a role with `CREATEDB` permission.

The backend test suite creates and drops isolated databases. It covers migrations, authentication, permissions, calendar persistence, candidate ranking, SSE behavior, resource publication, storage failure recovery, and concurrent file operations. The frontend suite covers navigation, project-access loss, candidate-state recovery, calendar events, and retry behavior. GitHub Actions runs the frontend production build and the full test command for every pull request and push to `main`.

The [CI run for the final application revision](https://github.com/lihangxu2025-jpg/LabSync/actions/runs/47479297924) passed the frontend production build and repository test command. The [subsequent documentation revision](https://github.com/lihangxu2025-jpg/LabSync/actions/runs/47687906550) also passed CI. To reproduce the main user flows manually, use two accounts in separate browser profiles:

1. [Create and join a project](#create-local-demo-accounts-and-memberships), then submit overlapping availability as both members. Refresh the page to check persistence, then compare the 30-, 60-, and 90-minute results.
2. Propose a meeting in one browser and check that it appears in the other without refreshing. Cancel it as the proposer and verify that the other account cannot cancel a meeting it does not own.
3. Create an experiment and upload a small test file. Filter the list, download the file, compare its contents with the original, and confirm the second browser sees the change. Delete it as its uploader, and verify that it no longer appears in either browser.
4. Check a signed-out request and a request from a registered non-member: protected endpoints should reject them. If a cloud storage operation fails, check that incomplete files are not visible as available resources.

Stop the servers with `Ctrl+C`. Retain PostgreSQL data for the next run with the following command.

```sh
docker compose stop db
```

## API Documentation

Project APIs require a Better Auth session. Project-specific reads and writes also require current project membership. Project creation, joining, and calendar writes require the trusted frontend origin.

| Method | Endpoint | Purpose |
| --- | --- | --- |
| `*` | `/api/auth/*` | Better Auth sign-up, sign-in, session, and sign-out |
| `GET` | `/api/demo/project` | Read the seeded project's public metadata |
| `GET` | `/api/projects` | List projects the signed-in user belongs to |
| `POST` | `/api/projects` | Create a project from `name` and optional `description`, and add the creator |
| `POST` | `/api/projects/join` | Join a project with `inviteCode` |
| `GET` | `/api/projects/:projectId` | Read the project details and invite code as a member |
| `GET` | `/api/projects/:projectId/members` | List current project members |
| `GET` | `/api/projects/:projectId/events` | Open the authenticated SSE stream |
| `GET` | `/api/projects/:projectId/experiments` | List experiments |
| `POST` | `/api/projects/:projectId/experiments` | Create an experiment |
| `DELETE` | `/api/projects/:projectId/experiments/:experimentId` | Delete an eligible experiment |
| `GET` | `/api/projects/:projectId/resources` | List resources with optional `experimentId` and `type` filters |
| `POST` | `/api/projects/:projectId/resources/uploads` | Create a pending resource and signed upload URL |
| `POST` | `/api/projects/:projectId/resources/:resourceId/complete` | Verify and publish an uploaded object |
| `GET` | `/api/projects/:projectId/resources/:resourceId/download` | Create a signed download URL |
| `DELETE` | `/api/projects/:projectId/resources/:resourceId` | Delete a resource owned by the current user |
| `GET` | `/api/projects/:projectId/calendar?weekStart=YYYY-MM-DD` | Read one week's roster, availability, and meetings |
| `PUT` | `/api/projects/:projectId/calendar/availability` | Replace the current member's weekly submission |
| `GET` | `/api/projects/:projectId/calendar/candidates` | Rank meeting candidates by week, duration, and invitees |
| `POST` | `/api/projects/:projectId/calendar/meetings` | Save a proposed meeting |
| `DELETE` | `/api/projects/:projectId/calendar/meetings/:meetingId` | Cancel a meeting proposed by the current user |

For request contracts, implementation files and regression tests, see the [engineering and source map](docs/README.md).

## Deployment Information

The final project is configured for reproducible local evaluation. It does not include a public production deployment. PostgreSQL runs through Docker Compose. File transfers for evaluation use the configured private AWS S3 bucket; other S3-compatible providers remain configurable through the documented environment variables. A production deployment would also need HTTPS, a strong Better Auth secret, private database networking, the verified storage policy, the staging lifecycle rule, and a scheduled deletion-cleanup job.

## AI Assistance & Verification

We used AI to talk through design questions during development. The example in [`ai-session.md`](ai-session.md) is from the meeting results page: after an SSE notification triggers a new request, what should happen if that request fails, and how to stop a late response for an earlier week from replacing the current one.

We kept the AI's main idea of treating a first load and a background refresh differently. Its answer only covered temporary failures, so we added our own handling for invalid filters and lost access, and matched each response to the week, meeting length and invitees instead of the week alone. These cases are covered by the frontend tests in [`candidate-view.test.mts`](frontend/test/candidate-view.test.mts).

We reviewed suggestions against the project requirements and checked the implementation using PR reviews, production builds, PostgreSQL integration tests and multi-user browser checks.

## Individual Contributions

The summary below reflects the final implementation and Git history.

- **Lihang Xu** established the frontend and backend foundation, PostgreSQL and Prisma setup, project membership, experiment and resource APIs, S3 signed transfers, recoverable publication and deletion, storage-policy scripts, and resource integration tests.
- **Zhuoxin Liu** implemented the weekly availability editor, half-hour grid interaction and validation, connected meeting suggestions to the calendar, addressed calendar review feedback, and redesigned the full-width weekly calendar interface.
- **Chengxi Xiong** implemented full-duration overlap and candidate ranking, the detailed results experience, login and return navigation, shared project navigation, project-access recovery, and final ranking and resource usability fixes.
- **Jinxi Hu** implemented proposed-meeting and authenticated SSE integration, reconnect and missed-update recovery, resource live updates, state-preserving refresh behavior, UI integration fixes, and final cross-feature review and merge work. Additional contributions included account sign-up, project creation, and joining projects with invite codes.

All members reviewed integration changes, tested the end-to-end workflow, resolved merge conflicts, prepared presentation material, and helped stabilize the final branch.

## Lessons Learned and Concluding Remarks

The largest challenge was integrating independently developed resource and scheduling modules without losing state, permissions, or visual consistency. A shared project layout and a same-origin API let the two workflows work as one application. The project also showed that real-time notifications need recovery logic. An SSE message can be missed, so every connection and reconnect must read the current data from the REST API again.

Duration-aware scheduling required more than detecting interval overlap. Each candidate must cover the complete requested length for every counted attendee. File storage introduced a different consistency problem because database transactions cannot include S3 operations. Staging keys, row locks, idempotent confirmation, persistent deletion tombstones, and scheduled cleanup made failures retryable without exposing incomplete files.

LabSync now brings shared laboratory files and meeting coordination into one workflow. Future work could add calendar export, recurring meetings, confirmed-meeting records, and resource attachments on meeting details.

## Video Demo

https://drive.google.com/file/d/16ARLBJltvwHsImG_Mk5taJzxvvWEdWwZ/view?usp=drive_link
