// Opt-in only: use a disposable LOCAL MongoDB replica set, never the app's .env.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import Customer from '../models/Customer.js';
import InventoryItem from '../models/InventoryItem.js';
import InventoryAuditLog from '../models/InventoryAuditLog.js';
import InvoiceItem from '../models/InvoiceItem.js';
import { RentalProduct, RentalAsset, RentalBooking, RentalLedgerEntry, RentalAuditEvent, RentalCounter, RentalSettings, RentalOperation } from '../models/Rental.js';
import { mutate, createAssets, createBooking, bookingAction, bookingDetails, ledgerAction } from '../services/rentalService.js';

const uri = process.env.RENTAL_TEST_MONGODB_URI;
test('rental transactions, concurrency, tenant boundaries and complete settlement (isolated replica set)', { skip: !uri, timeout: 60000 }, async t => {
  assert.match(uri, /^mongodb:\/\/(?:127\.0\.0\.1|localhost):\d+\/warrantydesk_rental_test_[a-z0-9_]+(?:\?|$)/i, 'Only an explicitly named, disposable local test database is allowed');
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 3000 });
  const models = [Customer, InventoryItem, InventoryAuditLog, InvoiceItem, RentalProduct, RentalAsset, RentalBooking, RentalLedgerEntry, RentalAuditEvent, RentalCounter, RentalSettings, RentalOperation];
  const shopA = new mongoose.Types.ObjectId(), shopB = new mongoose.Types.ObjectId();
  const owner = { shopId: shopA, userId: new mongoose.Types.ObjectId() }, other = { shopId: shopB, userId: new mongoose.Types.ObjectId() };
  const request = (user, path, body, key = randomUUID()) => ({ user, method: 'POST', originalUrl: `/v1/rentals/${path}`, body, get: () => key });
  const write = (user, path, body, fn, key) => mutate(request(user, path, body, key), s => fn(s));
  try {
    await Promise.all(models.map(m => m.init()));
    const customer = await Customer.create({ shop_id: shopA, full_name: 'Rental integration customer', whatsapp_number: '9999999999', address: { line1: 'Test' } });
    const otherCustomer = await Customer.create({ shop_id: shopB, full_name: 'Other tenant', whatsapp_number: '9999999999', address: { line1: 'Test' } });
    const assetBody = { product: { name: 'Equipment', daily_rate: 300, extra_day_rate: 300, deposit: 1000 }, quantity: 3 };
    const created = await write(owner, 'assets', assetBody, s => createAssets(owner, assetBody, s));
    assert.equal(new Set(created.assets.map(a => a.asset_number)).size, 3);
    const assetId = created.assets[0]._id;
    const start = new Date(Date.now() - 4 * 86400000), end = new Date(+start + 86400000), actualReturn = new Date(+start + 3 * 86400000);
    const body = { customer_id: customer._id.toString(), items: [{ asset_id: assetId.toString(), planned_start: start, planned_end: end }], deposit_required: 1000 };

    await t.test('concurrent overlapping requests create only one confirmed booking', async () => {
      const attempts = await Promise.allSettled([0, 1].map(() => write(owner, 'bookings', body, s => createBooking(owner, body, s))));
      assert.equal(attempts.filter(r => r.status === 'fulfilled').length, 1);
      assert.equal(attempts.filter(r => r.status === 'rejected' && r.reason.status === 409).length, 1);
    });
    const b = await RentalBooking.findOne({ shop_id: shopA, 'items.asset_id': assetId });
    await t.test('foreign customer and assets are rejected', async () => {
      await assert.rejects(write(other, 'bookings', { ...body, customer_id: otherCustomer._id.toString() }, s => createBooking(other, { ...body, customer_id: otherCustomer._id.toString() }, s)), { status: 404 });
      await assert.rejects(bookingDetails(shopB, b._id), { status: 404 });
    });
    await t.test('a duplicate request returns the original committed result', async () => {
      const key = randomUUID(), payload = { occurred_at: start, item_ids: [b.items[0]._id.toString()] };
      const action = () => write(owner, `bookings/${b._id}/actions/handover`, payload, s => bookingAction(owner, b._id, 'handover', payload, s), key);
      assert.deepEqual(await action(), await action());
      assert.equal((await RentalAsset.findOne({ _id: assetId, shop_id: shopA })).status, 'OUT');
    });
    await t.test('actual three-day custody, deposit application and real refund settle correctly', async () => {
      const returned = { occurred_at: actualReturn, condition: 'GOOD', item_ids: [b.items[0]._id.toString()] };
      await write(owner, `bookings/${b._id}/actions/return`, returned, s => bookingAction(owner, b._id, 'return', returned, s));
      assert.equal((await bookingDetails(shopA, b._id)).summary.rent, 900);
      for (const [type, value] of [['PAYMENT', 200], ['DEPOSIT', 1000], ['DEPOSIT_APPLIED', 700], ['DEPOSIT_REFUND', 300]]) {
        const payload = { type, amount: value, notes: 'Integration settlement' };
        await write(owner, `bookings/${b._id}/ledger`, payload, s => ledgerAction(owner, b._id, payload, s));
      }
      const detail = await bookingDetails(shopA, b._id);
      assert.equal(detail.summary.amount_due, 0); assert.equal(detail.summary.deposit_held, 0); assert.equal(detail.ledger.length, 4);
      await write(owner, `bookings/${b._id}/actions/close`, {}, s => bookingAction(owner, b._id, 'close', {}, s));
      assert.equal((await bookingDetails(shopA, b._id)).status, 'CLOSED');
    });
    await t.test('inventory-linked and rental-only serials cannot be sold', async () => {
      const stock = await InventoryItem.create({ shop_id: shopA, product_name: 'Stock equipment', serial_number: 'RENTAL-STOCK-TEST', status: 'IN_STOCK' });
      const payload = { product_id: created.assets[0].product_id.toString(), inventory_item_id: stock._id.toString() };
      await write(owner, 'assets', payload, s => createAssets(owner, payload, s));
      await assert.rejects(InventoryItem.findOneAndUpdate({ _id: stock._id, shop_id: shopA }, { $set: { status: 'SOLD' } }), /reserved for rentals/);
      const sale = new InvoiceItem({ shop_id: shopA, invoice_id: new mongoose.Types.ObjectId(), product_name: 'Stock equipment', serial_number: stock.serial_number, selling_price: 300 });
      await assert.rejects(sale.save(), /reserved for rentals/);
    });
  } finally {
    // Only this run's two random tenant IDs; no database drops or global cleanup.
    for (const model of models) await model.deleteMany({ shop_id: { $in: [shopA, shopB] } });
    await mongoose.disconnect();
  }
});
