import test from 'node:test';
import assert from 'node:assert/strict';
import { rentalDays, rentalItemCharge, rentalSummary, rentalIntervalsOverlap, RENTAL_DEFAULTS } from '../../shared/rentalMath.js';
import { calculateInvoiceTotals } from '../../shared/invoiceMath.js';

const start = '2026-06-10T04:30:00.000Z';
const end = '2026-06-11T04:30:00.000Z';
const item = overrides => ({ planned_start: start, planned_end: end, original_end: end, handed_over_at: start, returned_at: end, rate: 300, extra_day_rate: 300, billing_mode: 'DAILY', ...overrides });
const booking = overrides => ({ status: 'RETURNED', items: [item()], policy: { ...RENTAL_DEFAULTS }, tax_enabled: false, is_tax_inclusive: true, ...overrides });
const entry = (type, amount, extra = {}) => ({ type, amount, ...extra });

test('one day booked, three days used costs three days and two extra days', () => {
  assert.deepEqual(rentalItemCharge(item({ returned_at: '2026-06-13T04:30:00Z' })), { days: 3, planned_days: 1, extra_days: 2, amount: 900 });
});
test('exact 24 hours is one day; the next minute bills another day', () => {
  assert.equal(rentalDays(start, end), 1);
  assert.equal(rentalDays(start, '2026-06-11T04:31:00Z'), 2);
});
test('grace period boundary and minimum duration', () => {
  assert.equal(rentalDays(start, '2026-06-11T05:00:00Z', 30), 1);
  assert.equal(rentalDays(start, '2026-06-11T05:01:00Z', 30), 2);
  assert.equal(rentalDays(start, start, 0, 2), 2);
  assert.throws(() => rentalDays(end, start));
  assert.throws(() => rentalDays('invalid', end));
});
test('early return BOOKED versus ACTUAL', () => {
  const i = item({ planned_end: '2026-06-13T04:30:00Z', original_end: '2026-06-13T04:30:00Z' });
  assert.equal(rentalItemCharge(i).amount, 900);
  assert.equal(rentalItemCharge(i, { ...RENTAL_DEFAULTS, early_return_policy: 'ACTUAL' }).amount, 300);
});
test('package adds extra days only beyond its original agreed period', () => {
  const i = item({ billing_mode: 'PACKAGE', rate: 1000, extra_day_rate: 200, returned_at: '2026-06-13T04:30:00Z' });
  assert.equal(rentalItemCharge(i).amount, 1400);
});
test('extension preserves original extra-day tariff instead of lowering it to base rate', () => {
  const i = item({ planned_end: '2026-06-13T04:30:00Z', returned_at: '2026-06-13T04:30:00Z', extra_day_rate: 500 });
  assert.equal(rentalItemCharge(i).amount, 1300);
  assert.equal(rentalItemCharge({ ...i, billing_mode: 'PACKAGE', rate: 1000 }).amount, 2000);
});
test('partial return stops rent per returned unit; other unit continues accruing', () => {
  const b = booking({ status: 'PARTIAL_RETURN', items: [item(), item({ returned_at: null })] });
  const s = rentalSummary(b, [], '2026-06-13T04:30:00Z');
  assert.equal(s.rent, 1200);
  assert.equal(s.items[0].calculation.amount, 300);
  assert.equal(s.items[1].calculation.amount, 900);
  assert.equal(s.overdue, true);
});
test('late actual handover uses actual custody for elapsed time', () => {
  assert.equal(rentalItemCharge(item({ handed_over_at: '2026-06-10T06:30:00Z', returned_at: '2026-06-11T06:30:00Z' })).amount, 300);
});
test('security deposits never count as rental income or rent payment', () => {
  const s = rentalSummary(booking(), [entry('DEPOSIT', 1000)]);
  assert.equal(s.total_amount, 300); assert.equal(s.amount_paid, 0); assert.equal(s.amount_due, 300); assert.equal(s.deposit_held, 1000);
});
test('deposit settlement: advance 200, due 700, deposit 1000, apply 700, refund 300', () => {
  const b = booking({ items: [item({ returned_at: '2026-06-13T04:30:00Z' })] });
  const ledger = [entry('PAYMENT', 200), entry('DEPOSIT', 1000), entry('DEPOSIT_APPLIED', 700)];
  let s = rentalSummary(b, ledger);
  assert.equal(s.amount_due, 0); assert.equal(s.deposit_held, 300); assert.equal(s.payment_status, 'PAID');
  s = rentalSummary(b, [...ledger, entry('DEPOSIT_REFUND', 300)]);
  assert.equal(s.deposit_held, 0);
});
test('cancellation removes rent but retains cancellation charges and payable refunds', () => {
  const s = rentalSummary(booking({ status: 'CANCELLED' }), [entry('PAYMENT', 300), entry('CHARGE', 100), entry('DEPOSIT', 1000)]);
  assert.equal(s.rent, 0); assert.equal(s.total_amount, 100); assert.equal(s.refund_due, 200); assert.equal(s.deposit_held, 1000); assert.equal(s.payment_status, 'REFUND_PENDING');
});
test('refund is settled only after actual refund entry', () => {
  const b = booking({ status: 'CANCELLED' });
  assert.equal(rentalSummary(b, [entry('PAYMENT', 300)]).refund_due, 300);
  assert.equal(rentalSummary(b, [entry('PAYMENT', 300), entry('PAYMENT_REFUND', 300)]).refund_due, 0);
});
test('reversals are excluded without erasing the original record', () => {
  const s = rentalSummary(booking(), [entry('PAYMENT', 300, { reversed_at: new Date() }), entry('DEPOSIT', 1000, { reversed_at: new Date() })]);
  assert.equal(s.amount_due, 300); assert.equal(s.deposit_held, 0);
});
test('rental tax, discount and status agree with authoritative invoice contract', () => {
  for (const inclusive of [true, false]) {
    const b = booking({ tax_enabled: true, is_tax_inclusive: inclusive });
    const s = rentalSummary(b, [entry('CHARGE', 100), entry('DISCOUNT', 20), entry('PAYMENT', 50)]);
    const expected = calculateInvoiceTotals({ invoice: { is_tax_inclusive: inclusive, discount: 20, amount_paid: 50 }, items: [{ quantity: 1, selling_price: 400 }] });
    for (const k of ['tax', 'subtotal', 'total_amount', 'amount_paid', 'amount_due', 'payment_status']) assert.equal(s[k], expected[k]);
  }
});
test('money is rounded to two decimals', () => {
  assert.equal(rentalSummary(booking({ items: [item({ rate: 10.335 })] })).total_amount, 10.34);
});
test('adjacent bookings are allowed, overlaps and cleaning buffer are blocked', () => {
  assert.equal(rentalIntervalsOverlap(start, end, end, '2026-06-12T04:30:00Z'), false);
  assert.equal(rentalIntervalsOverlap(start, end, '2026-06-11T04:29:00Z', '2026-06-12T04:30:00Z'), true);
  assert.equal(rentalIntervalsOverlap(start, end, end, '2026-06-12T04:30:00Z', 30), true);
  assert.equal(rentalIntervalsOverlap(start, end, '2026-06-11T05:00:00Z', '2026-06-12T04:30:00Z', 30), false);
});
test('future confirmed booking has estimate but no overdue or physical use', () => {
  const s = rentalSummary(booking({ status: 'CONFIRMED', items: [item({ handed_over_at: null, returned_at: null })] }), [], '2026-06-01T00:00:00Z');
  assert.equal(s.total_amount, 300); assert.equal(s.actual_days, 0); assert.equal(s.overdue, false);
});
