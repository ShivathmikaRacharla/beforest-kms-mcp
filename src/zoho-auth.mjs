// "Sign in with Zoho" for Claude (Phase 3). Runs NEXT TO the per-person tokens in MCP_USERS; those keep working.
//
// How it works, in Claude's standard MCP sign-in flow (OAuth 2.1 with PKCE):
//   1. Claude registers itself (/register) and opens /authorize in the person's browser.
//   2. We send the person to Zoho to sign in (scope: openid email profile; nothing else in Zoho is touched).
//   3. Zoho returns to /oauth/callback. We read the person's work email from Zoho's reply and look it up in
//      kms_people (filled every morning from Zoho People by f/kms/kms_level_sync) through the Windmill
//      script f/kms/kms_person_lookup: they must be listed and active; their level comes from there.
//   4. Claude gets a 1-hour pass (access token) and a renewal pass (refresh token, 30 days).
//      Every renewal looks the person up again, so a leaver or a level change takes effect within an hour.
//
// Nothing is stored on the server: client registrations, sign-in state, codes and passes are all signed
// (HMAC-SHA256 with KMS_AUTH_SIGNING_KEY), so redeploys do not log anyone out. Codes are single use.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { InvalidClientMetadataError, InvalidGrantError, InvalidTokenError, InvalidRequestError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { LEVELS } from './auth.mjs';

export const LOOKUP_SCRIPT = 'f/kms/kms_person_lookup';
const ACCESS_SECONDS = 3600;
const REFRESH_SECONDS = 30 * 24 * 3600;
const FLOW_SECONDS = 600;
const CODE_SECONDS = 300;
// Zoho tells us which data centre the person signed in on; only real Zoho accounts servers are accepted.
const ZOHO_ACCOUNTS = /^https:\/\/accounts\.zoho\.(com|in|eu|com\.au|jp|ca|sa|uk|com\.cn)$/;

export function readZohoConfig(env = process.env) {
  const clientId = env.ZOHO_CLIENT_ID?.trim();
  const clientSecret = env.ZOHO_CLIENT_SECRET?.trim();
  const signingKey = env.KMS_AUTH_SIGNING_KEY?.trim();
  if (!clientId && !clientSecret && !signingKey) return { enabled: false };
  if (!clientId || !clientSecret || !signingKey) throw new Error('Zoho sign-in needs ZOHO_CLIENT_ID, ZOHO_CLIENT_SECRET and KMS_AUTH_SIGNING_KEY together.');
  if (signingKey.length < 32 || /\s/.test(signingKey)) throw new Error('KMS_AUTH_SIGNING_KEY must be at least 32 characters with no spaces.');
  const publicUrl = new URL(env.KMS_PUBLIC_URL?.trim() || 'https://kms-mcp.ops.beforest.co');
  const accountsUrl = (env.ZOHO_ACCOUNTS_URL?.trim() || 'https://accounts.zoho.in').replace(/\/+$/, '');
  if (!ZOHO_ACCOUNTS.test(accountsUrl)) throw new Error('ZOHO_ACCOUNTS_URL must be a Zoho accounts server, e.g. https://accounts.zoho.in.');
  // Work email domains allowed to sign in (comma-separated). Beforest and Bewild staff are both in Zoho People;
  // the employee-list check (kms_people) after this still decides who actually gets in.
  const domains = (env.KMS_EMAIL_DOMAIN?.trim() || 'beforest.co,bewild.life').toLowerCase().split(',').map((d) => d.trim().replace(/^@/, '')).filter(Boolean);
  if (!domains.length || domains.some((d) => !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d))) throw new Error('KMS_EMAIL_DOMAIN must be one or more email domains, e.g. beforest.co,bewild.life.');
  return { enabled: true, clientId, clientSecret, signingKey, publicUrl, accountsUrl, domains };
}

