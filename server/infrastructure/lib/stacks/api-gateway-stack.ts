import * as cdk from 'aws-cdk-lib';
import * as apigwv2 from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpLambdaAuthorizer, HttpLambdaResponseType } from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import type { Construct } from 'constructs';
import type { SalesyncConfig } from '../config/environment';
import { MODULE_NAMES, type ModuleName } from '../config/modules';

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

    const methods = {
      GET: apigwv2.HttpMethod.GET,
      POST: apigwv2.HttpMethod.POST,
      PUT: apigwv2.HttpMethod.PUT,
      PATCH: apigwv2.HttpMethod.PATCH,
      DELETE: apigwv2.HttpMethod.DELETE,
    } as const;
    type MethodName = keyof typeof methods;
    const endpoints: Record<ModuleName, Array<[MethodName, string]>> = {
      users: [
        ['GET', '/me'], ['PATCH', '/me'], ['GET', '/users'], ['POST', '/users'], ['PATCH', '/users/{id}'], ['PUT', '/users/{id}/role'], ['POST', '/users/{id}/resend-invite'],
        ['GET', '/roles'], ['POST', '/roles'], ['GET', '/roles/{id}'], ['PATCH', '/roles/{id}'], ['DELETE', '/roles/{id}'],
      ],
      contacts: [
        ['GET', '/contacts'], ['POST', '/contacts'], ['GET', '/contacts/duplicates'], ['GET', '/contacts/duplicates/preview'], ['POST', '/duplicate-rules/preview'], ['POST', '/contacts/merge'],
        ['GET', '/contacts/{id}'], ['PATCH', '/contacts/{id}'], ['DELETE', '/contacts/{id}'],
        ['POST', '/contacts/{id}/convert-to-lead'], ['GET', '/organizations'], ['POST', '/organizations'],
        ['GET', '/organizations/duplicates'], ['GET', '/organizations/duplicates/preview'],
        ['GET', '/organizations/{id}'], ['PATCH', '/organizations/{id}'], ['DELETE', '/organizations/{id}'],
        ['POST', '/imports'], ['GET', '/imports/{id}'], ['GET', '/search'],
      ],
      leads: [
        ['GET', '/leads'], ['POST', '/leads'], ['GET', '/leads/{id}'], ['PATCH', '/leads/{id}'], ['DELETE', '/leads/{id}'],
        ['POST', '/leads/{id}/archive'], ['POST', '/leads/{id}/unarchive'], ['POST', '/leads/{id}/convert'],
      ],
      deals: [
        ['GET', '/deals/board'], ['GET', '/deals'], ['POST', '/deals'], ['GET', '/deals/{id}'], ['PATCH', '/deals/{id}'],
        ['DELETE', '/deals/{id}'], ['POST', '/deals/{id}/move'], ['POST', '/deals/{id}/won'], ['POST', '/deals/{id}/lost'],
        ['POST', '/deals/{id}/reopen'], ['GET', '/pipelines'], ['POST', '/pipelines'],
        ['PATCH', '/pipelines/{id}'], ['DELETE', '/pipelines/{id}'], ['POST', '/pipelines/reorder'], ['PUT', '/pipelines/{id}/stages'],
      ],
      activities: [
        ['GET', '/activities'], ['POST', '/activities'], ['GET', '/activities/{id}'], ['PATCH', '/activities/{id}'],
        ['POST', '/activities/{id}/done'], ['DELETE', '/activities/{id}'],
      ],
      notes: [
        ['GET', '/notes'], ['POST', '/notes'], ['PATCH', '/notes/{id}'], ['DELETE', '/notes/{id}'],
        ['GET', '/notes/{id}/comments'], ['POST', '/notes/{id}/comments'], ['POST', '/files/upload-url'], ['POST', '/files'],
        ['GET', '/files'], ['GET', '/files/{id}/download-url'], ['DELETE', '/files/{id}'], ['GET', '/history'],
      ],
      settings: [
        ['GET', '/labels'], ['POST', '/labels'], ['PATCH', '/labels/{id}'], ['DELETE', '/labels/{id}'],
        ['GET', '/channels'], ['POST', '/channels'], ['PATCH', '/channels/{id}'], ['DELETE', '/channels/{id}'],
        ['GET', '/field-options'], ['POST', '/field-options'], ['PATCH', '/field-options/{id}'], ['DELETE', '/field-options/{id}'],
        ['GET', '/duplicate-rules/fields'], ['GET', '/duplicate-rules'], ['PUT', '/duplicate-rules'],
        ['GET', '/saved-filters'], ['POST', '/saved-filters'], ['PATCH', '/saved-filters/{id}'], ['DELETE', '/saved-filters/{id}'],
        ['GET', '/view-preferences/{key}'], ['PUT', '/view-preferences/{key}'], ['GET', '/users-directory'],
      ],
      insights: [['GET', '/insights/overview'], ['POST', '/outreach-events']],
      projects: [
        ['GET', '/project-board'], ['POST', '/project-columns'], ['PATCH', '/project-columns/{id}'], ['DELETE', '/project-columns/{id}'],
        ['GET', '/project-columns/{id}/projects'],
        ['GET', '/projects'], ['GET', '/projects/archived'], ['POST', '/projects'], ['GET', '/projects/{id}'], ['PATCH', '/projects/{id}'], ['DELETE', '/projects/{id}'],
        ['POST', '/projects/{id}/move'], ['POST', '/projects/{id}/archive'], ['POST', '/projects/{id}/unarchive'],
        ['GET', '/projects/{id}/comments'], ['POST', '/projects/{id}/comments'],
        ['POST', '/projects/{id}/credentials/{credId}/reveal'],
        ['GET', '/project-tasks'], ['POST', '/project-tasks'], ['GET', '/project-tasks/{id}'], ['PATCH', '/project-tasks/{id}'],
        ['DELETE', '/project-tasks/{id}'], ['POST', '/project-tasks/{id}/done'], ['POST', '/project-tasks/{id}/undone'],
        ['GET', '/project-tasks/{id}/notes'], ['POST', '/project-tasks/{id}/notes'], ['PATCH', '/project-tasks/{id}/notes/{noteId}'], ['DELETE', '/project-tasks/{id}/notes/{noteId}'],
      ],
      canvas: [
        ['GET', '/canvas-folders'], ['POST', '/canvas-folders'], ['PATCH', '/canvas-folders/{id}'], ['DELETE', '/canvas-folders/{id}'],
        ['GET', '/canvases'], ['POST', '/canvases'], ['GET', '/canvases/{id}'], ['PATCH', '/canvases/{id}'],
        ['DELETE', '/canvases/{id}'], ['POST', '/canvases/{id}/changes'],
      ],
      calendar: [
        ['POST', '/integrations/{provider}/connect-url'], ['POST', '/integrations/{provider}/callback'], ['POST', '/integrations/imap'],
        ['GET', '/integrations/accounts'], ['DELETE', '/integrations/accounts/{id}'],
        ['GET', '/integrations/accounts/{id}/folders'], ['POST', '/integrations/accounts/{id}/start-sync'], ['GET', '/calendar/events'],
        ['GET', '/scheduling-links'], ['POST', '/scheduling-links'], ['PATCH', '/scheduling-links/{id}'], ['DELETE', '/scheduling-links/{id}'],
        ['GET', '/scheduling-links/{id}/slots'],
      ],
      inbox: [
        ['GET', '/inbox/threads'], ['GET', '/inbox/threads/{id}'], ['POST', '/inbox/threads/{id}/link'], ['POST', '/inbox/threads/{id}/archive'],
        ['GET', '/inbox/drafts'], ['POST', '/inbox/drafts'], ['GET', '/inbox/drafts/{id}'], ['PATCH', '/inbox/drafts/{id}'],
        ['DELETE', '/inbox/drafts/{id}'], ['POST', '/inbox/drafts/{id}/send'], ['GET', '/email-templates'], ['POST', '/email-templates'],
        ['PATCH', '/email-templates/{id}'], ['DELETE', '/email-templates/{id}'],
      ],
      tenants: [
        ['GET', '/platform/access'], ['GET', '/tenants'], ['POST', '/tenants'], ['POST', '/tenants/{id}/resend-invite'],
        ['GET', '/tenants/{id}/roles'], ['POST', '/tenants/{id}/roles'], ['PATCH', '/tenants/{id}/roles/{roleId}'], ['DELETE', '/tenants/{id}/roles/{roleId}'],
      ],
      'sample-data': [['GET', '/sample-data'], ['DELETE', '/sample-data']],
    };

    for (const name of MODULE_NAMES) {
      const integration = new HttpLambdaIntegration(`Integration-${name}`, props.moduleFunctions[name]);
      for (const [method, path] of endpoints[name]) {
        this.httpApi.addRoutes({ path: `${API_BASE}${path}`, methods: [methods[method]], integration });
      }
    }
  }
}
