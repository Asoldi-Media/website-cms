import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { focusScrollRegions, nameControls, titleFrames, repairLegacy } from '../client/panels/shared/legacy-a11y.js';

const root = (html) => parseHTML(`<!doctype html><html><body><div id="r">${html}</div></body></html>`).document.getElementById('r');

test('an unnamed control gets a name from its placeholder, its wrapper text or the option it shows', () => {
  const r = root(`
    <input id="a" placeholder="Search pages">
    <label>Dato <input id="b" type="date"></label>
    <div><span>Status</span><select id="c"><option>Ny</option></select></div>
    <div id="w"><input id="d" type="date"></div>
    <select id="e"><option value="1">Alle</option><option value="2" selected>Sendt</option></select>`);
  assert.equal(nameControls(r, { date: 'Dato' }), 4);
  const label = (id) => r.querySelector(`#${id}`).getAttribute('aria-label');
  assert.equal(label('a'), 'Search pages');
  assert.equal(label('b'), null);
  assert.equal(label('c'), 'Status');
  assert.equal(label('d'), 'Dato');
  assert.equal(label('e'), 'Sendt');
});

test('a control that already has a name is left alone, and hidden inputs and buttons are skipped', () => {
  const r = root(`<label for="x">Navn</label><input id="x"><input title="Tittel"><input aria-label="Satt"><input type="hidden"><input type="submit"><textarea aria-labelledby="x"></textarea>`);
  assert.equal(nameControls(r), 0);
  assert.equal(r.querySelector('input[type=hidden]').getAttribute('aria-label'), null);
});

test('an untitled iframe gets a title and a titled one keeps it', () => {
  const r = root('<iframe class="a"></iframe><iframe title="Egen"></iframe>');
  assert.equal(titleFrames(r, 'Innebygd innhold'), 1);
  assert.equal(r.querySelector('.a').getAttribute('title'), 'Innebygd innhold');
  assert.equal(r.querySelector('iframe[title="Egen"]').getAttribute('title'), 'Egen');
});

test('a scrolling region with nothing focusable inside becomes focusable, one with a link does not', () => {
  const r = root('<div class="wrap"><table><tr><td>a</td></tr></table></div><div class="wrap2"><a href="#x">x</a></div><div class="calm"></div>');
  const scrolls = (el) => el.classList?.contains('wrap') || el.classList?.contains('wrap2');
  assert.equal(focusScrollRegions(r, scrolls), 1);
  assert.equal(r.querySelector('.wrap').getAttribute('tabindex'), '0');
  assert.equal(r.querySelector('.wrap2').getAttribute('tabindex'), null);
  assert.equal(r.querySelector('.calm').getAttribute('tabindex'), null);
});

test('a scrolling region whose only focusable content is hidden still becomes focusable', () => {
  const r = root('<div class="wrap"><button class="gone">x</button></div>');
  const scrolls = (el) => el.classList?.contains('wrap');
  assert.equal(focusScrollRegions(r, scrolls, (el) => !el.classList.contains('gone')), 1);
  assert.equal(r.querySelector('.wrap').getAttribute('tabindex'), '0');
});

test('repairLegacy runs all three repairs and is stable on a second run', () => {
  const r = root('<input placeholder="Sok"><iframe></iframe><div class="wrap"><p>t</p></div>');
  const opts = { frameTitle: 'Ramme', scrolls: (el) => el.classList?.contains('wrap') };
  assert.equal(repairLegacy(r, opts), 3);
  assert.equal(repairLegacy(r, opts), 0);
});
