import * as cdk from 'aws-cdk-lib';
import * as s3 from 'aws-cdk-lib/aws-s3';
import type { Construct } from 'constructs';
import type { SalesyncConfig } from '../config/environment';

export interface S3StackProps extends cdk.StackProps { readonly config: SalesyncConfig }

export class S3Stack extends cdk.Stack {
                                                                                                
  readonly filesBucket: s3.Bucket;
                                                                                                                
  readonly siteBucket: s3.Bucket;

  constructor(scope: Construct, id: string, props: S3StackProps) {
    super(scope, id, props);
    const { config } = props;
    const secure = { blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL, enforceSSL: true, encryption: s3.BucketEncryption.S3_MANAGED, removalPolicy: cdk.RemovalPolicy.RETAIN } as const;
    this.filesBucket = new s3.Bucket(this, 'Files', {
      ...secure,
      eventBridgeEnabled: true,                                                                         
      versioned: true,
      cors: [{
        allowedMethods: [s3.HttpMethods.PUT, s3.HttpMethods.GET], allowedHeaders: ['*'], maxAge: 3000,
        allowedOrigins: config.domain ? [`https://${config.domain}`, config.localOrigin] : ['*'],                                               
      }],
      lifecycleRules: [{ prefix: 'imports/', expiration: cdk.Duration.days(30) }, { noncurrentVersionExpiration: cdk.Duration.days(90) }],
    });
                                                                                                                                          
    this.siteBucket = new s3.Bucket(this, 'Site', { ...secure, enforceSSL: false, versioned: true, lifecycleRules: [{ noncurrentVersionExpiration: cdk.Duration.days(60) }] });
    new cdk.CfnOutput(this, 'FilesBucketName', { value: this.filesBucket.bucketName });
    new cdk.CfnOutput(this, 'SiteBucketName', { value: this.siteBucket.bucketName });
  }
}
