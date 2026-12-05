// App state (Svelte 5 runes).
//
// Which screen shows (app.phase):
//   loading   first request in flight
//   offline   the wgmanager server itself did not answer (Retry)
//   setup     no admin password yet (setup code from the container log)
//   login     password set, not signed in (also after the session ends)
//   firstrun  signed in, but the server is not set up for this app yet:
//             its identity is unconfirmed (hostkey_unconfirmed) or it refuses
//             the app's key (key_refused). Only these two lead here.
//   ready     everything else. Host problems (unreachable, timeout, changed
//             identity, protocol mismatch, ...) show as a banner on top of the
//             last known data; polling keeps checking and recovers on its own.
import { endOfDay } from './expiry.js';
import { api, onUnauthenticated } from './api.js';
import { DEFAULT_SORT, validSort } from './sort.js';
import { currentRoute, USE_ADDRESS } from './routes.js';

export const PROTOCOL = 1;
const REFRESH_MS = 15000;
const SETUP_CODES = ['hostkey_unconfirmed', 'key_refused'];

export const app = $state({
  phase: 'loading',
  view: 'clients', // clients | host | settings
  list: null, // helper `list` data (may be stale while hostError is set)
  version: null, // helper `version` data
  settings: null,
  listError: null, // error from the last list call
  hostError: null, // problem reaching or trusting the host; blocks changes
  hostKey: null, // {pinned, offered} while the server identity needs confirming
  now: Date.now() / 1000,
  selected: null, // client name in the detail panel
  openConfig: null, // null | 'qr': initial ConfigView mode when opening the panel
  adding: false,
  pending: {}, // name -> action in flight
  failures: [], // unacknowledged failure warnings (from the server, plus local ones)
  notes: {}, // client notes: public key -> text (the app's own data, see api.js)
  expiries: {}, // client expiries: public key -> {date, at} (api.js, lib/expiry.js)
  search: '', // Clients page search text: memory only (not the address, not localStorage)
  filter: 'all', // Clients page state filter: all | connected | idle | off | attention | readonly (memory only)
  notesUnreadable: false, // notes.json is damaged on the server; saving is refused
  notesFailed: false, // the last notes request failed: what is shown may be out of date
  noteDraft: null, // unsaved note text {key, text}; survives the client leaving the list
  noteDirty: false, // the open panel has an unsaved note
  discard: null, // pending "discard unsaved note?" question: the step to take if the answer is yes
  notice: null, // short-lived message
  signedOutNotice: null, // why the login screen is showing, if not obvious
  layout: 'cards', // cards | list
  notFound: false, // the address isn't a page of the app (lib/routes.js)
  sort: { ...DEFAULT_SORT }, // shared by list and cards; see lib/sort.js
  theme: 'system', // system | light | dark
  updateSeen: '', // newest release number whose Host-page notice was seen (localStorage)
  ntfyHttpDismissed: '', // NTFY_URL whose "credential over http" warning was dismissed (localStorage)
  settingsOpen: { auth: false, server: false, notifications: false }, // Settings groups the admin left open (localStorage)
  settingsFocus: null, // one-shot: Settings group to open on the next visit (e.g. 'server' from a host-problem banner); not saved
  sso: null, // {label} when the sign-in page should offer single sign-on (an account is linked)
  ssoNotice: null, // {where: 'login'|'settings', tone: 'ok'|'off', text}: the outcome of a sign-on round trip
});

// The provider sends the browser back to /auth/oidc/callback, which redirects
// to / or /settings with ?sso=<outcome> (server/src/app.js). Read it once, then
// take it out of the address bar so a reload does not show it again.
const SSO_NOTICES = {
  failed: { where: 'login', tone: 'off', text: 'Single sign-on did not work. Try again, or sign in with the password. The container log says why.' },
  not_linked: { where: 'login', tone: 'off', text: 'That account is not the one linked to WG Manager. Sign in with the password.' },
  rate_limited: { where: 'login', tone: 'off', text: 'Too many failed attempts. Wait 15 minutes and try again.' },
  off: { where: 'login', tone: 'off', text: 'Single sign-on is not set up on this server.' },
  linked: { where: 'settings', tone: 'ok', text: 'Account linked. You can now sign in with it.' },
  link_failed: { where: 'settings', tone: 'off', text: 'Linking did not work. Try again; the container log says why.' },
};
if (typeof location !== 'undefined' && USE_ADDRESS) {
  const params = new URLSearchParams(location.search);
  const code = params.get('sso');
  if (code !== null) {
    app.ssoNotice = SSO_NOTICES[code] ?? null;
    if (app.ssoNotice?.where === 'settings') app.settingsFocus = 'auth';
    params.delete('sso');
    const q = params.toString();
    history.replaceState(history.state, '', location.pathname + (q ? `?${q}` : '') + location.hash);
  }
}

