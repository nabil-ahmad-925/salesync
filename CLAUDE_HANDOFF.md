# Salesync Claude Code Handoff

This note summarizes the current work and the decisions still needed. Read it before editing files.

## Project and working agreement

- Repository: `D:\Salesync\salesync`.
- Main areas: Next.js UI in `client/`, Lambda TypeScript code in `server/lambdas/`, AWS CDK in `server/infrastructure/`.
- User is currently working on backend modules and local tests. Do not deploy, change live AWS resources, or push/commit without an explicit request.
- Preserve the existing architecture and business conventions. Do not redesign database/repository layers or refactor unrelated files.
- The user wants unclear business requirements collected as one complete question list and sent to the Salesync team lead, rather than guessing. That list has been prepared but not answered yet.
- Preserve all existing and untracked user work. Do not run destructive Git commands or delete `package-lock.json` without investigating it.

## Current Git state

- Current branch: `contacts-backend`.
- `HEAD` and `origin/contacts-backend`: `e7b5222 Implement contacts module backend flows`.
- The earlier DynamoDB schema branch is `schema/finalize-dynamodb-schema` at `4678601`; the intended architecture baseline identified by the team was `102f49b`.
- The recent Contacts commit was pushed before the final Activity test fix and before the new module test files were added. The latest successful test run is therefore evidence about the local worktree, not necessarily all files in the pushed commit.
- At handoff, `git status --short` showed:

```text
 M client/src/app/(app)/calendar/page.tsx
 M server/lambdas/src/handlers/activities/index.ts
 M server/lambdas/src/handlers/projects/index.ts
 M server/lambdas/tests/crm-flow.test.ts
 M server/lambdas/tsconfig.json
 M server/lambdas/vitest.config.mts
?? API_ENDPOINTS.md
?? CONTACTS_MODULE_REPORT.md
?? USER_MODULE_UPDATE.md
?? package-lock.json
?? server/lambdas/tests/activities.test.ts
?? server/lambdas/tests/calendar.test.ts
?? server/lambdas/tests/contacts.test.ts
```

The three reports and API list, root lockfile, and unrelated project/config edits may be pre-existing user work. Inspect before staging or editing them.

## DynamoDB architecture constraints

- Existing design has 25 DynamoDB tables; do not remove or recreate tables.
- CDK defines physical lowercase primary key attribute names `pk` and `sk`.
- Application repositories use logical uppercase `PK` and `SK`; the shared DynamoDB client translates these to physical lowercase names. This is intentional existing architecture.
- Preserve table names, GSI/LSI definitions, repository behavior, handlers, and key patterns unless a verified requirement demands a minimal change.
- Do not deploy. Tests use DynamoDB Local.

## Work already completed

### User and roles

- Existing test file: `server/lambdas/tests/users-roles.test.ts`.
- Tests cover signed-in user/permissions, admin restrictions, invitations with Cognito mocked, custom/system role rules, last-admin protection, and Cognito deactivation.
- Auth sign-in itself is handled by the existing Cognito/frontend flow; this module’s tested backend work is user and role administration.

### Contacts and organizations

- Main handlers: `server/lambdas/src/handlers/contacts/index.ts`.
- Related domain logic: `server/lambdas/src/shared/domain/contacts.ts`, `server/lambdas/src/shared/domain/duplicates.ts`, schemas under `server/lambdas/src/shared/types/`.
- Contacts work includes contact CRUD/search, organization links and counters, duplicate matching rules, merge, and conversion to lead. `crm-flow.test.ts` also verifies merge repoints a linked deal.
- New dedicated test file: `server/lambdas/tests/contacts.test.ts` (currently untracked). It covers contact-point/email normalization and uniqueness, invalid organization references, organization count movement, and duplicate matching with empty-field rules.

### Activities

- Main handler: `server/lambdas/src/handlers/activities/index.ts`.
- Activity schemas: `server/lambdas/src/shared/types/activity.ts`.
- Calendar helper currently used by activities: `server/lambdas/src/shared/domain/calendar-sync.ts`.
- Local Activity changes currently in the worktree:
  - Validate linked contact, organization, lead, deal, and participant references on create/update.
  - Include meeting participant contacts in Activity relationship records and activity counters, deduplicating a participant who is already the primary linked contact.
  - Support `done=all` in list filters and merge open/completed GSI streams for unscoped list requests.
  - Include participant/attendee/video changes in Activity update event diffs.
  - UI show-done toggle now explicitly requests `done=all` in `client/src/app/(app)/calendar/page.tsx`.
- New dedicated test file: `server/lambdas/tests/activities.test.ts` (currently untracked). It covers malformed/nonexistent links, participant links and counters, done filters/idempotence, and own-vs-other-owner deletion permission.
- The CRM-flow test was updated to use a syntactically valid 26-character nonexistent ID when asserting a 404. A malformed ID correctly returns 400 during schema validation.

