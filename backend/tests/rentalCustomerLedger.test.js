import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRentalCustomerAccount } from '../../shared/rentalCustomerLedger.js';
import { RENTAL_DEFAULTS } from '../../shared/rentalMath.js';
import { CustomerLedgerService } from '../services/customerLedgerService.js';
import Customer from '../models/Customer.js';
import Invoice from '../models/Invoice.js';
import PaymentReceipt from '../models/PaymentReceipt.js';
import { RentalBooking, RentalLedgerEntry } from '../models/Rental.js';
const b = overrides => ({ _id: 'booking-1', booking_number: 'RNT-1', customer_id: 'customer-1', status: 'RETURNED', createdAt: '2026-06-01T00:00:00Z',
  policy: { ...RENTAL_DEFAULTS }, tax_enabled: false, items: [{ asset_number: 'AST-1', planned_start: '2026-06-03T00:00:00Z', planned_end: '2026-06-04T00:00:00Z', original_end: '2026-06-04T00:00:00Z', handed_over_at: '2026-06-03T00:00:00Z', returned_at: '2026-06-04T00:00:00Z', billing_mode: 'DAILY', rate: 300, extra_day_rate: 300 }], ...overrides });
const e = (type, amount, date = '2026-06-04T01:00:00Z', extra = {}) => ({ _id: `${type}-${date}`, booking_id: 'booking-1', receipt_number: `RCP-${type}`, type, amount, occurred_at: date, createdAt: date, notes: 'Test', payment_method: 'CASH', ...extra });
const balance = account => account.events.reduce((s, ev) => s + ev.debit - ev.credit, 0);
test('rent charges and payments appear together; deposit never reduces customer receivables', () => {
  const a = buildRentalCustomerAccount([b()], [e('PAYMENT', 100), e('DEPOSIT', 1000)]);
  assert.equal(balance(a), 200); assert.equal(a.summary.rental_due, 200); assert.equal(a.summary.rental_deposit_held, 1000);
  assert.equal(a.payments.length, 2); assert.ok(a.events.every(ev => ev.meta.booking_id === 'booking-1'));
  const deposit = a.events.find(ev => ev.event_type === 'RENTAL_DEPOSIT');
  assert.equal(deposit.debit, 0); assert.equal(deposit.credit, 0); assert.equal(deposit.display_amount, 1000);
});
test('security adjustment pays rent exactly once, refund settles only security liability', () => {
  const a = buildRentalCustomerAccount([b()], [e('PAYMENT', 100), e('DEPOSIT', 1000), e('DEPOSIT_APPLIED', 200), e('DEPOSIT_REFUND', 800)]);
  assert.equal(balance(a), 0); assert.equal(a.summary.rental_due, 0); assert.equal(a.summary.rental_deposit_held, 0); assert.equal(a.summary.rental_paid, 300);
});
test('future undispatched booking is a quote, not a ledger debit', () => {
  const booking = b(); booking.status = 'CONFIRMED'; booking.items[0].handed_over_at = null; booking.items[0].returned_at = null;
  const a = buildRentalCustomerAccount([booking], [e('PAYMENT', 100), e('DEPOSIT', 1000)]);
  assert.equal(a.summary.rental_total, 0); assert.equal(a.summary.rental_due, 0); assert.equal(a.summary.rental_advance_credit, 100); assert.equal(a.summary.rental_refund_due, 0); assert.equal(balance(a), -100);
});
test('rental charges, discounts and exclusive tax reconcile to one exact debit', () => {
  const a = buildRentalCustomerAccount([b({ tax_enabled: true, is_tax_inclusive: false })], [e('CHARGE', 100), e('DISCOUNT', 20), e('PAYMENT', 100)]);
  assert.equal(a.summary.rental_total, 452); assert.equal(balance(a), 352);
});
test('payment reversal preserves original and compensating entries, net zero', () => {
  const a = buildRentalCustomerAccount([b()], [e('PAYMENT', 100, '2026-06-04T01:00:00Z', { reversed_at: '2026-06-05T00:00:00Z' })]);
  assert.equal(balance(a), 300); assert.equal(a.summary.rental_due, 300); assert.equal(a.events.filter(ev => ev.category === 'PAYMENT').length, 2);
});
test('historical statement ignores later reversals and later payments', () => {
  const a = buildRentalCustomerAccount([b()], [e('PAYMENT', 100, '2026-06-04T01:00:00Z', { reversed_at: '2026-06-05T00:00:00Z' }), e('PAYMENT', 200, '2026-06-06T00:00:00Z')], '2026-06-04T23:59:59Z');
  assert.equal(balance(a), 200); assert.equal(a.summary.rental_due, 200);
});
test('cancellation shows cancellation charge and refund; future quoted rent is removed', () => {
  const booking = b({ status: 'CANCELLED' }); booking.items[0].handed_over_at = null;
  const a = buildRentalCustomerAccount([booking], [e('PAYMENT', 300), e('CHARGE', 100), e('PAYMENT_REFUND', 200)]);
  assert.equal(balance(a), 0); assert.equal(a.summary.rental_refund_due, 0);
});
test('active rent posts a clearly marked running estimate as of statement time', () => {
  const booking = b({ status: 'ACTIVE' }); booking.items[0].returned_at = null;
  const a = buildRentalCustomerAccount([booking], [], '2026-06-06T00:00:00Z');
  assert.equal(a.summary.rental_total, 900); assert.equal(a.events[0].event_type, 'RENTAL_RUNNING_ESTIMATE');
  assert.equal(+a.events[0].effective_date, +new Date('2026-06-06T00:00:00Z'));
});
test('customer ledger merges invoice and rental activity without changing invoice allocations', async t => {
  const shopId = 'shop-1', customerId = 'customer-1';
  const query = result => ({ lean: async () => result, sort() { return this; }, populate() { return this; } });
  t.mock.method(Customer, 'findOne', filter => { assert.equal(filter.shop_id, shopId); return query({ _id: customerId, full_name: 'Customer', advance_balance: 0 }); });
  t.mock.method(Invoice, 'find', filter => { assert.equal(filter.shop_id, shopId); assert.equal(filter.customer_id, customerId); return query([{ _id: 'invoice-1', invoice_number: 'INV-1', invoice_date: '2026-06-01T00:00:00Z', total_amount: 1000, amount_paid: 200, amount_due: 800, payment_status: 'PARTIAL' }]); });
  t.mock.method(PaymentReceipt, 'find', filter => { assert.equal(filter.shop_id, shopId); return query([{ _id: 'receipt-1', receipt_number: 'REC-1', payment_date: '2026-06-02T00:00:00Z', amount: 200, payment_method: 'CASH', status: 'COMPLETED' }]); });
  t.mock.method(RentalBooking, 'find', filter => { assert.equal(filter.shop_id, shopId); assert.equal(filter.customer_id, customerId); return query([b()]); });
  t.mock.method(RentalLedgerEntry, 'find', filter => { assert.equal(filter.shop_id, shopId); assert.deepEqual(filter.booking_id.$in, ['booking-1']); return query([e('PAYMENT', 100), e('DEPOSIT', 1000)]); });
  const ledger = await CustomerLedgerService.getCustomerLedger({ shopId, customerId });
  assert.equal(ledger.summary.total_due, 800); assert.equal(ledger.summary.total_paid, 200);
  assert.equal(ledger.summary.rental_due, 200); assert.equal(ledger.summary.combined_due, 1000);
  assert.equal(ledger.summary.rental_deposit_held, 1000); assert.equal(ledger.statement.closing_balance, 1000);
  assert.equal(ledger.summary.last_payment.source, 'RENTAL');
  const historical = await CustomerLedgerService.getCustomerLedger({ shopId, customerId, endDate: '2026-06-02' });
  assert.equal(historical.statement.closing_balance, 800);
});
