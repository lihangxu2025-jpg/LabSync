# Project Proposal

**LabSync: Laboratory Resource and Meeting Coordination Platform**  
ECE1724 Advanced Web Development

# Motivation

**Problem Statement:** Laboratory members often store experiment files in shared drives but arrange meetings through chats or separate scheduling polls. This makes it harder to find the right materials, track who has responded, and keep meeting decisions connected to a project. Scheduling also involves more than finding any overlap: a shared 30-minute interval cannot support a planned 60-minute meeting.

**Why the project is worth pursuing:** LabSync brings these related tasks into one workflow. Members can organize project files, submit their availability, compare meeting options with clear attendance information, and attach relevant materials to confirmed meetings. The project gives us a practical way to apply full-stack development to authorization, relational data, real-time updates, and coordination between multiple users.

**Target Users:** Laboratory project leads and members who share experiment materials and regularly coordinate group meetings.

**LabSync is a project-based web application combining a laboratory resource library with availability-based meeting scheduling.** We aim to make this workflow reliable and easy to use.

# Objectives, Architecture, and Key Features

Our objective is to build a **responsive, stateful full-stack application**. We will use the course's **separate frontend–backend architecture**: React with TypeScript, Tailwind CSS, and shadcn/ui for the interface; an Express.js backend written in TypeScript with documented RESTful APIs; PostgreSQL for relational data; and cloud object storage for files. This separation allows the UI and scheduling logic to be developed and tested independently. All application data and mutations will pass through Express APIs rather than Next.js Server Actions or Server Components.

**Existing components and new work:** We plan to adapt suitable parts of our earlier CourseHub-prod codebase, particularly its frontend structure, session authentication, resource metadata, and signed file-transfer flow. With reuse permitted for this project, we will verify the existing components and adapt reusable UI elements to the React frontend, keeping server operations in Express REST APIs. The main new work is a laboratory project model and an end-to-end meeting workflow: collecting availability, calculating duration-aware candidates, confirming meetings safely, linking materials, and broadcasting changes. This integrated scheduling workflow is the project's main contribution beyond the earlier resource system. We will identify reused and newly developed code in the repository and final report.

**Architecture and data flow:** The React client will call Express APIs to load projects, submit availability, and manage meetings. The server will validate sessions and project permissions before reading or updating PostgreSQL. A `User` joins a `Project` through `ProjectMember`; each `Project` contains `Experiment` and `Resource` records. Each `MeetingPoll` belongs to a project and has invited `PollParticipant` records, each with a submission status and zero or more `AvailabilityInterval` records. A unique poll-participant pair will prevent duplicate invitations. A confirmed `Meeting` references its poll, while `MeetingResource` links it to existing project files. Foreign keys will protect these relationships. Unique constraints will make sure that a user joins a project only once and that each poll has at most one confirmed meeting.

**Cloud file handling:** The database will hold resource metadata and storage object keys, not file contents. After an authorized upload request, Express will issue a short-lived signed URL; the browser will upload directly to cloud storage and then call the API to finalize the resource record after successful transfer. Downloads will require a fresh permission check before a signed URL is issued. Failed or incomplete uploads will not be treated as available resources.

The main features are:

- **Project Resource Library:** Members can upload, download, classify, and search experiment materials by title, document type, experiment, and tags. Types such as protocol, raw data, and meeting notes will be separate from MIME types. Confirmed meetings can reference resources without copying files.
- **Authentication and Authorization (Advanced Feature 1):** Users will register or log in through session-based authentication. Protected APIs will enforce project membership and action permissions for resources, upload/download signing, scheduling, and live subscriptions. Participants may edit their own availability; organizers control meeting confirmation and cancellation. The backend will check these permissions on every request, even if the button is already hidden in the interface.
- **Availability Collection:** An organizer selects participants, a date range of up to 14 days, daily windows, and a 30-, 60-, or 90-minute duration. Invitees select intervals on a 30-minute grid. The system distinguishes a missing response from a submitted response with no available time. Input will work on desktop and mobile screens.
- **Explainable Meeting Matching:** The backend will merge overlapping or adjacent intervals and evaluate candidate start times. A participant counts only if available for the **full meeting duration**. Results prioritize full attendance, then attendance count and earlier start time, and show which members can attend. The interface will explicitly report when no full-attendance option exists.
- **Meeting Confirmation:** Once all invitees respond, the organizer may confirm a candidate, acknowledging any absent members. Before confirmation, the server will revalidate the poll revision and candidate within a database transaction. We plan to lock relevant participant records in a consistent order, recheck their meeting conflicts across polls, and enforce a unique poll-to-meeting relationship. Changed, duplicate, or conflicting requests will be rejected. Rescheduling will start a new coordination round while retaining previous records.
- **Real-Time Updates (Advanced Feature 2):** Server-Sent Events (SSE) will notify clients when submissions, candidates, or meeting status change. REST remains responsible for writes. We chose SSE over WebSocket because changes are sent through REST and clients mainly need server-to-client notifications, not a two-way channel. After an event or reconnection, the client will fetch the authoritative state. We will initially run one API instance.

