# API Endpoint Inventory

This document lists the HTTP method and path operations implemented by the Lambda routers. All paths use the `/api/v1` base path.

**Total: 142 operations across 12 Lambda modules.**

## Users and roles (10)

| Method | Path |
| --- | --- |
| GET | `/api/v1/me` |
| GET | `/api/v1/users` |
| POST | `/api/v1/users` |
| PATCH | `/api/v1/users/{id}` |
| PUT | `/api/v1/users/{id}/role` |
| GET | `/api/v1/roles` |
| POST | `/api/v1/roles` |
| GET | `/api/v1/roles/{id}` |
| PATCH | `/api/v1/roles/{id}` |
| DELETE | `/api/v1/roles/{id}` |

## Contacts, organizations, and imports (20)

| Method | Path |
| --- | --- |
| GET | `/api/v1/contacts` |
| POST | `/api/v1/contacts` |
| GET | `/api/v1/contacts/duplicates` |
| GET | `/api/v1/contacts/duplicates/preview` |
| POST | `/api/v1/duplicate-rules/preview` |
| POST | `/api/v1/contacts/merge` |
| GET | `/api/v1/contacts/{id}` |
| PATCH | `/api/v1/contacts/{id}` |
| DELETE | `/api/v1/contacts/{id}` |
| POST | `/api/v1/contacts/{id}/convert-to-lead` |
| GET | `/api/v1/organizations` |
| POST | `/api/v1/organizations` |
| GET | `/api/v1/organizations/duplicates` |
| GET | `/api/v1/organizations/duplicates/preview` |
| GET | `/api/v1/organizations/{id}` |
| PATCH | `/api/v1/organizations/{id}` |
| DELETE | `/api/v1/organizations/{id}` |
| POST | `/api/v1/imports` |
| GET | `/api/v1/imports/{id}` |
| GET | `/api/v1/search` |

`POST /api/v1/imports` and `GET /api/v1/imports/{id}` also drive lead import: pass `"kind": "lead"` in the request body to import leads instead of contacts (permission-checked against `leads:write`/`leads:read` for that kind). The shared `import-worker` background Lambda branches on the stored job's `kind` to create leads or contacts.

## Leads (8)

| Method | Path |
| --- | --- |
| GET | `/api/v1/leads` |
| POST | `/api/v1/leads` |
| GET | `/api/v1/leads/{id}` |
| PATCH | `/api/v1/leads/{id}` |
| DELETE | `/api/v1/leads/{id}` |
| POST | `/api/v1/leads/{id}/archive` |
| POST | `/api/v1/leads/{id}/unarchive` |
| POST | `/api/v1/leads/{id}/convert` |

## Deals and pipelines (16)

| Method | Path |
| --- | --- |
| GET | `/api/v1/deals/board` |
| GET | `/api/v1/deals` |
| POST | `/api/v1/deals` |
| GET | `/api/v1/deals/{id}` |
| PATCH | `/api/v1/deals/{id}` |
| DELETE | `/api/v1/deals/{id}` |
| POST | `/api/v1/deals/{id}/move` |
| POST | `/api/v1/deals/{id}/won` |
| POST | `/api/v1/deals/{id}/lost` |
| POST | `/api/v1/deals/{id}/reopen` |
| GET | `/api/v1/pipelines` |
| POST | `/api/v1/pipelines` |
| PATCH | `/api/v1/pipelines/{id}` |
| DELETE | `/api/v1/pipelines/{id}` |
| POST | `/api/v1/pipelines/reorder` |
| PUT | `/api/v1/pipelines/{id}/stages` |

## Activities (6)

| Method | Path |
| --- | --- |
| GET | `/api/v1/activities` |
| POST | `/api/v1/activities` |
| GET | `/api/v1/activities/{id}` |
| PATCH | `/api/v1/activities/{id}` |
| POST | `/api/v1/activities/{id}/done` |
| DELETE | `/api/v1/activities/{id}` |

## Notes, files, and history (12)

| Method | Path |
| --- | --- |
| GET | `/api/v1/notes` |
| POST | `/api/v1/notes` |
| PATCH | `/api/v1/notes/{id}` |
| DELETE | `/api/v1/notes/{id}` |
| GET | `/api/v1/notes/{id}/comments` |
| POST | `/api/v1/notes/{id}/comments` |
| POST | `/api/v1/files/upload-url` |
| POST | `/api/v1/files` |
| GET | `/api/v1/files` |
| GET | `/api/v1/files/{id}/download-url` |
| DELETE | `/api/v1/files/{id}` |
| GET | `/api/v1/history` |

