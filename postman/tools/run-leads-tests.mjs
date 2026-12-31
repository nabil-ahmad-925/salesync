// Signs in every test persona with Cognito SRP, runs the leads Postman collection with Newman,
// prints a failure summary and deletes the temporary environment (it holds live tokens).
//
//   npm run leads             full run
//   npm run leads:no-gaps     skips folder "15. [GAP] ..." (known-gap tests)
//   npm run deals             runs the deals & pipelines collection instead (--collection deals)
//   npm run deals:no-fixed    same, skipping folder "15. [FIXED] ..."
//   npm run activities        runs the activities collection (--collection activities)
//   npm run activities:no-gaps  same, skipping folder "14. [GAP] ..."
//   npm run notes             runs the notes & files collection (--collection notes)
//   npm run notes:no-gaps     same, skipping folder "14. [GAP] ..."
//   npm run insights          runs the insights collection (--collection insights); npm run insights:no-gaps skips [GAP]
//   node run-leads-tests.mjs --folder "6. List, filter, search, pagination"   (repeatable)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { CognitoUserPool, CognitoUser, AuthenticationDetails } from 'amazon-cognito-identity-js';

const here = path.dirname(fileURLToPath(import.meta.url));
const postmanDir = path.resolve(here, '..');
const args = process.argv.slice(2);
const COLLECTIONS = { leads: 'salesync-leads.postman_collection.json', deals: 'salesync-deals-pipelines.postman_collection.json', activities: 'salesync-activities.postman_collection.json', notes: 'salesync-notes-files.postman_collection.json', insights: 'salesync-insights.postman_collection.json', inbox: 'salesync-inbox.postman_collection.json', contacts: 'salesync-contacts-organizations.postman_collection.json', users: 'salesync-users-roles.postman_collection.json', settings: 'salesync-settings.postman_collection.json', calendar: 'salesync-calendar.postman_collection.json', projects: 'salesync-projects.postman_collection.json', canvas: 'salesync-canvas.postman_collection.json' };
const collName = args.includes('--collection') ? args[args.indexOf('--collection') + 1] : 'leads';
if (!COLLECTIONS[collName]) { console.error(`Unknown --collection "${collName}". Use one of: ${Object.keys(COLLECTIONS).join(', ')}`); process.exit(2); }
const collectionPath = path.join(postmanDir, COLLECTIONS[collName]);
const resultsPath = path.join(postmanDir, `${collName}-run.json`);
const noGaps = args.includes('--no-gaps');
const folders = args.flatMap((a, i) => (a === '--folder' ? [args[i + 1]] : []));

function loadEnvFile(file) {
  if (!fs.existsSync(file)) {
    console.error(`Missing ${file}\nCopy .env.test.example to .env.test and fill it in.`);
    process.exit(2);
  }
  const out = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !line.trim().startsWith('#')) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return { ...out, ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k in out)) };
}

const cfg = loadEnvFile(path.join(here, '.env.test'));
for (const k of ['COGNITO_USER_POOL_ID', 'COGNITO_CLIENT_ID', 'BASE_URL']) {
  if (!cfg[k]) { console.error(`${k} is required in .env.test`); process.exit(2); }
}
const pool = new CognitoUserPool({ UserPoolId: cfg.COGNITO_USER_POOL_ID, ClientId: cfg.COGNITO_CLIENT_ID });

function login(username, password) {
  return new Promise((resolve, reject) => {
    const user = new CognitoUser({ Username: username, Pool: pool });
    user.authenticateUser(new AuthenticationDetails({ Username: username, Password: password }), {
      onSuccess: (s) => resolve({ access: s.getAccessToken().getJwtToken(), expiresAt: s.getAccessToken().getExpiration() * 1000 }),
      onFailure: (e) => reject(e),
      newPasswordRequired: () => reject(new Error('this user must set a new password first (sign in once in the app)')),
      mfaRequired: () => reject(new Error('MFA is enabled for this user; use a test user without MFA')),
    });
  });
}

const personas = [
  ['token', 'ADMIN', true],
  ['tokenViewer', 'VIEWER'],
  ['tokenRepA', 'REP_A'],
  ['tokenRepB', 'REP_B'],
  ['tokenNoDeals', 'NO_DEALS'],
  ['tokenOtherTenant', 'OTHER_TENANT'],
];

