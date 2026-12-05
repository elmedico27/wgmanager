// Expiring clients: a client is disabled at the end of a chosen day (expiring-clients.md
// in the project docs). PiVPN has no expiry, so the app keeps it in its data volume
// (`expiries.json`), keyed by the client's public key like notes.js, and a timer here
// disables the client through the same path as the panel's Disable button.
//
// File shape: {"expiries": {"<public key>": {"date": "2026-12-15", "at": <ms>, "warned": true?}}}
//   date    the day the user picked (shown in the UI as is, never converted)
//   at      when it fires: 00:00 the next day, in TZ when set, else in the browser's zone
//   warned  an uncertain failure was already reported for this expiry; later
//           retries stay quiet until the client is confirmed disabled
// An expiry is cleared when it fires, and when the client is enabled, disabled or
// deleted in the app. Expiries of clients removed outside the app stay, harmlessly:
// PiVPN never reuses a key, so they can never fire.

import { isPublicKey } from './notes.js';

export const EXPIRIES_MAX = 1000;
export const CHECK_INTERVAL_MS = 60_000;
const FIRST_CHECK_DELAY_MS = 15_000;
const FILE = 'expiries.json';
const HOUR = 3600_000;
// Helper answers whose outcome is uncertain: the same ones that keep a failure banner (app.js).
const UNCERTAIN = new Set(['backend_failed', 'timeout']);

/** "YYYY-MM-DD" -> {y, m, d} for a real calendar date (year 2000 or later), else null. */
export function parseDate(s) {
  const m = typeof s === 'string' && /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < 2000) return null;
  const t = new Date(Date.UTC(y, mo - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return null;
  return { y, m: mo, d };
}

// The wall-clock time in `zone` at instant `t`, read back as if it were UTC.
function wallAsUtc(t, zone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(new Date(t));
  const v = Object.fromEntries(parts.map((p) => [p.type, Number(p.value)]));
  return Date.UTC(v.year, v.month - 1, v.day, v.hour, v.minute, v.second);
}

/** The instant 00:00 starts the day after `date` in IANA zone `zone` (end of the chosen day). */
export function endOfDay(date, zone) {
  const target = Date.UTC(date.y, date.m - 1, date.d + 1); // that midnight, as if in UTC
  let t = target - (wallAsUtc(target, zone) - target);
  t = target - (wallAsUtc(t, zone) - t); // second pass: the offset may differ at t (daylight saving)
  return t;
}

/**
 * Check an expiry sent by the UI. `at` is the browser's own end of the day (ms);
 * with a server time zone it is replaced by the server's.
 * Returns {clear: true}, {entry: {date, at}} or {problem}.
 */
export function cleanExpiry(body, { timezone, now }) {
  if (body?.date === null) return { clear: true };
  const date = parseDate(body?.date);
  if (!date) return { problem: 'date must be a calendar date (YYYY-MM-DD)' };
  let at;
  if (timezone) {
    at = endOfDay(date, timezone);
  } else {
    at = body?.at;
    if (!Number.isSafeInteger(at)) return { problem: 'at must be a time in milliseconds' };
    // Midnight after `date` somewhere on Earth: UTC offsets run from -12 to +14 hours.
    const utcMidnight = Date.UTC(date.y, date.m - 1, date.d + 1);
    if (at < utcMidnight - 14 * HOUR || at > utcMidnight + 12 * HOUR) return { problem: 'at does not match the date' };
  }
  if (at <= now) return { problem: 'that date has already passed' };
  return { entry: { date: body.date, at } };
}

export class Expiries {
  constructor(store, log) {
    this.store = store;
    this.log = log;
    this.warnedUnreadable = false; // the UI polls; say it once
  }

  /** {expiries} or {unreadable: true}. A damaged file is never overwritten. */
  read() {
    try {
      const v = this.store.readJson(FILE);
      if (v === null) return { expiries: {} };
      if (!v || typeof v.expiries !== 'object' || v.expiries === null || Array.isArray(v.expiries)) throw new Error('bad shape');
      this.warnedUnreadable = false;
      return { expiries: v.expiries };
    } catch {
      if (!this.warnedUnreadable) this.log('wgmanager: expiries.json is unreadable; expiries do not run and cannot be changed until it is fixed or removed');
      this.warnedUnreadable = true;
      return { unreadable: true, expiries: {} };
    }
  }

  /** Entries the timer and the UI can use (anything malformed is skipped). */
  valid() {
    const r = this.read();
    const out = {};
    for (const [key, e] of Object.entries(r.expiries)) {
      if (isPublicKey(key) && e && parseDate(e.date) && Number.isSafeInteger(e.at)) out[key] = { date: e.date, at: e.at, warned: e.warned === true };
    }
    return { unreadable: !!r.unreadable, expiries: out };
  }

  #write(fn) {
    const cur = this.read();
    if (cur.unreadable) return 'unreadable';
    const next = { ...cur.expiries };
    const problem = fn(next);
    if (problem) return problem;
    this.store.writeJson(FILE, { expiries: next });
    return null;
  }

  /** Set one expiry (a new date also resets `warned`). Returns an error code or null. */
  set(key, entry) {
    return this.#write((e) => {
      if (!Object.hasOwn(e, key) && Object.keys(e).length >= EXPIRIES_MAX) return 'full';
      e[key] = { date: entry.date, at: entry.at };
      return null;
    });
  }

  /** Remove one expiry, if there is one. Returns an error code or null. */
  clear(key) {
    if (!key || !Object.hasOwn(this.read().expiries, key)) return null;
    return this.#write((e) => {
      delete e[key];
      return null;
    });
  }

  markWarned(key) {
    return this.#write((e) => {
      if (Object.hasOwn(e, key)) e[key] = { ...e[key], warned: true };
      return null;
    });
  }
}

