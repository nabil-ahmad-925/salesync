import * as cdk from 'aws-cdk-lib';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import type { Construct } from 'constructs';
import type { SalesyncConfig } from '../config/environment';

export interface DynamoDbStackProps extends cdk.StackProps { readonly config: SalesyncConfig }

export interface SalesyncTables {
  readonly tenants: dynamodb.Table;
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
      tenants: new dynamodb.Table(this, 'Tenants', {
        tableName: 'salesync-tenants',
        partitionKey: { name: 'TENANT#<tenantId>', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'TENANT#<tenantId>#EMAIL#<email>', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      organizations: new dynamodb.Table(this, 'Organizations', {
        tableName: 'salesync-organizations',
        partitionKey: { name: 'TENANT#<tenantId>', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'ORG#<city>#<orgId>', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      contacts: new dynamodb.Table(this, 'Contacts', {
        tableName: 'salesync-contact',
        partitionKey: { name: 'TENANT#<tenantId>', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'CONTACT#<orgId>#<role>#<contactId>', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      leads: new dynamodb.Table(this, 'Leads', {
        tableName: 'salesync-leads',
        partitionKey: { name: 'TENANT#<tenantId>', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'LEAD#<leadId>', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      deals: new dynamodb.Table(this, 'Deals', {
        tableName: 'salesync-deals',
        partitionKey: { name: 'TENANT#<tenantId>', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'DEAL#<dealId>', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      users: new dynamodb.Table(this, 'Users', {
        tableName: 'salesync-users',
        partitionKey: { name: 'TENANT#<tenantId>', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'USER#<userId>', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      activities: new dynamodb.Table(this, 'Activities', {
        tableName: 'salesync-activities',
        partitionKey: { name: 'TENANT#<tenantId>', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'ACTIVITY#<activityId>', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      notes: new dynamodb.Table(this, 'Notes', {
        tableName: 'salesync-notes',
        partitionKey: { name: 'TENANT#<tenantId>', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'NOTE#<noteId>#<itemType>#<itemId>', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      files: new dynamodb.Table(this, 'Files', {
        tableName: 'salesync-files',
        partitionKey: { name: 'TENANT#<tenantId>', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'FILE#<fileId>', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      settings: new dynamodb.Table(this, 'Settings', {
        tableName: 'salesync-settings',
        partitionKey: { name: 'TENANT#<tenantId>', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'CONFIG#<configType>#<configId>', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      relationships: new dynamodb.Table(this, 'Relationships', {
        tableName: 'salesync-relationships',
        partitionKey: { name: 'TENANT#<tenantId>', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'REL#<parentType>#<parentId>#<childType>#<childId>', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      events: new dynamodb.Table(this, 'Events', {
        tableName: 'salesync-events',
        partitionKey: { name: 'TENANT#<tenantId>', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'EVENT#<entityType>#<entityId>#<timestamp>#<eventId>', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
        stream: dynamodb.StreamViewType.NEW_IMAGE,
      }),
      stats: new dynamodb.Table(this, 'Stats', {
        tableName: 'salesync-stats',
        partitionKey: { name: 'TENANT#<tenantId>', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'STAT#<statType>#<period>#<statId>', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
        timeToLiveAttribute: 'ttl',
      }),
      pipelines: new dynamodb.Table(this, 'Pipelines', {
        tableName: 'salesync-pipelines',
        partitionKey: { name: 'TENANT#<tenantId>', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'PIPELINE#<pipelineId>#<itemType>#<itemId>', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      schedulingLinks: new dynamodb.Table(this, 'SchedulingLinks', {
        tableName: 'salesync-scheduling-links',
        partitionKey: { name: 'TENANT#<tenantId>', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'SCHEDULING_LINK#<linkId>', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      emailAccounts: new dynamodb.Table(this, 'EmailAccounts', {
        tableName: 'salesync-email-accounts',
        partitionKey: { name: 'TENANT#<tenantId>', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'EMAIL_ACCOUNT#<accountId>', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      calendarAccounts: new dynamodb.Table(this, 'CalendarAccounts', {
        tableName: 'salesync-calendar-accounts',
        partitionKey: { name: 'TENANT#<tenantId>', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'CALENDAR_ACCOUNT#<accountId>', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      emailThreads: new dynamodb.Table(this, 'EmailThreads', {
        tableName: 'salesync-email-threads',
        partitionKey: { name: 'TENANT#<tenantId>', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'THREAD#<threadId>#<itemType>#<itemId>', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      emailMessages: new dynamodb.Table(this, 'EmailMessages', {
        tableName: 'salesync-email-messages',
        partitionKey: { name: 'TENANT#<tenantId>', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'MESSAGE#<messageId>', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      emailDrafts: new dynamodb.Table(this, 'EmailDrafts', {
        tableName: 'salesync-email-drafts',
        partitionKey: { name: 'TENANT#<tenantId>', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'DRAFT#<draftId>', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      emailTemplates: new dynamodb.Table(this, 'EmailTemplates', {
        tableName: 'salesync-email-templates',
        partitionKey: { name: 'TENANT#<tenantId>', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'TEMPLATE#<templateId>', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      projects: new dynamodb.Table(this, 'Projects', {
        tableName: 'salesync-projects',
        partitionKey: { name: 'TENANT#<tenantId>', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'PROJECT#<projectId>#<itemType>#<itemId>', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      projectTasks: new dynamodb.Table(this, 'ProjectTasks', {
        tableName: 'salesync-project-tasks',
        partitionKey: { name: 'TENANT#<tenantId>', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'TASK#<taskId>', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      canvases: new dynamodb.Table(this, 'Canvases', {
        tableName: 'salesync-canvases',
        partitionKey: { name: 'TENANT#<tenantId>', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'CANVAS#<canvasId>#<itemType>#<itemId>', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
      }),
      imports: new dynamodb.Table(this, 'Imports', {
        tableName: 'salesync-imports',
        partitionKey: { name: 'TENANT#<tenantId>', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'IMPORT#<importId>', type: dynamodb.AttributeType.STRING },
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
    for (const [name, table] of Object.entries(this.tables)) if (name !== 'tenants') addIndexes(table, [6]);
    addIndexes(this.tables.contacts, [1, 2, 4, 5]);
    addIndexes(this.tables.organizations, [1, 2, 5]);
    addIndexes(this.tables.leads, [1, 2, 4, 5]);
    addIndexes(this.tables.deals, [1, 2, 4, 5]);
    addIndexes(this.tables.users, [1, 2]);
    addIndexes(this.tables.activities, [1, 2, 4]);
    addIndexes(this.tables.relationships, [3]);
    addIndexes(this.tables.pipelines, [2]);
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
