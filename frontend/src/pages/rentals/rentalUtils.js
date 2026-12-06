import { useRef } from 'react';
import { useDispatch } from 'react-redux';
import { useRentalMutationMutation } from '../../features/rentals/rentalApi.js';
import { showToast } from '../../features/ui/uiSlice.js';

export const panel = 'bg-white dark:bg-dark-card border border-gray-200 dark:border-dark-border rounded-xl shadow-sm';
export const inputClass = 'w-full min-w-0 min-h-11 px-3 py-2 text-base sm:text-sm border border-gray-200 dark:border-dark-border rounded-lg bg-white dark:bg-dark-input text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30';
export const money = v => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 }).format(v || 0);
export const stamp = v => v ? new Date(v).toLocaleDateString('en-IN', { dateStyle: 'medium' }) : '—';
export { localDate, iso, bookingDateIso, eventDateIso } from './rentalDates.js';
export function useRentalWrite() {
  const [mutate, state] = useRentalMutationMutation();
  const pending = useRef(null), dispatch = useDispatch();
  const save = async (resource, body = {}, method = 'POST') => {
    const signature = JSON.stringify([resource, body, method]);
    if (pending.current?.signature !== signature) pending.current = { signature, key: crypto.randomUUID() };
    try {
      const result = await mutate({ resource, body, method, key: pending.current.key }).unwrap();
      pending.current = null;
      dispatch(showToast({ type: 'success', message: 'Saved successfully' }));
      return result;
    } catch (error) {
      dispatch(showToast({ type: 'error', message: error?.data?.message || 'Could not save. Please retry.' }));
      throw error;
    }
  };
  return { save, saving: state.isLoading };
}
