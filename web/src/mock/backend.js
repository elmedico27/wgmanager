// In-browser stand-in for the backend (preview, demo and `npm run dev` only).
// It mirrors the HTTP API the real backend exposes (see src/lib/api.js),
// passing helper envelopes through unchanged, and adds the app-level states the
// backend owns: login, first run (helper unreachable), SSH timeout.

import { run, scenarios as helperScenarios, snapshot, restore, publicKeyOf, HELPER_VERSION } from './helper.js';
import qrcode from 'qrcode-generator';
import { passwordCode } from '../lib/format.js';
import { ymd, endOfDay, parseYmd } from '../lib/expiry.js';

// As in the real backend: UTF-8, not the library's 8-bit truncation.
qrcode.stringToBytes = (s) => Array.from(new TextEncoder().encode(s));

export const appScenarios = {
  firstRun: false,    // app key not yet installed on the host: SSH is refused
                      // (the preview also clears the host-key pin when this is turned on)
  sshTimeout: false,  // next mutation hits the 60 s SSH timeout (outcome unknown)
  noPassword: false,  // fresh install: no admin password yet, setup code in the log
  hostKeyPinned: true,    // server's SSH host key confirmed by the admin
  hostKeyChanged: false,  // the server now presents a different host key than the pinned one
  serverOffline: false,   // SSH to the host fails (server down, rebooting)
  sessionExpired: false,  // next request finds the session gone
  updateAvailable: false, // a newer release exists (settings.update)
  ntfyEnabled: false,     // ntfy notifications configured (settings.ntfy)
  ssoConfigured: false,   // OIDC_* set (settings.sso)
  ssoLinked: false,       // an account is linked, so the sign-in page offers it
};

// Unacknowledged failure warnings, as the backend keeps them in failures.json.
let failures = [];

// Client notes by public key, as the backend keeps them in notes.json. Two
// examples so the preview and the demo show the note icon.
const NOTE_MAX = 500;
let notes = {};
for (const [name, text] of [
  ['Dave_Router', 'Travel router. Stays enabled while we are on the road.'],
  ['Frank_Desktop', 'Disabled while the desktop is in for repair.\nEnable again when it is back.'],
]) {
  const key = publicKeyOf(name);
  if (key) notes[key] = text;
}

// Client expiries by public key, as the backend keeps them in expiries.json. The
// mock has no TZ (like a server without it), so the browser's end of day is used.
// Two examples, counted from today: one inside the amber "soon" window, one not.
let expiries = {};
for (const [name, days] of [['Carol_Laptop', 2], ['Erin_Phone', 20]]) {
  const key = publicKeyOf(name);
  const now = new Date();
  const date = ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() + days));
  if (key) expiries[key] = { date, at: endOfDay(date) };
}

// Fake ED25519 host-key fingerprints in OpenSSH's SHA256 format.
const OFFERED_FP = 'SHA256:q3Vt8mK2pXw7LhN4bRz9cYdF1sJ6uE0aTgW5oQiHnBk';
const OTHER_FP = 'SHA256:Zr1xY7cQ0vM3nB8kL5tW2pD9fH4sJ6gA1eU7iO3yRmT';
let pinned = { fingerprint: OFFERED_FP, type: 'ED25519', at: Date.now() - 86400000 * 3 };

// The real setup code is random and printed to the container log on start.
export const PREVIEW_SETUP_CODE = 'K7QM-4XTD-92PW';

export const scenarios = helperScenarios;

let authenticated = false;
const sessionStart = Date.now();
const PREVIEW_PASSWORD_HINT = 'any password works in the preview';

const settings = {
  ssh: { host: '172.29.88.1', port: 22, user: 'wgweb' },
  publicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIK7x2mQ9vR4tYw8pL3nHc6fJ1sB0aEdZuXgVqTyWiMoN wgmanager@container',
  allowFrom: ['127.0.0.1', '::1', '172.29.88.0/29'],
  // The helper this image would ship; the mock helper reports an older one when
  // the "Helper out of date" preview switch is on.
  bundledHelper: HELPER_VERSION,
  appVersion: 'demo', // a real image states its git tag (server/src/bundled.js)
  ntfy: { enabled: false },
  timezone: null, // no TZ: an expiry ends at midnight in the browser's zone
};

