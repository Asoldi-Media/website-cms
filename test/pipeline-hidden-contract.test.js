/**
 * Contract for a section the site export marked hidden.
 * Hydration must leave that section hidden, keep its reason, and keep a photo credit.
 * The editor show action clears the hidden marker on that section only.
 * A section hidden from the CMS uses the same marker and has no reason.
 * Markup whose hidden section was removed hydrates with no hidden section.
 * The business, host, and photo credit in this file are invented.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { applyPatchesToHtml, HIDDEN_ATTR, injectSiteRuntimes, siteHydratorScript } from '../server/site-hydrator.js';
import { siteEditorRuntimeScript } from '../server/site-editor-runtime.js';

const REASON_ATTR = 'data-asoldi-hidden-reason';
const CREDIT_ATTR = 'data-asoldi-photo-credit';
const EXPORT_HIDDEN_OPEN = '<section data-asoldi-key="stats-1" data-asoldi-hidden="1" hidden data-asoldi-hidden-reason="no-evidence">';
const PHOTO_CREDIT = 'data-asoldi-photo-credit="Foto: Example"';
const USER_HIDDEN_OPEN = '<section data-asoldi-key="notes-1" data-asoldi-hidden="1" hidden>';

const EXPORT_SECTION = `${EXPORT_HIDDEN_OPEN}
  <p data-asoldi-text="stats-1/body/1">Sample figures for Example Harbour.</p>
  <img data-asoldi-media="stats-1/image/1" ${PHOTO_CREDIT} src="https://example.com/media/harbour.jpg" alt="">
</section>`;
const STORY_SECTION = `<section data-asoldi-key="story-1">
  <p data-asoldi-text="story-1/body/1">The co-op keeps a sample log.</p>
</section>`;
const USER_SECTION = `${USER_HIDDEN_OPEN}
  <p data-asoldi-text="notes-1/body/1">Staff note for Example Harbour.</p>
</section>`;

function page(route, body) {
  return `<!doctype html><html><head><title>Example Harbour</title></head><body data-asoldi-route="${route}">${body}</body></html>`;
}

function leadSection(key, text) {
  return `<section data-asoldi-key="${key}">
  <p data-asoldi-text="${key}/body/1">${text}</p>
  <img data-asoldi-media="${key}/image/1" src="https://example.com/media/dock.jpg" alt="">
</section>`;
}

/** Two invented pages. `exportHidden` is the export marker; `userHidden` is the CMS marker with no reason. */
function samplePages({ exportHidden = true, userHidden = false, spareHidden = false } = {}) {
  return [
    {
      route: '/',
      leadKey: 'intro-1',
      nextText: 'Open daily at example.com.',
      html: page('/', `
${leadSection('intro-1', 'A sample co-op at example.com.')}
${exportHidden ? EXPORT_SECTION : ''}
${STORY_SECTION}
${userHidden ? USER_SECTION : ''}
${spareHidden ? '<p hidden>Spare line for the sample co-op.</p>' : ''}
`),
    },
    {
      route: '/visit',
      leadKey: 'visit-1',
      nextText: 'Tours leave from example.com.',
      html: page('/visit', `
${leadSection('visit-1', 'Visitors meet at the sample dock.')}
${exportHidden ? EXPORT_SECTION : ''}
${STORY_SECTION}
${userHidden ? USER_SECTION : ''}
`),
    },
  ];
}

function textPatch(route, key, value) {
  return [{ type: 'text', route, key, value }];
}

function keyedSections(document) {
  return [...document.querySelectorAll('[data-asoldi-key]')];
}

function hiddenSections(document) {
  return keyedSections(document).filter((el) => el.getAttribute(HIDDEN_ATTR) === '1' && el.hasAttribute('hidden'));
}

function bootHydrator(html, patches) {
  const { window, document } = parseHTML(html);
  delete window.__asoldiSiteHydrator;
  delete globalThis.__asoldiSiteHydrator;
  window.__ASOLDI_SITE_EDITS__ = { patches };
  new Function('window', 'document', 'location', 'fetch', siteHydratorScript())(
    window,
    document,
    { pathname: '/' },
    () => {
      throw new Error('hydrator fetched edits instead of using the inline list');
    },
  );
  return document;
}

function serve(html, patches, route) {
  return injectSiteRuntimes(applyPatchesToHtml(html, patches, { route }), { editor: false });
}

function bootEditor(html) {
  const { window, document } = parseHTML(html);
  delete window.__asoldiSiteEditor;
  delete globalThis.__asoldiSiteEditor;
  new Function('window', 'document', siteEditorRuntimeScript())(window, document);
  return { window, document };
}

function sendEditor(window, data) {
  const event = new window.Event('message');
  event.data = data;
  window.dispatchEvent(event);
}

