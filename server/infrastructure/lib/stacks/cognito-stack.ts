import * as cdk from 'aws-cdk-lib';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import type { Construct } from 'constructs';
import type { SalesyncConfig } from '../config/environment';

export interface CognitoStackProps extends cdk.StackProps { readonly config: SalesyncConfig }

                                                                                                                     
export class CognitoStack extends cdk.Stack {
  readonly userPool: cognito.UserPool;
  readonly userPoolClient: cognito.UserPoolClient;
  readonly hostedUiDomain: cognito.UserPoolDomain;

  constructor(scope: Construct, id: string, props: CognitoStackProps) {
    super(scope, id, props);
    const { config } = props;
    this.userPool = new cognito.UserPool(this, 'UserPool', {
      userPoolName: 'salesync',
      selfSignUpEnabled: false,
      signInAliases: { email: true },
      autoVerify: { email: true },
      standardAttributes: { email: { required: true, mutable: false }, fullname: { required: false, mutable: true } },
      // 6 is for the temporary first-sign-in password (shared/domain/temp-password.ts). Cognito has one policy for both kinds,
      // so the 8-character minimum for a person's own password is checked by the app's screens (client/src/lib/auth.ts).
      passwordPolicy: { minLength: 6, requireLowercase: true, requireUppercase: true, requireDigits: true, requireSymbols: false },
      mfa: cognito.Mfa.OPTIONAL, mfaSecondFactor: { otp: true, sms: false },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      deletionProtection: true,
    });
    const origin = config.domain ? `https://${config.domain}` : null;
                                                                                                                          
    const callbackUrls = [...(origin ? [`${origin}/auth/callback/`] : []), `${config.localOrigin}/auth/callback/`];
    const logoutUrls = [...(origin ? [`${origin}/`] : []), `${config.localOrigin}/`];
    this.userPoolClient = this.userPool.addClient('SpaClient', {
      userPoolClientName: 'salesync-spa',
      generateSecret: false,                                                                             
      authFlows: { userSrp: true },
      oAuth: { flows: { authorizationCodeGrant: true }, scopes: [cognito.OAuthScope.OPENID, cognito.OAuthScope.EMAIL, cognito.OAuthScope.PROFILE], callbackUrls, logoutUrls },
      supportedIdentityProviders: [cognito.UserPoolClientIdentityProvider.COGNITO],
      accessTokenValidity: cdk.Duration.hours(1), idTokenValidity: cdk.Duration.hours(1), refreshTokenValidity: cdk.Duration.days(30),
      preventUserExistenceErrors: true,
    });
    this.hostedUiDomain = this.userPool.addDomain('HostedUi', {
      cognitoDomain: { domainPrefix: `salesync-${cdk.Names.uniqueId(this).toLowerCase().slice(-8)}-${this.account}`.slice(0, 63) },
    });
    new cdk.CfnOutput(this, 'UserPoolId', { value: this.userPool.userPoolId });
    new cdk.CfnOutput(this, 'UserPoolClientId', { value: this.userPoolClient.userPoolClientId });
    new cdk.CfnOutput(this, 'HostedUiDomain', { value: this.hostedUiDomain.baseUrl().replace('https://', '') });
  }
}