const appError = (code, message) => ({ ok: false, error: { code, message } });

// Demo build (`npm run build:demo`): keep the sign-in, clients and host-key
// state across a refresh. sessionStorage belongs to one browser tab and is
// cleared when the tab closes, so each new visit starts from the same data and
// no visitor sees another's changes. Dev and the design preview stay in memory.
const DEMO_KEY = 'wgm-demo';

function loadDemo() {
  try {
    const s = JSON.parse(sessionStorage.getItem(DEMO_KEY) || 'null');
    if (!s) return;
    restore(s.helper);
    authenticated = s.authenticated === true;
    appScenarios.hostKeyPinned = s.hostKeyPinned !== false;
    if (s.pinned) pinned = s.pinned;
    if (s.notes && typeof s.notes === 'object') notes = s.notes;
    if (s.expiries && typeof s.expiries === 'object') expiries = s.expiries;
  } catch {
    // storage blocked or unreadable: start clean
  }
}

function saveDemo() {
  try {
    sessionStorage.setItem(
      DEMO_KEY,
      JSON.stringify({ helper: snapshot(), authenticated, hostKeyPinned: appScenarios.hostKeyPinned, pinned, notes, expiries }),
    );
  } catch {
    // storage blocked or full: the demo still works, it just forgets on refresh
  }
}

if (__DEMO__) loadDemo();

async function helper(request) {
  // Order matters: the host key is checked before the app's key is offered.
  if (appScenarios.hostKeyChanged) return appError('hostkey_changed', 'the server presented a different host key');
  if (appScenarios.serverOffline) {
    await new Promise((r) => setTimeout(r, 1500));
    return appError('unreachable', 'the server did not answer on the SSH port');
  }
  if (!appScenarios.hostKeyPinned) return appError('hostkey_unconfirmed', 'confirm the server identity first');
  if (appScenarios.firstRun) return appError('key_refused', "the server refused the app's key");
  const { body } = await run(request);
  return body;
}

export async function handle(method, path, body) {
  const r = await route(method, path, body);
  if (__DEMO__) saveDemo();
  return r;
}

