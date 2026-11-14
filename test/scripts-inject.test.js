// Script slots and the consent banner. A page with nothing configured stays byte-identical.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseHTML } from 'linkedom';
import { contentRuntimeScript } from '../server/content-runtime.js';
import { consentRuntimeScript } from '../server/integrations/consent-runtime.js';
import { countThirdParty, createIntegrationSettings, injectIntegrations, integrationView, resetIntegrationsProvider, setIntegrationsProvider } from '../server/integrations/scripts.js';
import { injectSiteRuntimes } from '../server/site-hydrator.js';
import { createSiteSettings } from '../server/settings-spec.js';

const PAGE = '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Example</title></head><body><p>Hello</p></body></html>';

const ACTIVE = {
  sections: {
    integrations: {
      ga4MeasurementId: 'G-TEST1234',
      metaPixelId: '1234567890',
      scripts: [
        { id: 'need', placement: 'head', category: 'necessary', code: 'window.__need=1', active: true },
        { id: 'mark', placement: 'body-end', category: 'marketing', code: 'window.__mark=1', active: true },
      ],
      consent: { enabled: 'auto', version: 1, privacyUrl: 'https://example.com/privacy' },
    },
  },
};

function runBanner(html, { search = '' } = {}) {
  const { window, document } = parseHTML(html);
  for (const key of ['__cmsConsentRuntime', '__cmsGtag', '__cmsFbq', '__cmsCommerce', 'dataLayer', 'gtag', 'fbq']) delete window[key];
  const posts = [];
  const fetchStub = (url, init) => {
    posts.push({ url, body: init?.body || '' });
    return Promise.resolve({ ok: true, json: async () => ({ ok: true }) });
  };
  new Function('window', 'document', 'location', 'fetch', consentRuntimeScript())(
    window, document, { pathname: '/', search, href: `http://127.0.0.1/${search}` }, fetchStub,
  );
  return { window, document, posts };
}

test('an unconfigured page is unchanged, and a planted third-party tag is counted', () => {
  const view = integrationView({ sections: {} });
  assert.equal(view.active, false);
  assert.equal(injectIntegrations(PAGE, { view }), PAGE);
  assert.equal(injectSiteRuntimes(PAGE).includes('consent-runtime.js'), false);
  const planted = PAGE.replace('</head>', '<script src="https://www.googletagmanager.com/gtag/js?id=G-PLANTED"></script><img src="https://www.google-analytics.com/g/collect" alt=""><script src="https://connect.facebook.net/en_US/fbevents.js"></script></head>');
  assert.deepEqual(countThirdParty(planted), { gtag: 1, ga: 1, fb: 1 });
  assert.deepEqual(countThirdParty(PAGE), { gtag: 0, ga: 0, fb: 0 });
});

