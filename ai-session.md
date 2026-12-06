# AI Interaction Record

## Session 1: Keeping meeting suggestions correct after a live update

### Prompt

> I receive an SSE notification and request the candidate results again. If that request fails, should I clear the existing results? And if the user switches to the next week before an older request returns, how do I stop it from overwriting the new week's results?

### AI Response

Treat the SSE message only as a signal to fetch again. If the first load fails, show an error, because the page has nothing to display yet. If a background refresh for the same week fails, keep the last successful results. Tag every request with the project and week it was made for, and when it returns, check that it still matches the current page before updating the results.

### Our decision and verification

- The useful part was separating the first load from a background refresh. A failed first load shows an error with Try again, since there is nothing to show yet. A failed background refresh keeps the last successful results for the same week, because clearing the list after one network error could make users think no meeting time was available.
- The answer only covered temporary failures. When the filters are invalid we clear the suggestions, and after a 401 or 403 we also stop listening for updates. Matching by week alone was not enough either, so each request is keyed by week, meeting length and invitees. Otherwise last week's results could appear under the next week and someone could book the wrong date.
- We checked this with the tests in [`candidate-view.test.mts`](frontend/test/candidate-view.test.mts): a failed background refresh, a failed first load, invalid filters, 401 and 403 responses, and older results never being shown for new filters. The logic is in [`candidate-view.ts`](frontend/src/lib/candidate-view.ts).

## Session 2: Cleaning up an S3 copy after a database timeout

### Prompt

> When I confirm an upload, the database transaction can time out while S3 is still copying the file. If I delete the resource and the copy finishes afterward, how do I make sure the file gets cleaned up?

### AI Response

Keep the resource marked `DELETING` so a later cleanup pass can still find its S3 key. The copy can keep running after the database transaction times out, even if a delete request has already succeeded. Test this by delaying the copy until after the first delete.

### Our decision and verification

- Before the fix, a successful delete removed the database row. If the copy finished later, the file could reappear in S3 and we would have lost the key we needed to clean it up.
- We kept the `DELETING` row after a successful delete and after each cleanup run. That keeps the resource hidden and leaves the key available for another cleanup pass. [Resource cleanup guide](docs/public/resource-management-handoff.md#downloading-and-deleting)
- We checked this by delaying the mocked S3 copy past the transaction timeout and deleting the resource. The test checks that a second `DELETE` sends requests to remove both the staged and published objects and leaves the `DELETING` row in place. [Backend regression test](backend/test/resources.test.mjs#L1164)

## Session 3: Saving availability from the weekly calendar

### Prompt

> I want users to click or drag across half-hour cells to mark when they're free. How should I turn those selections into time ranges for the API and restore them when users open the same week again?

### AI Response

Keep track of the selected cells while the user edits. On save, merge adjacent cells into time ranges and send the complete list for that week. When the week loads again, select the cells covered by the saved ranges.

### Our decision and verification

- We reused the weekly availability API. Selecting the 10:00 and 10:30 cells saves one range from 10:00 to 11:00. When the user opens that week again, the editor reads the saved range and selects both cells. [Availability editor](frontend/src/app/projects/%5BprojectId%5D/calendar/availability/availability-editor.tsx#L141)
- The API integration test checks that adjacent ranges merge and a new save replaces the member's previous selections for that week. It also checks that clearing all selections still records that the member replied. [Availability integration test](backend/test/support/calendar-availability.mjs#L63)
