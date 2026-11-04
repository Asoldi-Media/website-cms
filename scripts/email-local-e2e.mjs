#!/usr/bin/env node
/**
 * Email end to end on this machine: a local Asoldi hub in safe mode and this CMS.
 *
 *   node scripts/email-local-e2e.mjs --hub <path to an asoldi-website checkout> [--keep]
 *
 * - The hub boots from an empty working folder with a fresh data folder, a temp HOME, no .env,
 *   safe mode on and a guard that refuses every connection off this machine; its credentials are
 *   blank and its mail provider key is a placeholder (safe mode keeps every send in its outbox).
 * - Its data holds one synthetic site whose email is switched on: the platform on, the rollout
 *   listing the site, the data processing agreement accepted, and devCmsTargets pointing hub → CMS
 *   calls for the site at the local CMS.
 * - The CMS runs with dev-server.mjs (CMS_HUB_URL, CMS_SITE_KEY), its own fresh data folder and a
 *   site credential made here.
 *
 * Checks:
 *   1. negative control: while the hub does not know the site credential, no key is issued;
 *   2. once the hub knows it, the CMS pulls the key and confirms it, and its mode is engine;
 *   3. a test send from the CMS lands in the hub's safe-mode outbox;
 *   4. the hub's wake runs the CMS tick (a hub call signed over its method, path and body);
 *   5. "Koble til e-post på nytt" on the working site gets a new key, confirmed on both sides, and a
 *      test send and the hub's wake still work with it.
 * Exit 0 when every check passes, 1 otherwise, 2 when it could not run. Nothing leaves this machine.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const CMS_ROOT = fileURLToPath(new URL('..', import.meta.url));
const SITE_ID = 'syn_email_site';
const SITE_DOMAIN = 'syn-email.example.com';
const TEST_TO = 'owner@example.com';
const CREDENTIAL_KEY = /(KEY|SECRET|TOKEN|PASS|PASSWORD|AUTH|_API$|_JSON$|_LOGIN$|_USER$|_URL$|_HOST$|_SUBDOMAIN$|_ID$|_IDS$)/;

function args(argv) {
  const out = { hub: '', keep: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--hub') out.hub = argv[i + 1] || '';
    if (argv[i] === '--keep') out.keep = true;
  }
  return out;
}

function freePort() {
  return new Promise((done, fail) => {
    const srv = net.createServer();
    srv.once('error', fail);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => done(port));
    });
  });
}

async function waitFor(check, { timeoutMs = 90_000, stepMs = 200, what = 'condition' } = {}) {
  const start = Date.now();
  for (;;) {
    const value = await check();
    if (value)
      return value;
    if (Date.now() - start > timeoutMs)
      throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, stepMs));
  }
}

async function call(base, path, { method = 'GET', headers = {}, body } = {}) {
  const res = await fetch(`${base}${path}`, { method, headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await res.text();
  let data = text;
  try {
    data = JSON.parse(text);
  }
  catch { /* not JSON */ }
  return { status: res.status, data };
}

