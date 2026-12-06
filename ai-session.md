# AI Interaction Record — LabSync

[Final report](README.md) · [AI assistance and verification](README.md#ai-assistance--verification) · [Engineering documentation](docs/README.md)

The following three examples come from Lihang Xu's ChatGPT conversations during the development of LabSync in November 2026. The quoted prompts retain their original Chinese wording, with an English translation for readability. Longer AI responses are summarized. Repository links provide evidence of the resulting implementation, review and tests. These examples focus on integration and resource management, rather than trying to cover every team member's use of AI.

## Session index

| Session | Main topic |
| --- | --- |
| [1](#session-1--integrating-the-shared-backend-before-resource-development) | Shared backend integration |
| [2](#session-2--checking-whether-the-resource-review-fixes-were-complete) | Review and storage verification |
| [3](#session-3--handling-late-s3-copies-mime-types-and-bucket-versioning) | Storage failure recovery |

## Session 1 — Integrating the shared backend before resource development

**Date:** November 18, 2026  
**Evidence:** [PR #1 — Calendar Backend Foundation](https://github.com/lihangxu2025-jpg/LabSync/pull/1), [PR #4 — Experiment and Resource Management](https://github.com/lihangxu2025-jpg/LabSync/pull/4)

### Prompt

> 我应该先弄我自己的还是合并他的

English translation: Should I work on my own part first or merge his changes?

The question concerned Jinxi's backend foundation PR and Lihang's resource management work. Both modules needed the same database and authentication infrastructure.

### AI Response

The AI recommended merging the foundation PR first, updating the resource development branch from the shared code, and then implementing resource management. This would avoid developing another set of user and project membership models independently.

### What Your Team Did With It

- We used the shared Better Auth session and project membership model for resource APIs instead of creating a separate authentication mechanism. This made the calendar and resource modules use the same project access rules.
- We did not rely on the suggested merge order alone. The foundation PR documented six passing integration tests, including migration of the existing database, session handling, project isolation and database constraints. We also checked that signed-out requests returned 401 and authenticated nonmembers received 403.
- PR #4 subsequently added experiment and resource models, signed file transfers and uploader-only permissions. Its recorded checks included 52 backend tests, a frontend production build and a browser upload/download/delete workflow using local S3-compatible storage.

## Session 2 — Checking whether the resource review fixes were complete

**Date:** November 26, 2026  
**Evidence:** [PR #4 discussion and review](https://github.com/lihangxu2025-jpg/LabSync/pull/4), [resource management and storage guide](docs/public/resource-management-handoff.md)

### Prompt

> 你再仔细检查一下 是否三个comment都解决了

English translation: Please check carefully again whether all three comments have been resolved.

This was a follow-up during the review of the resource management PR, after changes had already been made in response to review feedback.

### AI Response

The AI reported that all three areas had been modified, but it did not consider them equally complete. One higher-priority fix was still partial, the recovery-related fix was largely addressed, and the S3 ListBucket permission requirement had been documented but not verified on the deployment bucket. It distinguished changes in the source code from successful verification in an actual storage environment.

### What Your Team Did With It

- We treated the review as unfinished instead of assuming that a green CI result meant every storage issue had been resolved. The resource workflow was revised and reviewed again.
- We separated temporary upload keys from published object keys. Publication recovery checks the stored object's identity, and a missing destination is distinguished from access denial. The tests cover recovery after a failed database update and explicitly check that an S3 access-denied response is not treated as a missing object.
- We added a storage-policy verification script and documented the required bucket permissions, including ListBucket. The script must be run with the actual application identity against the selected bucket. Mocked storage tests and CI do not establish that the real bucket has been configured correctly.

## Session 3 — Handling late S3 copies, MIME types and bucket versioning

**Date:** November 26, 2026  
**Evidence:** [PR #4](https://github.com/lihangxu2025-jpg/LabSync/pull/4), [resource regression tests](backend/test/resources.test.mjs), [storage implementation](backend/src/storage.ts)

### Prompt

> 能帮我解决这三个问题吗

English translation: Can you help me resolve these three issues?

The prompt followed screenshots of a new round of PR review feedback: an S3 copy could finish after the database transaction timed out, publication could lose the file's MIME type, and deleting an object in a versioned bucket could leave older versions behind.

### AI Response

The AI proposed retaining a DELETING database record so cleanup could still find a late-arriving object, preserving the original Content-Type during publication, and rejecting buckets with enabled or suspended versioning. It also suggested regression tests for delayed storage operations and MIME preservation.

### What Your Team Did With It

- The earlier design relied too heavily on the database transaction and immediate object deletion. PostgreSQL cannot undo an S3 copy that finishes after the transaction releases its lock. We retained the hidden DELETING record and added a retryable cleanup command. The regression test delays the simulated S3 copy by 17 seconds to exercise this failure path.
- We checked MIME preservation with a text/csv upload test and made the bucket-versioning restriction explicit. The policy and lifecycle scripts reject enabled or suspended versioning. A private bucket that has never been versioned is a deployment prerequisite, not a condition the application can prove from CI alone.
- We kept the cleanup operation idempotent and documented the need for repeated cleanup and staging expiration. The [final application CI](https://github.com/lihangxu2025-jpg/LabSync/actions/runs/47479297924) passed the frontend build and repository test command. Actual cloud bucket permissions and lifecycle configuration still require separate verification.

## Closing Note

The main lesson from these interactions was that a plausible implementation and a passing test suite are not sufficient evidence for every integration assumption. In particular, database transactions, external storage operations and cloud permissions have different failure modes. We used review comments and targeted regression tests to challenge the initial suggestions before merging the resource work. AI also assisted with organizing this record; the original prompts and linked technical evidence are retained to make the distinction clear.

[Return to the final report](README.md)
