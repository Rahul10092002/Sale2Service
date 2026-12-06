import mongoose from 'mongoose';
const { Schema } = mongoose;
const tenant = { type: Schema.Types.ObjectId, ref: 'Shop', required: true };
const ref = name => ({ type: Schema.Types.ObjectId, ref: name, default: null });
const soft = { type: Date, default: null };
const money = { type: Number, min: 0, required: true };

const productSchema = new Schema({
  shop_id: tenant, name: { type: String, required: true, trim: true }, category: String,
  brand: String, model: String, images: [String], daily_rate: money, extra_day_rate: money,
  deposit: { type: Number, min: 0, default: 0 }, deleted_at: soft,
}, { timestamps: true });
productSchema.index({ shop_id: 1, deleted_at: 1, name: 1 });

const assetSchema = new Schema({
  shop_id: tenant, product_id: { ...ref('RentalProduct'), required: true },
  asset_number: { type: String, required: true, uppercase: true, trim: true },
  serial_number: { type: String, trim: true, uppercase: true, default: '' },
  inventory_item_id: ref('InventoryItem'), images: [String], accessories: [String], notes: String,
  purchase_date: Date, purchase_price: { type: Number, min: 0, default: 0 },
  status: { type: String, enum: ['AVAILABLE', 'OUT', 'MAINTENANCE', 'RETIRED'], default: 'AVAILABLE' },
  maintenance_until: Date, current_booking_id: ref('RentalBooking'),
  lock_version: { type: Number, default: 0 }, deleted_at: soft,
}, { timestamps: true });
assetSchema.index({ shop_id: 1, asset_number: 1 }, { unique: true });
assetSchema.index({ shop_id: 1, serial_number: 1 }, { unique: true, partialFilterExpression: { serial_number: { $gt: '' } } });
assetSchema.index({ shop_id: 1, inventory_item_id: 1 }, { unique: true, partialFilterExpression: { inventory_item_id: { $type: 'objectId' } } });
assetSchema.index({ shop_id: 1, deleted_at: 1, product_id: 1, status: 1 });

const itemSchema = new Schema({
  asset_id: { ...ref('RentalAsset'), required: true }, asset_number: String, product_name: String,
  planned_start: { type: Date, required: true }, planned_end: { type: Date, required: true },
  original_end: { type: Date, required: true },
  billing_mode: { type: String, enum: ['DAILY', 'PACKAGE'], required: true }, rate: money, extra_day_rate: money,
  handed_over_at: Date, returned_at: Date, handover_notes: String, return_notes: String,
  handover_images: [String], return_images: [String], accessories_out: [String], accessories_in: [String],
  return_condition: { type: String, enum: ['GOOD', 'DAMAGED', 'MISSING_ACCESSORIES'] },
});
const bookingSchema = new Schema({
  shop_id: tenant, booking_number: { type: String, required: true },
  customer_id: { ...ref('Customer'), required: true },
  status: { type: String, enum: ['DRAFT', 'CONFIRMED', 'ACTIVE', 'PARTIAL_RETURN', 'RETURNED', 'CLOSED', 'CANCELLED', 'NO_SHOW'], default: 'DRAFT' },
  items: { type: [itemSchema], required: true }, policy: {
    grace_minutes: { type: Number, default: 0 }, minimum_days: { type: Number, default: 1 },
    early_return_policy: { type: String, enum: ['BOOKED', 'ACTUAL'], default: 'BOOKED' },
    buffer_minutes: { type: Number, default: 0 }, terms: String,
  },
  deposit_required: { type: Number, min: 0, default: 0 },
  tax_enabled: { type: Boolean, default: false }, is_tax_inclusive: { type: Boolean, default: true },
  delivery_method: { type: String, enum: ['PICKUP', 'DELIVERY'], default: 'PICKUP' },
  delivery_address: String, notes: String, cancellation_reason: String,
  created_by: { ...ref('User'), required: true }, lock_version: { type: Number, default: 0 }, deleted_at: soft,
}, { timestamps: true });
bookingSchema.index({ shop_id: 1, booking_number: 1 }, { unique: true });
bookingSchema.index({ shop_id: 1, deleted_at: 1, customer_id: 1, createdAt: -1 });
bookingSchema.index({ shop_id: 1, 'items.asset_id': 1, status: 1 });

const ledgerSchema = new Schema({
  shop_id: tenant, booking_id: { ...ref('RentalBooking'), required: true },
  receipt_number: { type: String, required: true },
  type: { type: String, enum: ['PAYMENT', 'DEPOSIT', 'CHARGE', 'DISCOUNT', 'DEPOSIT_APPLIED', 'DEPOSIT_REFUND', 'PAYMENT_REFUND'], required: true },
  amount: { type: Number, min: 0.01, required: true },
  payment_method: { type: String, enum: ['CASH', 'UPI', 'CARD', 'BANK_TRANSFER', 'CHEQUE', 'OTHER'], default: 'CASH' },
  reference: String, notes: { type: String, required: true }, occurred_at: { type: Date, required: true },
  recorded_by: { ...ref('User'), required: true }, reversed_at: Date,
  reversed_by: ref('User'), reversal_reason: String,
}, { timestamps: true });
ledgerSchema.index({ shop_id: 1, receipt_number: 1 }, { unique: true });
ledgerSchema.index({ shop_id: 1, booking_id: 1, createdAt: 1 });

const auditSchema = new Schema({
  shop_id: tenant, booking_id: ref('RentalBooking'), asset_id: ref('RentalAsset'),
  user_id: { ...ref('User'), required: true }, action: { type: String, required: true },
  details: { type: Schema.Types.Mixed, default: {} },
}, { timestamps: true });
auditSchema.index({ shop_id: 1, booking_id: 1, createdAt: -1 });
auditSchema.index({ shop_id: 1, asset_id: 1, createdAt: -1 });
const counterSchema = new Schema({ shop_id: tenant, kind: String, sequence: { type: Number, default: 0 } });
counterSchema.index({ shop_id: 1, kind: 1 }, { unique: true });
const settingsSchema = new Schema({
  shop_id: { ...tenant, unique: true }, grace_minutes: { type: Number, default: 0 },
  minimum_days: { type: Number, default: 1 }, early_return_policy: { type: String, default: 'BOOKED' },
  buffer_minutes: { type: Number, default: 0 }, terms: { type: String, default: '' },
}, { timestamps: true });
const operationSchema = new Schema({ shop_id: tenant, key: String, fingerprint: String, result: Schema.Types.Mixed }, { timestamps: true });
operationSchema.index({ shop_id: 1, key: 1 }, { unique: true });

export const RentalProduct = mongoose.model('RentalProduct', productSchema);
export const RentalAsset = mongoose.model('RentalAsset', assetSchema);
export const RentalBooking = mongoose.model('RentalBooking', bookingSchema);
export const RentalLedgerEntry = mongoose.model('RentalLedgerEntry', ledgerSchema);
export const RentalAuditEvent = mongoose.model('RentalAuditEvent', auditSchema);
export const RentalCounter = mongoose.model('RentalCounter', counterSchema);
export const RentalSettings = mongoose.model('RentalSettings', settingsSchema);
export const RentalOperation = mongoose.model('RentalOperation', operationSchema);
