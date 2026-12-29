# Projects Module Backend Report

## Status

The Projects backend is implemented and the latest reported verification is clean:

- **Lambda typecheck:** passed (`tsc --noEmit`).
- **Full Lambda test suite:** **299/299 tests passed across 12 files**.
- **Project test suite:** **48/48 passed**.
- **Infrastructure synth:** not run; the latest changes did not modify infrastructure or index definitions.

The pasted output includes `stderr` logs for deliberately simulated failures in project, calendar, and deal tests. Those tests passed; the logs come from expected failure-path exercises. The earlier canvas failures did not reproduce in this rerun: all **42 canvas tests passed**.

## Scope and design

- Projects and project tasks use **separate DynamoDB tables**.
- Project templates are **out of scope** and are not implemented.
- The backend supports project boards, project lists, project tasks, archive flows, comments, and existing credential-vault behavior.
- There is one project board. A project’s phase is represented by its board column. A task can reference a board column as its `phaseId`; `groupId` is opaque because no group entity exists.
- Existing project `tags` are used for the label chips shown in the UI.

## API surface

### Board columns and projects

- `GET /project-board`
- `POST /project-columns`
- `PATCH /project-columns/{id}`
- `DELETE /project-columns/{id}`
- `GET /project-columns/{id}/projects`
- `GET /projects`
- `GET /projects/archived`
- `POST /projects`
- `GET /projects/{id}`
- `PATCH /projects/{id}`
- `DELETE /projects/{id}`
- `POST /projects/{id}/move`
- `POST /projects/{id}/archive`
- `POST /projects/{id}/unarchive`
- `GET /projects/{id}/comments`
- `POST /projects/{id}/comments`
- `POST /projects/{id}/credentials/{credId}/reveal`

### Project tasks

- `GET /project-tasks`
- `POST /project-tasks`
- `GET /project-tasks/{id}`
- `PATCH /project-tasks/{id}`
- `DELETE /project-tasks/{id}`
- `POST /project-tasks/{id}/done`
- `POST /project-tasks/{id}/undone`

## Data and query behavior

Projects support title, tags, board column/rank, dates, linked deals, archive state, checklist, progress source, and audit/version fields. Responses include computed progress, a phase derived from the column, and the single board descriptor.

Project tasks support subject, project, phase/group IDs, start/due dates, priority, assignees, completion state, and versioning. List filters cover status, priority, assignee (including `me`), project, phase, and due-date window.

The implementation uses index queries rather than table scans:

- Projects use GSI2 for the active list, GSI4 for column board ordering and archive listing, and GSI5 for title-prefix search.
- Tasks use GSI2 for tenant-wide task lists, GSI4 for project task lists, and GSI1 assignee link rows for assignee lists.
- Task lists order by due date with undated tasks last. `status=all` returns open tasks before done tasks.
- Tenant-wide and assignee lists batch-check parent projects and omit tasks whose parent is archived, deleting, or deleted. Filtering can make a response shorter than the requested page size. The list may refill for up to 20 additional index reads; if it still has more work, it returns a `nextCursor`, so clients must continue paging whenever that cursor is present.

## Progress and consistency

`progressSource` selects either tasks or the inline checklist as the single progress source. Task and done-task counters are updated in the same transaction as task creation, completion changes, and deletion. Empty progress is 0%; otherwise it is rounded to the nearest integer percent.

Task writes include a transactional guard against the parent project row. That guard prevents task mutations from committing against an archived or deleting project. Task deletion checks the task version and bumps it to prevent a concurrent stale update from resurrecting its index keys.

Project deletion is a retryable, multi-step operation:

1. Mark the project as deleting.
2. Delete its tasks and adjust counters.
3. Soft-delete the project and write its deletion event together in one transaction.

A failed final transaction leaves the project in the deleting state for a later DELETE retry. Its final conditional write ensures concurrent retries do not write duplicate deletion events. The task cascade has a page budget; when exhausted, deletion returns a conflict and leaves the project retryable rather than finalizing with tasks remaining.

## Permissions and tenant isolation

Project and task routes use `projects:read`, `projects:write`, `projects:delete`, and `projects:credentials` permissions as appropriate. Project/task records and column references are tenant-scoped. Tests cover cross-tenant project, task, and board-column access.

Credential values are encrypted and hidden from normal project responses. Reveal requires `projects:credentials` and emits an audit event.

## Test coverage

The project suite covers project CRUD and validation, pagination, board ranking and moves, archive/unarchive, task CRUD and filters, progress, permission checks, tenant isolation, lifecycle races, deletion retry behavior, assignee index links, and filtering tasks under non-live parent projects.

The latest full run also passed all canvas tests, including the counter tests that failed in the earlier run. That earlier failure did not reproduce in the later run; the output alone doesn’t establish whether it was due to completed canvas changes or test interference.

## Remaining tradeoffs

- Task-list parent checks add batched reads and can produce short pages; callers must follow `nextCursor`.
- Project deletion is retryable but spans multiple transactions. It is not atomic as one operation.
- A deleting project remains counted as occupying its column until final soft deletion, so the column cannot be removed mid-delete.
- `cdk synth` has not been run for this latest state because no infrastructure files or indexes changed.
