// The secret and public-repo scan (scripts/security): this repo's tracked files, the fixture
// allowlist, and the git hooks in temp repos. Nothing here touches this checkout's git config.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as lib from '../scripts/security/secret-scan-lib.mjs';
import { loadAllowlist, loadProfileConfig, main as scanMain, ratchetReport } from '../scripts/security/secret-scan.mjs';
import { HOOKS } from '../scripts/security/install-git-hooks.mjs';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
// Planning words are built at run time, so this file holds none of them as text.
const P = String.fromCharCode(87, 83);
const taskId = `${P}6.51`;
// The fake key is built at run time as well: a copy of this repo inside another repo (a vendored
// release) then holds no key-shaped text for that repo's own scan to refuse.
const FAKE_ANTHROPIC = ['sk-ant-', 'api03-FAKEfakeFAKE1234567890abcdefTEST'].join('');

const temps = [];
function tempDir(prefix) {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}
test.after(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

function gitEnv(extra = {}) {
  // A parent worktree sets these. A temp repo must not write into that git dir.
  const env = { ...process.env, ...extra };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;
  return env;
}

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], env: gitEnv() });
}

function makeRepo() {
  const dir = tempDir('cms-scan-repo-');
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.name', 'Scan Test']);
  git(dir, ['config', 'user.email', 'scan@example.com']);
  git(dir, ['config', 'core.autocrlf', 'false']);
  return dir;
}

const NO_ENV = (dir) => ({ SECRET_SCAN_ENV_FILES: '', ASOLDI_RETIRED_SECRETS: path.join(dir, 'none.json'), SECRET_SCAN_NAMES: path.join(dir, 'no-names.txt') });

async function runScan(argv, { cwd, env, stdinText } = {}) {
  const lines = [];
  const saved = { log: console.log, error: console.error, write: process.stdout.write };
  console.log = (...args) => lines.push(args.join(' '));
  console.error = (...args) => lines.push(args.join(' '));
  process.stdout.write = (chunk) => {
    lines.push(String(chunk));
    return true;
  };
  try {
    const code = await scanMain(argv, { cwd, env, stdinText });
    return { code, out: lines.join('\n') };
  } finally {
    console.log = saved.log;
    console.error = saved.error;
    process.stdout.write = saved.write;
  }
}

test('tracked files: no secret or blocked path, and planning words and client data only go down', () => {
  assert.equal(loadProfileConfig(repoRoot).profile.name, 'public', 'this repo is public: scripts/security/scan-profile.json keeps the public profile');
  const report = ratchetReport(repoRoot);
  assert.deepEqual(report.hard.map(lib.formatFinding), [], 'a secret or a blocked path is tracked');
  assert.deepEqual(Object.keys(report.lists).sort(), ['pii', 'plan']);
  for (const [kind, row] of Object.entries(report.lists)) {
    assert.deepEqual(row.unlisted.map((item) => `${item.path} (${item.count})`), [], `${kind}: files that ${row.file} does not list`);
    assert.deepEqual(row.grown.map((item) => `${item.path} (${item.count} > ${item.allowed})`), [], `${kind}: counts above ${row.file}`);
  }
});

test('the scan finds keys, retired secrets, client data and planning words, and its output never holds a value', async () => {
  const dir = makeRepo();
  const retiredFile = path.join(tempDir('cms-scan-retired-'), 'retired.json');
  const retiredValue = `old-${randomBytes(8).toString('hex')}`;
  const salt = randomBytes(16).toString('hex');
  writeFileSync(retiredFile, JSON.stringify({ salt, entries: [{ label: 'old site secret', length: retiredValue.length, hash: lib.retiredHash(salt, retiredValue) }] }));
  writeFileSync(path.join(dir, 'a.js'), [
    `export const k = '${FAKE_ANTHROPIC}';`,
    '// kontakt: ola.nordmann@kunde-firma.no, +47 958 61 302',
    `// ${taskId}: release trains`,
    'export const ok = "post@example.com";',
    `export const hub = 'https://hub.test/api?token=${retiredValue}';`,
  ].join('\n'));
  git(dir, ['add', 'a.js']);
  // The scanner's git calls inherit the process, so this scan runs in its own process
  // without the parent worktree's git dir.
  const run = spawnSync(process.execPath, [path.join(repoRoot, 'scripts/security/secret-scan.mjs'), '--staged'], {
    cwd: dir,
    encoding: 'utf8',
    env: gitEnv({ ...NO_ENV(dir), ASOLDI_RETIRED_SECRETS: retiredFile }),
  });
  const result = { code: run.status, out: `${run.stdout ?? ''}${run.stderr ?? ''}` };
  assert.equal(result.code, 1);
  for (const expected of [/a\.js:1 {2}anthropic-key/, /a\.js:2 {2}email/, /a\.js:2 {2}phone/, /a\.js:3 {2}plan-id/, /a\.js:5 {2}retired-secret {2}\(old site secret\)/]) {
    assert.match(result.out, expected);
  }
  assert.doesNotMatch(result.out, /a\.js:4/);
  for (const value of [FAKE_ANTHROPIC, 'ola.nordmann', '958 61 302', retiredValue]) assert.equal(result.out.includes(value), false);
});