## Settings (22)

| Method | Path |
| --- | --- |
| GET | `/api/v1/labels` |
| POST | `/api/v1/labels` |
| PATCH | `/api/v1/labels/{id}` |
| DELETE | `/api/v1/labels/{id}` |
| GET | `/api/v1/channels` |
| POST | `/api/v1/channels` |
| PATCH | `/api/v1/channels/{id}` |
| DELETE | `/api/v1/channels/{id}` |
| GET | `/api/v1/field-options` |
| POST | `/api/v1/field-options` |
| PATCH | `/api/v1/field-options/{id}` |
| DELETE | `/api/v1/field-options/{id}` |
| GET | `/api/v1/duplicate-rules/fields` |
| GET | `/api/v1/duplicate-rules` |
| PUT | `/api/v1/duplicate-rules` |
| GET | `/api/v1/saved-filters` |
| POST | `/api/v1/saved-filters` |
| PATCH | `/api/v1/saved-filters/{id}` |
| DELETE | `/api/v1/saved-filters/{id}` |
| GET | `/api/v1/view-preferences/{key}` |
| PUT | `/api/v1/view-preferences/{key}` |
| GET | `/api/v1/users-directory` |

## Insights (2)

| Method | Path |
| --- | --- |
| GET | `/api/v1/insights/overview` |
| POST | `/api/v1/outreach-events` |

## Projects (12)

| Method | Path |
| --- | --- |
| GET | `/api/v1/project-board` |
| POST | `/api/v1/project-columns` |
| PATCH | `/api/v1/project-columns/{id}` |
| DELETE | `/api/v1/project-columns/{id}` |
| POST | `/api/v1/projects` |
| GET | `/api/v1/projects/{id}` |
| PATCH | `/api/v1/projects/{id}` |
| DELETE | `/api/v1/projects/{id}` |
| POST | `/api/v1/projects/{id}/move` |
| GET | `/api/v1/projects/{id}/comments` |
| POST | `/api/v1/projects/{id}/comments` |
| POST | `/api/v1/projects/{id}/credentials/{credId}/reveal` |

## Canvas (10)

| Method | Path |
| --- | --- |
| GET | `/api/v1/canvas-folders` |
| POST | `/api/v1/canvas-folders` |
| PATCH | `/api/v1/canvas-folders/{id}` |
| DELETE | `/api/v1/canvas-folders/{id}` |
| GET | `/api/v1/canvases` |
| POST | `/api/v1/canvases` |
| GET | `/api/v1/canvases/{id}` |
| PATCH | `/api/v1/canvases/{id}` |
| DELETE | `/api/v1/canvases/{id}` |
| POST | `/api/v1/canvases/{id}/changes` |

## Calendar and integrations (10)

| Method | Path |
| --- | --- |
| POST | `/api/v1/integrations/{provider}/connect-url` |
| POST | `/api/v1/integrations/{provider}/callback` |
| POST | `/api/v1/integrations/imap` |
| GET | `/api/v1/integrations/accounts` |
| DELETE | `/api/v1/integrations/accounts/{id}` |
| GET | `/api/v1/calendar/events` |
| GET | `/api/v1/scheduling-links` |
| POST | `/api/v1/scheduling-links` |
| PATCH | `/api/v1/scheduling-links/{id}` |
| DELETE | `/api/v1/scheduling-links/{id}` |

## Inbox and email templates (14)

| Method | Path |
| --- | --- |
| GET | `/api/v1/inbox/threads` |
| GET | `/api/v1/inbox/threads/{id}` |
| POST | `/api/v1/inbox/threads/{id}/link` |
| POST | `/api/v1/inbox/threads/{id}/archive` |
| GET | `/api/v1/inbox/drafts` |
| POST | `/api/v1/inbox/drafts` |
| GET | `/api/v1/inbox/drafts/{id}` |
| PATCH | `/api/v1/inbox/drafts/{id}` |
| DELETE | `/api/v1/inbox/drafts/{id}` |
| POST | `/api/v1/inbox/drafts/{id}/send` |
| GET | `/api/v1/email-templates` |
| POST | `/api/v1/email-templates` |
| PATCH | `/api/v1/email-templates/{id}` |
| DELETE | `/api/v1/email-templates/{id}` |

## API Gateway routing note

The current API Gateway stack forwards requests through `ANY` routes for module prefixes and their proxy paths. Each Lambda router then matches the specific HTTP method and path listed above. This inventory documents the handler operations; it does not mean the stack currently declares 136 separate API Gateway routes.
