import { rentalSummary } from './rentalMath.js';
import { roundCurrency } from './invoiceMath.js';

/** Project the rental account into the customer's receivables statement.
 * Security stays a separate liability. Quote-only future rent is not customer debt.
 * One authoritative charge total avoids per-line tax/rounding differences.
 */
export function buildRentalCustomerAccount(bookings, ledger, asOf = new Date(), status = 'ALL') {
  const events = [], payments = [], summaries = [];
  const until = +new Date(asOf);
  for (const booking of bookings) {
    const entries = ledger.filter(e => String(e.booking_id) === String(booking._id) && +new Date(e.occurred_at) <= until);
    const effective = entries.map(e => ({ ...e, reversed_at: e.reversed_at && +new Date(e.reversed_at) <= until ? e.reversed_at : null }));
    const items = booking.items.filter(i => i.handed_over_at && +new Date(i.handed_over_at) <= until).map(i => ({ ...i, returned_at: i.returned_at && +new Date(i.returned_at) <= until ? i.returned_at : null }));
    const s = rentalSummary({ ...booking, items }, effective, asOf);
    if (status && status !== 'ALL' && s.payment_status !== status.toUpperCase()) continue;
    const settled = ['RETURNED', 'CLOSED', 'CANCELLED', 'NO_SHOW'].includes(booking.status);
    summaries.push({ booking_id: booking._id, booking_number: booking.booking_number, ...s, refund_due: settled ? s.refund_due : 0, advance_credit: settled ? 0 : s.refund_due });
    const common = { entity_id: booking._id, booking_id: booking._id, excess_exchange_credit: 0,
      meta: { source: 'RENTAL', booking_id: booking._id, booking_number: booking.booking_number },
    };
    if (s.total_amount > 0) {
      const returned = items.length && items.every(i => i.returned_at);
      const effectiveDate = returned ? new Date(Math.max(...items.map(i => +new Date(i.returned_at)))) : items.length ? new Date(asOf) : new Date(Math.max(+new Date(booking.createdAt || asOf), ...effective.filter(e => !e.reversed_at && ['CHARGE', 'DISCOUNT'].includes(e.type)).map(e => +new Date(e.occurred_at))));
      events.push({ ...common, _id: `rental_charge_${booking._id}`, category: 'RENTAL', event_type: returned || settled ? 'RENTAL_CHARGES' : 'RENTAL_RUNNING_ESTIMATE',
        reference_number: booking.booking_number, effective_date: effectiveDate, createdAt: booking.createdAt || effectiveDate,
        description: `${booking.booking_number} rental charges${!returned && !settled && items.length ? ' (running estimate)' : ''}: ${items.map(i => i.asset_number).join(', ') || 'additional charges'}; includes charges, tax and discounts`,
        debit: s.total_amount, credit: 0, payment_status: s.payment_status,
      });
    }
    for (const entry of entries) {
      const security = ['DEPOSIT', 'DEPOSIT_REFUND'].includes(entry.type);
      const credit = ['PAYMENT', 'DEPOSIT_APPLIED'].includes(entry.type) ? entry.amount : 0;
      const debit = entry.type === 'PAYMENT_REFUND' ? entry.amount : 0;
      const posting = credit > 0 || debit > 0;
      const event = { ...common, _id: `rental_${entry._id}`, category: posting && entry.type !== 'DEPOSIT_APPLIED' ? 'PAYMENT' : security ? 'RENTAL_DEPOSIT' : 'RENTAL',
        event_type: `RENTAL_${entry.type}`, effective_date: new Date(entry.occurred_at), createdAt: entry.createdAt || entry.occurred_at,
        reference_number: entry.receipt_number, description: `${booking.booking_number} · ${entry.type.replaceAll('_', ' ')} · ₹${entry.amount} · ${entry.notes}${security ? ' (security only; separate from rent)' : !posting ? ' (included in rental charge total)' : ''}`,
        debit, credit, display_amount: entry.amount, is_security_deposit: security,
        payment_status: 'COMPLETED', payment_mode: entry.payment_method, recorded_by: entry.recorded_by,
        meta: { ...common.meta, rental_entry_id: entry._id, reference: entry.reference, notes: entry.notes, deposit_effect: entry.type === 'DEPOSIT' ? entry.amount : ['DEPOSIT_REFUND', 'DEPOSIT_APPLIED'].includes(entry.type) ? -entry.amount : 0 },
      };
      events.push(event);
      if (entry.reversed_at && +new Date(entry.reversed_at) <= until) events.push({ ...event, _id: `${event._id}_reversal`, event_type: 'RENTAL_ENTRY_REVERSED', effective_date: new Date(entry.reversed_at), createdAt: entry.reversed_at,
        debit: credit, credit: debit, payment_status: 'REVERSED', description: `Reversal · ${event.description} · ${entry.reversal_reason || 'Correction'}`,
        meta: { ...event.meta, deposit_effect: -event.meta.deposit_effect },
      });
      if (['PAYMENT', 'PAYMENT_REFUND', 'DEPOSIT', 'DEPOSIT_REFUND'].includes(entry.type)) payments.push({ ...entry, reversed_at: entry.reversed_at && +new Date(entry.reversed_at) <= until ? entry.reversed_at : null, booking_number: booking.booking_number, source: 'RENTAL', booking_id: booking._id });
    }
  }
  const total = key => roundCurrency(summaries.reduce((sum, s) => sum + s[key], 0));
  return { events, payments, bookings: summaries, summary: {
    rental_total: total('total_amount'), rental_paid: total('amount_paid'), rental_due: total('amount_due'),
    rental_deposit_held: total('deposit_held'), rental_refund_due: total('refund_due'), rental_advance_credit: total('advance_credit'),
    rental_bookings: summaries.length,
  } };
}
