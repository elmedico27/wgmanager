// Request handling: authentication, CSRF, rate limits and the /api routes the
// UI uses (listed at the top of web/src/lib/api.js). Helper answers are passed
// through unchanged; the app adds its own codes for login, SSH and identity.

import qrcode from 'qrcode-generator';
import crypto from 'node:crypto';
import { Admin, Sessions, FailureLimiter, csrfMatches, passwordProblem, MAX_PASSWORD_BYTES } from './auth.js';
import { securityHeaders, noStore, sendJson, parseCookies, readJson, serveUi, serveIndex } from './http.js';
import { Notes, cleanNote, isPublicKey } from './notes.js';
import { Expiries, cleanExpiry, createExpiryRunner } from './expiry.js';
import { TEXT } from './notify.js';
import { CALLBACK_PATH, BIND_COOKIE } from './oidc.js';

export const PROTOCOL = 1;
const COOKIE = 'wgm_sid';
const NAME_RE = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,14}$/;
const MAX_FAILURES = 50;

// qrcode-generator's default byte conversion keeps only the low 8 bits of each
// character (`c & 0xff`), which corrupts anything non-ASCII. Encode as UTF-8.
qrcode.stringToBytes = (s) => Array.from(Buffer.from(s, 'utf8'));

export function isSafeName(name) {
  return typeof name === 'string' && NAME_RE.test(name) && !/^[0-9]+$/.test(name) && name !== 'server';
}

// HTTP status for each error code (the UI reads the JSON either way).
const STATUS = {
  invalid_request: 400, not_found: 404, exists: 409, busy: 409,
  backend_failed: 502, host_misconfigured: 502, internal: 502, bad_response: 502,
  unreachable: 502, key_refused: 502, timeout: 504, protocol_mismatch: 502,
  hostkey_unconfirmed: 409, hostkey_changed: 502, hostkey_mismatch: 409,
  unauthenticated: 401, bad_login: 401, bad_code: 401, no_password: 409, csrf: 403, rate_limited: 429,
  weak_password: 400, password_too_long: 400, already_set: 409, no_route: 404, server_error: 500,
  ntfy_failed: 502, sso_off: 400, sso_not_linked: 409, sso_unavailable: 502,
};

const err = (code, message) => ({ ok: false, error: { code, message } });
const passwordError = (code) =>
  err(code, code === 'password_too_long' ? `password is longer than ${MAX_PASSWORD_BYTES} bytes` : 'password too short');

// Allow-listed ntfy summary for /api/settings; never copies cfg.ntfy directly so
// tokens and passwords can never reach the browser.
function ntfySummary(ntfyCfg, updateCheck) {
  if (!ntfyCfg?.enabled) return { enabled: false };
  let auth = { type: 'none' };
  if (ntfyCfg.auth?.type === 'token') auth = { type: 'token' };
  else if (ntfyCfg.auth?.type === 'basic') auth = { type: 'basic', user: ntfyCfg.auth.user };
  return {
    enabled: true,
    url: ntfyCfg.url,
    topic: ntfyCfg.topic,
    secure: Boolean(ntfyCfg.secure),
    auth,
    on: { errors: Boolean(ntfyCfg.on?.errors), updates: Boolean(ntfyCfg.on?.updates) },
    updateCheck: Boolean(updateCheck),
  };
}

