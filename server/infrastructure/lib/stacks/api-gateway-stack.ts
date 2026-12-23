import * as cdk from 'aws-cdk-lib';
import * as apigwv2 from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpLambdaAuthorizer, HttpLambdaResponseType } from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import type { Construct } from 'constructs';
import type { SalesyncConfig } from '../config/environment';
import { MODULES, MODULE_NAMES, type ModuleName } from '../config/modules';

export interface ApiGatewayStackProps extends cdk.StackProps {
  readonly config: SalesyncConfig;
  readonly moduleFunctions: Record<ModuleName, lambda.IFunction>;
  readonly authorizerFunction: lambda.IFunction;
}

export const API_BASE = '/api/v1';

export class ApiGatewayStack extends cdk.Stack {
  readonly httpApi: apigwv2.HttpApi;

  constructor(scope: Construct, id: string, props: ApiGatewayStackProps) {
    super(scope, id, props);
                                                                                                                         
                                                                                                                       
    const authorizer = new HttpLambdaAuthorizer('Authorizer', props.authorizerFunction, {
      responseTypes: [HttpLambdaResponseType.SIMPLE], identitySource: ['$request.header.Authorization'], resultsCacheTtl: cdk.Duration.seconds(60),
    });
    this.httpApi = new apigwv2.HttpApi(this, 'Api', { apiName: 'salesync', defaultAuthorizer: authorizer, createDefaultStage: false });

    const logGroup = new logs.LogGroup(this, 'AccessLogs', { retention: logs.RetentionDays.ONE_MONTH, removalPolicy: cdk.RemovalPolicy.DESTROY });
    const stage = new apigwv2.HttpStage(this, 'Stage', { httpApi: this.httpApi, stageName: '$default', autoDeploy: true, throttle: { rateLimit: 50, burstLimit: 100 } });
    const cfnStage = stage.node.defaultChild as apigwv2.CfnStage;
    cfnStage.accessLogSettings = {
      destinationArn: logGroup.logGroupArn,
      format: JSON.stringify({ requestId: '$context.requestId', ip: '$context.identity.sourceIp', time: '$context.requestTime', method: '$context.httpMethod', path: '$context.path', status: '$context.status', latency: '$context.responseLatency', user: '$context.authorizer.userId', error: '$context.error.message' }),
    };

    for (const name of MODULE_NAMES) {
      const integration = new HttpLambdaIntegration(`Integration-${name}`, props.moduleFunctions[name]);
      for (const prefix of MODULES[name].prefixes) {
        for (const p of [`${API_BASE}/${prefix}`, `${API_BASE}/${prefix}/{proxy+}`]) {
          this.httpApi.addRoutes({ path: p, methods: [apigwv2.HttpMethod.ANY], integration });
        }
      }
    }
  }
}