test('the legacy sign-in fixture password passes by its hash; another value in that file is still reported', () => {
  const allowlist = loadAllowlist(repoRoot);
  const file = 'test/legacy-sign-in-files.test.js';
  const tracked = lib.scanLines(file, lib.splitLines(readFileSync(path.join(repoRoot, file), 'utf8')), { allowlist, profile: { pii: false, plan: false } });
  assert.deepEqual(tracked, []);
  const value = ['Qr7legacy', 'AdminPw93kz'].join('');
  const other = lib.scanLines(file, lib.splitLines(`const LEGACY_PASSWORD = '${value}';`), { allowlist });
  assert.deepEqual(other.map((f) => f.rule), ['secret-assignment']);
});

test("this test file holds no key-shaped text, and its '*' allowlist entry covers secrets only", () => {
  const file = 'test/secret-scan.test.js';
  const text = readFileSync(path.join(repoRoot, file), 'utf8');
  // What a repo that copies a release of this one sees with its own (empty) allowlist: no secret.
  const copied = lib.scanLines(`vendor/client-cms/${file}`, lib.splitLines(text), { allowlist: lib.normalizeAllowlist({}), profile: 'private' });
  assert.deepEqual(copied.map(lib.formatFinding), []);
  const allowlist = loadAllowlist(repoRoot);
  assert.deepEqual(lib.scanLines(file, lib.splitLines(`// ${taskId}`), { allowlist }).map((f) => f.rule), ['plan-id'], 'planning words are never allowlisted here');
  assert.deepEqual(lib.broadDataEntries(allowlist), [], 'client data is allowed by exact path or value only');
});

function copyTooling(dir, testScript) {
  mkdirSync(path.join(dir, 'scripts', 'security'), { recursive: true });
  mkdirSync(path.join(dir, '.githooks'), { recursive: true });
  for (const file of ['secret-scan.mjs', 'secret-scan-lib.mjs', 'install-git-hooks.mjs', 'scan-profile.json']) {
    copyFileSync(path.join(repoRoot, 'scripts', 'security', file), path.join(dir, 'scripts', 'security', file));
  }
  for (const hook of HOOKS) {
    writeFileSync(path.join(dir, '.githooks', hook), readFileSync(path.join(repoRoot, '.githooks', hook), 'utf8').replace(/\r\n/g, '\n'));
  }
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'cms-hook-test', private: true, scripts: { test: testScript } }, null, 2));
}

