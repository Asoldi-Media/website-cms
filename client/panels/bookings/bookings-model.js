/**
 * Pure helpers for the bookings screen. Rows are the JSON from GET /shop/admin/bookings.
 * One booking is one calendar event, even when it runs past midnight: start and end are kept,
 * so the shared calendar shows it on every day it overlaps.
 */
import { TIME_ZONE } from '../../i18n/fmt.js';
import { daysInView, startOfDay } from '../../ui/calendar-model.js';

/** Column id for a booking that has no staff member yet. */
export const UNASSIGNED = 'unassigned';

/** Tones for the booking statuses the shop already stores. */
export const BOOKING_TONE = Object.freeze({
  pending: 'warning',
  confirmed: 'success',
  completed: 'neutral',
  cancelled: 'danger',
  no_show: 'danger',
});

function instant(value) {
  if (value instanceof Date) return value.getTime();
  const n = Date.parse(value);
  return Number.isFinite(n) ? n : NaN;
}

/** 'YYYY-MM-DD' parsed as a local day. An empty or unusable value is today. */
export function parseDay(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || '').trim());
  const parsed = match ? startOfDay(new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))) : null;
  return parsed || startOfDay(new Date());
}

/** First word of a customer name, or ''. */
export function firstName(name) {
  return String(name || '').trim().split(/\s+/).filter(Boolean)[0] || '';
}

/** Event title: the service and the customer's first name. */
export function eventTitle(row) {
  const product = String(row?.productName || '').trim();
  const who = firstName(row?.customerName);
  return [product, who].filter(Boolean).join(' · ') || '–';
}

/** Shop zone, or Europe/Oslo when the setting is empty or not a real zone. */
export function bookingZone(value) {
  const tz = String(value || '').trim();
  if (!tz) return TIME_ZONE;
  try {
    Intl.DateTimeFormat('en-GB', { timeZone: tz });
    return tz;
  } catch {
    return TIME_ZONE;
  }
}

/**
 * A Date whose local fields are the clock in `timeZone`, so the calendar (which reads local
 * fields) shows the shop's zone.
 */
export function wallTime(value, timeZone) {
  const ms = instant(value);
  if (!Number.isFinite(ms)) return null;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: bookingZone(timeZone),
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(ms));
  const num = (type) => Number(parts.find((part) => part.type === type)?.value);
  let year = num('year');
  let month = num('month');
  let day = num('day');
  let hour = num('hour');
  if (hour === 24) {
    hour = 0;
    const next = new Date(Date.UTC(year, month - 1, day + 1));
    year = next.getUTCFullYear();
    month = next.getUTCMonth() + 1;
    day = next.getUTCDate();
  }
  if (!Number.isFinite(year) || !Number.isFinite(hour)) return null;
  return new Date(year, month - 1, day, hour, num('minute') || 0, num('second') || 0);
}

/** Date and time in the shop zone, the same clock the grid uses. '' when the value is unusable. */
export function formatBookingWhen(value, locale, timeZone) {
  const ms = instant(value);
  if (!Number.isFinite(ms)) return '';
  return new Intl.DateTimeFormat(locale || 'nb-NO', {
    timeZone: bookingZone(timeZone),
    dateStyle: 'medium',
    timeStyle: 'short',
    hourCycle: 'h23',
  }).format(new Date(ms));
}

/**
 * Calendar events, one per booking. `end` is the booking's own end, so a visit that starts
 * before midnight and ends after it stays on both days. With a time zone, start and end are
 * wall-clock dates in that zone.
 * @param {object[]} rows
 * @param {string} [timeZone]
 */
export function bookingEvents(rows, timeZone) {
  return (Array.isArray(rows) ? rows : []).flatMap((row) => {
    const startMs = instant(row?.start);
    if (!row || row.id == null || row.id === '' || !Number.isFinite(startMs)) return [];
    const endMs = instant(row.end);
    let start = row.start;
    let end = Number.isFinite(endMs) ? row.end : row.start;
    if (timeZone) {
      start = wallTime(row.start, timeZone);
      end = Number.isFinite(endMs) ? wallTime(row.end, timeZone) : start;
      if (!start) return [];
    }
    return [{
      id: String(row.id),
      start,
      end: end || start,
      title: eventTitle(row),
      resourceId: row.staffId ? String(row.staffId) : UNASSIGNED,
      resourceLabel: row.staffName ? String(row.staffName) : '',
      tone: BOOKING_TONE[row.status] || 'accent',
    }];
  });
}

/**
 * Hours the grid must cover. At least 08:00–18:00, widened to the events on the visible days.
 * A visit that crosses midnight is clipped to each day, so the late part and the early part
 * each widen only the day they fall on.
 * @param {object[]} events
 * @param {string} view
 * @param {Date|string|number} date
 */
