import type { CloudFormationCustomResourceEvent } from 'aws-lambda';
import { setUpPlatform } from '../../shared/domain/platform';

export const handler = async (event: CloudFormationCustomResourceEvent) => {
  if (event.RequestType === 'Delete') return { PhysicalResourceId: event.PhysicalResourceId };
  const p = event.ResourceProperties as unknown as { AdminEmail: string; AdminName?: string; CompanyName?: string };
  const r = await setUpPlatform({ adminEmail: p.AdminEmail, adminName: p.AdminName, companyName: p.CompanyName });
  console.log('platform setup', JSON.stringify(r));
  return { PhysicalResourceId: 'salesync-platform', Data: { TenantId: r.tenantId } };
};
