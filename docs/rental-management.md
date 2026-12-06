# Rental management

## Entry points and mobile navigation

`/rentals` opens with compact shortcuts for Bookings & returns, Payments &
deposits, Check availability, Rental items, Reports and Settings. A three-cell
today/overdue strip is followed immediately by the searchable booking list.
Booking rows are compact. The collapsed full dashboard/balance summary sits
between the today/overdue strip and the list; expanding it reveals the figures.
There is no horizontally scrolling tab bar. Each tool has a home link and a
native selector to open another tool. Desktop: immediately after Invoices in the
sidebar. Mobile/PWA: More → Rentals. Diwali Wishes was removed from the sidebar.

Rental inputs now use date pickers only, including new bookings, calendar,
handover/return, rescheduling, extensions and payments. Existing timestamps and
agreed billing boundaries are preserved internally. This UI change does not
rewrite old booking or payment records. The quick mobile form shows two date
fields side by side, eight units per page, collapsible rate editing and a single
optional section for deposit, delivery, tax and notes. Cards use compact spacing.

## Operator workflow

1. Add a rental product/model and its physical assets in Rental items. Categories
   are free text. Add 1–100 units at once, or give a single unit a custom number.
   Product photographs and individual unit photographs are separate. Asset numbers
   and nonempty serial numbers are unique per shop, including retired records.
2. Optionally link an existing in-stock purchase unit. Its purchase information is
   retained and the unit becomes reserved for rental use. Retiring an asset does
   not release its physical inventory unit for sale.
3. Select an existing customer, dates/times and available units. Confirmed bookings
   reserve exact units; drafts do not. The agreed rates, tax treatment, terms,
   grace period, minimum days, early-return policy and cleaning buffer are saved
   with the booking. Later product/settings changes do not change old bookings.
4. Record rent advances and refundable security separately in the booking ledger.
   Required deposit is a reminder/expectation, not a receipt or compulsory block.
5. Give each item using its actual handover time, accessories and condition photos.
   Before handover, units can be replaced and bookings rescheduled. Extensions
   recheck availability and preserve the original extra-day tariff boundary.
6. Receive each item independently. Actual return time stops its running rent;
   other items continue. Damaged/missing-accessory returns enter maintenance.
7. Add explicit damage, delivery or other charges with reasons. Collect remaining
   rent, explicitly apply held security, and record actual refunds. Close only
   after all items are returned and rent/deposit/refund balances are settled.

Customer search follows the invoice screen's search-first behavior: no initial
list/request, minimum three characters, 350ms debounce, name or phone lookup,
clear/change selection and a compact selected-customer summary. Phone searches
accept digits, spaces and the +91/leading-zero formats.

Customer → All Activity and Account Statement merge sales and rental entries.
Payments also shows rental receipts and refunds beside invoice receipts. Every
rental event retains its booking reference. Security movements show their amount
but do not debit/credit the customer's invoice/rent receivable; applying a deposit
explicitly credits rent. Rental charges use the authoritative tax total once,
and charge/discount detail rows are informational, preventing double posting.
Undispatched future quotes are not ledger debts; advances remain visible as rent
credit. Running rental estimates are marked until actual return.

The customer header shows combined invoice/rental dues, with a separate breakdown
of rent, invoice dues, rental security and refunds. Existing `summary.total_due`
and invoice payment allocation retain their sales meaning; `combined_due` and
the `rental_*` summary fields provide the unified account view. The invoice payment
dialog explicitly excludes rental rows. Rental changes invalidate the customer
ledger query, so payment/reversal changes are reflected on return to that screen.

Daily billing means elapsed 24-hour periods, rounded up after the configured grace
period. A fixed package has one base charge plus extra-day charges after the
original agreed period. Early-return billing is either actual use or at least
the booked period. A booking extension retains the original rate boundary.
Active totals are estimates until return. Tax/discount/rounding/payment amounts
use `shared/invoiceMath.js`; duration calculations live in `shared/rentalMath.js`.

Rental printouts are booking/account statements, with a browser Print/Save PDF
action. They do not create a sales invoice, deduct sales stock, send a WhatsApp
message, or represent a separately numbered statutory tax invoice.

## Architecture and safety

- New tenant-scoped collections are defined in `backend/models/Rental.js`.
  Rental products form a reusable model catalogue; the existing Products endpoint
  is based on sales InvoiceItems and is not reused as a rental catalogue.
