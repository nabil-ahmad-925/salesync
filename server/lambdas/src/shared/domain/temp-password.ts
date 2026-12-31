import { randomInt } from 'node:crypto';

/*
 * The temporary password Cognito emails for a first sign-in: 6 characters.
 * It is replaced at that sign-in by the person's own password, which the app's screens require to be 8 or more
 * (client/src/lib/auth.ts). The user pool's minimum is 6 (cognito-stack.ts), because Cognito has one policy for both.
 */
export const TEMP_PASSWORD_LENGTH = 6;

// No look-alikes (0/O, 1/l/I), since people type this from an email.
const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const LOWER = 'abcdefghijkmnpqrstuvwxyz';
const DIGITS = '23456789';
const pick = (from: string) => from[randomInt(from.length)]!;

/** Random, with at least one uppercase letter, one lowercase letter and one number, as the user pool requires. */
export function tempPassword(): string {
  const chars = [pick(UPPER), pick(LOWER), pick(DIGITS)];
  while (chars.length < TEMP_PASSWORD_LENGTH) chars.push(pick(UPPER + LOWER + DIGITS));
  for (let i = chars.length - 1; i > 0; i--) { const j = randomInt(i + 1); [chars[i], chars[j]] = [chars[j]!, chars[i]!]; }
  return chars.join('');
}