/** An environment for the hub child: every credential-like name of the hub blank, safe mode on. */
async function hubEnv(hubDir, { dataDir, home, port }) {
  const env = {};
  try {
    const { PRODUCTION_ENV_KEYS } = await import(pathToFileURL(join(hubDir, 'lib', 'persistent-env.js')).href);
    for (const key of PRODUCTION_ENV_KEYS.filter((name) => CREDENTIAL_KEY.test(name))) env[key] = '';
  }
  catch { /* an older hub: the names below are blanked anyway */ }
  for (const key of ['SMTP_HOST', 'SMTP_PASS', 'RESEND_API_KEY', 'STRIPE_SECRET_KEY', 'STRIPE_CONNECT_SECRET_KEY', 'PAYPAL_CLIENT_ID', 'PAYPAL_CLIENT_SECRET', 'CMS_SITE_KEY', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY'])
    env[key] = '';
  return {
    ...env,
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot || '',
    TEMP: process.env.TEMP || tmpdir(),
    TMP: process.env.TMP || tmpdir(),
    HOME: home,
    USERPROFILE: home,
    APP_DATA_DIR: dataDir,
    PORT: String(port),
    PERSIST_PRODUCTION_ENV: '0',
    SALES_EMAIL_AUTOSEND: '0',
    HUB_SAFE_MODE: '1',
    WEBSITE_MAKER_LOCAL_URL: 'http://127.0.0.1:9',
    // A placeholder so the hub counts its mail provider as configured; safe mode keeps every send in its outbox.
    BREVO_API_KEY: 'placeholder-local-e2e',
  };
}

function seedHub(dataDir, { siteKey, cmsOrigin }) {
  const at = new Date().toISOString();
  writeFileSync(join(dataDir, 'sites.json'), JSON.stringify([
    { id: SITE_ID, site_key: siteKey, domain: SITE_DOMAIN, name: 'Syntetisk butikk', websitePlan: 'tier-3-ecommerce', features: { emailMarketing: true, ecommerce: true }, createdAt: at },
  ], null, 2));
  writeFileSync(join(dataDir, 'email-settings.json'), JSON.stringify({
    version: 1,
    enabled: true,
    rollout: { mode: 'allowlist', siteIds: [SITE_ID] },
    testRecipients: [TEST_TO],
    devCmsTargets: { [SITE_ID]: cmsOrigin },
  }, null, 2));
  writeFileSync(join(dataDir, 'email-sites.json'), JSON.stringify({ [SITE_ID]: { dpa: { acceptedAt: at, version: 'dpa-1', attestedBy: '' } } }, null, 2));
}

/** Store the site credential in the hub's data folder, the way an accepted enrollment does (a child process with that data folder). */
function enrollOnHub(hubDir, dataDir, credential) {
  const script = `const m = await import(${JSON.stringify(pathToFileURL(join(hubDir, 'lib', 'site-credentials.js')).href)}); m.siteCredentialStore().enroll(${JSON.stringify(SITE_ID)}, ${JSON.stringify(credential)}, { proofDomain: ${JSON.stringify(SITE_DOMAIN)}, proofOrigin: ${JSON.stringify(`https://${SITE_DOMAIN}`)} });`;
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], { cwd: mkdtempSync(join(tmpdir(), 'email-e2e-enroll-')), env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot || '', APP_DATA_DIR: dataDir, HUB_SAFE_MODE: '1', PERSIST_PRODUCTION_ENV: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    child.stderr.on('data', (c) => { err += c; });
    child.on('exit', (code) => (code === 0 ? done() : fail(new Error(`enroll failed: ${err.slice(0, 500)}`))));
  });
}