async function route(method, path, body) {
  const m = path.match(/^\/api\/clients\/([^/]+)(?:\/(enable|disable|config))?$/);

  if (path === '/api/setup' && method === 'POST') {
    if (!appScenarios.noPassword) return appError('already_set', 'a password is already set');
    if (body?.code?.trim().toUpperCase() !== PREVIEW_SETUP_CODE) return appError('bad_code', 'wrong setup code');
    { const c = passwordCode(body?.password); if (c) return appError(c, c === 'password_too_long' ? 'too long' : 'too short'); }
    appScenarios.noPassword = false;
    authenticated = true;
    return { ok: true, data: { authenticated } };
  }

  if (path === '/api/session') {
    if (method === 'GET') {
      return { ok: true, data: { authenticated: authenticated && !appScenarios.noPassword, passwordSet: !appScenarios.noPassword, hint: PREVIEW_PASSWORD_HINT, sso: appScenarios.ssoConfigured && appScenarios.ssoLinked ? { label: 'SSO' } : null } };
    }
    if (method === 'POST') {
      if (appScenarios.noPassword) return appError('no_password', 'no password is set; use the setup code');
      if (!body?.password) return appError('bad_login', 'wrong password');
      authenticated = true;
      appScenarios.sessionExpired = false;
      return { ok: true, data: { authenticated } };
    }
    if (method === 'DELETE') {
      authenticated = false;
      return { ok: true, data: { authenticated } };
    }
  }
  // The real server sends the browser to the provider and back; the mock signs in at once.
  if (path === '/api/sso/signin' && method === 'POST') {
    if (!appScenarios.ssoConfigured) return appError('sso_off', 'single sign-on is not set up');
    if (!appScenarios.ssoLinked) return appError('sso_not_linked', 'no account is linked');
    authenticated = true;
    appScenarios.sessionExpired = false;
    return { ok: true, data: { url: null } };
  }
  if (appScenarios.sessionExpired) authenticated = false;
  if (!authenticated) return appError('unauthenticated', 'sign in first');
  if (path === '/api/sso/link') {
    if (!appScenarios.ssoConfigured) return appError('sso_off', 'single sign-on is not set up');
    appScenarios.ssoLinked = method === 'POST';
    return { ok: true, data: method === 'POST' ? { url: null } : { linked: false, otherSessionsSignedOut: true } };
  }

  if (path === '/api/settings') {
    // The preview switch shows a made-up newer release.
    return {
      ok: true,
      data: {
        ...settings,
        update: appScenarios.updateAvailable ? { latest: '9.9.9' } : null,
        // This browser's session, as the server reports it (signed in with SSO when it is linked).
        session: appScenarios.ssoLinked
          ? { via: 'sso', endsAt: sessionStart + 4 * 3600000, limitMs: 4 * 3600000, byProvider: true, idleMs: 6 * 3600000 }
          : { via: 'password', endsAt: sessionStart + 7 * 86400000, limitMs: 7 * 86400000, byProvider: false, idleMs: 6 * 3600000 },
        ntfy: appScenarios.ntfyEnabled
          ? { enabled: true, url: 'https://ntfy.example.com', topic: 'wgmanager', secure: true, auth: { type: 'token' }, on: { errors: true, updates: true }, updateCheck: false }
          : { enabled: false },
        sso: appScenarios.ssoConfigured
          ? { enabled: true, label: 'SSO', issuer: 'https://auth.example.com', redirectUri: 'https://wgmanager.example.com/auth/oidc/callback', maxAge: 0, linked: appScenarios.ssoLinked ? { iss: 'https://auth.example.com', linkedAt: '2026-11-30T21:00:00.000Z' } : null }
          : { enabled: false },
      },
    };
  }
  if (path === '/api/ntfy/test' && method === 'POST') {
    return appScenarios.ntfyEnabled ? { ok: true, data: { sent: true } } : appError('invalid_request', 'ntfy is not enabled');
  }
  if (path === '/api/hostkey') {
    const offered = appScenarios.hostKeyChanged ? OTHER_FP : OFFERED_FP;
    if (method === 'GET') {
      return { ok: true, data: { pinned: appScenarios.hostKeyPinned ? pinned : null, offered: { fingerprint: offered, type: 'ED25519' } } };
    }
    if (method === 'POST') {
      if (body?.fingerprint !== offered) return appError('hostkey_mismatch', 'the server key changed while confirming');
      pinned = { fingerprint: offered, type: 'ED25519', at: Date.now() };
      appScenarios.hostKeyPinned = true;
      appScenarios.hostKeyChanged = false;
      appScenarios.firstRun = false; // preview only: assume the install command was run
      return { ok: true, data: { pinned } };
    }
    if (method === 'DELETE') {
      appScenarios.hostKeyPinned = false;
      return { ok: true, data: { pinned: null } };
    }
  }
  if (path === '/api/password' && method === 'POST') {
    // Preview: any non-empty current password is accepted.
    if (!body?.current) return appError('bad_login', 'current password is wrong');
    { const c = passwordCode(body?.password); if (c) return appError(c, c === 'password_too_long' ? 'too long' : 'too short'); }
    return { ok: true, data: { changed: true, otherSessionsSignedOut: true } };
  }
  if (path === '/api/failures' && method === 'GET') return { ok: true, data: { failures } };
  const fm = path.match(/^\/api\/failures\/(.+)$/);
  if (fm && method === 'DELETE') {
    failures = failures.filter((f) => f.id !== decodeURIComponent(fm[1]));
    return { ok: true, data: { acknowledged: fm[1] } };
  }
  if (path === '/api/notes' && method === 'GET') return { ok: true, data: { notes, unreadable: false } };
  if (path === '/api/notes' && method === 'POST') {
    if (typeof body?.public_key !== 'string' || typeof body?.note !== 'string') return appError('invalid_request', 'invalid note');
    const text = body.note.replace(/\r\n?/g, '\n').trim();
    if (text.length > NOTE_MAX) return appError('invalid_request', `note is longer than ${NOTE_MAX} characters`);
    notes = { ...notes };
    if (text) notes[body.public_key] = text;
    else delete notes[body.public_key];
    return { ok: true, data: { public_key: body.public_key, note: text } };
  }
  if (path === '/api/expiries' && method === 'GET') return { ok: true, data: { expiries, timezone: null, unreadable: false } };
  if (path === '/api/expiries' && method === 'POST') {
    const key = body?.public_key;
    if (body?.date === null) {
      expiries = { ...expiries };
      delete expiries[key];
      return { ok: true, data: { public_key: key, expiry: null } };
    }
    if (!parseYmd(body?.date) || !Number.isSafeInteger(body?.at)) return appError('invalid_request', 'date must be a calendar date (YYYY-MM-DD)');
    if (body.at <= Date.now()) return appError('invalid_request', 'that date has already passed');
    const l = await helper('list');
    if (!l.ok) return l;
    const c = l.data.clients.find((x) => x.public_key === key);
    if (!c) return appError('invalid_request', 'that client is not in the latest list');
    if (!c.manageable) return appError('invalid_request', 'WG Manager cannot manage that client');
    if (c.enabled === false) return appError('invalid_request', 'that client is disabled');
    expiries = { ...expiries, [key]: { date: body.date, at: body.at } };
    return { ok: true, data: { public_key: key, expiry: expiries[key] } };
  }
  if (path === '/api/version') return helper('version');
  if (path === '/api/clients' && method === 'GET') {
    // The real server's timer runs once a minute; the mock fires due expiries when listing.
    const due = Object.entries(expiries).filter(([, e]) => e.at <= Date.now());
    if (due.length) {
      const l = await helper('list');
      for (const [key] of due) {
        const c = l.ok && l.data.clients.find((x) => x.public_key === key);
        if (!c) continue;
        if (c.enabled === false || (await helper(`disable ${c.name}`)).ok) {
          expiries = { ...expiries };
          delete expiries[key];
        }
      }
    }
    return helper('list');
  }
  if (path === '/api/clients' && method === 'POST') return mutation(`add ${body.name}`);

  if (m) {
    const name = decodeURIComponent(m[1]);
    if (method === 'DELETE' && !m[2]) {
      // Like the backend: a delete made in the app takes the client's note with it.
      const key = publicKeyOf(name);
      const r = await mutation(`remove ${name}`);
      if (r.ok && key && key in notes) {
        notes = { ...notes };
        delete notes[key];
      }
      if (r.ok) clearExpiry(key);
      return r;
    }
    if (method === 'POST' && (m[2] === 'enable' || m[2] === 'disable')) {
      // Like the backend: enabling or disabling in the app ends the client's expiry.
      const r = await mutation(`${m[2]} ${name}`);
      if (r.ok) clearExpiry(publicKeyOf(name));
      return r;
    }
    if (method === 'GET' && m[2] === 'config') return helper(`get-config ${name}`);
  }
  return appError('not_found', 'no such route');
}

