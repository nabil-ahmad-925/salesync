import { AdminCreateUserCommand, AdminGetUserCommand, type CognitoIdentityProviderClient, type UserStatusType } from '@aws-sdk/client-cognito-identity-provider';
import type { AdminInviteStatus } from '../types/tenant';
import { tempPassword } from './temp-password';

/*
 * A person's sign-in state as Cognito reports it, for the Companies list (first admins) and the Team screen (everyone else).
 * invited: has the temporary-password email, hasn't signed in yet. active: has chosen their own password.
 */
export async function cognitoStatus(cognito: CognitoIdentityProviderClient, email: string): Promise<{ exists: boolean; status?: UserStatusType; enabled?: boolean }> {
  try {
    const u = await cognito.send(new AdminGetUserCommand({ UserPoolId: process.env.USER_POOL_ID as string, Username: email }));
    return { exists: true, status: u.UserStatus, enabled: u.Enabled };
  } catch (e) {
    if ((e as { name?: string }).name === 'UserNotFoundException') return { exists: false };
    throw e;
  }
}

export const inviteStatus = (s: Awaited<ReturnType<typeof cognitoStatus>>): AdminInviteStatus =>
  !s.exists ? 'unknown' : s.enabled === false ? 'disabled' : s.status === 'FORCE_CHANGE_PASSWORD' ? 'invited' : s.status === 'CONFIRMED' ? 'active' : 'unknown';

/** Looks up several people a few at a time, to stay well under Cognito's rate limits. A failed lookup reads as unknown. */
export async function inviteStatuses(cognito: CognitoIdentityProviderClient, emails: string[]): Promise<AdminInviteStatus[]> {
  const out: AdminInviteStatus[] = [];
  for (let i = 0; i < emails.length; i += 5) {
    out.push(...await Promise.all(emails.slice(i, i + 5).map((e) => cognitoStatus(cognito, e).then(inviteStatus).catch((): AdminInviteStatus => 'unknown'))));
  }
  return out;
}

/** Cognito's temporary password expires after 7 days, and "Forgot password" doesn't work before a first sign-in. This sends a fresh one. */
export async function resendInvite(cognito: CognitoIdentityProviderClient, email: string): Promise<void> {
  await cognito.send(new AdminCreateUserCommand({ UserPoolId: process.env.USER_POOL_ID as string, Username: email, MessageAction: 'RESEND', DesiredDeliveryMediums: ['EMAIL'], TemporaryPassword: tempPassword() }));
}
