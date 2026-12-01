// Admin password, first-run setup code, sessions, CSRF tokens and rate limits.
//
// Password: scrypt from node:crypto (no native dependency). Parameters follow
// the OWASP Password Storage Cheat Sheet's scrypt table: N=2^16, r=8, p=2
// (64 MiB), listed there as equivalent to N=2^17, r=8, p=1 with half the RAM.
// The hash lives in admin.json in the data volume, never in the environment.
//
// Setup code: while no password exists, a one-time code is kept in
// setup-code (0600) and printed to the container log. Only someone who can
// read the log (that is, who controls the server) can set the first password.

import crypto from 'node:crypto';

// Length rules for the admin password. The minimum counts Unicode code points
// (what a person calls "characters"; an emoji is 1). The maximum counts UTF-8
// bytes, which bounds the hashing work exactly and cannot be gamed with
// multi-byte characters. For ASCII the two are the same.
export const MIN_PASSWORD = 12;
export const MAX_PASSWORD_BYTES = 128;
const SCRYPT = { N: 2 ** 16, r: 8, p: 2, keylen: 32 };
const SCRYPT_MAXMEM = 256 * 1024 * 1024;
// Crockford base32 without I, L, O, U: easy to read off a terminal.
const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

// --- password hashing ---------------------------------------------------------

// One scrypt at a time, so parallel login attempts cannot pile up memory.
let chain = Promise.resolve();
function scrypt(password, salt, params) {
  const run = () =>
    new Promise((resolve, reject) => {
      crypto.scrypt(password, salt, params.keylen, { N: params.N, r: params.r, p: params.p, maxmem: SCRYPT_MAXMEM }, (err, key) =>
        err ? reject(err) : resolve(key),
      );
    });
  const next = chain.then(run, run);
  chain = next.catch(() => {});
  return next;
}

export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, SCRYPT);
  return {
    algorithm: 'scrypt',
    params: { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, keylen: SCRYPT.keylen },
    salt: salt.toString('base64'),
    hash: key.toString('base64'),
  };
}

export async function verifyPassword(password, record) {
  if (!record || record.algorithm !== 'scrypt') return false;
  const expected = Buffer.from(record.hash, 'base64');
  const key = await scrypt(password, Buffer.from(record.salt, 'base64'), record.params);
  return key.length === expected.length && crypto.timingSafeEqual(key, expected);
}

/** 'weak_password' (too short, or not text), 'password_too_long', or null. Checked before any hashing. */
export function passwordProblem(pw) {
  if (typeof pw !== 'string') return 'weak_password';
  if (Buffer.byteLength(pw, 'utf8') > MAX_PASSWORD_BYTES) return 'password_too_long';
  if ([...pw].length < MIN_PASSWORD) return 'weak_password';
  return null;
}

// --- admin record and setup code -------------------------------------------------

export class Admin {
  constructor(store, log = console.log) {
    this.store = store;
    this.log = log;
    this.cache = { mtime: undefined, record: null };
  }

  /** The current admin record, re-read when the file changes (the reset CLI runs in another process). */
  record() {
    const mtime = this.store.mtime('admin.json');
    if (mtime !== this.cache.mtime) {
      let record = null;
      if (mtime !== null) {
        try {
          record = this.store.readJson('admin.json');
          if (!record || typeof record.hash !== 'string' || typeof record.generation !== 'string') throw new Error('incomplete');
          if (record.oidc !== undefined && !validLink(record.oidc)) throw new Error('bad oidc link');
        } catch {
          // Locked rather than open: nobody can sign in until the reset
          // command writes a fresh setup code.
          this.log('wgmanager: admin.json is damaged; sign-in is disabled. Run the reset-password command.');
          record = { broken: true, generation: 'broken' };
        }
      }
      this.cache = { mtime, record };
    }
    return this.cache.record;
  }

  isSet() {
    return this.record() !== null;
  }

  /** Write admin.json and refresh the cache at once. File times tick coarsely (a few
   *  ms on Linux), so a write right after a read could keep the same mtime and the
   *  cache would serve the old record. Changes made by another process (the reset
   *  CLI) are still picked up by mtime. */
  save(rec) {
    this.store.writeJson('admin.json', rec);
    this.cache = { mtime: this.store.mtime('admin.json'), record: rec };
  }

  /** Make sure a setup code exists while no password is set, and print it. */
  announceSetupCode() {
    if (this.isSet()) return null;
    let code = this.store.read('setup-code')?.trim();
    if (!code) {
      code = newSetupCode();
      this.store.write('setup-code', code + '\n');
    }
    this.log(
      [
        '',
        '============================================================',
        ' wgmanager has no admin password yet.',
        ` Setup code: ${code}`,
        ' Open the web UI and enter this code to choose the password.',
        '============================================================',
        '',
      ].join('\n'),
    );
    return code;
  }

