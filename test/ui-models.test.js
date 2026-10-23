import test from 'node:test';
import assert from 'node:assert/strict';
import { formatMinor, parseMoneyInput } from '../client/ui/money.js';
import { ariaSort, nextSort, pageInfo, paginate, searchRows, selectionState, sortRows, toggleAll, toggleRow } from '../client/ui/table-model.js';
import { agenda, calendarColumns, daysInView, isoDay, layoutDay, shiftDate, startOfWeek, timeSlots, weekDays } from '../client/ui/calendar-model.js';
import { confirmLeave, hasUnsavedWork, holdBeforeUnload, isDirty, registerLeaveGuard, beforeUnloadHandler } from '../client/ui/dirty.js';
import { comboboxKey, rovingIndex } from '../client/ui/keys.js';
import { FOCUSABLE_SELECTOR, getFocusable, trapTab } from '../client/ui/focus.js';
import { makeToast, notify, subscribeToasts } from '../client/ui/toast-bus.js';
import { accentTokens, contrastRatio, parseHex, relativeLuminance } from '../client/ui/color.js';

const NB = '\u00a0';

test('MoneyInput parsing: what people type becomes minor units, never a float', () => {
  const cases = [
    ['1 499,50', 149950], [`1${NB}499,50`, 149950], ['1499.5', 149950], ['1.499,50', 149950], ['1,499.50', 149950],
    ['kr 99', 9900], ['99,-', 9900], ['0,05', 5], ['10', 1000], ['1.000', 100000], ['1 000 000', 100000000], [',5', 50],
    ['', null], ['   ', null], ['abc', null], ['1,2,3', null], ['1,23,456', null], ['12,345', 1234500], ['-5', null], ['0.1', 10],
  ];
  for (const [input, expected] of cases) assert.equal(parseMoneyInput(input), expected, `"${input}"`);
  assert.equal(parseMoneyInput('-5,50', { allowNegative: true }), -550);
  assert.equal(parseMoneyInput('0.29') + parseMoneyInput('0.01'), 30, 'integer arithmetic (0.29 + 0.01)');
});

test('MoneyInput formatting: nb-NO grouping with no-break spaces and a decimal comma', () => {
  assert.equal(formatMinor(149950), `1${NB}499,50`);
  assert.equal(formatMinor(5), '0,05');
  assert.equal(formatMinor(100000000), `1${NB}000${NB}000,00`);
  assert.equal(formatMinor(-550), '-5,50');
  assert.equal(formatMinor(149950, { currency: 'kr' }), `1${NB}499,50${NB}kr`);
  assert.equal(formatMinor(null), '');
  for (const minor of [0, 1, 99, 100, 149950, 123456789]) assert.equal(parseMoneyInput(formatMinor(minor)), minor, `round trip ${minor}`);
});

test('table model: stable sort, search, pagination and selection', () => {
  const rows = [
    { id: 'a', name: 'Øl', total: 30, when: '2026-11-02' },
    { id: 'b', name: 'ost', total: 10, when: null },
    { id: 'c', name: 'Ål', total: 20, when: '2026-11-01' },
    { id: 'd', name: 'Ost', total: 10, when: '2026-11-03' },
  ];
  assert.deepEqual(sortRows(rows, { key: 'total', dir: 'asc' }).map((r) => r.id), ['b', 'd', 'c', 'a'], 'stable for equal values');
  assert.deepEqual(sortRows(rows, { key: 'total', dir: 'desc' }).map((r) => r.id), ['a', 'c', 'b', 'd']);
  assert.deepEqual(sortRows(rows, { key: 'when', dir: 'desc' }).map((r) => r.id), ['d', 'a', 'c', 'b'], 'empty values last in both directions');
  assert.deepEqual(sortRows(rows, { key: 'name', dir: 'asc' }).map((r) => r.name), ['ost', 'Ost', 'Øl', 'Ål'], 'Norwegian collation: Ø before Å');
  assert.deepEqual(sortRows(rows, { key: 'x', dir: 'asc' }, [{ key: 'x', sortValue: (r) => -r.total }]).map((r) => r.id), ['a', 'c', 'b', 'd']);
  assert.deepEqual(nextSort({ key: 'a', dir: 'asc' }, 'a'), { key: 'a', dir: 'desc' });
  assert.deepEqual(nextSort({ key: 'a', dir: 'desc' }, 'a'), { key: '', dir: 'asc' });
  assert.deepEqual(nextSort({ key: 'a', dir: 'desc' }, 'b'), { key: 'b', dir: 'asc' });
  assert.equal(ariaSort({ key: 'a', dir: 'desc' }, 'a'), 'descending');
  assert.equal(ariaSort({ key: 'a', dir: 'desc' }, 'b'), 'none');
  const cols = [{ key: 'name' }, { key: 'when' }];
  assert.deepEqual(searchRows(rows, 'OST', cols).map((r) => r.id), ['b', 'd']);
  assert.deepEqual(searchRows(rows, 'al 11-01', cols).map((r) => r.id), ['c'], 'every word, accents folded');
  assert.equal(searchRows(rows, '', cols).length, 4);
  const many = Array.from({ length: 23 }, (_, i) => ({ id: i }));
  assert.deepEqual(paginate(many, 3, 10), { rows: many.slice(20), page: 3, pages: 3, total: 23 });
  assert.equal(paginate(many, 99, 10).page, 3, 'clamped');
  assert.deepEqual(pageInfo({ page: 2, pageSize: 10, total: 23 }), { page: 2, pages: 3, from: 11, to: 20, total: 23, hasPrev: true, hasNext: true });
  assert.deepEqual(pageInfo({ page: 1, pageSize: 10, total: 0 }), { page: 1, pages: 1, from: 0, to: 0, total: 0, hasPrev: false, hasNext: false });
  assert.deepEqual(toggleRow(['a'], 'b'), ['a', 'b']);
  assert.deepEqual(toggleRow(['a', 'b'], 'a'), ['b']);
  assert.deepEqual(toggleAll(['x'], ['a', 'b']), ['x', 'a', 'b'], 'other pages stay selected');
  assert.deepEqual(toggleAll(['x', 'a', 'b'], ['a', 'b']), ['x']);
  assert.equal(selectionState(['a'], ['a', 'b']), 'some');
  assert.equal(selectionState(['a', 'b'], ['a', 'b']), 'all');
  assert.equal(selectionState([], ['a']), 'none');
});