test('installed hooks refuse a staged task id, a staged fake key and a commit message with a task id', { timeout: 120_000 }, () => {
  const dir = makeRepo();
  copyTooling(dir, 'node -e "process.exit(0)"');
  const env = gitEnv(NO_ENV(dir));
  const run = (cmd, args) => spawnSync(cmd, args, { cwd: dir, env, encoding: 'utf8' });
  assert.equal(run(process.execPath, ['scripts/security/install-git-hooks.mjs']).status, 0);
  assert.equal(git(dir, ['config', '--get', 'core.hooksPath']).trim(), '.githooks');
  run('git', ['add', '-A']);
  const init = run('git', ['commit', '-q', '-m', 'Add the scan tooling']);
  assert.equal(init.status, 0, `${init.stdout}${init.stderr}`);

  writeFileSync(path.join(dir, 'note.js'), `// ${taskId}: the train gate\nexport const x = 1;\n`);
  run('git', ['add', 'note.js']);
  const staged = run('git', ['commit', '-q', '-m', 'Add a note']);
  assert.notEqual(staged.status, 0, 'pre-commit must refuse a task id');
  assert.match(`${staged.stdout}${staged.stderr}`, /note\.js:1 {2}plan-id/);

  writeFileSync(path.join(dir, 'note.js'), `export const k = '${FAKE_ANTHROPIC}';\n`);
  run('git', ['add', 'note.js']);
  const key = run('git', ['commit', '-q', '-m', 'Add a key']);
  assert.notEqual(key.status, 0, 'pre-commit must refuse a fake key');
  assert.match(`${key.stdout}${key.stderr}`, /note\.js:1 {2}anthropic-key/);
  assert.equal(`${key.stdout}${key.stderr}`.includes(FAKE_ANTHROPIC), false);

  writeFileSync(path.join(dir, 'note.js'), '// the train gate\nexport const x = 1;\n');
  run('git', ['add', 'note.js']);
  const message = run('git', ['commit', '-q', '-m', `Gate the train (${taskId})`]);
  assert.notEqual(message.status, 0, 'commit-msg must refuse a task id');
  assert.match(`${message.stdout}${message.stderr}`, /commit-message:1 {2}plan-id/);
  assert.equal(run('git', ['commit', '-q', '-m', 'Gate the release train']).status, 0);

  // Once an allowlist is committed, one that lets everything through is refused, and so is the client data it would hide.
  writeFileSync(path.join(dir, '.secret-scan-allowlist.json'), JSON.stringify({ entries: [] }));
  run('git', ['add', '.secret-scan-allowlist.json']);
  assert.equal(run('git', ['commit', '-q', '-m', 'Add the allowlist']).status, 0);
  writeFileSync(path.join(dir, '.secret-scan-allowlist.json'), JSON.stringify({ entries: [{ path: '**', rule: '*', reason: 'everything' }] }));
  writeFileSync(path.join(dir, 'contact.js'), "export const c = 'ola.nordmann@kunde-firma.no';\n");
  run('git', ['add', '.secret-scan-allowlist.json', 'contact.js']);
  const widened = run('git', ['commit', '-q', '-m', 'Allow everything']);
  assert.notEqual(widened.status, 0, 'pre-commit must refuse a broader allowlist');
  assert.match(`${widened.stdout}${widened.stderr}`, /\.secret-scan-allowlist\.json {2}path:allowlist-widened {2}\(new entry: rule \* on \*\*\)/);
  assert.match(`${widened.stdout}${widened.stderr}`, /contact\.js:1 {2}email/);
});

