import { Router } from 'express';
import mongoose from 'mongoose';
import { authenticate, checkPermission } from '../middleware/auth.js';
import { strictMutationRateLimiter } from '../middleware/rateLimiter.js';
import { uploadImageMemory, handleMulterError } from '../middleware/upload.js';
import fileUploadController from '../controllers/fileUploadController.js';
import Customer from '../models/Customer.js';
import InventoryItem from '../models/InventoryItem.js';
import { RentalProduct, RentalAsset, RentalBooking, RentalLedgerEntry, RentalAuditEvent, RentalSettings } from '../models/Rental.js';
import { rentalSummary, RENTAL_DEFAULTS } from '../../shared/rentalMath.js';
import { roundCurrency } from '../../shared/invoiceMath.js';
import { mutate, scope, id, text, date, amount, images, policy, fail, audit, lockAsset, assertAvailable, createProduct, createAssets, createBooking, bookingDetails, bookingAction, ledgerAction } from '../services/rentalService.js';

const router = Router();
router.use(authenticate);
router.use(checkPermission('rentals_view'));
const run = fn => async (req, res) => {
  try { res.json({ success: true, data: await fn(req) }); }
  catch (e) {
    const status = e.status || (e.code === 11000 ? 409 : ['ValidationError', 'CastError'].includes(e.name) ? 400 : 500);
    res.status(status).json({ success: false, message: e.code === 11000 ? 'This number or request already exists. Please retry.' : status < 500 ? e.message : 'Rental operation failed. Please retry or contact support.' });
  }
};
const write = (permission, fn) => [checkPermission(permission), strictMutationRateLimiter, run(req => mutate(req, session => fn(req, session)))];
const paging = req => {
  const page = Math.max(1, Math.min(100000, parseInt(req.query.page, 10) || 1));
  const limit = Math.max(1, Math.min(100, parseInt(req.query.limit, 10) || 30));
  return { page, limit, skip: (page - 1) * limit };
};
const escaped = v => text(v, 100).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

router.get('/settings', run(async req => await RentalSettings.findOne({ shop_id: req.user.shopId }).lean() || RENTAL_DEFAULTS));
router.put('/settings', ...write('rentals_settings', async (req, session) => {
  const values = policy(req.body);
  const result = await RentalSettings.findOneAndUpdate({ shop_id: req.user.shopId }, { $set: values }, { upsert: true, new: true, session, runValidators: true });
  await audit(req.user, 'SETTINGS_UPDATED', values, session);
  return result.toObject();
}));
router.get('/customers', run(async req => {
  if (text(req.query.search, 100).length < 3) return { customers: [] };
  const query = { ...scope(req.user.shopId) };
  const term = text(req.query.search, 100);
  let phone = term.replace(/\D/g, '');
  if (phone.length === 12 && phone.startsWith('91')) phone = phone.slice(2);
  else if (phone.length === 11 && phone.startsWith('0')) phone = phone.slice(1);
  query.$or = [{ full_name: new RegExp(escaped(term), 'i') }, ...(phone.length >= 3 ? [{ whatsapp_number: new RegExp(phone) }] : [])];
  return { customers: await Customer.find(query).select('full_name whatsapp_number address').sort({ full_name: 1 }).limit(30).lean() };
}));
router.get('/inventory', checkPermission('inventory_view'), run(async req => {
  const query = { ...scope(req.user.shopId), status: 'IN_STOCK', rental_asset_id: null };
  if (req.query.search) query.$or = [{ product_name: new RegExp(escaped(req.query.search), 'i') }, { serial_number: new RegExp(escaped(req.query.search), 'i') }];
  return { items: await InventoryItem.find(query).select('product_name serial_number purchase_price').limit(30).lean() };
}));
router.get('/products', run(async req => ({ products: await RentalProduct.find(scope(req.user.shopId)).sort({ name: 1 }).limit(1000).lean() })));
router.post('/products', ...write('rentals_manage', (req, session) => createProduct(req.user, req.body, session)));
router.put('/products/:id', ...write('rentals_price', async (req, session) => {
  const p = await RentalProduct.findOne({ ...scope(req.user.shopId), _id: id(req.params.id) }).session(session);
  if (!p) fail('Product not found', 404);
  if (!text(req.body.name)) fail('Product name is required');
  for (const key of ['name', 'category', 'brand', 'model']) p[key] = text(req.body[key], 160);
  for (const key of ['daily_rate', 'extra_day_rate', 'deposit']) p[key] = amount(req.body[key]);
  p.images = images(req.body.images || []);
  await p.save({ session });
  await audit(req.user, 'PRODUCT_UPDATED', { product_id: p._id }, session);
  return p.toObject();
}));
router.post('/images', checkPermission('rentals_operate'), strictMutationRateLimiter, uploadImageMemory.array('product_images', 10), handleMulterError, (req, res) => fileUploadController.uploadProductImage(req, res));

