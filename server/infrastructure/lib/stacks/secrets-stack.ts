import * as cdk from 'aws-cdk-lib';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import type { Construct } from 'constructs';
import type { SalesyncConfig } from '../config/environment';

export interface SecretsStackProps extends cdk.StackProps { readonly config: SalesyncConfig }
export interface OAuthSecrets { readonly google: secretsmanager.Secret; readonly microsoft: secretsmanager.Secret }

export class SecretsStack extends cdk.Stack {
                                                                   
  readonly credentialsKey: kms.Key;
  readonly oauthSecrets: OAuthSecrets;

  constructor(scope: Construct, id: string, props: SecretsStackProps) {
    super(scope, id, props);
    this.credentialsKey = new kms.Key(this, 'CredentialsKey', { alias: 'alias/salesync-credentials', description: 'Salesync credentials vault', enableKeyRotation: true, removalPolicy: cdk.RemovalPolicy.RETAIN });
                                                                                                                               
    const placeholder = cdk.SecretValue.unsafePlainText(JSON.stringify({ clientId: '', clientSecret: '' }));
    const make = (name: string) => new secretsmanager.Secret(this, `${name}OAuth`, { secretName: `salesync/oauth/${name.toLowerCase()}`, secretStringValue: placeholder, removalPolicy: cdk.RemovalPolicy.RETAIN });
    this.oauthSecrets = { google: make('Google'), microsoft: make('Microsoft') };
  }
}