## Calendar and scheduler audit

The user said to defer changes to calendar gap 4 and scheduler gap 5 until the team’s decisions arrive. While waiting, the user approved adding tests for existing behavior. Do not implement new sync/booking semantics until the team replies.

### Existing calendar code

- Routes and account/scheduling-link CRUD: `server/lambdas/src/handlers/calendar/index.ts`.
- Scheduling-link schema: `server/lambdas/src/shared/types/scheduling.ts`.
- Calendar account schema: `server/lambdas/src/shared/types/accounts.ts`.
- Activity/provider adapter helpers: `server/lambdas/src/shared/domain/calendar-sync.ts`.
- Scheduled inbound sync worker: `server/lambdas/src/handlers/background/calendar-sync.ts`.
- Provider adapters: `server/lambdas/src/shared/integrations/google.ts`, `microsoft.ts`; interfaces in `shared/integrations/types.ts`.
- EventBridge invokes background calendar sync every five minutes (`server/infrastructure/lib/stacks/events-stack.ts`).
- Activity create/update/delete attempts external calendar operations. Current failures are logged/caught in the Activity handler, so Salesync may save successfully while the remote calendar operation fails.
- Background sync updates/deletes only events that already have the `EXT#accountId#externalId` mapping. It does not import unmapped external events. Provider deletion clears the Activity’s external ID; cleanup/retry semantics still need decisions and tests.
- Scheduling-link routes currently provide authenticated CRUD only. The schema stores slug, title, durations, weekly hours, timezone, buffer, minimum notice, maximum days ahead, and active flag. There is no public slot lookup or public booking route yet.
- API Gateway has a default Lambda authorizer (`api-gateway-stack.ts`); public scheduler endpoints would need explicit unauthenticated route configuration and handler support.

### New calendar tests

- `server/lambdas/tests/calendar.test.ts` is currently untracked.
- It covers time conversion/default duration, Google pagination/cancellations, Google event create/update/delete payloads, Microsoft delta/deletion mapping, provider errors, account visibility/secret exclusion, and current scheduling-link CRUD/slug/owner behavior.
- It mocks provider HTTP and uses DynamoDB Local for route tests.
- It does not yet test the background sync Lambda end-to-end, nor any public booking flow (those rules are waiting on the team).

### Questions sent for team-lead decisions

No answers have arrived yet. The user asked to collect these together rather than asking piecemeal:

1. Should events created directly in Google/Microsoft appear as Salesync Activities? Suggested v1: no; sync only events already linked to a Salesync Activity.
2. If the provider deletes a linked event, keep the Salesync Activity and unlink it, or delete the Salesync Activity? Suggested: keep and unlink.
3. On calendar-account switch/disconnect, delete the old provider event and create on the new account? What happens on disconnect? Suggested: move when possible, keep local Activity when disconnected.
4. On sync failure, should the Activity still save and retry? Suggested: save locally, persist pending/error state, and retry in background.
5. Should public scheduling links allow unauthenticated visitors to view slots and book? Suggested: yes, with explicit public API Gateway routes.
6. Which guest fields are required (name, email, phone, etc.)?
7. Should a booking create/reuse a Contact, or save guest only as attendee? Suggested: attendee only for v1.
8. Which calendar does a scheduling link use: selected per link, owner’s first connected calendar, or no external calendar? Suggested: select per link.
9. Should availability consider both provider calendar busy events and existing Salesync Activities? What should happen without a connected calendar? Suggested: check both and disable booking without a calendar.
10. What slot start interval should be used (15 minutes/30 minutes/other)? Suggested: 15 minutes, respecting duration and buffers.
11. Should a booking send the guest a calendar invitation? Suggested: yes, via connected calendar.
12. Is cancellation/rescheduling in v1, or create-only? Suggested: create-only for v1.

## Test commands and latest result

From `D:\Salesync\salesync\server\lambdas`, Docker Desktop/DynamoDB Local must be running on port 8000 for database-backed tests:

```powershell
docker start salesync-ddb-test
npm.cmd run typecheck
npm.cmd test -- activities.test.ts contacts.test.ts users-roles.test.ts crm-flow.test.ts calendar.test.ts
```

Run every suite, including pure unit tests:

```powershell
npm.cmd test
```

Latest verified local result after adding calendar tests: typecheck passed; full test suite passed, **52 tests across 6 files**. Files were `activities.test.ts`, `calendar.test.ts`, `contacts.test.ts`, `crm-flow.test.ts`, `unit.test.ts`, and `users-roles.test.ts`.

## Recommended next action

Wait for the team’s answers to the 12 calendar/scheduler questions. Meanwhile, preserve the current local tests and inspect the full worktree before committing anything. Once answers arrive, implement only the agreed behavior, add tests for it, update API Gateway routes if needed, run typecheck/full local tests/CDK synth, and do not deploy unless separately authorized.