test('hydration keeps an export-hidden section hidden', () => {
  assert.equal(HIDDEN_ATTR, 'data-asoldi-hidden');
  const pages = samplePages();
  let pagesChecked = 0;
  let sectionsChecked = 0;
  for (const item of pages) {
    const patches = textPatch(item.route, `${item.leadKey}/body/1`, item.nextText);
    const served = serve(item.html, patches, item.route);
    const document = bootHydrator(item.html, patches);
    const sections = keyedSections(document);
    pagesChecked += 1;
    sectionsChecked += sections.length;
    assert.equal(served.split(EXPORT_HIDDEN_OPEN).length - 1, 1);
    assert.equal(hiddenSections(document).map((el) => el.getAttribute('data-asoldi-key')).join(','), 'stats-1');
    assert.equal(document.querySelector('[data-asoldi-key="stats-1"]').hasAttribute('hidden'), true);
    assert.equal(document.querySelector(`[data-asoldi-text="${item.leadKey}/body/1"]`).textContent, item.nextText);
    // Negative control: the same hydration does not hide the visible section beside it.
    const story = document.querySelector('[data-asoldi-key="story-1"]');
    assert.equal(story.getAttribute(HIDDEN_ATTR), null);
    assert.equal(story.hasAttribute('hidden'), false);
    assert.equal(story.querySelector('[data-asoldi-text]').textContent, 'The co-op keeps a sample log.');
  }
  assert.ok(pagesChecked > 0);
  assert.ok(sectionsChecked > 0);
  assert.equal(pagesChecked, 2);
  assert.equal(sectionsChecked, 6);
});

test('the editor show action makes an export-hidden section visible', () => {
  const pages = samplePages({ userHidden: true });
  let pagesChecked = 0;
  let sectionsChecked = 0;
  for (const item of pages) {
    const { window, document } = bootEditor(item.html);
    const sections = keyedSections(document);
    pagesChecked += 1;
    sectionsChecked += sections.length;
    const storyBefore = document.querySelector('[data-asoldi-key="story-1"]').outerHTML;
    const notesBefore = document.querySelector('[data-asoldi-key="notes-1"]').outerHTML;
    sendEditor(window, {
      source: 'asoldi-cms',
      type: 'asoldi-editor-init',
      page: { route: item.route },
      draftPatches: [],
    });
    // Negative control: a show for another route leaves the hidden section hidden.
    sendEditor(window, {
      source: 'asoldi-cms',
      type: 'asoldi-editor-apply',
      draftPatches: [{ type: 'hide', route: '/no-such-page', key: 'stats-1', hidden: false }],
    });
    const stats = document.querySelector('[data-asoldi-key="stats-1"]');
    assert.equal(stats.getAttribute(HIDDEN_ATTR), '1');
    assert.equal(stats.hasAttribute('hidden'), true);
    sendEditor(window, {
      source: 'asoldi-cms',
      type: 'asoldi-editor-apply',
      draftPatches: [{ type: 'hide', route: item.route, key: 'stats-1', hidden: false }],
    });
    assert.equal(document.querySelectorAll('[data-asoldi-key="stats-1"]').length, 1);
    assert.equal(stats.getAttribute(HIDDEN_ATTR), null);
    assert.equal(stats.hasAttribute('hidden'), false);
    assert.equal(document.querySelector(`[${CREDIT_ATTR}]`).getAttribute(CREDIT_ATTR), 'Foto: Example');
    // Negative control: the visible section beside the shown one is unchanged.
    assert.equal(document.querySelector('[data-asoldi-key="story-1"]').outerHTML, storyBefore);
    assert.equal(document.querySelector('[data-asoldi-key="notes-1"]').outerHTML, notesBefore);
    assert.equal(document.querySelector('[data-asoldi-key="notes-1"]').getAttribute(HIDDEN_ATTR), '1');
  }
  assert.ok(pagesChecked > 0);
  assert.ok(sectionsChecked > 0);
  assert.equal(pagesChecked, 2);
  assert.equal(sectionsChecked, 8);
});

test('hydration keeps the hidden reason and the photo credit', () => {
  const pages = samplePages();
  let pagesChecked = 0;
  let sectionsChecked = 0;
  let marksChecked = 0;
  for (const item of pages) {
    const patches = textPatch(item.route, `${item.leadKey}/body/1`, item.nextText);
    const before = parseHTML(item.html).document;
    const served = parseHTML(serve(item.html, patches, item.route)).document;
    const after = bootHydrator(item.html, patches);
    pagesChecked += 1;
    sectionsChecked += keyedSections(after).length;
    for (const document of [before, served, after]) {
      marksChecked += 1;
      assert.equal(document.querySelector('[data-asoldi-key="stats-1"]').getAttribute(REASON_ATTR), 'no-evidence');
      assert.equal(document.querySelector(`[${CREDIT_ATTR}]`).getAttribute(CREDIT_ATTR), 'Foto: Example');
      // Negative control: a photo and a section without these attributes do not gain them.
      assert.equal(document.querySelector(`[data-asoldi-media="${item.leadKey}/image/1"]`).getAttribute(CREDIT_ATTR), null);
      assert.equal(document.querySelector('[data-asoldi-key="story-1"]').getAttribute(REASON_ATTR), null);
    }
    assert.equal(before.querySelector(`[${CREDIT_ATTR}]`).getAttribute(CREDIT_ATTR), after.querySelector(`[${CREDIT_ATTR}]`).getAttribute(CREDIT_ATTR));
    assert.equal(before.querySelector('[data-asoldi-key="stats-1"]').getAttribute(REASON_ATTR), after.querySelector('[data-asoldi-key="stats-1"]').getAttribute(REASON_ATTR));
    assert.equal(after.querySelector(`[data-asoldi-text="${item.leadKey}/body/1"]`).textContent, item.nextText);
    assert.notEqual(after.querySelector(`[data-asoldi-text="${item.leadKey}/body/1"]`).textContent, before.querySelector(`[data-asoldi-text="${item.leadKey}/body/1"]`).textContent);
  }
  assert.ok(pagesChecked > 0);
  assert.ok(sectionsChecked > 0);
  assert.ok(marksChecked > 0);
  assert.equal(pagesChecked, 2);
  assert.equal(sectionsChecked, 6);
  assert.equal(marksChecked, 6);
});

