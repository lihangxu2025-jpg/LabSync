# Calendar Backend Foundation

Phase one establishes the database and project authorization for the LabSync calendar. Each `Project` represents one scheduling group. The current API supports email and password sessions and protected project member lists. The next phase adds weekly availability submission and calendar reads. Overlap calculation, proposed meeting submission, live updates, and the calendar UI follow in later phases.

## Sessions and project access

Next.js forwards same-origin `/api` requests to Express. `POST /api/auth/sign-up/email` and `POST /api/auth/sign-in/email` issue a Better Auth session cookie. For manual testing, configure `BETTER_AUTH_SECRET` and use the frontend origin for `BETTER_AUTH_URL`. After registering test users, add their memberships in the local development database. [Local setup](../../README.md#project-member-api)

`GET /api/projects/:projectId/members` checks the session and looks up `ProjectMember` using the project ID from the path and the user ID from the session. On success, the response contains `members`, an array of objects with `userId` and `name`. The response uses `Cache-Control: no-store`. [Project authorization source](../../backend/src/project-access.ts)

| HTTP status | Meaning |
| --- | --- |
| `200` | The authenticated user belongs to the project. |
| `401` | The session is missing or invalid, including an expired session. |
| `403` | The authenticated user has no membership for the requested project. |
| `503` | Session authentication has not been configured. |

## Database relationships

| Record | Ownership and constraint |
| --- | --- |
| `ProjectMember` | The `(projectId, userId)` primary key gives a user one membership per project. The same user may join multiple projects. |
| `AvailabilitySubmission` | Belongs to a specific project membership. The project, week, and user are unique together. A submission with zero intervals represents an explicit response with no availability. |
| `AvailabilityInterval` | Belongs to one weekly submission. Each start time is unique within that submission. |
| `MeetingSlot` | Belongs to a project and references the submitting user through `createdBy`. The database preserves the author reference while the slot exists. |

The migration adds the Better Auth and calendar tables to the existing scaffold. PostgreSQL stores the week start as `DATE` and each interval boundary as `timestamptz`. Check constraints require the end of each availability interval and proposed meeting slot to follow its start. [Prisma schema](../../backend/prisma/schema.prisma), [Foundation migration](../../backend/prisma/migrations/20261114000000_add_calendar_foundation/migration.sql)

## Integration testing

Start PostgreSQL and run `npm test` from the repository root. The suite builds the backend, creates separate databases for fresh installation and scaffold upgrades, and starts Express and Next.js on temporary loopback ports. It generates its own session secret and removes the databases and temporary Next.js directories on completion. Set `TEST_DATABASE_URL` when using a different PostgreSQL instance or credentials. [Test setup](../../README.md#backend-integration-tests)

The tests apply migrations to an empty database, upgrade an existing scaffold while preserving its project, and rerun migration deployment. They also register and sign in through the Next.js rewrite, verify member lists and cross-project isolation with two groups, check missing and expired sessions, and exercise the database constraints for duplicate submissions, missing membership, and invalid intervals. [Test suite](../../backend/test/calendar-foundation.test.mjs)
