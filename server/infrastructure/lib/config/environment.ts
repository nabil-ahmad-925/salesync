   
                                                                                                    
                                                                                                    
                                                                                               
   
export interface SalesyncConfig {
  readonly aws: { readonly account: string | undefined; readonly region: 'us-east-1' };
  readonly domain: string | null;
  readonly hostedZone: { readonly id: string; readonly name: string } | null;
  readonly alarmEmail: string | null;
  readonly localOrigin: string;
}

const domain = process.env.SALESYNC_DOMAIN ?? null;
const zoneId = process.env.SALESYNC_HOSTED_ZONE_ID;
const zoneName = process.env.SALESYNC_HOSTED_ZONE_NAME;

export const config: SalesyncConfig = {
  aws: { account: process.env.CDK_DEFAULT_ACCOUNT ?? process.env.AWS_ACCOUNT_ID, region: 'us-east-1' },
  domain,
  hostedZone: zoneId && zoneName ? { id: zoneId, name: zoneName } : null,
  alarmEmail: process.env.SALESYNC_ALARM_EMAIL ?? null,
  localOrigin: 'http://localhost:3000',
};
