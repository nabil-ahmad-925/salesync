import * as cdk from 'aws-cdk-lib';
import * as apigwv2 from 'aws-cdk-lib/aws-apigatewayv2';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as actions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subs from 'aws-cdk-lib/aws-sns-subscriptions';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import type { Construct } from 'constructs';
import type { SalesyncConfig } from '../config/environment';

export interface MonitoringStackProps extends cdk.StackProps {
  readonly config: SalesyncConfig;
  readonly functions: lambda.IFunction[];
  readonly httpApi: apigwv2.IHttpApi;
  readonly deadLetterQueue: sqs.IQueue;
}

                                                                                          
export class MonitoringStack extends cdk.Stack {
  readonly topic: sns.Topic;

  constructor(scope: Construct, id: string, props: MonitoringStackProps) {
    super(scope, id, props);
    this.topic = new sns.Topic(this, 'Alarms', { displayName: 'Salesync alarms', enforceSSL: true });
    if (props.config.alarmEmail) this.topic.addSubscription(new subs.EmailSubscription(props.config.alarmEmail));
    const action = new actions.SnsAction(this.topic);
    const alarm = (name: string, metric: cloudwatch.IMetric, threshold: number, description: string) => {
      const a = new cloudwatch.Alarm(this, name, { metric, threshold, evaluationPeriods: 1, comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD, treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING, alarmDescription: description });
      a.addAlarmAction(action);
      return a;
    };
    props.functions.forEach((fn, i) => alarm(`Errors${i}`, fn.metricErrors({ period: cdk.Duration.minutes(5), statistic: 'Sum' }), 1, `Lambda ${fn.functionName} had errors`));
    alarm('Api5xx', props.httpApi.metricServerError({ period: cdk.Duration.minutes(5), statistic: 'Sum' }), 5, 'The API returned five or more 5xx responses in 5 minutes');
    alarm('DeadLetterDepth', props.deadLetterQueue.metricApproximateNumberOfMessagesVisible({ period: cdk.Duration.minutes(5) }), 1, 'A message landed in the dead-letter queue');
  }
}