/**
 * The timer. Each check: nothing due, no host call. Otherwise one `list`, then for each
 * due expiry of a listed client: already disabled -> cleared; else `disable` through
 * `change` (app.js), which logs it and, when asked to, keeps the failure banner and
 * tells ntfy. Anything not confirmed is tried again on the next check.
 *
 * @param call    one helper request (app.helper)
 * @param change  runs a client change like the UI does: (action, name, {record, via}) -> helper envelope
 */
export function createExpiryRunner({ expiries, call, change, log = () => {}, now = () => Date.now(), intervalMs = CHECK_INTERVAL_MS, firstDelayMs = FIRST_CHECK_DELAY_MS }) {
  let running = false;
  let timer = null;
  let first = null;

  async function check() {
    if (running) return;
    running = true;
    try {
      const t = now();
      const due = Object.entries(expiries.valid().expiries).filter(([, e]) => e.at <= t);
      if (!due.length) return;
      const l = await call('list');
      // A host problem: the web UI and the ntfy monitor already report it; try again later.
      if (!l?.ok || !Array.isArray(l.data?.clients)) return;
      for (const [key, e] of due) {
        const c = l.data.clients.find((x) => x.public_key === key);
        if (!c || !c.manageable) continue;
        if (c.enabled === false) {
          expiries.clear(key);
          log(`wgmanager: expiry: client=${c.name} is already disabled; expiry cleared`);
          continue;
        }
        const r = await change('disable', c.name, { record: !e.warned, via: 'expiry' });
        if (r?.ok) expiries.clear(key);
        else if (UNCERTAIN.has(r?.error?.code) && !e.warned) expiries.markWarned(key);
      }
    } catch (err) {
      log(`wgmanager: expiry: check failed (${err?.message ?? 'error'})`);
    } finally {
      running = false;
    }
  }

  return {
    check,
    start() {
      first = setTimeout(() => {
        void check();
        timer = setInterval(() => void check(), intervalMs);
        timer.unref?.();
      }, firstDelayMs);
      first.unref?.();
    },
    stop() {
      clearTimeout(first);
      clearInterval(timer);
    },
  };
}
