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
    facebook: ['https://facebook.com/eksempelverksted', 'https://www.facebook.com/eksempelverksted', 'https://m.facebook.com/eksempelverksted', 'https://fb.com/eksempelverksted', 'https://www.fb.me/eksempelverksted'],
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
  ]) {
    assert.equal(validateSocial({ facebook: bad }).errors.facebook, 'url', bad);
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
