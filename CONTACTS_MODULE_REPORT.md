# Contacts Module Backend Report

## Summary

The Contacts backend manages people and organizations, their relationships to other CRM records, contact imports, and duplicate matching. Contact and organization handlers are in the Contacts Lambda. Lead, deal, activity, note, file, and email-thread data stays in its own module and is linked through shared relationship records.

This report describes the implemented backend. The duplicate-rule configuration UI is not part of this backend report.

## API operations

All routes use the `/api/v1` base path.

| Method | Route | Purpose |
| --- | --- | --- |
| GET | `/contacts` | List, filter, sort, or search contacts |
| POST | `/contacts` | Create a contact |
| GET | `/contacts/{id}` | Read a contact and its organization summary |
| PATCH | `/contacts/{id}` | Update contact fields |
| DELETE | `/contacts/{id}` | Soft-delete a contact |
| POST | `/contacts/{id}/convert-to-lead` | Create a lead linked to the contact |
| GET | `/contacts/duplicates` | Return duplicate groups in the existing list response shape |
| GET | `/contacts/duplicates/preview` | Preview contact duplicate groups with matched rule IDs |
| POST | `/contacts/merge` | Merge a source contact into a target contact |
| GET | `/organizations` | List, filter, or search organizations |
| POST | `/organizations` | Create an organization |
| GET | `/organizations/{id}` | Read an organization and its linked contacts |
| PATCH | `/organizations/{id}` | Update organization fields |
| DELETE | `/organizations/{id}` | Soft-delete an organization |
| GET | `/organizations/duplicates` | Return organization duplicate groups |
| GET | `/organizations/duplicates/preview` | Preview organization groups with matched rule IDs |
| POST | `/imports` | Create an import job and return an upload URL |
| GET | `/imports/{id}` | Read import job progress and errors |
| GET | `/search` | Search contacts, organizations, leads, and deals |
| POST | `/duplicate-rules/preview` | Preview unsaved contact or organization rules |

Duplicate-rule settings routes are handled by the Settings Lambda:

| Method | Route | Purpose |
| --- | --- | --- |
| GET | `/duplicate-rules/fields?entityType=contact\|organization` | Return supported dropdown fields |
| GET | `/duplicate-rules?entityType=contact\|organization` | Read saved rules or defaults |
| PUT | `/duplicate-rules?entityType=contact\|organization` | Save the admin's rules and empty-field setting |

## Data and validation

The Contact schema includes names, role, owner, followers, labels, email and phone contact points, organization link, status, source channel, LinkedIn URL, outreach timestamps, activity and deal counters, and audit timestamps. The Organization schema includes name, owner, followers, labels, address, website, LinkedIn URL, industry, revenue, employee count, counters, and audit fields.

Zod schemas validate request bodies and persisted entities. Clients cannot set server-owned values such as IDs, timestamps, deleted state, or aggregate counters through create/update inputs. A contact's full name is generated from first and last name by domain logic.

## Main data flows

### Create a contact

1. The handler checks `contacts:write` and validates the request with `CreateContactInput`.
2. `createContact` normalizes and de-duplicates email and phone points, chooses defaults, and confirms that a requested organization exists.
3. One DynamoDB transaction writes the contact, email lookup records, an organization relationship if applicable, the organization's contact count, and a creation event.
4. Email values are stored lowercase. The lookup item prevents another contact from claiming an already-used email.

### List, search, and read

Contact and organization lists use repository queries and indexes. Name search uses the search index; contact status filtering uses its status index; organization filtering uses relationship records. Other saved or ad hoc filters are applied through the shared list helpers.

`GET /contacts/{id}` returns the contact plus its organization when linked. `GET /organizations/{id}` returns the organization plus linked contacts. The contact detail UI obtains linked leads and deals from the Leads and Deals APIs, respectively. Deal lookup distinguishes direct contact links from participant links.

### Update a contact

The domain layer builds and validates the next contact state. Name changes recalculate the stored full name. Email and phone edits are cleaned. Email lookup records are added or removed when the email set changes. An organization change updates relationship rows and both organizations' contact counts. The contact update, related writes, and change events are transacted together.

### Delete a contact

Delete is a soft delete. The transaction marks the contact deleted, removes searchable index attributes and email lookup records, removes its organization link, adjusts the organization count, and writes a deletion event. Ownership permissions are checked for users restricted to deleting their own records.

### Convert to a lead

The route checks both contact-write and lead-write permission. It creates a lead using the contact's name, owner, organization, and source channel unless the request supplies supported overrides. The contact remains in place; the lead stores a relationship back to it.

### Merge contacts

The caller chooses a target and source. The target keeps its identity. Current merge behavior combines email addresses, phone numbers, labels, followers, counters, and selected empty target fields. Source links are repointed for deals, leads, activities, notes, files, and email threads. Both contact changes, relationship changes, and merge events are included in one DynamoDB transaction.