test('pre-push refuses a planning word in a pushed merge message and a failing npm test, and lets a clean push through', { timeout: 180_000 }, () => {
  const dir = makeRepo();
  const remote = tempDir('cms-scan-remote-');
  git(remote, ['init', '-q', '--bare']);
  git(dir, ['remote', 'add', 'origin', remote]);
  copyTooling(dir, 'node -e "process.exit(0)"');
  const env = gitEnv(NO_ENV(dir));
  const run = (cmd, args) => spawnSync(cmd, args, { cwd: dir, env, encoding: 'utf8' });
  assert.equal(run(process.execPath, ['scripts/security/install-git-hooks.mjs']).status, 0);
  run('git', ['add', '-A']);
  assert.equal(run('git', ['commit', '-q', '-m', 'Add the scan tooling']).status, 0);
  const first = run('git', ['push', '-q', 'origin', 'main']);
  assert.equal(first.status, 0, `${first.stdout}${first.stderr}`);

  // A merge commit whose message was written without the commit-msg hook.
  run('git', ['checkout', '-q', '-b', 'side']);
  writeFileSync(path.join(dir, 'b.js'), 'export const b = 1;\n');
  run('git', ['add', 'b.js']);
  assert.equal(run('git', ['commit', '-q', '-m', 'Add b']).status, 0);
  run('git', ['checkout', '-q', 'main']);
  assert.equal(run('git', ['merge', '-q', '--no-ff', '--no-verify', '-m', `Merge the ${taskId} train`, 'side']).status, 0);
  const merged = run('git', ['push', '-q', 'origin', 'main']);
  assert.notEqual(merged.status, 0, 'pre-push must refuse a planning word in a merge message');
  assert.match(`${merged.stdout}${merged.stderr}`, /commit-message:1 {2}plan-id/);
  assert.match(`${merged.stdout}${merged.stderr}`, /secret scan found something; push refused/);
  run('git', ['reset', '-q', '--hard', 'HEAD~1']);
  assert.equal(run('git', ['merge', '-q', '--no-ff', '-m', 'Merge the side branch', 'side']).status, 0);

  copyTooling(dir, 'node -e "process.exit(1)"');
  run('git', ['add', 'package.json']);
  assert.equal(run('git', ['commit', '-q', '-m', 'Break the tests']).status, 0);
  const failing = run('git', ['push', '-q', 'origin', 'main']);
  assert.notEqual(failing.status, 0, 'pre-push must refuse when npm test fails');
  assert.match(`${failing.stdout}${failing.stderr}`, /npm test failed; push refused/);

  copyTooling(dir, 'node -e "process.exit(0)"');
  run('git', ['add', 'package.json']);
  assert.equal(run('git', ['commit', '-q', '-m', 'Fix the tests']).status, 0);
  const clean = run('git', ['push', '-q', 'origin', 'main']);
  assert.equal(clean.status, 0, `${clean.stdout}${clean.stderr}`);
  assert.equal(git(remote, ['rev-parse', 'main']).trim(), git(dir, ['rev-parse', 'HEAD']).trim());

  // A release tag at a pushed commit adds no commits: only its message is new.
  assert.equal(run('git', ['tag', '-a', 'v9.9.9', '-m', 'Release 9.9.9']).status, 0);
  const tagged = run('git', ['push', '-q', 'origin', 'v9.9.9']);
  assert.equal(tagged.status, 0, `${tagged.stdout}${tagged.stderr}`);
  assert.equal(run('git', ['tag', '-a', 'v9.9.10', '-m', `Release 9.9.10 for the ${taskId} train`]).status, 0);
  const dirtyTag = run('git', ['push', '-q', 'origin', 'v9.9.10']);
  assert.notEqual(dirtyTag.status, 0, 'pre-push must refuse a planning word in a tag message');
  assert.match(`${dirtyTag.stdout}${dirtyTag.stderr}`, /tag-message:1 {2}plan-id/);

  // A planning word one pushed commit adds and a later one rewords is still published: refused.
  writeFileSync(path.join(dir, 'c.js'), 'export const c = 1;\n');
  run('git', ['add', 'c.js']);
  assert.equal(run('git', ['commit', '-q', '--no-verify', '-m', 'Add c']).status, 0);
  writeFileSync(path.join(dir, 'c.js'), `export const c = 1; // ${taskId}\n`);
  assert.equal(run('git', ['commit', '-q', '--no-verify', '-am', 'Note c']).status, 0);
  writeFileSync(path.join(dir, 'c.js'), 'export const c = 1; // release trains\n');
  assert.equal(run('git', ['commit', '-q', '--no-verify', '-am', 'Reword the note on c']).status, 0);
  const reworded = run('git', ['push', '-q', 'origin', 'main']);
  assert.notEqual(reworded.status, 0, 'every pushed commit is checked for planning words');
  assert.match(`${reworded.stdout}${reworded.stderr}`, /:c\.js:1 {2}plan-id/);
});

test('--workspace and --redact work on a folder without git and print no values', async () => {
  const cwd = makeRepo();
  const dir = tempDir('cms-scan-folder-');
  writeFileSync(path.join(dir, 'notes.txt'), `key ${FAKE_ANTHROPIC}\n`);
  const scan = await runScan(['--workspace', dir], { cwd, env: NO_ENV(cwd) });
  assert.equal(scan.code, 1);
  assert.match(scan.out, /^notes\.txt:1 {2}anthropic-key$/m);
  const dry = await runScan(['--redact', dir], { cwd, env: NO_ENV(cwd) });
  assert.equal(dry.code, 1);
  assert.equal(readFileSync(path.join(dir, 'notes.txt'), 'utf8'), `key ${FAKE_ANTHROPIC}\n`);
  const backups = tempDir('cms-scan-backups-');
  const applied = await runScan(['--redact', dir, '--apply'], { cwd, env: { ...NO_ENV(cwd), ASOLDI_REDACT_BACKUPS: backups } });
  assert.equal(applied.code, 0);
  assert.equal(readFileSync(path.join(dir, 'notes.txt'), 'utf8'), 'key <redacted:anthropic-key>\n');
  assert.equal(existsSync(path.join(dir, 'notes.txt.bak-redact')), false, 'the original is kept outside the folder');
  const [folder] = readdirSync(backups);
  assert.equal(readFileSync(path.join(backups, folder, 'notes.txt.bak-redact'), 'utf8'), `key ${FAKE_ANTHROPIC}\n`);
  for (const out of [scan.out, dry.out, applied.out]) assert.equal(out.includes(FAKE_ANTHROPIC), false);
});