const tokens = {};
let adminExpiresAt = '';
for (const [envKey, prefix, required] of personas) {
  const u = cfg[`${prefix}_USERNAME`]; const p = cfg[`${prefix}_PASSWORD`];
  if (!u || !p) {
    if (required) { console.error(`${prefix}_USERNAME / ${prefix}_PASSWORD are required`); process.exit(2); }
    console.log(`- ${envKey.padEnd(17)} skipped (no credentials) -> its tests will be skipped`);
    continue;
  }
  try {
    const r = await login(u, p);
    tokens[envKey] = r.access;
    if (envKey === 'token') adminExpiresAt = String(r.expiresAt - 120_000);
    console.log(`- ${envKey.padEnd(17)} signed in`);
  } catch (e) {
    console.error(`- ${envKey.padEnd(17)} FAILED: ${e.message || e}`);
    if (required) process.exit(2);
  }
}

// ---- temporary environment (live tokens: written outside the repo, deleted afterwards) ----
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'salesync-newman-'));
const envPath = path.join(tmp, 'env.json');
const base = cfg.BASE_ENV_FILE && fs.existsSync(cfg.BASE_ENV_FILE) ? JSON.parse(fs.readFileSync(cfg.BASE_ENV_FILE, 'utf8')) : { name: 'Salesync (generated)', values: [] };
const setVar = (key, value) => {
  const v = base.values.find((x) => x.key === key);
  if (v) { v.value = value; v.enabled = true; } else base.values.push({ key, value, type: 'default', enabled: true });
};
// Start from a clean slate for per-run ids so stale ids from an earlier run can never leak in.
for (const v of base.values) if (!['baseUrl', 'cognitoDomain', 'clientId'].includes(v.key)) v.value = '';
setVar('baseUrl', cfg.BASE_URL);
setVar('tokenExpiresAt', adminExpiresAt);
for (const [k, v] of Object.entries(tokens)) setVar(k, v);
fs.writeFileSync(envPath, JSON.stringify(base));

// ---- collection (optionally without the [GAP] folder / only some folders) ----
let collFile = collectionPath;
if (noGaps) {
  const c = JSON.parse(fs.readFileSync(collectionPath, 'utf8'));
  c.item = c.item.filter((f) => !/\[(GAP|FIXED)\]/.test(f.name));
  collFile = path.join(tmp, 'collection.json');
  fs.writeFileSync(collFile, JSON.stringify(c));
}

const newmanArgs = ['run', collFile, '-e', envPath, '-r', 'cli,json', '--reporter-json-export', resultsPath, '--color', 'on'];
for (const f of folders) newmanArgs.push('--folder', f);
const hasNewman = spawnSync('newman', ['--version'], { shell: true }).status === 0;
console.log(`\nRunning Newman (${hasNewman ? 'global' : 'via npx'}) ...\n`);
const run = hasNewman
  ? spawnSync('newman', newmanArgs, { stdio: 'inherit', shell: true })
  : spawnSync('npx', ['--yes', 'newman', ...newmanArgs], { stdio: 'inherit', shell: true });

fs.rmSync(tmp, { recursive: true, force: true }); // remove live tokens

// ---- summary ----
if (!fs.existsSync(resultsPath)) { console.error('No results file was produced.'); process.exit(run.status || 1); }
const r = JSON.parse(fs.readFileSync(resultsPath, 'utf8'));
const a = r.run.stats.assertions;
const failures = r.run.failures || [];
console.log('\n================ SUMMARY ================');
console.log(`requests: ${r.run.stats.requests.total}   assertions: ${a.total}   failed: ${a.failed}`);
const seen = new Set();
for (const f of failures) {
  const key = `${f.source?.name} | ${f.error.test || f.error.name}`;
  if (seen.has(key)) continue;
  seen.add(key);
  console.log(`FAIL ${key}\n     ${String(f.error.message).replace(/\s+/g, ' ').slice(0, 160)}`);
}
console.log(`\nFull results: ${resultsPath}`);
process.exit(failures.length ? 1 : 0);