export function createApp({ cfg, store, transport, ui = new Map(), log = console.log, now = () => Date.now(), bundledHelper = null, appVersion = null, updates = null, notifier = null, ntfy = null, oidc = { enabled: false } }) {
  const admin = new Admin(store, log);
  const sessions = new Sessions(cfg.session, now);
  const limiter = new FailureLimiter({}, now);
  const notes = new Notes(store, log);
  const expiries = new Expiries(store, log);
  let settingUp = false;
  // Name -> public key from the last good `list`, so a delete made in the app
  // can drop that client's note (the helper's `remove` answer has no key). A
  // client the app has not listed yet keeps its note, like one removed outside the app.
  let keysByName = new Map();

  function clientIp(req) {
    if (cfg.trustProxy) {
      const fwd = (req.headers['x-forwarded-for'] || '').split(',')[0].trim();
      if (fwd) return fwd;
    }
    return req.socket.remoteAddress || 'unknown';
  }

  function isHttps(req) {
    if (req.socket.encrypted) return true;
    return cfg.trustProxy && (req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
  }

  function addCookie(req, res, parts) {
    if (isHttps(req)) parts.push('Secure');
    const prev = res.getHeader('Set-Cookie');
    res.setHeader('Set-Cookie', [...(Array.isArray(prev) ? prev : prev ? [prev] : []), parts.join('; ')]);
  }

  function setCookie(req, res, value, maxAgeSec) {
    addCookie(req, res, [`${COOKIE}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Strict', `Max-Age=${maxAgeSec}`]);
  }

  // Ties a single sign-on attempt to the browser that started it (oidc.js). Lax,
  // not Strict: it must come back on the provider's cross-site redirect. Only
  // sent to the callback path, and only for 10 minutes.
  function setBindCookie(req, res, value, maxAgeSec) {
    addCookie(req, res, [`${BIND_COOKIE}=${value}`, `Path=${CALLBACK_PATH}`, 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSec}`]);
  }

  /** What the browser may know about single sign-on. Never the account id. */
  function ssoSummary() {
    if (!oidc.enabled) return { enabled: false };
    const link = admin.link();
    return { enabled: true, label: oidc.label, issuer: oidc.issuer, redirectUri: oidc.redirectUri, maxAge: oidc.maxAge ?? null, linked: link ? { iss: link.iss, linkedAt: link.linkedAt } : null };
  }

  function currentSession(req) {
    const rec = admin.record();
    if (!rec) return null;
    // The UI's 15 s refresh sends X-WGM-Background; it must not count as use,
    // or an open tab would never reach the 6-hour idle sign-out.
    const touch = req.headers['x-wgm-background'] !== '1';
    return sessions.get(parseCookies(req.headers.cookie)[COOKIE], rec.generation, touch);
  }

  // --- unacknowledged failure warnings (persist in the data volume) -------------

  function failures() {
    try {
      const list = store.readJson('failures.json');
      return Array.isArray(list) ? list : [];
    } catch {
      log('wgmanager: failures.json is unreadable; starting a new list');
      return [];
    }
  }

  function recordFailure(action, name, error) {
    const entry = {
      id: crypto.randomBytes(9).toString('base64url'),
      action,
      client: name,
      at: now(),
      error: {
        code: error.code,
        message: error.message,
        partial: error.partial,
        failed_checks: Array.isArray(error.failed_checks) ? error.failed_checks : undefined,
        backup: error.backup ?? null,
        backend_exit_code: error.backend_exit_code ?? null,
      },
    };
    store.writeJson('failures.json', [...failures(), entry].slice(-MAX_FAILURES));
  }

  function startSession(req, res, { maxMs = null, via = 'password' } = {}) {
    const s = sessions.create(admin.record().generation, { maxMs, via });
    setCookie(req, res, s.id, Math.floor(s.limit / 1000));
    return s;
  }

  /** A browser sends Origin on cross-site requests; when present it must be us. */
  function sameOrigin(req) {
    const origin = req.headers.origin;
    if (!origin) return true;
    const hosts = [req.headers.host];
    if (cfg.trustProxy && req.headers['x-forwarded-host']) hosts.push(req.headers['x-forwarded-host'].split(',')[0].trim());
    try {
      return hosts.includes(new URL(origin).host);
    } catch {
      return false;
    }
  }

  function reply(res, body) {
    sendJson(res, body.ok ? 200 : STATUS[body.error?.code] ?? 500, body);
  }

  /** Helper call with the protocol check. `version` passes through so the UI can show a mismatch. */
  async function helper(request, opts) {
    const body = await transport.call(request, opts);
    if (body.protocol !== undefined && body.protocol !== PROTOCOL && !request.startsWith('version')) {
      return err('protocol_mismatch', `helper protocol ${body.protocol}, app expects ${PROTOCOL}`);
    }
    return body;
  }

  /** Is this public key a listed client's? Asks the host again when the last
   *  list does not have it. If the host can't answer, say yes: notes don't need
   *  the host, and the 1000-note cap bounds the harm. */
  async function isListedKey(key) {
    if ([...keysByName.values()].includes(key)) return true;
    const body = await helper('list');
    if (!body.ok || !Array.isArray(body.data?.clients)) return true;
    keysByName = new Map(body.data.clients.map((c) => [c.name, c.public_key]));
    return [...keysByName.values()].includes(key);
  }

  /**
   * One client change through the helper, for a click in the UI or the expiry timer.
   * `record: false` skips the failure banner and notice (an expiry retry that already
   * reported one); `via` is added to the log line. Returns the helper envelope.
   */
  async function runChange(action, name, { record = true, via = null } = {}) {
    const key = ['remove', 'enable', 'disable'].includes(action) ? keysByName.get(name) : undefined;
    const body = await helper(name ? `${action} ${name}` : action, { mutation: true });
    const result = body.ok ? 'ok' : `error:${body.error?.code}`;
    if (body.ok && key) {
      if (action === 'remove') {
        try {
          // set() reports a damaged notes file by returning a code, not by throwing.
          const problem = notes.set(key, '');
          if (problem) log(`wgmanager: could not remove the note of deleted client ${name}: notes file ${problem}`);
        } catch (e) {
          log(`wgmanager: could not remove the note of deleted client ${name}: ${e.message}`);
        }
      }
      // Enabling, disabling or deleting a client ends its expiry (expiring-clients.md).
      try {
        const problem = expiries.clear(key);
        if (problem) log(`wgmanager: could not clear the expiry of client ${name}: expiries file ${problem}`);
      } catch (e) {
        log(`wgmanager: could not clear the expiry of client ${name}: ${e.message}`);
      }
    }
    log(`wgmanager: action=${action} client=${name ?? '-'} result=${result}${via ? ` via=${via}` : ''}`);
    // Exit 5 and our own timeout leave the outcome uncertain: keep a warning
    // every browser sees until someone acknowledges it.
    if (record && !body.ok && (body.error?.code === 'backend_failed' || body.error?.code === 'timeout')) {
      recordFailure(action, name, body.error);
      void notifier?.failure();
    }
    return body;
  }

  async function mutate(res, action, name) {
    reply(res, await runChange(action, name));
  }

  const expiry = createExpiryRunner({ expiries, call: helper, change: runChange, log, now });

  // --- route handlers -------------------------------------------------------------

  async function handleApi(req, res, url) {
    const method = req.method;
    const ip = clientIp(req);
    let session = currentSession(req);

    // Unsafe methods: same origin, JSON only (forms cannot send it cross-site
    // without a preflight we never allow), and the CSRF token once signed in.
    if (method !== 'GET' && method !== 'HEAD') {
      if (!sameOrigin(req)) return reply(res, err('csrf', 'cross-site request refused'));
    }

    if (url === '/api/session' && method === 'GET') {
      return reply(res, {
        ok: true,
        // sso: the sign-in page's button, shown only once an account is linked.
        data: { authenticated: !!session, passwordSet: admin.isSet(), csrf: session?.csrf ?? null, sso: oidc.enabled && admin.link() ? { label: oidc.label } : null },
      });
    }

    if (url === '/api/setup' && method === 'POST') {
      if (limiter.blocked(ip)) return reply(res, err('rate_limited', 'too many attempts'));
      const body = await readJson(req);
      if (admin.isSet() || settingUp) return reply(res, err('already_set', 'a password is already set'));
      if (!admin.checkSetupCode(body.code)) {
        limiter.fail(ip);
        log(`wgmanager: setup code rejected from ${ip}`);
        return reply(res, err('bad_code', 'wrong setup code'));
      }
      const pwProblem = passwordProblem(body.password);
      if (pwProblem) return reply(res, passwordError(pwProblem));
      settingUp = true; // a second request arriving while this one hashes gets already_set
      try {
        await admin.setPassword(body.password);
      } finally {
        settingUp = false;
      }
      limiter.succeed(ip);
      session = startSession(req, res);
      log('wgmanager: admin password set');
      return reply(res, { ok: true, data: { authenticated: true, csrf: session.csrf } });
    }

    if (url === '/api/session' && method === 'POST') {
      if (limiter.blocked(ip)) return reply(res, err('rate_limited', 'too many attempts'));
      const body = await readJson(req);
      if (!admin.isSet()) return reply(res, err('no_password', 'no password is set; use the setup code'));
      if (!(await admin.check(body.password))) {
        limiter.fail(ip);
        log(`wgmanager: failed sign-in from ${ip}`);
        return reply(res, err('bad_login', 'wrong password'));
      }
      limiter.succeed(ip);
      if (session) sessions.destroy(session.id);
      session = startSession(req, res);
      return reply(res, { ok: true, data: { authenticated: true, csrf: session.csrf } });
    }

    if (url === '/api/sso/signin' && method === 'POST') {
      await readJson(req); // JSON only, like every other change
      if (!oidc.enabled) return reply(res, err('sso_off', 'single sign-on is not set up'));
      if (limiter.blocked(ip)) return reply(res, err('rate_limited', 'too many attempts'));
      if (!admin.link()) return reply(res, err('sso_not_linked', 'no single sign-on account is linked; sign in with the password and link one in Settings'));
      const r = await oidc.start('signin');
      if (!r.ok) return reply(res, err('sso_unavailable', 'the sign-in provider is not reachable'));
      setBindCookie(req, res, r.bind, 600);
      return reply(res, { ok: true, data: { url: r.url } });
    }

    // Everything below needs a session.
    if (!session) return reply(res, err('unauthenticated', 'sign in first'));
    if (method !== 'GET' && method !== 'HEAD' && !csrfMatches(session, req.headers['x-csrf-token'])) {
      return reply(res, err('csrf', 'missing or wrong CSRF token'));
    }

    if (url === '/api/session' && method === 'DELETE') {
      sessions.destroy(session.id);
      setCookie(req, res, '', 0);
      return reply(res, { ok: true, data: { authenticated: false } });
    }

    if (url === '/api/password' && method === 'POST') {
      if (limiter.blocked(ip)) return reply(res, err('rate_limited', 'too many attempts'));
      const body = await readJson(req);
      if (!(await admin.check(body.current))) {
        limiter.fail(ip);
        return reply(res, err('bad_login', 'current password is wrong'));
      }
      const pwProblem = passwordProblem(body.password);
      if (pwProblem) return reply(res, passwordError(pwProblem));
      const rec = await admin.setPassword(body.password, { keepLink: true });
      sessions.keepOnly(session.id, rec.generation);
      log('wgmanager: admin password changed; other sessions signed out');
      return reply(res, { ok: true, data: { changed: true, otherSessionsSignedOut: true } });
    }

    if (url === '/api/settings' && method === 'GET') {
      return reply(res, {
        ok: true,
        data: {
          ssh: { ...cfg.ssh }, publicKey: transport.publicKey(), allowFrom: cfg.allowFrom, bundledHelper, appVersion, update: updates?.get() ?? null, ntfy: ntfySummary(cfg.ntfy, cfg.updateCheck), sso: ssoSummary(), timezone: cfg.timezone,
          // This browser's session: how it signed in and when it ends at the latest (idle limit aside).
          session: { via: session.via, endsAt: session.created + session.limit, limitMs: session.limit, byProvider: session.byProvider, idleMs: cfg.session.idleMs },
        },
      });
    }

    if (url === '/api/sso/link' && method === 'POST') {
      if (!oidc.enabled) return reply(res, err('sso_off', 'single sign-on is not set up'));
      const r = await oidc.start('link', session.id);
      if (!r.ok) return reply(res, err('sso_unavailable', 'the sign-in provider is not reachable'));
      setBindCookie(req, res, r.bind, 600);
      return reply(res, { ok: true, data: { url: r.url } });
    }

    if (url === '/api/sso/link' && method === 'DELETE') {
      if (!admin.link()) return reply(res, { ok: true, data: { linked: false } });
      const rec = admin.removeLink();
      sessions.keepOnly(session.id, rec.generation);
      log('wgmanager: sso: account unlinked; other sessions signed out');
      return reply(res, { ok: true, data: { linked: false, otherSessionsSignedOut: true } });
    }

    if (url === '/api/ntfy/test' && method === 'POST') {
      if (!ntfy?.enabled) return reply(res, err('invalid_request', 'ntfy is not enabled'));
      const r = await ntfy.send(TEXT.test);
      return reply(res, r.ok ? { ok: true, data: { sent: true } } : err('ntfy_failed', r.reason || 'could not send test notification'));
    }

    if (url === '/api/hostkey') {
      if (method === 'GET') return reply(res, { ok: true, data: await transport.hostKeyStatus() });
      if (method === 'POST') {
        const body = await readJson(req);
        if (typeof body.fingerprint !== 'string') return reply(res, err('invalid_request', 'fingerprint required'));
        return reply(res, await transport.pin(body.fingerprint));
      }
      if (method === 'DELETE') {
        transport.forget();
        return reply(res, { ok: true, data: { pinned: null } });
      }
    }

    if (url === '/api/failures' && method === 'GET') return reply(res, { ok: true, data: { failures: failures() } });
    const fm = url.match(/^\/api\/failures\/([A-Za-z0-9_-]{1,32})$/);
    if (fm && method === 'DELETE') {
      store.writeJson('failures.json', failures().filter((f) => f.id !== fm[1]));
      return reply(res, { ok: true, data: { acknowledged: fm[1] } });
    }

    if (url === '/api/version' && method === 'GET') return reply(res, await helper('version'));
    if (url === '/api/clients' && method === 'GET') {
      const body = await helper('list');
      if (body.ok && Array.isArray(body.data?.clients)) {
        keysByName = new Map(body.data.clients.map((c) => [c.name, c.public_key]));
      }
      return reply(res, body);
    }
    if (url === '/api/notes' && method === 'GET') {
      const r = notes.read();
      return reply(res, { ok: true, data: { notes: r.notes, unreadable: !!r.unreadable } });
    }
    if (url === '/api/notes' && method === 'POST') {
      const body = await readJson(req);
      if (!isPublicKey(body.public_key)) return reply(res, err('invalid_request', 'invalid public key'));
      const c = cleanNote(body.note);
      if (c.problem) return reply(res, err('invalid_request', c.problem));
      // A new note needs a client in the list; editing or removing an existing
      // note (including one left behind by a client removed outside the app) does not.
      const cur = notes.read();
      if (!cur.unreadable && c.text && !Object.hasOwn(cur.notes, body.public_key) && !(await isListedKey(body.public_key))) {
        return reply(res, err('invalid_request', 'that client is not in the latest list'));
      }
      const problem = notes.set(body.public_key, c.text);
      if (problem === 'unreadable') return reply(res, err('server_error', 'notes.json is unreadable; see the log'));
      if (problem === 'full') return reply(res, err('invalid_request', 'too many notes'));
      return reply(res, { ok: true, data: { public_key: body.public_key, note: c.text } });
    }
    if (url === '/api/expiries' && method === 'GET') {
      const r = expiries.valid();
      const out = {};
      for (const [k, e] of Object.entries(r.expiries)) out[k] = { date: e.date, at: e.at };
      return reply(res, { ok: true, data: { expiries: out, timezone: cfg.timezone, unreadable: r.unreadable } });
    }
    if (url === '/api/expiries' && method === 'POST') {
      const body = await readJson(req);
      if (!isPublicKey(body.public_key)) return reply(res, err('invalid_request', 'invalid public key'));
      const c = cleanExpiry(body, { timezone: cfg.timezone, now: now() });
      if (c.problem) return reply(res, err('invalid_request', c.problem));
      if (c.clear) {
        const problem = expiries.clear(body.public_key);
        if (problem === 'unreadable') return reply(res, err('server_error', 'expiries.json is unreadable; see the log'));
        return reply(res, { ok: true, data: { public_key: body.public_key, expiry: null } });
      }
      // Only a listed, manageable, enabled client can be given an expiry.
      const l = await helper('list');
      if (!l.ok) return reply(res, l);
      const clients = Array.isArray(l.data?.clients) ? l.data.clients : [];
      keysByName = new Map(clients.map((x) => [x.name, x.public_key]));
      const client = clients.find((x) => x.public_key === body.public_key);
      if (!client) return reply(res, err('invalid_request', 'that client is not in the latest list'));
      if (!client.manageable) return reply(res, err('invalid_request', 'WG Manager cannot manage that client'));
      if (client.enabled === false) return reply(res, err('invalid_request', 'that client is disabled'));
      const problem = expiries.set(body.public_key, c.entry);
      if (problem === 'unreadable') return reply(res, err('server_error', 'expiries.json is unreadable; see the log'));
      if (problem === 'full') return reply(res, err('invalid_request', 'too many expiries'));
      log(`wgmanager: expiry set: client=${client.name} date=${c.entry.date}`);
      return reply(res, { ok: true, data: { public_key: body.public_key, expiry: c.entry } });
    }
    if (url === '/api/clients' && method === 'POST') {
      const body = await readJson(req);
      if (!isSafeName(body.name)) return reply(res, err('invalid_request', 'invalid client name'));
      return mutate(res, 'add', body.name);
    }

    const m = url.match(/^\/api\/clients\/([^/]+)(?:\/(enable|disable|config|qrcode\.svg|download))?$/);
    if (m) {
      let name;
      try {
        name = decodeURIComponent(m[1]);
      } catch {
        name = null;
      }
      if (!isSafeName(name)) return reply(res, err('invalid_request', 'invalid client name'));
      const sub = m[2];
      if (!sub && method === 'DELETE') return mutate(res, 'remove', name);
      if ((sub === 'enable' || sub === 'disable') && method === 'POST') return mutate(res, sub, name);
      if (sub === 'config' && method === 'GET') return reply(res, await helper(`get-config ${name}`));
      if ((sub === 'qrcode.svg' || sub === 'download') && method === 'GET') {
        const body = await helper(`get-config ${name}`);
        if (!body.ok) return reply(res, body);
        noStore(res);
        res.statusCode = 200;
        if (sub === 'download') {
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.setHeader('Content-Disposition', `attachment; filename="${name}.conf"`);
          return res.end(body.data.config);
        }
        const qr = qrcode(0, 'M');
        qr.addData(body.data.config, 'Byte');
        qr.make();
        res.setHeader('Content-Type', 'image/svg+xml');
        return res.end(qr.createSvgTag({ cellSize: 4, margin: 16, scalable: true }));
      }
    }
    return reply(res, err('no_route', 'no such route'));
  }

  // --- single sign-on callback ----------------------------------------------------------
  // The provider sends the browser here. Every outcome is a redirect back into
  // the app with a short ?sso= code the UI explains; the details go to the log.

  function redirect(res, location) {
    noStore(res);
    res.statusCode = 303;
    res.setHeader('Location', location);
    res.end();
  }

  async function handleCallback(req, res) {
    const ip = clientIp(req);
    setBindCookie(req, res, '', 0); // single use
    if (!oidc.enabled) return redirect(res, '/?sso=off');
    if (limiter.blocked(ip)) return redirect(res, '/?sso=rate_limited');
    const params = new URL(req.url, 'http://callback').searchParams;
    const r = await oidc.finish(params, parseCookies(req.headers.cookie)[BIND_COOKIE]);
    if (!r.ok) {
      if (r.mode !== 'link') limiter.fail(ip);
      log(`wgmanager: sso: ${r.mode === 'link' ? 'link' : 'sign-in'} failed from ${ip}: ${r.reason}`);
      return redirect(res, r.mode === 'link' ? '/settings?sso=link_failed' : '/?sso=failed');
    }

    const rec = admin.record();
    if (r.mode === 'link') {
      // The session that pressed Link must still be signed in.
      if (!rec || rec.broken || !sessions.get(r.linkSession, rec.generation, false)) {
        log(`wgmanager: sso: link refused from ${ip}: the session that started it has ended`);
        return redirect(res, '/settings?sso=link_failed');
      }
      admin.setLink(r.iss, r.sub);
      log(`wgmanager: sso: linked an account at ${r.iss}`);
      return redirect(res, '/settings?sso=linked');
    }

    const link = admin.link();
    if (!link || link.iss !== r.iss || link.sub !== r.sub) {
      limiter.fail(ip);
      log(`wgmanager: sso: sign-in refused from ${ip}: that account is not the linked one`);
      return redirect(res, '/?sso=not_linked');
    }
    limiter.succeed(ip);
    // The session ends when the provider's access token would (expires_in), if it said.
    const s = startSession(req, res, { maxMs: r.expiresIn ? r.expiresIn * 1000 : null, via: 'sso' });
    const hours = Math.round((s.limit / 3600000) * 10) / 10;
    log(`wgmanager: sso: signed in from ${ip}; session ends within ${hours} h (${r.expiresIn ? 'provider token lifetime' : 'provider gave no lifetime; normal limit'})`);
    return redirect(res, '/');
  }

  // --- entry point --------------------------------------------------------------------

  async function handle(req, res) {
    securityHeaders(res);
    const url = req.url.split('?')[0];
    try {
      if (url.startsWith('/api/')) return await handleApi(req, res, url);
      if (url === CALLBACK_PATH && req.method === 'GET') return await handleCallback(req, res);
      if ((req.method === 'GET' || req.method === 'HEAD') && (serveUi(ui, req, res) || serveIndex(ui, req, res))) return;
      res.statusCode = 404;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end('Not found');
    } catch (e) {
      if (e && e.status) return sendJson(res, e.status, err('invalid_request', e.message));
      log(`wgmanager: server error on ${req.method} ${url}: ${e?.message}`);
      // Not the helper's `internal`: this one is the app's own fault.
      if (!res.headersSent) sendJson(res, 500, err('server_error', 'wgmanager hit an unexpected error; see its log'));
      else res.end();
    }
  }

  const timer = setInterval(() => {
    sessions.sweep();
    limiter.sweep();
  }, 10 * 60 * 1000);
  timer.unref();

  return { handle, admin, sessions, helper, expiry };
}