DynamoDB allows at most 100 transaction items. If a merge would exceed that limit, the request is rejected before any write, avoiding a partly completed merge.

### Find duplicate records

The duplicate field catalog is defined by the backend. An admin retrieves it for the selected entity type, saves rules, and can preview proposed rules without saving them. Fields within one rule use **AND**; separate rules use **OR**. Email, phone, website, LinkedIn URL, and text values are normalized before comparison. When `skipEmptyFields` is true, a record with an empty selected field cannot match through that rule.

Contacts have default rules: Name + Organization, Name + Email, or Name + Phone. Organizations intentionally have no default matching rules; an admin must configure them. Preview scans up to 20,000 records and returns a `truncated` flag if more records remain.

### Import contacts from CSV

1. `POST /imports` creates a pending job and returns a presigned S3 upload URL.
2. Uploading the CSV triggers the background import Lambda through the S3 event rule.
3. The worker maps supported headers, parses rows, resolves organization/status/channel values, and creates contacts through the normal contact domain logic.
4. Duplicate email rows are skipped. The worker updates totals and retains up to 100 row errors on the import job.
5. `GET /imports/{id}` returns the current job state.

## Permissions

Handlers use the shared authorization wrapper. Contact and organization reads/writes use their respective permission strings. Deletion also checks ownership where applicable. Rule reads and field lists require settings read permission; rule saves require settings management permission. Unsaved-rule previews require settings read plus read access for the entity being checked. Imports require contact write permission.

## Relevant source files

| File | Responsibility |
| --- | --- |
| `server/lambdas/src/handlers/contacts/index.ts` | Contact, organization, import, duplicate preview, merge, conversion, and search routes |
| `server/lambdas/src/shared/domain/contacts.ts` | Contact create/update/delete, email uniqueness, and organization helper logic |
| `server/lambdas/src/shared/domain/duplicates.ts` | Field catalog, rule validation, normalization, and duplicate grouping |
| `server/lambdas/src/handlers/settings/index.ts` | Duplicate-rule read, field-list, and save APIs |
| `server/lambdas/src/shared/types/contact.ts` | Contact schema and request input schemas |
| `server/lambdas/src/shared/types/organization.ts` | Organization schema and request input schemas |
| `server/lambdas/src/shared/types/duplicate-rules.ts` | Duplicate-rule configuration and request validation schemas |
| `server/lambdas/src/shared/db/repos.ts` | Contact, organization, and duplicate-rule repositories and index key builders |
| `server/lambdas/src/shared/db/repository.ts` | Shared repository CRUD, parsing, paging, and update construction |
| `server/lambdas/src/shared/db/relations.ts` | Relationship record creation, removal, synchronization, and lookup |
| `server/lambdas/src/shared/db/tx.ts` | DynamoDB transaction, counter, and event helpers |
| `server/lambdas/src/shared/db/client.ts` | Tenant scoping and logical-to-physical DynamoDB key translation |
| `server/lambdas/src/handlers/background/import-worker.ts` | CSV import processing after upload |
| `server/lambdas/src/shared/csv.ts` | CSV parsing and supported header aliases |
| `server/lambdas/src/shared/domain/leads.ts` | Lead creation used by contact conversion |
| `server/lambdas/src/handlers/leads/index.ts` | Lead listing and lookup by contact |
| `server/lambdas/src/handlers/deals/index.ts` | Deal listing and lookup by direct or participant contact link |
| `server/infrastructure/lib/stacks/api-gateway-stack.ts` | API Gateway route-to-Lambda wiring |
| `server/lambdas/tests/crm-flow.test.ts` | End-to-end Lambda flow tests using DynamoDB Local |
| `server/lambdas/tests/unit.test.ts` | Unit tests for shared validation and helper behavior |

## Verification

The following local checks passed:

- Lambda TypeScript typecheck (`npm.cmd run typecheck`).
- CRM flow test file: 17 tests passed.
- Full Lambda test suite: 37 tests passed across 3 test files.
- `git diff --check` completed without whitespace errors. Git printed line-ending conversion warnings for some working files.

Tests used DynamoDB Local. No AWS deployment was performed.

## Current limitations

- The duplicate-rule dropdown and configuration screen are not implemented in the frontend; the backend APIs and supported field catalog are ready for a client to use.
- Organization duplicate matching does nothing until an admin saves rules.
- Configurable duplicate rules power duplicate previews. Save-time duplicate prevention currently enforces unique email addresses; it does not reject a create based on every configured matching rule.
- Duplicate preview examines at most 20,000 records per request and reports when results are truncated.
- A merge exceeding DynamoDB's 100-item transaction limit is safely rejected and needs a future batching or workflow design if such large merges must be supported.
- Merge field selection is fixed in backend logic; it does not accept a per-field choice from a user.