  checkSetupCode(given) {
    const stored = this.store.read('setup-code');
    if (!stored || typeof given !== 'string') return false;
    const a = Buffer.from(normalizeCode(stored));
    const b = Buffer.from(normalizeCode(given));
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  /** `keepLink`: a password change keeps the single sign-on link; first setup has none. */
  async setPassword(password, { keepLink = false } = {}) {
    const old = keepLink ? this.record() : null;
    const rec = await hashPassword(password);
    if (old && !old.broken && old.oidc) rec.oidc = old.oidc;
    // Random, not a counter: after a reset and a new setup, sessions from before
    // the reset must not become valid again.
    rec.generation = crypto.randomBytes(12).toString('hex');
    rec.changedAt = new Date().toISOString();
    this.save(rec);
    this.store.remove('setup-code');
    return rec;
  }

  async check(password) {
    const rec = this.record();
    if (!rec || rec.broken || typeof password !== 'string' || Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES) return false;
    return verifyPassword(password, rec);
  }

  /** The linked single sign-on account { iss, sub, linkedAt }, or null. */
  link() {
    const rec = this.record();
    return rec && !rec.broken && rec.oidc ? rec.oidc : null;
  }

  /** Link a provider account. Sessions stay valid: nobody new can sign in until they use it. */
  setLink(iss, sub) {
    const rec = this.record();
    if (!rec || rec.broken) throw new Error('no admin record');
    const oidc = { iss, sub, linkedAt: new Date().toISOString() };
    if (!validLink(oidc)) throw new Error('invalid issuer or subject');
    this.save({ ...rec, oidc });
    return oidc;
  }

  /** Remove the link and start a new generation, so every session ends (app.js keeps the caller's). */
  removeLink() {
    const rec = this.record();
    if (!rec || rec.broken) throw new Error('no admin record');
    const { oidc, ...rest } = rec;
    rest.generation = crypto.randomBytes(12).toString('hex');
    this.save(rest);
    return rest;
  }

  /** Used by the reset CLI: forget the password and issue a new setup code. */
  reset() {
    this.store.remove('admin.json');
    const code = newSetupCode();
    this.store.write('setup-code', code + '\n');
    return code;
  }
}

// OIDC Core: `sub` is at most 255 ASCII characters, unique within its issuer.
function validLink(o) {
  return !!o && typeof o.iss === 'string' && o.iss.length <= 2048 && typeof o.sub === 'string' && /^[\x20-\x7e]{1,255}$/.test(o.sub);
}

export function newSetupCode() {
  const bytes = crypto.randomBytes(12);
  let s = '';
  for (const b of bytes) s += CODE_ALPHABET[b & 31];
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}`; // 60 bits
}

function normalizeCode(c) {
  return c
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
}

// --- sessions ----------------------------------------------------------------------

export class Sessions {
  constructor({ idleMs, absoluteMs }, now = () => Date.now()) {
    this.idleMs = idleMs;
    this.absoluteMs = absoluteMs;
    this.now = now;
    this.map = new Map();
  }

  /** `via`: 'password' or 'sso'. `maxMs` shortens this session's absolute limit
   *  (single sign-on: the provider's token lifetime); `byProvider` records that it did. */
  create(generation, { maxMs = null, via = 'password' } = {}) {
    const id = crypto.randomBytes(32).toString('base64url');
    const t = this.now();
    const byProvider = !!(maxMs && maxMs > 0 && maxMs < this.absoluteMs);
    const limit = byProvider ? maxMs : this.absoluteMs;
    const s = { id, created: t, seen: t, csrf: crypto.randomBytes(32).toString('base64url'), generation, limit, via, byProvider };
    this.map.set(id, s);
    return s;
  }

  /** Returns the live session for an id, or null. `touch` (default) counts the request as use. */
  get(id, generation, touch = true) {
    if (!id) return null;
    const s = this.map.get(id);
    if (!s) return null;
    const t = this.now();
    if (t - s.seen > this.idleMs || t - s.created > s.limit || s.generation !== generation) {
      this.map.delete(id);
      return null;
    }
    if (touch) s.seen = t;
    return s;
  }

  destroy(id) {
    this.map.delete(id);
  }

  /** After a password change: keep only the session that made the change. */
  keepOnly(id, generation) {
    for (const key of this.map.keys()) if (key !== id) this.map.delete(key);
    const s = this.map.get(id);
    if (s) s.generation = generation;
  }

  sweep() {
    const t = this.now();
    for (const [id, s] of this.map) {
      if (t - s.seen > this.idleMs || t - s.created > s.limit) this.map.delete(id);
    }
  }
}

export function csrfMatches(session, header) {
  if (!session || typeof header !== 'string') return false;
  const a = Buffer.from(session.csrf);
  const b = Buffer.from(header);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// --- rate limiting -------------------------------------------------------------------

/** Counts failed attempts per client address and overall, in a sliding window. */
export class FailureLimiter {
  // perIp stops guessing from one machine; the global cap is high so that
  // someone else on the network cannot keep the admin locked out for long.
  constructor({ perIp = 5, global = 100, windowMs = 15 * 60 * 1000 } = {}, now = () => Date.now()) {
    Object.assign(this, { perIp, global, windowMs, now });
    this.byIp = new Map();
    this.all = [];
  }

  prune(list) {
    const cutoff = this.now() - this.windowMs;
    while (list.length && list[0] < cutoff) list.shift();
    return list;
  }

  blocked(ip) {
    const mine = this.prune(this.byIp.get(ip) ?? []);
    return mine.length >= this.perIp || this.prune(this.all).length >= this.global;
  }

  fail(ip) {
    const t = this.now();
    const mine = this.byIp.get(ip) ?? [];
    mine.push(t);
    this.byIp.set(ip, mine);
    this.all.push(t);
  }

  succeed(ip) {
    this.byIp.delete(ip);
  }

  sweep() {
    for (const [ip, list] of this.byIp) if (!this.prune(list).length) this.byIp.delete(ip);
    this.prune(this.all);
  }
}
