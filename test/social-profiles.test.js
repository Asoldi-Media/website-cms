import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { indexHtml } from '../server/html-splice.js';
import { fillPage, makeContext } from '../server/ssr-fill.js';
import { createDashboard } from '../server/dashboard.js';
import { normalizeShopSettings } from '../server/shop/settings.js';
import { createShopDb } from '../server/shop/db.js';
import { featureRegistry } from '../server/features.js';
import { createSettingsSpec, createSiteSettings, registerBuiltInSections } from '../server/settings-spec.js';
import { createGeneralSettings } from '../server/settings-store.js';
import { createSocialSettings, fillSocialSlots, siteProfile, validateSocial } from '../server/social-profiles.js';
import { api, withShop } from './_shop-harness.js';

const quiet = { warn() {}, log() {}, error() {} };
const FOOTER = `<footer>
  <a data-cms-slot="social.link" data-cms-social="facebook" href="#" target="_blank">F</a>
  <a data-cms-slot="social.link" data-cms-social="instagram" href="#" target="_self">I</a>
  <a data-cms-slot="social.link" data-cms-social="linkedin" href="#">L</a>
  <a data-cms-slot="social.link" data-cms-social="x" href="#" target="_blank">X</a>
</footer>`;
const PROFILES = {
  facebook: 'https://facebook.com/eksempelverksted',
  instagram: 'https://www.instagram.com/eksempelverksted',
};

function icon(html, net) {
  return indexHtml(html).elements.find((el) => el.attribs['data-cms-social'] === net);
}

function tempData() {
  return mkdtempSync(path.join(tmpdir(), 'asoldi-social-'));
}

function setup(root) {
  const spec = createSettingsSpec({ dataPath: root, registry: featureRegistry(), log: quiet });
  const siteSettings = createSiteSettings(root);
  registerBuiltInSections(spec, { shopDb: createShopDb(root), siteSettings });
  const social = createSocialSettings({ siteSettings, settingsSpec: spec });
  return { spec, siteSettings, social };
}

test('social.link filler shows the two configured icons and hides the two empty ones', () => {
  const html = fillSocialSlots(FOOTER, PROFILES);
  const facebook = icon(html, 'facebook');
  const instagram = icon(html, 'instagram');
  const linkedin = icon(html, 'linkedin');
  const x = icon(html, 'x');
  assert.equal(facebook.attribs.href, PROFILES.facebook);
  assert.equal(facebook.attribs.rel, 'noopener noreferrer');
  assert.equal(facebook.attribs.target, '_blank');
  assert.equal('hidden' in facebook.attribs, false);
  assert.equal(instagram.attribs.href, PROFILES.instagram);
  assert.equal(instagram.attribs.rel, 'noopener noreferrer');
  assert.equal(instagram.attribs.target, '_self', 'target is left as the template wrote it');
  assert.equal('hidden' in linkedin.attribs, true);
  assert.equal('hidden' in x.attribs, true);
  assert.equal(html.includes('>L<'), false);
  assert.equal(html.includes('>X<'), false);
  const ctx = { ...makeContext({ site: { language: 'nb' } }), social: PROFILES };
  const page = fillPage(`<!doctype html><html><body>${FOOTER}</body></html>`, { ctx }).html;
  assert.equal(icon(page, 'facebook').attribs.href, PROFILES.facebook);
  assert.equal('hidden' in icon(page, 'x').attribs, true);
});

