/**
 * Calendar: day and week views with resource columns (staff, tables), and a list layout below
 * 768 px. Used by bookings (bookings calendar) and menu ordering slots. Events are buttons.
 */
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { t } from '../i18n/index.js';
import { cx, toneClasses } from './cx.js';
import { Button, IconButton } from './Button.jsx';
import { agenda, calendarColumns, coveredSlots, daysInView, isoDay, layoutDay, shiftDate, timeSlots } from './calendar-model.js';

const DAY_FMT = { weekday: 'short', day: 'numeric', month: 'short' };
const LONG_FMT = { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' };
const TIME_FMT = { hour: '2-digit', minute: '2-digit', hour12: false };

function fmt(date, options, locale) {
  return new Intl.DateTimeFormat(locale, options).format(date);
}

/**
 * Calendar.
 * @param {object} props
 * @param {'day'|'week'} props.view
 * @param {Date|string} props.date any day inside the shown range
 * @param {{id: string, start: Date|string, end: Date|string, title: string, resourceId?: string, tone?: string}[]} props.events
 * @param {{id: string, label: string}[]} [props.resources] columns in day view
 * @param {number} [props.startHour] default 8
 * @param {number} [props.endHour] default 18
 * @param {number} [props.slotMinutes] grid step, default 30
 * @param {(view: 'day'|'week') => void} [props.onViewChange]
 * @param {(date: Date) => void} [props.onDateChange]
 * @param {(event: object) => void} [props.onEventClick]
 * @param {(slot: {start: Date, resourceId: string|null}) => void} [props.onSlotClick]
 * @param {string} [props.locale] default nb-NO
 */
export function Calendar({ view = 'week', date, events = [], resources = [], startHour = 8, endHour = 18, slotMinutes = 30, onViewChange, onDateChange, onEventClick, onSlotClick, locale = 'nb-NO', className }) {
  const days = daysInView(view, date);
  const columns = calendarColumns({ view, date, events, resources });
  const slots = timeSlots(startHour, endHour, slotMinutes);
  const title = view === 'week' && days.length ? `${fmt(days[0], { day: 'numeric', month: 'short' }, locale)} – ${fmt(days[6], { day: 'numeric', month: 'short', year: 'numeric' }, locale)}` : days[0] ? fmt(days[0], LONG_FMT, locale) : '';
  const slotStart = (day, index) => {
    const d = new Date(day.getTime());
    d.setHours(startHour, index * slotMinutes, 0, 0);
    return d;
  };
  const eventLabel = (e) => `${e.title}, ${fmt(new Date(e.start), TIME_FMT, locale)}–${fmt(new Date(e.end), TIME_FMT, locale)}${e.resourceLabel ? `, ${e.resourceLabel}` : ''}`;
  return (
    <section aria-label={t('ui.calendar')} className={cx('rounded-cms border border-subtle bg-surface shadow-cms', className)}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-subtle px-3 py-2">
        <div className="flex items-center gap-1">
          <IconButton label={view === 'week' ? t('ui.prevWeek') : t('ui.prevDay')} icon={ChevronLeft} size="sm" variant="secondary" onClick={() => onDateChange?.(shiftDate(view, date, -1))} />
          <Button size="sm" variant="secondary" onClick={() => onDateChange?.(new Date())}>{t('ui.today')}</Button>
          <IconButton label={view === 'week' ? t('ui.nextWeek') : t('ui.nextDay')} icon={ChevronRight} size="sm" variant="secondary" onClick={() => onDateChange?.(shiftDate(view, date, 1))} />
          <h2 className="ml-2 text-sm font-semibold text-fg" aria-live="polite">{title}</h2>
        </div>
        <div role="group" aria-label={t('ui.view')} className="flex gap-1">
          {[['day', t('ui.day')], ['week', t('ui.week')]].map(([id, text]) => (
            <Button key={id} size="sm" variant={view === id ? 'primary' : 'secondary'} aria-pressed={view === id} onClick={() => onViewChange?.(id)}>{text}</Button>
          ))}
        </div>
      </div>

      {/* Grid: 768 px and wider. */}
      <div className="hidden overflow-x-auto md:block">
        <div className="grid min-w-[40rem]" style={{ gridTemplateColumns: `4rem repeat(${columns.length}, minmax(0, 1fr))` }}>
          <div className="border-b border-subtle" aria-hidden="true" />
          {columns.map((c) => (
            <div key={c.id} className="border-b border-l border-subtle px-2 py-1.5 text-center text-xs font-semibold text-fg">
              {c.label || fmt(c.day, DAY_FMT, locale)}
            </div>
          ))}
          <div className="relative">
            {slots.map((s) => (
              <div key={s} className="h-10 border-b border-subtle pr-2 text-right text-[11px] text-muted">{s.endsWith(':00') ? s : ''}</div>
            ))}
          </div>
          {columns.map((c) => {
            const covered = coveredSlots(c.events, c.day, { startHour, endHour, slotMinutes });
            return (
            <div key={c.id} className="relative border-l border-subtle" data-day={isoDay(c.day)}>
              {slots.map((s, i) => (covered.has(i) ? (
                <div key={s} className="h-10 border-b border-subtle" />
              ) : (
                <button
                  key={s}
                  type="button"
                  tabIndex={onSlotClick ? 0 : -1}
                  aria-label={t('ui.freeSlot', { day: fmt(c.day, DAY_FMT, locale), time: s, resource: c.label ? `, ${c.label}` : '' })}
                  onClick={() => onSlotClick?.({ start: slotStart(c.day, i), resourceId: c.resourceId })}
                  className={cx('cms-focus block h-10 w-full border-b border-subtle', onSlotClick ? 'hover:bg-surface-2' : 'cursor-default')}
                  disabled={!onSlotClick}
                />
              )))}
              {layoutDay(c.events, c.day, { startHour, endHour }).map((e) => (
                <button
                  key={e.id}
                  type="button"
                  onClick={() => onEventClick?.(e)}
                  aria-label={eventLabel(e)}
                  className={cx('cms-focus absolute overflow-hidden rounded-cms-sm border border-subtle px-1.5 py-1 text-left text-xs shadow-cms', toneClasses(e.tone || 'accent'))}
                  style={{ top: `${e.topPct}%`, height: `${Math.max(e.heightPct, 4)}%`, left: `calc(${(e.lane / e.lanes) * 100}% + 2px)`, width: `calc(${100 / e.lanes}% - 4px)` }}
                >
                  <span className="block truncate font-semibold">{e.title}</span>
                  <span className="block truncate">{fmt(new Date(e.start), TIME_FMT, locale)}</span>
                </button>
              ))}
            </div>
            );
          })}
        </div>
      </div>

      {/* List: below 768 px. */}
      <ol className="divide-y divide-subtle md:hidden">
        {agenda(events, days).map(({ day, events: list }) => (
          <li key={isoDay(day)} className="px-3 py-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">{fmt(day, DAY_FMT, locale)}</h3>
            {list.length ? (
              <ul className="mt-1 space-y-1">
                {list.map((e) => (
                  <li key={e.id}>
                    <button type="button" onClick={() => onEventClick?.(e)} className={cx('cms-focus flex w-full items-center justify-between gap-2 rounded-cms-sm px-2 py-1.5 text-left text-sm', toneClasses(e.tone || 'accent'))}>
                      <span className="min-w-0 truncate font-medium">{e.title}</span>
                      <span className="shrink-0 tabular-nums">{`${fmt(new Date(e.start), TIME_FMT, locale)}–${fmt(new Date(e.end), TIME_FMT, locale)}`}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : <p className="mt-1 text-sm text-muted">{t('ui.noEvents')}</p>}
          </li>
        ))}
      </ol>
    </section>
  );
}
