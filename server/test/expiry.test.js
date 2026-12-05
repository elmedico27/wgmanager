import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { Store } from '../src/store.js';
import { MockTransport } from '../src/transport.js';
import { createApp } from '../src/app.js';
import { parseDate, endOfDay, cleanExpiry, Expiries, createExpiryRunner, EXPIRIES_MAX } from '../src/expiry.js';

const mock = await import('../../web/src/mock/helper.js');
const KEY_A = 'A'.repeat(43) + '=';
const KEY_B = 'B'.repeat(43) + '=';
const iso = (t) => new Date(t).toISOString();

function tmpStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wgm-exp-'));
  const store = new Store(path.join(dir, 'data'));
  store.init();
  return store;
}

// --- dates ----------------------------------------------------------------------------

test('parseDate: real calendar dates only', () => {
  assert.deepEqual(parseDate('2026-12-15'), { y: 2026, m: 12, d: 15 });
  assert.deepEqual(parseDate('2028-02-29'), { y: 2028, m: 2, d: 29 });
  for (const bad of ['2026-02-29', '2026-13-01', '2026-12-32', '2026-1-5', '0099-01-01', '1999-12-31', '2026-12-15T00:00', 20261215, null, undefined]) {
    assert.equal(parseDate(bad), null, String(bad));
  }
});

test('endOfDay: midnight after the chosen day, across daylight saving and odd offsets', () => {
  assert.equal(iso(endOfDay(parseDate('2026-12-15'), 'America/Chicago')), '2026-12-16T06:00:00.000Z');
  // US daylight saving starts 2026-03-08 and ends 2026-11-01
  assert.equal(iso(endOfDay(parseDate('2026-03-07'), 'America/Chicago')), '2026-03-08T06:00:00.000Z');
  assert.equal(iso(endOfDay(parseDate('2026-03-08'), 'America/Chicago')), '2026-03-09T05:00:00.000Z');
  assert.equal(iso(endOfDay(parseDate('2026-10-31'), 'America/Chicago')), '2026-11-01T05:00:00.000Z');
  assert.equal(iso(endOfDay(parseDate('2026-11-01'), 'America/Chicago')), '2026-11-02T06:00:00.000Z');
  assert.equal(iso(endOfDay(parseDate('2026-12-15'), 'Asia/Kolkata')), '2026-12-15T18:30:00.000Z');
  assert.equal(iso(endOfDay(parseDate('2026-12-31'), 'UTC')), '2027-01-01T00:00:00.000Z');
});

test('cleanExpiry: TZ decides when set; otherwise the browser time, if it fits the date', () => {
  const now = Date.parse('2026-12-04T12:00:00Z');
  const browser = Date.parse('2026-12-16T08:00:00Z'); // Pacific midnight
  assert.deepEqual(cleanExpiry({ date: '2026-12-15', at: browser }, { timezone: 'America/Chicago', now }), { entry: { date: '2026-12-15', at: Date.parse('2026-12-16T06:00:00Z') } });
  assert.deepEqual(cleanExpiry({ date: '2026-12-15', at: browser }, { timezone: null, now }), { entry: { date: '2026-12-15', at: browser } });
  // with TZ the browser time is not needed at all
  assert.ok(cleanExpiry({ date: '2026-12-15' }, { timezone: 'America/Chicago', now }).entry);
  assert.match(cleanExpiry({ date: '2026-12-15' }, { timezone: null, now }).problem, /milliseconds/);
  // the browser time must be a midnight after that date somewhere (UTC-12 to UTC+14)
  assert.ok(cleanExpiry({ date: '2026-12-15', at: Date.parse('2026-12-15T10:00:00Z') }, { timezone: null, now }).entry); // UTC+14
  assert.ok(cleanExpiry({ date: '2026-12-15', at: Date.parse('2026-12-16T12:00:00Z') }, { timezone: null, now }).entry); // UTC-12
  assert.match(cleanExpiry({ date: '2026-12-15', at: Date.parse('2026-12-15T09:59:00Z') }, { timezone: null, now }).problem, /match/);
  assert.match(cleanExpiry({ date: '2026-12-15', at: Date.parse('2026-12-20T00:00:00Z') }, { timezone: null, now }).problem, /match/);
  assert.match(cleanExpiry({ date: '2026-12-15', at: 1.5 }, { timezone: null, now }).problem, /milliseconds/);
  // today is allowed (ends tonight), yesterday is not
  assert.ok(cleanExpiry({ date: '2026-12-04' }, { timezone: 'America/Chicago', now }).entry);
  assert.match(cleanExpiry({ date: '2026-12-03' }, { timezone: 'America/Chicago', now }).problem, /passed/);
  assert.match(cleanExpiry({ date: '2026-12-99' }, { timezone: 'America/Chicago', now }).problem, /calendar/);
  assert.deepEqual(cleanExpiry({ date: null }, { timezone: null, now }), { clear: true });
  assert.match(cleanExpiry({}, { timezone: null, now }).problem, /calendar/);
});

