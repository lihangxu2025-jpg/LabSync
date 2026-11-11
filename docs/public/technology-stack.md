# LabSync Technology Stack

LabSync follows the ECE1724 separate frontend and backend architecture. The browser calls an Express REST API for application reads and writes. Express handles sessions, project permissions, scheduling, and database access. [ECE1724 technical requirements](https://www.eecg.utoronto.ca/~cying/courses/ece1724-web/project/handout/#core-technical-requirements)

## Stack Defined in the Proposal

| Layer | Technology | Role in LabSync |
| --- | --- | --- |
| Frontend | React, TypeScript, Tailwind CSS, and shadcn/ui | Responsive project, resource, and meeting interfaces. |
| Backend | Express.js and TypeScript | Documented REST APIs for application reads and writes. |
| Database | PostgreSQL | Persists project membership, resource metadata, availability, and meetings. Transactions protect meeting confirmation. |
| File storage | Cloud object storage | Stores file contents. Express checks permissions before issuing short-lived signed URLs. PostgreSQL stores object keys and resource metadata. |
| Authentication and authorization | Session authentication and project permissions | Protects project data, file operations, meeting actions, and event subscriptions. |
| Real-time updates | Server-Sent Events (SSE) | Notifies clients when project data changes. Clients fetch the current state through REST after an event or reconnection. |

Session-based authentication with project authorization and real-time updates via SSE fulfill the two advanced feature requirements in the proposal. [LabSync Project Proposal](LabSync_Project_Proposal.md)

## Proposed Implementation Tools

- **Next.js App Router** for frontend routing and layouts. React pages call Express for application data and actions.
- **Node.js and npm** for the development runtime and package management.
- **Prisma** for PostgreSQL models, database access, and migrations.
- **Better Auth** for session management. Express enforces project and action permissions.
- **DigitalOcean Spaces** for S3-compatible cloud file storage and signed transfers.

## Language and Data Conventions

- Use TypeScript for frontend and backend application code, including code adapted from CourseHub. Use `.tsx` for React components and `.ts` for application logic and API types.
- Define database models in the Prisma schema and keep database changes in versioned SQL migrations.
- Exchange timestamps as ISO 8601 strings in UTC. Preserve the scheduling time zone and use `America/Toronto` for the initial interface.