test('configured HTML holds the runtime and no third-party address, and a second inject adds nothing', () => {
  const view = integrationView(ACTIVE);
  assert.equal(view.ga4, 'G-TEST1234');
  assert.equal(view.banner, true);
  const once = injectIntegrations(PAGE, { view });
  const twice = injectIntegrations(once, { view });
  assert.equal(twice, once);
  assert.match(once, /src="\/api\/cms\/consent-runtime\.js/);
  assert.match(once, /type="text\/plain"[^>]*data-cms-consent="marketing"/);
  assert.match(once, /data-cms-consent="necessary"/);
  assert.deepEqual(countThirdParty(once), { gtag: 0, ga: 0, fb: 0 });
  assert.equal(once.includes('googletagmanager.com'), false);
  assert.equal(once.includes('connect.facebook.net'), false);
  assert.equal(injectIntegrations(PAGE, { editor: true, view }), PAGE);
  setIntegrationsProvider(() => view);
  try {
    const first = injectSiteRuntimes(PAGE);
    assert.equal(injectSiteRuntimes(first), first);
    assert.match(first, /consent-runtime\.js/);
    assert.equal(injectSiteRuntimes(PAGE, { editor: true }).includes('consent-runtime.js'), false);
  } finally {
    resetIntegrationsProvider();
  }
});

test('GA4, the pixel and a marketing script are dropped until a privacy URL exists', () => {
  const hidden = integrationView({
    sections: {
      integrations: {
        ga4MeasurementId: 'G-TEST1234',
        metaPixelId: '1234567890',
        scripts: [
          { id: 'mark', category: 'marketing', code: 'bad()', active: true },
          { id: 'need', category: 'necessary', code: 'ok()', active: true },
        ],
      },
    },
  });
  assert.equal(hidden.ga4, '');
  assert.equal(hidden.meta, '');
  assert.equal(hidden.scripts.some((script) => script.category === 'marketing'), false);
  assert.equal(hidden.scripts.some((script) => script.category === 'necessary'), true);
  assert.equal(hidden.banner, false);
  const off = integrationView({
    sections: { integrations: { ga4MeasurementId: 'G-TEST1234', consent: { enabled: 'off', privacyUrl: 'https://example.com/privacy' } } },
  });
  assert.equal(off.active, false);
  assert.equal(injectIntegrations(PAGE, { view: off }), PAGE);
});

test('saving GA4 without a privacy URL is refused, and a stale revision is refused', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cms-integrations-'));
  try {
    const api = createIntegrationSettings({ siteSettings: createSiteSettings(dir) });
    const first = api.integrations.read();
    const denied = api.integrations.write({ ga4MeasurementId: 'G-TEST1234', metaPixelId: '', scripts: [] }, first.rev);
    assert.equal(denied.status, 400);
    assert.equal(denied.body.errors.privacyUrl, 'privacyUrl');
    assert.equal(api.integrations.read().values.ga4MeasurementId, '');
    const consent = api.consent.read();
    const savedConsent = api.consent.write({ ...consent.values, privacyUrl: 'https://example.com/privacy' }, consent.rev);
    assert.equal(savedConsent.status, 200);
    const open = api.integrations.read();
    const saved = api.integrations.write({ ...open.values, ga4MeasurementId: 'G-TEST1234' }, open.rev);
    assert.equal(saved.status, 200);
    assert.equal(saved.body.values.ga4MeasurementId, 'G-TEST1234');
    const stale = api.integrations.write({ ...open.values, ga4MeasurementId: 'G-TEST9999' }, open.rev);
    assert.equal(stale.status, 409);
    assert.equal(api.integrations.read().values.ga4MeasurementId, 'G-TEST1234');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the banner has three equal buttons, no pre-ticked category, and Escape chooses necessary only', async () => {
  const html = injectIntegrations(PAGE, { view: integrationView(ACTIVE) });
  const { document, posts } = runBanner(html);
  const labels = ['Godta alle', 'Kun nødvendige', 'Innstillinger'];
  const buttons = labels.map((label) => [...document.querySelectorAll('button')].find((button) => button.textContent === label));
  assert.equal(buttons.filter(Boolean).length, 3);
  assert.equal(buttons[0].className, buttons[1].className);
  assert.equal(buttons[1].className, buttons[2].className);
  const boxes = [...document.querySelectorAll('input[type="checkbox"]')];
  assert.ok(boxes.some((box) => box.disabled && box.checked));
  for (const box of boxes) if (!box.disabled) assert.equal(box.checked, false);
  const style = document.querySelector('style')?.textContent || '';
  assert.match(style, /:where\(/);
  assert.equal(style.includes('font-family'), false);
  assert.equal(document.querySelector('script[src*="googletagmanager"]'), null);
  const escape = new document.defaultView.Event('keydown', { bubbles: true, cancelable: true });
  escape.key = 'Escape';
  document.dispatchEvent(escape);
  await new Promise((resolve) => setTimeout(resolve, 30));
  const body = JSON.parse(posts.at(-1).body);
  assert.equal(body.analytics, false);
  assert.equal(body.marketing, false);
  assert.equal(document.querySelector('[data-cms-consent-banner]'), null);
  assert.equal(document.querySelector('script[src*="googletagmanager"]'), null);
});

test('Godta alle is the choice that loads GA4, and a confirmation page queues that order number', async () => {
  const html = injectIntegrations(PAGE, { view: integrationView(ACTIVE) });
  const { document, posts } = runBanner(html);
  const accept = [...document.querySelectorAll('button')].find((button) => button.textContent === 'Godta alle');
  accept.dispatchEvent(new document.defaultView.Event('click', { bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 30));
  const body = JSON.parse(posts.at(-1).body);
  assert.equal(body.analytics, true);
  assert.equal(body.marketing, true);
  assert.ok(document.querySelector('script[src*="googletagmanager.com/gtag/js"]'));
  assert.ok(document.querySelector('script[src*="connect.facebook.net/en_US/fbevents.js"]'));

  const confirmation = '<!doctype html><html data-cms-ssr="1"><body data-cms-page-kind="order-confirmation"><a href="/api/cms/angreskjema?order=1001">form</a><span data-cms-slot="cart.count">0</span></body></html>';
  const { window, document: page } = parseHTML(confirmation);
  delete window.__cmsContentRuntime;
  delete window.__cmsCommerce;
  Object.defineProperty(page, 'cookie', { value: '', configurable: true });
  new Function('window', 'document', 'location', 'fetch', 'Promise', contentRuntimeScript())(
    window, page, { pathname: '/kasse/bekreftelse', search: '' }, async () => ({ ok: true, json: async () => ({}) }), Promise,
  );
  const purchase = (window.__cmsCommerce || []).filter((event) => event.name === 'purchase');
  assert.equal(purchase.length, 1);
  assert.equal(purchase[0].orderNumber, '1001');
  assert.equal(page.querySelector('.cms-discount-notice'), null);

  const invalid = '<!doctype html><html><body><span data-cms-slot="cart.count">0</span></body></html>';
  const noticed = parseHTML(invalid);
  delete noticed.window.__cmsContentRuntime;
  delete noticed.window.__cmsCommerce;
  Object.defineProperty(noticed.document, 'cookie', { value: '', configurable: true });
  new Function('window', 'document', 'location', 'fetch', 'Promise', contentRuntimeScript())(
    noticed.window, noticed.document, { pathname: '/handlekurv', search: '?cms_discount=invalid' }, async () => ({ ok: true, json: async () => ({}) }), Promise,
  );
  assert.equal(noticed.document.querySelector('.cms-discount-notice').textContent, 'This code is not valid.');
});