test('config: TZ must be a known zone; unset means the browser decides', () => {
  assert.equal(loadConfig({}).timezone, null);
  assert.equal(loadConfig({ TZ: '' }).timezone, null);
  assert.equal(loadConfig({ TZ: 'America/Chicago' }).timezone, 'America/Chicago');
  assert.throws(() => loadConfig({ TZ: 'Mars/Base' }), /TZ is not a known time zone/);
  assert.throws(() => loadConfig({ TZ: ':America/Chicago' }), /TZ/);
});

// --- storage --------------------------------------------------------------------------

test('Expiries: set, clear, warned; private file; a damaged file is left alone and logged once', () => {
  const store = tmpStore();
  const logs = [];
  const ex = new Expiries(store, (l) => logs.push(l));
  assert.equal(ex.set(KEY_A, { date: '2026-12-15', at: 1 }), null);
  assert.equal(fs.statSync(store.p('expiries.json')).mode & 0o777, 0o600);
  assert.equal(ex.markWarned(KEY_A), null);
  assert.equal(ex.valid().expiries[KEY_A].warned, true);
  ex.set(KEY_A, { date: '2026-12-20', at: 2 }); // a new date starts over
  assert.deepEqual(ex.valid().expiries[KEY_A], { date: '2026-12-20', at: 2, warned: false });
  assert.equal(ex.clear(KEY_B), null);
  assert.equal(ex.clear(KEY_A), null);
  assert.deepEqual(ex.read().expiries, {});
  // malformed entries are skipped, not trusted
  store.writeJson('expiries.json', { expiries: { [KEY_A]: { date: 'soon', at: 1 }, nope: { date: '2026-12-15', at: 1 }, [KEY_B]: { date: '2026-12-15', at: 5 } } });
  assert.deepEqual(Object.keys(ex.valid().expiries), [KEY_B]);
  store.write('expiries.json', '{oops');
  assert.equal(ex.read().unreadable, true);
  assert.equal(ex.read().unreadable, true);
  assert.equal(ex.set(KEY_A, { date: '2026-12-15', at: 1 }), 'unreadable');
  assert.equal(store.read('expiries.json'), '{oops');
  assert.equal(logs.filter((l) => /expiries\.json is unreadable/.test(l)).length, 1);
});

test('Expiries: capped', () => {
  const store = tmpStore();
  const many = {};
  for (let i = 0; i < EXPIRIES_MAX; i++) many[String(i).padStart(43, 'x') + '='] = { date: '2026-12-15', at: 1 };
  store.writeJson('expiries.json', { expiries: many });
  const ex = new Expiries(store, () => {});
  assert.equal(ex.set(KEY_A, { date: '2026-12-15', at: 1 }), 'full');
  assert.equal(ex.set(Object.keys(many)[0], { date: '2026-12-16', at: 2 }), null); // changing one still works
});

// --- the timer, with stub helper calls -------------------------------------------------

