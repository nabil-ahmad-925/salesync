import * as cdk from 'aws-cdk-lib';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as route53 from 'aws-cdk-lib/aws-route53';
import type { Construct } from 'constructs';
import type { SalesyncConfig } from '../config/environment';

export interface CertificateStackProps extends cdk.StackProps { readonly config: SalesyncConfig }

                                                                            
export class CertificateStack extends cdk.Stack {
  readonly certificate: acm.ICertificate;

  constructor(scope: Construct, id: string, props: CertificateStackProps) {
    super(scope, id, props);
    const { domain, hostedZone } = props.config;
    if (!domain) throw new Error('CertificateStack needs config.domain (set SALESYNC_DOMAIN)');
    this.certificate = new acm.Certificate(this, 'Certificate', {
      domainName: domain,
      validation: hostedZone
        ? acm.CertificateValidation.fromDns(route53.HostedZone.fromHostedZoneAttributes(this, 'Zone', { hostedZoneId: hostedZone.id, zoneName: hostedZone.name }))
        : acm.CertificateValidation.fromDns(),                                    
    });
  }
}