function startProcess(label, file, { cwd, env, importGuard = '' }) {
  const argv = importGuard ? ['--import', importGuard, file] : [file];
  const child = spawn(process.execPath, argv, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let logs = '';
  child.stdout.on('data', (c) => { logs += c; });
  child.stderr.on('data', (c) => { logs += c; });
  return {
    child,
    logs: () => logs,
    async stop() {
      if (child.exitCode !== null)
        return;
      child.kill();
      await new Promise((r) => child.once('exit', r));
    },
    label,
  };
}

async function main() {
  const opts = args(process.argv.slice(2));
  const hubDir = opts.hub ? resolve(opts.hub) : '';
  if (!hubDir || !existsSync(join(hubDir, 'server.js'))) {
    console.error('Usage: node scripts/email-local-e2e.mjs --hub <path to an asoldi-website checkout>');
    return 2;
  }
  const guard = join(hubDir, 'scripts', 'security', 'loopback-only-egress.mjs');
  if (!existsSync(guard)) {
    console.error('The hub checkout has no scripts/security/loopback-only-egress.mjs; refusing to boot it without the guard.');
    return 2;
  }
  const work = mkdtempSync(join(tmpdir(), 'email-local-e2e-'));
  const dirs = { hubData: join(work, 'hub-data'), hubHome: join(work, 'hub-home'), hubCwd: join(work, 'hub-cwd'), cmsData: join(work, 'cms-data'), cmsCwd: join(work, 'cms-cwd') };
  for (const dir of Object.values(dirs)) mkdirSync(dir, { recursive: true });
  const [hubPort, cmsPort] = [await freePort(), await freePort()];
  const hubBase = `http://127.0.0.1:${hubPort}`;
  const cmsOrigin = `http://127.0.0.1:${cmsPort}`;
  const cmsBase = `${cmsOrigin}/api/cms`;
  const siteKey = `syn-email-${randomBytes(12).toString('hex')}`;
  const credential = randomBytes(32).toString('base64url');
  const cmsPassword = randomBytes(18).toString('base64url');
  const results = [];
  const check = (name, ok, detail = '') => {
    results.push({ name, ok: Boolean(ok), detail });
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
  };
  let hub = null;
  let cms = null;

  async function bootHub() {
    const proc = startProcess('hub', join(hubDir, 'server.js'), { cwd: dirs.hubCwd, env: await hubEnv(hubDir, { dataDir: dirs.hubData, home: dirs.hubHome, port: hubPort }), importGuard: pathToFileURL(guard).href });
    await waitFor(() => proc.logs().includes('Server running on port'), { what: 'the hub to start' });
    const passwordFile = join(dirs.hubData, 'secrets', 'initial-admin-password');
    await waitFor(() => existsSync(passwordFile) && existsSync(join(dirs.hubData, 'admin.json')), { what: 'the hub admin login' });
    const login = await waitFor(async () => {
      const r = await call(hubBase, '/api/admin/login', { method: 'POST', body: { username: 'asoldi.com', password: readFileSync(passwordFile, 'utf8').trim() } });
      return r.status === 200 ? r : null;
    }, { timeoutMs: 20_000, what: 'the hub admin login' });
    const admin = { authorization: `Bearer ${login.data.token}` };
    // The outbox route exists only while the hub runs in safe mode: anything else stops the run.
    const safe = await call(hubBase, '/api/admin/system/outbox?limit=1', { headers: admin });
    if (safe.status !== 200) {
      await proc.stop();
      throw new Error(`the hub is not in safe mode (outbox route ${safe.status}); stopped`);
    }
    return { proc, admin };
  }

  try {
    seedHub(dirs.hubData, { siteKey, cmsOrigin });
    // The CMS's site credential (not enrolled yet: the hub does not know it until step 2).
    mkdirSync(join(dirs.cmsData, 'cms', 'private', 'secrets'), { recursive: true });
    writeFileSync(join(dirs.cmsData, 'cms', 'private', 'secrets', 'hub-credential.json'), JSON.stringify({ version: 1, credential, createdAt: new Date().toISOString(), hubOrigin: hubBase }, null, 2));

    hub = await bootHub();
    cms = startProcess('cms', join(CMS_ROOT, 'dev-server.mjs'), {
      cwd: dirs.cmsCwd,
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot || '', TEMP: process.env.TEMP || tmpdir(), TMP: process.env.TMP || tmpdir(), CMS_HUB_URL: hubBase, CMS_SITE_KEY: siteKey, CMS_DATA_PATH: dirs.cmsData, PORT: String(cmsPort), HOST: '127.0.0.1', CMS_LOCAL_OPEN: '0', CMS_ADMIN_USERNAME: 'admin', CMS_ADMIN_PASSWORD: cmsPassword },
    });
    await waitFor(() => cms.logs().includes('CMS dev listening'), { what: 'the CMS to start' });
    const login = await waitFor(async () => {
      const r = await call(cmsBase, '/admin/login', { method: 'POST', body: { username: 'admin', password: cmsPassword } });
      return r.status === 200 ? r : null;
    }, { what: 'the CMS admin login' });
    const owner = { authorization: `Bearer ${login.data.token}` };

    // 1. Negative control: the hub does not know the credential, so no key is issued.
    await call(cmsBase, '/config', { headers: owner });
    const asked = await call(cmsBase, '/email/reconnect', { method: 'POST', headers: owner, body: {} });
    const before = await call(cmsBase, '/email/status', { headers: owner });
    const hubBefore = await call(hubBase, '/api/admin/email/status', { headers: hub.admin });
    const rowBefore = (hubBefore.data?.sites || []).find((s) => s.siteId === SITE_ID);
    check('no key without the site credential', asked.data?.code === 'no-key' && before.data?.key?.provisioned === false && rowBefore && !rowBefore.key.confirmed && !rowBefore.key.pendingKeyId, `cms ${asked.data?.code}, hub pending ${rowBefore?.key?.pendingKeyId || 'none'}`);
    check('the CMS waits for its key (paused)', before.data?.mode === 'paused' && before.data?.reason === 'not_provisioned', `${before.data?.mode}/${before.data?.reason}`);

    // 2. The hub learns the credential (as an accepted enrollment stores it); the CMS pulls and confirms its key.
    await hub.proc.stop();
    await enrollOnHub(hubDir, dirs.hubData, credential);
    hub = await bootHub();
    const pulled = await call(cmsBase, '/email/reconnect', { method: 'POST', headers: owner, body: {} });
    await call(cmsBase, '/config', { headers: owner });
    const after = await call(cmsBase, '/email/status', { headers: owner });
    const hubAfter = await call(hubBase, '/api/admin/email/status', { headers: hub.admin });
    const rowAfter = (hubAfter.data?.sites || []).find((s) => s.siteId === SITE_ID);
    check('the key is pulled with the credential and confirmed', pulled.status === 200 && after.data?.key?.provisioned === true && rowAfter?.key?.confirmed === true && rowAfter.key.keyId === after.data.key.keyId, `cms ${after.data?.key?.keyId || '-'}, hub ${rowAfter?.key?.keyId || '-'}`);
    check('the CMS mode is engine', after.data?.mode === 'engine', `${after.data?.mode}/${after.data?.reason}`);

    // 3. A test send lands in the hub's safe-mode outbox.
    const subject = `Lokal test ${randomBytes(4).toString('hex')}`;
    const sent = await call(cmsBase, '/email/test', { method: 'POST', headers: owner, body: { to: TEST_TO, subject } });
    const outbox = await call(hubBase, '/api/admin/system/outbox?limit=50', { headers: hub.admin });
    const items = Array.isArray(outbox.data?.items) ? outbox.data.items : [];
    const hit = items.find((item) => String(item.subject || '').includes(subject));
    check('a test send lands in the hub outbox', sent.status === 200 && sent.data?.ok === true && hit && String(hit.to || '').includes(TEST_TO), `send ${sent.status} ${sent.data?.mode || sent.data?.code || ''}, outbox ${items.length}`);

    // 4. The hub wakes the CMS tick.
    const tickBefore = (await call(cmsBase, '/email/status', { headers: owner })).data?.lastTickAt || '';
    await new Promise((r) => setTimeout(r, 1100));
    // The CMS's own scheduler may hold the email lease for a moment (the wake then answers busy and
    // records nothing): wake again shortly after.
    let woke = await call(hubBase, `/api/admin/email/sites/${SITE_ID}/wake`, { method: 'POST', headers: hub.admin, body: {} });
    for (let attempt = 0; attempt < 5 && woke.data?.answer?.reason === 'busy'; attempt += 1) {
      await new Promise((r) => setTimeout(r, 1500));
      woke = await call(hubBase, `/api/admin/email/sites/${SITE_ID}/wake`, { method: 'POST', headers: hub.admin, body: {} });
    }
    const tickAfter = (await call(cmsBase, '/email/status', { headers: owner })).data?.lastTickAt || '';
    check('the hub wakes the CMS tick', woke.status === 200 && woke.data?.ok === true && woke.data?.answer?.ran === true && tickAfter && tickAfter !== tickBefore, `wake ${woke.status} ${JSON.stringify(woke.data?.answer || woke.data)}`);

    // 5. "Koble til e-post på nytt" on the working site: a new key, confirmed on both sides, and mail keeps going.
    const keyBefore = (await call(cmsBase, '/email/status', { headers: owner })).data?.key?.keyId || '';
    const again = await call(cmsBase, '/email/reconnect', { method: 'POST', headers: owner, body: {} });
    const statusAgain = (await call(cmsBase, '/email/status', { headers: owner })).data || {};
    const rowAgain = ((await call(hubBase, '/api/admin/email/status', { headers: hub.admin })).data?.sites || []).find((s) => s.siteId === SITE_ID);
    check('reconnect on a working site: a new key confirmed on both sides', again.status === 200 && statusAgain.mode === 'engine' && statusAgain.key?.keyId && statusAgain.key.keyId !== keyBefore && rowAgain?.key?.confirmed === true && rowAgain.key.keyId === statusAgain.key.keyId, `${keyBefore} -> cms ${statusAgain.key?.keyId || '-'}, hub ${rowAgain?.key?.keyId || '-'} (${again.status} ${again.data?.code || ''})`);
    const subjectAgain = `Lokal test etter ny nøkkel ${randomBytes(4).toString('hex')}`;
    const sentAgain = await call(cmsBase, '/email/test', { method: 'POST', headers: owner, body: { to: TEST_TO, subject: subjectAgain } });
    const outboxAgain = await call(hubBase, '/api/admin/system/outbox?limit=50', { headers: hub.admin });
    const hitAgain = (Array.isArray(outboxAgain.data?.items) ? outboxAgain.data.items : []).find((item) => String(item.subject || '').includes(subjectAgain));
    const wokeAgain = await call(hubBase, `/api/admin/email/sites/${SITE_ID}/wake`, { method: 'POST', headers: hub.admin, body: {} });
    check('mail and the wake keep working with the new key', sentAgain.status === 200 && Boolean(hitAgain) && wokeAgain.status === 200 && wokeAgain.data?.ok === true, `send ${sentAgain.status}, outbox ${hitAgain ? 'hit' : 'miss'}, wake ${wokeAgain.status} ${JSON.stringify(wokeAgain.data?.answer || wokeAgain.data)}`);
  }
  catch (error) {
    console.error(`could not run: ${error?.message || error}`);
    if (hub)
      console.error(`--- hub log (tail)\n${hub.proc.logs().slice(-3000)}`);
    if (cms)
      console.error(`--- cms log (tail)\n${cms.logs().slice(-3000)}`);
    results.push({ name: 'run', ok: false });
  }
  finally {
    await cms?.stop();
    await hub?.proc.stop();
    if (!opts.keep) {
      try {
        rmSync(work, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
      }
      catch {
        console.warn(`could not remove ${work} (a file is still in use); remove it by hand`);
      }
    }
    else
      console.log(`kept ${work}`);
  }
  const failed = results.filter((r) => !r.ok);
  console.log(failed.length ? `email-local-e2e: ${failed.length} of ${results.length} checks failed` : `email-local-e2e: all ${results.length} checks passed`);
  return failed.length ? 1 : 0;
}

process.exitCode = await main();
