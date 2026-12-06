import test from 'node:test';
import assert from 'node:assert/strict';
import axios from 'axios';
import Shop from '../models/Shop.js';
import ReminderLog from '../models/ReminderLog.js';
import ShopService from '../services/shopService.js';
import { getWhatsAppPolicy, whatsappPolicyForShop } from '../services/whatsappPolicyService.js';
import { sendWhatsappMessageViaMSG91, sendTextMessageViaMSG91 } from '../config/msg91.js';
import MessageSender from '../scheduler/messaging/MessageSender.js';

const shopA = '507f1f77bcf86cd799439011', shopB = '507f1f77bcf86cd799439012';
function mockShop(t, selectShop) {
  t.mock.method(Shop, 'findOne', filter => ({ select() { return this; }, lean: async () => selectShop(filter) }));
}
test('legacy shops default to enabled; master switch overrides every message type', () => {
  assert.equal(whatsappPolicyForShop({}).allowed, true);
  for (const reminder of [true, false]) assert.equal(whatsappPolicyForShop({ whatsapp_enabled: false }, reminder).allowed, false);
});
test('reminder switch blocks reminders while invoices/receipts can remain enabled', () => {
  assert.equal(whatsappPolicyForShop({ whatsapp_reminders_enabled: false }, true).allowed, false);
  assert.equal(whatsappPolicyForShop({ whatsapp_reminders_enabled: false }, false).allowed, true);
});
test('missing and deleted shops fail closed', () => {
  assert.equal(whatsappPolicyForShop(null).allowed, false);
  assert.equal(whatsappPolicyForShop({ deleted_at: new Date() }).allowed, false);
});
test('policy stays tenant scoped and reads current settings on every send', async t => {
  let enabled = true, reads = 0;
  mockShop(t, filter => { assert.equal(filter.deleted_at, null); reads++; return { whatsapp_enabled: filter._id === shopA ? enabled : true }; });
  assert.equal((await getWhatsAppPolicy(shopA)).allowed, true); enabled = false;
  assert.equal((await getWhatsAppPolicy(shopA)).allowed, false);
  assert.equal((await getWhatsAppPolicy(shopB)).allowed, true); assert.equal(reads, 3);
});
test('invalid/missing tenant cannot call the billable provider', async t => {
  let calls = 0;
  t.mock.method(axios, 'post', async () => { calls++; throw new Error('Provider must not be called'); });
  const result = await sendWhatsappMessageViaMSG91({ templateName: 'invoice_generated_notification', to: '0000000000' });
  assert.equal(result.skipped, true); assert.equal(calls, 0);
});
test('master off blocks invoice templates and plain text before provider requests', async t => {
  mockShop(t, () => ({ whatsapp_enabled: false }));
  let calls = 0; t.mock.method(axios, 'post', async () => { calls++; });
  for (const templateName of ['invoice_generated_notification', 'payment_received', 'service_reminder', 'birthday_wish']) {
    const r = await sendWhatsappMessageViaMSG91({ hospitalId: shopA, templateName, to: '0000000000' });
    assert.equal(r.code, 'WHATSAPP_DISABLED'); assert.equal(r.success, false);
  }
  assert.equal((await sendTextMessageViaMSG91({ shopId: shopA, to: '0000000000', message: 'Test' })).skipped, true);
  assert.equal(calls, 0);
});
test('all reminder template families honor the reminder-only switch', async t => {
  mockShop(t, () => ({ whatsapp_enabled: true, whatsapp_reminders_enabled: false }));
  let calls = 0; t.mock.method(axios, 'post', async () => { calls++; });
  for (const templateName of ['payment_overdue_hi', 'payment_upcoming_hiindi', 'service_reminder', 'warranty_expiring', 'birthday_wish', 'anniversary_wish', 'festival_wish', 'emi_installment', 'daily_payment_summary', 'daily_wishes_summary']) {
    assert.equal((await sendWhatsappMessageViaMSG91({ hospitalId: shopA, templateName, to: '0000000000' })).code, 'WHATSAPP_REMINDERS_DISABLED');
  }
  assert.equal(calls, 0);
});
test('scheduler skip is logged as skipped, never sent or failed/retried', async t => {
  mockShop(t, () => ({ whatsapp_enabled: false }));
  let sent = 0, failed = 0, skips = 0;
  const sender = new MessageSender();
  t.mock.method(sender, 'updateReminderLogSuccess', async () => { sent++; });
  t.mock.method(sender, 'updateReminderLogFailure', async () => { failed++; });
  t.mock.method(ReminderLog, 'updateOne', async (filter, update) => { assert.equal(filter.shop_id, shopA); assert.equal(update.$set.message_status, 'SKIPPED'); skips++; });
  t.mock.method(axios, 'post', async () => { throw new Error('Unexpected provider call'); });
  const result = await sender.sendTemplateMessage({ to: '0000000000', templateName: 'service_reminder', reminderLogId: shopB, metadata: { shopId: shopA } });
  assert.equal(result.skipped, true); assert.equal(sent, 0); assert.equal(failed, 0); assert.equal(skips, 1);
});
test('policy DB failures stop sending instead of using an enabled cached value', async t => {
  mockShop(t, () => { throw new Error('DB unavailable'); });
  let calls = 0; t.mock.method(axios, 'post', async () => { calls++; });
  const r = await sendWhatsappMessageViaMSG91({ hospitalId: shopA, templateName: 'invoice_generated_notification', to: '0000000000' });
  assert.equal(r.code, 'WHATSAPP_POLICY_UNAVAILABLE'); assert.equal(calls, 0);
});
test('settings persist explicit false and reject string false without saving', async t => {
  let saves = 0;
  const shop = { _id: shopA, whatsapp_enabled: true, whatsapp_reminders_enabled: true, save: async () => { saves++; } };
  t.mock.method(Shop, 'findOne', async filter => { assert.equal(filter._id, shopA); assert.equal(filter.deleted_at, null); return shop; });
  const service = new ShopService();
  const result = await service.updateShopProfile(shopA, { whatsapp_enabled: false, whatsapp_reminders_enabled: false, shop_id: shopB });
  assert.equal(result.whatsapp_enabled, false); assert.equal(result.whatsapp_reminders_enabled, false); assert.equal(saves, 1);
  await assert.rejects(service.updateShopProfile(shopA, { whatsapp_enabled: 'false' }), /true or false/); assert.equal(saves, 1);
});
