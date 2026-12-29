import { cleanupDeletedCanvases, type CleanupResult } from '../../shared/domain/canvas-cleanup';


export const handler = async (): Promise<CleanupResult> => cleanupDeletedCanvases();
