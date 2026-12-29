import * as cdk from 'aws-cdk-lib';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as sources from 'aws-cdk-lib/aws-lambda-event-sources';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import type { Construct } from 'constructs';
import type { SalesyncConfig } from '../config/environment';
import type { BackgroundName } from '../config/modules';

export interface EventsStackProps extends cdk.StackProps {
  readonly config: SalesyncConfig;
  readonly eventsTable: dynamodb.ITable;
  readonly functions: Record<BackgroundName, lambda.IFunction>;
  readonly filesBucket: s3.IBucket;
  readonly sendQueue: sqs.IQueue;
  readonly deadLetterQueue: sqs.IQueue;
}

                                                                                                   
export class EventsStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: EventsStackProps) {
    super(scope, id, props);
    const { functions } = props;

                                                                                                                  
    new events.Rule(this, 'MailSync', { schedule: events.Schedule.rate(cdk.Duration.minutes(2)), targets: [new targets.LambdaFunction(functions.mailSync, { retryAttempts: 0 })] });
    new events.Rule(this, 'CalendarSync', { schedule: events.Schedule.rate(cdk.Duration.minutes(5)), targets: [new targets.LambdaFunction(functions.calendarSync, { retryAttempts: 0 })] });
    // Bounded purge of the nodes/edges of soft-deleted canvases (work queue: CANVAS#CLEANUP marker items).
    new events.Rule(this, 'CanvasCleanup', { schedule: events.Schedule.rate(cdk.Duration.minutes(10)), targets: [new targets.LambdaFunction(functions.canvasCleanup, { retryAttempts: 0 })] });

                                                                                                                         
    (functions.aggregator as lambda.Function).addEventSource(new sources.DynamoEventSource(props.eventsTable as dynamodb.Table, {
      startingPosition: lambda.StartingPosition.TRIM_HORIZON, batchSize: 100, bisectBatchOnError: true, retryAttempts: 5,
      reportBatchItemFailures: true, onFailure: new sources.SqsDlq(props.deadLetterQueue),
    }));
    (functions.sendMail as lambda.Function).addEventSource(new sources.SqsEventSource(props.sendQueue, { batchSize: 1 }));

                                                                                                                                
    new events.Rule(this, 'ImportUploaded', {
      eventPattern: { source: ['aws.s3'], detailType: ['Object Created'], detail: { bucket: { name: [props.filesBucket.bucketName] }, object: { key: [{ prefix: 'imports/' }] } } },
      targets: [new targets.LambdaFunction(functions.importWorker, {
        event: events.RuleTargetInput.fromObject({ Records: [{ s3: { object: { key: events.EventField.fromPath('$.detail.object.key') } } }] }),
      })],
    });
  }
}
