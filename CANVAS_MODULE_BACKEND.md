# Canvas Module Report

## Overview

Canvas is Salesync’s visual workspace for organizing sales material such as instructions, templates, and proposals. Users can group canvases in folders and build boards with nodes connected by arrows. Canvas is a custom Salesync feature that sits alongside the core CRM modules.

## What the backend supports

- **Folders:** create, rename, move, list, and delete nested folders.
- **Canvases:** create, rename, move, list, search, archive, restore, and delete canvases.
- **Boards:** save and load text, link, file, folder, and nested-canvas nodes, plus connections between nodes.
- **Permissions:** separate read, write, and delete permissions control access.
- **Validation:** new file, folder, and canvas references must point to live records. Edges must connect nodes on the same canvas.
- **Concurrent changes:** node versions reject stale edits. Folder moves use transaction checks to prevent concurrent changes from creating a cycle.
- **Folder safety:** transactional membership counters prevent canvas or child-folder changes from racing with folder deletion. Legacy counters are initialized from consistent database reads.
- **Audit events:** canvas and folder changes are recorded. Graph saves write a summary event without storing node contents in the event. Viewport-only saves do not create events.
- **Deleted canvas cleanup:** deleting a canvas makes it inaccessible immediately. A scheduled job removes its nodes and edges in bounded, resumable batches; the deleted canvas record remains as a tombstone.
- **Transaction limits:** graph changes must fit in one DynamoDB transaction. Oversized requests are rejected before any writes are made.

## What users can do in the current UI

The Canvas drive lets users browse folders, search canvases, view archived canvases, create folders and canvases, and archive, restore, or delete them.

The board editor uses React Flow. Users can create notes and links, move and resize nodes, connect nodes, delete nodes or edges, and save the board. Users without write permission see a read-only board.

## Current gaps

- The backend supports file, folder, and nested-canvas nodes, but the editor does not yet provide controls to create them.
- File nodes show a file ID without a file name or open/download action. Folder nodes do not navigate to the folder.
- Text nodes use a plain textarea; Markdown preview and editing tools are not available.
- Edges do not have version checks, so concurrent edge changes have weaker conflict protection than node changes.
- There are backend tests for Canvas behavior, but no Canvas-specific UI test suite was found.

## Verification

The reported full Lambda verification completed successfully:

- TypeScript typecheck passed.
- **299 tests passed across 12 files**, including **42 Canvas tests**.

## Relevant code

- Backend routes and graph operations: [`server/lambdas/src/handlers/canvas/index.ts`](server/lambdas/src/handlers/canvas/index.ts)
- Shared Canvas schemas: [`server/lambdas/src/shared/types/canvas.ts`](server/lambdas/src/shared/types/canvas.ts)
- Folder counter initialization and backfill: [`server/lambdas/src/shared/domain/canvas-folder-counts.ts`](server/lambdas/src/shared/domain/canvas-folder-counts.ts)
- Deleted-canvas cleanup: [`server/lambdas/src/shared/domain/canvas-cleanup.ts`](server/lambdas/src/shared/domain/canvas-cleanup.ts)
- Canvas UI: [`client/src/app/(app)/canvas/page.tsx`](client/src/app/(app)/canvas/page.tsx) and [`client/src/app/(app)/canvas/[id]/view.tsx`](client/src/app/(app)/canvas/[id]/view.tsx)
- Canvas backend tests: [`server/lambdas/tests/canvas.test.ts`](server/lambdas/tests/canvas.test.ts)
