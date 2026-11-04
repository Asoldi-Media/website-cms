// dev-server.mjs with CMS_HUB_URL and CMS_SITE_KEY: the dev server is linked to that hub with that
// site key (a local hub in safe mode), the hub's answer is the site config, and the dev defaults
// that switch every module on are not applied.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { startDevServer } from '../dev-server.mjs';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'dev-hub');

test('CMS_HUB_URL and CMS_SITE_KEY link the dev server to a hub on this machine', async () => {
  const seen = [];
  const hub = express();
  hub.get('/api/hub/site-config', (req, res) => {
    seen.push(req.get('x-site-key') || req.query.site_key || '');
    res.json({ name: 'Lokal hub', features: { ecommerce: false, emailMarketing: true } });
  });
  hub.use((_req, res) => res.status(404).json({ message: 'Not found' }));
  const hubServer = await new Promise((resolve) => {
    const s = hub.listen(0, '127.0.0.1', () => resolve(s));
  });
  const data = mkdtempSync(path.join(tmpdir(), 'cms-dev-link-'));
  const env = {
    CMS_HUB_URL: `http://127.0.0.1:${hubServer.address().port}`,
    CMS_SITE_KEY: 'syn-local-site',
    // The hub address wins over a preset file.
    CMS_DEV_HUB_CONFIG: path.join(FIXTURES, 'shop.json'),
    CMS_DATA_PATH: data,
    PORT: '0',
    HOST: '127.0.0.1',
  };
  const server = await startDevServer(env);
  try {
    const config = await (await fetch(`http://127.0.0.1:${server.address().port}/api/cms/config`)).json();
    assert.equal(config.name, 'Lokal hub');
    assert.equal(config.features.ecommerce, false, 'the hub decides the modules');
    assert.ok(seen.length >= 1);
    assert.ok(seen.every((key) => key === 'syn-local-site'), 'the site key from CMS_SITE_KEY');
    assert.equal(env.CMS_DEV_ECOMMERCE, undefined, 'no dev defaults with a hub');
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
    await new Promise((r) => hubServer.close(r));
    rmSync(data, { recursive: true, force: true });
  }
});
