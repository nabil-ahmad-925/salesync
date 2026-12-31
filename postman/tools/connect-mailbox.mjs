// Connects (or checks) a Google mailbox for the ADMIN test user, signing in with the same .env.test the runner uses.
// No token is ever printed or saved.
//
//   node connect-mailbox.mjs check
//   node connect-mailbox.mjs disconnect-calendar "<address>"   (removes a BROKEN calendar connection from the app only)
//   node connect-mailbox.mjs threads
//   node connect-mailbox.mjs clean-qa      (deletes the admin's leftover test templates "QA-Tpl-..." and drafts "QA-Draft-...")
//   node connect-mailbox.mjs url    "<redirectUri>" [mail|calendar]   (default: mail)
//   node connect-mailbox.mjs finish "<redirectUri>" "<code>" "<state>"
//   node connect-mailbox.mjs finish "<redirectUri>" "<the whole URL you landed on>"
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CognitoUserPool, CognitoUser, AuthenticationDetails } from 'amazon-cognito-identity-js';

const here = path.dirname(fileURLToPath(import.meta.url));
let [cmd, redirectUri, code, state] = process.argv.slice(2);
// "finish" also accepts the whole address-bar URL as the 3rd argument: the code and state are read from it.
if (cmd === 'finish' && code && /^https?:\/\//.test(code)) {
  const q = new URL(code).searchParams;
  code = q.get('code') ?? undefined; state = q.get('state') ?? undefined;
  if (q.get('error')) { console.error(`Google returned an error: ${q.get('error')}`); process.exit(1); }
}

const env = {};
for (const line of fs.readFileSync(path.join(here, '.env.test'), 'utf8').split(/\r?\n/)) {
  const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
  if (m && !line.trim().startsWith('#')) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const pool = new CognitoUserPool({ UserPoolId: env.COGNITO_USER_POOL_ID, ClientId: env.COGNITO_CLIENT_ID });
const token = await new Promise((resolve, reject) => {
  const user = new CognitoUser({ Username: env.ADMIN_USERNAME, Pool: pool });
  user.authenticateUser(new AuthenticationDetails({ Username: env.ADMIN_USERNAME, Password: env.ADMIN_PASSWORD }), {
    onSuccess: (s) => resolve(s.getAccessToken().getJwtToken()), onFailure: reject,
    newPasswordRequired: () => reject(new Error('admin must set a new password first')), mfaRequired: () => reject(new Error('MFA is on for admin')),
  });
});

async function api(method, route, body) {
  const res = await fetch(env.BASE_URL.replace(/\/$/, '') + route, {
    method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, json };
}

if (cmd === 'check') {
  const r = await api('GET', '/integrations/accounts');
  console.log('HTTP', r.status);
  for (const a of r.json.emailAccounts ?? []) console.log(`mail: ${a.address} (${a.provider}) status=${a.status} shared=${a.isShared} lastSync=${a.lastSyncAt ?? 'never'}${a.statusMessage ? ' message=' + a.statusMessage : ''}`);
  if (!(r.json.emailAccounts ?? []).length) console.log('no mailbox connected yet');
  for (const a of r.json.calendarAccounts ?? []) console.log(`calendar: ${a.address} (${a.provider}) status=${a.status}`);
} else if (cmd === 'disconnect-calendar' && redirectUri) {
  // Only calendar connections that are not working are removed, so a healthy one cannot be dropped by a typo.
  const found = ((await api('GET', '/integrations/accounts')).json.calendarAccounts ?? []).filter((a) => a.address === redirectUri && a.status !== 'connected');
  if (!found.length) console.log(`no broken calendar connection for ${redirectUri}`);
  for (const a of found) console.log(`disconnect ${a.address} (status=${a.status}) -> HTTP ${(await api('DELETE', `/integrations/accounts/${a.id}`)).status}`);
} else if (cmd === 'threads') {
  const acc = (await api('GET', '/integrations/accounts')).json.emailAccounts?.find((a) => a.status === 'connected');
  if (!acc) { console.log('no connected mailbox'); process.exit(0); }
  console.log(`mailbox: ${acc.address} lastSync=${acc.lastSyncAt ?? 'never'}`);
  for (const folder of ['inbox', 'archive', 'sent']) {
    const r = await api('GET', `/inbox/threads?accountId=${acc.id}&folder=${folder}&limit=100`);
    console.log(`${folder}: HTTP ${r.status}, ${r.json.items?.length ?? 0} item(s)`);
    for (const t of (r.json.items ?? []).slice(0, 5)) console.log(`   - ${t.subject || t.snippet || '(no subject)'}`);
  }
} else if (cmd === 'clean-qa') {
  const tpls = ((await api('GET', '/email-templates')).json.items ?? []).filter((t) => /^QA-Tpl-/.test(t.name) || t.name === 'Q');
  const drafts = [];
  for (const box of ['', '?box=outbox']) drafts.push(...(((await api('GET', '/inbox/drafts' + box)).json.items) ?? []).filter((d) => /^QA-Draft-/.test(d.subject)));
  console.log(`leftovers: ${tpls.length} template(s), ${drafts.length} draft(s)`);
  for (const t of tpls) console.log(`  template "${t.name}" -> HTTP ${(await api('DELETE', `/email-templates/${t.id}`)).status}`);
  for (const d of drafts) console.log(`  draft "${d.subject}" -> HTTP ${(await api('DELETE', `/inbox/drafts/${d.id}`)).status}`);
} else if (cmd === 'url' && redirectUri) {
  const r = await api('POST', '/integrations/google/connect-url', { redirectUri, kinds: [code === 'calendar' ? 'calendar' : 'mail'] });
  console.log('HTTP', r.status);
  console.log(r.json.url ?? JSON.stringify(r.json));
} else if (cmd === 'finish' && redirectUri && code && state) {
  const r = await api('POST', '/integrations/google/callback', { code, state, redirectUri });
  console.log('HTTP', r.status);
  const acct = r.json.email ?? r.json.calendar;
  console.log(r.status === 200 ? `connected: ${acct?.address} status=${acct?.status} (${r.json.email ? 'mail' : 'calendar'})` : JSON.stringify(r.json));
} else {
  console.log('Usage:\n  node connect-mailbox.mjs check\n  node connect-mailbox.mjs url "<redirectUri>"\n  node connect-mailbox.mjs finish "<redirectUri>" "<code>" "<state>"');
}
