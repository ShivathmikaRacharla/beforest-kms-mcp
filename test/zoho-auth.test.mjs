import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { currentLevel, readAuthConfig } from '../src/auth.mjs';
import { createZohoAuth, readZohoConfig } from '../src/zoho-auth.mjs';
import { readNetworkConfig } from '../src/network.mjs';
import { createApp } from '../src/server.mjs';

const ZOHO_ID = 'zoho-client-id';
const STATIC = 'a'.repeat(40);
const config = { base: 'https://windmill.example', workspace: 'test', token: 'wm', timeoutMs: 1000, maxParallel: 2, queueWaitMs: 1000 };
const json = value => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
const b64 = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const idToken = claims => `${b64({ alg: 'RS256' })}.${b64(claims)}.sig`;
const freePort = () => new Promise(resolve => { const s = createServer().listen(0, () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

async function setup({ people = { 'asha@beforest.co': { name: 'Asha', level: 'leader' } }, zohoEmail = 'asha@beforest.co', users = `seshu:employee:${STATIC}` } = {}) {
  const port = await freePort();
  const base = `http://localhost:${port}`;
  const zoho = readZohoConfig({ ZOHO_CLIENT_ID: ZOHO_ID, ZOHO_CLIENT_SECRET: 'zoho-secret', KMS_AUTH_SIGNING_KEY: 's'.repeat(40), KMS_PUBLIC_URL: base });
  const state = { people, zohoEmail, searches: [] };
  const fetchImpl = async (url, options) => {
    if (String(url).startsWith('https://accounts.zoho.in/oauth/v2/token')) {
      return json({ id_token: idToken({ email: state.zohoEmail, aud: ZOHO_ID, exp: Math.floor(Date.now() / 1000) + 600 }) });
    }
    if (String(url).includes('/jobs/run_wait_result/')) {
      state.searches.push(JSON.parse(options.body));
      return json({ retrieved: true, matches: [{ text: 'Team passage.', score: 0.9, file_name: 't.pdf', dropbox_path: '/Apps/KMS-Documents (1)/Team/HR/t.pdf', min_role: 'employee' }] });
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  const lookup = async email => state.people[email] ?? null;
  const app = createApp(config, { fetchImpl, zoho, lookup, auth: readAuthConfig({ MCP_USERS: users }), network: readNetworkConfig({}) });
  const listener = await new Promise(resolve => { const s = app.listen(port, '127.0.0.1', () => resolve(s)); });
  return { base, state, close: () => new Promise(resolve => listener.close(resolve)) };
}

// Plays Claude's part: register, authorize (PKCE), come back from Zoho, exchange the code.
async function signIn(base, { expectCode = true } = {}) {
  const redirect = 'http://localhost/callback';
  const reg = await (await fetch(`${base}/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ redirect_uris: [redirect], token_endpoint_auth_method: 'none', client_name: 'test' }) })).json();
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const authorize = new URL(`${base}/authorize`);
  authorize.search = new URLSearchParams({ response_type: 'code', client_id: reg.client_id, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: 'S256', state: 'claude-state' }).toString();
  const toZoho = await fetch(authorize, { redirect: 'manual' });
  assert.equal(toZoho.status, 302);
  const zohoUrl = new URL(toZoho.headers.get('location'));
  assert.equal(zohoUrl.origin, 'https://accounts.zoho.in');
  assert.equal(zohoUrl.searchParams.get('scope'), 'openid email profile');
  const back = await fetch(`${base}/oauth/callback?code=zoho-code&state=${encodeURIComponent(zohoUrl.searchParams.get('state'))}`, { redirect: 'manual' });
  if (!expectCode) return { back };
  assert.equal(back.status, 302);
  const toClaude = new URL(back.headers.get('location'));
  assert.equal(toClaude.searchParams.get('state'), 'claude-state');
  const code = toClaude.searchParams.get('code');
  const exchange = () => fetch(`${base}/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: reg.client_id, redirect_uri: redirect }) });
  const tokens = await (await exchange()).json();
  return { reg, tokens, exchange };
}

test('Zoho sign-in is off unless all three settings are set, and checks them', () => {
  assert.equal(readZohoConfig({}).enabled, false);
  assert.throws(() => readZohoConfig({ ZOHO_CLIENT_ID: 'x' }), /together/);
  assert.throws(() => readZohoConfig({ ZOHO_CLIENT_ID: 'x', ZOHO_CLIENT_SECRET: 'y', KMS_AUTH_SIGNING_KEY: 'short' }), /at least 32/);
  assert.throws(() => readZohoConfig({ ZOHO_CLIENT_ID: 'x', ZOHO_CLIENT_SECRET: 'y', KMS_AUTH_SIGNING_KEY: 'k'.repeat(40), ZOHO_ACCOUNTS_URL: 'https://evil.example' }), /Zoho accounts server/);
});

test('full sign-in: Zoho account in the employee list gets a pass at their level, and search uses it', async () => {
  const s = await setup();
  try {
    const meta = await (await fetch(`${s.base}/.well-known/oauth-protected-resource/mcp`)).json();
    assert.equal(meta.resource, `${s.base}/mcp`);
    const unauth = await fetch(`${s.base}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(unauth.status, 401);
    assert.match(unauth.headers.get('www-authenticate'), /resource_metadata=".*oauth-protected-resource\/mcp"/);

    const { tokens, exchange } = await signIn(s.base);
    assert.equal(tokens.token_type, 'bearer');
    assert.equal(tokens.expires_in, 3600);
    assert.equal((await exchange()).status, 400, 'a sign-in code works only once');

    const client = new Client({ name: 'zoho-test', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${s.base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${tokens.access_token}` } } }));
    try {
      const result = await client.callTool({ name: 'search_knowledge', arguments: { question: 'Leave policy?' } });
      assert.equal(result.structuredContent.matches[0].file_name, 't.pdf');
      assert.equal(s.state.searches.at(-1).role, 'leader', 'the level comes from the employee list');
    } finally { await client.close(); }

    const tampered = tokens.access_token.replace(/.$/, c => (c === 'A' ? 'B' : 'A'));
    assert.equal((await fetch(`${s.base}/mcp`, { method: 'POST', headers: { Authorization: `Bearer ${tampered}`, 'Content-Type': 'application/json' }, body: '{}' })).status, 401);
  } finally { await s.close(); }
});