function runner({ clients, results = [], listOk = true, now = 1000 }) {
  const store = tmpStore();
  const ex = new Expiries(store, () => {});
  const calls = [];
  const changes = [];
  const logs = [];
  const r = createExpiryRunner({
    expiries: ex,
    call: async (req) => {
      calls.push(req);
      return listOk ? { ok: true, data: { clients } } : { ok: false, error: { code: 'unreachable' } };
    },
    change: async (action, name, opts) => {
      changes.push([action, name, opts]);
      return results.shift() ?? { ok: true };
    },
    log: (l) => logs.push(l),
    now: () => now,
  });
  return { r, ex, calls, changes, logs };
}
const cl = (name, key, extra = {}) => ({ name, public_key: key, manageable: true, enabled: true, ...extra });

test('timer: nothing due, no call to the host', async () => {
  const t = runner({ clients: [] });
  t.ex.set(KEY_A, { date: '2026-12-15', at: 5000 });
  await t.r.check();
  assert.deepEqual(t.calls, []);
});

test('timer: a due expiry disables the client once, then is cleared', async () => {
  const t = runner({ clients: [cl('Bob_Phone', KEY_A), cl('Carol', KEY_B)] });
  t.ex.set(KEY_A, { date: '2026-12-15', at: 999 });
  t.ex.set(KEY_B, { date: '2026-12-16', at: 5000 }); // not yet
  await t.r.check();
  assert.deepEqual(t.calls, ['list']);
  assert.deepEqual(t.changes, [['disable', 'Bob_Phone', { record: true, via: 'expiry' }]]);
  assert.deepEqual(Object.keys(t.ex.read().expiries), [KEY_B]);
  await t.r.check();
  assert.equal(t.changes.length, 1);
});

test('timer: already disabled is cleared without a change; unlisted and read-only are left alone', async () => {
  const KEY_C = 'C'.repeat(43) + '=';
  const t = runner({ clients: [cl('Frank', KEY_A, { enabled: false }), cl('old.phone', KEY_C, { manageable: false })] });
  for (const k of [KEY_A, KEY_B, KEY_C]) t.ex.set(k, { date: '2026-12-15', at: 1 });
  await t.r.check();
  assert.deepEqual(t.changes, []);
  assert.deepEqual(Object.keys(t.ex.read().expiries).sort(), [KEY_B, KEY_C].sort());
  assert.match(t.logs.join('\n'), /client=Frank is already disabled/);
});

test('timer: host problem or busy: kept and tried again, nothing reported', async () => {
  const down = runner({ clients: [], listOk: false });
  down.ex.set(KEY_A, { date: '2026-12-15', at: 1 });
  await down.r.check();
  assert.deepEqual(down.changes, []);
  assert.ok(down.ex.read().expiries[KEY_A]);

  const busy = runner({ clients: [cl('Bob_Phone', KEY_A)], results: [{ ok: false, error: { code: 'busy' } }] });
  busy.ex.set(KEY_A, { date: '2026-12-15', at: 1 });
  await busy.r.check();
  assert.equal(busy.ex.valid().expiries[KEY_A].warned, false);
  await busy.r.check();
  assert.deepEqual(busy.changes.map((c) => c[2].record), [true, true]);
  assert.equal(busy.ex.read().expiries[KEY_A], undefined);
});

test('timer: only the first uncertain failure is reported; retries until confirmed', async () => {
  const clients = [cl('Bob_Phone', KEY_A)];
  const fail = { ok: false, error: { code: 'backend_failed' } };
  const t = runner({ clients, results: [fail, { ok: false, error: { code: 'timeout' } }] });
  t.ex.set(KEY_A, { date: '2026-12-15', at: 1 });
  await t.r.check();
  await t.r.check();
  assert.deepEqual(t.changes.map((c) => c[2].record), [true, false]);
  assert.equal(t.ex.valid().expiries[KEY_A].warned, true);
  clients[0].enabled = false; // the change went through after all
  await t.r.check();
  assert.equal(t.changes.length, 2);
  assert.equal(t.ex.read().expiries[KEY_A], undefined);
});

