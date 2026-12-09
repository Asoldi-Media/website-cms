/** Bookings: a week and day calendar (staff as columns) and the same rows in a list. */
import { useEffect, useRef, useState } from 'react';
import { api } from '../../api.js';
import { Link, navigate, toHash } from '../../app/router.js';
import { useT } from '../../i18n/index.js';
import { isoDay } from '../../ui/calendar-model.js';
import { notify } from '../../ui/toast-bus.js';
import { Badge, Banner, Button, Calendar, DataTable, EmptyState, Modal, Page, Skeleton, StatusBadge, TabPanel, Tabs, useConfirm } from '../../ui/index.js';
import {
  BOOKING_TONE,
  bookingErrorText,
  bookingEvents,
  bookingResources,
  bookingZone,
  bookingsInRange,
  bookingsPath,
  eventTitle,
  formatBookingWhen,
  gridHours,
  nextStatuses,
  parseDay,
  visibleBounds,
} from './bookings-model.js';
import './texts.js';

function statusMap(t) {
  return Object.fromEntries(Object.entries(BOOKING_TONE).map(([value, tone]) => [value, { label: t(`bookings.status.${value}`), tone }]));
}

function writeRoute(view, date) {
  navigate(toHash('/bookings', { view: view === 'day' ? 'day' : '', date: isoDay(date) }));
}

function Detail({ label, children }) {
  if (children == null || children === '') return null;
  return (
    <div>
      <dt className="text-muted">{label}</dt>
      <dd className="text-fg">{children}</dd>
    </div>
  );
}

/**
 * The bookings page. Confirm and cancel send the same status body as the previous list.
 * A 409 (the time is taken) stays in the dialog as text.
 * @param {object} props
 * @param {string} [props.title]
 * @param {{view?: string, date?: string}} [props.query]
 */
