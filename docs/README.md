# LabSync — Engineering Documentation

[Final report](../README.md) · [Run locally](../README.md#development-guide) · [API reference](../README.md#api-documentation) · [AI interaction record](../ai-session.md) · [CI](https://github.com/lihangxu2025-jpg/LabSync/actions)

This index connects the final report to design notes, source files and verification evidence. The original proposal and implementation notes are retained as historical records; the [final report](../README.md) describes the delivered scope.

## 1. Design and implementation

| Topic | Design / implementation notes | Main evidence |
| --- | --- | --- |
| Project scope | [Original proposal](public/LabSync_Project_Proposal.md) | [Final features](../README.md#features) |
| Architecture | [Technology stack](public/technology-stack.md) | [Final architecture](../README.md#technical-stack-and-architecture) |
| Sessions and project access | [Calendar backend foundation](public/calendar-backend-foundation.md) | [PR #1](https://github.com/lihangxu2025-jpg/LabSync/pull/1) |
| Weekly availability | [Calendar API](public/calendar-availability.md) | [PR #3](https://github.com/lihangxu2025-jpg/LabSync/pull/3) · [PR #11](https://github.com/lihangxu2025-jpg/LabSync/pull/11) · [PR #16](https://github.com/lihangxu2025-jpg/LabSync/pull/16) |
| Overlap and meeting ranking | [Overlap calculation](public/calendar-overlap.md) · [Candidate ranking](public/calendar-candidates.md) | [PR #5](https://github.com/lihangxu2025-jpg/LabSync/pull/5) · [PR #6](https://github.com/lihangxu2025-jpg/LabSync/pull/6) · [PR #28](https://github.com/lihangxu2025-jpg/LabSync/pull/28) |
| Experiments and S3 resources | [Resource management and storage recovery](public/resource-management-handoff.md) | [PR #4](https://github.com/lihangxu2025-jpg/LabSync/pull/4) · [PR #24](https://github.com/lihangxu2025-jpg/LabSync/pull/24) |
| Proposed meetings and live updates | [Final feature overview](../README.md#features) | [PR #15](https://github.com/lihangxu2025-jpg/LabSync/pull/15) · [PR #19](https://github.com/lihangxu2025-jpg/LabSync/pull/19) · [PR #23](https://github.com/lihangxu2025-jpg/LabSync/pull/23) |

## 2. Source map

| Area | Main source | Tests |
| --- | --- | --- |
| Authentication and permissions | [Auth](../backend/src/auth.ts) · [Project access](../backend/src/project-access.ts) | [Foundation integration tests](../backend/test/calendar-foundation.test.mjs) |
| Database | [Prisma schema](../backend/prisma/schema.prisma) · [Migrations](../backend/prisma/migrations) | [Foundation integration tests](../backend/test/calendar-foundation.test.mjs) |
| Availability and meetings | [Calendar routes](../backend/src/calendar/routes.ts) · [Calendar service](../backend/src/calendar/service.ts) · [Calendar UI](../frontend/src/app/projects/%5BprojectId%5D/calendar/availability) | [Foundation](../backend/test/calendar-foundation.test.mjs) · [Overlap](../backend/test/calendar-overlap.test.mjs) |
| Candidate ranking | [Overlap](../backend/src/calendar/overlap.ts) · [Ranking](../backend/src/calendar/candidates.ts) · [Results UI](../frontend/src/components/calendar/CandidateResults.tsx) | [Candidate tests](../backend/test/calendar-candidates.test.mjs) · [Candidate view tests](../frontend/test/candidate-view.test.mts) |
| Resources | [Experiments](../backend/src/experiments.ts) · [Resource API](../backend/src/resources.ts) · [Storage adapter](../backend/src/storage.ts) · [Resource UI](../frontend/src/components/resources/ResourceManager.tsx) | [Resource tests](../backend/test/resources.test.mjs) |
| Real-time updates | [SSE server](../backend/src/calendar/events.ts) · [Client event handling](../frontend/src/lib/calendar-events.ts) | [Event tests](../frontend/test/calendar-events.test.mts) · [Resource tests](../backend/test/resources.test.mjs) |
| Reusable UI | [Shared header](../frontend/src/components/layout/AppHeader.tsx) · [Card components](../frontend/src/components/ui/card.tsx) | [Frontend test suite](../frontend/test) |

## 3. Verification and evaluation

- [Setup and demo accounts](../README.md#development-guide)
- [Storage permissions and lifecycle](public/resource-management-handoff.md)
- [Manual evaluation workflow](../README.md#build-and-test)
- [CI configuration](../.github/workflows/ci.yml) and [verified passing run](https://github.com/lihangxu2025-jpg/LabSync/actions/runs/47687906550)
- [AI interaction record](../ai-session.md) and [individual contributions](../README.md#individual-contributions)

Automated checks complement, but do not replace, verification of the actual cloud storage bucket. The final report documents the configuration requirements.

## 4. Historical planning notes

The [internal documentation](internal/README.md) contains development-stage plans and Chinese-language handoff notes. For evaluation, use the final report and the English engineering documents above.

[Return to the final report](../README.md)
