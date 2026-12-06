import { calculateInvoiceTotals, roundCurrency } from './invoiceMath.js';

export const RENTAL_DEFAULTS = Object.freeze({
  billing_mode: 'DAILY', grace_minutes: 0, minimum_days: 1,
  early_return_policy: 'BOOKED', buffer_minutes: 0, terms: '',
});

export function rentalDays(start, end, graceMinutes = 0, minimumDays = 1) {
  const elapsed = new Date(end).getTime() - new Date(start).getTime();
  if (!Number.isFinite(elapsed) || elapsed < 0) throw new Error('Return must be after handover');
  return Math.max(minimumDays, Math.ceil(Math.max(0, elapsed - graceMinutes * 60000) / 86400000));
}

export function rentalItemCharge(item, policy = RENTAL_DEFAULTS, now = new Date()) {
  const plannedDays = rentalDays(item.planned_start, item.planned_end, 0, policy.minimum_days);
  const baseDays = rentalDays(item.planned_start, item.original_end || item.planned_end, 0, policy.minimum_days);
  const end = item.returned_at || (item.handed_over_at ? now : item.planned_end);
  const usedDays = rentalDays(item.handed_over_at || item.planned_start, end, policy.grace_minutes, policy.minimum_days);
  const days = policy.early_return_policy === 'ACTUAL' ? usedDays : Math.max(plannedDays, usedDays);
  const extraDays = Math.max(0, days - baseDays);
  const amount = item.billing_mode === 'PACKAGE'
    ? Number(item.rate) + extraDays * Number(item.extra_day_rate)
    : Math.min(days, baseDays) * Number(item.rate) + extraDays * Number(item.extra_day_rate);
  return { days, planned_days: plannedDays, extra_days: extraDays, amount: roundCurrency(amount) };
}

export function rentalSummary(booking, ledger = [], now = new Date()) {
  const cancelled = ['CANCELLED', 'NO_SHOW'].includes(booking.status);
  const items = booking.items.map(item => ({ ...item, calculation: rentalItemCharge(item, booking.policy, now) }));
  const active = ledger.filter(e => !e.reversed_at);
  const sum = type => roundCurrency(active.filter(e => e.type === type).reduce((v, e) => v + e.amount, 0));
  const rent = cancelled ? 0 : roundCurrency(items.reduce((v, i) => v + i.calculation.amount, 0));
  const charges = sum('CHARGE');
  const discount = sum('DISCOUNT');
  const paid = roundCurrency(sum('PAYMENT') + sum('DEPOSIT_APPLIED') - sum('PAYMENT_REFUND'));
  const totals = calculateInvoiceTotals({
    invoice: { is_tax_inclusive: booking.is_tax_inclusive, discount, amount_paid: paid },
    items: [{ quantity: 1, selling_price: rent + charges }],
    ...(booking.tax_enabled ? {} : { taxRate: 0 }),
  });
  const depositHeld = roundCurrency(sum('DEPOSIT') - sum('DEPOSIT_APPLIED') - sum('DEPOSIT_REFUND'));
  const refundDue = roundCurrency(Math.max(0, paid - totals.total_amount));
  const overdue = items.some(i => i.handed_over_at && !i.returned_at && new Date(i.planned_end) < new Date(now));
  return { ...totals, items, rent, charges, deposit_held: depositHeld, refund_due: refundDue, overdue,
    payment_status: refundDue > 0 ? 'REFUND_PENDING' : totals.total_amount === 0 ? 'PAID' : totals.payment_status,
    actual_days: items.reduce((v, i) => v + (i.handed_over_at ? rentalDays(i.handed_over_at, i.returned_at || now, 0, 1) : 0), 0),
  };
}

// Half-open intervals: a return at 10:00 permits the next pickup at 10:00 (plus buffer).
export function rentalIntervalsOverlap(startA, endA, startB, endB, bufferMinutes = 0) {
  const buffer = bufferMinutes * 60000;
  return +new Date(startA) < +new Date(endB) + buffer && +new Date(startB) < +new Date(endA) + buffer;
}
