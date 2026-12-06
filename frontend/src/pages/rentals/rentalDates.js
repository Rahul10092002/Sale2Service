export const localDate = (value = new Date()) => {
  const d = new Date(value);
  return new Date(+d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};
export const iso = value => new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00` : value).toISOString();

// A date-only picker must not reset an existing booking's agreed time boundary.
export function bookingDateIso(value, previous) {
  if (!previous) return iso(value);
  const d = new Date(previous), [year, month, day] = value.split('-').map(Number);
  d.setFullYear(year, month - 1, day);
  return d.toISOString();
}

// For an actual handover/return, retain the reference boundary on historical
// dates. Today's event must never be recorded in the future.
export function eventDateIso(value, reference, now = new Date()) {
  const candidate = reference ? new Date(bookingDateIso(value, reference)) : new Date(iso(value));
  if (value === localDate(now) && (!reference || candidate > now)) return now.toISOString();
  return candidate.toISOString();
}
