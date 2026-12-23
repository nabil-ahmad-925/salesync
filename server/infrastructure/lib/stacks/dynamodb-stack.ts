import * as cdk from 'aws-cdk-lib';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import type { Construct } from 'constructs';
import type { SalesyncConfig } from '../config/environment';

export interface DynamoDbStackProps extends cdk.StackProps { readonly config: SalesyncConfig }

export interface SalesyncTables {
  readonly organizations: dynamodb.Table;
  readonly contacts: dynamodb.Table;
  readonly leads: dynamodb.Table;
  readonly deals: dynamodb.Table;
  readonly users: dynamodb.Table;
  readonly activities: dynamodb.Table;
  readonly notes: dynamodb.Table;
  readonly files: dynamodb.Table;
  readonly settings: dynamodb.Table;
  readonly relationships: dynamodb.Table;
  readonly events: dynamodb.Table;
  readonly stats: dynamodb.Table;
  readonly pipelines: dynamodb.Table;
  readonly products: dynamodb.Table;
  readonly schedulingLinks: dynamodb.Table;
  readonly emailAccounts: dynamodb.Table;
  readonly calendarAccounts: dynamodb.Table;
  readonly emailThreads: dynamodb.Table;
  readonly emailMessages: dynamodb.Table;
  readonly emailDrafts: dynamodb.Table;
  readonly emailTemplates: dynamodb.Table;
  readonly projects: dynamodb.Table;
  readonly projectTasks: dynamodb.Table;
  readonly canvases: dynamodb.Table;
  readonly imports: dynamodb.Table;
}

export class DynamoDbStack extends cdk.Stack {
  readonly tables: SalesyncTables;