const SETTINGS_GROUPS = ['auth', 'server', 'notifications'];

// Go to Settings with one group opened, for links from banners and other pages.
export function openSettings(group) {
  app.settingsFocus = SETTINGS_GROUPS.includes(group) ? group : null;
  app.selected = null;
  app.view = 'settings';
}

// The page comes from the address, so links, bookmarks and refreshes land where they point.
{
  const r = currentRoute();
  if (r) Object.assign(app, r);
  else app.notFound = true;
}

try {
  const saved = JSON.parse(localStorage.getItem('wgm-ui') || '{}');
  if (saved.layout === 'list' || saved.layout === 'cards') app.layout = saved.layout;
  if (['system', 'light', 'dark'].includes(saved.theme)) app.theme = saved.theme;
  if (validSort(saved.sort)) app.sort = { key: saved.sort.key, dir: saved.sort.dir };
  if (typeof saved.updateSeen === 'string' && /^[0-9.]{0,20}$/.test(saved.updateSeen)) app.updateSeen = saved.updateSeen;
  if (typeof saved.ntfyHttpDismissed === 'string' && saved.ntfyHttpDismissed.length <= 2048) app.ntfyHttpDismissed = saved.ntfyHttpDismissed;
  if (saved.settingsOpen && typeof saved.settingsOpen === 'object') {
    for (const g of SETTINGS_GROUPS) app.settingsOpen[g] = saved.settingsOpen[g] === true;
  }
} catch {}

export function savePrefs() {
  try {
    localStorage.setItem('wgm-ui', JSON.stringify({ layout: app.layout, theme: app.theme, sort: app.sort, updateSeen: app.updateSeen, ntfyHttpDismissed: app.ntfyHttpDismissed, settingsOpen: app.settingsOpen }));
  } catch {}
}

// Bumped whenever the signed-in session ends, so slow requests that started
// before a sign-out cannot pull the app back into a signed-in screen.
let epoch = 0;

/** Forget everything from the signed-in session (keeps theme and layout). */
function resetSessionState() {
  epoch++;
  stopPolling();
  Object.assign(app, {
    view: 'clients', list: null, version: null, settings: null, listError: null, hostError: null,
    hostKey: null, selected: null, openConfig: null, adding: false, pending: {}, failures: [],
    notes: {}, expiries: {}, notesUnreadable: false, notesFailed: false, noteDraft: null, noteDirty: false, discard: null, search: '', filter: 'all',
  });
  // Signing in again returns to the page in the address bar.
  const r = currentRoute();
  if (r) Object.assign(app, r);
}

// Any call that finds the session gone lands here (the 6-hour idle limit, a
// password change in another browser, a container restart, a reset).
onUnauthenticated((code) => {
  if (app.phase === 'login' || app.phase === 'setup') return;
  resetSessionState();
  app.signedOutNotice = 'You were signed out. This happens after 6 hours without use, when a single sign-on session reaches the limit your provider sets, after a password change, or when the app restarts.';
  app.phase = code === 'no_password' ? 'setup' : 'login';
  void refreshSso();
});

/** Whether the sign-in page offers single sign-on; asked again whenever it shows. */
async function refreshSso() {
  const s = await api.session();
  if (s.ok) app.sso = s.data.sso ?? null;
}

export async function boot() {
  app.phase = 'loading';
  const s = await api.session();
  if (!s.ok) {
    app.phase = 'offline';
    return;
  }
  app.sso = s.data.sso ?? null;
  if (s.data.passwordSet === false) app.phase = 'setup';
  else if (!s.data.authenticated) app.phase = 'login';
  else await connect();
}