test('--workspace and --redact read UTF-16 text, list what they did not read and exit 3 when that is all; --allow-skipped accepts it', async () => {
  const cwd = makeRepo();
  const dir = tempDir('cms-scan-utf16-');
  const env = NO_ENV(cwd);
  writeFileSync(path.join(dir, 'ps-out.txt'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(`key ${FAKE_ANTHROPIC}\r\n`, 'utf16le')]));
  const found = await runScan(['--workspace', dir], { cwd, env });
  assert.equal(found.code, 1, found.out);
  assert.match(found.out, /^ps-out\.txt:1 {2}anthropic-key$/m);
  const applied = await runScan(['--redact', dir, '--apply'], { cwd, env: { ...env, ASOLDI_REDACT_BACKUPS: tempDir('cms-scan-utf16-b-') } });
  assert.equal(applied.code, 0, applied.out);
  const after = readFileSync(path.join(dir, 'ps-out.txt'));
  assert.deepEqual([...after.subarray(0, 2)], [0xff, 0xfe]);
  assert.equal(after.subarray(2).toString('utf16le'), 'key <redacted:anthropic-key>\r\n');

  writeFileSync(path.join(dir, 'blob.bin'), Buffer.concat([Buffer.from([0, 1, 0, 2]), Buffer.from(FAKE_ANTHROPIC)]));
  const target = tempDir('cms-scan-link-target-');
  writeFileSync(path.join(target, 'k.txt'), `key ${FAKE_ANTHROPIC}\n`);
  let linked = true;
  try {
    symlinkSync(target, path.join(dir, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  } catch {
    linked = false;
  }
  const unread = await runScan(['--workspace', dir], { cwd, env });
  assert.equal(unread.code, 3, unread.out);
  assert.match(unread.out, /^blob\.bin {2}not scanned: binary/m);
  if (linked) assert.match(unread.out, /^linked {2}not scanned: a symbolic link or junction/m);
  assert.match(unread.out, /not proven clean/);
  assert.equal((await runScan(['--workspace', dir, '--allow-skipped'], { cwd, env })).code, 0);
  assert.equal((await runScan(['--redact', dir], { cwd, env })).code, 3);
  for (const out of [found.out, applied.out, unread.out]) assert.equal(out.includes(FAKE_ANTHROPIC), false);
});

test('--redact keeps every byte of a Latin-1 file it does not replace', async () => {
  const cwd = makeRepo();
  const dir = tempDir('cms-scan-latin1-');
  // 'Bjørn Ærlig' in Latin-1: 0xF8 and 0xC6 are not UTF-8.
  const latin1 = (text) => Buffer.from(text, 'latin1');
  const original = latin1(`Bjørn Ærlig;key ${FAKE_ANTHROPIC}\r\n`);
  writeFileSync(path.join(dir, 'export.csv'), original);
  const applied = await runScan(['--redact', dir, '--apply'], { cwd, env: { ...NO_ENV(cwd), ASOLDI_REDACT_BACKUPS: tempDir('cms-scan-latin1-b-') } });
  assert.equal(applied.code, 0, applied.out);
  assert.deepEqual(readFileSync(path.join(dir, 'export.csv')), latin1('Bjørn Ærlig;key <redacted:anthropic-key>\r\n'));
});

test('this test file holds no key-shaped text, also under a vendored path with no allowlist', () => {
  const lines = readFileSync(fileURLToPath(import.meta.url), 'utf8').split(/\r?\n/);
  const findings = lib.scanLines('templates/site/vendor/client-cms/test/secret-scan.test.js', lines, {});
  assert.deepEqual(findings.filter((f) => !lib.PII_RULE_IDS.has(f.rule) && !lib.PLAN_RULE_IDS.has(f.rule)), [], 'no secret rule matches');
  // The same text with the key written out does match (negative control for the scan itself).
  const literal = [{ line: 1, text: `const k = '${FAKE_ANTHROPIC}';` }];
  assert.ok(lib.scanLines('x/secret-scan.test.js', literal, {}).some((f) => f.rule === 'anthropic-key'));
});
