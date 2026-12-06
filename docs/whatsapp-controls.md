# Shop WhatsApp controls

Settings → Shop & Business → WhatsApp messages & reminders exposes two switches:

- `whatsapp_enabled`: master control. False blocks all app-sent WhatsApp messages,
  including invoices, receipt notifications, text, reminders, wishes and campaigns.
- `whatsapp_reminders_enabled`: when the master stays on, false blocks reminders,
  birthdays/anniversaries/festival wishes and owner summaries. Transactional invoice
  and payment-receipt notifications can remain enabled. Manual/forced reminder
  requests do not bypass this setting.

Both fields default to true for existing shops. They are explicitly whitelisted
and require boolean values in the shop profile service. Existing settings_view /
settings_edit authorization remains in place. Save Settings applies the changes.

The MSG91 template/text and Twilio entry points query the active shop immediately
before submission. There is no enabled-policy cache. Missing tenant context,
deleted shops, or an unavailable policy fails closed without a provider request.
Scheduler MessageSender marks blocked logs SKIPPED, without advancing sent flags
or incrementing send failures. Payment reminders filter disabled shops and check
again at dispatch; EMI checks before claiming delivery. Direct festival-campaign
requests also check the policy and pause without consuming queued recipients.
Invoice retries and manual invoice sends do not mark disabled messages as sent.

Restart/deploy the updated backend before relying on these controls: an already
running older Node process cannot enforce code it has not loaded. Provider requests
already submitted before disabling cannot be recalled. Switching these settings
does not change other shops, customer data, invoice balances or rental records.

Offline checks (from backend):

```powershell
node --test tests/whatsappPolicy.test.js
node tests/whatsapp-settings-ui-smoke.mjs
```

The browser check expects a frontend dev server at 127.0.0.1:5174 and intercepts
every API call. No live WhatsApp or test messaging scripts are run.