**Scope and feasibility:** We will prioritize one complete resource-to-meeting workflow over optional features. Times will be stored in UTC, with an associated timezone; the first interface will use America/Toronto. Testing will cover daylight-saving transitions, incomplete responses, permissions, full-duration matching, and concurrent confirmations. Calendar imports, recurring meetings, chat, automatic rescheduling, and Kubernetes expansion are outside our initial scope.

# Project Plan and Team Responsibilities

We will build a runnable local foundation first, then add scheduling features in small, testable steps. Shared API contracts and TypeScript types will guide parallel work. We will use Git branches, pull-request reviews, and regular integration checks.

**Week 1 (November 3 - 8):** Verify reusable CourseHub-prod components, establish the React/Express and PostgreSQL setup, test authentication and real cloud file transfer, agree on API contracts, and prototype poll creation.  
**Deliverables:** Local baseline, initial schemas and API contracts, prototype, and submitted proposal.

**Week 2 (November 9 - 15):** Implement resource adaptation, availability persistence, interval matching, candidate results, and meeting confirmation with linked materials. Test the main workflow across frontend, API, and database.  
**Deliverables:** Working create-poll → submit → compare → confirm flow.

**Week 3 (November 16 - 22):** Add authenticated SSE updates and reconnect handling. Test conflicting requests, stale results, authorization failures, timezone conversions, and responsive layouts. Review integration issues together.  
**Deliverables:** Multi-user demonstration and recorded test findings.

**Week 4 (November 23 - 26):** Stabilize all required frontend, backend, database, and cloud-file features; prepare reproducible demo data, the project introduction, and slides.  
**Deliverables:** Working presentation build, November 25 introduction, and November 26 slides.

**Final Stage (November 27 - December 6):** Present during the assigned session, fix remaining issues, complete README and API/setup documentation, document representative AI interactions, and record the 2 - 5 minute demo video.  
**Deliverables:** Final GitHub repository and supporting materials by December 6.

**Initial Division of Labour**

- **Lihang Xu — Foundation and Resources:** Verify reuse boundaries, adapt TypeScript services, set up database/storage, and implement project membership and resource permissions.
- **Zhuoxin Liu — Polls and Availability:** Implement poll setup, participant selection, responsive interval input, validation, and submission APIs.
- **Chengxi Xiong — Matching and Results:** Develop normalized interval matching, candidate ranking, attendance explanations, results UI, and algorithm tests.
- **Jinxi Hu — Meetings and Live Updates:** Implement confirmation and cancellation, conflict protection, meeting-material links, SSE subscriptions, and reconnect behavior.

Zhuoxin Liu, Chengxi Xiong, and Jinxi Hu can initially use agreed sample API responses while Lihang Xu verifies the reused foundation. We will review integrated user flows together twice a week; if adaptation takes longer than expected, we will prioritize the required workflow and postpone optional enhancements.

# Initial Team Reasoning and AI-Assisted Exploration

## 4.1 Initial Team Reasoning

1. **Problem framing:** We focused on two connected tasks in laboratory work that common tools handle separately: sharing files and scheduling meetings. We want members to see the related project files when they schedule and hold a meeting.
2. **Initial technical hypotheses:** Our initial design hypothesis is to reuse the authentication and file-storage foundation while implementing scheduling as a new module. Keeping candidate calculation in a separate TypeScript service should also make it easier to test than embedding it in UI components.
3. **Open questions:** We need to establish which existing components are genuinely reusable, how to distinguish partial overlap from full-duration availability, and how to handle a confirmation made after schedules or meeting records change.

## 4.2 Exploration and Evaluation

Reviewing the scheduling cases in our draft suggests that checking only whether time intervals intersect is insufficient: every attendee must cover the requested duration. It also suggests that a candidate shown in the browser cannot be trusted indefinitely. We therefore plan to calculate candidates on the server and revalidate them when the organizer confirms.

During proposal refinement, AI assistance helped us examine these edge cases and compare SSE with WebSocket. We assessed the options against our data flow: user changes go through REST, while other members only need notifications. SSE therefore avoids an unnecessary two-way channel; we will test reconnection and multi-client updates. AI-assisted discussion also highlighted a concurrency risk: a transaction that locks only one poll may still let two polls book the same participant. Rather than assume the suggestion is correct, we will test simultaneous confirmations and refine the locking strategy using PostgreSQL integration tests. Reuse of the earlier file flow also remains subject to end-to-end verification.
