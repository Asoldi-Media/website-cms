// startSite(): the three-line server.js gives the same answers as the template server.js it replaces. Both boot as
// real processes from a site folder inside this package (so '@damianhch/client-cms' resolves to this checkout), for
// CMS_HUB_URL unset, '' and set, with both hub precedences. Every hub is a stand-in on 127.0.0.1; the folder's
// cms.config.json always names one, so no case falls back to the default hub address.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { cmsPackageVersion } from '../server/capabilities.js';
import { readMigrationsLedger, runBootMigrations } from '../server/migrations.js';
import { MIGRATION_OFF_KEYS } from '../server/migrations/2.4.0-dark-defaults.js';
import { DEFAULT_HUB_URL, resolveHubUrl, siteSettings, startSite } from '../server/site.js';
import { listen } from './_cms-boot.js';

const CMS_ROOT = fileURLToPath(new URL('..', import.meta.url));
const FIXTURES = join(CMS_ROOT, 'test', 'fixtures', 'legacy-server');
const SITES_ROOT = join(CMS_ROOT, 'test-results', 'site-start');
const SITE_KEY = 'start-site-key';
const PATHS = ['/', '/about-us', '/api/cms/config', '/admin', '/admin/'];

async function standInHub(name) {
  const app = express();
  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  app.get('/api/hub/site-config', (req, res) => {
    if ((req.get('x-site-key') || req.query.site_key) !== SITE_KEY) return res.status(404).json({ message: 'Site not found' });
    return res.json({ name, domain: 'example.test', features: { blog: true, analytics: false } });
  });
  app.use((_req, res) => res.status(404).json({ ok: false }));
  const server = await listen(app);
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function makeSite(serverFile, fileHubUrl) {
  mkdirSync(SITES_ROOT, { recursive: true });
  const dir = mkdtempSync(join(SITES_ROOT, 'site-'));
  copyFileSync(join(FIXTURES, serverFile), join(dir, 'server.js'));
  mkdirSync(join(dir, 'public'));
  writeFileSync(join(dir, 'public', 'index.html'), '<!doctype html><html><head><title>Home</title></head><body><h1>Home</h1><form data-cms-form="contact"><input name="email"></form></body></html>');
  writeFileSync(join(dir, 'public', 'about-us.html'), '<!doctype html><html><head><title>About</title></head><body><h1>About us</h1></body></html>');
  writeFileSync(join(dir, 'cms.site.json'), `${JSON.stringify({ version: 1, site: { name: 'Example', language: 'nb' }, pages: [{ route: '/', kind: 'home' }, { route: '/about-us', kind: 'about' }] }, null, 2)}\n`);
  writeFileSync(join(dir, 'cms.config.json'), `${JSON.stringify({ hubUrl: fileHubUrl, siteKey: SITE_KEY }, null, 2)}\n`);
  return dir;
}

function childEnv(port, dataPath, hubEnv) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) if (!/^(CMS_|PORT$|NODE_OPTIONS$)/.test(key)) env[key] = value;
  env.PORT = String(port);
  env.CMS_DATA_PATH = dataPath;
  if (hubEnv !== undefined) env.CMS_HUB_URL = hubEnv;
  return env;
}

async function boot(serverFile, { fileHubUrl, hubEnv }) {
  const dir = makeSite(serverFile, fileHubUrl);
  const dataPath = mkdtempSync(join(tmpdir(), 'cms-site-start-data-'));
  const port = await freePort();
  const child = spawn(process.execPath, ['server.js'], { cwd: dir, env: childEnv(port, dataPath, hubEnv), stdio: ['ignore', 'pipe', 'pipe'] });
  children.add(child);
  let exitCode = null;
  const exited = new Promise((resolve) => child.once('exit', (code) => { exitCode = code; children.delete(child); resolve(); }));
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  const stop = async () => {
    if (exitCode === null && child.exitCode === null) {
      child.kill();
      await exited;
    }
    rmSync(dir, { recursive: true, force: true });
    rmSync(dataPath, { recursive: true, force: true });
  };
  try {
    await new Promise((resolve, reject) => {
      // A loaded machine can take a while to boot a CMS; a server that never starts is stopped, never left running.
      const timer = setTimeout(() => reject(new Error(`${serverFile} did not start: ${output}`)), 90000);
      child.stdout.on('data', () => {
        if (/Server listening on/.test(output)) {
          clearTimeout(timer);
          resolve();
        }
      });
      exited.then(() => {
        clearTimeout(timer);
        reject(new Error(`${serverFile} exited with ${exitCode}: ${output}`));
      });
    });
  } catch (error) {
    await stop();
    throw error;
  }
  return { origin: `http://127.0.0.1:${port}`, output: () => output, stop };
}