test('calendar model: Monday weeks, slots, overlap lanes, resource columns, agenda', () => {
  const wed = new Date(2026, 10, 11, 15, 0);
  assert.equal(isoDay(startOfWeek(wed)), '2026-11-09', 'Monday');
  assert.equal(isoDay(startOfWeek(new Date(2026, 10, 15))), '2026-11-09', 'Sunday belongs to the week before');
  assert.deepEqual(weekDays(wed).map(isoDay), ['2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13', '2026-11-14', '2026-11-15']);
  assert.equal(daysInView('day', wed).length, 1);
  assert.equal(isoDay(shiftDate('week', wed, -1)), '2026-11-04');
  assert.equal(isoDay(shiftDate('day', wed, 1)), '2026-11-12');
  assert.deepEqual(timeSlots(8, 10, 30), ['08:00', '08:30', '09:00', '09:30']);
  const at = (h, m = 0) => new Date(2026, 10, 10, h, m);
  const events = [
    { id: 'a', start: at(9), end: at(10), resourceId: 'r1' },
    { id: 'b', start: at(9, 30), end: at(11), resourceId: 'r1' },
    { id: 'c', start: at(10), end: at(10, 30), resourceId: 'r2' },
    { id: 'd', start: at(13), end: at(14), resourceId: 'r2' },
    { id: 'e', start: new Date(2026, 10, 12, 9), end: new Date(2026, 10, 12, 10), resourceId: 'r1' },
  ];
  const laid = layoutDay(events, at(0), { startHour: 8, endHour: 18 });
  const byId = Object.fromEntries(laid.map((e) => [e.id, e]));
  assert.equal(laid.length, 4, 'only that day');
  assert.equal(byId.a.topPct, 10, '09:00 is 10% into 08-18');
  assert.equal(byId.a.heightPct, 10);
  assert.deepEqual([byId.a.lane, byId.b.lane, byId.c.lane], [0, 1, 0], 'c reuses lane 0 after a ends');
  assert.deepEqual([byId.a.lanes, byId.b.lanes, byId.c.lanes, byId.d.lanes], [2, 2, 2, 1], 'd is its own cluster');
  const dayCols = calendarColumns({ view: 'day', date: at(0), events, resources: [{ id: 'r1', label: 'Sara' }, { id: 'r2', label: 'Jonas' }] });
  assert.deepEqual(dayCols.map((c) => [c.label, c.events.map((e) => e.id)]), [['Sara', ['a', 'b']], ['Jonas', ['c', 'd']]]);
  const weekCols = calendarColumns({ view: 'week', date: at(0), events });
  assert.equal(weekCols.length, 7);
  assert.deepEqual(weekCols[3].events.map((e) => e.id), ['e'], 'Thursday 12th');
  const list = agenda(events, weekDays(at(0)));
  assert.deepEqual(list[1].events.map((e) => e.id), ['a', 'b', 'c', 'd']);
  assert.equal(list[0].events.length, 0);
  assert.equal(layoutDay([{ id: 'x', start: at(6), end: at(7) }], at(0), { startHour: 8 }).length, 0, 'outside the grid hours');
});

