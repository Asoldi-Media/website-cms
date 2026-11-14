/** Wizard runtime: classes, the no-JS link, and the font-smoke decision. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { mountWizard, nextOf, resolveControlClasses, wizardFallbackHtml } from '../server/wizard-runtime.js';
import { compareWizardFonts, smokeExitCode } from '../scripts/wizard-font-smoke.mjs';

const wizard = {
  id: 'wz_1',
  title: 'Hva trenger du hjelp med?',
  steps: [
    { id: 's1', question: 'Hva gjelder det?', type: 'single', options: [{ id: 'o1', label: 'Klipp', next: 's2', tag: 'klipp' }, { id: 'o2', label: 'Farge', next: 's3', tag: 'farge' }] },
    { id: 's2', question: 'Hvem er timen for?', type: 'single', options: [{ id: 'o1', label: 'Voksen', next: 'final' }, { id: 'o2', label: 'Barn', next: 'final' }] },
    { id: 's3', question: 'Beskriv ønsket kort', type: 'text', next: 'final' },
  ],
  final: { fields: ['name', 'email'], destination: { type: 'inbox', listId: '' }, submitText: 'Send' },
};

function page(inner) {
  return parseHTML(`<!doctype html><html><head></head><body>${inner}<div data-cms-slot="form.wizard" data-cms-wizard="wz_1"><a href="/kontakt">Kontakt oss</a></div></body></html>`);
}

test('controls use seed.theme.classes when the seed has them', () => {
  const { document } = page('<button class="from-page">Go</button><input class="from-page-input">');
  const theme = { classes: { button: 'btn-theme', input: 'input-theme' } };
  const result = mountWizard(document, { wizard, theme });
  assert.equal(result.classes.button, 'btn-theme');
  assert.equal(result.classes.fallback, false);
  assert.equal(document.querySelector('[data-cms-slot="form.wizard"] button').getAttribute('class'), 'btn-theme');
  assert.equal(document.querySelector('[data-cms-slot="form.wizard"] input').getAttribute('class'), 'input-theme');
  assert.equal(document.querySelector('style[data-cms-wizard-fallback]'), null);
});

test('without theme classes, controls copy the page button and the page field', () => {
  const { document } = page('<button class="site-action extra">Go</button><input class="site-field" type="text"><button class="later">No</button>');
  const result = mountWizard(document, { wizard });
  assert.equal(result.classes.button, 'site-action extra');
  assert.equal(result.classes.input, 'site-field');
  assert.equal(result.classes.fallback, false);
  assert.equal(document.querySelector('[data-cms-slot="form.wizard"] button').getAttribute('class'), 'site-action extra');
  assert.equal(document.querySelector('[data-cms-slot="form.wizard"] input').getAttribute('class'), 'site-field');
  // A class on a control inside the slot is not the page's class. The fallback is absent because a page class was copied.
  assert.equal(document.querySelector('style[data-cms-wizard-fallback]'), null);
  const decoy = parseHTML('<!doctype html><html><body><div data-cms-slot="form.wizard" data-cms-wizard="wz_1"><button class="inside">X</button></div><button class="outside">Y</button></body></html>');
  assert.equal(resolveControlClasses(decoy.document, null, decoy.document.querySelector('[data-cms-wizard]')).button, 'outside');
});

test('with neither theme nor page classes, :where() fallback CSS is injected', () => {
  const { document } = page('');
  const result = mountWizard(document, { wizard });
  assert.equal(result.classes.fallback, true);
  const style = document.querySelector('style[data-cms-wizard-fallback]');
  assert.ok(style);
  assert.match(style.textContent, /:where\(/);
  // Control: the fallback is absent when classes are inherited.
  const inherited = page('<button class="site-action">Go</button><input class="site-field">');
  mountWizard(inherited.document, { wizard, theme: { classes: { button: 'btn-theme', input: 'input-theme' } } });
  assert.equal(inherited.document.querySelector('style[data-cms-wizard-fallback]'), null);
});

test('the no-JS fallback is a contact link, and branching follows next', () => {
  assert.match(wizardFallbackHtml(), /<a\b[^>]*href=/);
  assert.match(wizardFallbackHtml({ href: '/kontakt' }), /href="\/kontakt"/);
  const s1 = wizard.steps[0];
  assert.equal(nextOf(wizard, s1, 'o1'), 's2');
  assert.equal(nextOf(wizard, s1, 'o2'), 's3');
  // Control: the Klipp option does not open the text step.
  assert.notEqual(nextOf(wizard, s1, 'o1'), 's3');
});

test('a forced system font fails and names its preset', () => {
  const failures = compareWizardFonts({ preset: 'salon-bookings', body: 'Georgia, serif', pageButton: 'Palatino, serif', question: 'ui-sans-serif', input: 'Georgia, serif', button: 'Palatino, serif' });
  assert.equal(failures.length, 1);
  assert.equal(failures[0].preset, 'salon-bookings');
  assert.equal(failures[0].element, 'question');
  const clean = compareWizardFonts({ preset: 'salon-bookings', body: 'Georgia', pageButton: 'Palatino', question: 'Georgia', input: 'Georgia', button: 'Palatino' });
  assert.deepEqual(clean, []);
});

test('fewer than 8 presets checked fails, and a full clean run passes', () => {
  assert.equal(smokeExitCode({ presetsChecked: 7, failures: 0, expected: 8 }), 1);
  assert.equal(smokeExitCode({ presetsChecked: 8, failures: 1, expected: 8 }), 1);
  assert.equal(smokeExitCode({ presetsChecked: 8, failures: 0, expected: 8 }), 0);
  assert.equal(smokeExitCode({ cannotRun: true }), 2);
});