test('social profile validation: each network host, and the rejected forms', () => {
  const ok = {
    facebook: ['https://facebook.com/eksempelverksted', 'https://www.facebook.com/eksempelverksted', 'https://m.facebook.com/eksempelverksted', 'https://fb.com/eksempelverksted', 'https://www.fb.me/eksempelverksted', 'https://facebook.com:443/eksempelverksted'],
    instagram: ['https://instagram.com/eksempelverksted', 'https://www.instagram.com/eksempelverksted'],
    linkedin: ['https://www.linkedin.com/in/eksempel', 'https://no.linkedin.com/company/eksempel'],
    tiktok: ['https://www.tiktok.com/@eksempelverksted'],
    youtube: ['https://www.youtube.com/@eksempelverksted', 'https://youtu.be/abc123', 'https://music.youtube.com/watch?v=abc123'],
    x: ['https://x.com/eksempelverksted', 'https://twitter.com/eksempelverksted', 'https://mobile.twitter.com/eksempelverksted'],
  };
  for (const [net, urls] of Object.entries(ok)) {
    for (const url of urls) {
      const checked = validateSocial({ [net]: url });
      assert.equal(checked.ok, true, url);
      assert.equal(checked.values[net], url);
    }
  }
  const base = 'https://facebook.com/';
  const atLimit = base + 'a'.repeat(300 - base.length);
  assert.equal(validateSocial({ facebook: atLimit }).ok, true);
  assert.equal(validateSocial({ facebook: `${atLimit}a` }).errors.facebook, 'url', 'over 300 characters');
  for (const bad of [
    'javascript:alert(1)',
    'javascript:https://facebook.com/eksempelverksted',
    'http://facebook.com/eksempelverksted',
    'http://www.instagram.com/eksempelverksted',
    'data:text/html,hi',
    ['https://user:pass', 'facebook.com/eksempelverksted'].join(String.fromCharCode(64)),
    'https://instagram.com/eksempelverksted',
    'https://facebook.com.evil.example/eksempelverksted',
    'https://notfacebook.com/eksempelverksted',
    'https://facebook.com/a\nb',
    'https:/facebook.com/x',
    'https:facebook.com/x',
    'https:/\\facebook.com/x',
    'https://facebook.com:8443/x',
    'https://facebook.com/a\\b',
    'https://example.invalid/fb',
  ]) {
    assert.equal(validateSocial({ facebook: bad }).errors.facebook, 'url', bad);
  }
  const redirectors = {
    facebook: ['https://l.facebook.com/x', 'https://lm.facebook.com/x', 'https://l.fb.com/x', 'https://lm.fb.me/x', 'https://www.lm.facebook.com/x'],
    instagram: ['https://l.instagram.com/x', 'https://lm.instagram.com/x'],
    linkedin: ['https://l.linkedin.com/in/x', 'https://lm.linkedin.com/in/x'],
    tiktok: ['https://l.tiktok.com/@x', 'https://lm.tiktok.com/@x'],
    youtube: ['https://l.youtube.com/@x', 'https://lm.youtu.be/x'],
    x: ['https://l.x.com/x', 'https://lm.twitter.com/x'],
  };
  for (const [net, urls] of Object.entries(redirectors)) {
    for (const url of urls)
      assert.equal(validateSocial({ [net]: url }).errors[net], 'url', url);
  }
  assert.equal(validateSocial({ youtube: 'https://vimeo.com/eksempel' }).errors.youtube, 'url');
  assert.equal(validateSocial({ x: 'https://facebook.com/eksempelverksted' }).errors.x, 'url');
  assert.equal(validateSocial({ linkedin: 'https://tiktok.com/@eksempel' }).errors.linkedin, 'url');
  assert.equal(validateSocial({ facebook: 12 }).errors.facebook, 'text');
  assert.equal(validateSocial({ facebook: '' }).ok, true);
  assert.equal(validateSocial({ facebook: '   ' }).values.facebook, '');
});