export function gridHours(events, view, date) {
  let startHour = 8;
  let endHour = 18;
  const days = daysInView(view === 'day' ? 'day' : 'week', date || new Date());
  for (const day of days) {
    const dayStart = startOfDay(day);
    if (!dayStart) continue;
    const dayEnd = new Date(dayStart.getTime());
    dayEnd.setDate(dayEnd.getDate() + 1);
    const open = dayStart.getTime();
    const close = dayEnd.getTime();
    for (const event of Array.isArray(events) ? events : []) {
      const begins = instant(event?.start);
      if (!Number.isFinite(begins)) continue;
      const endsAt = instant(event?.end);
      const ends = Number.isFinite(endsAt) && endsAt > begins ? endsAt : begins + 1;
      const from = Math.max(begins, open);
      const to = Math.min(ends, close);
      if (to <= from) continue;
      const fromHour = new Date(from).getHours();
      let toHour;
      if (to === close) toHour = 24;
      else {
        const endAt = new Date(to);
        const partial = endAt.getMinutes() || endAt.getSeconds() || endAt.getMilliseconds();
        toHour = endAt.getHours() + (partial ? 1 : 0);
      }
      if (toHour <= fromHour) toHour = fromHour + 1;
      if (fromHour < startHour) startHour = fromHour;
      if (toHour > endHour) endHour = toHour;
    }
  }
  return { startHour, endHour: Math.min(24, endHour) };
}

/** Statuses the calendar offers from the current one. Confirm is only from pending. */
export function nextStatuses(status) {
  if (status === 'pending') return ['confirmed', 'cancelled'];
  if (status === 'confirmed') return ['cancelled'];
  return [];
}

/**
 * Day-view columns: active staff, then anyone a visible booking names, then a column for
 * bookings that have no staff member.
 * @param {object[]} staff settings.bookings.staff
 * @param {object[]} [rows]
 * @param {string} [unassignedLabel]
 */
export function bookingResources(staff, rows = [], unassignedLabel = '') {
  const list = [];
  const seen = new Set();
  const add = (id, label) => {
    const key = String(id || '').trim();
    if (!key || seen.has(key)) return;
    seen.add(key);
    list.push({ id: key, label: String(label || '').trim() || key });
  };
  for (const person of Array.isArray(staff) ? staff : []) {
    if (!person?.active) continue;
    add(person.id, person.name);
  }
  let unassigned = false;
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row?.staffId) add(row.staffId, row.staffName);
    else unassigned = true;
  }
  if (unassigned) list.push({ id: UNASSIGNED, label: unassignedLabel || '–' });
  return list;
}

/**
 * Rows whose visit overlaps [from, to). A booking that crosses midnight overlaps both days.
 * @param {object[]} rows
 * @param {Date|string|number} from
 * @param {Date|string|number} to
 */
export function bookingsInRange(rows, from, to) {
  const start = instant(from);
  const end = instant(to);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return [];
  return (Array.isArray(rows) ? rows : []).filter((row) => {
    const begins = instant(row?.start);
    if (!Number.isFinite(begins)) return false;
    const endsAt = instant(row?.end);
    // A missing end is still the start instant, so the row is not dropped from that day.
    const ends = Number.isFinite(endsAt) && endsAt > begins ? endsAt : begins + 1;
    return begins < end && ends > start;
  });
}

/** Local midnights of the first visible day and the day after the last one. */
export function visibleBounds(view, date) {
  const days = daysInView(view === 'day' ? 'day' : 'week', date || new Date());
  const first = days[0] || startOfDay(new Date());
  const last = days[days.length - 1] || first;
  const to = new Date(last.getTime());
  to.setDate(to.getDate() + 1);
  return { from: new Date(first.getTime()), to };
}

/**
 * Rows whose visit overlaps the days the grid draws, in the shop's time zone.
 * Start and end are the wall clock from wallTime; the window is the local
 * midnights from visibleBounds. A missing end, or an end that is not after
 * the start, counts as one millisecond after the start.
 * @param {object[]} rows
 * @param {string} view
 * @param {Date|string|number} date
 * @param {string} [timeZone]
 */
export function bookingsOnDays(rows, view, date, timeZone) {
  const { from, to } = visibleBounds(view, date);
  const start = instant(from);
  const end = instant(to);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return [];
  return (Array.isArray(rows) ? rows : []).filter((row) => {
    const begins = instant(wallTime(row?.start, timeZone));
    if (!Number.isFinite(begins)) return false;
    const endsAt = instant(wallTime(row?.end, timeZone));
    const ends = Number.isFinite(endsAt) && endsAt > begins ? endsAt : begins + 1;
    return begins < end && ends > start;
  });
}

/**
 * Query window for GET /shop/admin/bookings. One extra day on each side, because the server
 * keeps a row by its start only and a visit can begin the evening before the visible day.
 */
export function bookingQuery(view, date) {
  const { from, to } = visibleBounds(view, date);
  const start = new Date(from.getTime());
  start.setDate(start.getDate() - 1);
  const end = new Date(to.getTime());
  end.setDate(end.getDate() + 1);
  return { from: start.toISOString(), to: end.toISOString() };
}

/** Path of the bookings list for the visible week or day. */
export function bookingsPath(view, date) {
  const range = bookingQuery(view, date);
  return `/shop/admin/bookings?from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}`;
}

/** The server's message, when a call failed. '' when there is none. */
export function bookingErrorText(error) {
  if (!error || typeof error !== 'object') return '';
  const fromBody = typeof error.body?.message === 'string' ? error.body.message.trim() : '';
  if (fromBody) return fromBody;
  return typeof error.message === 'string' ? error.message.trim() : '';
}
