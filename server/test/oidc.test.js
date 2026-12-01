// Single sign-on (src/oidc.js and its routes in src/app.js) against a small fake
// OpenID Connect provider. The provider's discovery document copies the field
// layout of a real one (Pocket ID's, read 2026-11-30; see oidc.md) with made-up
// values. The provider runs on plain http on 127.0.0.1, which only the tests can
// allow (createOidc's `insecure` option; config.js accepts https issuers only).

import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { Store } from '../src/store.js';
import { MockTransport } from '../src/transport.js';
import { createApp } from '../src/app.js';
import { createOidc } from '../src/oidc.js';

const mock = await import('../../web/src/mock/helper.js');
const b64u = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
const CLIENT_ID = '0b9f3c1e-made-up-client-id';
const CLIENT_SECRET = 'made-up-client-secret-xyz';

// --- fake provider --------------------------------------------------------------------

function keyPair(kid) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  return { kid, privateKey, jwk: { ...publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' } };
}
const KEY = keyPair('k1');
const OTHER_KEY = keyPair('k1'); // same kid, different key: a forged token

async function startProvider() {
  const p = {
    sub: 'a1b2c3d4-made-up-subject',
    codes: new Map(),
    tamper: {}, // { claims, key, omitIss, error }
    up: true,
    tokenRequests: 0,
    expiresIn: 3600, // access token lifetime in the token response; null leaves it out
  };
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, p.base);
    const json = (status, body) => {
      res.statusCode = status;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(body));
    };
    if (!p.up) return json(503, { error: 'down' });
    if (u.pathname === '/.well-known/openid-configuration') {
      return json(200, {
        authorization_endpoint: `${p.base}/authorize`,
        authorization_response_iss_parameter_supported: true,
        claims_supported: ['sub', 'given_name', 'family_name', 'name', 'display_name', 'email', 'email_verified', 'preferred_username', 'picture', 'groups', 'auth_time', 'amr'],
        code_challenge_methods_supported: ['plain', 'S256'],
        end_session_endpoint: `${p.base}/api/oidc/end-session`,
        grant_types_supported: ['authorization_code', 'refresh_token'],
        id_token_signing_alg_values_supported: ['RS256'],
        issuer: p.base,
        jwks_uri: `${p.base}/.well-known/jwks.json`,
        response_modes_supported: ['query', 'fragment', 'form_post'],
        response_types_supported: ['code'],
        scopes_supported: ['openid', 'profile', 'email', 'groups', 'offline_access'],
        subject_types_supported: ['public'],
        token_endpoint: `${p.base}/api/oidc/token`,
        token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post', 'none'],
        userinfo_endpoint: `${p.base}/api/oidc/userinfo`,
      });
    }
    if (u.pathname === '/.well-known/jwks.json') return json(200, { keys: [KEY.jwk] });
    if (u.pathname === '/authorize') {
      // "The user signs in": answer straight away with a code for p.sub.
      const q = u.searchParams;
      const back = new URL(q.get('redirect_uri'));
      if (p.tamper.error) {
        back.searchParams.set('error', p.tamper.error);
      } else {
        const code = crypto.randomBytes(16).toString('hex');
        p.codes.set(code, { sub: p.sub, nonce: q.get('nonce'), challenge: q.get('code_challenge'), method: q.get('code_challenge_method'), redirect: q.get('redirect_uri'), client: q.get('client_id'), scope: q.get('scope') });
        back.searchParams.set('code', code);
      }
      back.searchParams.set('state', q.get('state'));
      if (!p.tamper.omitIss) back.searchParams.set('iss', p.base);
      res.statusCode = 302;
      res.setHeader('Location', back.href);
      return res.end();
    }
    if (u.pathname === '/api/oidc/token' && req.method === 'POST') {
      p.tokenRequests++;
      let body = '';
      for await (const c of req) body += c;
      const f = new URLSearchParams(body);
      // RFC 6749 2.3.1: id and secret are form-encoded before Basic encoding (oauth4webapi
      // sends "-" as %2D), so a provider decodes them.
      const [user, pass] = Buffer.from((req.headers.authorization || '').replace(/^Basic /, ''), 'base64').toString().split(':');
      const dec = (v) => decodeURIComponent((v ?? '').replace(/\+/g, ' '));
      p.basicRaw = user;
      if (dec(user) !== CLIENT_ID || dec(pass) !== CLIENT_SECRET) return json(401, { error: 'invalid_client' });
      const c = p.codes.get(f.get('code'));
      p.codes.delete(f.get('code'));
      if (!c || f.get('grant_type') !== 'authorization_code' || f.get('redirect_uri') !== c.redirect) return json(400, { error: 'invalid_grant' });
      const challenge = crypto.createHash('sha256').update(f.get('code_verifier') || '').digest('base64url');
      if (c.method !== 'S256' || challenge !== c.challenge) return json(400, { error: 'invalid_grant', error_description: 'PKCE' });
      const t = Math.floor(Date.now() / 1000);
      const claims = { iss: p.base, sub: c.sub, aud: CLIENT_ID, iat: t, exp: t + 3600, nonce: c.nonce, ...p.tamper.claims };
      const key = p.tamper.key ?? KEY;
      const head = b64u({ alg: 'RS256', kid: key.kid, typ: 'JWT' });
      const signed = `${head}.${b64u(claims)}`;
      const sig = crypto.sign('sha256', Buffer.from(signed), key.privateKey).toString('base64url');
      return json(200, { access_token: 'made-up-access-token', token_type: 'Bearer', ...(p.expiresIn === null ? {} : { expires_in: p.expiresIn }), id_token: `${signed}.${sig}` });
    }
    json(404, { error: 'not_found' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  p.base = `http://127.0.0.1:${server.address().port}`;
  p.server = server;
  return p;
}

// --- app under test -----------------------------------------------------------------------

let ctx;

async function startApp({ provider, secret = CLIENT_SECRET, maxAge = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wgm-oidc-'));
  const logs = [];
  let handler = null;
  const server = http.createServer((q, s) => handler(q, s));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const cfg = loadConfig({ DATA_DIR: path.join(dir, 'data'), UI_DIR: path.join(dir, 'ui'), HELPER_MODE: 'mock' });
  cfg.oidc = { enabled: true, issuer: provider.base, clientId: CLIENT_ID, clientSecret: secret, redirectUri: `${base}/auth/oidc/callback`, label: 'Test ID', maxAge };
  // The app's clock (sessions); tests move it forward. Token checks use the real clock.
  const t = { now: Date.now() };
  const store = new Store(cfg.dataDir);
  store.init();
  const oidc = createOidc(cfg.oidc, { insecure: true, log: (l) => logs.push(l) });
  const app = createApp({ cfg, store, transport: new MockTransport(cfg, mock, { delayMs: 0 }), log: (l) => logs.push(l), now: () => t.now, oidc });
  handler = app.handle;
  app.admin.announceSetupCode();
  return { dir, cfg, store, app, oidc, server, base, logs, t };
}

/** A browser: cookie jar (name -> value), CSRF token, manual redirects. */
function browser(c = ctx) {
  const jar = new Map();
  let csrf = null;
  function keep(res) {
    for (const line of res.headers.getSetCookie()) {
      const [nv, ...attrs] = line.split(';');
      const i = nv.indexOf('=');
      const name = nv.slice(0, i).trim();
      const value = nv.slice(i + 1).trim();
      if (attrs.some((a) => /max-age=0/i.test(a.trim())) || value === '') jar.delete(name);
      else jar.set(name, value);
    }
  }
  const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  async function api(method, url, body) {
    const h = {};
    if (jar.size) h.Cookie = cookie();
    if (body !== undefined || method !== 'GET') h['Content-Type'] = 'application/json';
    if (method !== 'GET' && csrf) h['X-CSRF-Token'] = csrf;
    const res = await fetch(c.base + url, { method, headers: h, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
    keep(res);
    const json = await res.json();
    if (json?.data && 'csrf' in json.data) csrf = json.data.csrf;
    return { res, json };
  }
  /** Follow the provider's sign-in and the redirect back; returns the app's answer to the callback. */
  async function viaProvider(authUrl, { cookies = true } = {}) {
    const atProvider = await fetch(authUrl, { redirect: 'manual' });
    const callback = atProvider.headers.get('location');
    const res = await fetch(callback, { redirect: 'manual', headers: cookies && jar.size ? { Cookie: cookie() } : {} });
    keep(res);
    return { res, location: res.headers.get('location'), callback };
  }
  return { api, viaProvider, jar };
}

async function admin(c = ctx) {
  const b = browser(c);
  const r = await b.api('POST', '/api/setup', { code: c.store.read('setup-code').trim(), password: 'correct horse battery' });
  assert.equal(r.json.ok, true);
  return b;
}

async function link(b) {
  const r = await b.api('POST', '/api/sso/link');
  assert.equal(r.json.ok, true, JSON.stringify(r.json));
  return b.viaProvider(r.json.data.url);
}

async function ssoSignIn(b = browser()) {
  const r = await b.api('POST', '/api/sso/signin');
  if (!r.json.ok) return { start: r };
  return { start: r, ...(await b.viaProvider(r.json.data.url)), browser: b };
}

let provider;
beforeEach(async () => {
  provider = await startProvider();
  ctx = await startApp({ provider });
});
afterEach(() => {
  ctx.server.close();
  provider.server.close();
});

// --- tests ------------------------------------------------------------------------------------

test('sign-in page learns about SSO only once an account is linked; no account id ever reaches the browser', async () => {
  const b = await admin();
  let s = await browser().api('GET', '/api/session');
  assert.equal(s.json.data.sso, null);
  assert.equal((await browser().api('POST', '/api/sso/signin')).json.error.code, 'sso_not_linked');

  const done = await link(b);
  assert.equal(done.location, '/settings?sso=linked');
  s = await browser().api('GET', '/api/session');
  assert.deepEqual(s.json.data.sso, { label: 'Test ID' });

  const settings = await b.api('GET', '/api/settings');
  const sso = settings.json.data.sso;
  assert.equal(sso.enabled, true);
  assert.equal(sso.linked.iss, provider.base);
  assert.ok(sso.linked.linkedAt);
  assert.ok(!JSON.stringify(settings.json).includes(provider.sub), 'the account id stays on the server');
  assert.ok(!JSON.stringify(settings.json).includes(CLIENT_SECRET), 'the client secret stays on the server');
  assert.equal(ctx.store.readJson('admin.json').oidc.sub, provider.sub);
});

test('link start: the request asks for openid only, with PKCE S256, state and nonce; the bind cookie is Lax, short-lived and scoped to the callback', async () => {
  const b = await admin();
  const r = await b.api('POST', '/api/sso/link');
  const q = new URL(r.json.data.url).searchParams;
  assert.equal(q.get('scope'), 'openid');
  assert.equal(q.get('response_type'), 'code');
  assert.equal(q.get('client_id'), CLIENT_ID);
  assert.equal(q.get('redirect_uri'), `${ctx.base}/auth/oidc/callback`);
  assert.equal(q.get('code_challenge_method'), 'S256');
  assert.ok(q.get('state') && q.get('nonce') && q.get('code_challenge'));
  const bind = r.res.headers.getSetCookie().find((l) => l.startsWith('wgm_oidc='));
  assert.match(bind, /Path=\/auth\/oidc\/callback/);
  assert.match(bind, /HttpOnly/);
  assert.match(bind, /SameSite=Lax/);
  assert.match(bind, /Max-Age=600/);
});

test('link needs a signed-in session and the CSRF token', async () => {
  const anon = browser();
  assert.equal((await anon.api('POST', '/api/sso/link')).json.error.code, 'unauthenticated');
  const b = await admin();
  const res = await fetch(ctx.base + '/api/sso/link', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: `wgm_sid=${b.jar.get('wgm_sid')}` }, body: '{}' });
  assert.equal((await res.json()).error.code, 'csrf');
});

test('SSO sign-in with the linked account starts a normal session', async () => {
  await link(await admin());
  const r = await ssoSignIn();
  assert.equal(r.location, '/');
  const sid = r.res.headers.getSetCookie().find((l) => l.startsWith('wgm_sid='));
  assert.match(sid, /SameSite=Strict/);
  assert.match(sid, /HttpOnly/);
  const s = await r.browser.api('GET', '/api/session');
  assert.equal(s.json.data.authenticated, true);
  assert.equal((await r.browser.api('GET', '/api/clients')).json.ok, true);
  assert.equal(r.res.headers.get('cache-control').includes('no-store'), true);
  assert.equal(r.res.headers.get('referrer-policy'), 'no-referrer');
});

test('a different account at the same provider is refused and counts as a failed sign-in', async () => {
  await link(await admin());
  provider.sub = 'someone-else-made-up';
  for (let i = 0; i < 5; i++) {
    const r = await ssoSignIn();
    assert.equal(r.location, '/?sso=not_linked');
    assert.equal((await r.browser.api('GET', '/api/session')).json.data.authenticated, false);
  }
  assert.equal((await browser().api('POST', '/api/sso/signin')).json.error.code, 'rate_limited');
  assert.equal((await browser().api('POST', '/api/session', { password: 'correct horse battery' })).json.error.code, 'rate_limited', 'shares the password limit');
});

// Each case must be refused for its own reason (the log line), not by accident.
// The forged signature is caught only by oidc.js's own signature check: oauth4webapi
// does not verify signatures on token-endpoint ID tokens by default.
for (const [name, tamper, why] of [
  ['signed with a key the provider does not publish', { key: OTHER_KEY }, /signature verification failed/],
  ['for another client (aud)', { claims: { aud: 'some-other-client' } }, /"aud"/],
  ['from another issuer (iss claim)', { claims: { iss: 'https://evil.example.com' } }, /"iss"/],
  ['already expired', { claims: { exp: Math.floor(Date.now() / 1000) - 3600 } }, /"exp"/],
  ['with the wrong nonce', { claims: { nonce: 'not-the-nonce' } }, /"nonce"/],
  ['with no sub', { claims: { sub: undefined } }, /"sub".*missing/],
  ['when the callback lacks the advertised iss parameter', { omitIss: true }, /"iss" \(issuer\) missing/],
  ['when the provider answers access_denied', { error: 'access_denied' }, /access_denied/],
]) {
  test(`an ID token or answer ${name} is refused`, async () => {
    await link(await admin());
    provider.tamper = tamper;
    const r = await ssoSignIn();
    assert.equal(r.location, '/?sso=failed');
    assert.equal((await r.browser.api('GET', '/api/session')).json.data.authenticated, false);
    const line = ctx.logs.filter((l) => l.includes('sso: sign-in failed')).pop();
    assert.match(line, why);
  });
}

test('a callback is good once: replaying it fails, and so does one from another browser', async () => {
  await link(await admin());
  const b = browser();
  const start = await b.api('POST', '/api/sso/signin');
  const first = await b.viaProvider(start.json.data.url);
  assert.equal(first.location, '/');
  const again = await fetch(first.callback, { redirect: 'manual', headers: { Cookie: `wgm_oidc=${'x'.repeat(43)}` } });
  assert.equal(again.headers.get('location'), '/?sso=failed');

  const other = browser();
  const s2 = await other.api('POST', '/api/sso/signin');
  const noCookie = await other.viaProvider(s2.json.data.url, { cookies: false });
  assert.equal(noCookie.location, '/?sso=failed');
  assert.match(ctx.logs.join('\n'), /different browser/);
});

test('a callback with no matching attempt (forged or expired state) does not reach the token endpoint', async () => {
  await link(await admin());
  const before = provider.tokenRequests;
  const res = await fetch(`${ctx.base}/auth/oidc/callback?code=abc&state=made-up&iss=${encodeURIComponent(provider.base)}`, { redirect: 'manual' });
  assert.equal(res.headers.get('location'), '/?sso=failed');
  assert.equal(provider.tokenRequests, before);
});

test('linking fails if the session that pressed Link has signed out meanwhile', async () => {
  const b = await admin();
  const r = await b.api('POST', '/api/sso/link');
  await b.api('DELETE', '/api/session');
  const done = await b.viaProvider(r.json.data.url);
  assert.equal(done.location, '/settings?sso=link_failed');
  assert.equal(ctx.store.readJson('admin.json').oidc, undefined);
});

test('unlink: other sessions end, this one stays, and SSO sign-in stops working', async () => {
  const b = await admin();
  await link(b);
  const other = (await ssoSignIn()).browser;
  const r = await b.api('DELETE', '/api/sso/link');
  assert.equal(r.json.ok, true);
  assert.equal((await b.api('GET', '/api/session')).json.data.authenticated, true);
  assert.equal((await other.api('GET', '/api/session')).json.data.authenticated, false);
  assert.equal((await browser().api('POST', '/api/sso/signin')).json.error.code, 'sso_not_linked');
  assert.equal(ctx.store.readJson('admin.json').oidc, undefined);
});

test('changing the password keeps the link; resetting it removes the link', async () => {
  const b = await admin();
  await link(b);
  const r = await b.api('POST', '/api/password', { current: 'correct horse battery', password: 'another long password' });
  assert.equal(r.json.ok, true);
  assert.equal(ctx.store.readJson('admin.json').oidc.sub, provider.sub);
  assert.equal((await ssoSignIn()).location, '/');
  ctx.app.admin.reset();
  assert.equal(ctx.app.admin.link(), null);
});

test('provider down: sign-in start says so, and the password still works', async () => {
  // A fresh app has no cached metadata, so its first discovery meets the outage.
  provider.up = false;
  await admin();
  ctx.app.admin.setLink(provider.base, provider.sub); // linked earlier, while the provider was up
  assert.equal((await browser().api('POST', '/api/sso/signin')).json.error.code, 'sso_unavailable');
  assert.match(ctx.logs.join('\n'), /provider metadata unavailable/);
  assert.equal((await browser().api('POST', '/api/session', { password: 'correct horse battery' })).json.ok, true);
});

test('SSO off: routes say so and the callback sends the browser home', async () => {
  ctx.server.close();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wgm-oidc-off-'));
  const cfg = loadConfig({ DATA_DIR: path.join(dir, 'data'), UI_DIR: path.join(dir, 'ui'), HELPER_MODE: 'mock' });
  const store = new Store(cfg.dataDir);
  store.init();
  const app = createApp({ cfg, store, transport: new MockTransport(cfg, mock, { delayMs: 0 }), log: () => {} });
  const server = http.createServer(app.handle);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  ctx = { server, base: `http://127.0.0.1:${server.address().port}`, store };
  app.admin.announceSetupCode();
  assert.equal((await browser().api('POST', '/api/sso/signin')).json.error.code, 'sso_off');
  const b = await admin();
  assert.deepEqual((await b.api('GET', '/api/settings')).json.data.sso, { enabled: false });
  const res = await fetch(`${ctx.base}/auth/oidc/callback?code=x&state=y`, { redirect: 'manual' });
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/?sso=off');
});

test('config: OIDC settings are checked and never echoed', () => {
  const base = { DATA_DIR: '/tmp/x', OIDC_ISSUER: 'https://auth.example.com', OIDC_CLIENT_ID: 'abc', OIDC_REDIRECT_URI: 'https://wgm.example.com/auth/oidc/callback' };
  assert.deepEqual(loadConfig({ DATA_DIR: '/tmp/x' }).oidc, { enabled: false });
  const ok = loadConfig({ ...base, OIDC_CLIENT_SECRET: 's3cret' }).oidc;
  assert.equal(ok.enabled, true);
  assert.equal(ok.label, 'SSO');
  assert.equal(ok.clientSecret, 's3cret');
  assert.equal(loadConfig(base).oidc.clientSecret, null);
  for (const [env, re] of [
    [{ OIDC_ISSUER: 'http://auth.example.com' }, /https:\/\//],
    [{ OIDC_ISSUER: 'https://u:p@auth.example.com' }, /must not contain/],
    [{ OIDC_CLIENT_ID: '' }, /OIDC_CLIENT_ID is required/],
    [{ OIDC_REDIRECT_URI: '' }, /OIDC_REDIRECT_URI is required/],
    [{ OIDC_REDIRECT_URI: 'https://wgm.example.com/other' }, /ending in \/auth\/oidc\/callback/],
    [{ OIDC_REDIRECT_URI: 'https://wgm.example.com/auth/oidc/callback?x=1' }, /nothing after it/],
    [{ OIDC_CLIENT_SECRET: 'has space-secret-value' }, /OIDC_CLIENT_SECRET/],
    [{ OIDC_DISPLAY_NAME: '<script>' }, /OIDC_DISPLAY_NAME/],
  ]) {
    assert.throws(() => loadConfig({ ...base, ...env }), (e) => re.test(e.message) && !e.message.includes('space-secret'));
  }
});

// --- fresh sign-in (OIDC_MAX_AGE) and session length ------------------------------------------

const nowSec = () => Math.floor(Date.now() / 1000);

async function restart(opts) {
  ctx.server.close();
  ctx = await startApp({ provider, ...opts });
}

test('fresh sign-in is off by default: no max_age is sent and auth_time is not needed', async () => {
  const b = await admin();
  const r = await b.api('POST', '/api/sso/link');
  const q = new URL(r.json.data.url).searchParams;
  assert.equal(q.get('max_age'), null);
  assert.equal(q.get('prompt'), null);
  assert.equal((await b.viaProvider(r.json.data.url)).location, '/settings?sso=linked');
  assert.equal((await b.api('GET', '/api/settings')).json.data.sso.maxAge, null);
});

test('OIDC_MAX_AGE=0 asks for a new login and refuses one that is not fresh', async () => {
  await restart({ maxAge: 0 });
  provider.tamper = { claims: { auth_time: nowSec() } };
  const b = await admin();
  const r = await b.api('POST', '/api/sso/link');
  const q = new URL(r.json.data.url).searchParams;
  assert.equal(q.get('max_age'), '0');
  assert.equal(q.get('prompt'), 'login');
  assert.equal((await b.viaProvider(r.json.data.url)).location, '/settings?sso=linked', 'linking needs a fresh login too');
  assert.equal((await b.api('GET', '/api/settings')).json.data.sso.maxAge, 0);

  assert.equal((await ssoSignIn()).location, '/', 'fresh login passes');

  provider.tamper = { claims: { auth_time: nowSec() - 300 } };
  assert.equal((await ssoSignIn()).location, '/?sso=failed', 'a login from 5 minutes ago is too old');
  assert.match(ctx.logs.filter((l) => l.includes('sso: sign-in failed')).pop(), /too much time has elapsed/);

  provider.tamper = {}; // provider ignores max_age and sends no auth_time
  assert.equal((await ssoSignIn()).location, '/?sso=failed');
  assert.match(ctx.logs.filter((l) => l.includes('sso: sign-in failed')).pop(), /"auth_time".*missing/);
});

test('OIDC_MAX_AGE=600 allows a login up to 10 minutes old and sends no prompt', async () => {
  await restart({ maxAge: 600 });
  provider.tamper = { claims: { auth_time: nowSec() - 300 } };
  const b = await admin();
  const r = await b.api('POST', '/api/sso/link');
  const q = new URL(r.json.data.url).searchParams;
  assert.equal(q.get('max_age'), '600');
  assert.equal(q.get('prompt'), null);
  assert.equal((await b.viaProvider(r.json.data.url)).location, '/settings?sso=linked');
  provider.tamper = { claims: { auth_time: nowSec() - 900 } };
  assert.equal((await ssoSignIn()).location, '/?sso=failed');
});

test('an SSO session ends when the provider\'s access token would', async () => {
  await link(await admin());
  provider.expiresIn = 3600;
  const r = await ssoSignIn();
  assert.match(r.res.headers.getSetCookie().find((l) => l.startsWith('wgm_sid=')), /Max-Age=3600/);
  assert.match(ctx.logs.join('\n'), /session ends within 1 h \(provider token lifetime\)/);
  const started = ctx.t.now;
  const info = (await r.browser.api('GET', '/api/settings')).json.data.session;
  assert.deepEqual(info, { via: 'sso', endsAt: started + 3600 * 1000, limitMs: 3600 * 1000, byProvider: true, idleMs: 6 * 3600 * 1000 });
  ctx.t.now += 59 * 60 * 1000;
  assert.equal((await r.browser.api('GET', '/api/session')).json.data.authenticated, true);
  ctx.t.now += 2 * 60 * 1000;
  assert.equal((await r.browser.api('GET', '/api/session')).json.data.authenticated, false);
});

test('without expires_in, or with one past 7 days, an SSO session gets the normal limits', async () => {
  await link(await admin());
  provider.expiresIn = null;
  let r = await ssoSignIn();
  assert.match(r.res.headers.getSetCookie().find((l) => l.startsWith('wgm_sid=')), /Max-Age=604800/);
  assert.match(ctx.logs.join('\n'), /provider gave no lifetime; normal limit/);
  provider.expiresIn = 30 * 24 * 3600;
  r = await ssoSignIn();
  assert.match(r.res.headers.getSetCookie().find((l) => l.startsWith('wgm_sid=')), /Max-Age=604800/);
  // The 6-hour idle limit still applies.
  ctx.t.now += 7 * 3600 * 1000;
  assert.equal((await r.browser.api('GET', '/api/session')).json.data.authenticated, false);
});

test('password sessions are unchanged: 7 days, whatever the provider says', async () => {
  await link(await admin());
  const b = browser();
  const r = await b.api('POST', '/api/session', { password: 'correct horse battery' });
  assert.match(r.res.headers.getSetCookie().find((l) => l.startsWith('wgm_sid=')), /Max-Age=604800/);
  const info = (await b.api('GET', '/api/settings')).json.data.session;
  assert.equal(info.via, 'password');
  assert.equal(info.byProvider, false);
  assert.equal(info.limitMs, 7 * 24 * 3600 * 1000);
  assert.equal(info.endsAt, ctx.t.now + info.limitMs);
});

test('an SSO session whose provider gives no lifetime is reported as the normal limit', async () => {
  await link(await admin());
  provider.expiresIn = null;
  const r = await ssoSignIn();
  const info = (await r.browser.api('GET', '/api/settings')).json.data.session;
  assert.equal(info.via, 'sso');
  assert.equal(info.byProvider, false);
  assert.equal(info.limitMs, 7 * 24 * 3600 * 1000);
});

test('config: OIDC_MAX_AGE is a whole number of seconds up to 7 days', () => {
  const base = { DATA_DIR: '/tmp/x', OIDC_ISSUER: 'https://auth.example.com', OIDC_CLIENT_ID: 'abc', OIDC_REDIRECT_URI: 'https://wgm.example.com/auth/oidc/callback' };
  assert.equal(loadConfig(base).oidc.maxAge, null);
  assert.equal(loadConfig({ ...base, OIDC_MAX_AGE: '0' }).oidc.maxAge, 0);
  assert.equal(loadConfig({ ...base, OIDC_MAX_AGE: '900' }).oidc.maxAge, 900);
  assert.throws(() => loadConfig({ ...base, OIDC_MAX_AGE: '-1' }), /OIDC_MAX_AGE/);
  assert.throws(() => loadConfig({ ...base, OIDC_MAX_AGE: '5m' }), /OIDC_MAX_AGE/);
  assert.throws(() => loadConfig({ ...base, OIDC_MAX_AGE: '9999999' }), /OIDC_MAX_AGE/);
});

test('admin record: a write is seen at once even when the file time does not change', async () => {
  // Linux file times tick every few ms; two writes in one tick keep the same mtime.
  await admin();
  const a = ctx.app.admin;
  const gen = a.record().generation;
  const mtime = ctx.store.mtime('admin.json');
  a.setLink(provider.base, provider.sub);
  const fs2 = await import('node:fs');
  const t = new Date(mtime);
  fs2.utimesSync(ctx.store.p('admin.json'), t, t); // force the same mtime as before
  assert.equal(a.link()?.sub, provider.sub);
  const rec = a.removeLink();
  fs2.utimesSync(ctx.store.p('admin.json'), t, t);
  assert.equal(a.link(), null);
  assert.equal(a.record().generation, rec.generation);
  assert.notEqual(rec.generation, gen);
});
