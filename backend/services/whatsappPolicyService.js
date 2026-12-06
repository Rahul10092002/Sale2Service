import mongoose from 'mongoose';
import Shop from '../models/Shop.js';

export function whatsappPolicyForShop(shop, reminder = false) {
  if (!shop || shop.deleted_at) return { allowed: false, code: 'WHATSAPP_SHOP_UNAVAILABLE', message: 'WhatsApp sending requires an active shop.' };
  if (shop.whatsapp_enabled === false) return { allowed: false, code: 'WHATSAPP_DISABLED', message: 'WhatsApp messages are turned off in this shop’s settings.' };
  if (reminder && shop.whatsapp_reminders_enabled === false) return { allowed: false, code: 'WHATSAPP_REMINDERS_DISABLED', message: 'WhatsApp reminders and wishes are turned off in this shop’s settings.' };
  return { allowed: true };
}

// No cache: a queued job must read the latest setting immediately before sending.
// Missing tenant context or an unavailable policy must never cause a billable send.
export async function getWhatsAppPolicy(shopId, reminder = false) {
  if (!mongoose.isValidObjectId(shopId)) return whatsappPolicyForShop(null, reminder);
  try {
    const shop = await Shop.findOne({ _id: shopId, deleted_at: null }).select('whatsapp_enabled whatsapp_reminders_enabled deleted_at').lean();
    return whatsappPolicyForShop(shop, reminder);
  } catch {
    return { allowed: false, code: 'WHATSAPP_POLICY_UNAVAILABLE', message: 'WhatsApp sending paused because shop settings could not be checked.' };
  }
}
export const skippedWhatsApp = policy => ({ success: false, skipped: true, code: policy.code, message: policy.message, error: policy.message });
export const isReminderMessage = (template, type) => /remind|upcoming|overdue|service_missed|warranty|birthday|anniversary|festival|wish|emi|daily_.*summary/i.test(`${template || ''} ${type || ''}`);