test('dirty state: deep compare and leave guards for the router and the browser', async () => {
  assert.equal(isDirty({ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 }), false, 'key order ignored');
  assert.equal(isDirty({ a: 1 }, { a: 1, b: undefined }), false, 'undefined keys ignored');
  assert.equal(isDirty({ a: 1 }, { a: '1' }), true);
  assert.equal(isDirty([1, 2], [2, 1]), true);
  assert.equal(hasUnsavedWork(), false);
  let dirty = true;
  const off = registerLeaveGuard(() => dirty);
  assert.equal(hasUnsavedWork(), true);
  const asked = [];
  assert.equal(await confirmLeave(async (m) => { asked.push(m); return false; }), false, 'the person chose to stay');
  assert.equal(asked.length, 1);
  assert.equal(await confirmLeave(async () => true), true);
  const event = { preventDefault() { this.prevented = true; }, returnValue: undefined };
  beforeUnloadHandler(event);
  assert.equal(event.prevented, true, 'the browser asks before closing');
  dirty = false;
  assert.equal(await confirmLeave(async () => { throw new Error('not asked'); }), true, 'clean pages leave without asking');
  off();
  const quiet = { preventDefault() { this.prevented = true; } };
  beforeUnloadHandler(quiet);
  assert.equal(quiet.prevented, undefined);
});

test('two dirty forms share one beforeunload listener; unmounting one keeps the prompt for the other', () => {
  const win = new EventTarget();
  // A browser's BeforeUnloadEvent has a settable returnValue; Node 20's plain Event only has a getter.
  class BeforeUnloadEvent extends Event {
    returnValue = undefined;
  }
  const fire = () => {
    const event = new BeforeUnloadEvent('beforeunload', { cancelable: true });
    win.dispatchEvent(event);
    return event.defaultPrevented;
  };
  // Mount: a drawer editor (clean) and a page form (dirty), each the way useDirty does it.
  const drawerGuard = registerLeaveGuard(() => false);
  const drawerUnload = holdBeforeUnload(win);
  const pageGuard = registerLeaveGuard(() => true);
  const pageUnload = holdBeforeUnload(win);
  assert.equal(fire(), true);
  // The drawer closes.
  drawerGuard();
  drawerUnload();
  drawerUnload(); // a second release is ignored
  assert.equal(fire(), true, 'the page form still asks before closing');
  pageUnload();
  assert.equal(fire(), false, 'the listener goes with the last holder (even with a dirty guard left)');
  pageGuard();
  const again = holdBeforeUnload(win);
  const guard = registerLeaveGuard(() => true);
  assert.equal(fire(), true, 'a later form attaches it again');
  guard();
  again();
  assert.equal(typeof holdBeforeUnload(null), 'function', 'no window (server render): a no-op');
});

test('keyboard rules: roving focus and the combobox listbox', () => {
  assert.equal(rovingIndex(0, 4, 'ArrowRight'), 1);
  assert.equal(rovingIndex(3, 4, 'ArrowRight'), 0, 'wraps');
  assert.equal(rovingIndex(0, 4, 'ArrowLeft'), 3);
  assert.equal(rovingIndex(0, 4, 'ArrowLeft', { loop: false }), 0);
  assert.equal(rovingIndex(1, 4, 'Home'), 0);
  assert.equal(rovingIndex(1, 4, 'End', { disabled: [3] }), 2, 'End skips a disabled last item');
  assert.equal(rovingIndex(0, 4, 'ArrowRight', { disabled: [1, 2] }), 3);
  assert.equal(rovingIndex(0, 4, 'ArrowDown'), null, 'vertical keys do nothing in a horizontal list');
  assert.equal(rovingIndex(0, 4, 'ArrowDown', { orientation: 'vertical' }), 1);
  assert.equal(rovingIndex(0, 4, 'x'), null);
  assert.deepEqual(comboboxKey({ open: false, active: -1, count: 3 }, 'ArrowDown'), { open: true, active: 0, select: null });
  assert.deepEqual(comboboxKey({ open: false, active: -1, count: 3 }, 'ArrowDown', { altKey: true }), { open: true, active: -1, select: null });
  assert.deepEqual(comboboxKey({ open: true, active: 2, count: 3 }, 'ArrowDown'), { open: true, active: 2, select: null });
  assert.deepEqual(comboboxKey({ open: true, active: 0, count: 3 }, 'ArrowUp'), { open: true, active: 0, select: null });
  assert.deepEqual(comboboxKey({ open: false, active: -1, count: 3 }, 'ArrowUp'), { open: true, active: 2, select: null });
  assert.deepEqual(comboboxKey({ open: true, active: 1, count: 3 }, 'Enter'), { open: false, active: -1, select: 1 });
  assert.deepEqual(comboboxKey({ open: true, active: -1, count: 3 }, 'Enter'), { open: true, active: -1, select: null });
  assert.deepEqual(comboboxKey({ open: true, active: 1, count: 3 }, 'Escape'), { open: false, active: -1, select: null });
  assert.deepEqual(comboboxKey({ open: true, active: 1, count: 3 }, 'End'), { open: true, active: 2, select: null });
  assert.equal(comboboxKey({ open: true, active: 1, count: 3 }, 'a'), null);
});

