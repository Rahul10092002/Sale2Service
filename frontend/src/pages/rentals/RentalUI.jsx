import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Camera, X, ChevronLeft, ChevronRight, Package } from 'lucide-react';
import { Button, LoadingSpinner } from '../../components/ui/index.js';
import { Dialog, DialogHeader, DialogBody, DialogFooter } from '../../components/ui/Modal.jsx';
import { getToken } from '../../utils/token.js';
import { panel, money, stamp } from './rentalUtils.js';

export function Field({ label, children, hint }) {
  return <label className="block min-w-0 space-y-1.5 text-xs font-medium text-slate-600 dark:text-slate-400"><span>{label}</span>{children}{hint && <span className="block text-[11px] font-normal">{hint}</span>}</label>;
}
export function Badge({ value }) {
  const red = ['OVERDUE', 'REFUND_PENDING', 'DAMAGED'].includes(value);
  const green = ['AVAILABLE', 'PAID', 'CLOSED', 'GOOD'].includes(value);
  return <span className={`inline-flex rounded-md px-2 py-1 text-[10px] font-bold tracking-wide ${red ? 'bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300' : green ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300' : 'bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300'}`}>{String(value || '').replaceAll('_', ' ')}</span>;
}
export function Empty({ text = 'No records found', children }) {
  return <div className={`${panel} p-10 text-center text-sm text-slate-500 dark:text-slate-400`}><Package className="w-9 h-9 mx-auto mb-3 text-slate-300" /><p>{text}</p>{children}</div>;
}
export function QueryState({ query }) {
  if (query.isLoading) return <div className="py-12 flex justify-center"><LoadingSpinner /></div>;
  if (query.error) return <div className={`${panel} p-5 text-sm text-red-600`} role="alert">{query.error?.data?.message || 'Unable to load rentals.'}<Button variant="secondary" size="sm" onClick={query.refetch} className="ml-3">Retry</Button></div>;
  return null;
}
export function Pages({ page, total = 0, limit = 30, onChange }) {
  return <div className="flex items-center justify-between text-xs text-slate-500 py-3"><span>{total} records · Page {page} of {Math.max(1, Math.ceil(total / limit))}</span><div className="flex gap-2"><Button variant="secondary" size="sm" disabled={page <= 1} onClick={() => onChange(page - 1)} aria-label="Previous page"><ChevronLeft size={16} /></Button><Button variant="secondary" size="sm" disabled={page * limit >= total} onClick={() => onChange(page + 1)} aria-label="Next page"><ChevronRight size={16} /></Button></div></div>;
}
export function BookingCard({ booking }) {
  return <Link data-rental-booking-card to={`/rentals/bookings/${booking._id}`} className={`${panel} px-2.5 py-2 block min-w-0 hover:border-blue-300 transition-colors space-y-0.5`}>
    <div className="flex items-center justify-between gap-2"><strong className="text-xs truncate">{booking.booking_number}</strong><Badge value={booking.summary.overdue ? 'OVERDUE' : booking.status} /></div>
    <div className="flex items-center justify-between gap-2 text-[11px]"><span className="truncate font-medium" title={booking.customer_id?.full_name}>{booking.customer_id?.full_name || 'Customer'}</span><span className="truncate text-slate-500 text-right" title={booking.items.map(i => i.asset_number).join(', ')}>{booking.items.map(i => i.asset_number).join(', ')}</span></div>
    <div className="flex items-center justify-between gap-1 text-[10px]"><span className="text-slate-500">{stamp(booking.items[0]?.planned_start)} → {stamp(booking.items.at(-1)?.planned_end)}</span><strong className="shrink-0 text-amber-600 dark:text-amber-400">Due {money(booking.summary.amount_due)}</strong></div>
    <div className="flex items-center justify-between gap-1 text-[10px] text-slate-500"><span>Total {money(booking.summary.total_amount)} · Deposit {money(booking.summary.deposit_held)}</span><span className="text-[9px] font-semibold shrink-0">{booking.summary.payment_status.replaceAll('_', ' ')}</span></div>
  </Link>;
}

export function RentalDialog({ title, children, onClose, onSubmit, saving, submitLabel = 'Save' }) {
  return <Dialog open onClose={saving ? () => {} : onClose} closeOnClickOutside={false} maxWidth="2xl" className="max-sm:!max-h-[95dvh] max-sm:!rounded-xl"><DialogHeader title={title} onClose={saving ? undefined : onClose} className="[&_h2]:break-words [&>div]:min-w-0" /><form onSubmit={onSubmit} className="flex flex-col min-h-0"><DialogBody className="space-y-4">{children}</DialogBody><DialogFooter className="!flex-col-reverse sm:!flex-row !space-x-0 gap-2 [&>button]:w-full sm:[&>button]:w-auto [&>button]:min-h-11 pb-[max(0.875rem,env(safe-area-inset-bottom))]"><Button variant="secondary" disabled={saving} onClick={onClose}>Cancel</Button><Button type="submit" loading={saving}>{submitLabel}</Button></DialogFooter></form></Dialog>;
}

export function PhotoInput({ value = [], onChange, onBusy }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const upload = async e => {
    const files = [...e.target.files]; e.target.value = '';
    if (!files.length) return;
    if (files.length + value.length > 10 || files.some(f => !f.type.startsWith('image/') || f.size > 5 * 1024 * 1024)) { setError('Select up to 10 images, each under 5 MB.'); return; }
    setBusy(true); onBusy?.(true); setError('');
    try {
      const data = new FormData(); files.forEach(f => data.append('product_images', f));
      const base = import.meta.env.VITE_ENVIRONMENT === 'production' ? import.meta.env.VITE_PROD_API_URL : import.meta.env.VITE_LOCAL_API_URL;
      const response = await fetch(`${base}/rentals/images`, { method: 'POST', headers: { Authorization: `Bearer ${getToken()}` }, body: data });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Upload failed');
      onChange([...value, ...result.data.images.map(i => i.image_url)]);
    } catch (err) { setError(err.message); }
    finally { setBusy(false); onBusy?.(false); }
  };
  return <div className="space-y-2"><div className="flex flex-wrap gap-2">{value.map((url, i) => <div key={`${url}-${i}`} className="relative"><img src={url} alt={`Rental photo ${i + 1}`} className="h-16 w-16 rounded-lg object-cover border border-slate-200" /><button type="button" aria-label="Remove photo" onClick={() => onChange(value.filter((_, n) => n !== i))} className="absolute -top-1 -right-1 bg-slate-900 text-white rounded-full p-1"><X size={12} /></button></div>)}<label className="h-16 min-w-16 px-3 border border-dashed border-slate-300 dark:border-dark-border rounded-lg flex flex-col items-center justify-center text-slate-500 text-[10px] cursor-pointer"><Camera size={20} />{busy ? 'Uploading…' : 'Add photos'}<input type="file" accept="image/*" multiple disabled={busy || value.length >= 10} onChange={upload} className="sr-only" /></label></div>{error && <p role="alert" className="text-xs text-red-600">{error}</p>}</div>;
}
