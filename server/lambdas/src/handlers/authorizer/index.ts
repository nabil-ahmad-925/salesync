import { CognitoJwtVerifier } from 'aws-jwt-verify';
import type { APIGatewayRequestAuthorizerEventV2, APIGatewaySimpleAuthorizerWithContextResult } from 'aws-lambda';
import { userRepo } from '../../shared/db/repos';
import type { AuthContext } from '../../shared/types/auth';

const verifier = CognitoJwtVerifier.create({
  userPoolId: process.env.USER_POOL_ID as string,
  clientId: process.env.USER_POOL_CLIENT_ID as string,
  tokenUse: 'access',
});
type Result = APIGatewaySimpleAuthorizerWithContextResult<AuthContext>;
const deny = (): Result => ({ isAuthorized: false, context: { userId: '', roleId: '', email: '' } });

export const handler = async (event: APIGatewayRequestAuthorizerEventV2): Promise<Result> => {
  const token = event.headers?.authorization?.replace(/^Bearer /i, '');
  if (!token) return deny();
  try {
    const claims = await verifier.verify(token);
    const user = await userRepo.get(claims.sub);
    if (!user || !user.isActive) return deny();
    return { isAuthorized: true, context: { userId: user.id, roleId: user.roleId, email: user.email } };
  } catch {
    return deny();
  }
};
