// Adds permissions to an existing role (keeps all the ones it already has). Signs in as the ADMIN test user from .env.test.
//   node add-role-permission.mjs <roleId> <permission> [<permission> ...]
//   e.g. node add-role-permission.mjs 01MB31N580R9AW4PJ4M7SHCM0V inbox:own calendar:own
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CognitoUserPool, CognitoUser, AuthenticationDetails } from 'amazon-cognito-identity-js';

const here = path.dirname(fileURLToPath(import.meta.url));
const [roleId, ...add] = process.argv.slice(2);
if (!roleId || !add.length) { console.log('Usage: node add-role-permission.mjs <roleId> <permission> [<permission> ...]'); process.exit(2); }
const env = {};
for (const line of fs.readFileSync(path.join(here, '.env.test'), 'utf8').split(/\r?\n/)) {
  const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
  if (m && !line.trim().startsWith('#')) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const pool = new CognitoUserPool({ UserPoolId: env.COGNITO_USER_POOL_ID, ClientId: env.COGNITO_CLIENT_ID });
const token = await new Promise((resolve, reject) => {
  const user = new CognitoUser({ Username: env.ADMIN_USERNAME, Pool: pool });
  user.authenticateUser(new AuthenticationDetails({ Username: env.ADMIN_USERNAME, Password: env.ADMIN_PASSWORD }), { onSuccess: (s) => resolve(s.getAccessToken().getJwtToken()), onFailure: reject });
});
const api = async (method, route, body) => {
  const res = await fetch(env.BASE_URL.replace(/\/$/, '') + route, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const t = await res.text(); let j; try { j = JSON.parse(t); } catch { j = t; } return { status: res.status, json: j };
};
const cur = await api('GET', `/roles/${roleId}`);
if (cur.status !== 200) { console.error('Could not read the role:', cur.status, JSON.stringify(cur.json)); process.exit(1); }
const have = cur.json.permissions;
const missing = add.filter((p) => !have.includes(p));
console.log(`role "${cur.json.name}" has ${have.length} permissions; adding: ${missing.length ? missing.join(', ') : '(nothing, already there)'}`);
if (!missing.length) process.exit(0);
const r = await api('PATCH', `/roles/${roleId}`, { permissions: [...have, ...missing] });
console.log('HTTP', r.status, r.status === 200 ? `now ${r.json.permissions.length} permissions` : JSON.stringify(r.json));
