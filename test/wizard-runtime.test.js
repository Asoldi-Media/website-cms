/** Wizard runtime: classes, the no-JS link, and the font-smoke decision. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { mountWizard, nextOf, resolveControlClasses, wizardFallbackHtml, wizardRuntimeScript } from '../server/wizard-runtime.js';
import { injectSiteRuntimes } from '../server/site-hydrator.js';
import { preparePublicHtml } from '../server/html-tracker.js';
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

const WIZARD_PAGE = '<!doctype html><html><head></head><body><div data-cms-slot="form.wizard" data-cms-wizard="wz_a"></div><div data-cms-slot=\'form.wizard\' data-cms-wizard="wz_keep"><a href="/old">Keep</a></div><div data-cms-slot="form.wizard" data-cms-wizard="wz_b"> </div><p>Stay</p></body></html>';
const KEPT_SLOT = '<div data-cms-slot=\'form.wizard\' data-cms-wizard="wz_keep"><a href="/old">Keep</a></div>';

test('empty wizard slots get the contact link, a filled slot and a page without a slot stay byte-identical, and the feature off changes nothing', () => {
  const seed = { version: 2, site: { language: 'nb' }, routes: { contact: '/skriv-hit' }, pages: [] };
  const filled = injectSiteRuntimes(WIZARD_PAGE, { wizard: true, seed });
  assert.equal([...filled.matchAll(/<a href="\/skriv-hit">Kontakt oss<\/a>/g)].length, 2);
  assert.ok(filled.includes(KEPT_SLOT), 'a slot that already has children is unchanged');
  const bare = '<!doctype html><html><body><p>Stay</p></body></html>';
  assert.equal(injectSiteRuntimes(bare, { wizard: true, seed }), injectSiteRuntimes(bare, { seed }));
  const off = injectSiteRuntimes(WIZARD_PAGE, { wizard: false, seed });
  assert.equal(off, injectSiteRuntimes(WIZARD_PAGE, { seed }));
  assert.ok(off.includes('<div data-cms-slot="form.wizard" data-cms-wizard="wz_a"></div>'));
  const english = { version: 2, site: { language: 'en' }, pages: [{ kind: 'contact', route: '/write-us', title: 'Write' }] };
  const enFilled = injectSiteRuntimes(WIZARD_PAGE, { wizard: true, seed: english });
  assert.equal([...enFilled.matchAll(/<a href="\/write-us">Contact us<\/a>/g)].length, 2);
  const plain = injectSiteRuntimes('<!doctype html><html><body><div data-cms-slot="form.wizard" data-cms-wizard="wz_a"></div></body></html>', { wizard: true, seed: { version: 2, site: { language: 'nb' }, pages: [] } });
  assert.match(plain, /<a href="\/kontakt">Kontakt oss<\/a>/);
});

test('preparePublicHtml uses the English contact page for an empty wizard slot and does not load commerce from the seed', () => {
  const seed = { version: 2, site: { language: 'en' }, pages: [{ kind: 'contact', route: '/write-us', title: 'Write' }] };
  const html = '<!doctype html><html><body><div data-cms-slot="form.wizard" data-cms-wizard="wz_a"></div></body></html>';
  const out = preparePublicHtml(html, { wizard: true, seed });
  assert.match(out, /<a href="\/write-us">Contact us<\/a>/);
  assert.equal(out.includes('commerce-runtime.js'), false);
  assert.equal(out.includes('/kontakt'), false);
});

function slotPage(ids) {
  const slots = ids.map((id) => `<div data-cms-slot="form.wizard" data-cms-wizard="${id}"><a href="/kontakt">Kontakt oss</a></div>`).join('');
  return parseHTML(`<!doctype html><html><head></head><body>${slots}</body></html>`);
}

function stepWizard(id, label) {
  return { id, steps: [{ id: 's1', question: label, type: 'single', options: [{ id: 'o1', label, next: 'final' }] }] };
}

/** Run the shipped runtime against `document`, with `load` standing in for fetch. */
async function runRuntime(document, load) {
  const previousFetch = globalThis.fetch;
  const previousDocument = globalThis.document;
  globalThis.document = document;
  globalThis.fetch = load;
  try {
    new Function(wizardRuntimeScript())();
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
  }
  finally {
    globalThis.fetch = previousFetch;
    globalThis.document = previousDocument;
  }
}

test('every wizard slot mounts from its own id, one fetch per id, and a missing id keeps the fallback', async () => {
  const calls = [];
  const { document } = slotPage(['wz_a', 'wz_b']);
  await runRuntime(document, async (url) => {
    calls.push(String(url));
    const id = decodeURIComponent(String(url).split('/').pop());
    const wizard = id === 'wz_a' || id === 'wz_b' ? stepWizard(id, id) : null;
    return { ok: Boolean(wizard), json: async () => wizard };
  });
  assert.deepEqual(calls.map((url) => decodeURIComponent(url.split('/').pop())), ['wz_a', 'wz_b']);
  const slots = [...document.querySelectorAll('[data-cms-slot="form.wizard"]')];
  assert.equal(slots.length, 2);
  assert.ok(slots.every((slot) => slot.querySelector('fieldset')), 'both slots mount');
  const ids = [...document.querySelectorAll('[id]')].map((el) => el.getAttribute('id'));
  assert.ok(ids.length >= 2);
  assert.equal(new Set(ids).size, ids.length, 'no duplicate element id');
  const names = slots.map((slot) => slot.querySelector('input').getAttribute('name'));
  assert.notEqual(names[0], names[1]);
  const fors = [...document.querySelectorAll('[for]')].map((el) => el.getAttribute('for'));
  assert.ok(fors.length >= 2);
  assert.ok(fors.every((id) => ids.includes(id)));

  const sameCalls = [];
  const same = slotPage(['wz_a', 'wz_a']);
  await runRuntime(same.document, async (url) => {
    sameCalls.push(String(url));
    return { ok: true, json: async () => stepWizard('wz_a', 'Same') };
  });
  assert.equal(sameCalls.length, 1, 'one fetch for one id');
  assert.equal(same.document.querySelectorAll('fieldset').length, 2);

  const missing = slotPage(['wz_gone']);
  const link = missing.document.querySelector('a').outerHTML;
  await runRuntime(missing.document, async () => ({ ok: false, json: async () => null }));
  assert.equal(missing.document.querySelector('a').outerHTML, link);
  assert.equal(missing.document.querySelector('fieldset'), null);
});
