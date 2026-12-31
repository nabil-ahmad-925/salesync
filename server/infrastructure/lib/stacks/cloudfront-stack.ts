import * as cdk from 'aws-cdk-lib';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as apigwv2 from 'aws-cdk-lib/aws-apigatewayv2';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as s3 from 'aws-cdk-lib/aws-s3';
import type { Construct } from 'constructs';
import type { SalesyncConfig } from '../config/environment';

export interface CloudFrontStackProps extends cdk.StackProps {
  readonly config: SalesyncConfig;
  readonly siteBucket: s3.IBucket;
  readonly httpApi: apigwv2.IHttpApi;
  readonly certificate?: acm.ICertificate;
}

   
                                                                                                                    
                                                                        
   
export const REWRITE_FUNCTION = `
function handler(event) {
  var request = event.request;
  var uri = request.uri;
  var m = uri.match(/^\\/(deals|contacts|organizations|leads|canvas)\\/([^\\/.]+)\\/?$/);
  if (m && m[2] !== '_') { request.uri = '/' + m[1] + '/_/index.html'; return request; }
  if (uri.charAt(uri.length - 1) === '/') request.uri = uri + 'index.html';
  else if (uri.indexOf('.') === -1) request.uri = uri + '/index.html';
  return request;
}`;

export class CloudFrontStack extends cdk.Stack {
  readonly distribution: cloudfront.Distribution;

  constructor(scope: Construct, id: string, props: CloudFrontStackProps) {
    super(scope, id, props);
    const { config, httpApi } = props;
                                                                                                                             
    const site = s3.Bucket.fromBucketName(this, 'Site', props.siteBucket.bucketName);
    const apiDomain = cdk.Fn.select(2, cdk.Fn.split('/', httpApi.apiEndpoint));

    const rewrite = new cloudfront.Function(this, 'Rewrite', { code: cloudfront.FunctionCode.fromInline(REWRITE_FUNCTION), runtime: cloudfront.FunctionRuntime.JS_2_0 });
    this.distribution = new cloudfront.Distribution(this, 'Distribution', {
      comment: 'Salesync CRM',
      defaultRootObject: 'index.html',
      domainNames: config.domain && props.certificate ? [config.domain] : undefined,
      certificate: config.domain ? props.certificate : undefined,
      minimumProtocolVersion: cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021,
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(site),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        responseHeadersPolicy: cloudfront.ResponseHeadersPolicy.SECURITY_HEADERS,
        functionAssociations: [{ function: rewrite, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST }],
        compress: true,
      },
      additionalBehaviors: {
        '/api/*': {
          origin: new origins.HttpOrigin(apiDomain, { protocolPolicy: cloudfront.OriginProtocolPolicy.HTTPS_ONLY }),
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
          originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,                                     
        },
      },
    });

    new s3.CfnBucketPolicy(this, 'SitePolicy', {
      bucket: props.siteBucket.bucketName,
      policyDocument: new iam.PolicyDocument({
        statements: [
          new iam.PolicyStatement({
            sid: 'AllowCloudFrontRead', actions: ['s3:GetObject'], resources: [`${props.siteBucket.bucketArn}/*`],
            principals: [new iam.ServicePrincipal('cloudfront.amazonaws.com')],
            conditions: { StringEquals: { 'AWS:SourceArn': this.distribution.distributionArn } },
          }),
          // Without this, S3 answers "403 AccessDenied" for a page that simply is not uploaded, which looks like a permissions
          // problem. With it, a missing page is a plain 404. Only this distribution gets it, and it cannot browse the bucket:
          // every request it sends is for one object.
          new iam.PolicyStatement({
            sid: 'AllowCloudFrontNotFound', actions: ['s3:ListBucket'], resources: [props.siteBucket.bucketArn],
            principals: [new iam.ServicePrincipal('cloudfront.amazonaws.com')],
            conditions: { StringEquals: { 'AWS:SourceArn': this.distribution.distributionArn } },
          }),
          new iam.PolicyStatement({
            sid: 'DenyInsecureTransport', effect: iam.Effect.DENY, actions: ['s3:*'],
            principals: [new iam.AnyPrincipal()],
            resources: [props.siteBucket.bucketArn, `${props.siteBucket.bucketArn}/*`],
            conditions: { Bool: { 'aws:SecureTransport': 'false' } },
          }),
        ],
      }),
    });

    // Used by the Site stack. Always exported: that stack is left out when there is no client build, and CloudFormation refuses
    // to remove an export that a deployed stack still uses.
    this.exportValue(this.distribution.distributionId);

    // Read by .github/workflows/deploy-client.yml to clear the CDN cache after each upload.
    new cdk.CfnOutput(this, 'DistributionId', { value: this.distribution.distributionId });
    new cdk.CfnOutput(this, 'SiteUrl', { value: config.domain ? `https://${config.domain}` : `https://${this.distribution.distributionDomainName}` });
  }
}
 
