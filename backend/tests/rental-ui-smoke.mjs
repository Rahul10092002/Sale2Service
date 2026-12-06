// Isolated browser checks: every API request is intercepted; no production writes/messages.
// Run with a frontend dev server on http://127.0.0.1:5174.
import puppeteer from 'puppeteer';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { rentalSummary, RENTAL_DEFAULTS } from '../../shared/rentalMath.js';
import { buildRentalCustomerAccount } from '../../shared/rentalCustomerLedger.js';
const origin = 'http://127.0.0.1:5174';
const uid = '507f1f77bcf86cd799439011', aid = '507f1f77bcf86cd799439012', bid = '507f1f77bcf86cd799439013', pid = '507f1f77bcf86cd799439014';
const user = { id: uid, full_name: 'Test Owner', role: 'OWNER', permissions: ['all'] };
const product = { _id: pid, name: 'Portable equipment', category: 'Equipment', daily_rate: 300, extra_day_rate: 400, deposit: 1000, images: [] };
const customer = { _id: uid, full_name: 'Test Customer', whatsapp_number: '9999999999', address: { line1: 'Test address' } };
const start = new Date(Date.now() - 86400000).toISOString(), end = new Date(Date.now() + 86400000).toISOString();
const asset = { _id: aid, product_id: product, asset_number: 'AST-000001', status: 'AVAILABLE', serial_number: 'TEST-001', accessories: ['Cable'], images: [], notes: '', reservations: [], conflicts: [], available: true, bookings: [], history: [] };
const booking = { _id: bid, booking_number: 'RNT-000001', customer_id: uid, customer, status: 'CONFIRMED', policy: { ...RENTAL_DEFAULTS }, deposit_required: 1000, tax_enabled: false, is_tax_inclusive: true, items: [{ _id: aid, asset_id: aid, asset_number: asset.asset_number, product_name: product.name, planned_start: start, planned_end: end, original_end: end, billing_mode: 'DAILY', rate: 300, extra_day_rate: 400, handover_images: [], return_images: [], accessories_out: [], accessories_in: [] }], ledger: [], history: [] };
booking.summary = rentalSummary(booking);
booking.ledger = [{ _id: '507f1f77bcf86cd799439015', booking_id: bid, receipt_number: 'RCP-TEST-RENT', type: 'PAYMENT', amount: 100, occurred_at: start, createdAt: start, payment_method: 'UPI', notes: 'Rental advance test' }];
booking.summary = rentalSummary(booking, booking.ledger);
const writes = [], pageErrors = [];
const browser = await puppeteer.launch({ executablePath: process.env.RENTAL_CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
try {
  const page = await browser.newPage();
  await page.evaluateOnNewDocument((user, uid, origin) => {
    if (location.origin !== origin) return;
    localStorage.setItem('sales_portal_token', 'isolated-test-token');
    localStorage.setItem('sales_portal_user', JSON.stringify(user));
    localStorage.setItem('sales_portal_shop', uid);
  }, user, uid, origin);
  page.on('pageerror', e => pageErrors.push(e.message));
  await page.setRequestInterception(true);
  page.on('request', async request => {
    const url = new URL(request.url());
    if (url.pathname.includes('/v1/')) {
      const path = url.pathname.split('/v1/')[1];
      let data = {};
      if (request.method() === 'OPTIONS') return request.respond({ status: 204, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*' } });
      if (request.method() !== 'GET') { writes.push({ path, body: request.postData(), key: request.headers()['idempotency-key'] }); data = { booking_id: bid }; }
      else if (path === 'auth/me') data = { user, shop_id: uid };
      else if (path === 'rentals/settings') data = RENTAL_DEFAULTS;
      else if (path === 'rentals/products') data = { products: [product] };
      else if (path === 'rentals/customers') data = { customers: [customer] };
      else if (path === 'rentals/inventory') data = { items: [] };
      else if (path === 'rentals/overview') data = { assets: { AVAILABLE: 1 }, due: 600, deposit_held: 0 };
      else if (path === 'rentals/assets') data = { assets: [asset], total: 1 };
      else if (path === `rentals/assets/${aid}`) data = asset;
      else if (path === 'rentals/bookings') data = { bookings: Array.from({ length: 5 }, (_, i) => ({ ...booking, _id: i ? `list-booking-${i}` : bid, booking_number: `RNT-${String(i + 1).padStart(6, '0')}`, customer_id: customer })), total: 5 };
      else if (path === `rentals/bookings/${bid}`) data = booking;
      else if (path === 'rentals/reports') data = { utilization: [], entries: [], outstanding: [] };
      else if (path === `customers/${uid}`) data = { customer, invoices: [] };
      else if (path === `customers/${uid}/payments`) data = { receipts: [] };
      else if (path === `customers/${uid}/ledger`) {
        const rental = buildRentalCustomerAccount([booking], booking.ledger);
        data = { customer, summary: { total_due: 0, total_paid: 0, total_invoiced: 0, ...rental.summary, combined_due: rental.summary.rental_due },
          rental_payments: rental.payments, statement: { opening_balance: 0 }, ledger_entries: rental.events.map(e => ({ ...e, invoice_date: e.effective_date, invoice_number: e.reference_number, items_summary: e.description })) };
      }
      return request.respond({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ success: true, data }) });
    }
    if (url.origin !== origin && !['data:', 'blob:'].includes(url.protocol)) return request.abort();
    return request.continue();
  });
  const goto = async path => { await page.goto(origin + path, { waitUntil: 'networkidle0' }); await page.waitForSelector('main'); };
  const clickText = async text => { const found = await page.evaluate(text => { const el = [...document.querySelectorAll('button,a')].find(e => e.textContent.trim() === text && e.getBoundingClientRect().height > 0); el?.click(); return !!el; }, text); assert.ok(found, `Missing action: ${text}`); };
  for (const width of [320, 360, 390, 1440]) {
    await page.setViewport({ width, height: 844, isMobile: width < 500, hasTouch: width < 500 });
    for (const path of ['/rentals', '/rentals?tab=assets', '/rentals?tab=bookings', '/rentals?tab=calendar', '/rentals?tab=collections', '/rentals?tab=settings', '/rentals?tab=reports', '/rentals/new', `/rentals/bookings/${bid}`, `/rentals/assets/${aid}`]) {
      await goto(path);
      assert.equal(new URL(page.url()).pathname, new URL(origin + path).pathname, `Route failed ${path}`);
      const overflow = await page.evaluate(() => document.querySelector('main').scrollWidth > document.querySelector('main').clientWidth + 2);
      assert.equal(overflow, false, `Horizontal overflow at ${width}: ${path}`);
      assert.equal(await page.$('main input[type="datetime-local"], main input[type="time"]'), null, `Rental time picker must be removed: ${path}`);
    }
    await goto('/rentals');
    const toolsVisible = await page.$$eval('[aria-label="Rental tools"] a', els => els.map(e => e.textContent));
    assert.equal(toolsVisible.length, 6, 'All six tools must be discoverable on rental home');
    assert.equal(await page.$('nav[aria-label="Rental sections"]'), null, 'Horizontal tabs must not return');
    if (width < 500) {
      const compact = await page.$$eval('[data-rental-booking-card]', cards => ({ height: cards[0]?.getBoundingClientRect().height,
        visible: cards.filter(card => card.getBoundingClientRect().top >= 0 && card.getBoundingClientRect().bottom < innerHeight - 75).length,
      }));
      assert.ok(compact.height < 115, `Booking row must stay compact at ${width}px`);
      assert.ok(compact.visible >= 3, `At least three bookings should be visible without scrolling at ${width}px`);
    }
    if (width === 390 && process.env.RENTAL_SCREENSHOT_DIR) {
      await mkdir(process.env.RENTAL_SCREENSHOT_DIR, { recursive: true });
      await page.screenshot({ path: join(process.env.RENTAL_SCREENSHOT_DIR, 'rental-mobile-home.png') });
    }
    await goto('/rentals?tab=assets'); await clickText('Add assets');
    assert.ok(await page.$('form'), 'Asset form missing');
    const dialogOverflow = await page.evaluate(() => { const form = document.querySelector('form'); return form.scrollWidth > form.clientWidth + 2; });
    assert.equal(dialogOverflow, false, `Asset modal overflow at ${width}`);
    await clickText('Cancel');
    if (width === 1440) {
      const links = await page.$$eval('aside nav a', els => els.filter(e => e.getBoundingClientRect().width).map(e => e.textContent.trim()));
      assert.equal(links[links.indexOf('Invoices') + 1], 'Rentals'); assert.ok(!links.includes('Diwali Wishes'));
      await clickText('Rentals'); await page.waitForFunction(() => location.pathname === '/rentals');
    }
  }
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await goto('/rentals/new');
  assert.equal(await page.$('[role="listbox"]'), null, 'Customer list must be hidden before searching');
  await page.type('#rental-customer-search', 'Te');
  assert.equal(await page.$('[role="listbox"]'), null, 'Short searches must not show a customer list');
  await page.type('#rental-customer-search', 'st');
  await page.waitForSelector('[role="option"]'); await page.click('[role="option"]');
  assert.equal(await page.$('[role="listbox"]'), null, 'Customer list must close after selection');
  await page.evaluate(() => { [...document.querySelectorAll('button')].find(e => e.textContent.includes('AST-000001') && e.textContent.includes('Available'))?.click(); });
  // Match badge uppercase without relying on visual case.
  const selected = await page.evaluate(() => document.body.innerText.includes('Selected units (1)'));
  if (!selected) await page.evaluate(() => [...document.querySelectorAll('button')].find(e => e.textContent.includes('AST-000001'))?.click());
  await clickText('Save booking'); await page.waitForFunction(id => location.pathname === `/rentals/bookings/${id}`, {}, bid);
  assert.ok(writes.find(w => w.path === 'rentals/bookings' && w.key), 'Booking must send an idempotency key');
  await page.waitForFunction(() => [...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Give item'));
  await clickText('Give item'); await page.waitForSelector('input[type="date"]');
  assert.equal(await page.$eval('form', el => el.scrollWidth > el.clientWidth + 2), false, 'Handover form overflows mobile viewport');
  await clickText('Cancel');
  await clickText('Record'); assert.ok(await page.$('select')); await clickText('Cancel');
  booking.status = 'ACTIVE'; booking.items[0].handed_over_at = start; booking.summary = rentalSummary(booking);
  await goto(`/rentals/bookings/${bid}`); await clickText('Receive return');
  assert.equal(await page.$eval('form', el => el.scrollWidth > el.clientWidth + 2), false, 'Return form and long action buttons must fit mobile width');
  if (process.env.RENTAL_SCREENSHOT_DIR) await page.screenshot({ path: join(process.env.RENTAL_SCREENSHOT_DIR, 'rental-mobile-return.png') });
  await clickText('Cancel');
  await goto(`/customers/${uid}`);
  await page.waitForFunction(() => document.body.innerText.includes('Rentals in this customer account'));
  assert.ok(await page.evaluate(() => document.body.innerText.includes('RENTAL_PAYMENT')), 'Rental payments must appear in All Activity');
  await clickText('Payments (1)');
  await page.waitForFunction(() => document.body.innerText.includes('Rental payments & security'));
  assert.ok(await page.evaluate(() => document.body.innerText.includes('RCP-TEST-RENT')), 'Rental receipt must appear with invoice receipts');
  assert.deepEqual(pageErrors, []);
  console.log('PASS: 40 routes at 320/360/390/1440px, all home tools visible, no horizontal tabs/overflow, customer search-only suggestions, asset/return dialogs, sidebar order, booking submission/idempotency and ledger forms; all APIs mocked.');
} finally { await browser.close(); }
