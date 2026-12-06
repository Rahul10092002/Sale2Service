// Every API request is mocked. No provider, upload or real setting is changed.
import puppeteer from 'puppeteer';
import assert from 'node:assert/strict';
const origin = 'http://127.0.0.1:5174', shopId = '507f1f77bcf86cd799439011';
const user = { id: shopId, name: 'Demo Owner', role: 'OWNER', permissions: ['all'] };
let profile = { shop_id: shopId, shop_name: 'Demo Shop', phone: '0000000000', address: 'Demo', timezone: 'Asia/Kolkata', whatsapp_enabled: true, whatsapp_reminders_enabled: true, bank_details: {}, pdf_settings: {} };
const writes = [], errors = [];
const browser = await puppeteer.launch({ executablePath: process.env.RENTAL_CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, args: ['--no-sandbox'] });
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await page.evaluateOnNewDocument((origin, user, shopId) => {
    if (location.origin !== origin) return;
    localStorage.setItem('sales_portal_token', 'offline-demo-token'); localStorage.setItem('sales_portal_user', JSON.stringify(user)); localStorage.setItem('sales_portal_shop', shopId);
  }, origin, user, shopId);
  page.on('pageerror', e => errors.push(e.message));
  await page.setRequestInterception(true);
  page.on('request', async req => {
    const url = new URL(req.url());
    if (url.pathname.includes('/v1/')) {
      const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*' };
      if (req.method() === 'OPTIONS') return req.respond({ status: 204, headers });
      let data = {};
      const path = url.pathname.split('/v1/')[1];
      if (path === 'auth/me') data = { user, shop_id: shopId };
      else if (path === 'shop/profile') {
        if (req.method() === 'PUT') { const body = JSON.parse(req.postData()); writes.push(body); profile = { ...profile, ...body }; }
        data = profile;
      }
      return req.respond({ status: 200, headers, contentType: 'application/json', body: JSON.stringify({ success: true, data }) });
    }
    if (url.origin !== origin) return req.abort();
    return req.continue();
  });
  await page.goto(`${origin}/settings`, { waitUntil: 'networkidle0' });
  const master = '[role="switch"][aria-label="WhatsApp messages"]', reminders = '[role="switch"][aria-label="Reminders & wishes"]';
  await page.waitForSelector(master);
  assert.equal(await page.$eval(master, e => e.getAttribute('aria-checked')), 'true');
  await page.click(reminders);
  let saved = page.waitForResponse(r => r.url().includes('/shop/profile') && r.request().method() === 'PUT');
  await page.evaluate(() => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Save Settings')?.click());
  await saved;
  await page.waitForFunction(() => document.body.innerText.includes('Saved'));
  assert.equal(writes.at(-1).whatsapp_reminders_enabled, false); assert.equal(writes.at(-1).whatsapp_enabled, true);
  await page.click(master);
  assert.equal(await page.$eval(reminders, e => e.disabled), true);
  saved = page.waitForResponse(r => r.url().includes('/shop/profile') && r.request().method() === 'PUT');
  await page.evaluate(() => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Save Settings')?.click());
  await saved;
  await page.waitForFunction(() => document.body.innerText.includes('Saved'));
  assert.equal(writes.at(-1).whatsapp_enabled, false);
  await page.reload({ waitUntil: 'networkidle0' }); await page.waitForSelector(master);
  assert.equal(await page.$eval(master, e => e.getAttribute('aria-checked')), 'false');
  assert.equal(await page.$eval('main', e => e.scrollWidth > e.clientWidth + 2), false);
  assert.deepEqual(errors, []);
  console.log('PASS: mobile shop settings show both switches; separate reminder/master off values save and survive reload; no live API calls.');
} finally { await browser.close(); }
