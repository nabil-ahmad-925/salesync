/**
 * One-off, re-runnable migration: gives every canvas folder created before the membership counters existed exact `canvasCount` / `childCount`.
 * Run it AFTER the counter-aware Lambdas are fully deployed (see shared/domain/canvas-folder-counts.ts for why that is safe against concurrent
 * canvas/folder changes). Until a folder is initialised, deleting it or changing its membership initialises it lazily, so this is an optimisation.
 *
 *   npx tsx scripts/backfill-canvas-folder-counts.ts <tenantId> [maxFoldersPerRun]
 *
 * Uses the normal AWS credentials / DYNAMODB_ENDPOINT / CANVASES_TABLE environment. Prints how many folders were initialised and how many remain;
 * run again while `remaining` > 0.
 */
import { runWithTenant } from '../src/shared/db/tenant-context';
import { backfillFolderCounts } from '../src/shared/domain/canvas-folder-counts';

const [tenantId, max] = process.argv.slice(2);
if (!tenantId) { console.error('usage: backfill-canvas-folder-counts.ts <tenantId> [maxFoldersPerRun]'); process.exit(1); }
runWithTenant(tenantId, () => backfillFolderCounts(max ? Number(max) : undefined)).then((r) => console.log(JSON.stringify(r)), (e) => { console.error(e); process.exit(1); });