export function BookingsPage({ title, query = {} }) {
  const { t, fmt } = useT();
  const mounted = useRef(true);
  const [view, setView] = useState(query.view === 'day' ? 'day' : 'week');
  const [date, setDate] = useState(() => parseDay(query.date));
  const [tab, setTab] = useState('calendar');
  const [rows, setRows] = useState([]);
  const [staff, setStaff] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(null);
  const [clash, setClash] = useState('');
  const [busy, setBusy] = useState(false);
  const [zoneName, setZoneName] = useState('');
  const [ask, confirmElement] = useConfirm();
  const dayKey = isoDay(date);

  useEffect(() => () => { mounted.current = false; }, []);

  useEffect(() => {
    setView(query.view === 'day' ? 'day' : 'week');
  }, [query.view]);

  useEffect(() => {
    if (query.date) setDate(parseDay(query.date));
  }, [query.date]);

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError('');
    const day = parseDay(dayKey);
    api.get(bookingsPath(view, day), { quiet: true }).then((body) => {
      if (!live) return;
      setRows(Array.isArray(body) ? body : []);
    }).catch((err) => {
      if (!live) return;
      setRows([]);
      setError(bookingErrorText(err) || t('bookings.loadFailed'));
    }).finally(() => {
      if (live) setLoading(false);
    });
    api.get('/shop/admin/settings', { quiet: true }).then((settings) => {
      if (!live) return;
      const list = settings?.bookings?.staff;
      setStaff(Array.isArray(list) ? list : []);
      setZoneName(typeof settings?.bookings?.timezone === 'string' ? settings.bookings.timezone : '');
    }).catch(() => {
      if (!live) return;
      setStaff([]);
      setZoneName('');
    });
    return () => { live = false; };
  }, [view, dayKey, t]);

  const bounds = visibleBounds(view, date);
  const shown = error ? [] : bookingsInRange(rows, bounds.from, bounds.to);
  // Grid and dialog both use the shop's zone (settings.bookings.timezone, otherwise Europe/Oslo). The older list and the server default to that same Oslo zone.
  const zone = bookingZone(zoneName);
  const events = bookingEvents(shown, zone);
  const resources = bookingResources(staff, shown, t('bookings.unassigned'));
  const { startHour, endHour } = gridHours(events, view, date);
  const map = statusMap(t);

  function show(row) {
    setOpen(row);
    setClash('');
  }

  async function applyStatus(status) {
    const row = open;
    if (!row || busy) return;
    setBusy(true);
    setClash('');
    try {
      const saved = await api.put(`/shop/admin/bookings/${encodeURIComponent(row.id)}`, { status }, { quiet: true });
      const next = saved && typeof saved === 'object' && saved.id ? { ...row, ...saved } : { ...row, status };
      if (!mounted.current) return;
      setRows((current) => current.map((item) => (item.id === next.id ? { ...item, ...next } : item)));
      setOpen(next);
      notify({ tone: 'success', message: t('bookings.saved') });
    } catch (err) {
      if (!mounted.current) return;
      const text = bookingErrorText(err) || t('bookings.actionFailed');
      setClash(text);
      if (err?.status !== 409) notify({ tone: 'danger', message: text });
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  async function askCancel() {
    if (!open || busy) return;
    const ok = await ask({
      title: t('bookings.cancelTitle'),
      message: t('bookings.cancelText'),
      confirmLabel: t('bookings.cancel'),
      tone: 'danger',
    });
    if (!ok || !mounted.current) return;
    await applyStatus('cancelled');
  }

  const columns = [
    { key: 'service', label: t('bookings.service'), primary: true, render: (row) => row.productName || '–' },
    { key: 'when', label: t('bookings.when'), render: (row) => formatBookingWhen(row.start, fmt.locale, zone) || '–' },
    { key: 'customer', label: t('bookings.customer'), render: (row) => row.customerName || '–' },
    { key: 'staff', label: t('bookings.staff'), hideOnMobile: true, render: (row) => row.staffName || t('bookings.unassigned') },
    { key: 'status', label: t('bookings.statusLabel'), render: (row) => <StatusBadge status={row.status} map={map} /> },
  ];

  const tabs = [
    { id: 'calendar', label: t('bookings.tabCalendar') },
    { id: 'list', label: t('bookings.tabList') },
  ];

  let body;
  if (tab === 'list') {
    if (loading) body = <Skeleton lines={5} />;
    else if (error) body = <Banner tone="danger">{error}</Banner>;
    else {
      body = (
        <DataTable
          label={t('bookings.tabList')}
          columns={columns}
          rows={shown}
          onRowClick={show}
          empty={<EmptyState title={t('bookings.emptyTitle')} text={t('bookings.emptyText')} />}
        />
      );
    }
  } else if (error) body = <Banner tone="danger">{error}</Banner>;
  else {
    body = (
      <div className="min-w-0 space-y-3" aria-busy={loading ? 'true' : undefined}>
        {loading ? <p className="text-sm text-muted" role="status">{t('ui.loading')}</p> : null}
        {!loading && shown.length === 0 ? <EmptyState title={t('bookings.emptyTitle')} text={t('bookings.emptyText')} /> : null}
        <Calendar
          view={view}
          date={date}
          events={events}
          resources={resources}
          startHour={startHour}
          endHour={endHour}
          locale={fmt.locale}
          onViewChange={(next) => {
            const picked = next === 'day' ? 'day' : 'week';
            setView(picked);
            writeRoute(picked, date);
          }}
          onDateChange={(next) => {
            const picked = parseDay(isoDay(next));
            setDate(picked);
            writeRoute(view, picked);
          }}
          onEventClick={(event) => show(shown.find((row) => String(row.id) === event.id) || null)}
        />
      </div>
    );
  }

  const whenText = open ? [formatBookingWhen(open.start, fmt.locale, zone), formatBookingWhen(open.end, fmt.locale, zone)].filter(Boolean).join(' – ') : '';
  const next = open ? nextStatuses(open.status) : [];

  return (
    <Page
      title={title}
      actions={(
        <Link to="/bookings/legacy" className="text-sm font-medium text-accent-text underline underline-offset-2">
          {t('bookings.openLegacy')}
        </Link>
      )}
    >
      <div className="min-w-0 space-y-3">
        <Tabs idBase="bookings" label={t('bookings.tabs')} tabs={tabs} value={tab} onChange={setTab} />
        <TabPanel idBase="bookings" id={tab}>{body}</TabPanel>
      </div>
      <Modal
        open={Boolean(open)}
        title={open ? eventTitle(open) : ''}
        onClose={() => { setOpen(null); setClash(''); }}
        footer={open ? (
          <>
            {next.includes('confirmed') ? <Button variant="primary" disabled={busy} onClick={() => { void applyStatus('confirmed'); }}>{t('bookings.confirm')}</Button> : null}
            {next.includes('cancelled') ? <Button variant="danger" disabled={busy} onClick={() => { void askCancel(); }}>{t('bookings.cancel')}</Button> : null}
            {next.length === 0 ? <p className="text-sm text-muted">{t('bookings.statusFixed')}</p> : null}
          </>
        ) : null}
      >
        {open ? (
          <div className="space-y-3">
            {clash ? <Banner tone="danger">{clash}</Banner> : null}
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge status={open.status} map={map} />
              <Badge tone={open.paid ? 'success' : 'warning'}>{open.paid ? t('bookings.paid') : t('bookings.unpaid')}</Badge>
            </div>
            <dl className="space-y-2 break-words text-sm">
              <Detail label={t('bookings.when')}>{whenText}</Detail>
              <Detail label={t('bookings.service')}>{open.productName}</Detail>
              <Detail label={t('bookings.customer')}>{open.customerName}</Detail>
              <Detail label={t('bookings.staff')}>{open.staffName}</Detail>
              <Detail label={t('bookings.phone')}>{open.customerPhone}</Detail>
              <Detail label={t('bookings.email')}>{open.customerEmail}</Detail>
              <Detail label={t('bookings.note')}>{open.note}</Detail>
            </dl>
            {open.orderNumber ? <p className="text-sm text-muted">{t('bookings.orderRef', { number: String(open.orderNumber) })}</p> : null}
          </div>
        ) : null}
      </Modal>
      {confirmElement}
    </Page>
  );
}
