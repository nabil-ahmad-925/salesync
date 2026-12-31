import * as cdk from 'aws-cdk-lib';
import { resolve } from 'node:path';
import { config } from '../lib/config/environment';
import { CertificateStack } from '../lib/stacks/certificate-stack';
import { CognitoStack } from '../lib/stacks/cognito-stack';
import { DynamoDbStack } from '../lib/stacks/dynamodb-stack';
import { S3Stack } from '../lib/stacks/s3-stack';
import { SecretsStack } from '../lib/stacks/secrets-stack';
import { LambdaStack } from '../lib/stacks/lambda-stack';
import { ApiGatewayStack } from '../lib/stacks/api-gateway-stack';
import { EventsStack } from '../lib/stacks/events-stack';
import { CloudFrontStack } from '../lib/stacks/cloudfront-stack';
import { hasSiteBuild, SiteStack } from '../lib/stacks/site-stack';
import { MonitoringStack } from '../lib/stacks/monitoring-stack';

const app = new cdk.App();
const name = (s: string) => `Salesync-${s}`;                                        
const env = config.aws;

                                                                                                                                      
// CloudFront only accepts certificates from one specific region, so the certificate stack has its own region setting.
const certificate = config.domain ? new CertificateStack(app, name('Certificate'), { env: { ...env, region: config.certificateRegion as string }, crossRegionReferences: true, config }) : undefined;
const cognito = new CognitoStack(app, name('Cognito'), { env, config });
const dynamo = new DynamoDbStack(app, name('Dynamo'), { env, config });
const s3 = new S3Stack(app, name('S3'), { env, config });
const secrets = new SecretsStack(app, name('Secrets'), { env, config });
const lambdas = new LambdaStack(app, name('Lambda'), {
  env, config,
  tables: dynamo.tables,
  filesBucket: s3.filesBucket,
  userPool: cognito.userPool,
  userPoolClient: cognito.userPoolClient,
  credentialsKey: secrets.credentialsKey,
  oauthSecrets: secrets.oauthSecrets,                        
});
const api = new ApiGatewayStack(app, name('Api'), { env, config, moduleFunctions: lambdas.moduleFunctions, authorizerFunction: lambdas.authorizerFunction });
new EventsStack(app, name('Events'), {
  env, config, eventsTable: dynamo.tables.events, functions: lambdas.backgroundFunctions,
  filesBucket: s3.filesBucket, sendQueue: lambdas.sendQueue, deadLetterQueue: lambdas.deadLetterQueue,
});
const cdn = new CloudFrontStack(app, name('CloudFront'), { env, crossRegionReferences: !!config.domain, config, siteBucket: s3.siteBucket, httpApi: api.httpApi, certificate: certificate?.certificate });
// Uploads the frontend when client/out exists. Without a build (as in the deploy-server workflow) the stack is left out and the
// live site stays as it is.
const clientDir = resolve(__dirname, '../../../client');
if (hasSiteBuild(clientDir)) new SiteStack(app, name('Site'), { env, siteBucket: s3.siteBucket, distribution: cdn.distribution, clientDir });
else console.warn('client/out not found: the frontend will not be uploaded. Run "npm run build" in client to include it.');
new MonitoringStack(app, name('Monitoring'), { env, config, functions: lambdas.allFunctions, httpApi: api.httpApi, deadLetterQueue: lambdas.deadLetterQueue });
