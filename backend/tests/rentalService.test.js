import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { amount, date, images, policy, assertAvailable, lockAsset, mutate } from '../services/rentalService.js';
import { RentalAsset, RentalBooking, RentalOperation } from '../models/Rental.js';
import { RENTAL_DEFAULTS } from '../../shared/rentalMath.js';
const shop = '507f1f77bcf86cd799439011', aid = '507f1f77bcf86cd799439012', bid = '507f1f77bcf86cd799439013';
const start = '2030-06-10T10:00:00Z', end = '2030-06-11T10:00:00Z';
const asset = { _id: aid, status: 'AVAILABLE', asset_number: 'AST-1' };
const reserved = overrides => ({ _id: bid, booking_number: 'RNT-1', policy: { buffer_minutes: 0 }, items: [{ asset_id: aid, planned_start: start, planned_end: end, ...overrides }] });

test('money, timestamps, policies and attachment validation reject malformed inputs', () => {
  for (const v of [null, undefined, '', NaN, Infinity, true, -1, 'bad', 100000001]) assert.throws(() => amount(v));
  assert.equal(amount('300.25'), 300.25); assert.equal(amount(0), 0); assert.throws(() => amount(0, 0.01));
  assert.throws(() => date(null)); assert.throws(() => date('bad')); assert.ok(date(start) instanceof Date);
  assert.throws(() => images(['javascript:alert(1)'])); assert.throws(() => images(Array(11).fill('https://example.com/image.png')));
  assert.deepEqual(images(['https://example.com/image.png']), ['https://example.com/image.png']);
  assert.throws(() => policy({ ...RENTAL_DEFAULTS, minimum_days: 0 }));
  assert.throws(() => policy({ ...RENTAL_DEFAULTS, grace_minutes: -1 }));
  assert.throws(() => policy({ ...RENTAL_DEFAULTS, early_return_policy: 'INVALID' }));
});
test('asset lock is an actual write scoped to the authenticated tenant', async t => {
  const session = { test: true };
  t.mock.method(RentalAsset, 'findOneAndUpdate', async (query, update, options) => {
    assert.equal(query.shop_id, shop); assert.equal(query.deleted_at, null); assert.equal(query._id, aid);
    assert.equal(update.$inc.lock_version, 1); assert.equal(options.session, session); return asset;
  });
  assert.equal(await lockAsset(shop, aid, session), asset);
});
test('missing or cross-tenant asset cannot be locked', async t => {
  t.mock.method(RentalAsset, 'findOneAndUpdate', async () => null);
  await assert.rejects(lockAsset(shop, aid, {}), { status: 404 });
});
test('overlap rejects booking, with tenant filtering and transaction session', async t => {
  const session = {};
  t.mock.method(RentalBooking, 'find', query => {
    assert.equal(query.shop_id, shop); assert.equal(query.deleted_at, null); assert.equal(query['items.asset_id'], aid);
    return { session: s => { assert.equal(s, session); return Promise.resolve([reserved()]); } };
  });
  await assert.rejects(assertAvailable(shop, asset, start, end, null, 0, session), { status: 409 });
});
test('adjacent booking allowed; shop buffer rejects the same allocation', async t => {
  t.mock.method(RentalBooking, 'find', () => ({ session: async () => [reserved()] }));
  await assertAvailable(shop, asset, end, '2030-06-12T10:00:00Z', null, 0, {});
  await assert.rejects(assertAvailable(shop, asset, end, '2030-06-12T10:00:00Z', null, 15, {}), { status: 409 });
});
test('returned unit no longer blocks its previous reserved interval', async t => {
  t.mock.method(RentalBooking, 'find', () => ({ session: async () => [reserved({ returned_at: end })] }));
  await assertAvailable(shop, asset, start, end, null, 0, {});
});
test('retired and maintenance units cannot be allocated', async () => {
  for (const status of ['RETIRED', 'MAINTENANCE']) await assert.rejects(assertAvailable(shop, { ...asset, status }, start, end, null, 0, {}), { status: 409 });
});
test('overdue physical item blocks future reservations until actually returned', async t => {
  t.mock.method(RentalBooking, 'findOne', () => ({ session: async () => reserved({ planned_end: '2020-01-01T10:00:00Z' }) }));
  await assert.rejects(assertAvailable(shop, { ...asset, status: 'OUT', current_booking_id: bid }, start, end, null, 0, {}), { status: 409 });
});
test('extending current rental excludes its booking but checks other bookings', async t => {
  t.mock.method(RentalBooking, 'find', query => { assert.equal(query._id.$ne, bid); return { session: async () => [] }; });
  await assertAvailable(shop, { ...asset, status: 'OUT', current_booking_id: bid }, start, end, bid, 0, {}, true);
});
test('idempotency replays original result and rejects reuse with a different payload', async t => {
  const operations = new Map(); let calls = 0;
  t.mock.method(mongoose, 'startSession', async () => ({ withTransaction: async fn => fn(), endSession: async () => {} }));
  t.mock.method(RentalOperation, 'findOne', query => ({ session: async () => operations.get(`${query.shop_id}:${query.key}`) }));
  t.mock.method(RentalOperation, 'create', async rows => { for (const r of rows) operations.set(`${r.shop_id}:${r.key}`, r); });
  const request = { user: { shopId: shop }, method: 'POST', originalUrl: '/v1/rentals/bookings', body: { amount: 100 }, get: () => 'offline-request-key-001' };
  const action = async () => { calls++; return { booking_id: bid }; };
  assert.deepEqual(await mutate(request, action), { booking_id: bid });
  assert.deepEqual(await mutate(request, action), { booking_id: bid }); assert.equal(calls, 1);
  await assert.rejects(mutate({ ...request, body: { amount: 200 } }, action), { status: 409 }); assert.equal(calls, 1);
  assert.deepEqual(await mutate({ ...request, user: { shopId: 'another-shop' } }, action), { booking_id: bid }); assert.equal(calls, 2);
});
test('missing request key cannot execute a financial mutation', async () => {
  let called = false;
  await assert.rejects(mutate({ get: () => undefined }, async () => { called = true; })); assert.equal(called, false);
});
