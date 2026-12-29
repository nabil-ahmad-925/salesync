import { cleanupDeletedCanvases, type CleanupResult } from '../../shared/domain/canvas-cleanup';

/** Scheduled (EventBridge, every 10 minutes). Bounded per run; see shared/domain/canvas-cleanup.ts. */
export const handler = async (): Promise<CleanupResult> => cleanupDeletedCanvases();
