import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as nodejs from 'aws-cdk-lib/aws-lambda-nodejs';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import * as cr from 'aws-cdk-lib/custom-resources';
import type { Construct } from 'constructs';
import type { SalesyncConfig } from '../config/environment';
import {
  AUTHORIZER_ACCESS, BACKGROUND, BACKGROUND_ACCESS, MODULES, MODULE_NAMES, PLATFORM_SETUP_ACCESS,
  type Access, type BackgroundName, type FilesPrefix, type ModuleName,
} from '../config/modules';
import type { SalesyncTables } from './dynamodb-stack';
import type { OAuthSecrets } from './secrets-stack';

export interface LambdaStackProps extends cdk.StackProps {
  readonly config: SalesyncConfig;
  readonly tables: SalesyncTables;
  readonly filesBucket: s3.IBucket;
  readonly userPool: cognito.IUserPool;
  readonly userPoolClient: cognito.IUserPoolClient;
  readonly credentialsKey: kms.IKey;
  readonly oauthSecrets: OAuthSecrets;
}

const LAMBDAS = path.resolve(__dirname, '../../../lambdas');

export class LambdaStack extends cdk.Stack {
  readonly moduleFunctions: Record<ModuleName, nodejs.NodejsFunction>;
  readonly backgroundFunctions: Record<BackgroundName, nodejs.NodejsFunction>;
  readonly authorizerFunction: nodejs.NodejsFunction;
  readonly allFunctions: nodejs.NodejsFunction[];
                                                                                                                  
  readonly sendQueue: sqs.Queue;
  readonly deadLetterQueue: sqs.Queue;

