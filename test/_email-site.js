/**
 * A site on a temp data folder with the fake hub, for the tests of the email state, the checkout
 * consent and the templates. Modes:
 *  - 'engine': the hub's email block is on and this CMS holds the committed key;
 *  - 'local':  CMS_LOCAL_OPEN=1 (mail goes to the local outbox), with the fake hub for payments;
 *  - 'legacy': the hub says email is off (the old behaviour);
 *  - 'unknown': the hub has not answered with an email block.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import { SITE_KEY, emailBlock, fakeHub, listen, login } from './_shop-harness.js';
import createCmsRoutes from '../server/routes.js';
import { emailKeyPath } from '../server/email/key.js';
import { hubTarget } from '../server/hub-credential.js';
import { cmsSecretsDir } from '../server/secret.js';

export const KEY = 'K'.repeat(43);

export async function withEmailSite(fn, { mode = 'engine', siteSeed, seedData = null, emailBlockOver = {}, hubSetup = null } = {}) {
  process.env.CMS_DEV_ECOMMERCE = '1';
  const previousOpen = process.env.CMS_LOCAL_OPEN;
  const previousClock = process.env.CMS_EMAIL_TEST_CLOCK;
  if (mode === 'local') process.env.CMS_LOCAL_OPEN = '1';
  else delete process.env.CMS_LOCAL_OPEN;
  const hub = fakeHub();
  if (mode === 'local' || mode === 'unknown') hub.state.siteConfig = { name: 'Testbutikk', features: { ecommerce: true, emailMarketing: true } };
  if (mode === 'engine') hub.state.siteConfig = { name: 'Testbutikk', features: { ecommerce: true, emailMarketing: true }, email: emailBlock(emailBlockOver) };
  else if (mode === 'legacy') hub.state.siteConfig = { name: 'Testbutikk', features: { ecommerce: true, emailMarketing: true }, email: emailBlock({ enabled: false }) };
  hubSetup?.(hub.state);
  const hubServer = await listen(hub.app);
  const hubUrl = `http://127.0.0.1:${hubServer.address().port}`;
  const dataPath = mkdtempSync(path.join(tmpdir(), 'asoldi-email-state-'));
  seedData?.(dataPath);
  if (mode === 'engine') {
    hub.state.email.key = KEY;
    hub.state.email.keyId = 'ek_1';
    hub.state.email.seq = 1;
    mkdirSync(cmsSecretsDir(dataPath), { recursive: true });
    writeFileSync(emailKeyPath(dataPath), JSON.stringify({ version: 1, hubOrigin: hubTarget(hubUrl).origin, committed: { keyId: 'ek_1', key: KEY, committedAt: new Date().toISOString() }, previous: null, pending: null, lastRequestAt: '' }));
  }
  const app = express();
  app.use(express.json());
  const router = createCmsRoutes({ dataPath, hubUrl, siteKey: SITE_KEY, adminSecret: 'test-secret', hubEnroll: false, ...(siteSeed ? { siteSeed } : {}) });
  app.use('/api/cms', router);
  const server = await listen(app);
  const origin = `http://127.0.0.1:${server.address().port}`;
  const base = `${origin}/api/cms`;
  try {
    const admin = await login(base);
    if (mode !== 'unknown') await router.cms.hubConfig.get({ fresh: true });
    await fn({ base, origin, hub: hub.state, email: hub.state.email, dataPath, cms: router.cms, admin });
  } finally {
    await router.cms.emailState.settled().catch(() => {});
    router.cms.scheduler.stop();
    await new Promise((r) => server.close(r));
    await new Promise((r) => hubServer.close(r));
    rmSync(dataPath, { recursive: true, force: true });
    if (previousOpen === undefined) delete process.env.CMS_LOCAL_OPEN;
    else process.env.CMS_LOCAL_OPEN = previousOpen;
    if (previousClock === undefined) delete process.env.CMS_EMAIL_TEST_CLOCK;
    else process.env.CMS_EMAIL_TEST_CLOCK = previousClock;
  }
}

/** A Step 3 seed with a footer newsletter form (e-mail only), a form with a marketing box and a contact form with a privacy box. */
export const SEED = {
  version: 1,
  site: { name: 'Nordlys Handel', language: 'nb', domain: 'example.com' },
  lists: [{ id: 'list-news', name: 'Nyhetsbrev', slug: 'nyhetsbrev' }, { id: 'list-contact', name: 'Henvendelser', slug: 'henvendelser' }],
  forms: [
    {
      id: 'frm_footer',
      label: 'Footer',
      purpose: 'newsletter',
      destination: { type: 'list', listId: 'list-news' },
      fieldMap: { email: 'email' },
      fields: [{ key: 'email', name: 'email', type: 'email', required: true }],
      pages: ['/'],
      reviewed: true,
      notify: true,
      consentEvidence: { label: '', termsLabel: '', formHeading: 'Bli med i klubben', buttonText: 'Meld meg på', route: '/', source: 'page' },
    },
    {
      id: 'frm_box',
      label: 'Nyhetsbrev med boks',
      purpose: 'newsletter',
      destination: { type: 'list', listId: 'list-news' },
      fieldMap: { email: 'email', samtykke: 'marketingAccept' },
      fields: [{ key: 'email', name: 'email', type: 'email', required: true }, { key: 'samtykke', name: 'samtykke', type: 'checkbox' }],
      pages: ['/'],
      reviewed: true,
      consentEvidence: { label: 'Ja, send meg nyhetsbrev', termsLabel: '', formHeading: 'Få nyhetsbrevet', buttonText: 'Send', route: '/', source: 'page' },
    },
    {
      id: 'frm_contact',
      label: 'Kontakt',
      purpose: 'contact',
      destination: { type: 'list', listId: 'list-contact' },
      fieldMap: { navn: 'name', epost: 'email', personvern: 'termsAccept' },
      fields: [{ key: 'navn', name: 'navn', type: 'text' }, { key: 'epost', name: 'epost', type: 'email', required: true }, { key: 'personvern', name: 'personvern', type: 'checkbox', label: 'Jeg godtar personvernerklæringen' }],
      pages: ['/kontakt'],
      reviewed: true,
      consentEvidence: { label: '', termsLabel: 'Jeg godtar personvernerklæringen', formHeading: 'Kontakt oss', buttonText: 'Send', route: '/kontakt', source: 'page' },
    },
  ],
  pages: [{ route: '/', title: 'Hjem', kind: 'home', inNav: true }, { route: '/personvern', title: 'Personvern', kind: 'legal', inNav: false }],
};
