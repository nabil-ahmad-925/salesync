import { AsyncLocalStorage } from 'node:async_hooks';

const storage = new AsyncLocalStorage<string>();

export function runWithTenant<T>(tenantId: string, work: () => T): T {
  if (!tenantId) throw new Error('tenantId is required');
  return storage.run(tenantId, work);
}

export const currentTenantId = (): string | undefined => storage.getStore();
export function requireTenantId(): string {
  const tenantId = currentTenantId();
  if (!tenantId) throw new Error('Tenant scope is required for this database operation');
  return tenantId;
}