router.get('/assets', run(async req => {
  const { page, limit, skip } = paging(req), shop = req.user.shopId;
  const query = { ...scope(shop) };
  if (req.query.search) query.$or = [{ asset_number: new RegExp(escaped(req.query.search), 'i') }, { serial_number: new RegExp(escaped(req.query.search), 'i') }];
  if (req.query.product_id) query.product_id = id(req.query.product_id);
  if (req.query.status) query.status = text(req.query.status, 30);
  const [assets, total] = await Promise.all([
    RentalAsset.find(query).populate({ path: 'product_id', match: scope(shop) }).sort({ asset_number: 1 }).skip(skip).limit(limit).lean(),
    RentalAsset.countDocuments(query),
  ]);
  const availability = req.query.start || req.query.end;
  let start, end;
  if (availability) { start = date(req.query.start); end = date(req.query.end); if (end <= start) fail('Return must be after pickup'); }
  const bookings = await RentalBooking.find({ ...scope(shop), status: { $in: ['CONFIRMED', 'ACTIVE', 'PARTIAL_RETURN'] }, 'items.asset_id': { $in: assets.map(a => a._id) } }).select('booking_number customer_id items policy').lean();
  const now = new Date();
  const settings = await RentalSettings.findOne({ shop_id: shop }).lean() || RENTAL_DEFAULTS;
  return { assets: assets.map(a => {
    const reservations = bookings.flatMap(b => b.items.filter(i => String(i.asset_id) === String(a._id) && !i.returned_at).map(i => ({ ...i, booking_id: b._id, booking_number: b.booking_number, buffer_minutes: b.policy.buffer_minutes })));
    const conflicts = reservations.filter(i => {
      if (!availability) return i.handed_over_at && new Date(i.planned_end) < now;
      const buffer = Math.max(settings.buffer_minutes, i.buffer_minutes) * 60000;
      return (i.handed_over_at && new Date(i.planned_end) < now) || (+start < +new Date(i.planned_end) + buffer && +end + buffer > +new Date(i.handed_over_at || i.planned_start));
    });
    return { ...a, reservations, conflicts, available: !['MAINTENANCE', 'RETIRED'].includes(a.status) && !conflicts.length && (!availability ? a.status === 'AVAILABLE' : true) };
  }), total, page, limit };
}));
router.post('/assets', ...write('rentals_manage', (req, session) => createAssets(req.user, req.body, session)));
router.get('/assets/:id', run(async req => {
  const asset = await RentalAsset.findOne({ ...scope(req.user.shopId), _id: id(req.params.id) }).populate({ path: 'product_id', match: scope(req.user.shopId) }).lean();
  if (!asset) fail('Asset not found', 404);
  const bookings = await RentalBooking.find({ ...scope(req.user.shopId), 'items.asset_id': asset._id }).populate({ path: 'customer_id', match: { shop_id: req.user.shopId }, select: 'full_name whatsapp_number' }).sort({ createdAt: -1 }).limit(200).lean();
  const history = await RentalAuditEvent.find({ shop_id: req.user.shopId, asset_id: asset._id }).sort({ createdAt: -1 }).limit(200).lean();
  return { ...asset, bookings, history };
}));
router.put('/assets/:id', ...write('rentals_manage', async (req, session) => {
  const a = await lockAsset(req.user.shopId, req.params.id, session), b = req.body;
  if (b.status && b.status !== a.status) {
    if (a.status === 'OUT') fail('Return this unit before changing its status');
    if (!['AVAILABLE', 'MAINTENANCE', 'RETIRED'].includes(b.status)) fail('Invalid asset status');
    const reserved = await RentalBooking.exists({ ...scope(req.user.shopId), status: { $in: ['CONFIRMED', 'ACTIVE', 'PARTIAL_RETURN'] }, items: { $elemMatch: { asset_id: a._id, returned_at: null } } }).session(session);
    if (reserved && b.status !== 'AVAILABLE') fail('Move or cancel future bookings before blocking this unit');
    a.status = b.status;
  }
  if (b.images) a.images = images(b.images);
  if (b.notes !== undefined) a.notes = text(b.notes);
  if (b.accessories) {
    if (!Array.isArray(b.accessories) || b.accessories.length > 50) fail('Invalid accessories');
    a.accessories = b.accessories.map(v => text(v, 160));
  }
  await a.save({ session });
  await audit(req.user, 'ASSET_UPDATED', { status: a.status, notes: a.notes }, session, null, a._id);
  return a.toObject();
}));

