import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { contrastRatio } from '../client/ui/color.js';
import { coveredSlots } from '../client/ui/calendar-model.js';
import { contrastProblems, shopUiPairs } from '../scripts/admin-smoke/contrast.mjs';
import { loadUi } from './_jsx.js';

const legacyCss = readFileSync(new URL('../client/panels/shared/legacy-panel.css', import.meta.url), 'utf8');
const ui = await loadUi();
const { h, renderToStaticMarkup: render } = ui;

const at = (d, hh, mm = 0) => new Date(2026, 10, d, hh, mm);
const galleryEvents = [
  { id: 'b1', title: 'Klipp – Kari', start: at(10, 9), end: at(10, 9, 45), resourceId: 'r1' },
  { id: 'b2', title: 'Farge – Ola', start: at(10, 9, 30), end: at(10, 11), resourceId: 'r1' },
  { id: 'b3', title: 'Skjegg – Per', start: at(10, 13), end: at(10, 13, 30), resourceId: 'r2' },
  { id: 'b4', title: 'Klipp – Åse', start: at(12, 10), end: at(12, 10, 45), resourceId: 'r2' },
];

test('a slot an event overlaps is covered, and 08:00 is not', () => {
  const tue = coveredSlots(galleryEvents, new Date(2026, 10, 10));
  assert.equal(tue.has(0), false);
  assert.equal(tue.has(2), true);
  assert.equal(tue.has(3), true);
  assert.equal(tue.has(10), true);
  const thu = coveredSlots(galleryEvents, new Date(2026, 10, 12));
  assert.equal(thu.has(4), true);
  assert.equal(thu.has(5), true);
});

test('the gallery week has no Ledig button under an event, and still has Tue 08:00', () => {
  const html = render(h(ui.Calendar, { view: 'week', date: new Date(2026, 10, 10), events: galleryEvents, onSlotClick: () => {} }));
  const free = [...html.matchAll(/aria-label="([^"]+)"/g)]
    .map((m) => m[1].replace(/[\u00a0\u202f]/g, ' '))
    .filter((label) => label.startsWith('Ledig'));
  const has = (day, time) => free.some((label) => label.includes(day) && label.includes(time));
  assert.equal(has('tir.', '08:00'), true);
  for (const time of ['09:00', '09:30', '13:00']) assert.equal(has('tir.', time), false, time);
  for (const time of ['10:00', '10:30']) assert.equal(has('tor.', time), false, time);
});

test('legacy-panel.css colour pairs are at least 4.5:1, and the old orange rule is not', () => {
  const old = '.cms-legacy .bg-\\[\\#FF5B00\\].text-white { color: #fff; }';
  const oldProblems = contrastProblems(old);
  assert.ok(oldProblems.length > 0, 'the checker must fail white text with no background of its own');
  assert.ok(contrastProblems('.x { opacity: 0.7 }').some((p) => p.startsWith('opacity')));
  const darkFill = '.t { color: #5c5f62 } .f { background-color: #1a1a1a }';
  assert.ok(contrastProblems(darkFill).some((p) => p.includes('#1a1a1a')), 'a text colour is also checked on a fill this file sets');
  assert.ok(contrastRatio('#ffffff', '#ff5b00') < 4.5);
  assert.deepEqual(contrastProblems(legacyCss), []);
});

test('the shop primary button and the error line pass inside .cms-legacy', () => {
  const pairs = shopUiPairs(legacyCss);
  assert.match(pairs.primary, /bg-\[#FF5B00\]/);
  assert.match(pairs.error, /text-red-400/);
  assert.ok(pairs.button.ratio >= 4.5, `button ${pairs.button.fg} on ${pairs.button.bg} = ${pairs.button.ratio}`);
  assert.ok(pairs.errorLine.ratio >= 4.5, `error ${pairs.errorLine.fg} on white = ${pairs.errorLine.ratio}`);
});