function fakeElement(name, extra = {}) {
  return { name, offsetParent: {}, getClientRects: () => [1], getAttribute: () => null, closest: () => null, ...extra };
}

test('focus trap: Tab and Shift+Tab wrap inside an open dialog', () => {
  const first = fakeElement('close');
  const middle = fakeElement('input');
  const last = fakeElement('save');
  const hidden = fakeElement('hidden', { offsetParent: null, getClientRects: () => [] });
  const ariaHidden = fakeElement('ariaHidden', { getAttribute: (a) => (a === 'aria-hidden' ? 'true' : null) });
  let selector = '';
  const container = { querySelectorAll: (s) => { selector = s; return [first, hidden, middle, ariaHidden, last]; } };
  assert.deepEqual(getFocusable(container).map((e) => e.name), ['close', 'input', 'save']);
  assert.equal(selector, FOCUSABLE_SELECTOR);
  const press = (shiftKey) => ({ key: 'Tab', shiftKey, prevented: false, preventDefault() { this.prevented = true; } });
  let e = press(false);
  assert.equal(trapTab(e, container, last), first, 'Tab on the last element goes to the first');
  assert.equal(e.prevented, true);
  e = press(true);
  assert.equal(trapTab(e, container, first), last, 'Shift+Tab on the first goes to the last');
  e = press(false);
  assert.equal(trapTab(e, container, middle), null, 'inside the dialog the browser moves focus');
  assert.equal(e.prevented, false);
  e = press(false);
  assert.equal(trapTab(e, container, fakeElement('outside')), first, 'focus outside is pulled back in');
  assert.equal(trapTab({ key: 'Enter' }, container, first), null);
  const empty = { querySelectorAll: () => [] };
  e = press(false);
  assert.equal(trapTab(e, empty, null), empty, 'a dialog without controls keeps focus on itself');
});

test('toast bus: queued until a provider listens, tones and timeouts', () => {
  assert.deepEqual(makeToast('Lagret'), { id: makeToast('x').id.replace(/\d+$/, (n) => String(Number(n) - 1)), tone: 'info', message: 'Lagret', timeoutMs: 4000 });
  assert.equal(makeToast({ tone: 'danger', message: 'Feil' }).timeoutMs, 8000, 'errors stay longer');
  assert.equal(makeToast({ tone: 'bogus', message: 'x' }).tone, 'info');
  assert.equal(notify(''), null, 'empty messages are dropped');
  notify({ tone: 'success', message: 'Før' });
  const seen = [];
  const off = subscribeToasts((t) => seen.push(t.message));
  notify('Etter');
  off();
  notify('Ikke sett');
  assert.deepEqual(seen, ['Før', 'Etter']);
  // Drain what the unsubscribed notify left queued for the next provider.
  const drain = [];
  subscribeToasts((t) => drain.push(t.message))();
  assert.deepEqual(drain, ['Ikke sett']);
});

test('colour contrast helpers and the brand accent override (Q6)', () => {
  assert.deepEqual(parseHex('#f50'), [255, 85, 0]);
  assert.equal(parseHex('nope'), null);
  assert.equal(relativeLuminance('#ffffff'), 1);
  assert.equal(Number(contrastRatio('#000000', '#ffffff').toFixed(1)), 21);
  assert.ok(contrastRatio('#ff5b00', '#ffffff') < 4.5, 'the brand orange cannot carry white text');
  const orange = accentTokens('#ff5b00');
  assert.equal(orange.accent, '#ff5b00');
  assert.ok(contrastRatio(orange.accentStrong, '#ffffff') >= 4.5, 'derived strong accent carries white text');
  assert.deepEqual(accentTokens('#2c6ecb'), { accent: '#2c6ecb', accentStrong: '#2c6ecb', contrast: 5 });
  assert.equal(accentTokens('#ffe600'), null, 'too light for a focus ring: fall back to the default accent');
  assert.equal(accentTokens('bad'), null);
});