  constructor(scope: Construct, id: string, props: DynamoDbStackProps) {
    super(scope, id, props);

    this.tables = {
      organizations: new dynamodb.Table(this, 'Organizations', {
        tableName: 'salesync-organizations',
        partitionKey: { name: 'tenantId', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'organizationId', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      contacts: new dynamodb.Table(this, 'Contacts', {
        tableName: 'salesync-contact',
        partitionKey: { name: 'tenantId', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'contactItemId', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      leads: new dynamodb.Table(this, 'Leads', {
        tableName: 'salesync-leads',
        partitionKey: { name: 'tenantId', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'leadId', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      deals: new dynamodb.Table(this, 'Deals', {
        tableName: 'salesync-deals',
        partitionKey: { name: 'tenantId', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'dealId', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      users: new dynamodb.Table(this, 'Users', {
        tableName: 'salesync-users',
        partitionKey: { name: 'tenantId', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'userId', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      activities: new dynamodb.Table(this, 'Activities', {
        tableName: 'salesync-activities',
        partitionKey: { name: 'tenantId', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'activityId', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      notes: new dynamodb.Table(this, 'Notes', {
        tableName: 'salesync-notes',
        partitionKey: { name: 'tenantId', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'noteItemId', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      files: new dynamodb.Table(this, 'Files', {
        tableName: 'salesync-files',
        partitionKey: { name: 'tenantId', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'fileId', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      settings: new dynamodb.Table(this, 'Settings', {
        tableName: 'salesync-settings',
        partitionKey: { name: 'tenantId', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'settingId', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      relationships: new dynamodb.Table(this, 'Relationships', {
        tableName: 'salesync-relationships',
        partitionKey: { name: 'tenantId', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'relationshipId', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      events: new dynamodb.Table(this, 'Events', {
        tableName: 'salesync-events',
        partitionKey: { name: 'tenantId', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'eventId', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
        stream: dynamodb.StreamViewType.NEW_IMAGE,
      }),
      stats: new dynamodb.Table(this, 'Stats', {
        tableName: 'salesync-stats',
        partitionKey: { name: 'tenantId', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'statId', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
        timeToLiveAttribute: 'ttl',
      }),
      pipelines: new dynamodb.Table(this, 'Pipelines', {
        tableName: 'salesync-pipelines',
        partitionKey: { name: 'tenantId', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'pipelineId', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      products: new dynamodb.Table(this, 'Products', {
        tableName: 'salesync-products',
        partitionKey: { name: 'tenantId', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'productId', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      schedulingLinks: new dynamodb.Table(this, 'SchedulingLinks', {
        tableName: 'salesync-scheduling-links',
        partitionKey: { name: 'tenantId', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'schedulingLinkId', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      emailAccounts: new dynamodb.Table(this, 'EmailAccounts', {
        tableName: 'salesync-email-accounts',
        partitionKey: { name: 'tenantId', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'emailAccountId', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      calendarAccounts: new dynamodb.Table(this, 'CalendarAccounts', {
        tableName: 'salesync-calendar-accounts',
        partitionKey: { name: 'tenantId', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'calendarAccountId', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      emailThreads: new dynamodb.Table(this, 'EmailThreads', {
        tableName: 'salesync-email-threads',
        partitionKey: { name: 'tenantId', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'emailThreadId', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      emailMessages: new dynamodb.Table(this, 'EmailMessages', {
        tableName: 'salesync-email-messages',
        partitionKey: { name: 'tenantId', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'emailMessageId', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      emailDrafts: new dynamodb.Table(this, 'EmailDrafts', {
        tableName: 'salesync-email-drafts',
        partitionKey: { name: 'tenantId', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'emailDraftId', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      emailTemplates: new dynamodb.Table(this, 'EmailTemplates', {
        tableName: 'salesync-email-templates',
        partitionKey: { name: 'tenantId', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'emailTemplateId', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      projects: new dynamodb.Table(this, 'Projects', {
        tableName: 'salesync-projects',
        partitionKey: { name: 'tenantId', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'projectItemId', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      projectTasks: new dynamodb.Table(this, 'ProjectTasks', {
        tableName: 'salesync-project-tasks',
        partitionKey: { name: 'tenantId', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'projectTaskId', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      canvases: new dynamodb.Table(this, 'Canvases', {
        tableName: 'salesync-canvases',
        partitionKey: { name: 'tenantId', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'canvasItemId', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      imports: new dynamodb.Table(this, 'Imports', {
        tableName: 'salesync-imports',
        partitionKey: { name: 'tenantId', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'importId', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
    };

    const addIndexes = (table: dynamodb.Table, indexes: number[]) => {
      for (const index of indexes) table.addGlobalSecondaryIndex({
        indexName: `GSI${index}`,
        partitionKey: { name: `GSI${index}PK`, type: dynamodb.AttributeType.STRING },
        sortKey: { name: `GSI${index}SK`, type: dynamodb.AttributeType.STRING },
        projectionType: dynamodb.ProjectionType.ALL,
      });
    };
    for (const table of Object.values(this.tables)) addIndexes(table, [6]);
    addIndexes(this.tables.contacts, [1, 2, 4, 5]);
    addIndexes(this.tables.organizations, [1, 2, 5]);
    addIndexes(this.tables.leads, [1, 2, 4, 5]);
    addIndexes(this.tables.deals, [1, 2, 4, 5]);
    addIndexes(this.tables.users, [1, 2]);
    addIndexes(this.tables.activities, [1, 2, 4]);
    addIndexes(this.tables.relationships, [3]);
    addIndexes(this.tables.pipelines, [2]);
    addIndexes(this.tables.products, [2]);
    addIndexes(this.tables.schedulingLinks, [1, 2]);
    addIndexes(this.tables.emailAccounts, [1, 2]);
    addIndexes(this.tables.calendarAccounts, [1, 2]);
    addIndexes(this.tables.emailThreads, [1, 4]);
    addIndexes(this.tables.emailMessages, [4]);
    addIndexes(this.tables.emailDrafts, [1, 2, 4]);
    addIndexes(this.tables.emailTemplates, [2]);
    addIndexes(this.tables.projects, [4, 5]);
    addIndexes(this.tables.canvases, [2, 4, 5]);
  }
}
