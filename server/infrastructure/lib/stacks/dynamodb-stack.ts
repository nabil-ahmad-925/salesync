import * as cdk from 'aws-cdk-lib';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import type { Construct } from 'constructs';
import type { SalesyncConfig } from '../config/environment';

export interface DynamoDbStackProps extends cdk.StackProps { readonly config: SalesyncConfig }
export interface SalesyncTables { readonly core: dynamodb.Table; readonly events: dynamodb.Table; readonly stats: dynamodb.Table; readonly contacts: dynamodb.Table }

export class DynamoDbStack extends cdk.Stack {
  readonly tables: SalesyncTables;

  constructor(scope: Construct, id: string, props: DynamoDbStackProps) {
    super(scope, id, props);
    const base = {
      partitionKey: { name: 'PK', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'SK', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      deletionProtection: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    } satisfies Partial<dynamodb.TableProps>;

    const core = new dynamodb.Table(this, 'Core', { ...base, tableName: 'salesync-core' });
                                                                                                                   
    for (const n of [1, 2, 3, 4, 5]) {
      core.addGlobalSecondaryIndex({
        indexName: `GSI${n}`,
        partitionKey: { name: `GSI${n}PK`, type: dynamodb.AttributeType.STRING },
        sortKey: { name: `GSI${n}SK`, type: dynamodb.AttributeType.STRING },
        projectionType: dynamodb.ProjectionType.ALL,
      });
    }

    const events = new dynamodb.Table(this, 'Events', { ...base, tableName: 'salesync-events', stream: dynamodb.StreamViewType.NEW_IMAGE });
    const stats = new dynamodb.Table(this, 'Stats', { ...base, tableName: 'salesync-stats', timeToLiveAttribute: 'ttl' });                                 
    const contacts = new dynamodb.Table(this, 'Contacts', { ...base, tableName: 'salesync-contacts' });
    this.tables = { core, events, stats, contacts };
  }
}
