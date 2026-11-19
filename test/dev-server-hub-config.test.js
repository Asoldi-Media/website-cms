import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { devHubConfigPath, startDevHub, startDevServer } from '../dev-server.mjs';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'dev-hub');

test('CMS_DEV_HUB_CONFIG is optional and refused in production', () => {
  assert.equal(devHubConfigPath({}), null);
  assert.equal(devHubConfigPath({ CMS_DEV_HUB_CONFIG: '  ' }), null);
  assert.equal(devHubConfigPath({ CMS_DEV_HUB_CONFIG: 'test/fixtures/dev-hub/shop.json' }), path.resolve('test/fixtures/dev-hub/shop.json'));
  assert.throws(() => devHubConfigPath({ CMS_DEV_HUB_CONFIG: 'x.json', NODE_ENV: 'production' }), /local development only/);
});

test('the dev hub answers site-config from the file (read on every request) and nothing else', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'cms-dev-hub-'));
  const file = path.join(dir, 'hub.json');
  copyFileSync(path.join(FIXTURES, 'shop.json'), file);
  const hub = await startDevHub(file);
  try {
    assert.match(hub.url, /^http:\/\/127\.0\.0\.1:\d+$/);
    const first = await (await fetch(`${hub.url}/api/hub/site-config?site_key=local-dev`)).json();
    assert.equal(first.name, 'Prøvebutikken');
    writeFileSync(file, JSON.stringify({ name: 'Endret', features: {} }));
    assert.equal((await (await fetch(`${hub.url}/api/hub/site-config`)).json()).name, 'Endret');
    const sso = await fetch(`${hub.url}/api/cms/sso/redeem`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"token":"x"}' });
    assert.equal(sso.status, 404, 'the dev hub never confirms a sign-in link');
    assert.equal((await fetch(`${hub.url}/api/hub/shop/stripe/connect`, { method: 'POST' })).status, 404);
    writeFileSync(file, '{ not json');
    assert.equal((await fetch(`${hub.url}/api/hub/site-config`)).status, 500);
  }
  finally {
    await hub.close();
    rmSync(dir, { recursive: true, force: true });
  }
  await assert.rejects(() => startDevHub(path.join(dir, 'missing.json')));
});

async function withDevServer(preset, fn) {
  const data = mkdtempSync(path.join(tmpdir(), 'cms-dev-data-'));
  const env = { CMS_DEV_HUB_CONFIG: path.join(FIXTURES, preset), CMS_DATA_PATH: data, PORT: '0', HOST: '127.0.0.1' };
  const server = await startDevServer(env);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn(base, env);
  }
  finally {
    await new Promise((r) => server.close(r));
    rmSync(data, { recursive: true, force: true });
  }
}

test('dev-server.mjs with CMS_DEV_HUB_CONFIG serves the preset as the site config', async () => {
  await withDevServer('shop.json', async (base, env) => {
    const config = await (await fetch(`${base}/api/cms/config`)).json();
    assert.equal(config.name, 'Prøvebutikken');
    assert.equal(config.features.ecommerce, true);
    assert.equal(config.features.socialSync, false);
    assert.equal(config.ecommerceCatalogType, 'normal');
    assert.equal(env.CMS_LOCAL_OPEN, '1', 'the admin still opens without a password on this machine');
    assert.equal(env.CMS_DEV_ECOMMERCE, undefined, 'the preset decides the modules, not the dev defaults');
    // A sign-in link is checked with the dev hub, which refuses it.
    const sso = await fetch(`${base}/api/cms/admin/sso?token=${randomBytes(32).toString('base64url')}`);
    assert.equal(sso.status, 401);
  });
});

test('negative control: a preset without the shop gives a site without the shop', async () => {
  await withDevServer('site.json', async (base) => {
    const config = await (await fetch(`${base}/api/cms/config`)).json();
    assert.equal(config.name, 'Prøvesiden');
    assert.equal(config.features.ecommerce, false);
    assert.equal(config.features.blog, false);
    assert.equal((await fetch(`${base}/api/cms/catalog`)).status, 404);
  });
});
