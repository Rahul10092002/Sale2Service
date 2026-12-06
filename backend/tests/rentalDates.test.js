import test from 'node:test';
import assert from 'node:assert/strict';
import { localDate, iso, bookingDateIso, eventDateIso } from '../../frontend/src/pages/rentals/rentalDates.js';

test('date-only values use local midnight instead of the UTC parsing default', () => {
  const expected = new Date(2026, 11, 6, 0, 0, 0);
  assert.equal(iso('2026-12-06'), expected.toISOString());
  assert.equal(localDate(expected), '2026-12-06');
});
test('changing only a booking date retains the original time boundary', () => {
  const old = new Date(2026, 11, 6, 10, 35, 12);
  const updated = new Date(bookingDateIso('2026-12-08', old));
  assert.equal(localDate(updated), '2026-12-08');
  assert.equal(updated.getHours(), 10); assert.equal(updated.getMinutes(), 35); assert.equal(updated.getSeconds(), 12);
  assert.equal(bookingDateIso('2026-12-06', old), old.toISOString());
});
test('today handover/payment uses a valid actual timestamp without a time picker', () => {
  const now = new Date(2026, 11, 6, 9, 0);
  assert.equal(eventDateIso('2026-12-06', undefined, now), now.toISOString());
});
test('a same-day return cannot be earlier than the handover reference', () => {
  const handover = new Date(2026, 11, 6, 8, 30), now = new Date(2026, 11, 6, 11, 0);
  assert.ok(new Date(eventDateIso('2026-12-06', handover, now)) >= handover);
});
test('reference time later today is capped at now, avoiding future-event rejection', () => {
  const reference = new Date(2026, 11, 5, 18, 0), now = new Date(2026, 11, 6, 9, 0);
  assert.equal(eventDateIso('2026-12-06', reference, now), now.toISOString());
});
test('past handover and return dates preserve an exact whole-day interval', () => {
  const reference = new Date(2026, 11, 1, 15, 20), now = new Date(2026, 11, 6, 9, 0);
  const returned = new Date(eventDateIso('2026-12-04', reference, now));
  assert.equal((returned - reference) / 86400000, 3);
});