router.get('/bookings', run(async req => {
  const { page, limit, skip } = paging(req), shop = req.user.shopId;
  const query = { ...scope(shop) };
  if (req.query.status) query.status = text(req.query.status, 30);
  if (req.query.customer_id) query.customer_id = id(req.query.customer_id);
  if (req.query.search) query.booking_number = new RegExp(escaped(req.query.search), 'i');
  if (req.query.start && req.query.end) query.items = { $elemMatch: { planned_start: { $lt: date(req.query.end) }, planned_end: { $gt: date(req.query.start) } } };
  if (req.query.overdue === 'true') { query.status = { $in: ['ACTIVE', 'PARTIAL_RETURN'] }; query.items = { $elemMatch: { handed_over_at: { $ne: null }, returned_at: null, planned_end: { $lt: new Date() } } }; }
  const [bookings, total] = await Promise.all([
    RentalBooking.find(query).populate({ path: 'customer_id', match: { shop_id: shop }, select: 'full_name whatsapp_number' }).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    RentalBooking.countDocuments(query),
  ]);
  const ledger = await RentalLedgerEntry.find({ shop_id: shop, booking_id: { $in: bookings.map(b => b._id) } }).lean();
  return { bookings: bookings.map(b => ({ ...b, summary: rentalSummary(b, ledger.filter(e => String(e.booking_id) === String(b._id))) })), total, page, limit };
}));
// Overriding rates/package pricing is restricted separately from creating bookings.
const customPrice = (req, res, next) => Array.isArray(req.body.items) && req.body.items.some(i => i.rate !== undefined || i.extra_day_rate !== undefined || i.billing_mode === 'PACKAGE') ? checkPermission('rentals_price')(req, res, next) : next();
router.post('/bookings', customPrice, ...write('rentals_create', (req, session) => createBooking(req.user, req.body, session)));
router.get('/bookings/:id', run(req => bookingDetails(req.user.shopId, req.params.id)));
router.post('/bookings/:id/actions/:action', ...write('rentals_operate', (req, session) => bookingAction(req.user, req.params.id, req.params.action, req.body, session)));
const ledgerPermission = (req, res, next) => checkPermission(
  ['DEPOSIT_REFUND', 'PAYMENT_REFUND'].includes(req.body.type) ? 'rentals_refund' : ['DISCOUNT', 'CHARGE'].includes(req.body.type) ? 'rentals_price' : 'rentals_payments',
)(req, res, next);
router.post('/bookings/:id/ledger', ledgerPermission, strictMutationRateLimiter, run(req => mutate(req, session => ledgerAction(req.user, req.params.id, req.body, session))));
router.post('/bookings/:id/ledger/:entryId/reverse', ...write('rentals_refund', (req, session) => ledgerAction(req.user, req.params.id, req.body, session, req.params.entryId)));

