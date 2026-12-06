import test from 'node:test';
import assert from 'node:assert/strict';
import ServiceReminderScheduler from '../scheduler/reminders/ServiceReminderScheduler.js';
import ServiceSchedule from '../models/ServiceSchedule.js';
import Shop from '../models/Shop.js';

const shop = { _id: '507f1f77bcf86cd799439011', shop_name: 'Demo Shop', phone: '0000000000' };
const customer = { full_name: 'Demo Customer', shop_id: shop._id };
const item = { product_name: 'Demo equipment', serial_number: 'DEMO-1', invoice_id: { shop_id: shop._id, customer_id: customer } };

test('late-service stages never create a log or call a WhatsApp provider', async t => {
  const scheduler = new ServiceReminderScheduler();
  let logs = 0, calls = 0;
  t.mock.method(scheduler, 'createReminderLog', async () => { logs++; });
  t.mock.method(scheduler.messageSender, 'sendTemplateMessage', async () => { calls++; });
  for (const stage of ['MISSED', 'FOLLOWUP']) {
    const result = await scheduler.sendMessage({ reminder_stage: stage, scheduled_date: new Date() }, customer, item, shop, '0000000000');
    assert.equal(result.skipped, true); assert.equal(result.success, false);
  }
  assert.equal(logs, 0); assert.equal(calls, 0);
});
test('upcoming and today keep the approved service template and its original parameters', async t => {
  const scheduler = new ServiceReminderScheduler();
  t.mock.method(scheduler, 'createReminderLog', async () => ({ _id: 'demo-log' }));
  const sent = [];
  t.mock.method(scheduler.messageSender, 'sendTemplateMessage', async payload => { sent.push(payload); return { success: true }; });
  for (const stage of ['UPCOMING_3D', 'UPCOMING_1D', 'TODAY']) await scheduler.sendMessage({ reminder_stage: stage, service_number: 1, scheduled_date: new Date() }, customer, item, shop, '0000000000');
  assert.equal(sent.length, 3);
  for (const payload of sent) { assert.equal(payload.templateName, 'service_reminder'); assert.equal(Object.keys(payload.variables).length, 6); assert.equal(payload.metadata.shopId, shop._id); }
});
test('scheduled scan no longer picks old missed/follow-up services', async t => {
  const scheduler = new ServiceReminderScheduler();
  t.mock.method(scheduler, 'logInfo', () => {});
  t.mock.method(ServiceSchedule, 'find', query => {
    assert.deepEqual(query.status.$in, ['PENDING', 'RESCHEDULED']);
    assert.equal(query.$or.length, 3);
    assert.ok(query.$or.every(branch => branch.scheduled_date.$gt instanceof Date));
    return { limit() { return this; }, lean: async () => [] };
  });
  await scheduler.processServiceReminders();
});
test('manually forcing a past service also skips instead of retrying', async t => {
  const scheduler = new ServiceReminderScheduler();
  t.mock.method(ServiceSchedule, 'findById', () => ({ populate: async () => ({ service_plan_id: { invoice_item_id: item } }) }));
  t.mock.method(Shop, 'findById', async () => shop);
  t.mock.method(scheduler, 'validateCustomerPhoneNumber', () => ({ isValid: true, formattedNumber: '0000000000' }));
  let sends = 0, failures = 0;
  t.mock.method(scheduler, 'sendMessage', async () => { sends++; });
  t.mock.method(scheduler, 'handleFailure', async () => { failures++; });
  const result = await scheduler.processSingleService({ _id: 'demo', reminder_stage: 'TODAY', scheduled_date: new Date(Date.now() - 3 * 86400000) }, true);
  assert.equal(result.skipped, true); assert.equal(sends, 0); assert.equal(failures, 0);
});
