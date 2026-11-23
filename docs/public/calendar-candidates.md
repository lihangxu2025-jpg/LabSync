# Meeting Candidates and Ranking

The candidates endpoint implements the proposal's explainable meeting matching. Given a week, a meeting duration, and the invitees, the server evaluates every half-hour start and ranks the meetings that invitees can attend for the full duration. Each candidate lists who can and cannot attend. [Calendar overlap](calendar-overlap.md) · [中文开发者文档](../internal/calendar-candidates.zh-CN.md)

## Request

`GET /api/projects/:projectId/calendar/candidates?weekStart=YYYY-MM-DD&durationMinutes=60` uses the same session and project membership checks as the weekly calendar. [Calendar routes](../../backend/src/calendar/routes.ts)

| Query parameter | Rule |
| --- | --- |
| `weekStart` | Required. A Monday date, validated as in the calendar read. |
| `durationMinutes` | Required. A multiple of 30 from 30 to 1440. |
| `userIds` | Optional comma-separated member IDs. Defaults to the whole roster. Duplicates count once. An ID outside the project returns `400`. |
| `limit` | Optional, from 1 to 100. Defaults to 10. |

A missing or expired session returns `401`, a non-member returns `403`, and invalid input returns `400`.

## Calculation and ranking

The candidate service calls `readWeekSnapshot()` inside its own `RepeatableRead` transaction. It rechecks membership and reads the roster, this week's reply status, and the availability intervals; it does not read proposed meetings. After the transaction it builds PR #5's `overlapSegments` once and passes them to `rankMeetingCandidates`, which reuses them for every start. A start time is evaluated every 30 minutes from the Toronto Monday midnight, and the meeting must end by the next Monday midnight. Each start calls `attendanceFromSegments`. Starts with no available invitee are omitted. [Candidate calculation](../../backend/src/calendar/candidates.ts) · [Service](../../backend/src/calendar/service.ts)

`attendanceFromSegments` enforces two rules. Time: walking forward from the meeting start through the intersecting segments must reach the meeting end without a gap. The sweep omits spans where nobody is free, so a gap at the start, in the middle, or at the end leaves the full-duration list empty. Members: an invitee must appear in every intersecting segment, including when the meeting starts inside one segment and ends inside another. A segment that ends exactly at the start or begins exactly at the end is ignored. If A and B are free 10:00–10:30 and B and C 10:30–11:00, only B can attend a one-hour meeting at 10:00. If A is free 10:00–10:30 and 11:00–11:30 and nobody is free in between, nobody can attend 90 minutes at 10:00.

Candidates are ordered by full attendance first, then by more attendees, then by the earlier start. If A is free from 10:00 to 11:00, B from 10:30 to 11:30, and C from 11:00 to 12:00, a one-hour meeting at 10:30 has only B available for the whole hour, although A and C each cover half of it.

Stepping uses absolute time. Because Toronto offsets are whole hours, every start lands on `:00` or `:30` local time. The fall-back week has 169 hours and 338 possible half-hour starts.

| Response field | Meaning |
| --- | --- |
| `durationMinutes`, `inviteeIds` | The evaluated duration and the sorted, de-duplicated invitees. |
| `members` | Every project member's `userId`, `name`, and `hasSubmitted`, sorted by name, from the same transaction snapshot as the ranking. The whole roster is returned even when only some members are invited. `hasSubmitted` is `true` when a submission exists for the week, including an empty one. |
| `hasFullAttendance` | `false` when no start in the week lets every invitee attend. The client should state this explicitly. |
| `candidates[].startsAt`, `endsAt` | Meeting start and end as UTC ISO 8601 timestamps. |
| `candidates[].availableUserIds`, `unavailableUserIds` | Sorted invitees who can and cannot attend the full meeting. Members without a submission are unavailable. |
| `candidates[].fullAttendance` | `true` when every invitee can attend. |

`evaluateAttendance` returns the same attendance split for one specific meeting. It takes raw intervals, builds segments once, and calls the same `attendanceFromSegments`. It throws a `RangeError` when the meeting does not end after it starts. Proposed-meeting submission can use it to recheck attendance against the current data instead of trusting the browser preview. Batch ranking does not go through it.

Members without a submission count as unavailable for ranking. The PR #7 results page sends only the candidate request and explains each card with `members` from that same response. An invitee who cannot attend and has not submitted shows as "Not yet replied". One who submitted but cannot cover the whole meeting shows as "Unavailable for this time". The filter roster comes from the same `members`, and the page no longer requests the weekly calendar, so it cannot combine newer reply status with older attendance. [Issue #8](https://github.com/lihangxu2025-jpg/LabSync/issues/8) · [Card grouping](../../frontend/src/lib/candidate-attendance.ts)

## Scope of this delivery

This endpoint ranks candidates within one calendar week. It is a stage toward the proposal's poll workflow, not the complete workflow.

- A meeting must end by the next Monday midnight. A 30-minute meeting at Sunday 23:30 can be suggested, but a 60-minute meeting at that time cannot.
- The proposal allows a range of up to 14 days, a daily time window, and durations of 30, 60, or 90 minutes. This endpoint covers one week, has no daily window, and accepts any multiple of 30 up to 1440 minutes.
- Poll creation, invitee responses, and meeting confirmation are not part of this delivery.

## Refactor of PR #5 and PR #6

