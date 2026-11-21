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

Members without a submission count as unavailable for ranking. The results page should use `hasSubmitted` from the calendar read to show them as not yet replied, so that a missing response is not read as a confirmed absence.

## Scope of this delivery

This endpoint ranks candidates within one calendar week. It is a stage toward the proposal's poll workflow, not the complete workflow.

- A meeting must end by the next Monday midnight. A 30-minute meeting at Sunday 23:30 can be suggested, but a 60-minute meeting at that time cannot.
- The proposal allows a range of up to 14 days, a daily time window, and durations of 30, 60, or 90 minutes. This endpoint covers one week, has no daily window, and accepts any multiple of 30 up to 1440 minutes.
- Poll creation, invitee responses, and meeting confirmation are not part of this delivery.

## Planned refactor for PR #5 and PR #6

PR #6 calls `readCalendar()`, which loads proposed meetings that intersect the week along with their creators and runs PR #5's `computeOverlapSegments()`. Candidate ranking uses the roster and raw availability records, then merges those records by member and checks full-duration attendance at each start. The result is an extra proposed-meeting lookup and two calculations over the same availability records. [Calendar service](../../backend/src/calendar/service.ts)

1. Share the project membership check and availability reads between the two endpoints. Keep `RepeatableRead` and a separate snapshot per request. The weekly calendar reads proposed meetings in the same transaction as availability. The candidate endpoint reads the roster and availability only.
2. Use PR #5's `overlapSegments` as the shared availability representation. Compute the segments once before enumerating candidates. Start each half-open meeting window with the invitee set and intersect it with the `availableUserIds` of every segment that covers part of the window. Any uncovered time inside the window, including a gap at either end, leaves no full-duration attendees. For example, a meeting spanning consecutive `{A, B}` and `{B, C}` segments can only be attended in full by B. Reuse the coverage check in `evaluateAttendance` and remove the candidate-specific merge once equivalence is verified. [Overlap calculation](calendar-overlap.md)
3. Verify the existing API contracts and compare results before and after the refactor. Preserve response fields, authorization, ID ordering, candidate ranking, and `limit` behavior. Cover changes to the available member set, adjacent segments, gaps, missing submissions, week boundaries, and both daylight saving transitions. Check the database query log to confirm that candidate requests skip `MeetingSlot`.

This refactor is planned. The service currently follows the calculation described above.

## Verification

All 26 tests passed with `npm test` against Docker Compose PostgreSQL 18. Unit tests cover the full-duration requirement, the ranking order, the empty result, back-to-back intervals, the range end, query validation, a fixed-seed comparison of `evaluateAttendance` with the frontend preview rule (restated in the test, since the frontend is not written yet) over 19,200 generated meetings with asserted counts of multi-member overlaps, back-to-back intervals, and gaps, and the fall-back week, including the repeated hour in the overlap calculation. The integration test covers explicit and default invitees, `limit`, project isolation, and the `400`, `401`, and `403` responses. [Unit tests](../../backend/test/calendar-candidates.test.mjs) · [Integration tests](../../backend/test/support/calendar-availability.mjs)

Postman CLI sent six requests through the local Next.js rewrite, and all 13 assertions passed. A was available 10:00–12:00 and B was available 10:30–11:30. The 60-minute starts ranked 10:30 (A and B), 10:00 (A), and 11:00 (A) in Toronto local time. With C on the default roster and no submission from C, `hasFullAttendance` was `false`. `limit=1` kept the 10:30 candidate and listed C as unavailable. A 180-minute query returned an empty list, and a request without a session returned `401`.