/** Every server still running; killed when the file ends so a failed case never keeps the test process alive. */
const children = new Set();
test.after(() => {
  for (const child of children) child.kill('SIGKILL');
});

async function answers(origin) {
  const out = {};
  for (const path of PATHS) {
    const res = await fetch(`${origin}${path}`, { redirect: 'manual' });
    out[path] = { status: res.status, type: res.headers.get('content-type'), body: await res.text() };
  }
  return out;
}

test('the startSite shim answers /, /about-us, /api/cms/config and /admin exactly like the template server.js', { timeout: 900000 }, async () => {
  const fileHub = await standInHub('Hub from the file');
  const envHub = await standInHub('Hub from the environment');
  try {
    const cases = [];
    for (const precedence of ['defined', 'truthy']) {
      for (const [label, hubEnv] of [['unset', undefined], ['empty', ''], ['set', envHub.url]]) cases.push({ precedence, label, hubEnv });
    }
    for (const { precedence, label, hubEnv } of cases) {
      const legacy = await boot(`server.${precedence}.js`, { fileHubUrl: fileHub.url, hubEnv });
      let before;
      let legacyHealth;
      try {
        before = await answers(legacy.origin);
        legacyHealth = await (await fetch(`${legacy.origin}/api/cms/health`)).json();
      } finally {
        await legacy.stop();
      }
      const shim = await boot(`shim.${precedence}.js`, { fileHubUrl: fileHub.url, hubEnv });
      let after;
      let health;
      try {
        after = await answers(shim.origin);
        health = await (await fetch(`${shim.origin}/api/cms/health`)).json();
        assert.doesNotMatch(shim.output(), new RegExp(fileHub.url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), 'the boot log never names the hub address');
      } finally {
        await shim.stop();
      }
      const at = `${precedence}, CMS_HUB_URL ${label}`;
      assert.deepEqual(after, before, at);
      for (const path of PATHS) assert.equal(after[path].status, path === '/admin' ? 301 : 200, `${at}: ${path}`);
      const config = JSON.parse(after['/api/cms/config'].body);
      const expectedSource = label === 'set' ? 'env' : label === 'empty' && precedence === 'defined' ? 'env' : 'file';
      const expectedName = expectedSource === 'env' ? (label === 'set' ? 'Hub from the environment' : 'Site') : 'Hub from the file';
      assert.equal(config.name, expectedName, `${at}: which hub answered /config`);
      assert.equal(health.hub.source, expectedSource, `${at}: health names where the hub address came from`);
      assert.equal(legacyHealth.hub.source, health.hub.source, `${at}: the server.js it replaces names the same hub source`);
    }
  } finally {
    await fileHub.close();
    await envHub.close();
    rmSync(SITES_ROOT, { recursive: true, force: true });
  }
});

test('resolveHubUrl keeps both precedences of the server.js files it replaces', () => {
  const file = { hubUrl: 'https://hub.example' };
  assert.deepEqual(resolveHubUrl({ env: {}, fileConfig: file }), { hubUrl: 'https://hub.example', source: 'file' });
  assert.deepEqual(resolveHubUrl({ env: { CMS_HUB_URL: '' }, fileConfig: file }), { hubUrl: '', source: 'env' });
  assert.deepEqual(resolveHubUrl({ env: { CMS_HUB_URL: '' }, fileConfig: file, legacyPrecedence: 'truthy' }), { hubUrl: 'https://hub.example', source: 'file' });
  assert.deepEqual(resolveHubUrl({ env: {}, fileConfig: { hubUrl: '' } }), { hubUrl: '', source: 'file' });
  assert.deepEqual(resolveHubUrl({ env: {}, fileConfig: { hubUrl: '' }, legacyPrecedence: 'truthy' }), { hubUrl: DEFAULT_HUB_URL, source: 'default' });
  assert.deepEqual(resolveHubUrl({ env: {}, fileConfig: {} }), { hubUrl: DEFAULT_HUB_URL, source: 'default' });
  assert.deepEqual(resolveHubUrl({ env: { CMS_HUB_URL: 'https://env.example' }, fileConfig: file, legacyPrecedence: 'truthy' }), { hubUrl: 'https://env.example', source: 'env' });
});