router.get('/overview', run(async req => {
  const shop = req.user.shopId;
  const counts = await RentalAsset.aggregate([{ $match: scope(new mongoose.Types.ObjectId(shop)) }, { $group: { _id: '$status', count: { $sum: 1 } } }]);
  const bookings = await RentalBooking.find({ ...scope(shop), status: { $ne: 'CLOSED' } }).lean();
  const ledger = await RentalLedgerEntry.find({ shop_id: shop, booking_id: { $in: bookings.map(b => b._id) } }).lean();
  const summaries = bookings.map(b => ({ ...b, summary: rentalSummary(b, ledger.filter(e => String(e.booking_id) === String(b._id))) }));
  const now = new Date();
  const dayKey = d => new Date(d).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  return { assets: Object.fromEntries(counts.map(c => [c._id, c.count])),
    overdue: summaries.filter(b => b.summary.overdue).length,
    pickups_today: summaries.filter(b => b.status === 'CONFIRMED' && b.items.some(i => !i.handed_over_at && dayKey(i.planned_start) === dayKey(now))).length,
    returns_today: summaries.filter(b => b.items.some(i => i.handed_over_at && !i.returned_at && dayKey(i.planned_end) === dayKey(now))).length,
    due: roundCurrency(summaries.reduce((v, b) => v + b.summary.amount_due, 0)),
    deposit_held: roundCurrency(summaries.reduce((v, b) => v + b.summary.deposit_held, 0)),
    refund_due: roundCurrency(summaries.reduce((v, b) => v + b.summary.refund_due, 0)),
  };
}));
router.get('/reports', checkPermission('rentals_reports'), run(async req => {
  const start = date(req.query.start), end = date(req.query.end);
  if (end <= start || end - start > 367 * 86400000) fail('Choose a report period of up to one year');
  const bookings = await RentalBooking.find(scope(req.user.shopId)).lean();
  const ledger = await RentalLedgerEntry.find({ shop_id: req.user.shopId, reversed_at: null }).lean();
  const period = ledger.filter(e => new Date(e.occurred_at) >= start && new Date(e.occurred_at) < end);
  const sum = type => roundCurrency(period.filter(e => e.type === type).reduce((v, e) => v + e.amount, 0));
  const summaries = bookings.map(b => ({ booking_id: b._id, booking_number: b.booking_number, status: b.status, summary: rentalSummary(b, ledger.filter(e => String(e.booking_id) === String(b._id))) }));
  const utilization = new Map();
  for (const b of bookings) for (const i of b.items) {
    if (!i.handed_over_at) continue;
    const from = Math.max(+start, +new Date(i.handed_over_at)), to = Math.min(+end, +new Date(i.returned_at || new Date()));
    if (to <= from) continue;
    const row = utilization.get(String(i.asset_id)) || { asset_number: i.asset_number, product_name: i.product_name, hours: 0 };
    row.hours = roundCurrency(row.hours + (to - from) / 3600000); utilization.set(String(i.asset_id), row);
  }
  return { start, end, rental_collections: sum('PAYMENT'), rental_refunds: sum('PAYMENT_REFUND'),
    net_collections: roundCurrency(sum('PAYMENT') - sum('PAYMENT_REFUND')),
    deposits_received: sum('DEPOSIT'), deposits_refunded: sum('DEPOSIT_REFUND'), deposits_applied: sum('DEPOSIT_APPLIED'),
    current_due: roundCurrency(summaries.reduce((v, b) => v + b.summary.amount_due, 0)),
    current_deposit_held: roundCurrency(summaries.reduce((v, b) => v + b.summary.deposit_held, 0)),
    outstanding: summaries.filter(b => b.summary.amount_due || b.summary.deposit_held || b.summary.refund_due),
    utilization: [...utilization.values()], entries: period,
  };
}));
export default router;
