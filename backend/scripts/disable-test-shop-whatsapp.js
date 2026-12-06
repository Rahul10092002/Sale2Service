import dotenv from 'dotenv';
import mongoose from 'mongoose';
import Shop from '../models/Shop.js';

// The testing shop explicitly identified by the user in this task; no arbitrary IDs.
const shopId = '696f000487f0258e94f1ee1b';
dotenv.config({ quiet: true });
async function main() {
  const uri = process.env.MONGODB_URI || process.env.MONGO_URI;
  if (!uri) throw new Error('MISSING_DATABASE_CONFIG');
  await mongoose.connect(uri, { autoIndex: false, serverSelectionTimeoutMS: 8000, connectTimeoutMS: 8000 });
  const filter = { _id: shopId, deleted_at: null };
  const shop = await Shop.findOne(filter).select('shop_name whatsapp_enabled whatsapp_reminders_enabled').lean();
  if (!shop) throw new Error('TEST_SHOP_NOT_FOUND');
  if (process.argv.includes('--apply')) await Shop.updateOne(filter, { $set: { whatsapp_enabled: false, whatsapp_reminders_enabled: false } }, { runValidators: true });
  const saved = await Shop.findOne(filter).select('shop_name whatsapp_enabled whatsapp_reminders_enabled').lean();
  console.log(JSON.stringify({ shop_id: shopId, shop_name: saved.shop_name, whatsapp_enabled: saved.whatsapp_enabled !== false, whatsapp_reminders_enabled: saved.whatsapp_reminders_enabled !== false, applied: process.argv.includes('--apply') }, null, 2));
}
main().catch(error => { console.error(['MISSING_DATABASE_CONFIG', 'TEST_SHOP_NOT_FOUND'].includes(error.message) ? error.message : `DATABASE_OPERATION_FAILED (${error.code || error.name})`); process.exitCode = 1; }).finally(() => mongoose.disconnect());
