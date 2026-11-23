# Weekly Availability and Calendar API

Phase 2 lets project members replace their own availability for a week and read their group's calendar. It uses the PostgreSQL tables and Better Auth sessions introduced in Phase 1. The Phase 3 guide describes overlap segments and the current half-hour validation rule. [Phase 1 developer guide](calendar-backend-foundation.md) · [Phase 3 developer guide](calendar-overlap.md) · [中文开发说明](../internal/calendar-availability.zh-CN.md)

## Requests and authorization

| Endpoint | Behavior | Success response |
| --- | --- | --- |
| `PUT /api/projects/:projectId/calendar/availability` | Replaces the signed-in member's complete set of intervals for the requested week and project. | `200` with `weekStart`, normalized `intervals`, and `updatedAt`. |
| `GET /api/projects/:projectId/calendar?weekStart=2026-11-23` | Reads the project's calendar for the requested week. | `200` with `projectId`, `weekStart`, `timeZone`, `members`, `availability`, and `meetingSlots`. |

Next.js forwards same-origin `/api` requests to Express. Both routes use `requireProjectMember` to authorize the project ID from the path and the user ID from the session. A missing or expired session returns `401`. An authenticated nonmember receives `403`. The `PUT` also requires an `Origin` header equal to the origin of `BETTER_AUTH_URL`. Include the session cookie and that header when testing the write API manually. Invalid input returns `400` with a JSON `error` field. [Calendar routes](../../backend/src/calendar/routes.ts) · [Project authorization](../../backend/src/project-access.ts)

## Time validation and normalization

This request stores an interval from 10:00 to 11:00 Toronto time on November 24, 2026. `weekStart` is the Monday date of the requested week. Interval endpoints are ISO 8601 timestamps with `Z` or an explicit UTC offset. Phase 3 requires alignment to a Toronto half hour, including zero seconds and milliseconds. Responses serialize instants in UTC. [Half-hour validation](calendar-overlap.md#half-hour-validation-and-client-usage)

```json
{
  "weekStart": "2026-11-23",
  "intervals": [
    { "startsAt": "2026-11-24T10:00:00-05:00", "endsAt": "2026-11-24T11:00:00-05:00" }
  ]
}
```

The backend validates the Monday date and converts both local Monday midnights in `America/Toronto` independently. A week can therefore span 167 or 169 hours when daylight saving time changes. Each interval must end after it starts and fit entirely within the week. It may cross midnight or end exactly at the next week's start. Validated intervals are sorted by start time, then duplicates, overlaps, and adjacent intervals in the same submission are merged. [Week boundaries and normalization](../../backend/src/calendar/time.ts)

## Weekly replacement and transactions

1. One `AvailabilitySubmission` is identified by `(projectId, weekStart, userId)`. Its `AvailabilityInterval` rows reference the submission ID.
2. The write transaction locks the membership row against deletion and uses PostgreSQL `INSERT … ON CONFLICT DO UPDATE` to acquire a write lock on the submission. The unique key serializes competing writes, including concurrent first submissions.
3. The same transaction deletes the old intervals, inserts the normalized intervals, and saves the update timestamp. The last successful commit determines the complete list. A failure rolls back the list and timestamp together.

Clients send their entire current weekly list on every save. If an earlier submission contains Tuesday and Thursday and the next request contains Tuesday only, the saved list contains Tuesday only. An empty array removes all intervals and keeps the submission row to record that the member has responded. [Prisma schema](../../backend/prisma/schema.prisma) · [Write transaction](../../backend/src/calendar/service.ts)

## Reading and displaying the calendar

The `GET` reads the roster, availability, and proposed meeting slots in one `Repeatable Read` transaction, so all returned data comes from the same PostgreSQL snapshot.

| Response field | Client usage |
| --- | --- |
| `members` | Each member has `userId`, `name`, and `hasSubmitted`. An empty submission has `hasSubmitted: true`. A member who has yet to submit has `hasSubmitted: false`. |
| `availability` | Each row has `userId`, `startsAt`, and `endsAt`. The API orders rows by start time and user ID. |
| `meetingSlots` | Each row has `id`, `createdBy`, `createdByName`, `startsAt`, and `endsAt`. The API includes a slot when its start is before the end of the week and its end is after the start of the week. A slot spanning a boundary keeps its original timestamps on both weeks, and the client can clip it for display. |

Use the response's `timeZone` to display times and read the calendar again after saving. The APIs use the existing schema, session configuration, and project membership rules. [Calendar query](../../backend/src/calendar/service.ts)

## Docker integration tests

Start PostgreSQL and run the suite from the repository root. The suite uses separate temporary databases and reads the Compose port from `LABSYNC_DB_PORT` in the shell or root `.env`.

```sh
docker compose up -d --wait db
npm test
```

All 12 tests passed with Docker Compose and PostgreSQL 18. The suite uses real login cookies and the Next.js rewrite to verify multi-member reads and writes, empty submissions, validation, project isolation, daylight saving boundaries, and meetings that span weeks. It checks that concurrent saves produce a complete list from one request and that a forced insert failure preserves the previous intervals and timestamp. [Integration cases](../../backend/test/support/calendar-availability.mjs) · [Local test configuration](../../README.md#backend-integration-tests)
