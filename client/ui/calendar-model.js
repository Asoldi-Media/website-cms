/**
 * Pure helpers behind Calendar (day and week views with resource columns). Dates are local
 * Date objects; the admin runs in the site's time zone (Europe/Oslo for every Asoldi site).
 */

const DAY_MS = 24 * 60 * 60 * 1000;

function toDate(value) {
  const d = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  return Number.isFinite(d.getTime()) ? d : null;
}

/** Midnight (local) of the day. */
export function startOfDay(value) {
  const d = toDate(value);
  if (!d) return null;
  d.setHours(0, 0, 0, 0);
  return d;
}

/** Monday 00:00 of the week (Norwegian weeks start on Monday). */
export function startOfWeek(value) {
  const d = startOfDay(value);
  if (!d) return null;
  const shift = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - shift);
  return d;
}

/** The 7 days (Monday first) of the week that contains the date. */
export function weekDays(value) {
  const monday = startOfWeek(value);
  if (!monday) return [];
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(monday.getTime());
    d.setDate(monday.getDate() + i);
    return d;
  });
}

/** Days shown by a view: one for 'day', seven for 'week'. */
export function daysInView(view, value) {
  return view === 'week' ? weekDays(value) : [startOfDay(value)].filter(Boolean);
}

/** Move the view date by one step (a day or a week) in direction -1 or 1. */
export function shiftDate(view, value, direction) {
  const d = startOfDay(value);
  if (!d) return null;
  d.setDate(d.getDate() + (view === 'week' ? 7 : 1) * (direction < 0 ? -1 : 1));
  return d;
}

/** 'YYYY-MM-DD' of a local date (used in deep links such as #/bookings?date=). */
export function isoDay(value) {
  const d = toDate(value);
  if (!d) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Slot indexes that an event on this day overlaps, fully or partly.
 * Index 0 is startHour. A covered slot is not a free-slot button.
 */
export function coveredSlots(events, day, { startHour = 8, endHour = 18, slotMinutes = 30 } = {}) {
  const dayStart = startOfDay(day);
  const step = Math.max(5, slotMinutes);
  const covered = new Set();
  if (!dayStart) return covered;
  const list = eventsOnDay(events, day);
  const count = Math.ceil(((endHour - startHour) * 60) / step);
  for (let index = 0; index < count; index += 1) {
    // Local clock time (setHours), so a daylight-saving day still starts the grid at startHour.
    const from = new Date(dayStart);
    from.setHours(startHour, index * step, 0, 0);
    const start = from.getTime();
    const end = start + step * 60000;
    const hit = list.some((event) => {
      const s = toDate(event.start);
      const f = toDate(event.end) || s;
      return s && s.getTime() < end && f.getTime() > start;
    });
    if (hit) covered.add(index);
  }
  return covered;
}

/** Time labels for the grid rows, e.g. ['08:00', '08:30', ...]. */
export function timeSlots(startHour = 8, endHour = 18, slotMinutes = 30) {
  const out = [];
  for (let m = startHour * 60; m < endHour * 60; m += Math.max(5, slotMinutes)) {
    out.push(`${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
  }
  return out;
}

/** Events that overlap the given day. */
export function eventsOnDay(events, day) {
  const start = startOfDay(day);
  if (!start) return [];
  const end = new Date(start.getTime() + DAY_MS);
  return (Array.isArray(events) ? events : []).filter((e) => {
    const s = toDate(e.start);
    const f = toDate(e.end) || s;
    return s && s < end && f > start;
  });
}

/**
 * Position events of one day (and one column) in the time grid. Returns events with
 * topPct/heightPct inside [startHour, endHour) and lane/lanes for side-by-side overlaps.
 */
export function layoutDay(events, day, { startHour = 8, endHour = 18 } = {}) {
  const dayStart = startOfDay(day);
  if (!dayStart) return [];
  const gridStart = dayStart.getTime() + startHour * 3600000;
  const gridEnd = dayStart.getTime() + endHour * 3600000;
  const span = gridEnd - gridStart;
  const items = eventsOnDay(events, day)
    .map((e) => ({ event: e, start: toDate(e.start).getTime(), end: (toDate(e.end) || toDate(e.start)).getTime() }))
    .filter((x) => x.start < gridEnd && x.end > gridStart)
    .map((x) => {
      const s = Math.max(x.start, gridStart);
      // At least 15 minutes tall so a short event stays clickable.
      return { event: x.event, s, f: Math.max(Math.min(x.end, gridEnd), s + 15 * 60000) };
    })
    .sort((a, b) => a.s - b.s || b.f - a.f);
  // Greedy lanes inside clusters of overlapping events.
  const out = [];
  let cluster = [];
  let clusterEnd = -Infinity;
  const flush = () => {
    const lanes = [];
    for (const item of cluster) {
      let lane = lanes.findIndex((end) => end <= item.s);
      if (lane === -1) {
        lane = lanes.length;
        lanes.push(item.f);
      }
      else lanes[lane] = item.f;
      item.lane = lane;
    }
    for (const item of cluster) {
      out.push({
        ...item.event,
        topPct: ((item.s - gridStart) / span) * 100,
        heightPct: ((Math.min(item.f, gridEnd) - item.s) / span) * 100,
        lane: item.lane,
        lanes: lanes.length,
      });
    }
    cluster = [];
  };
  for (const item of items) {
    if (cluster.length && item.s >= clusterEnd) flush();
    if (!cluster.length) clusterEnd = item.f;
    cluster.push(item);
    clusterEnd = Math.max(clusterEnd, item.f);
  }
  if (cluster.length) flush();
  return out;
}

/**
 * Grid columns for a view. Day view with resources: one column per resource. Week view: one
 * column per day (resources are shown inside the event). Each column carries its events.
 */
export function calendarColumns({ view = 'day', date, events = [], resources = [] } = {}) {
  if (view === 'week') {
    return weekDays(date).map((day) => ({ id: isoDay(day), day, resourceId: null, events: eventsOnDay(events, day) }));
  }
  const day = startOfDay(date);
  if (!day) return [];
  if (resources.length) {
    return resources.map((r) => ({ id: `${isoDay(day)}:${r.id}`, day, resourceId: r.id, label: r.label, events: eventsOnDay(events, day).filter((e) => e.resourceId === r.id) }));
  }
  return [{ id: isoDay(day), day, resourceId: null, events: eventsOnDay(events, day) }];
}

/** Events grouped by day for the list layout (below 768 px), sorted by start. */
export function agenda(events, days) {
  return (days || []).map((day) => ({
    day,
    events: eventsOnDay(events, day).sort((a, b) => toDate(a.start) - toDate(b.start)),
  }));
}