This refactor unified availability coverage for the **single-week** calendar and candidate endpoints and fixed inconsistent candidate and reply snapshots. Before it, PR #6 called the full `readCalendar()`, which loaded proposed meetings and computed `overlapSegments`, then merged raw intervals by member (`mergeByMember`) to check full-duration coverage. PR #7 read reply status from a separate calendar request. [Calendar service](../../backend/src/calendar/service.ts) · [Issue #8](https://github.com/lihangxu2025-jpg/LabSync/issues/8)

| Step | Implementation |
| --- | --- |
| Shared read | `readWeekSnapshot(tx, …)` rechecks membership and reads the roster, weekly submission status, and availability in the caller's transaction, without opening its own. Each endpoint uses one `RepeatableRead` transaction. `readCalendar()` also reads `MeetingSlot` in that transaction; the candidate endpoint does not. |
| Full-duration coverage | A candidate request builds `overlapSegments` once and calls `attendanceFromSegments` for each start. `evaluateAttendance` is a thin wrapper over the same check. The candidate-only `mergeByMember` and per-member coverage path were removed. `parseAvailability()` still validates and merges each submission on write. |
| Reply status from the same snapshot | The candidate response gains a top-level `members`. Other fields, parameters, status codes, UTC timestamps, member ID order, and computing `hasFullAttendance` before the `limit` cut are unchanged. |
| Result cards | The results page requests only the candidate endpoint. Cards and the filter roster both read `members` from that response. Re-checking after Clear, clearing names after `401`/`403`, ignoring stale responses during quick filter changes, and URL week sync are preserved. |

## Follow-up development

| Work | Scope |
| --- | --- |
| Cross-week matching | Support the proposal's date range of up to 14 days. Read the involved weeks and apply continuous coverage to candidates that cross week boundaries. |
| Daily windows | Let the organizer set eligible time windows in Toronto local time. Define how windows that cross midnight and daylight saving transitions are handled. |
| Meeting confirmation | At confirmation, check the poll revision and recompute attendance from current availability in the write transaction. Check conflicts with confirmed meetings and prevent duplicate confirmations for the same poll. |

## Verification

All 32 tests passed with `npm test` against Docker Compose PostgreSQL 18. `npm run build --workspace=frontend` succeeded.

- **Unit tests.** `attendanceFromSegments` cases cover member changes between adjacent segments (`{A, B}` then `{B, C}`), meetings that start and end inside segments, touching segments that are ignored, gaps at the start, middle, and end, empty input, invitee subsets and unknown invitees, Toronto's spring-forward week (167 hours, 334 half-hour starts), and a candidate that ends exactly at the week boundary. The fall-back week and repeated-hour cases remain. The fixed-seed 19,200 meetings are checked against the frontend preview rule, which reads `overlapSegments`, and also against a per-cell reference over raw intervals that neither builds segments nor merges intervals. Each round also compares full rankings for 30 to 120 minutes with that reference. [Unit tests](../../backend/test/calendar-candidates.test.mjs)
- **Integration tests.** The candidate response adds only `members` and returns the whole roster for a subset of invitees. The Issue #8 case reads candidates before B replies, then saves availability covering the whole meeting for B. A later calendar read shows B as submitted; applying it to the old candidate would label B unavailable, which reproduces the bug. Grouping the old candidate with its own `members` still shows B as "Not yet replied". After refreshing candidates, B shows as "Can attend the full meeting", and the member who submitted an empty list shows as "Unavailable for this time". The card grouping is imported from the frontend. A query-recording case confirms that candidates never query `MeetingSlot` and the calendar does. Each endpoint opens exactly one `REPEATABLE READ` transaction, and the calendar's roster, availability, and meeting reads run on one connection between its `BEGIN` and `COMMIT`. Project and week isolation and the `400`, `401`, and `403` regressions remain. [Integration tests](../../backend/test/support/calendar-availability.mjs)
- **Old versus new.** A one-off comparison, not committed, used the implementation compiled from `ccaccd5` as the baseline with identical inputs. For the pure functions, 400 generated schedules across the spring, fall, and ordinary weeks gave 11,116 rankings with 463,806 candidates, all identical, plus 20,000 identical `evaluateAttendance` results. For the service, 420 candidate responses (10,665 candidates) from one database matched exactly apart from the new `members`, with the same key order, and `members` matched the old calendar's roster status. The 8 calendar responses matched exactly. The old candidate path queried `MeetingSlot` once per request (420 times); the new path queried it 0 times.
- **Browser check.** Headless Chrome opened the results page against an isolated temporary database, backend, and Next.js dev server, and 13 checks passed. The initial load and refreshes requested only the candidate endpoint. B, with no submission, showed "Not yet replied"; C, with an empty submission, showed "Unavailable for this time". After B submitted, the loaded card stayed the same, and after a duration change B could attend the full meeting. Re-checking after Clear worked, and the roster stayed complete with one invitee selected. Week buttons updated the URL. After a `401`, no member names remained. No uncaught exceptions occurred. The `403` and quick-switch race were not reproduced in the browser; that code is unchanged.

Manual check at the PR #6 delivery: Postman CLI sent six requests through the local Next.js rewrite, and all 13 assertions passed. A was available 10:00–12:00 and B was available 10:30–11:30. The 60-minute starts ranked 10:30 (A and B), 10:00 (A), and 11:00 (A) in Toronto local time. With C on the default roster and no submission from C, `hasFullAttendance` was `false`. `limit=1` kept the 10:30 candidate and listed C as unavailable. A 180-minute query returned an empty list, and a request without a session returned `401`.