// Signed, readable, tamper-proof values. Each kind has its own key so one kind can never pass as another.
function sealer(signingKey, now) {
  const keyFor = kind => createHmac('sha256', signingKey).update(`kms-auth:${kind}`).digest();
  const mac = (kind, body) => createHmac('sha256', keyFor(kind)).update(body).digest('base64url');
  return {
    seal(kind, data, seconds) {
      const body = Buffer.from(JSON.stringify({ ...data, x: Math.floor(now() / 1000) + seconds })).toString('base64url');
      return `${body}.${mac(kind, body)}`;
    },
    open(kind, value) {
      if (typeof value !== 'string' || value.length > 4096) return null;
      const [body, given, ...rest] = value.split('.');
      if (!body || !given || rest.length) return null;
      const expected = Buffer.from(mac(kind, body));
      const actual = Buffer.from(given);
      if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
      let data;
      try { data = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { return null; }
      return data && data.x * 1000 > now() ? data : null;
    },
    secretFor: nonce => createHmac('sha256', keyFor('client-secret')).update(nonce).digest('hex'),
  };
}

// Looks a work email up in kms_people through Windmill (same connection as search).
export function createLookup(windmill, fetchImpl = fetch) {
  return async email => {
    const response = await fetchImpl(`${windmill.base}/api/w/${encodeURIComponent(windmill.workspace)}/jobs/run_wait_result/p/${LOOKUP_SCRIPT}`, {
      method: 'POST', redirect: 'error',
      headers: { Authorization: `Bearer ${windmill.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }), signal: AbortSignal.timeout(windmill.timeoutMs),
    });
    if (!response.ok) throw new Error(`Person lookup failed (HTTP ${response.status}).`);
    const person = await response.json();
    return person?.found && person.active && LEVELS.includes(person.level) ? { name: String(person.name || email), level: person.level } : null;
  };
}

// People signed in with Zoho, remembered while their pass (plus the 4-hour link life) lasts, so document
// and upload links can confirm the person still has that level. Static-token users are checked as before.
export function createSignedIn(now = Date.now) {
  const people = new Map();
  return {
    remember(email, level, untilSeconds) { people.set(email, { level, until: (untilSeconds + 4 * 3600) * 1000 }); },
    forget(email) { people.delete(email); },
    level(email) {
      const p = people.get(email);
      if (!p) return undefined;
      if (p.until <= now()) { people.delete(email); return undefined; }
      return p.level;
    },
  };
}

const page = (title, text) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<style>body{margin:0;background:#fdfbf7;color:#000;font:400 16px/1.5 Georgia,serif;display:flex;min-height:100vh;align-items:center;justify-content:center}main{max-width:480px;padding:24px}p.label{font-size:.72rem;letter-spacing:.14em;text-transform:uppercase;color:#51514d;margin:0}h1{font-weight:500;font-size:1.4rem;margin:6px 0 12px;color:#344736}</style></head>
<body><main><p class="label">Beforest knowledge base</p><h1>${title}</h1><p>${text}</p></main></body></html>`;

export function createZohoAuth(config, { lookup, signedIn = createSignedIn(), fetchImpl = fetch, now = Date.now }) {
  const { seal, open, secretFor } = sealer(config.signingKey, now);
  const usedCodes = new Map(); // nonce -> expiry (ms); codes are single use
  const callbackUrl = new URL('/oauth/callback', config.publicUrl).href;
  const resourceUrl = new URL('/mcp', config.publicUrl);

  const issue = (person, clientId) => {
    const access = seal('access', { m: person.email, n: person.name, l: person.level, c: clientId }, ACCESS_SECONDS);
    signedIn.remember(person.email, person.level, Math.floor(now() / 1000) + ACCESS_SECONDS);
    return { access_token: access, token_type: 'bearer', expires_in: ACCESS_SECONDS, refresh_token: seal('refresh', { m: person.email, c: clientId, r: randomBytes(8).toString('base64url') }, REFRESH_SECONDS) };
  };

  // Client registrations are signed into the client_id itself; the secret is derived from it.
  const clientsStore = {
    async getClient(clientId) {
      const data = open('client', clientId);
      if (!data) return undefined;
      return { ...data.meta, client_id: clientId, client_id_issued_at: data.t, ...(data.meta.token_endpoint_auth_method === 'none' ? {} : { client_secret: secretFor(data.k), client_secret_expires_at: 0 }) };
    },
    async registerClient(client) {
      const meta = {
        redirect_uris: client.redirect_uris, token_endpoint_auth_method: client.token_endpoint_auth_method ?? 'client_secret_post',
        grant_types: client.grant_types, response_types: client.response_types, client_name: client.client_name?.slice(0, 100),
      };
      if (!Array.isArray(meta.redirect_uris) || meta.redirect_uris.length === 0 || meta.redirect_uris.length > 5 || JSON.stringify(meta).length > 2000) {
        throw new InvalidClientMetadataError('Between 1 and 5 short redirect_uris are required.');
      }
      const k = randomBytes(12).toString('base64url');
      const t = Math.floor(now() / 1000);
      const clientId = seal('client', { meta, k, t }, 10 * 365 * 24 * 3600);
      return { ...meta, client_id: clientId, client_id_issued_at: t, ...(meta.token_endpoint_auth_method === 'none' ? {} : { client_secret: secretFor(k), client_secret_expires_at: 0 }) };
    },
  };

  const provider = {
    clientsStore,
    async authorize(client, params, res) {
      const flow = seal('flow', { c: client.client_id, r: params.redirectUri, s: params.state ?? null, h: params.codeChallenge, res: params.resource?.href ?? null }, FLOW_SECONDS);
      const zoho = new URL(`${config.accountsUrl}/oauth/v2/auth`);
      zoho.search = new URLSearchParams({ response_type: 'code', client_id: config.clientId, scope: 'openid email profile', redirect_uri: callbackUrl, state: flow, access_type: 'online' }).toString();
      res.redirect(302, zoho.href);
    },
    async challengeForAuthorizationCode(client, code) {
      const data = open('code', code);
      if (!data || data.c !== client.client_id) throw new InvalidGrantError('Invalid or expired sign-in code.');
      return data.h;
    },
    async exchangeAuthorizationCode(client, code, _verifier, redirectUri) {
      const data = open('code', code);
      if (!data || data.c !== client.client_id) throw new InvalidGrantError('Invalid or expired sign-in code.');
      if (redirectUri && redirectUri !== data.r) throw new InvalidGrantError('redirect_uri does not match.');
      for (const [nonce, until] of usedCodes) if (until <= now()) usedCodes.delete(nonce);
      if (usedCodes.has(data.k)) throw new InvalidGrantError('This sign-in code was already used.');
      usedCodes.set(data.k, data.x * 1000);
      console.log(JSON.stringify({ event: 'sign_in', user: data.m, level: data.l, via: 'zoho' }));
      return issue({ email: data.m, name: data.n, level: data.l }, client.client_id);
    },
    async exchangeRefreshToken(client, refreshToken) {
      const data = open('refresh', refreshToken);
      if (!data || data.c !== client.client_id) throw new InvalidGrantError('Invalid or expired renewal. Please sign in again.');
      // Re-check Zoho People's list: leavers and level changes take effect here.
      const person = await lookup(data.m);
      if (!person) {
        signedIn.forget(data.m);
        console.log(JSON.stringify({ event: 'renewal_refused', user: data.m, reason: 'not active in kms_people' }));
        throw new InvalidGrantError('This account no longer has access to the Beforest knowledge base.');
      }
      return issue({ email: data.m, name: person.name, level: person.level }, client.client_id);
    },
    async verifyAccessToken(token) {
      const data = open('access', token);
      if (!data) throw new InvalidTokenError('Invalid or expired pass.');
      // The pass carries the level, so note it on every use: after a restart the memory is empty and
      // upload and document links would otherwise be refused until the next sign-in or renewal.
      signedIn.remember(data.m, data.l, data.x);
      return { token, clientId: data.c, scopes: [], expiresAt: data.x, extra: { email: data.m, name: data.n, level: data.l } };
    },
  };

  // Zoho sends the person back here after they sign in.
  async function callback(req, res) {
    res.set('Cache-Control', 'no-store');
    const flow = open('flow', req.query.state);
    if (!flow) return res.status(400).type('html').send(page('Sign-in expired', 'This sign-in took too long or the link is not valid. Please go back to Claude and connect again.'));
    const back = new URL(flow.r);
    const fail = error => { back.searchParams.set('error', error); if (flow.s !== null) back.searchParams.set('state', flow.s); return res.redirect(302, back.href); };
    if (req.query.error || typeof req.query.code !== 'string') return fail('access_denied');
    const server = typeof req.query['accounts-server'] === 'string' ? req.query['accounts-server'].replace(/\/+$/, '') : config.accountsUrl;
    if (!ZOHO_ACCOUNTS.test(server)) return fail('access_denied');
    let claims;
    try {
      const response = await fetchImpl(`${server}/oauth/v2/token`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
        body: new URLSearchParams({ grant_type: 'authorization_code', client_id: config.clientId, client_secret: config.clientSecret, redirect_uri: callbackUrl, code: req.query.code }),
      });
      const reply = await response.json();
      // The id_token comes straight from Zoho's token endpoint over TLS, so its claims can be read directly.
      claims = JSON.parse(Buffer.from(String(reply.id_token || '').split('.')[1] || '', 'base64url').toString('utf8'));
    } catch { return fail('server_error'); }
    const email = String(claims?.email || '').trim().toLowerCase();
    const audience = Array.isArray(claims?.aud) ? claims.aud : [claims?.aud];
    if (!email || !audience.includes(config.clientId) || !(claims.exp * 1000 > now())) return fail('access_denied');
    if (!config.domains.includes(email.split('@').pop())) {
      return res.status(403).type('html').send(page('Not a Beforest account', `You signed in to Zoho as ${email.replace(/[<>&"]/g, '')}. Please sign in with your work account (${config.domains.map((d) => `@${d}`).join(' or ')}).`));
    }
    let person;
    try { person = await lookup(email); } catch { return fail('temporarily_unavailable'); }
    if (!person) {
      console.log(JSON.stringify({ event: 'sign_in_refused', user: email, reason: 'not active in kms_people' }));
      return res.status(403).type('html').send(page('No access yet', 'Your Zoho account is not in the Beforest employee list used by the knowledge base, or is not active. The list is updated every morning; if you joined recently, try again tomorrow or contact the BI team.'));
    }
    back.searchParams.set('code', seal('code', { c: flow.c, r: flow.r, h: flow.h, m: email, n: person.name, l: person.level, k: randomBytes(12).toString('base64url') }, CODE_SECONDS));
    if (flow.s !== null) back.searchParams.set('state', flow.s);
    return res.redirect(302, back.href);
  }

  // Behind the Coolify proxy every caller has the same IP, so per-IP rate limits would block everyone together.
  const router = mcpAuthRouter({
    provider, issuerUrl: config.publicUrl, resourceServerUrl: resourceUrl, resourceName: 'Beforest knowledge base', scopesSupported: [],
    authorizationOptions: { rateLimit: false }, tokenOptions: { rateLimit: false }, clientRegistrationOptions: { rateLimit: false },
  });
  // After a restart the memory is empty. Before refusing a link, ask the employee list (kms_people) once:
  // an active person gets their current level noted again; anyone else stays refused.
  async function restore(email) {
    if (!email || signedIn.level(email) !== undefined) return;
    let person;
    try { person = await lookup(email); } catch { return; }
    if (!person) return;
    signedIn.remember(email, person.level, Math.floor(now() / 1000) + ACCESS_SECONDS);
    console.log(JSON.stringify({ event: 'level_restored', user: email, level: person.level }));
  }

  return { router, callback, provider, signedIn, restore, resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(resourceUrl) };
}