function clearExpiry(key) {
  if (!key || !(key in expiries)) return;
  expiries = { ...expiries };
  delete expiries[key];
}

async function mutation(request) {
  let body;
  if (appScenarios.sshTimeout && !appScenarios.firstRun) {
    appScenarios.sshTimeout = false;
    // The real helper may still finish; the app never retries.
    run(request);
    await new Promise((r) => setTimeout(r, 2500));
    body = appError('timeout', 'no answer from the host within 60 seconds');
  } else {
    body = await helper(request);
  }
  // Like the backend: exit 5 and timeouts become warnings every browser sees.
  if (!body.ok && (body.error.code === 'backend_failed' || body.error.code === 'timeout')) {
    const [action, client] = request.split(' ');
    failures = [...failures, { id: `f${Date.now()}`, action, client, at: Date.now(), error: body.error }];
  }
  return body;
}

/** QR for a client config, rendered as SVG. The real backend serves
 *  /api/clients/:name/qrcode.svg; here we build an object URL. */
export async function download(name) {
  const res = await helper(`get-config ${name}`);
  if (!res.ok) return res;
  return { ok: true, blob: new Blob([res.data.config], { type: 'text/plain' }) };
}

export async function qr(name) {
  const res = await helper(`get-config ${name}`);
  if (!res.ok) return res;
  // Same library and settings as the real backend.
  const qr = qrcode(0, 'M');
  qr.addData(res.data.config, 'Byte');
  qr.make();
  const svg = qr.createSvgTag({ cellSize: 4, margin: 16, scalable: true });
  return { ok: true, url: URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' })) };
}
