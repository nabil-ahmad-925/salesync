   
                                                                                                    
                                                                                                    
                                                                                               
   
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

// Settings come from server/infrastructure/.env (see .env.example) or the process environment.
// Variables that are already set (for example in CI) win over the file.
const envFile = resolve(__dirname, '../../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const required = (name: string): string => {
  const v = process.env[name];
  if (!v) throw new Error(`Missing environment variable ${name}. Set it in server/infrastructure/.env (see .env.example).`);
  return v;
};

export interface SalesyncConfig {
  readonly aws: { readonly account: string | undefined; readonly region: string };
  /** ACM certificates for CloudFront must live in this region (set SALESYNC_CERTIFICATE_REGION). Only set when a domain is used. */
  readonly certificateRegion: string | null;
  readonly domain: string | null;
  readonly hostedZone: { readonly id: string; readonly name: string } | null;
  readonly alarmEmail: string | null;
  /**
   * Salesync's own admin. Every deploy makes sure they have a login (Cognito emails a temporary password the first time),
   * that their company is set up, and that it is the platform company, whose admins can create customer companies.
   * Null: nothing is set up and nobody can create companies.
   */
  readonly platformAdmin: { readonly email: string; readonly name: string | null; readonly companyName: string | null } | null;
  readonly localOrigin: string;
}

const domain = process.env.SALESYNC_DOMAIN ?? null;
const zoneId = process.env.SALESYNC_HOSTED_ZONE_ID;
const zoneName = process.env.SALESYNC_HOSTED_ZONE_NAME;

export const config: SalesyncConfig = {
  aws: { account: process.env.CDK_DEFAULT_ACCOUNT ?? process.env.AWS_ACCOUNT_ID, region: required('AWS_REGION') },
  certificateRegion: domain ? required('SALESYNC_CERTIFICATE_REGION') : null,
  domain,
  hostedZone: zoneId && zoneName ? { id: zoneId, name: zoneName } : null,
  alarmEmail: process.env.SALESYNC_ALARM_EMAIL ?? null,
  platformAdmin: process.env.SALESYNC_PLATFORM_ADMIN_EMAIL
    ? { email: process.env.SALESYNC_PLATFORM_ADMIN_EMAIL, name: process.env.SALESYNC_PLATFORM_ADMIN_NAME || null, companyName: process.env.SALESYNC_COMPANY_NAME || null }
    : null,
  localOrigin: 'http://localhost:3000',
};
