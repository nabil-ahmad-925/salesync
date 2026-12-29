









import { runWithTenant } from '../src/shared/db/tenant-context';
import { backfillFolderCounts } from '../src/shared/domain/canvas-folder-counts';

const [tenantId, max] = process.argv.slice(2);
if (!tenantId) { console.error('usage: backfill-canvas-folder-counts.ts <tenantId> [maxFoldersPerRun]'); process.exit(1); }
runWithTenant(tenantId, () => backfillFolderCounts(max ? Number(max) : undefined)).then((r) => console.log(JSON.stringify(r)), (e) => { console.error(e); process.exit(1); });