- Mutations require `Idempotency-Key`, stored atomically with their result.
  Retrying the same request returns its committed result. Reusing the key for a
  different payload is rejected. Financial entries are corrected by reversal,
  not deleted. Deposits are liabilities, not rent income.
- Booking mutations serialize on the booking. Availability-changing transactions
  write each affected asset's lock_version, in stable order, before overlap checks.
  MongoDB transaction write conflicts therefore retry and recheck availability.
  A transaction alone without these common writes would permit double booking.
- An overdue physical unit blocks future reservations until returned. A late return
  does not cancel the next reservation: staff must replace its unit or reschedule.
  Calendar/booking views surface reserved and overdue periods.
- Every new query scopes to JWT shop context; client shop IDs are ignored.
  Operational ledger/audit/counter/operation collections have no soft-delete flag.
- Purchase-linked units have a rental_asset_id. Inventory document/query guards
  block selling, serial changes and soft-deleting these units. InvoiceItem saves
  also reject rental asset serials, including rental-only units.
- Rentals are served through `/v1/rentals`; the backend process must be restarted
  after deploying these routes. MongoDB must support transactions (replica set,
  including Atlas). No standalone/nontransactional write fallback is used.
- Images use the existing authenticated Cloudinary image upload path/service.
  Real Cloudinary credentials are required for uploads. No live messaging was added.
- OWNER/all permissions work automatically. Staff need `rentals_view`, plus the
  relevant action permissions exposed in Users → Roles: `rentals_create`,
  `rentals_manage`, `rentals_operate`, `rentals_payments`, `rentals_price`,
  `rentals_refund`, `rentals_reports`, `rentals_settings`.
- This does not add offline financial writes: booking/settlement mutations require
  a server connection so availability and payment validation remain authoritative.

## Verification

From `backend`:

```powershell
node --test tests/rentalMath.test.js tests/rentalService.test.js tests/rentalCustomerLedger.test.js
node --test tests/rental.integration.test.js
```

The integration suite skips unless `RENTAL_TEST_MONGODB_URI` is explicitly set.
It accepts only a local URI with database prefix `warrantydesk_rental_test_`, using
a disposable MongoDB replica set. It does not read the application's .env or
connect to its configured production database. It exercises competing bookings,
cross-tenant access, idempotency, returns, financial settlement and sales guards.
Cleanup targets only the two random tenant IDs created by that run.

Browser checks use Puppeteer, a frontend dev server at `127.0.0.1:5174`, and
`node tests/rental-ui-smoke.mjs`. Every API request is mocked; external requests
are blocked. No real customer, payment, upload or message is changed. The suite
checks 320px, 360px, 390px and desktop routes, horizontal overflow, navigation,
search-only customer suggestions, dialogs, booking submission and rental entries
in the customer's activity/payments views. Chrome's path can be set using
`RENTAL_CHROME_PATH`.

From `frontend`, `npm run build` verifies the Vite/PWA bundle. Focused ESLint can
be run with `node node_modules/eslint/bin/eslint.js src/pages/rentals src/features/rentals`.

## Demo dataset for the explicitly authorized testing shop

`backend/scripts/seed-rental-demo.js` is hardcoded to shop
`696f000487f0258e94f1ee1b`; it cannot accept another tenant ID. Run from backend:

```powershell
node scripts/seed-rental-demo.js --inspect
node scripts/seed-rental-demo.js --apply
node scripts/seed-rental-demo.js --verify
```

Inspect is read-only. Apply creates clearly marked `[DEMO]` customers and
`DEMO-*` assets, cooler/battery illustrations, daily/package bookings, past and
future reservations, current custody, overdue/partial returns, damage, payments,
deposits, adjustments, refunds and a reversed receipt. Customer phone numbers are
deliberately non-dialable demo values. No WhatsApp/SMS jobs or real transfers run.
It uses the rental business services and a transaction, preserves existing shop
records/settings/roles, and records one tenant-scoped operation marker. Rerunning
after success verifies the dataset without inserting duplicates or resetting any
test edits. It does not contain a delete/reset operation.

## Subsequent enhancements

Hourly/weekly/monthly billing, automatic reminders, QR labels, bulk CSV import,
category-only booking allocation and automatic statutory invoice integration are
separate future enhancements. The current release supports daily and fixed-package
rentals, exact physical units, future/past bookings, per-unit custody, photographs,
returns, charges, deposits, refunds, reports and a printable account statement.
