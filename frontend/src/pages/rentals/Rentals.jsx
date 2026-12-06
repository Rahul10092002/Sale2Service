import { createElement, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { Plus, CalendarDays, Package, Receipt, Wallet, BarChart3, Settings, ArrowLeft } from 'lucide-react';
import { Button } from '../../components/ui/index.js';
import { useGetRentalQuery } from '../../features/rentals/rentalApi.js';
import { usePermissions } from '../../hooks/usePermissions.js';
import RentalAssets, { RentalAssetDetails } from './RentalAssets.jsx';
import RentalBookingForm from './RentalBookingForm.jsx';
import RentalBookingDetails from './RentalBookingDetails.jsx';
import { Field, Empty, QueryState, BookingCard, Pages } from './RentalUI.jsx';
import { panel, inputClass, money, stamp, localDate, iso, useRentalWrite } from './rentalUtils.js';

function Overview() {
  const query = useGetRentalQuery({ resource: 'overview' }, { pollingInterval: 60000 });
  const [status, setStatus] = useState(''), [search, setSearch] = useState(''), [page, setPage] = useState(1);
  const active = useGetRentalQuery({ resource: 'bookings', status, search, page, limit: 8 });
  const q = query.data;
  return <div className="space-y-2">
    <QueryState query={query} />
    {q && <div className="grid grid-cols-3 gap-1.5">{[['Pickup today', q.pickups_today || 0, '/rentals?tab=bookings&status=CONFIRMED'], ['Return today', q.returns_today || 0, '/rentals?tab=bookings&status=ACTIVE'], ['Overdue', q.overdue || 0, '/rentals?tab=bookings&overdue=true']].map(([label, value, path]) => <Link to={path} key={label} className={`${panel} px-2 py-1.5 flex items-center justify-between gap-1 min-h-11`}><span className="text-[10px] text-slate-500 leading-3">{label}</span><strong className={`text-sm ${label === 'Overdue' && value ? 'text-red-600' : ''}`}>{value}</strong></Link>)}</div>}
    {q && <details className={`${panel} p-2.5`}><summary className="min-h-9 cursor-pointer text-xs font-semibold">Full rental summary & balances</summary><div className="grid grid-cols-2 lg:grid-cols-4 gap-2 mt-2">{[['Available units', q.assets.AVAILABLE || 0], ['With customers', q.assets.OUT || 0], ['Maintenance', q.assets.MAINTENANCE || 0], ['Rent due / estimated', money(q.due)], ['Security held', money(q.deposit_held)], ['Rent refundable', money(q.refund_due)]].map(([label, value]) => <div className="bg-slate-50 dark:bg-dark-input rounded-lg px-2 py-1.5" key={label}><p className="text-[10px] text-slate-500">{label}</p><strong className="text-sm">{value}</strong></div>)}</div></details>}
    <div className="flex items-center justify-between min-h-8"><h2 className="text-xs font-bold">Bookings {active.data ? `(${active.data.total})` : ''}</h2><Link className="text-[11px] text-blue-600 min-h-8 flex items-center" to="/rentals?tab=bookings">View all →</Link></div>
    <div className="grid grid-cols-2 gap-2"><input aria-label="Search home bookings" className={inputClass} placeholder="Booking number" value={search} onChange={e => { setSearch(e.target.value); setPage(1); }} /><select aria-label="Home booking status" className={inputClass} value={status} onChange={e => { setStatus(e.target.value); setPage(1); }}><option value="">All bookings</option><option value="ACTIVE">On rent</option><option value="CONFIRMED">Upcoming</option><option value="PARTIAL_RETURN">Partial return</option><option value="RETURNED">Returned</option><option value="CLOSED">Closed</option><option value="DRAFT">Draft</option><option value="CANCELLED">Cancelled</option><option value="NO_SHOW">No-show</option></select></div>
    <QueryState query={active} /><div className="grid md:grid-cols-2 xl:grid-cols-3 gap-1.5">{active.data?.bookings.map(b => <BookingCard key={b._id} booking={b} />)}</div>
    {active.data && !active.data.bookings.length && <Empty text="No matching bookings. Add items or create a new booking." />}
    {active.data?.total > 8 && <Pages page={page} total={active.data.total} limit={8} onChange={setPage} />}

  </div>;
}

function Bookings({ collections = false }) {
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState(''), [status, setStatus] = useState(() => params.get('status') || ''), [page, setPage] = useState(1);
  const overdue = params.get('overdue') === 'true', customerId = params.get('customer_id') || '';
  const query = useGetRentalQuery({ resource: 'bookings', search, status, page, overdue, customer_id: customerId });
  const bookings = query.data?.bookings || [];
  return <div className="space-y-2"><div className={`${panel} p-3 space-y-2`}><div className="grid sm:grid-cols-2 gap-2"><input className={inputClass} aria-label="Search bookings" placeholder="Search booking number…" value={search} onChange={e => { setSearch(e.target.value); setPage(1); }} /><select className={inputClass} aria-label="Booking status" value={status} onChange={e => { setStatus(e.target.value); setPage(1); }}><option value="">All bookings</option>{['DRAFT', 'CONFIRMED', 'ACTIVE', 'PARTIAL_RETURN', 'RETURNED', 'CLOSED', 'CANCELLED', 'NO_SHOW'].map(s => <option key={s}>{s}</option>)}</select></div><div className="flex flex-wrap gap-3 text-xs"><label className="inline-flex items-center gap-2 min-h-8"><input type="checkbox" checked={overdue} onChange={e => { const p = new URLSearchParams(params); e.target.checked ? p.set('overdue', 'true') : p.delete('overdue'); setParams(p); setPage(1); }} />Overdue only</label>{customerId && <Button size="xs" variant="secondary" onClick={() => { const p = new URLSearchParams(params); p.delete('customer_id'); setParams(p); }}>Clear customer filter</Button>}</div>{collections && <p className="text-xs text-slate-500">Rent due, held deposits and refunds are shown separately. Active rental totals continue to accrue until return.</p>}</div><QueryState query={query} /><div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-3">{bookings.map(b => <BookingCard key={b._id} booking={b} />)}</div>{query.data && !bookings.length && <Empty text="No bookings match these filters." />}<Pages page={page} total={query.data?.total} onChange={setPage} /></div>;
}

function Calendar() {
  const [start, setStart] = useState(() => localDate()), [end, setEnd] = useState(() => localDate(new Date(Date.now() + 7 * 86400000))), [page, setPage] = useState(1);
  const valid = start && end && +new Date(end) > +new Date(start);
  const query = useGetRentalQuery({ resource: 'assets', start: valid ? iso(start) : '', end: valid ? iso(end) : '', page }, { skip: !valid });
  return <div className="space-y-2"><div className={`${panel} p-3 grid sm:grid-cols-2 gap-3`}><Field label="From"><input className={inputClass} type="date" value={start} onChange={e => setStart(e.target.value)} /></Field><Field label="To"><input className={inputClass} type="date" value={end} min={start} onChange={e => setEnd(e.target.value)} /></Field><p className="text-xs text-slate-500 sm:col-span-2">Each row is one physical unit. Blue blocks show its reserved periods; overdue units need attention before another handover.</p></div>{!valid && <p className="text-xs text-red-600">Choose a valid date range.</p>}<QueryState query={query} />{valid && query.data?.assets.map(a => <div key={a._id} className={`${panel} p-3 space-y-2`}><div className="flex justify-between text-xs"><Link to={`/rentals/assets/${a._id}`} className="font-semibold text-blue-600">{a.asset_number} · {a.product_id?.name}</Link><span className={a.available ? 'text-emerald-600' : 'text-amber-600'}>{a.available ? 'Available for period' : a.status === 'MAINTENANCE' ? 'Maintenance' : a.status === 'RETIRED' ? 'Retired' : 'Reserved / overdue'}</span></div><div className="relative h-7 rounded-md overflow-hidden bg-slate-100 dark:bg-dark-input">{a.reservations.map(r => {
    const left = Math.max(0, (+new Date(r.handed_over_at || r.planned_start) - +new Date(start)) / (+new Date(end) - +new Date(start)) * 100);
    const right = Math.min(100, (+new Date(r.planned_end) - +new Date(start)) / (+new Date(end) - +new Date(start)) * 100);
    return right > left ? <Link key={r._id} to={`/rentals/bookings/${r.booking_id}`} title={`${r.booking_number}: ${stamp(r.planned_start)} — ${stamp(r.planned_end)}`} className="absolute inset-y-0 bg-blue-600 text-white text-[10px] px-1 py-1.5 truncate rounded" style={{ left: `${left}%`, width: `${right - left}%` }}>{r.booking_number}</Link> : null;
  })}</div>{a.conflicts.map(r => <Link className="block text-[11px] text-slate-500" key={r._id} to={`/rentals/bookings/${r.booking_id}`}>{r.booking_number} · {stamp(r.planned_start)} → {stamp(r.planned_end)}</Link>)}</div>)}{query.data && <Pages page={page} total={query.data.total} onChange={setPage} />}</div>;
}

function SettingsForm({ initial }) {
  const [form, setForm] = useState(initial), { save, saving } = useRentalWrite();
  const submit = async e => { e.preventDefault(); try { await save('settings', form, 'PUT'); } catch { /* toast */ } };
  return <form className={`${panel} p-3 space-y-4 max-w-2xl`} onSubmit={submit}><h2 className="font-semibold text-sm">Rental defaults</h2><p className="text-xs text-slate-500">Changes apply to new bookings. Every existing booking keeps its agreed terms.</p>{[['minimum_days', 'Minimum billable days', 1, 365], ['grace_minutes', 'Grace period (minutes)', 0, 1440], ['buffer_minutes', 'Gap between bookings (minutes)', 0, 10080]].map(([key, label, min, max]) => <Field key={key} label={label}><input className={inputClass} required type="number" min={min} max={max} value={form[key]} onChange={e => setForm(f => ({ ...f, [key]: e.target.value }))} /></Field>)}<Field label="Early return billing"><select className={inputClass} value={form.early_return_policy} onChange={e => setForm(f => ({ ...f, early_return_policy: e.target.value }))}><option value="BOOKED">Charge at least the booked period</option><option value="ACTUAL">Charge actual usage (minimum days apply)</option></select></Field><Field label="Terms printed on rental slip"><textarea rows={5} className={inputClass} maxLength={5000} value={form.terms || ''} onChange={e => setForm(f => ({ ...f, terms: e.target.value }))} /></Field><Button type="submit" loading={saving}>Save rental settings</Button></form>;
}
function RentalSettings() {
  const query = useGetRentalQuery({ resource: 'settings' });
  return <><QueryState query={query} />{query.data && <SettingsForm initial={query.data} />}</>;
}
function Reports() {
  const [start, setStart] = useState(() => localDate().slice(0, 8) + '01'), [end, setEnd] = useState(() => localDate(new Date(Date.now() + 86400000)).slice(0, 10));
  const valid = start && end && +new Date(end) > +new Date(start);
  const query = useGetRentalQuery({ resource: 'reports', start: valid ? iso(`${start}T00:00`) : '', end: valid ? iso(`${end}T00:00`) : '' }, { skip: !valid });
  const r = query.data;
  const download = () => {
    const cell = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const csv = [['Receipt', 'Date', 'Type', 'Amount', 'Method', 'Reference', 'Description'], ...r.entries.map(e => [e.receipt_number, e.occurred_at, e.type, e.amount, e.payment_method, e.reference, e.notes])].map(row => row.map(v => cell(/^[=+\-@\t\r]/.test(String(v)) ? `'${v}` : v)).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' }));
    const a = document.createElement('a'); a.href = url; a.download = `rental-ledger-${start}-${end}.csv`; a.click(); URL.revokeObjectURL(url);
  };
  return <div className="space-y-2"><div className={`${panel} p-3 grid sm:grid-cols-2 gap-3`}><Field label="From (inclusive)"><input className={inputClass} type="date" value={start} onChange={e => setStart(e.target.value)} /></Field><Field label="To (exclusive)"><input className={inputClass} type="date" value={end} onChange={e => setEnd(e.target.value)} /></Field></div><QueryState query={query} />{r && <><div className="grid grid-cols-2 lg:grid-cols-3 gap-3">{[['Rent collected', r.rental_collections], ['Rent refunded', r.rental_refunds], ['Net rent collections', r.net_collections], ['Deposits received', r.deposits_received], ['Deposits refunded', r.deposits_refunded], ['Deposit applied to rent', r.deposits_applied], ['Current rent due (all dates)', r.current_due], ['Current held deposits (all dates)', r.current_deposit_held]].map(([label, value]) => <div className={`${panel} p-3`} key={label}><p className="text-[11px] text-slate-500">{label}</p><strong className="text-lg">{money(value)}</strong></div>)}</div><Button variant="secondary" size="sm" onClick={download}>Export period ledger CSV</Button><div className={`${panel} p-3`}><h2 className="text-sm font-semibold mb-3">Physical usage in selected period</h2>{r.utilization.map(u => <div className="flex justify-between gap-2 text-xs py-2 border-b border-slate-100 dark:border-dark-border" key={u.asset_number}><span>{u.asset_number} · {u.product_name}</span><strong>{u.hours} hours</strong></div>)}{!r.utilization.length && <p className="text-xs text-slate-500">No physical rental usage in this period.</p>}</div></>}</div>;
}

export default function Rentals() {
  const [params, setParams] = useSearchParams(), { hasPermission } = usePermissions();
  const tab = params.get('tab') || 'overview';
  const tools = [
    { key: 'bookings', title: 'Bookings & returns', description: 'Upcoming, on rent, past bookings and item returns', icon: Receipt, color: 'bg-blue-50 text-blue-600 dark:bg-blue-950/40' },
    { key: 'collections', title: 'Payments & deposits', description: 'Collect rent, check dues and return security deposits', icon: Wallet, color: 'bg-emerald-50 text-emerald-600 dark:bg-emerald-950/40' },
    { key: 'calendar', title: 'Check availability', description: 'Choose dates to find free units and see reservations', icon: CalendarDays, color: 'bg-violet-50 text-violet-600 dark:bg-violet-950/40' },
    { key: 'assets', title: 'Rental items', description: 'Add units, photos, rates and view each item’s history', icon: Package, color: 'bg-amber-50 text-amber-600 dark:bg-amber-950/40' },
    ...(hasPermission('rentals_reports') ? [{ key: 'reports', title: 'Reports', description: 'Collections, deposits, item usage and export', icon: BarChart3, color: 'bg-sky-50 text-sky-600 dark:bg-sky-950/40' }] : []),
    ...(hasPermission('rentals_settings') ? [{ key: 'settings', title: 'Rental settings', description: 'Billing rules, grace period and rental terms', icon: Settings, color: 'bg-slate-100 text-slate-600 dark:bg-dark-input' }] : []),
  ];
  const selectedTool = tools.find(t => t.key === tab);
  if (!hasPermission('rentals_view')) return <div className="p-6 text-sm">You do not have permission to view Rentals. Ask your shop owner to update your role.</div>;
  return <RentalPage>
    <div className={`${panel} p-2.5 mb-2 space-y-1.5`}>
      {selectedTool && <Link to="/rentals" className="inline-flex min-h-11 items-center gap-2 text-xs font-semibold text-blue-600 dark:text-blue-400"><ArrowLeft size={16} />Rental home</Link>}
      <div className="flex items-center justify-between gap-2"><div className="min-w-0"><h1 className="text-base font-bold">{selectedTool?.title || 'Rental Management'}</h1>{selectedTool && <p className="text-[11px] text-slate-500 mt-1">{selectedTool.description}</p>}</div>{hasPermission('rentals_create') && <Link to="/rentals/new" className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-primary hover:bg-primary-hover text-white px-4 py-2 text-sm font-semibold shrink-0"><Plus size={18} />New booking</Link>}</div>
      {selectedTool && <Field label="Open another rental tool"><select aria-label="Open another rental tool" className={inputClass} value={tab} onChange={e => setParams(e.target.value === 'overview' ? {} : { tab: e.target.value })}><option value="overview">Rental home — all features</option>{tools.map(t => <option key={t.key} value={t.key}>{t.title}</option>)}</select></Field>}
    </div>
    {!selectedTool && <section aria-label="Rental tools" className="grid grid-cols-3 sm:grid-cols-6 gap-1.5 mb-2">{tools.map(tool => <Link key={tool.key} to={`/rentals?tab=${tool.key}`} title={tool.description} aria-label={tool.title} className={`${panel} px-1.5 py-2 min-w-0 min-h-11 flex items-center justify-center gap-1.5 hover:border-blue-300 active:bg-blue-50 dark:active:bg-blue-950/30`}><span className={`shrink-0 rounded-md p-1 ${tool.color}`}>{createElement(tool.icon, { size: 14 })}</span><span className="text-[10px] leading-3 font-semibold">{({ bookings: 'Bookings', collections: 'Payments', calendar: 'Availability', assets: 'Items', reports: 'Reports', settings: 'Settings' })[tool.key]}</span></Link>)}</section>}
    {!selectedTool ? <Overview /> : tab === 'bookings' ? <Bookings key={tab} /> : tab === 'assets' ? <RentalAssets /> : tab === 'calendar' ? <Calendar /> : tab === 'collections' ? <Bookings key={tab} collections /> : tab === 'reports' ? <Reports /> : <RentalSettings />}
  </RentalPage>;
}
function RentalPage({ children }) { return <div className="min-h-screen min-w-0 break-words bg-gray-50 dark:bg-dark-bg py-3 sm:py-6"><div className="max-w-7xl min-w-0 mx-auto px-2.5 sm:px-4 lg:px-8">{children}</div></div>; }
export function RentalNewPage() {
  const { hasPermission } = usePermissions();
  return <RentalPage>{hasPermission('rentals_view') ? <RentalBookingForm /> : <p>Rental access required.</p>}</RentalPage>;
}
export function RentalDetailPage({ asset = false }) {
  const { id } = useParams(), { hasPermission } = usePermissions();
  return <RentalPage>{hasPermission('rentals_view') ? asset ? <RentalAssetDetails assetId={id} /> : <RentalBookingDetails bookingId={id} /> : <p>Rental access required.</p>}</RentalPage>;
}
