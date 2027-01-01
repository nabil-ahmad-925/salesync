import { api, ApiError } from '@/lib/api/client';
import { ask } from '@/lib/feedback';

/**
 * Adds a task or opens one again. If its project is completed, asks first, then reopens the project in the same step.
 * False means the person decided against it, so nothing was changed.
 */
export async function writeTask(method: 'POST' | 'PATCH', path: string, body: Record<string, unknown>): Promise<boolean> {
  try { await api(method, path, body); return true; } catch (e) {
    if (!(e instanceof ApiError) || e.code !== 'project_completed') throw e;
  }
  const adding = path === '/project-tasks';
  const agreed = await ask(`This project is completed. Reopen it to ${adding ? 'add this task' : 'open this task again'}?`, adding ? 'Reopen and add task' : 'Reopen project');
  if (agreed) await api(method, path, { ...body, reopenProject: true });
  return agreed;
}