test('an owner edit is not overwritten by a later spec, and one saved address completes the checklist', async () => {
  const root = tempData();
  try {
    const { spec, siteSettings, social } = setup(root);
    const dash = () => createDashboard({
      dataPath: root,
      sources: { social: () => social.published(), shopSettings: () => normalizeShopSettings({}), readyProviders: async () => [] },
    });
    const before = await dash().build({ effective: () => true });
    assert.equal(before.checklist.find((item) => item.id === 'socialProfiles').done, false);
    const seeded = spec.applySpec({ rev: 1, sections: { social: { instagram: 'https://instagram.com/seeded' } } }, { source: 'hub' });
    assert.ok(seeded.stored.includes('social') || seeded.applied.includes('social'));
    assert.equal(siteSettings.read().social.instagram, 'https://instagram.com/seeded');
    assert.equal((await dash().build({ effective: () => true })).checklist.find((item) => item.id === 'socialProfiles').done, true);
    const current = social.read();
    const saved = social.write({ instagram: 'https://instagram.com/ownerpage' }, current.rev);
    assert.equal(saved.status, 200);
    assert.ok(spec.readState().editedAt.social);
    const again = spec.applySpec({
      rev: 2,
      sections: { social: { instagram: 'https://instagram.com/replaced', facebook: 'https://facebook.com/eksempelverksted' } },
    }, { source: 'hub' });
    assert.ok(again.conflicts.includes('social'));
    assert.equal(siteSettings.read().social.instagram, 'https://instagram.com/ownerpage');
    assert.equal(siteSettings.read().social.facebook, undefined);
    const cleared = social.write({ facebook: '', instagram: 'https://instagram.com/ownerpage' }, social.read().rev);
    assert.equal(cleared.status, 200);
    assert.equal(cleared.body.values.facebook, '');
    assert.equal(siteSettings.read().social.facebook, undefined);
    assert.equal(siteSettings.read().social.instagram, 'https://instagram.com/ownerpage');
  }
  finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('site profile keeps only the public name, contact and profile links', () => {
  const body = siteProfile({
    config: { name: 'Eksempel Verksted', domain: 'verksted.example', apiToken: 'secret-token-value', features: { users: true }, clientAdmin: { email: 'hidden-owner@example.invalid' } },
    contact: { email: 'hei@example.invalid', phone: '+4700000099', adminAccent: '#112233', siteName: 'Hemmelig navn' },
    social: { facebook: 'https://facebook.com/eksempelverksted', instagram: '', token: 'secret-token-value' },
  });
  assert.deepEqual(Object.keys(body).sort(), ['contact', 'name', 'social']);
  assert.equal(body.name, 'Eksempel Verksted');
  assert.deepEqual(body.contact, { email: 'hei@example.invalid', phone: '+4700000099' });
  assert.deepEqual(body.social, { facebook: 'https://facebook.com/eksempelverksted' });
  const raw = JSON.stringify(body);
  for (const secret of ['secret-token-value', 'hidden-owner@example.invalid', '#112233', 'Hemmelig navn', 'verksted.example']) {
    assert.equal(raw.includes(secret), false, secret);
  }
});

test('GET /api/cms/site-profile is public and the general page saves profiles without leaking settings', async () => {
  await withShop(async ({ base, admin, hub }) => {
    hub.siteConfig = {
      name: 'Eksempel Verksted',
      domain: 'verksted.example',
      apiToken: 'secret-token-value',
      clientAdmin: { email: 'hidden-owner@example.invalid', phone: '+4700000088' },
      features: { users: true, ecommerce: true },
      pendingSettings: { rev: 1, sections: { social: { instagram: 'https://instagram.com/seeded' } } },
    };
    assert.equal((await fetch(`${base}/config`)).status, 200);
    const first = await api(base, admin, 'GET', '/admin/settings/general');
    assert.equal(first.status, 200);
    assert.equal(first.data.social.instagram, 'https://instagram.com/seeded');
    const dashBefore = await api(base, admin, 'GET', '/admin/dashboard');
    assert.equal(dashBefore.data.checklist.find((item) => item.id === 'socialProfiles').done, true, 'the seeded address counts');
    const saved = await api(base, admin, 'PUT', '/admin/settings/general', {
      rev: first.data.rev,
      socialRev: first.data.socialRev,
      values: { siteName: 'Hemmelig navn', contactEmail: 'hei@example.invalid', phone: '+4700000099', adminAccent: '#112233' },
      social: { instagram: 'https://instagram.com/ownerpage', facebook: 'https://facebook.com/eksempelverksted' },
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.data.social.instagram, 'https://instagram.com/ownerpage');
    const rejected = await api(base, admin, 'PUT', '/admin/settings/general', {
      rev: saved.data.rev,
      socialRev: saved.data.socialRev,
      values: { siteName: 'Hemmelig navn' },
      social: { facebook: 'javascript:alert(1)' },
    });
    assert.equal(rejected.status, 400);
    assert.equal(rejected.data.errors.facebook, 'url');
    assert.equal((await api(base, admin, 'GET', '/admin/settings/general')).data.social.facebook, 'https://facebook.com/eksempelverksted', 'a rejected save changes nothing');
    hub.siteConfig = {
      ...hub.siteConfig,
      pendingSettings: { rev: 2, sections: { social: { instagram: 'https://instagram.com/replaced', youtube: 'https://youtu.be/abc123' } } },
    };
    assert.equal((await fetch(`${base}/config`)).status, 200);
    const afterSpec = await api(base, admin, 'GET', '/admin/settings/general');
    assert.equal(afterSpec.data.social.instagram, 'https://instagram.com/ownerpage');
    assert.equal(afterSpec.data.social.youtube, '');
    assert.equal(afterSpec.data.social.facebook, 'https://facebook.com/eksempelverksted');
    const profile = await fetch(`${base}/site-profile`);
    assert.equal(profile.status, 200);
    assert.match(profile.headers.get('cache-control') || '', /public/);
    const body = await profile.json();
    assert.deepEqual(Object.keys(body).sort(), ['contact', 'name', 'social']);
    assert.equal(body.name, 'Eksempel Verksted');
    assert.deepEqual(body.contact, { email: 'hei@example.invalid', phone: '+4700000099' });
    assert.deepEqual(body.social, {
      facebook: 'https://facebook.com/eksempelverksted',
      instagram: 'https://instagram.com/ownerpage',
    });
    const raw = JSON.stringify(body);
    for (const secret of ['secret-token-value', 'hidden-owner@example.invalid', 'Hemmelig navn', '#112233', '+4700000088', 'verksted.example']) {
      assert.equal(raw.includes(secret), false, secret);
    }
    const cleared = await api(base, admin, 'PUT', '/admin/settings/general', {
      rev: afterSpec.data.rev,
      socialRev: afterSpec.data.socialRev,
      values: { siteName: 'Hemmelig navn' },
      social: { facebook: '' },
    });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.data.social.facebook, '');
    assert.equal((await (await fetch(`${base}/site-profile`)).json()).social.facebook, undefined);
  }, {
    siteConfig: { name: 'Eksempel Verksted', features: { users: true, ecommerce: true } },
  });
});

test('object property names used as a network are hidden and never become the href', () => {
  const html = `<p>
    <a data-cms-slot="social.link" data-cms-social="constructor" href="#">C</a>
    <a data-cms-slot="social.link" data-cms-social="toString" href="#">T</a>
    <a data-cms-slot="social.link" data-cms-social="__proto__" href="#">P</a>
    <a data-cms-slot="social.link" data-cms-social="facebook" href="#">F</a>
  </p>`;
  const filled = fillSocialSlots(html, PROFILES);
  for (const net of ['constructor', 'toString', '__proto__']) {
    const el = icon(filled, net);
    assert.equal('hidden' in el.attribs, true, net);
    assert.equal(el.attribs.href, '#', net);
  }
  assert.equal(filled.includes('>C<'), false);
  assert.equal(filled.includes('>T<'), false);
  assert.equal(filled.includes('>P<'), false);
  assert.equal(filled.includes('function'), false);
  assert.equal(filled.includes('[object Object]'), false);
  assert.equal(icon(filled, 'facebook').attribs.href, PROFILES.facebook);
  const inherited = Object.create({ facebook: 'https://facebook.com/arvet' });
  inherited.instagram = 'https://instagram.com/ekte';
  const checked = validateSocial(inherited);
  assert.equal(checked.ok, true);
  assert.equal(Object.hasOwn(checked.values, 'facebook'), false);
  assert.equal(checked.values.instagram, 'https://instagram.com/ekte');
  assert.deepEqual(siteProfile({ config: { name: 'Eksempel' }, social: inherited }).social, { instagram: 'https://instagram.com/ekte' });
});

test('a stored address that fails the rules does not block a phone save and is not published', () => {
  const prefix = 'https://facebook.com/';
  const longUrl = `${prefix}${'a'.repeat(420 - prefix.length)}`;
  assert.ok(longUrl.length >= 301 && longUrl.length <= 500);
  for (const url of ['https://example.invalid/fb', longUrl]) {
    const root = tempData();
    try {
      const { spec, siteSettings, social } = setup(root);
      const general = createGeneralSettings({ siteSettings, settingsSpec: spec });
      const seeded = spec.applySpec({ rev: 1, sections: { social: { facebook: url } } }, { source: 'hub' });
      assert.ok(seeded.stored.includes('social'), url);
      assert.equal(siteSettings.read().social.facebook, url);
      const loaded = social.read();
      const phone = general.write({ phone: '+4700000011' }, general.read().rev);
      assert.equal(phone.status, 200, url);
      assert.equal(phone.body.values.phone, '+4700000011');
      const posted = social.write(loaded.values, loaded.rev);
      assert.equal(posted.status, 200, url);
      assert.equal(social.published().facebook, undefined, url);
      assert.equal(loaded.values.facebook, '', url);
      siteSettings.write('social', { facebook: url });
      const partial = social.write({ instagram: 'https://instagram.com/annet' }, social.read().rev);
      assert.equal(partial.status, 200, url);
      assert.equal(siteSettings.read().social.facebook, url, 'a network the request did not touch stays stored');
      assert.equal(social.published().facebook, undefined, url);
      assert.equal(partial.body.values.facebook, '', url);
    }
    finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test('the general page blanks a seeded bad profile and a phone save leaves it unpublished', async () => {
  await withShop(async ({ base, admin, hub }) => {
    hub.siteConfig = {
      name: 'Eksempel Verksted',
      features: { users: true },
      pendingSettings: { rev: 1, sections: { social: { facebook: 'https://example.invalid/fb' } } },
    };
    assert.equal((await fetch(`${base}/config`)).status, 200);
    const first = await api(base, admin, 'GET', '/admin/settings/general');
    assert.equal(first.status, 200);
    const saved = await api(base, admin, 'PUT', '/admin/settings/general', {
      rev: first.data.rev,
      socialRev: first.data.socialRev,
      values: { phone: '+4700000011' },
      social: first.data.social,
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.data.values.phone, '+4700000011');
    assert.equal(first.data.social.facebook, '');
    assert.equal(saved.data.social.facebook, '');
    const profile = await (await fetch(`${base}/site-profile`)).json();
    assert.equal(profile.contact.phone, '+4700000011');
    assert.equal(profile.social.facebook, undefined);
  }, {
    siteConfig: { name: 'Eksempel Verksted', features: { users: true } },
  });
});

test('the general page says the contact e-mail and phone are published', () => {
  const nb = JSON.parse(readFileSync(new URL('../client/panels/settings/nb.json', import.meta.url), 'utf8'));
  const en = JSON.parse(readFileSync(new URL('../client/panels/settings/en.json', import.meta.url), 'utf8'));
  const page = readFileSync(new URL('../client/panels/settings/GeneralPage.jsx', import.meta.url), 'utf8');
  const docs = readFileSync(new URL('../docs/cms-contract.md', import.meta.url), 'utf8');
  assert.match(en['genPage.contactEmailHint'], /published/i);
  assert.match(en['genPage.phoneHint'], /published/i);
  assert.match(en['genPage.socialHint'], /published/i);
  assert.match(en['genPage.socialHint'], /contact e-mail/i);
  assert.match(en['genPage.socialHint'], /phone/i);
  assert.match(nb['genPage.contactEmailHint'], /publiser/i);
  assert.match(nb['genPage.phoneHint'], /publiser/i);
  assert.match(nb['genPage.socialHint'], /publiser/i);
  assert.match(nb['genPage.socialHint'], /e-post/i);
  assert.match(nb['genPage.socialHint'], /telefon/i);
  assert.match(page, /genPage\.contactEmailHint/);
  assert.match(page, /genPage\.phoneHint/);
  assert.match(docs, /contact e-mail and phone are published/i);
});

test('client social strings do not say Coming soon', () => {
  const root = fileURLToPath(new URL('../client/', import.meta.url));
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(js|jsx|json)$/.test(name)) files.push(full);
    }
  };
  walk(root);
  const nb = readFileSync(new URL('../client/panels/settings/nb.json', import.meta.url), 'utf8');
  const en = readFileSync(new URL('../client/panels/settings/en.json', import.meta.url), 'utf8');
  const page = readFileSync(new URL('../client/panels/settings/GeneralPage.jsx', import.meta.url), 'utf8');
  assert.match(nb, /Sosiale profiler/);
  assert.match(en, /Social profiles/);
  assert.match(page, /genPage\.social/);
  const soon = /Coming soon|Kommer snart/i;
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    if (file.endsWith('.json')) {
      const data = JSON.parse(text);
      for (const [key, value] of Object.entries(data)) {
        if (!/social/i.test(key)) continue;
        assert.equal(soon.test(typeof value === 'string' ? value : JSON.stringify(value)), false, `${file} ${key}`);
      }
      continue;
    }
    for (const line of text.split('\n')) {
      if (!/social/i.test(line)) continue;
      assert.equal(soon.test(line), false, `${file}: ${line.trim()}`);
    }
  }
});
