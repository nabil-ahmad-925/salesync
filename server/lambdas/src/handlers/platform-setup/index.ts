import type { CloudFormationCustomResourceEvent } from 'aws-lambda';
import { setUpPlatform } from '../../shared/domain/platform';

/*
 * Called by CloudFormation during `cdk deploy` (a custom resource in the Lambda stack), never by the API.
 * It sets up Salesync's own company from the deploy settings. Removing the resource changes nothing: companies are never deleted here.
 * If it fails, the deploy fails and shows this error in the CloudFormation events.
 */
export const handler = async (event: CloudFormationCustomResourceEvent) => {
  if (event.RequestType === 'Delete') return { PhysicalResourceId: event.PhysicalResourceId };
  const p = event.ResourceProperties as unknown as { AdminEmail: string; AdminName?: string; CompanyName?: string };
  const r = await setUpPlatform({ adminEmail: p.AdminEmail, adminName: p.AdminName, companyName: p.CompanyName });
  console.log('platform setup', JSON.stringify(r));
  return { PhysicalResourceId: 'salesync-platform', Data: { TenantId: r.tenantId } };
};
