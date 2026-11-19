# Calendar Availability Overlap

Phase 3 adds `overlapSegments` to the weekly calendar so the client can highlight times that satisfy a member filter. The database stores interval endpoints. The API returns intervals and the client maps them to its fixed 48 half-hour cells per day. [Weekly availability API](calendar-availability.md) · [中文开发者文档](../internal/calendar-overlap.zh-CN.md)

## Computing overlap

`GET /api/projects/:projectId/calendar?weekStart=YYYY-MM-DD` computes overlap from the same availability rows returned in `availability`. It uses the requested project and week after the existing membership check. Calculation takes place after the read transaction closes, using the intervals already loaded from that snapshot. Each response reflects the availability saved when that read began. [Calendar service](../../backend/src/calendar/service.ts)

`computeOverlapSegments` sorts interval boundaries by instant. A start increments a member's active count and an end decrements it. The function groups changes at the same instant before emitting the span to the next boundary. This keeps a member active through overlapping intervals and gives each member at most one entry in a span. Because intervals include the start and exclude the end, two members whose intervals only touch have no shared availability at that boundary. [Overlap calculation](../../backend/src/calendar/overlap.ts)

The response orders segments by start time and sorts `availableUserIds` within each segment. Adjacent spans merge when they have exactly the same members. Spans with one active member are included. Gaps with zero active members are omitted, and a week without any intervals returns `[]`.

For example, if A is free from 10:00 to 11:00, B from 10:30 to 11:30, and C from 11:00 to 12:00, the segments contain A, A and B, B and C, and C in that order. The two middle segments remain separate because the membership changes at 11:00.

| `overlapSegments` field | Meaning |
| --- | --- |
| `startsAt` | Inclusive start, serialized as a UTC ISO 8601 timestamp. |
| `endsAt` | Exclusive end, serialized as a UTC ISO 8601 timestamp. |
| `availableUserIds` | Unique, sorted member IDs that cover the whole segment. |

## Half-hour validation and client usage

`PUT /api/projects/:projectId/calendar/availability` checks both endpoints in `America/Toronto`. Minutes must be `00` or `30`, with zero seconds and milliseconds. The server resolves the input's UTC offset before checking alignment in Toronto. If either endpoint is off the grid, the API returns `400` before it starts the replacement transaction. [Availability validation](../../backend/src/calendar/time.ts)

The client maps `availability`, `meetingSlots`, and `overlapSegments` to the visible grid using the response's `timeZone`. Use the overlap member IDs for local filters. After saving availability, fetch the week's calendar again to see the recalculated segments. For a meeting that spans several cells, the intersection of those cells' available members gives the set that can attend the whole meeting. The grid mapping and meeting preview are part of the frontend plan. [Calendar plan](../internal/availability-calendar-plan.zh-CN.md#第三阶段具体实现方案)

## Verification

All 17 tests passed with `npm test` against Docker Compose PostgreSQL 18. Unit tests cover shared boundaries, gaps, duplicate and nested intervals, and changes in member lists. Integration tests cover Toronto half-hour alignment, project and week isolation, and recalculation after replacement or clearing a submission. [Unit tests](../../backend/test/calendar-overlap.test.mjs) · [Integration tests](../../backend/test/support/calendar-availability.mjs) · [Docker test setup](../../README.md#backend-integration-tests)
