import dotenv from 'dotenv';
import mongoose from 'mongoose';
import Shop from '../models/Shop.js';
import User from '../models/User.js';
import Role from '../models/Role.js';
import Customer from '../models/Customer.js';
import { RentalAsset, RentalBooking, RentalLedgerEntry, RentalProduct, RentalOperation, RentalAuditEvent, RentalCounter } from '../models/Rental.js';
import { createProduct, createAssets, createBooking, bookingAction, ledgerAction, audit } from '../services/rentalService.js';
import { CustomerLedgerService } from '../services/customerLedgerService.js';
import { rentalSummary } from '../../shared/rentalMath.js';

// Intentionally locked to the test shop explicitly named by the user.
const SHOP_ID = '696f000487f0258e94f1ee1b';
const MARKER = '[RENTAL-DEMO-V1]';
const OPERATION_KEY = `rental-demo-${SHOP_ID}-v1`;
dotenv.config({ quiet: true });

function demoIllustration(kind) {
  const drawing = kind === 'cooler'
    ? '<rect x="175" y="65" width="250" height="320" rx="25" fill="#f8fafc" stroke="#334155" stroke-width="9"/><rect x="198" y="145" width="204" height="195" rx="12" fill="#cbd5e1"/><g stroke="#475569" stroke-width="8"><path d="M205 175h190M205 205h190M205 235h190M205 265h190M205 295h190M205 325h190"/></g><circle cx="240" cy="105" r="12" fill="#2563eb"/><circle cx="285" cy="105" r="12" fill="#2563eb"/><circle cx="335" cy="105" r="12" fill="#2563eb"/><circle cx="215" cy="399" r="17" fill="#334155"/><circle cx="385" cy="399" r="17" fill="#334155"/>'
    : '<rect x="145" y="140" width="310" height="225" rx="20" fill="#f8fafc" stroke="#334155" stroke-width="9"/><rect x="145" y="140" width="310" height="65" rx="15" fill="#2563eb"/><rect x="185" y="115" width="45" height="32" rx="6" fill="#ef4444"/><rect x="370" y="115" width="45" height="32" rx="6" fill="#334155"/><path d="M320 220l-65 80h45l-20 60 75-90h-48z" fill="#eab308"/><path d="M235 105v-25h130v25" fill="none" stroke="#334155" stroke-width="12"/>';
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="600" height="500"><rect width="600" height="500" fill="#eff6ff"/>${drawing}<text x="300" y="460" font-family="sans-serif" font-size="24" text-anchor="middle" fill="#334155">DEMO ${kind === 'cooler' ? 'JUMBO COOLER' : 'RENTAL BATTERY'}</text></svg>`);
}
async function uploadDemoImages() {
  if (!['CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET'].every(k => process.env[k])) return {};
  const { v2: cloudinary } = await import('cloudinary');
  cloudinary.config({ cloud_name: process.env.CLOUDINARY_CLOUD_NAME, api_key: process.env.CLOUDINARY_API_KEY, api_secret: process.env.CLOUDINARY_API_SECRET, secure: true });
  const result = {};
  for (const kind of ['cooler', 'battery']) {
    const image = await new Promise((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream({ resource_type: 'image', format: 'png',
        public_id: `rental-demo/${SHOP_ID}/${kind}-v1`, overwrite: false, timeout: 20000,
        tags: ['rental-demo', `shop_${SHOP_ID}`],
      }, (error, uploaded) => error ? reject(new Error('DEMO_IMAGE_UPLOAD_FAILED')) : resolve(uploaded));
      stream.end(demoIllustration(kind));
    });
    result[kind] = image.secure_url;
  }
  return result;
}

async function verifyDemo(shopId) {
  const bookings = await RentalBooking.find({ shop_id: shopId, deleted_at: null, notes: { $regex: '\\[RENTAL-DEMO-V1\\]' } }).lean();
  const assets = await RentalAsset.find({ shop_id: shopId, deleted_at: null, asset_number: /^DEMO-/ }).lean();
  const ledger = await RentalLedgerEntry.find({ shop_id: shopId, booking_id: { $in: bookings.map(b => b._id) } }).lean();
  const statuses = {}, assetStatuses = {}, ledgerTypes = {};
  let due = 0, depositHeld = 0, refundDue = 0, overdue = 0, pickupsToday = 0, returnsToday = 0;
  const dayKey = value => new Date(value).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const today = dayKey(new Date());
  for (const b of bookings) {
    statuses[b.status] = (statuses[b.status] || 0) + 1;
    const rows = ledger.filter(e => String(e.booking_id) === String(b._id));
    const summary = rentalSummary(b, rows);
    due += summary.amount_due; depositHeld += summary.deposit_held; refundDue += summary.refund_due;
    if (summary.overdue) overdue++;
    if (b.status === 'CONFIRMED' && b.items.some(i => !i.handed_over_at && dayKey(i.planned_start) === today)) pickupsToday++;
    if (b.items.some(i => i.handed_over_at && !i.returned_at && dayKey(i.planned_end) === today)) returnsToday++;
    if (summary.deposit_held < 0 || summary.amount_paid < 0) throw new Error('DEMO_VERIFICATION_FAILED');
    if (b.status === 'CLOSED' && (summary.amount_due || summary.deposit_held || summary.refund_due)) throw new Error('DEMO_VERIFICATION_FAILED');
    for (const item of b.items) {
      const asset = assets.find(a => String(a._id) === String(item.asset_id));
      if (!asset) throw new Error('DEMO_VERIFICATION_FAILED');
      if (item.handed_over_at && !item.returned_at && (asset.status !== 'OUT' || String(asset.current_booking_id) !== String(b._id))) throw new Error('DEMO_VERIFICATION_FAILED');
    }
  }
  for (const a of assets) assetStatuses[a.status] = (assetStatuses[a.status] || 0) + 1;
  for (const e of ledger) ledgerTypes[e.type] = (ledgerTypes[e.type] || 0) + 1;
  return { demo_bookings: bookings.length, demo_assets: assets.length, booking_statuses: statuses, asset_statuses: assetStatuses, ledger_types: ledgerTypes,
    reversed_entries: ledger.filter(e => e.reversed_at).length, overdue_bookings: overdue, pickups_today: pickupsToday, returns_today: returnsToday,
    rent_due: Number(due.toFixed(2)), deposit_held: Number(depositHeld.toFixed(2)), rent_refund_pending: Number(refundDue.toFixed(2)) };
}

async function seed(actor) {
  const previous = await RentalOperation.findOne({ shop_id: SHOP_ID, key: OPERATION_KEY }).lean();
  if (previous) { console.log(JSON.stringify({ already_seeded: true, ...await verifyDemo(SHOP_ID) }, null, 2)); return; }
  if (!actor) throw new Error('NO_ELIGIBLE_SHOP_ACTOR');
  if (await RentalAsset.exists({ shop_id: SHOP_ID, asset_number: /^DEMO-/ })) throw new Error('DEMO_NAMESPACE_ALREADY_EXISTS');
  const pictures = await uploadDemoImages();
  const user = { shopId: SHOP_ID, userId: actor._id };
  const dateParts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date()).map(p => [p.type, p.value]));
  const at = (days, hour = 10) => new Date(Date.UTC(Number(dateParts.year), Number(dateParts.month) - 1, Number(dateParts.day) + days, hour - 5, -30));
  const models = [RentalProduct, RentalAsset, RentalBooking, RentalLedgerEntry, RentalAuditEvent, RentalCounter, RentalOperation];
  // Build only the indexes already declared by the rental feature; never drop indexes.
  for (const model of models) await model.createIndexes();
  const session = await mongoose.startSession();
  let inserted;
  try {
    await session.withTransaction(async () => {
      if (await RentalOperation.exists({ shop_id: SHOP_ID, key: OPERATION_KEY }).session(session)) throw new Error('DEMO_ALREADY_SEEDED');
      const names = ['Amit Sharma', 'Neha Verma', 'Rakesh Gupta', 'Pooja Singh', 'Vikram Patel', 'Suman Yadav', 'Arjun Mehta', 'Kavita Joshi', 'Deepak Kumar', 'Meera Shah', 'Rahul Jain', 'Anita Mishra'];
      const customers = [];
      for (let n = 0; n < names.length; n++) {
        const phone = `000000${String(8101 + n)}`; // Deliberately non-dialable Indian demo numbers.
        if (await Customer.exists({ shop_id: SHOP_ID, whatsapp_number: phone, deleted_at: null }).session(session)) throw new Error('DEMO_CUSTOMER_COLLISION');
        const [customer] = await Customer.create([{ shop_id: SHOP_ID, full_name: `[DEMO] ${names[n]}`, whatsapp_number: phone,
          email: `rental-demo-${n + 1}@example.invalid`, address: { line1: `Demo Lane, Training House ${n + 1}`, city: 'Demo City', state: 'Gujarat', pincode: '000000' },
          notes: `${MARKER} Fictional testing customer. No real calls, messages or money.`,
        }], { session });
        customers.push(customer);
      }
      const catalogue = [
        { key: 'JC90', kind: 'cooler', name: '[DEMO] Jumbo Cooler 90L', category: 'Air Coolers', brand: 'Demo Jumbo', model: 'JC-90', daily_rate: 350, extra_day_rate: 400, deposit: 2000, quantity: 8 },
        { key: 'JC150', kind: 'cooler', name: '[DEMO] Jumbo Cooler 150L', category: 'Air Coolers', brand: 'Demo Jumbo', model: 'JC-150', daily_rate: 500, extra_day_rate: 600, deposit: 3000, quantity: 6 },
        { key: 'BAT150', kind: 'battery', name: '[DEMO] Inverter Battery 150Ah', category: 'Batteries', brand: 'Demo Power', model: 'BT-150', daily_rate: 180, extra_day_rate: 220, deposit: 1200, quantity: 8 },
        { key: 'BAT200', kind: 'battery', name: '[DEMO] Inverter Battery 200Ah', category: 'Batteries', brand: 'Demo Power', model: 'BT-200', daily_rate: 250, extra_day_rate: 300, deposit: 1500, quantity: 6 },
      ];
      const units = {};
      for (const input of catalogue) {
        const product = await createProduct(user, { ...input, images: pictures[input.kind] ? [pictures[input.kind]] : [] }, session);
        units[input.key] = [];
        for (let n = 1; n <= input.quantity; n++) {
          const result = await createAssets(user, { product_id: product._id, quantity: 1,
            asset_number: `DEMO-${input.key}-${String(n).padStart(2, '0')}`, serial_number: `DEMO-SN-${input.key}-${String(n).padStart(2, '0')}`,
            images: pictures[input.kind] ? [pictures[input.kind]] : [],
            accessories: input.kind === 'cooler' ? ['Power cable', 'Water pipe', 'Wheel stand'] : ['Battery cables', 'Terminal covers', 'Carrying trolley'],
            purchase_price: input.kind === 'cooler' ? 14500 + n * 100 : 11500 + n * 100, purchase_date: at(-120),
            notes: `${MARKER} Fictional rental unit for testing.`,
          }, session);
          units[input.key].push(result.assets[0]);
        }
      }
      console.log('Demo customers, product models and 28 uniquely numbered units prepared.');
      const booked = [];
      const make = async (label, customerIndex, assets, from, to, options = {}) => {
        const result = await createBooking(user, { customer_id: customers[customerIndex]._id, status: options.draft ? 'DRAFT' : 'CONFIRMED',
          items: assets.map(a => ({ asset_id: a._id, planned_start: at(from), planned_end: at(to, options.returnHour || 10),
            ...(options.package ? { billing_mode: 'PACKAGE', rate: options.package, extra_day_rate: 450 } : {}),
          })), deposit_required: options.deposit || 2000, tax_enabled: options.tax || false, is_tax_inclusive: options.inclusive !== false,
          delivery_method: options.delivery ? 'DELIVERY' : 'PICKUP', delivery_address: options.delivery ? 'DEMO Training Address — no real delivery' : '',
          notes: `${MARKER} ${label}`,
        }, session);
        const b = await RentalBooking.findOne({ _id: result.booking_id, shop_id: SHOP_ID, deleted_at: null }).session(session);
        booked.push(b._id);
        return b;
      };
      const dispatch = async (b, day) => bookingAction(user, b._id, 'handover', { occurred_at: at(day), notes: `${MARKER} Demo handover`, accessories: ['Power cable / battery cables'], images: [] }, session);
      const receive = async (b, day, condition = 'GOOD', index = null) => bookingAction(user, b._id, 'return', { occurred_at: at(day), condition,
        ...(index !== null ? { item_ids: [String(b.items[index]._id)] } : {}), notes: `${MARKER} ${condition === 'GOOD' ? 'Returned after inspection' : 'Damage / accessory inspection required'}`, accessories: condition === 'MISSING_ACCESSORIES' ? [] : ['Power cable / battery cables'],
        images: condition === 'GOOD' ? [] : [b.items[0].product_name.includes('Battery') ? pictures.battery : pictures.cooler].filter(Boolean),
      }, session);
      const entry = async (b, type, value, day, notes = '', method = 'UPI') => ledgerAction(user, b._id, { type, amount: value, occurred_at: at(day, 11), payment_method: method,
        reference: `DEMO-NO-REAL-TRANSFER-${booked.length}`, notes: `${MARKER} ${notes || type.replaceAll('_', ' ')}`,
      }, session);
      const detail = async b => {
        const booking = await RentalBooking.findOne({ shop_id: SHOP_ID, _id: b._id, deleted_at: null }).session(session).lean();
        const ledger = await RentalLedgerEntry.find({ shop_id: SHOP_ID, booking_id: b._id }).session(session).lean();
        return { ledger, summary: rentalSummary(booking, ledger) };
      };
      const payRemaining = async (b, day) => { const { summary } = await detail(b); if (summary.amount_due) await entry(b, 'PAYMENT', summary.amount_due, day, 'Final rent settlement', 'CASH'); };
      const close = async b => bookingAction(user, b._id, 'close', { notes: `${MARKER} Fully settled` }, session);
      const c = units.JC90, j = units.JC150, b150 = units.BAT150, b200 = units.BAT200;
      let b;
      // Historical completed and financially settled rental.
      b = await make('PAST — cooler returned and fully paid', 0, [c[0]], -15, -13);
      await dispatch(b, -15); await receive(b, -13); await entry(b, 'DEPOSIT', 2000, -15); await payRemaining(b, -13); await entry(b, 'DEPOSIT_REFUND', 2000, -13); await close(b);
      // One day booked, three actual days: exercises extra-day calculation.
      b = await make('PAST — one-day booking used for three days; deposit applied', 1, [c[1]], -12, -11);
      await dispatch(b, -12); await receive(b, -9); await entry(b, 'PAYMENT', 200, -12); await entry(b, 'DEPOSIT', 2000, -12);
      await entry(b, 'DEPOSIT_APPLIED', (await detail(b)).summary.amount_due, -9);
      await entry(b, 'DEPOSIT_REFUND', (await detail(b)).summary.deposit_held, -9); await close(b);
      b = await make('PAST — battery returned, rent still unpaid', 2, [b150[0]], -8, -5, { deposit: 1200 });
      await dispatch(b, -8); await receive(b, -5); await entry(b, 'DEPOSIT', 1200, -8);
      b = await make('PAST — jumbo cooler returned, partially paid', 3, [j[0]], -7, -4, { deposit: 3000 });
      await dispatch(b, -7); await receive(b, -4); await entry(b, 'PAYMENT', 500, -7); await entry(b, 'DEPOSIT', 3000, -7);
      b = await make('PAST — paid battery, security refund pending', 4, [b200[0]], -6, -3, { deposit: 1500 });
      await dispatch(b, -6); await receive(b, -3); await entry(b, 'DEPOSIT', 1500, -6); await payRemaining(b, -3);
      b = await make('PAST — damaged jumbo cooler with repair charge', 5, [j[1]], -5, -3, { deposit: 3000 });
      await dispatch(b, -5); await receive(b, -3, 'DAMAGED'); await entry(b, 'DEPOSIT', 3000, -5); await entry(b, 'CHARGE', 650, -3, 'Demo wheel and water-pump repair charge'); await entry(b, 'PAYMENT', 700, -3);
      b = await make('PAST — battery cable missing, inspection pending', 6, [b200[1]], -6, -4, { deposit: 1500 });
      await dispatch(b, -6); await receive(b, -4, 'MISSING_ACCESSORIES'); await entry(b, 'DEPOSIT', 1500, -6); await entry(b, 'CHARGE', 250, -4, 'Demo missing battery cable');
      b = await make('PAST — fixed package and discount, fully settled', 7, [j[2]], -9, -7, { package: 1800 });
      await dispatch(b, -9); await receive(b, -7); await entry(b, 'DISCOUNT', 150, -7, 'Demo package discount'); await payRemaining(b, -7); await close(b);
      b = await make('PAST — invoice tax example with exclusive GST', 8, [b150[1]], -10, -8, { tax: true, inclusive: false });
      await dispatch(b, -10); await receive(b, -8); await payRemaining(b, -8); await close(b);
      // Correction/reversal remains visible in the ledger.
      b = await make('PAST — payment correction / reversed receipt', 9, [c[2]], -4, -2);
      await dispatch(b, -4); await receive(b, -2); await entry(b, 'PAYMENT', 150, -4, 'Incorrect demo cash entry', 'CASH');
      const wrong = (await detail(b)).ledger.find(e => e.type === 'PAYMENT');
      await ledgerAction(user, b._id, { notes: `${MARKER} Corrected wrong demo amount` }, session, wrong._id);
      await payRemaining(b, -2); await close(b);
      // Cancellation with an outgoing rent refund still to be recorded.
      b = await make('CANCELLED — cancellation fee and rent refund pending', 0, [c[3]], -3, -2);
      await entry(b, 'PAYMENT', 350, -4); await entry(b, 'DEPOSIT', 2000, -4);
      await bookingAction(user, b._id, 'cancel', { notes: `${MARKER} Customer cancelled before pickup` }, session);
      await entry(b, 'CHARGE', 100, -3, 'Demo cancellation fee');
      b = await make('CANCELLED — rent and security actually refunded', 1, [b150[2]], -3, -2, { deposit: 1200 });
      await entry(b, 'PAYMENT', 180, -4); await entry(b, 'DEPOSIT', 1200, -4);
      await bookingAction(user, b._id, 'cancel', { notes: `${MARKER} Fully refunded cancellation` }, session);
      await entry(b, 'PAYMENT_REFUND', 180, -3); await entry(b, 'DEPOSIT_REFUND', 1200, -3);
      b = await make('NO SHOW — customer did not collect equipment', 10, [c[4]], -2, -1);
      await bookingAction(user, b._id, 'no-show', { notes: `${MARKER} No pickup and no payment` }, session);
      // Current physical custody: overdue, normal active and partial return.
      b = await make('OVERDUE — jumbo cooler two days late', 2, [c[3]], -4, -2);
      await dispatch(b, -4); await entry(b, 'DEPOSIT', 2000, -4); await entry(b, 'PAYMENT', 350, -4);
      b = await make('ACTIVE — battery due back today', 3, [b150[2]], -2, 0, { returnHour: 18, deposit: 1200 });
      await dispatch(b, -2); await entry(b, 'DEPOSIT', 1200, -2); await entry(b, 'PAYMENT', 180, -2);
      b = await make('ACTIVE — cooler and battery on delivery rental', 4, [j[3], b200[2]], -1, 2, { delivery: true, deposit: 4500 });
      await dispatch(b, -1); await entry(b, 'DEPOSIT', 4500, -1); await entry(b, 'PAYMENT', 1000, -1); await entry(b, 'CHARGE', 150, -1, 'Demo delivery charge');
      b = await make('PARTIAL RETURN — cooler received, battery still with customer', 5, [c[4], b150[3]], -4, -1, { deposit: 3200 });
      await dispatch(b, -4); await receive(b, -2, 'GOOD', 0); await entry(b, 'DEPOSIT', 3200, -4); await entry(b, 'PAYMENT', 500, -4);
      // Future reservations and same-day pickup.
      b = await make('TODAY PICKUP — confirmed jumbo cooler', 6, [c[0]], 0, 2);
      await entry(b, 'PAYMENT', 200, -1, 'Demo advance rent for today pickup');
      b = await make('FUTURE — cooler + battery booking with advance and deposit', 7, [c[1], b200[3]], 2, 5, { delivery: true, deposit: 3500 });
      await entry(b, 'PAYMENT', 500, -1); await entry(b, 'DEPOSIT', 1500, -1);
      await make('FUTURE — unpaid jumbo equipment reservation', 8, [j[0]], 5, 8, { deposit: 3000 });
      b = await make('FUTURE — package reservation for a function', 9, [j[2]], 7, 9, { package: 2200 });
      await entry(b, 'PAYMENT', 800, -1, 'Demo package booking advance');
      await make('DRAFT — quote only, no unit reservation', 11, [b150[4]], 3, 6, { draft: true, deposit: 1200 });
      await make('DRAFT — cooler quotation for next month', 10, [c[5]], 25, 28, { draft: true });
      // Retired units remain in history and their permanent IDs are never reused.
      const retired = await RentalAsset.findOne({ _id: b200[5]._id, shop_id: SHOP_ID, deleted_at: null }).session(session);
      retired.status = 'RETIRED'; retired.notes = `${MARKER} Old demo battery retired from rental fleet`;
      await retired.save({ session });
      await audit(user, 'ASSET_UPDATED', { status: 'RETIRED', notes: retired.notes }, session, null, retired._id);
      inserted = { customers: customers.length, products: catalogue.length, assets: 28, bookings: booked.length, images: Object.keys(pictures).length, seed_date_ist: `${dateParts.year}-${dateParts.month}-${dateParts.day}` };
      await RentalOperation.create([{ shop_id: SHOP_ID, key: OPERATION_KEY, fingerprint: 'rental-demo-v1-explicit-test-shop', result: inserted }], { session });
    }, { maxCommitTimeMS: 15000 });
  } finally { await session.endSession(); }
  console.log(JSON.stringify({ inserted, ...await verifyDemo(SHOP_ID) }, null, 2));
}

async function main() {
  const uri = process.env.MONGODB_URI || process.env.MONGO_URI;
  if (!uri) throw new Error('MISSING_DATABASE_CONFIG');
  await mongoose.connect(uri, { autoIndex: false, serverSelectionTimeoutMS: 8000, connectTimeoutMS: 8000 });
  const shop = await Shop.findOne({ _id: SHOP_ID, deleted_at: null }).select('_id shop_name timezone').lean();
  if (!shop) throw new Error('TEST_SHOP_NOT_FOUND');
  const users = await User.find({ shop_id: SHOP_ID, deleted_at: null }).select('_id role').populate({ path: 'role', match: { shop_id: SHOP_ID, deleted_at: null }, select: 'name permissions' }).lean();
  const actor = users.find(u => u.role?.name?.toUpperCase() === 'OWNER' || u.role?.permissions?.includes('all')) || users.find(u => ['rentals_manage', 'rentals_operate', 'rentals_payments'].every(p => u.role?.permissions?.includes(p)));
  const filter = { shop_id: SHOP_ID, deleted_at: null };
  const counts = {};
  for (const [name, model] of Object.entries({ customers: Customer, products: RentalProduct, assets: RentalAsset, bookings: RentalBooking })) counts[name] = await model.countDocuments(filter);
  counts.ledger_entries = await RentalLedgerEntry.countDocuments({ shop_id: SHOP_ID });
  console.log(JSON.stringify({ shop_id: SHOP_ID, shop_name: shop.shop_name, timezone: shop.timezone, eligible_actor: !!actor, role_names: users.map(u => u.role?.name || 'Missing role'), existing: counts }, null, 2));
  if (process.argv.includes('--apply')) await seed(actor);
  if (process.argv.includes('--verify')) {
    const receipt = await RentalLedgerEntry.findOne({ shop_id: SHOP_ID, type: 'PAYMENT', reversed_at: null, notes: { $regex: '\\[RENTAL-DEMO-V1\\]' } }).sort({ occurred_at: 1 }).select('booking_id').lean();
    const booking = receipt ? await RentalBooking.findOne({ shop_id: SHOP_ID, _id: receipt.booking_id, deleted_at: null }).select('customer_id').lean() : null;
    const customer = booking ? await Customer.findOne({ shop_id: SHOP_ID, _id: booking.customer_id, deleted_at: null, notes: { $regex: '\\[RENTAL-DEMO-V1\\]' } }).select('_id').lean() : null;
    const ledger = customer ? await CustomerLedgerService.getCustomerLedger({ shopId: SHOP_ID, customerId: customer._id }) : null;
    const marker = await RentalOperation.findOne({ shop_id: SHOP_ID, key: OPERATION_KEY }).select('result').lean();
    console.log(JSON.stringify({ ...await verifyDemo(SHOP_ID), seed_complete: !!marker,
      customer_ledger_verified: !!ledger?.statement?.entries.some(e => e.meta?.source === 'RENTAL'),
      customer_rental_receipts_visible: ledger?.rental_payments?.length || 0,
      original_customers_preserved: counts.customers - (marker?.result?.customers || 0) === 22,
    }, null, 2));
  }
}
main().catch(error => {
  // Never print a driver error or URI: those may contain database credentials.
  const known = ['MISSING_DATABASE_CONFIG', 'TEST_SHOP_NOT_FOUND', 'NO_ELIGIBLE_SHOP_ACTOR', 'DEMO_NAMESPACE_ALREADY_EXISTS', 'DEMO_CUSTOMER_COLLISION', 'DEMO_ALREADY_SEEDED', 'DEMO_IMAGE_UPLOAD_FAILED', 'DEMO_VERIFICATION_FAILED'];
  console.error(known.includes(error.message) ? error.message : `DATABASE_CHECK_FAILED (${error.code || error.name || 'unknown'})`);
  process.exitCode = 1;
}).finally(() => mongoose.disconnect());