test('siteSettings reads PORT, the public folder, the seed path, the site key and the data path like the template', () => {
  const root = mkdtempSync(join(tmpdir(), 'cms-site-settings-'));
  // A key no other run uses, so the default data folder it would get in the home folder is known not to exist yet.
  const siteKey = `site-settings-${randomUUID()}`;
  const homeDataDir = join(homedir(), '.asoldi-cms-data', siteKey);
  try {
    writeFileSync(join(root, 'cms.config.json'), JSON.stringify({ hubUrl: '', siteKey }));
    const fromFile = siteSettings({ root, env: {} });
    assert.equal(fromFile.port, 3000);
    assert.equal(fromFile.publicPath, join(root, 'public'));
    assert.equal(fromFile.siteSeedPath, join(root, 'cms.site.json'));
    assert.equal(fromFile.siteKey, siteKey);
    assert.equal(fromFile.hubUrl, '');
    assert.equal(fromFile.dataPath, '');
    const fromEnv = siteSettings({ root, env: { PORT: '4100', CMS_SITE_KEY: 'from-env', CMS_PUBLIC_PATH: join(root, 'www'), CMS_SITE_SEED: join(root, 'seed.json'), CMS_DATA_PATH: ` ${join(root, 'd')} ` } });
    assert.equal(fromEnv.port, '4100');
    assert.equal(fromEnv.siteKey, 'from-env');
    assert.equal(fromEnv.publicPath, join(root, 'www'));
    assert.equal(fromEnv.siteSeedPath, join(root, 'seed.json'));
    assert.equal(fromEnv.dataPath, join(root, 'd'));
    assert.throws(() => siteSettings({ root, env: {}, legacyPrecedence: 'loose' }), /legacyPrecedence/);
    const { app, server, settings } = startSite({ root, env: { CMS_HUB_URL: '', CMS_DATA_PATH: join(root, 'data') }, listen: false });
    assert.equal(typeof app, 'function');
    assert.equal(server, null);
    assert.equal(settings.dataPath, join(root, 'data'));
    assert.ok(existsSync(join(root, 'data')), 'the CMS data went to CMS_DATA_PATH from the env startSite was given');
    assert.equal(existsSync(homeDataDir), false, 'nothing was written to the default data folder in the home folder');
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(homeDataDir, { recursive: true, force: true });
  }
});

test('startSite at the current package version runs the 2.4.0 migrations on a site that already has data', async () => {
  const packageVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
  assert.equal(cmsPackageVersion(), packageVersion);
  const root = mkdtempSync(join(tmpdir(), 'cms-boot-240-'));
  const earlier = mkdtempSync(join(tmpdir(), 'cms-boot-231-'));
  const data = join(root, 'data');
  const earlierData = join(earlier, 'data');
  const quiet = { error() {}, warn() {}, log() {} };
  try {
    mkdirSync(join(data, 'cms'), { recursive: true });
    mkdirSync(join(earlierData, 'cms'), { recursive: true });
    writeFileSync(join(data, 'cms', 'products.json'), '[]\n');
    writeFileSync(join(earlierData, 'cms', 'products.json'), '[]\n');
    const heldBack = runBootMigrations({ dataPath: earlierData, version: '2.3.1', log: quiet });
    assert.equal(heldBack.ran.includes('2.4.0-dark-defaults'), false);
    assert.equal(readMigrationsLedger(earlierData).applied['2.4.0-dark-defaults'], undefined);
    const { app } = startSite({ root, env: { CMS_HUB_URL: '', CMS_DATA_PATH: data }, listen: false });
    const server = app.listen(0, '127.0.0.1');
    try {
      await new Promise((resolve, reject) => {
        server.once('listening', resolve);
        server.once('error', reject);
      });
      const { port } = server.address();
      const res = await fetch(`http://127.0.0.1:${port}/api/cms/health`);
      assert.equal((await res.json()).packageVersion, packageVersion);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
    const applied = readMigrationsLedger(data).applied;
    for (const id of ['2.4.0-dark-defaults', '2.4.0-categories-v2', '2.4.0-posts-v2']) {
      assert.equal(applied[id]?.status, 'ok', id);
    }
    const features = JSON.parse(readFileSync(join(data, 'cms', 'features.json'), 'utf8'));
    for (const key of MIGRATION_OFF_KEYS) assert.equal(features.enabled[key], false, key);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(earlier, { recursive: true, force: true });
  }
});