test('timer: the first-only flag survives a restart (kept in the file)', async () => {
  const t = runner({ clients: [cl('Bob_Phone', KEY_A)], results: [{ ok: false, error: { code: 'backend_failed' } }] });
  t.ex.set(KEY_A, { date: '2026-12-15', at: 1 });
  await t.r.check();
  const again = createExpiryRunner({
    expiries: new Expiries(t.ex.store, () => {}),
    call: async () => ({ ok: true, data: { clients: [cl('Bob_Phone', KEY_A)] } }),
    change: async (a, n, opts) => { t.changes.push([a, n, opts]); return { ok: false, error: { code: 'backend_failed' } }; },
    now: () => 1000,
  });
  await again.check();
  assert.deepEqual(t.changes.map((c) => c[2].record), [true, false]);
});

// --- through the app, with the mock helper ----------------------------------------------

let ctx;
async function start({ env = {}, notifier } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wgm-'));
  const cfg = loadConfig({ DATA_DIR: path.join(dir, 'data'), UI_DIR: path.join(dir, 'ui'), HELPER_MODE: 'mock', ...env });
  const store = new Store(cfg.dataDir);
  store.init();
  const logs = [];
  const t = { now: Date.parse('2026-12-04T18:00:00Z') };
  const app = createApp({ cfg, store, transport: new MockTransport(cfg, mock, { delayMs: 0 }), log: (l) => logs.push(l), now: () => t.now, notifier });
  app.admin.announceSetupCode();
  const server = http.createServer(app.handle);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const jar = {};
  const req = async (method, url, body) => {
    const h = {};
    if (jar.cookie) h.Cookie = jar.cookie;
    if (jar.csrf && method !== 'GET') h['X-CSRF-Token'] = jar.csrf;
    if (body !== undefined) h['Content-Type'] = 'application/json';
    const res = await fetch(base + url, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set) jar.cookie = set.split(';')[0];
    const json = await res.json();
    if (json?.data && 'csrf' in json.data) jar.csrf = json.data.csrf;
    return json;
  };
  const r = await req('POST', '/api/setup', { code: store.read('setup-code').trim(), password: 'correct horse battery' });
  assert.equal(r.ok, true);
  return { app, store, logs, t, req, server };
}

let saved;
// The mock keeps its clients in module state: copy them (snapshot() shares the
// objects) and put them and the scenario flags back after each test.
beforeEach(() => {
  saved = structuredClone(mock.snapshot());
});
afterEach(() => {
  ctx?.server.close();
  ctx = null;
  mock.restore(saved);
  Object.assign(mock.scenarios, { unmanageable: false, failNextMutation: false, busyNext: false });
});

const enabledOf = (name) => mock.run('list').then((r) => r.body.data.clients.find((c) => c.name === name).enabled);

test('API: set with TZ, read back, shown in settings; cleared with date null', async () => {
  ctx = await start({ env: { TZ: 'America/Chicago' } });
  const key = mock.publicKeyOf('Bob_Phone');
  let r = await ctx.req('POST', '/api/expiries', { public_key: key, date: '2026-12-15', at: 123 });
  assert.equal(r.ok, true);
  assert.deepEqual(r.data.expiry, { date: '2026-12-15', at: Date.parse('2026-12-16T06:00:00Z') });
  r = await ctx.req('GET', '/api/expiries');
  assert.deepEqual(r.data, { expiries: { [key]: { date: '2026-12-15', at: Date.parse('2026-12-16T06:00:00Z') } }, timezone: 'America/Chicago', unreadable: false });
  assert.equal((await ctx.req('GET', '/api/settings')).data.timezone, 'America/Chicago');
  assert.match(ctx.logs.join('\n'), /expiry set: client=Bob_Phone date=2026-12-15/);
  r = await ctx.req('POST', '/api/expiries', { public_key: key, date: null });
  assert.equal(r.ok, true);
  assert.deepEqual((await ctx.req('GET', '/api/expiries')).data.expiries, {});
});

