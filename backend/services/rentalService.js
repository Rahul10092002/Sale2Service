import mongoose from 'mongoose';
import { createHash } from 'node:crypto';
import Customer from '../models/Customer.js';
import InventoryItem from '../models/InventoryItem.js';
import InventoryAuditLog from '../models/InventoryAuditLog.js';
import InvoiceItem from '../models/InvoiceItem.js';
import { RentalProduct, RentalAsset, RentalBooking, RentalLedgerEntry, RentalAuditEvent, RentalCounter, RentalSettings, RentalOperation } from '../models/Rental.js';
import { RENTAL_DEFAULTS, rentalSummary, rentalIntervalsOverlap } from '../../shared/rentalMath.js';
import { roundCurrency } from '../../shared/invoiceMath.js';

export const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
export const scope = shop => ({ shop_id: shop, deleted_at: null });
export const id = value => mongoose.isValidObjectId(value) ? value : fail('Invalid record ID');
export const text = (v, max = 2000) => typeof v === 'string' ? v.trim().slice(0, max) : '';
export const amount = (v, minimum = 0) => {
  if (v === '' || v == null || typeof v === 'boolean' || !Number.isFinite(Number(v)) || Number(v) < minimum || Number(v) > 100000000) fail('Invalid amount');
  return roundCurrency(Number(v));
};
export const date = v => { const d = new Date(v); if (!v || !Number.isFinite(+d)) fail('Invalid date / time'); return d; };
export const images = v => {
  if (!Array.isArray(v) || v.length > 10 || v.some(url => typeof url !== 'string' || !/^https:\/\//i.test(url) || url.length > 2000)) fail('Use up to 10 uploaded HTTPS images');
  return v;
};
const list = v => Array.isArray(v) && v.length <= 50 ? v.map(s => text(s, 160)).filter(Boolean) : fail('Invalid accessories list');
const liveStatuses = ['CONFIRMED', 'ACTIVE', 'PARTIAL_RETURN'];
const int = (v, min, max) => Number.isInteger(Number(v)) && Number(v) >= min && Number(v) <= max ? Number(v) : fail('Invalid policy value');
export const policy = data => ({
  grace_minutes: int(data.grace_minutes ?? 0, 0, 1440), minimum_days: int(data.minimum_days ?? 1, 1, 365),
  buffer_minutes: int(data.buffer_minutes ?? 0, 0, 10080),
  early_return_policy: ['BOOKED', 'ACTUAL'].includes(data.early_return_policy) ? data.early_return_policy : fail('Invalid early return policy'),
  terms: text(data.terms, 5000),
});

export async function number(shop, kind, session) {
  const counter = await RentalCounter.findOneAndUpdate({ shop_id: shop, kind }, { $inc: { sequence: 1 } }, { upsert: true, new: true, session });
  return `${kind}-${String(counter.sequence).padStart(6, '0')}`;
}
export async function audit(user, action, details, session, bookingId = null, assetId = null) {
  await RentalAuditEvent.create([{ shop_id: user.shopId, user_id: user.userId, action, details, booking_id: bookingId, asset_id: assetId }], { session });
}

// All mutations require an idempotency key. Results are committed with the mutation.
export async function mutate(req, fn) {
  const key = req.get('Idempotency-Key');
  if (!key || !/^[\w-]{16,100}$/.test(key)) fail('A valid Idempotency-Key is required');
  const fingerprint = createHash('sha256').update(JSON.stringify([req.method, req.originalUrl, req.body])).digest('hex');
  const user = req.user;
  for (let attempt = 0; attempt < 3; attempt++) {
    const session = await mongoose.startSession();
    try {
      let result;
      await session.withTransaction(async () => {
        const previous = await RentalOperation.findOne({ shop_id: user.shopId, key }).session(session);
        if (previous) {
          if (previous.fingerprint !== fingerprint) fail('This request key was already used for another action', 409);
          result = previous.result; return;
        }
        result = await fn(session);
        await RentalOperation.create([{ shop_id: user.shopId, key, fingerprint, result }], { session });
      });
      return result;
    } catch (err) {
      if (err.code === 11000 && attempt < 2) continue;
      throw err;
    } finally { await session.endSession(); }
  }
}

export async function lockAsset(shop, assetId, session) {
  const asset = await RentalAsset.findOneAndUpdate({ ...scope(shop), _id: id(assetId) }, { $inc: { lock_version: 1 } }, { new: true, session });
  if (!asset) fail('Rental asset not found', 404);
  return asset;
}

export async function assertAvailable(shop, asset, start, end, bookingId, buffer, session, allowCurrent = false) {
  if (['RETIRED', 'MAINTENANCE'].includes(asset.status)) fail(`${asset.asset_number} is ${asset.status.toLowerCase()}`, 409);
  if (asset.status === 'OUT' && (!allowCurrent || String(asset.current_booking_id) !== String(bookingId))) {
    // An overdue physical unit has no reliable future availability until returned.
    const current = await RentalBooking.findOne({ ...scope(shop), _id: asset.current_booking_id }).session(session);
    const item = current?.items.find(i => String(i.asset_id) === String(asset._id) && !i.returned_at);
    if (!item || new Date(item.planned_end) <= new Date() || new Date(start) < new Date(item.planned_end)) fail(`${asset.asset_number} is still with another customer`, 409);
  }
  const bookings = await RentalBooking.find({ ...scope(shop), status: { $in: liveStatuses },
    ...(bookingId ? { _id: { $ne: bookingId } } : {}), 'items.asset_id': asset._id,
  }).session(session);
  for (const b of bookings) for (const i of b.items) {
    if (String(i.asset_id) === String(asset._id) && !i.returned_at && rentalIntervalsOverlap(start, end, i.handed_over_at || i.planned_start, i.planned_end, Math.max(buffer, b.policy.buffer_minutes))) {
      fail(`${asset.asset_number} conflicts with booking ${b.booking_number}`, 409);
    }
  }
}

export async function createProduct(user, body, session) {
  if (!text(body.name, 160)) fail('Product name is required');
  const [p] = await RentalProduct.create([{ shop_id: user.shopId, name: text(body.name, 160), category: text(body.category, 100),
    brand: text(body.brand, 100), model: text(body.model, 100), images: images(body.images || []),
    daily_rate: amount(body.daily_rate), extra_day_rate: amount(body.extra_day_rate ?? body.daily_rate), deposit: amount(body.deposit ?? 0),
  }], { session });
  await audit(user, 'PRODUCT_CREATED', { product_id: p._id, name: p.name }, session);
  return p.toObject();
}

export async function createAssets(user, body, session) {
  let product;
  if (body.product_id) product = await RentalProduct.findOne({ ...scope(user.shopId), _id: id(body.product_id) }).session(session);
  else product = await createProduct(user, body.product || {}, session);
  if (!product) fail('Rental product not found', 404);
  const quantity = int(body.quantity ?? 1, 1, 100);
  if ((body.asset_number || body.inventory_item_id || body.serial_number) && quantity !== 1) fail('Custom number, serial and inventory links require a single unit');
  const assets = [];
  for (let n = 0; n < quantity; n++) {
    let assetNumber = text(body.asset_number, 50).toUpperCase();
    if (!assetNumber) {
      do { assetNumber = await number(user.shopId, 'AST', session); }
      while (await RentalAsset.exists({ shop_id: user.shopId, asset_number: assetNumber }).session(session));
    }
    if (!/^[A-Z0-9][A-Z0-9_/-]{0,49}$/.test(assetNumber)) fail('Asset number may contain letters, numbers, -, / and _');
    const asset = new RentalAsset({ shop_id: user.shopId, product_id: product._id, asset_number: assetNumber,
      serial_number: text(body.serial_number, 100), images: images(body.images || []), accessories: list(body.accessories || []),
      notes: text(body.notes), purchase_price: amount(body.purchase_price ?? 0),
      purchase_date: body.purchase_date ? date(body.purchase_date) : undefined,
    });
    if (!body.inventory_item_id && asset.serial_number) {
      const inventory = await InventoryItem.exists({ ...scope(user.shopId), serial_number: asset.serial_number }).session(session);
      if (inventory) fail('This serial already exists in Purchases. Link its in-stock unit instead.', 409);
      const sold = await InvoiceItem.exists({ ...scope(user.shopId), serial_number: asset.serial_number }).session(session);
      if (sold) fail('This serial belongs to an existing sales record. Check the purchase / return record before renting it.', 409);
    }
    if (body.inventory_item_id) {
      const inventory = await InventoryItem.findOneAndUpdate({ ...scope(user.shopId), _id: id(body.inventory_item_id), status: 'IN_STOCK', rental_asset_id: null },
        { $set: { rental_asset_id: asset._id } }, { new: true, session });
      if (!inventory) fail('Choose an unassigned in-stock inventory unit', 409);
      asset.inventory_item_id = inventory._id;
      asset.serial_number = inventory.serial_number;
      asset.purchase_price = inventory.purchase_price;
      asset.purchase_date = inventory.purchase_date;
      await InventoryAuditLog.create([{ shop_id: user.shopId, inventory_item_id: inventory._id, user_id: user.userId,
        action: 'RENTAL_ASSIGNED', new_state: { rental_asset_id: asset._id }, notes: `Reserved for rental as ${assetNumber}`,
      }], { session });
    }
    await asset.save({ session });
    await audit(user, 'ASSET_CREATED', { asset_number: assetNumber }, session, null, asset._id);
    assets.push(asset.toObject());
  }
  return { assets };
}

export async function createBooking(user, body, session) {
  const customer = await Customer.findOne({ ...scope(user.shopId), _id: id(body.customer_id) }).session(session);
  if (!customer) fail('Customer not found', 404);
  if (!Array.isArray(body.items) || !body.items.length || body.items.length > 50) fail('Select 1–50 rental units');
  if (new Set(body.items.map(i => String(i.asset_id))).size !== body.items.length) fail('The same unit cannot appear twice');
  const settings = await RentalSettings.findOne({ shop_id: user.shopId }).session(session).lean();
  const booking = new RentalBooking({ shop_id: user.shopId, customer_id: customer._id, created_by: user.userId,
    booking_number: await number(user.shopId, 'RNT', session), status: body.status === 'DRAFT' ? 'DRAFT' : 'CONFIRMED',
    policy: policy(settings || RENTAL_DEFAULTS), deposit_required: amount(body.deposit_required ?? 0),
    tax_enabled: body.tax_enabled === true, is_tax_inclusive: body.is_tax_inclusive !== false,
    delivery_method: body.delivery_method === 'DELIVERY' ? 'DELIVERY' : 'PICKUP', delivery_address: text(body.delivery_address), notes: text(body.notes),
  });
  // Stable lock order reduces deadlocks when reserving multiple units.
  const sorted = [...body.items].sort((a, b) => String(a.asset_id).localeCompare(String(b.asset_id)));
  for (const input of sorted) {
    const asset = await lockAsset(user.shopId, input.asset_id, session);
    const product = await RentalProduct.findOne({ ...scope(user.shopId), _id: asset.product_id }).session(session);
    if (!product) fail('Product no longer available');
    const start = date(input.planned_start), end = date(input.planned_end);
    if (end <= start) fail('Expected return must be after pickup');
    if (booking.status === 'CONFIRMED') await assertAvailable(user.shopId, asset, start, end, null, booking.policy.buffer_minutes, session);
    // Pricing defaults are authoritative; custom pricing uses a separate permission on the route.
    if (!['DAILY', 'PACKAGE'].includes(input.billing_mode || 'DAILY')) fail('Invalid billing mode');
    booking.items.push({ asset_id: asset._id, asset_number: asset.asset_number, product_name: product.name,
      planned_start: start, planned_end: end, original_end: end, billing_mode: input.billing_mode || 'DAILY',
      rate: amount(input.rate ?? product.daily_rate), extra_day_rate: amount(input.extra_day_rate ?? product.extra_day_rate),
    });
  }
  await booking.save({ session });
  await audit(user, 'BOOKING_CREATED', { status: booking.status }, session, booking._id);
  return { booking_id: booking._id };
}

export async function bookingDetails(shop, bookingId, session = null) {
  const booking = await RentalBooking.findOne({ ...scope(shop), _id: id(bookingId) }).session(session).lean();
  if (!booking) fail('Booking not found', 404);
  const customer = await Customer.findOne({ _id: booking.customer_id, shop_id: shop }).select('full_name whatsapp_number address deleted_at').session(session).lean();
  const ledger = await RentalLedgerEntry.find({ shop_id: shop, booking_id: booking._id }).sort({ createdAt: 1 }).session(session).lean();
  const history = await RentalAuditEvent.find({ shop_id: shop, booking_id: booking._id }).sort({ createdAt: -1 }).limit(200).session(session).lean();
  return { ...booking, customer, ledger, history, summary: rentalSummary(booking, ledger) };
}

export async function bookingAction(user, bookingId, action, body, session) {
  const b = await RentalBooking.findOneAndUpdate({ ...scope(user.shopId), _id: id(bookingId) }, { $inc: { lock_version: 1 } }, { new: true, session });
  if (!b) fail('Booking not found', 404);
  if (['CLOSED', 'CANCELLED', 'NO_SHOW'].includes(b.status)) fail('This booking is no longer editable', 409);
  if (body.item_ids && (!Array.isArray(body.item_ids) || body.item_ids.some(v => typeof v !== 'string'))) fail('Invalid booking item selection');
  const items = body.item_ids ? b.items.filter(i => body.item_ids.includes(String(i._id))) : b.items;
  if (!items.length || (body.item_ids && (new Set(body.item_ids).size !== body.item_ids.length || items.length !== body.item_ids.length))) fail('Select valid booking items');
  const now = new Date();
  if (action === 'confirm') {
    if (b.status !== 'DRAFT') fail('Only draft bookings can be confirmed');
    for (const i of [...b.items].sort((a, c) => String(a.asset_id).localeCompare(String(c.asset_id)))) {
      const a = await lockAsset(user.shopId, i.asset_id, session);
      await assertAvailable(user.shopId, a, i.planned_start, i.planned_end, b._id, b.policy.buffer_minutes, session);
    }
    b.status = 'CONFIRMED';
  } else if (action === 'handover' || action === 'return') {
    if (!liveStatuses.includes(b.status)) fail('Confirm the booking before handover / return');
    const occurred = date(body.occurred_at);
    if (occurred > now) fail('Actual handover / return cannot be in the future');
    for (const i of [...items].sort((a, c) => String(a.asset_id).localeCompare(String(c.asset_id)))) {
      const a = await lockAsset(user.shopId, i.asset_id, session);
      if (action === 'handover') {
        if (i.handed_over_at || i.returned_at) fail(`${i.asset_number} was already handed over`);
        if (occurred >= i.planned_end) fail('Extend the booking before handing over after the expected return time');
        if (a.status !== 'AVAILABLE') fail(`${i.asset_number} is not physically available`, 409);
        await assertAvailable(user.shopId, a, occurred, i.planned_end, b._id, b.policy.buffer_minutes, session);
        i.handed_over_at = occurred; i.handover_notes = text(body.notes); i.handover_images = images(body.images || []);
        i.accessories_out = list(body.accessories || []);
        a.status = 'OUT'; a.current_booking_id = b._id;
      } else {
        if (!i.handed_over_at || i.returned_at) fail(`${i.asset_number} is not awaiting return`);
        if (occurred < i.handed_over_at) fail('Return cannot be before handover');
        if (!['GOOD', 'DAMAGED', 'MISSING_ACCESSORIES'].includes(body.condition)) fail('Select return condition');
        i.returned_at = occurred; i.return_notes = text(body.notes); i.return_images = images(body.images || []);
        i.accessories_in = list(body.accessories || []); i.return_condition = body.condition;
        a.status = body.condition === 'GOOD' ? 'AVAILABLE' : 'MAINTENANCE'; a.current_booking_id = null;
      }
      await a.save({ session });
      await audit(user, action.toUpperCase(), { occurred_at: occurred, notes: text(body.notes), condition: body.condition }, session, b._id, a._id);
    }
    b.status = b.items.every(i => i.returned_at) ? 'RETURNED' : b.items.some(i => i.returned_at) ? 'PARTIAL_RETURN' : 'ACTIVE';
  } else if (action === 'replace') {
    if (!liveStatuses.includes(b.status) || items.length !== 1 || items[0].handed_over_at) fail('Select one unit that has not been handed over');
    const i = items[0], replacementId = id(body.asset_id);
    if (b.items.some(row => String(row.asset_id) === String(replacementId))) fail('Replacement unit is already in this booking');
    const assetIds = [String(i.asset_id), String(replacementId)].sort();
    let replacement;
    for (const assetId of assetIds) {
      const a = await lockAsset(user.shopId, assetId, session);
      if (assetId === String(replacementId)) replacement = a;
    }
    await assertAvailable(user.shopId, replacement, i.planned_start, i.planned_end, b._id, b.policy.buffer_minutes, session);
    const product = await RentalProduct.findOne({ ...scope(user.shopId), _id: replacement.product_id }).session(session);
    if (!product) fail('Replacement product not found');
    await audit(user, 'UNIT_REPLACED', { previous_asset: i.asset_number, replacement_asset: replacement.asset_number, notes: text(body.notes) }, session, b._id, i.asset_id);
    i.asset_id = replacement._id; i.asset_number = replacement.asset_number; i.product_name = product.name;
    await audit(user, 'UNIT_ALLOCATED', { asset_number: replacement.asset_number }, session, b._id, replacement._id);
  } else if (action === 'reschedule') {
    if (!['DRAFT', 'CONFIRMED'].includes(b.status) || b.items.some(i => i.handed_over_at)) fail('Only undispatched bookings can be rescheduled');
    const start = date(body.planned_start), end = date(body.planned_end);
    if (end <= start) fail('Return must be after pickup');
    for (const i of [...b.items].sort((a, c) => String(a.asset_id).localeCompare(String(c.asset_id)))) {
      const a = await lockAsset(user.shopId, i.asset_id, session);
      if (b.status === 'CONFIRMED') await assertAvailable(user.shopId, a, start, end, b._id, b.policy.buffer_minutes, session);
      i.planned_start = start; i.planned_end = end; i.original_end = end;
    }
  } else if (action === 'extend') {
    if (!liveStatuses.includes(b.status)) fail('Only confirmed / active bookings can be extended');
    const end = date(body.planned_end);
    for (const i of [...items].sort((a, c) => String(a.asset_id).localeCompare(String(c.asset_id)))) {
      if (i.returned_at || end <= i.planned_end) fail('New return must be later than the existing return');
      const a = await lockAsset(user.shopId, i.asset_id, session);
      await assertAvailable(user.shopId, a, i.handed_over_at || i.planned_start, end, b._id, b.policy.buffer_minutes, session, true);
      // Keep the original tariff boundary: extending must not turn extra-day rates into base rates.
      i.planned_end = end;
    }
  } else if (action === 'cancel' || action === 'no-show') {
    if (b.items.some(i => i.handed_over_at)) fail('Return dispatched items instead of cancelling');
    if (!text(body.notes)) fail('A reason is required');
    for (const i of b.items) await lockAsset(user.shopId, i.asset_id, session);
    b.status = action === 'cancel' ? 'CANCELLED' : 'NO_SHOW'; b.cancellation_reason = text(body.notes);
  } else if (action === 'close') {
    if (b.status !== 'RETURNED') fail('All units must be returned before closing');
    const ledger = await RentalLedgerEntry.find({ shop_id: user.shopId, booking_id: b._id }).session(session).lean();
    const s = rentalSummary(b.toObject(), ledger);
    if (s.amount_due || s.refund_due || s.deposit_held) fail('Settle outstanding rent, refunds and deposit before closing');
    b.status = 'CLOSED';
  } else fail('Unknown booking action');
  await b.save({ session });
  await audit(user, action.toUpperCase(), { item_ids: items.map(i => i._id), notes: text(body.notes), planned_end: body.planned_end }, session, b._id);
  return { booking_id: b._id };
}

export async function ledgerAction(user, bookingId, body, session, reverseId = null) {
  const b = await RentalBooking.findOneAndUpdate({ ...scope(user.shopId), _id: id(bookingId) }, { $inc: { lock_version: 1 } }, { new: true, session });
  if (!b) fail('Booking not found', 404);
  if (b.status === 'CLOSED') fail('Closed bookings cannot be changed');
  const ledger = await RentalLedgerEntry.find({ shop_id: user.shopId, booking_id: b._id }).session(session).lean();
  const summary = rentalSummary(b.toObject(), ledger);
  if (!text(body.notes)) fail('A description / reason is required');
  if (reverseId) {
    const entry = ledger.find(e => String(e._id) === String(id(reverseId)));
    if (!entry || entry.reversed_at) fail('Entry not found or already reversed');
    const after = rentalSummary(b.toObject(), ledger.filter(e => String(e._id) !== String(entry._id)));
    if (after.deposit_held < 0 || after.amount_paid < 0) fail('Reverse dependent adjustments / refunds first');
    await RentalLedgerEntry.updateOne({ _id: entry._id, shop_id: user.shopId }, { $set: { reversed_at: new Date(), reversed_by: user.userId, reversal_reason: text(body.notes) } }, { session });
    await audit(user, 'LEDGER_REVERSED', { entry_id: entry._id, reason: text(body.notes) }, session, b._id);
  } else {
    const type = body.type, value = amount(body.amount, 0.01);
    if (!['PAYMENT', 'DEPOSIT', 'CHARGE', 'DISCOUNT', 'DEPOSIT_APPLIED', 'DEPOSIT_REFUND', 'PAYMENT_REFUND'].includes(type)) fail('Invalid ledger type');
    const cancelled = ['CANCELLED', 'NO_SHOW'].includes(b.status);
    if (cancelled && ['PAYMENT', 'DEPOSIT'].includes(type)) fail('Cannot collect new payments for a cancelled booking');
    if (['DEPOSIT_APPLIED', 'DEPOSIT_REFUND'].includes(type) && value > summary.deposit_held) fail('Amount exceeds held deposit');
    if (type === 'DEPOSIT_APPLIED' && value > summary.amount_due) fail('Deposit adjustment exceeds rent due');
    if (type === 'PAYMENT_REFUND' && value > summary.refund_due) fail('Refund exceeds excess rent payment');
    if (type === 'DISCOUNT' && value > roundCurrency(summary.total_amount)) fail('Discount exceeds remaining charges');
    if (type === 'PAYMENT' && value > summary.amount_due) fail('Payment exceeds rent due; record security as Deposit');
    const occurred = body.occurred_at ? date(body.occurred_at) : new Date();
    if (occurred > new Date()) fail('Payment date cannot be in the future');
    const receipt = await number(user.shopId, 'RCP', session);
    await RentalLedgerEntry.create([{ shop_id: user.shopId, booking_id: b._id, receipt_number: receipt, type, amount: value,
      payment_method: body.payment_method || 'CASH', reference: text(body.reference, 160), notes: text(body.notes),
      occurred_at: occurred, recorded_by: user.userId,
    }], { session });
    await audit(user, 'LEDGER_POSTED', { receipt_number: receipt, type, amount: value, notes: text(body.notes) }, session, b._id);
  }
  return { booking_id: b._id };
}