/** Check the host: settings, version (protocol), then the list and failures. */
export async function connect({ background = false } = {}) {
  const mine = epoch;
  const st = await api.settings({ background });
  if (st.ok) {
    app.settings = st.data;
    settingsAt = Date.now();
  }
  const v = await api.version({ background });
  if (mine !== epoch) return v; // signed out meanwhile
  if (!v.ok) {
    const code = v.error.code;
    app.hostError = v.error;
    if (code === 'hostkey_unconfirmed') {
      const hk = await api.hostKey();
      app.hostKey = hk.ok ? hk.data : null;
    }
    app.phase = SETUP_CODES.includes(code) ? 'firstrun' : 'ready';
    if (app.phase === 'ready') {
      if (code === 'hostkey_changed') app.view = 'host';
      await Promise.all([loadFailures(background), loadNotes(background), loadExpiries(background)]);
      startPolling();
    }
    return v;
  }
  app.hostKey = null;
  app.version = v.data;
  if (v.data.protocol !== PROTOCOL) {
    app.hostError = { code: 'protocol_mismatch', message: `helper protocol ${v.data.protocol}, app expects ${PROTOCOL}` };
    app.phase = 'ready';
    app.view = 'host';
    startPolling();
    return v;
  }
  app.hostError = null;
  app.phase = 'ready';
  await refresh({ background });
  startPolling();
  return v;
}

let listSeq = 0;
export async function refresh({ background = false } = {}) {
  if (app.hostError) return;
  const seq = ++listSeq;
  const mine = epoch;
  const [r] = await Promise.all([api.list({ background }), loadFailures(background), loadNotes(background), loadExpiries(background)]);
  if (seq !== listSeq || mine !== epoch) return; // a newer refresh answered, or signed out
  app.now = Date.now() / 1000;
  if (!r.ok) {
    app.listError = r.error;
    // Losing the host mid-session: treat like a host problem so changes pause
    // and the poller switches to reconnecting.
    if (['unreachable', 'timeout', 'hostkey_changed', 'protocol_mismatch', 'bad_response', 'server_error'].includes(r.error.code)) {
      app.hostError = r.error;
    } else if (SETUP_CODES.includes(r.error.code)) {
      await connect({ background: true });
    }
    return;
  }
  app.listError = null;
  app.list = r.data;
}

async function loadFailures(background) {
  const f = await api.failures({ background });
  if (f.ok) {
    const local = app.failures.filter((x) => x.local);
    app.failures = [...f.data.failures, ...local];
  }
}

// Bumped around every save. A notes answer that was asked for before a save
// finished may hold the old text; it is dropped instead of undoing the save.
let notesGen = 0;

async function loadNotes(background) {
  const mine = epoch;
  const gen = notesGen;
  const n = await api.notes({ background });
  if (mine !== epoch || gen !== notesGen) return;
  if (n.ok) {
    app.notes = n.data.notes;
    app.notesUnreadable = n.data.unreadable === true;
    app.notesFailed = false;
  } else {
    app.notesFailed = true;
  }
}

/** Save one client's note ('' removes it). */
export async function saveNote(publicKey, text) {
  notesGen++;
  const r = await api.saveNote(publicKey, text);
  if (r.ok) {
    const next = { ...app.notes };
    if (r.data.note) next[publicKey] = r.data.note;
    else delete next[publicKey];
    app.notes = next;
  }
  notesGen++;
  return r;
}

// Same guard as notesGen: an answer asked for before a save may be out of date.
let expiriesGen = 0;

async function loadExpiries(background) {
  const mine = epoch;
  const gen = expiriesGen;
  const r = await api.expiries({ background });
  if (mine !== epoch || gen !== expiriesGen) return;
  if (r.ok) app.expiries = r.data.expiries;
}

/** Set a client's expiry ("YYYY-MM-DD"), or clear it with null. */
export async function saveExpiry(publicKey, date) {
  expiriesGen++;
  const r = await api.setExpiry(publicKey, date, date ? endOfDay(date) : null);
  if (r.ok) {
    const next = { ...app.expiries };
    if (r.data.expiry) next[publicKey] = r.data.expiry;
    else delete next[publicKey];
    app.expiries = next;
  }
  expiriesGen++;
  return r;
}

/** Take a step that closes or changes the client panel; asks first when the
 *  note has unsaved changes. */
export function leavePanel(step) {
  if (app.noteDirty) app.discard = step;
  else step();
}

/** Open a client's detail panel (optionally pre-opening its QR view). */
export function selectClient(name, { openConfig = null } = {}) {
  leavePanel(() => {
    app.openConfig = openConfig;
    app.selected = name;
  });
}

// --- polling: one request at a time, never overlapping --------------------------

