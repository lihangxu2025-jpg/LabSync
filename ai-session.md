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
