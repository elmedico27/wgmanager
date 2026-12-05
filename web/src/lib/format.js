// Formatting helpers.

// Same binary units as `wg show` (wireguard-tools src/show.c: B, KiB, MiB, GiB,
// TiB, base 1024). Counters are 64-bit and can pass 1 TiB.
export function bytes(n) {
  if (n === null || n === undefined) return '—';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  if (i === 0) return `${v} B`;
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}

// A WireGuard session's keys are refused 180 s after the handshake that made
// them (REJECT_AFTER_TIME = 180, messages.h); active peers re-handshake every
// 120 s (REKEY_AFTER_TIME). So a handshake under 180 s old means the peer has a
// usable session right now.
export const SESSION_WINDOW = 180;

export function ago(epoch, nowSec = Date.now() / 1000) {
  if (!epoch) return null;
  const s = Math.max(0, Math.floor(nowSec - epoch));
  if (s < 5) return 'just now';
  if (s < 60) return `${s} s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h ago`;
  const d = Math.floor(h / 24);
  return `${d} days ago`;
}

export function date(epoch) {
  if (!epoch) return '—';
  return new Date(epoch * 1000).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

/** Status for the dot: green live, red disabled, yellow anything else (owner, 2026-10-22). */
export function status(c, ifaceUp) {
  if (!c.manageable) return { tone: 'warn', label: 'Managed outside wgmanager' };
  if (c.enabled === true && c.live) return { tone: 'live', label: 'Live' };
  if (c.enabled === false && !c.live) return { tone: 'off', label: 'Disabled' };
  if (c.enabled === null) return { tone: 'warn', label: 'No entry in server config' };
  if (c.enabled === true && !c.live) {
    return { tone: 'warn', label: ifaceUp ? 'Enabled but not on the interface' : 'Enabled, interface down' };
  }
  return { tone: 'warn', label: 'Disabled but still on the interface' };
}

/**
 * The session meter and the "Last seen" text. `elapsed` is how much of the 180 s
 * session window has passed since the last handshake: 0 right after one, 1 when
 * the session runs out (the bar fills as the session ages).
 */
export function connection(c, nowSec) {
  if (!c.live) return null;
  if (!c.latest_handshake) return { connected: false, text: 'Not seen since the interface started' };
  const age = nowSec - c.latest_handshake;
  return {
    connected: age < SESSION_WINDOW,
    text: `Last seen ${ago(c.latest_handshake, nowSec)}`,
    elapsed: Math.min(1, Math.max(0, age / SESSION_WINDOW)), // clamp: clocks can disagree
  };
}

/** Exact time of the last handshake, for a hover tooltip. */
export function handshakeTime(epoch) {
  if (!epoch) return undefined;
  return `Last handshake: ${new Date(epoch * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' })}`;
}

/**
 * The one state a client shows as, for its mark and the state filter:
 *   connected  enabled and a handshake under 180 s old
 *   idle       enabled and on the interface, no recent handshake
 *   off        disabled
 *   attention  the server config and the interface disagree (amber dot)
 *   readonly   managed outside wgmanager (lock)
 */
export function clientState(c, ifaceUp, nowSec) {
  if (!c.manageable) return 'readonly';
  const { tone } = status(c, ifaceUp);
  if (tone === 'off') return 'off';
  if (tone === 'warn') return 'attention';
  return connection(c, nowSec)?.connected ? 'connected' : 'idle';
}

export const STATE_LABEL = {
  connected: 'Connected',
  idle: 'Idle',
  off: 'Disabled',
  attention: 'Needs a look',
  readonly: 'Read-only',
};

// --- client name rule (helper spec 4.1) ------------------------------------------

export function nameProblem(name, existing) {
  if (!name) return null;
  if (name.length > 15) return 'Use 15 characters or fewer.';
  if (name.startsWith('-')) return 'Start with a letter, digit or underscore.';
  if (!/^[A-Za-z0-9_-]+$/.test(name)) return 'Use only letters, digits, underscores and hyphens.';
  if (/^[0-9]+$/.test(name)) return 'Include at least one letter or underscore. PiVPN reads all-digit names as list numbers.';
  if (name === 'server') return '"server" is reserved by PiVPN.';
  const clash = existing.find((n) => n.toLowerCase() === name.toLowerCase());
  if (clash) return `A client named ${clash} already exists.`;
  return null;
}

/** Why an unmanageable client is unmanageable. The helper warns only about the
 *  subnet case, so the name case is worked out here. */
export function unmanageableReason(c, isSafeName) {
  if (!isSafeName(c.name)) return 'Its name uses characters wgmanager does not accept. Manage it with pivpn directly.';
  return 'Its address is outside the VPN subnet. Manage it with pivpn directly.';
}

export function isSafeName(name) {
  return /^[A-Za-z0-9_][A-Za-z0-9_-]{0,14}$/.test(name) && !/^[0-9]+$/.test(name) && name !== 'server';
}

// --- failed checks in plain language (helper spec 8.1) ---------------------------

const CHECKS = {
  add: {
    client_record: "PiVPN's client list does not include it",
    client_config_file: 'Its config file was not created',
    server_config_block: 'The server config has no enabled entry for it',
    live_peer: 'It is not active on the running interface',
  },
  remove: {
    client_record: "It is still in PiVPN's client list",
    client_config_file: 'Its config file still exists',
    server_config_block: 'The server config still has an entry for it',
    live_peer: 'It is still active on the running interface',
  },
  enable: {
    client_record: "PiVPN's client list no longer includes it",
    server_config_block: 'The server config does not show it as enabled',
    live_peer: 'It is not active on the running interface',
  },
  disable: {
    client_record: "PiVPN's client list no longer includes it",
    server_config_block: 'The server config does not show it as disabled',
    live_peer: 'It is still active on the running interface',
  },
};

export function checkText(action, check) {
  if (check === 'backend_timeout') return 'PiVPN did not finish within 30 seconds and was stopped';
  if (check === 'backend_not_run') return 'PiVPN could not be started';
  return CHECKS[action]?.[check] ?? check;
}

export const ACTION_WORDS = { add: 'Add', remove: 'Delete', enable: 'Enable', disable: 'Disable' };

export function errorText(err) {
  switch (err?.code) {
    case 'busy': return 'Another change is still running on the host. Wait a moment and try again.';
    case 'not_found': return 'That client no longer exists on the host.';
    case 'exists': return 'A client with that name already exists.';
    case 'invalid_request': return 'The host refused the request. The name or client is not one wgmanager can manage.';
    case 'host_misconfigured': return `The host setup has a problem. On the server, run: sudo python3 ${TOOL_DIR}/wgmanager-host doctor`;
    case 'unreachable': return 'Cannot reach the server over SSH. Check that it is running and that SSH_HOST and SSH_PORT are right.';
    case 'key_refused': return "The server answered but refused this app's key. Run the install command on the server (step 1).";
    case 'bad_response': return 'The helper on the server sent an answer wgmanager does not understand. Check that the helper is installed and up to date.';
    case 'csrf': return 'The request was refused for safety. Reload the page and try again.';
    case 'timeout': return 'The server did not answer in time. If this was a change, it may or may not have happened; it was not retried.';
    case 'rate_limited': return 'Too many failed attempts. Wait 15 minutes and try again.';
    case 'unauthenticated': return 'Your session ended. Sign in again.';
    case 'server_error': return 'WG Manager hit an unexpected error. Details are in the container log (docker logs wgmanager).';
    case 'no_route': return 'WG Manager did not recognise that request. Reload the page; the app may have been updated.';
    case 'hostkey_changed': return "The server's SSH identity is not the one you confirmed, so wgmanager stopped talking to it. If you rebuilt the server or regenerated its SSH keys, confirm the new identity in Settings › Server. If not, something else may be answering in its place.";
    case 'hostkey_unconfirmed': return "Confirm the server's identity first.";
    case 'sso_off': return 'Single sign-on is not set up on this server.';
    case 'sso_not_linked': return 'No single sign-on account is linked yet. Sign in with the password, then link one in Settings › Authentication.';
    case 'sso_unavailable': return 'The sign-in provider did not answer. Try again later, or sign in with the password.';
    case 'hostkey_mismatch': return 'The server presented a different key while you were confirming. Test the connection again.';
    case 'protocol_mismatch': return 'The helper on the host speaks a different protocol version. Update wgmanager or the helper so they match.';
    case 'network': return 'The wgmanager server did not answer.';
    default: return 'Something went wrong on the host. Details are in the helper log (journalctl -t wgmanager-helper).';
  }
}

/** Why an expiry was not saved: the server's own words for a refused date or client. */
export function expiryError(err) {
  if (err?.code === 'invalid_request' && err.message) return `Not saved: ${err.message}.`;
  return errorText(err);
}

// --- admin password ----------------------------------------------------------------

// Same rules as the server (server/src/auth.js): at least 12 Unicode code points
// (an emoji counts 1), at most 128 UTF-8 bytes. For ASCII the two are the same.
export const MIN_PASSWORD = 12;
export const MAX_PASSWORD_BYTES = 128;
export const PASSWORD_TOO_SHORT = `Use at least ${MIN_PASSWORD} characters.`;
export const PASSWORD_TOO_LONG = `Too long: the limit is ${MAX_PASSWORD_BYTES} bytes. Accented letters, other scripts and emoji use 2 to 4 bytes each.`;

/** The API's error code for a new password, or null if its length is fine. */
export function passwordCode(pw) {
  if (typeof pw !== 'string') return 'weak_password';
  if (new TextEncoder().encode(pw).length > MAX_PASSWORD_BYTES) return 'password_too_long';
  if ([...pw].length < MIN_PASSWORD) return 'weak_password';
  return null;
}

/** Problem with a new password pair, or null. Length only: no composition rules. */
export function passwordProblem(pw, confirm) {
  if (!pw) return null;
  const code = passwordCode(pw);
  if (code === 'password_too_long') return PASSWORD_TOO_LONG;
  if (code) return PASSWORD_TOO_SHORT;
  if (confirm && pw !== confirm) return 'The two passwords do not match.';
  return null;
}

// The command that installs (or updates) the helper and the app's key on the
// server. The host tool ships inside the image at /opt/wgmanager/host (see the
// Dockerfile); copy it out as root, then run it. `wgmanager` is the
// container_name in compose.yaml.
const TOOL_DIR = '/usr/local/lib/wgmanager';
export function installCommand(publicKey) {
  return `sudo docker cp wgmanager:/opt/wgmanager/host/. ${TOOL_DIR} && \\\n  sudo python3 ${TOOL_DIR}/wgmanager-host install --pubkey "${publicKey}"`;
}

/** True when helper version `a` (x.y.z) is older than `b`. Unparseable versions never count as older. */
export function versionOlder(a, b) {
  const parse = (v) => (typeof v === 'string' && /^[0-9]+\.[0-9]+\.[0-9]+$/.test(v) ? v.split('.').map(Number) : null);
  const x = parse(a), y = parse(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i];
  return false;
}

// The project's source (Settings links to it).
export const REPO_URL = 'https://github.com/elmedico27/wgmanager';
// The documentation site (the failure banner's Recovery steps link).
export const DOCS_URL = 'https://elmedico27.github.io/wgmanager';
// The published image on Docker Hub (Settings links to it).
export const DOCKER_HUB_URL = 'https://hub.docker.com/r/elmedico27/wgmanager';
