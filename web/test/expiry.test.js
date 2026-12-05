import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseYmd, ymd, endOfDay, presetDate, dateLabel, expiryState, SOON_DAYS } from '../src/lib/expiry.js';

// These use the process's own time zone the way a browser uses its own, so the
// expected values are built with local Dates rather than fixed UTC times.

test('parseYmd and ymd round-trip real dates only', () => {
  assert.deepEqual(parseYmd('2026-12-15'), { y: 2026, m: 12, d: 15 });
  assert.equal(parseYmd('2026-02-29'), null);
  assert.equal(parseYmd('2026-12-1'), null);
  assert.equal(ymd(new Date(2026, 0, 5)), '2026-01-05');
});

test('endOfDay is local midnight starting the next day', () => {
  assert.equal(endOfDay('2026-12-15'), new Date(2026, 11, 16).getTime());
  assert.equal(endOfDay('2026-12-31'), new Date(2027, 0, 1).getTime());
  assert.equal(endOfDay('nope'), null);
});

test('presets count from today; a month keeps the day or uses the last one', () => {
  const now = new Date(2026, 0, 31, 15, 0);
  assert.equal(presetDate('day', now), '2026-02-01');
  assert.equal(presetDate('week', now), '2026-02-07');
  assert.equal(presetDate('month', now), '2026-02-28');
  assert.equal(presetDate('month', new Date(2026, 11, 4)), '2027-01-04');
});

test('dateLabel adds the year only outside the current one', () => {
  const now = new Date(2026, 11, 4);
  assert.doesNotMatch(dateLabel('2026-12-15', now), /2026/);
  assert.match(dateLabel('2027-01-04', now), /2027/);
});

test('expiryState: grey, amber in the last days, overdue', () => {
  const at = new Date(2026, 11, 16).getTime();
  const day = 86400_000;
  assert.deepEqual(
    { soon: expiryState({ date: '2026-12-15', at }, at - (SOON_DAYS + 1) * day).soon, overdue: false },
    { soon: false, overdue: false },
  );
  assert.equal(expiryState({ date: '2026-12-15', at }, at - SOON_DAYS * day).soon, true);
  const over = expiryState({ date: '2026-12-15', at }, at);
  assert.equal(over.overdue, true);
  assert.equal(over.soon, true);
  assert.match(over.label, /^Expiry overdue: /);
  assert.match(expiryState({ date: '2026-12-15', at }, at - day).label, /^Expires /);
});
