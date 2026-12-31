import * as cdk from 'aws-cdk-lib';
import type * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import type { Construct } from 'constructs';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';

export interface SiteStackProps extends cdk.StackProps {
  readonly siteBucket: s3.IBucket;
  readonly distribution: cloudfront.IDistribution;
  /** The client folder. Its static export (`npm run build`) must already be in `out`. */
  readonly clientDir: string;
}

const PAGES = ['*.html', '*.txt'];

/** True when there is a frontend build to upload. */
export const hasSiteBuild = (clientDir: string): boolean => existsSync(join(clientDir, 'out', 'index.html'));

/**
 * Problems that would break sign-in on the live site. The sign-in ids are fixed when the client is built, and variables set in
 * the terminal win over .env.production.local, so a test build can look fine until someone tries to sign in.
 */
export function siteBuildProblems(clientDir: string): string[] {
  const envFile = join(clientDir, '.env.production.local');
  if (!existsSync(envFile)) return [`${envFile} is missing, so the build cannot be checked. Set the ids from the Salesync-Cognito outputs in it.`];
  const settings = parseEnv(readFileSync(envFile, 'utf8'));
  const assets = join(clientDir, 'out', '_next');
  const code = existsSync(assets)
    ? readdirSync(assets, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.js')).map((f) => readFileSync(join(assets, f), 'utf8'))
    : [];
  return ['NEXT_PUBLIC_USER_POOL_ID', 'NEXT_PUBLIC_USER_POOL_CLIENT_ID'].flatMap((name) => {
    const value = settings[name];
    if (!value) return [`${name} is not set in ${envFile}.`];
    if (code.some((c) => c.includes(value))) return [];
    return [`client/out was not built with the ${name} in .env.production.local. Run "npm run build" in client from a new terminal.`];
  });
}

/** Uploads client/out to the site bucket and clears the CDN cache. Same rules as .github/workflows/deploy-client.yml. */
export class SiteStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: SiteStackProps) {
    super(scope, id, props);
    for (const problem of siteBuildProblems(props.clientDir)) cdk.Annotations.of(this).addError(problem);

    const destinationBucket = s3.Bucket.fromBucketName(this, 'Bucket', props.siteBucket.bucketName);
    const sources = [s3deploy.Source.asset(join(props.clientDir, 'out'))];
    // Hashed files: cached for a year. Old ones stay, so tabs opened before a deploy keep working.
    const assets = new s3deploy.BucketDeployment(this, 'Assets', {
      sources, destinationBucket, exclude: PAGES, prune: false, memoryLimit: 512,
      cacheControl: [s3deploy.CacheControl.fromString('public,max-age=31536000,immutable')],
    });
    // Pages: never cached, and uploaded last so they never point at files that are not there yet.
    const pages = new s3deploy.BucketDeployment(this, 'Pages', {
      sources, destinationBucket, exclude: ['*'], include: PAGES, memoryLimit: 512,
      cacheControl: [s3deploy.CacheControl.noCache()],
      distribution: props.distribution, distributionPaths: ['/*'],
    });
    pages.node.addDependency(assets);
  }
}
