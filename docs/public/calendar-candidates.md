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

The candidate service calls `readCalendar()` to load the calendar from its own database snapshot, then calls `rankMeetingCandidates`. Each invitee's intervals are merged so back-to-back intervals count as continuous. A start time is evaluated every 30 minutes from the Toronto Monday midnight, and the meeting must end by the next Monday midnight. An invitee counts only when one merged interval covers the whole meeting. Starts with no available invitee are omitted. [Candidate calculation](../../backend/src/calendar/candidates.ts) · [Service](../../backend/src/calendar/service.ts)

Candidates are ordered by full attendance first, then by more attendees, then by the earlier start. If A is free from 10:00 to 11:00, B from 10:30 to 11:30, and C from 11:00 to 12:00, a one-hour meeting at 10:30 has only B available for the whole hour, although A and C each cover half of it.

Stepping uses absolute time. Because Toronto offsets are whole hours, every start lands on `:00` or `:30` local time. The fall-back week has 169 hours and 338 possible half-hour starts.

| Response field | Meaning |
| --- | --- |
| `durationMinutes`, `inviteeIds` | The evaluated duration and the sorted, de-duplicated invitees. |
| `hasFullAttendance` | `false` when no start in the week lets every invitee attend. The client should state this explicitly. |
| `candidates[].startsAt`, `endsAt` | Meeting start and end as UTC ISO 8601 timestamps. |
| `candidates[].availableUserIds`, `unavailableUserIds` | Sorted invitees who can and cannot attend the full meeting. Members without a submission are unavailable. |
| `candidates[].fullAttendance` | `true` when every invitee can attend. |

`evaluateAttendance` returns the same attendance split for one specific meeting. Proposed-meeting submission can use it to recheck attendance against the current data instead of trusting the browser preview.

Members without a submission count as unavailable for ranking. The PR #7 results page reads `hasSubmitted` from the weekly calendar to label them as not yet replied. If a member submits between the two reads, the page can combine newer reply status with older attendance. [Issue #8](https://github.com/lihangxu2025-jpg/LabSync/issues/8)

## Scope of this delivery

This endpoint ranks candidates within one calendar week. It is a stage toward the proposal's poll workflow, not the complete workflow.

- A meeting must end by the next Monday midnight. A 30-minute meeting at Sunday 23:30 can be suggested, but a 60-minute meeting at that time cannot.
- The proposal allows a range of up to 14 days, a daily time window, and durations of 30, 60, or 90 minutes. This endpoint covers one week, has no daily window, and accepts any multiple of 30 up to 1440 minutes.
- Poll creation, invitee responses, and meeting confirmation are not part of this delivery.

## Planned refactor for PR #5 and PR #6

This refactor unifies availability coverage for the **single-week** calendar and candidate endpoints and addresses inconsistent candidate and reply snapshots. PR #6 calls `readCalendar()` to load proposed meetings and compute PR #5's `overlapSegments`, then merges the raw intervals by member to evaluate full-duration attendance. PR #7 reads reply status from a separate calendar request. [Calendar service](../../backend/src/calendar/service.ts) · [Issue #8](https://github.com/lihangxu2025-jpg/LabSync/issues/8)

### Development order

1. **Share the read.** Authorize membership and read the roster, weekly submission status, and availability intervals in a `RepeatableRead` transaction. Each endpoint uses its own request snapshot. The weekly calendar also reads `MeetingSlot` within its transaction.
2. **Share the full-duration coverage check.** Compute PR #5's `overlapSegments` once before enumerating candidates. Intersect the invitees with the available members in every segment that intersects the half-open meeting window, checking that the entire window is continuously covered. Any gap leaves the full-duration attendance list empty. Reuse the check in candidate ranking and `evaluateAttendance`. Remove the candidate-specific merge after verifying equivalence. [Overlap calculation](calendar-overlap.md)
3. **Return submission status in the candidate snapshot.** Add `members` to the candidate response with each project member's `userId`, `name`, and weekly `hasSubmitted`. The submission row determines the status, including an empty submitted list. Rank candidates and populate these fields from the same read.
4. **Update the PR #7 result cards.** Render full-duration attendance, unavailability, and pending replies using the member status and attendance data in one candidate response. The calendar request can still load or refresh the roster for the filters.

### Acceptance criteria

- **Reads and authorization.** Query logs confirm that only the weekly calendar reads `MeetingSlot`. Its proposed meetings and availability come from the same transaction. Verify project and week isolation, `401` for missing sessions, `403` for non-members, and `400` for invalid invitees.
- **Algorithm and API parity.** Compare overlap and candidate outputs before and after the refactor. Preserve existing response fields, UTC timestamps, member ID order, ranking, `hasFullAttendance`, and `limit`. Cover adjacent `{A, B}` and `{B, C}` segments, gaps at either end or in the middle, week boundaries, and Toronto's skipped and repeated daylight saving hours.
- **Issue #8 regression.** Let the candidate request read before B replies, then save availability covering the entire meeting for B and return a weekly calendar response containing the new submission. The old candidate still shows B as not yet replied. After refreshing candidates, B appears as available for the full meeting. A member who submitted an empty list appears as unavailable.

This refactor is planned. The service currently follows the calculation described above.

## Follow-up development

| Work | Scope |
| --- | --- |
| Cross-week matching | Support the proposal's date range of up to 14 days. Read the involved weeks and apply continuous coverage to candidates that cross week boundaries. |
| Daily windows | Let the organizer set eligible time windows in Toronto local time. Define how windows that cross midnight and daylight saving transitions are handled. |
| Meeting confirmation | At confirmation, check the poll revision and recompute attendance from current availability in the write transaction. Check conflicts with confirmed meetings and prevent duplicate confirmations for the same poll. |

## Verification

All 26 tests passed with `npm test` against Docker Compose PostgreSQL 18. Unit tests cover the full-duration requirement, the ranking order, the empty result, back-to-back intervals, the range end, query validation, a fixed-seed comparison of `evaluateAttendance` with the frontend preview rule (restated in the test, since the frontend is not written yet) over 19,200 generated meetings with asserted counts of multi-member overlaps, back-to-back intervals, and gaps, and the fall-back week, including the repeated hour in the overlap calculation. The integration test covers explicit and default invitees, `limit`, project isolation, and the `400`, `401`, and `403` responses. [Unit tests](../../backend/test/calendar-candidates.test.mjs) · [Integration tests](../../backend/test/support/calendar-availability.mjs)

Postman CLI sent six requests through the local Next.js rewrite, and all 13 assertions passed. A was available 10:00–12:00 and B was available 10:30–11:30. The 60-minute starts ranked 10:30 (A and B), 10:00 (A), and 11:00 (A) in Toronto local time. With C on the default roster and no submission from C, `hasFullAttendance` was `false`. `limit=1` kept the 10:30 candidate and listed C as unavailable. A 180-minute query returned an empty list, and a request without a session returned `401`.
