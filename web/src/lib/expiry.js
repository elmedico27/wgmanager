// Client expiry in the browser (expiring-clients.md in the project docs). The user
// picks a date; the client is disabled at midnight at the end of that day. The server
// uses its TZ setting for that midnight when it has one; otherwise it keeps the
// end of the day this browser works out (endOfDay below).

export const SOON_DAYS = 3; // the timer icon turns amber this many days before
const DAY_MS = 86400_000;
const pad = (n) => String(n).padStart(2, '0');

/** "YYYY-MM-DD" -> {y, m, d} for a real date, else null. */
export function parseYmd(s) {
  const m = typeof s === 'string' && /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = new Date(y, mo - 1, d);
  if (t.getFullYear() !== y || t.getMonth() !== mo - 1 || t.getDate() !== d) return null;
  return { y, m: mo, d };
}

/** A local Date as "YYYY-MM-DD". */
export function ymd(dt) {
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
}

/** Midnight at the end of that day in this browser's time zone (ms). */
export function endOfDay(s) {
  const p = parseYmd(s);
  return p ? new Date(p.y, p.m - 1, p.d + 1).getTime() : null;
}

/** The date a preset gives, counted from today: 1 day = tomorrow, 1 month = same day next month (or its last day). */
export function presetDate(preset, now = new Date()) {
  const y = now.getFullYear();
  const m = now.getMonth();
  const d = now.getDate();
  if (preset === 'month') {
    const last = new Date(y, m + 2, 0).getDate();
    return ymd(new Date(y, m + 1, Math.min(d, last)));
  }
  return ymd(new Date(y, m, d + (preset === 'week' ? 7 : 1)));
}

export const PRESETS = [
  { id: 'day', label: '1 day' },
  { id: 'week', label: '1 week' },
  { id: 'month', label: '1 month' },
];

/** "Dec 15", or "Dec 15, 2027" outside the current year. */
export function dateLabel(s, now = new Date()) {
  const p = parseYmd(s);
  if (!p) return s;
  const opts = { month: 'short', day: 'numeric' };
  if (p.y !== now.getFullYear()) opts.year = 'numeric';
  return new Date(p.y, p.m - 1, p.d).toLocaleDateString(undefined, opts);
}

/** What the timer icon shows for an expiry {date, at}. */
export function expiryState(e, nowMs = Date.now()) {
  const overdue = e.at <= nowMs;
  const label = overdue ? `Expiry overdue: ${dateLabel(e.date)}` : `Expires ${dateLabel(e.date)}`;
  return { label, overdue, soon: overdue || e.at - nowMs <= SOON_DAYS * DAY_MS };
}