test('API: without TZ the browser time is kept; refusals', async () => {
  ctx = await start();
  assert.equal((await ctx.req('GET', '/api/settings')).data.timezone, null);
  const at = Date.parse('2026-12-16T06:00:00Z');
  let r = await ctx.req('POST', '/api/expiries', { public_key: mock.publicKeyOf('Bob_Phone'), date: '2026-12-15', at });
  assert.deepEqual(r.data.expiry, { date: '2026-12-15', at });
  const refused = async (body, re) => {
    const x = await ctx.req('POST', '/api/expiries', body);
    assert.equal(x.ok, false, JSON.stringify(body));
    assert.match(x.error.message, re);
  };
  await refused({ public_key: 'nope', date: '2026-12-15', at }, /public key/);
  await refused({ public_key: mock.publicKeyOf('Frank_Desktop'), date: '2026-12-15', at }, /disabled/);
  await refused({ public_key: 'Z'.repeat(43) + '=', date: '2026-12-15', at }, /not in the latest list/);
  await refused({ public_key: mock.publicKeyOf('Bob_Phone'), date: '2026-12-03', at: Date.parse('2026-12-04T06:00:00Z') }, /passed/);
  mock.scenarios.unmanageable = true;
  await refused({ public_key: mock.publicKeyOf('old.phone'), date: '2026-12-15', at }, /cannot manage/);
});

test('API: CSRF and sign-in required', async () => {
  ctx = await start();
  const key = mock.publicKeyOf('Bob_Phone');
  const res = await fetch(ctx.server.address() && `http://127.0.0.1:${ctx.server.address().port}/api/expiries`, { method: 'GET' });
  assert.equal(res.status, 401);
  const csrf = await fetch(`http://127.0.0.1:${ctx.server.address().port}/api/expiries`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ public_key: key, date: null }) });
  assert.ok([401, 403].includes(csrf.status));
});

test('enable, disable and delete in the app clear the expiry', async () => {
  ctx = await start({ env: { TZ: 'America/Chicago' } });
  await ctx.req('GET', '/api/clients'); // the app learns names -> keys from a list, as the UI does
  for (const [name, action] of [['Bob_Phone', 'disable'], ['Alice_Phone', 'remove']]) {
    const key = mock.publicKeyOf(name);
    assert.equal((await ctx.req('POST', '/api/expiries', { public_key: key, date: '2026-12-15' })).ok, true);
    const r = action === 'remove' ? await ctx.req('DELETE', `/api/clients/${name}`) : await ctx.req('POST', `/api/clients/${name}/${action}`);
    assert.equal(r.ok, true);
    assert.equal((await ctx.req('GET', '/api/expiries')).data.expiries[key], undefined, name);
  }
});

test('timer through the app: disables at the end of the day, logs via=expiry, clears', async () => {
  ctx = await start({ env: { TZ: 'America/Chicago' } });
  const key = mock.publicKeyOf('Bob_Phone');
  await ctx.req('POST', '/api/expiries', { public_key: key, date: '2026-12-15' });
  ctx.t.now = Date.parse('2026-12-16T05:59:59Z'); // 23:59:59 in Chicago
  await ctx.app.expiry.check();
  assert.equal(await enabledOf('Bob_Phone'), true);
  ctx.t.now = Date.parse('2026-12-16T06:00:00Z');
  await ctx.app.expiry.check();
  assert.equal(await enabledOf('Bob_Phone'), false);
  assert.match(ctx.logs.join('\n'), /action=disable client=Bob_Phone result=ok via=expiry/);
  // The clock jump has ended the test's session (7-day limit), so read the files.
  assert.deepEqual(ctx.store.readJson('expiries.json').expiries, {});
});

test('timer through the app: an uncertain failure keeps one banner entry and one notice', async () => {
  const notices = [];
  ctx = await start({ env: { TZ: 'America/Chicago' }, notifier: { failure: async () => notices.push('failure') } });
  const key = mock.publicKeyOf('Bob_Phone');
  await ctx.req('POST', '/api/expiries', { public_key: key, date: '2026-12-15' });
  ctx.t.now = Date.parse('2026-12-17T00:00:00Z');
  mock.scenarios.failNextMutation = true;
  await ctx.app.expiry.check();
  if ((await enabledOf('Bob_Phone')) !== false) {
    mock.scenarios.failNextMutation = true;
    await ctx.app.expiry.check();
  }
  const failures = ctx.store.readJson('failures.json');
  assert.equal(failures.length, 1);
  assert.equal(failures[0].action, 'disable');
  assert.equal(failures[0].client, 'Bob_Phone');
  assert.deepEqual(notices, ['failure']);
});