  constructor(scope: Construct, id: string, props: LambdaStackProps) {
    super(scope, id, props);
    const { tables, filesBucket, userPool, userPoolClient, credentialsKey, oauthSecrets } = props;

    this.deadLetterQueue = new sqs.Queue(this, 'Dlq', { retentionPeriod: cdk.Duration.days(14), enforceSSL: true });
    this.sendQueue = new sqs.Queue(this, 'SendQueue', {
      visibilityTimeout: cdk.Duration.minutes(3), enforceSSL: true,
      deadLetterQueue: { queue: this.deadLetterQueue, maxReceiveCount: 3 },
    });

    const environment: Record<string, string> = {
      NODE_OPTIONS: '--enable-source-maps',
      TENANTS_TABLE: tables.tenants.tableName,
      ORGANIZATIONS_TABLE: tables.organizations.tableName, CONTACT_TABLE: tables.contacts.tableName,
      LEADS_TABLE: tables.leads.tableName, DEALS_TABLE: tables.deals.tableName, USERS_TABLE: tables.users.tableName,
      ACTIVITIES_TABLE: tables.activities.tableName, NOTES_TABLE: tables.notes.tableName, FILES_TABLE: tables.files.tableName,
      SETTINGS_TABLE: tables.settings.tableName, RELATIONSHIPS_TABLE: tables.relationships.tableName,
      EVENTS_TABLE: tables.events.tableName, STATS_TABLE: tables.stats.tableName,
      PIPELINES_TABLE: tables.pipelines.tableName,
      SCHEDULING_LINKS_TABLE: tables.schedulingLinks.tableName, EMAIL_ACCOUNTS_TABLE: tables.emailAccounts.tableName,
      CALENDAR_ACCOUNTS_TABLE: tables.calendarAccounts.tableName, EMAIL_THREADS_TABLE: tables.emailThreads.tableName,
      EMAIL_MESSAGES_TABLE: tables.emailMessages.tableName,
      EMAIL_DRAFTS_TABLE: tables.emailDrafts.tableName, EMAIL_TEMPLATES_TABLE: tables.emailTemplates.tableName,
      PROJECTS_TABLE: tables.projects.tableName, CANVASES_TABLE: tables.canvases.tableName, IMPORTS_TABLE: tables.imports.tableName,
      PROJECT_TASKS_TABLE: tables.projectTasks.tableName,
      FILES_BUCKET: filesBucket.bucketName, USER_POOL_ID: userPool.userPoolId, USER_POOL_CLIENT_ID: userPoolClient.userPoolClientId,
      CREDENTIALS_KEY_ID: credentialsKey.keyId, GOOGLE_OAUTH_SECRET_ARN: oauthSecrets.google.secretArn, MICROSOFT_OAUTH_SECRET_ARN: oauthSecrets.microsoft.secretArn,
      SEND_QUEUE_URL: this.sendQueue.queueUrl,
    };
    const make = (name: string, entry: string, opts: { memory?: number; timeout?: number } = {}) => new nodejs.NodejsFunction(this, name, {
      entry: path.join(LAMBDAS, 'src/handlers', entry), handler: 'handler',
      runtime: lambda.Runtime.NODEJS_22_X, architecture: lambda.Architecture.ARM_64,
      memorySize: opts.memory ?? 512, timeout: cdk.Duration.seconds(opts.timeout ?? 29), environment,
      projectRoot: LAMBDAS, depsLockFilePath: path.join(LAMBDAS, 'package-lock.json'),
      bundling: { minify: true, sourceMap: true, target: 'node22', externalModules: ['@aws-sdk/*'] },                                    
      logGroup: new logs.LogGroup(this, `${name}Logs`, { retention: logs.RetentionDays.ONE_MONTH, removalPolicy: cdk.RemovalPolicy.DESTROY }),
    });

                                                                    
    // Gives one Lambda exactly what config/modules.ts lists for it, and nothing else.
    const S3_ACTIONS = { get: 's3:GetObject', put: 's3:PutObject', delete: 's3:DeleteObject' } as const;
    const grant = (fn: nodejs.NodejsFunction, access: Access) => {
      for (const t of access.write ?? []) tables[t].grantReadWriteData(fn);
      for (const t of access.read ?? []) tables[t].grantReadData(fn);
      for (const [prefix, ops] of Object.entries(access.files ?? {}) as [FilesPrefix, readonly ('get' | 'put' | 'delete')[]][]) {
        fn.addToRolePolicy(new iam.PolicyStatement({ actions: ops.map((o) => S3_ACTIONS[o]), resources: [filesBucket.arnForObjects(`${prefix}*`)] }));
      }
      if (access.kms === 'decrypt') credentialsKey.grantDecrypt(fn);
      if (access.kms === 'encrypt-decrypt') credentialsKey.grantEncryptDecrypt(fn);
      if (access.oauth) { oauthSecrets.google.grantRead(fn); oauthSecrets.microsoft.grantRead(fn); }
      if (access.sendQueue) this.sendQueue.grantSendMessages(fn);
      if (access.cognito?.length) fn.addToRolePolicy(new iam.PolicyStatement({ actions: access.cognito.map((a) => `cognito-idp:${a}`), resources: [userPool.userPoolArn] }));
    };

    this.authorizerFunction = make('Authorizer', 'authorizer/index.ts', { memory: 256, timeout: 10 });
    grant(this.authorizerFunction, AUTHORIZER_ACCESS);

    const modules = {} as Record<ModuleName, nodejs.NodejsFunction>;
    for (const name of MODULE_NAMES) {
      const fn = make(`Module-${name}`, `${name}/index.ts`);
      modules[name] = fn;
      grant(fn, MODULES[name].access);
    }
    this.moduleFunctions = modules;

                                                                                                             
    const entries: Record<BackgroundName, { entry: string; timeout: number; memory?: number }> = {
      aggregator: { entry: 'background/aggregator.ts', timeout: 60 },
      mailSync: { entry: 'background/mail-sync.ts', timeout: 110 },
      calendarSync: { entry: 'background/calendar-sync.ts', timeout: 110 },
      sendMail: { entry: 'background/send-mail.ts', timeout: 60 },
      canvasCleanup: { entry: 'background/canvas-cleanup.ts', timeout: 110 },
      importWorker: { entry: 'background/import-worker.ts', timeout: 300, memory: 1024 },
    };
    const background = {} as Record<BackgroundName, nodejs.NodejsFunction>;
    for (const name of BACKGROUND) {
      const fn = make(`Job-${name}`, entries[name].entry, { timeout: entries[name].timeout, memory: entries[name].memory });
      background[name] = fn;
      grant(fn, BACKGROUND_ACCESS[name]);
    }
    this.sendQueue.grantConsumeMessages(background.sendMail);
    this.backgroundFunctions = background;
    // Salesync's own company, set up on every deploy from SALESYNC_PLATFORM_ADMIN_EMAIL (see lambdas/src/shared/domain/platform.ts).
    // It skips what already exists, so running it each time is harmless and repairs anything missing.
    const platformAdmin = props.config.platformAdmin;
    if (platformAdmin) {
      const setup = make('PlatformSetup', 'platform-setup/index.ts', { timeout: 300 });
      grant(setup, PLATFORM_SETUP_ACCESS);
      const provider = new cr.Provider(this, 'PlatformSetupProvider', { onEventHandler: setup });
      new cdk.CustomResource(this, 'PlatformSetupRun', {
        serviceToken: provider.serviceToken,
        properties: {
          AdminEmail: platformAdmin.email, AdminName: platformAdmin.name ?? '', CompanyName: platformAdmin.companyName ?? '',
          DeployedAt: new Date().toISOString(), // changes every synth, so CloudFormation runs the setup on every deploy
        },
      });
    }

    this.allFunctions = [this.authorizerFunction, ...Object.values(modules), ...Object.values(background)];
  }
}