let timer = null;
let clock = null;
let busy = false;
// The settings answer carries the update notice, which can appear while the page
// is open (a new release, or the first check finishing after start). It is a
// local call, so refetch it now and then, not on every 15 s poll.
let settingsAt = 0;
const SETTINGS_REFRESH_MS = 5 * 60 * 1000;
async function refreshSettings() {
  const mine = epoch;
  const st = await api.settings({ background: true });
  if (mine !== epoch || !st.ok) return;
  app.settings = st.data;
  settingsAt = Date.now();
}
async function tick() {
  if (busy || document.visibilityState !== 'visible' || app.phase !== 'ready') return;
  busy = true;
  try {
    // While the host has a problem, keep trying to reconnect instead.
    if (app.hostError) await connect({ background: true });
    else {
      await refresh({ background: true });
      if (Date.now() - settingsAt > SETTINGS_REFRESH_MS) await refreshSettings();
    }
  } finally {
    busy = false;
  }
}
function startPolling() {
  if (timer) return;
  timer = setInterval(tick, REFRESH_MS);
  clock = setInterval(() => (app.now = Date.now() / 1000), 1000);
}
function stopPolling() {
  clearInterval(timer);
  clearInterval(clock);
  timer = clock = null;
}
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') tick();
  });
}

// --- sign-in -----------------------------------------------------------------------

export async function login(password) {
  const r = await api.login(password);
  if (r.ok) {
    app.signedOutNotice = null;
    await connect();
  } else if (r.error.code === 'no_password') {
    app.phase = 'setup'; // reset on the server since this page loaded
  }
  return r;
}

/** Single sign-on: off to the provider; it sends the browser back to the app. */
export async function ssoSignIn() {
  const r = await api.ssoSignIn();
  if (r.ok) {
    app.ssoNotice = null;
    app.signedOutNotice = null;
    if (r.data.url) location.assign(r.data.url);
    else await connect(); // the mock signs in at once
  }
  return r;
}

export async function ssoLink() {
  const r = await api.ssoLink();
  if (r.ok) {
    app.ssoNotice = null;
    if (r.data.url) location.assign(r.data.url);
    else await reloadSettings(); // the mock links at once
  }
  return r;
}

export async function ssoUnlink() {
  const r = await api.ssoUnlink();
  if (r.ok) {
    app.ssoNotice = null;
    await reloadSettings();
  }
  return r;
}

async function reloadSettings() {
  const st = await api.settings();
  if (st.ok) app.settings = st.data;
}

export async function setup(code, password) {
  const r = await api.setup(code, password);
  if (r.ok) {
    app.signedOutNotice = null;
    await connect();
  } else if (r.error.code === 'already_set') {
    app.phase = 'login';
    app.signedOutNotice = 'A password was already set (perhaps in another browser). Sign in with it.';
  }
  return r;
}

export async function logout() {
  await api.logout();
  resetSessionState();
  app.signedOutNotice = null;
  app.phase = 'login';
  await refreshSso();
}

// --- changes ---------------------------------------------------------------------------

/** Run a change. Never retried; on any doubt the list is refreshed instead. */
export async function mutate(action, name) {
  app.pending[name] = action;
  let r;
  try {
    r = await (action === 'add' ? api.add(name) : api[action](name));
  } finally {
    delete app.pending[name];
  }
  if (!r.ok && r.error.code === 'network') {
    // The wgmanager server went away mid-change (restart, network): it could
    // not record a warning, so keep one here.
    app.failures = [
      ...app.failures,
      { id: `local-${Date.now()}`, local: true, action, client: name, at: Date.now(), error: { code: 'network' } },
    ];
  }
  await refresh();
  return r;
}

export async function acknowledge(f) {
  app.failures = app.failures.filter((x) => x.id !== f.id);
  if (!f.local) await api.ackFailure(f.id);
}

/** A client's card is flagged while a warning about it is open and the list
 *  still shows it inconsistent (HELPER-SPEC 8.1). */
export function isFlagged(name) {
  const open = app.failures.some((f) => f.client === name && f.error?.partial !== false);
  if (!open) return false;
  const c = app.list?.clients.find((x) => x.name === name);
  return !c || c.enabled === null || c.enabled !== c.live;
}

export function notify(text) {
  const id = Date.now();
  app.notice = { text, id };
  setTimeout(() => {
    if (app.notice?.id === id) app.notice = null;
  }, 6000);
}