test('renewal re-checks the list: level changes apply, leavers are refused', async () => {
  const s = await setup();
  try {
    const { reg, tokens } = await signIn(s.base);
    const renew = refresh => fetch(`${s.base}/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refresh, client_id: reg.client_id }) });
    s.state.people['asha@beforest.co'] = { name: 'Asha', level: 'oceo' };
    const renewed = await renew(tokens.refresh_token);
    assert.equal(renewed.status, 200);
    const next = await renewed.json();
    const payload = JSON.parse(Buffer.from(next.access_token.split('.')[0], 'base64url').toString());
    assert.equal(payload.l, 'oceo');
    delete s.state.people['asha@beforest.co'];
    const refused = await renew(next.refresh_token);
    assert.equal(refused.status, 400);
    assert.match((await refused.json()).error_description, /no longer has access/);
  } finally { await s.close(); }
});

test('non-Beforest accounts and people not in the list are refused with a clear page', async () => {
  const outsider = await setup({ zohoEmail: 'someone@gmail.com' });
  try {
    const { back } = await signIn(outsider.base, { expectCode: false });
    assert.equal(back.status, 403);
    assert.match(await back.text(), /Not a Beforest account/);
  } finally { await outsider.close(); }
  const unknown = await setup({ people: {} });
  try {
    const { back } = await signIn(unknown.base, { expectCode: false });
    assert.equal(back.status, 403);
    assert.match(await back.text(), /No access yet/);
  } finally { await unknown.close(); }
});

test('per-person tokens keep working next to Zoho sign-in; a forged callback state is rejected', async () => {
  const s = await setup();
  try {
    const ok = await fetch(`${s.base}/mcp`, { method: 'POST', headers: { Authorization: `Bearer ${STATIC}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } }) });
    assert.equal(ok.status, 200);
    const forged = await fetch(`${s.base}/oauth/callback?code=x&state=${b64({ c: 'x', r: 'https://evil.example/cb', x: 9999999999 })}.bad`, { redirect: 'manual' });
    assert.equal(forged.status, 400, 'never redirects to an address it did not sign');
  } finally { await s.close(); }
});

test('with Zoho on and no MCP_USERS tokens, the door stays locked and Zoho sign-in still works', async () => {
  const s = await setup({ users: '' });
  try {
    const noPass = await fetch(`${s.base}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(noPass.status, 401, 'no tokens must never mean open access');
    const oldToken = await fetch(`${s.base}/mcp`, { method: 'POST', headers: { Authorization: `Bearer ${STATIC}`, 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(oldToken.status, 401, 'a removed personal token no longer works');
    const { tokens } = await signIn(s.base);
    const client = new Client({ name: 'zoho-only', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${s.base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${tokens.access_token}` } } }));
    try {
      await client.callTool({ name: 'search_knowledge', arguments: { question: 'Leave policy?' } });
      assert.equal(s.state.searches.at(-1).role, 'leader');
    } finally { await client.close(); }
  } finally { await s.close(); }
});

test('after a restart, using an existing Zoho pass restores the level that upload and document links check', async () => {
  const s = await setup();
  try {
    const { tokens } = await signIn(s.base);
    // A fresh server (empty memory) with the same settings, as after a redeploy.
    const zoho = readZohoConfig({ ZOHO_CLIENT_ID: ZOHO_ID, ZOHO_CLIENT_SECRET: 'zoho-secret', KMS_AUTH_SIGNING_KEY: 's'.repeat(40), KMS_PUBLIC_URL: s.base });
    const restarted = createZohoAuth(zoho, { lookup: async () => null });
    const auth = { enabled: true, users: [], signedIn: restarted.signedIn };
    assert.equal(currentLevel(auth, 'asha@beforest.co'), undefined, 'memory is empty after the restart');
    await restarted.provider.verifyAccessToken(tokens.access_token);
    assert.equal(currentLevel(auth, 'asha@beforest.co'), 'leader', 'the pass restores the level');
    await assert.rejects(restarted.provider.verifyAccessToken(tokens.access_token.replace(/.$/, c => (c === 'A' ? 'B' : 'A'))));
    assert.equal(currentLevel(auth, 'someone@beforest.co'), undefined, 'a bad pass notes nobody');
  } finally { await s.close(); }
});
