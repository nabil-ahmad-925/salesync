# Deals Module Backend Completion Report

## Summary

The Deals backend supports the core Salesync deal lifecycle: deals belong to pipelines and stages, can be linked to Contacts, Organizations, Participants, and source Leads, and can be moved, won, lost, reopened, and soft-deleted.

Deal products and line items have been removed. The normal deal value remains a Money value with amount and currency. Status/stage writes use the shared repository's version condition so concurrent transitions cannot both update the same deal from the same stored version.

The reported Lambda typecheck and tests pass. No deployment or live AWS change was performed.

## Scope and product decisions

- Each deal belongs to one pipeline and one stage in that pipeline.
- Users can manage multiple pipelines, each with its own stages.
- A deal may link to one primary Contact, additional Participants, and one Organization.
- A deal converted from a Lead retains its `originLeadId` link.
- Deal value remains `{ amount, currency }`.
- Salesync does not have a Products feature. Deals therefore do not store product line items and do not use a product catalogue or Products table.
- Won/lost/reopen and stage moves keep related counter changes and audit events in the same DynamoDB transaction as the deal update.
- Deleting a deal is a soft delete.

## Backend functionality

### Deals

The deal Lambda supports:

- Create, list, read, update, and soft-delete.
- Listing/searching by supported filters and relationships.
- A pipeline board response with stage columns, cursor pagination, stage totals, and optional won/lost results.
- Moving an open deal to a stage in the same or another selected pipeline.
- Marking a deal won or lost, recording a lost reason, and reopening a closed deal.
- Maintaining deal links to primary Contact, Participants, Organization, and source Lead.
- Updating linked-record open/closed deal counters and writing deal CRM events.
- Returning validation errors for missing linked records and invalid pipeline/stage relationships.

### Pipelines and stages

The pipeline endpoints support creating, listing, updating, reordering, and deleting pipelines, plus updating a pipeline's stage list. Pipeline deletion is rejected while the pipeline contains open or closed deals. A stage with deals cannot be removed unless its deals are directed to another retained stage in that pipeline.

For a stage edit that fits the transaction item limit, deal moves and stage changes are written atomically in one DynamoDB transaction. For larger changes, deals move in bounded atomic batches. The stage list is committed only after a recount confirms that no deals remain in removed stages. If a large edit is incomplete, the API reports pending progress and can be called again to resume. A failed batch can leave some deals already moved, but the original stage remains until all moves are confirmed, so deals are not stranded in a deleted stage.

### Concurrency behavior

The shared repository's `buildUpdate()` creates a DynamoDB condition against the version it read, for every versioned item. A client may optionally send a version for an early stale-request response, but the database condition is still present when no version is sent.

When two requests read the same deal version, only one conditional transaction can succeed. The other becomes a conflict (HTTP 409). Deal state, counters, and the CRM event are committed together or not at all. This protects stage moves, won/lost/reopen transitions, and ordinary versioned deal patches.

### Removed Products behavior

The Deal schema no longer has a `products` field. Deal product types and the total calculator were removed, as was `PUT /deals/{id}/products`. The API Gateway route was also removed. The remaining product-related test references verify that the removed field and endpoint stay absent; they are not active product functionality.

## Key implementation files

- `server/lambdas/src/handlers/deals/index.ts` — deal and pipeline routes, validation, board responses, status transitions, and stage-list updates.
- `server/lambdas/src/shared/domain/deals.ts` — deal creation, stage moves, pipeline-stage update workflow, and transition helpers.
- `server/lambdas/src/shared/types/deal.ts` — Deal schema and request input schemas.
- `server/lambdas/src/shared/types/pipeline.ts` — Pipeline and Stage schemas and inputs.
- `server/lambdas/src/shared/db/repository.ts` — shared version-based conditional update behavior used by Deals.
- `server/lambdas/src/shared/db/tx.ts` — DynamoDB transaction execution and conditional conflict mapping.
- `server/lambdas/tests/deals.test.ts` — focused Deals tests, including product-free behavior, concurrency, stage edits, relations, permissions, and failure injection.
- `server/lambdas/tests/crm-flow.test.ts` — cross-module lead-to-deal and CRM workflow coverage.
- `server/infrastructure/lib/stacks/api-gateway-stack.ts` — removed API Gateway route for the deleted deal products endpoint.
- `client/src/app/(app)/deals/[id]/view.tsx` — removed the deal Products UI that depended on the deleted backend contract.
- `API_ENDPOINTS.md` — endpoint reference updated to remove the deal products route.

## Validation results

The provided PowerShell output reports:

- Lambda typecheck: passed.
- Focused Deals tests: **29 passed**.
- Focused CRM workflow tests: passed.
- Full Lambda suite: **109 passed across 7 files**.
- `git diff --check`: reported clean in the implementation report, with only line-ending normalization notices.

Some test runs print `stderr` for deliberately simulated DynamoDB/provider failures. Those messages are expected when the corresponding Vitest tests pass.

Infrastructure typecheck was not verified: the local `tsc` command is unavailable because of the existing local TypeScript shim issue. No dependency reinstall was performed.

## Remaining follow-up

1. The Pipedrive deal list screenshot includes a primary Contact column. The board/list backend response still does not include a primary-contact summary. Add it if this field is part of the agreed backend response contract.
2. Re-run infrastructure typecheck in an environment with a working TypeScript installation.
3. Large stage edits use multiple transactions. A failed later batch may leave some deals moved, while retaining the original stage and reporting/requiring a retry. This is recoverable and does not delete the stage prematurely, but it is not a single all-or-nothing operation for a change too large for one DynamoDB transaction.
4. No live provider integrations are part of the Deals module validation.

## Commands to run locally

From PowerShell:

```powershell
cd D:\Salesync\salesync\server\lambdas
docker start salesync-ddb-test
npm.cmd run typecheck
npm.cmd test -- tests/deals.test.ts
npm.cmd test -- tests/crm-flow.test.ts
npm.cmd test
```

If the DynamoDB Local container has not yet been created, create it once with:

```powershell
docker run -d --name salesync-ddb-test -p 8000:8000 amazon/dynamodb-local
```

No commit, push, or deployment is included in this report.

