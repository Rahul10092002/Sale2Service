import { useEffect, useRef, useState } from 'react';
import { Search, User, Check, X, MapPin } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useGetRentalQuery } from '../../features/rentals/rentalApi.js';
import { Button } from '../../components/ui/index.js';
import { panel } from './rentalUtils.js';

export default function RentalCustomerPicker({ value, onChange }) {
  const [search, setSearch] = useState(''), [debounced, setDebounced] = useState(''), [open, setOpen] = useState(false);
  const root = useRef(null), term = search.trim();
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(term), 350);
    return () => clearTimeout(timer);
  }, [term]);
  const searching = !value && open && term.length >= 3;
  const query = useGetRentalQuery({ resource: 'customers', search: debounced }, { skip: !searching || debounced.length < 3 || debounced !== term });
  const matches = debounced === term ? query.currentData?.customers || [] : [];
  const loading = searching && (debounced !== term || query.isFetching);
  const select = customer => { onChange(customer); setOpen(false); setSearch(''); setDebounced(''); };
  const clear = () => { onChange(null); setSearch(''); setDebounced(''); setOpen(false); };
  return <section className={`${panel} p-2.5 sm:p-3 relative`}>
    <div className="flex items-center gap-2 pb-2.5 mb-3 border-b border-gray-100 dark:border-dark-border/60"><div className="w-7 h-7 rounded-lg bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0"><User size={14} /></div><div><h2 className="text-xs sm:text-sm font-bold">Customer information</h2><p className="text-[11px] text-slate-500 mt-0.5">Find an existing customer by name or phone</p></div></div>
    {value ? <div className="rounded-xl border border-blue-200 dark:border-blue-900 bg-blue-50/50 dark:bg-blue-950/20 p-3"><div className="flex items-start gap-2"><Check size={16} className="text-blue-600 shrink-0 mt-0.5" /><div className="flex-1 min-w-0"><p className="text-sm font-semibold break-words">{value.full_name}</p><p className="text-xs text-slate-500 mt-1">{value.whatsapp_number}</p>{value.address?.line1 && <p className="text-xs text-slate-500 mt-1 flex items-start gap-1"><MapPin size={12} className="shrink-0 mt-0.5" /><span>{[value.address.line1, value.address.city].filter(Boolean).join(', ')}</span></p>}</div></div><Button variant="ghost" size="sm" className="min-h-11 mt-2 !px-0 text-blue-600" onClick={clear}>Change customer</Button></div> : <div ref={root} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}>
      <label className="block text-xs font-bold text-slate-600 dark:text-slate-200 mb-1" htmlFor="rental-customer-search">Customer name or phone *</label>
      <div className="flex w-full min-w-0 min-h-11 rounded-lg border border-gray-300 dark:border-dark-border bg-white dark:bg-dark-input focus-within:ring-2 focus-within:ring-primary/20 focus-within:border-primary overflow-hidden">
        <input id="rental-customer-search" type="search" autoComplete="off" value={search} role="combobox" aria-expanded={searching} aria-controls="rental-customer-results" aria-autocomplete="list" placeholder="Type at least 3 letters or digits" className="min-w-0 flex-1 w-full px-3 py-2 text-base sm:text-sm bg-transparent outline-none text-slate-900 dark:text-slate-100" onFocus={() => setOpen(true)} onChange={e => { setSearch(e.target.value); setOpen(true); }} onKeyDown={e => { if (e.key === 'Escape') setOpen(false); if (e.key === 'ArrowDown') { e.preventDefault(); root.current?.querySelector('[role=option]')?.focus(); } if (e.key === 'Enter') { e.preventDefault(); setDebounced(term); setOpen(true); } }} />
        {search && <button type="button" aria-label="Clear customer search" className="px-2 min-w-10 text-slate-400" onClick={() => { setSearch(''); setDebounced(''); }}><X size={16} /></button>}
        <button type="button" aria-label="Search customer by Phone or Name" disabled={term.length < 3 || loading} onClick={() => { setDebounced(term); setOpen(true); }} className="min-w-11 px-3 border-l border-gray-200 dark:border-dark-border bg-indigo-50 dark:bg-indigo-950/40 text-indigo-600 dark:text-indigo-400 disabled:opacity-50 flex items-center justify-center"><Search size={17} /></button>
      </div>
      {!searching && <p className="text-[11px] text-slate-500 mt-2">Search results appear only after you type 3 characters.</p>}
      {searching && <div id="rental-customer-results" role="listbox" aria-label="Matching customers" className="mt-2 bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border rounded-xl shadow-sm max-h-60 overflow-y-auto divide-y divide-gray-100 dark:divide-gray-800">
        {loading ? <p role="status" className="p-3 text-xs text-slate-500">Searching customers…</p> : query.error ? <div className="p-3 text-xs text-red-600" role="alert">Unable to search customers. <button type="button" className="underline min-h-11" onClick={query.refetch}>Retry</button></div> : matches.length ? matches.map(c => <button key={c._id} type="button" role="option" aria-selected={false} onClick={() => select(c)} onKeyDown={e => { if (e.key === 'Escape') { setOpen(false); root.current?.querySelector('input')?.focus(); } }} className="w-full text-left min-h-14 p-3 hover:bg-indigo-50/50 focus:bg-indigo-50 dark:hover:bg-indigo-950/40 dark:focus:bg-indigo-950/40 outline-none flex items-center gap-2.5"><span className="w-7 h-7 rounded-full bg-indigo-100 dark:bg-indigo-900/50 text-indigo-600 dark:text-indigo-300 flex items-center justify-center shrink-0"><User size={14} /></span><span className="min-w-0 flex-1"><span className="block text-xs font-bold break-words">{c.full_name}</span><span className="block text-[11px] text-slate-500 mt-0.5">{c.whatsapp_number}{c.address?.city ? ` · ${c.address.city}` : ''}</span></span></button>) : <p role="status" className="p-3 text-xs text-slate-500">No matching customers. Try a different name or phone.</p>}
      </div>}
    </div>}
    {!value && <p className="text-[11px] text-slate-500 mt-3">New customer? <Link to="/customers" className="text-blue-600 underline">Add in Customers</Link> before booking.</p>}
  </section>;
}