test('a section hidden in the CMS stays hidden and gains no reason', () => {
  const pages = samplePages({ userHidden: true });
  let pagesChecked = 0;
  let sectionsChecked = 0;
  for (const item of pages) {
    const patches = [
      { type: 'hide', route: item.route, key: 'story-1', hidden: true },
      ...textPatch(item.route, `${item.leadKey}/body/1`, item.nextText),
    ];
    const served = serve(item.html, patches, item.route);
    const document = bootHydrator(item.html, patches);
    const sections = keyedSections(document);
    pagesChecked += 1;
    sectionsChecked += sections.length;
    const storyOpen = served.match(/<section data-asoldi-key="story-1"[^>]*>/)[0];
    assert.equal(storyOpen, '<section data-asoldi-key="story-1" data-asoldi-hidden="1" hidden>');
    assert.equal(served.includes(USER_HIDDEN_OPEN), true);
    assert.equal(served.includes(EXPORT_HIDDEN_OPEN), true);
    const story = document.querySelector('[data-asoldi-key="story-1"]');
    const notes = document.querySelector('[data-asoldi-key="notes-1"]');
    const stats = document.querySelector('[data-asoldi-key="stats-1"]');
    for (const el of [story, notes, stats]) {
      assert.equal(el.getAttribute(HIDDEN_ATTR), '1');
      assert.equal(el.hasAttribute('hidden'), true);
    }
    assert.equal(story.hasAttribute(REASON_ATTR), false);
    assert.equal(notes.hasAttribute(REASON_ATTR), false);
    assert.equal(stats.getAttribute(REASON_ATTR), 'no-evidence');
    // Negative control: the export marker still has a reason, so the two kinds stay distinct.
    assert.equal(stats.hasAttribute(REASON_ATTR), true);
    assert.notEqual(notes.hasAttribute(REASON_ATTR), stats.hasAttribute(REASON_ATTR));
    assert.equal(document.querySelector(`[data-asoldi-key="${item.leadKey}"]`).hasAttribute('hidden'), false);
    assert.equal(hiddenSections(document).length, 3);
  }
  assert.ok(pagesChecked > 0);
  assert.ok(sectionsChecked > 0);
  assert.equal(pagesChecked, 2);
  assert.equal(sectionsChecked, 8);
});

test('markup with the hidden section removed hydrates with no hidden section', () => {
  const removed = samplePages({ exportHidden: false, spareHidden: true });
  const marked = samplePages().filter((item) => item.route === '/');
  let pagesChecked = 0;
  let sectionsChecked = 0;
  for (const item of removed) {
    const patches = textPatch(item.route, `${item.leadKey}/body/1`, item.nextText);
    let served = '';
    let document = null;
    assert.doesNotThrow(() => {
      served = serve(item.html, patches, item.route);
      document = bootHydrator(item.html, patches);
    });
    const sections = keyedSections(document);
    pagesChecked += 1;
    sectionsChecked += sections.length;
    assert.ok(sections.length > 0);
    assert.equal(hiddenSections(document).length, 0);
    assert.equal(served.includes(`${HIDDEN_ATTR}=`), false);
    assert.equal(served.includes(EXPORT_HIDDEN_OPEN), false);
    assert.equal(document.querySelector(`[data-asoldi-text="${item.leadKey}/body/1"]`).textContent, item.nextText);
    assert.equal(document.querySelector('[data-asoldi-key="story-1"]').hasAttribute('hidden'), false);
    // Negative control: a hidden element that is not a section is still hidden, and is not counted.
    if (item.route === '/') assert.notEqual(document.querySelector('p[hidden]'), null);
  }
  // A page that still has the marker must count, so a counter stuck at 0 cannot pass.
  for (const item of marked) {
    const document = bootHydrator(item.html, textPatch(item.route, `${item.leadKey}/body/1`, item.nextText));
    pagesChecked += 1;
    sectionsChecked += keyedSections(document).length;
    assert.equal(hiddenSections(document).length, 1);
    assert.equal(hiddenSections(document)[0].getAttribute('data-asoldi-key'), 'stats-1');
  }
  assert.ok(pagesChecked > 0);
  assert.ok(sectionsChecked > 0);
  assert.equal(pagesChecked, 3);
  assert.equal(sectionsChecked, 7);
});
