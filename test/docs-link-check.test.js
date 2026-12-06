import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(root, 'scripts', 'docs-link-check.mjs');

function run(dir) {
    return spawnSync(process.execPath, [script, dir], { encoding: 'utf8' });
}

function summary(output) {
    const line = String(output || '').trim().split('\n').pop();
    const match = /^links checked (\d+), endpoints checked (\d+), failures (\d+)$/.exec(line);
    return match && { links: Number(match[1]), endpoints: Number(match[2]), failures: Number(match[3]) };
}

/** README, docs, and the files those docs link outside docs/. */
function copyDocs(dir) {
    cpSync(path.join(root, 'README.md'), path.join(dir, 'README.md'));
    cpSync(path.join(root, 'CHANGELOG.md'), path.join(dir, 'CHANGELOG.md'));
    cpSync(path.join(root, 'CONTEXT.md'), path.join(dir, 'CONTEXT.md'));
    cpSync(path.join(root, 'docs'), path.join(dir, 'docs'), { recursive: true });
    mkdirSync(path.join(dir, 'server'), { recursive: true });
    mkdirSync(path.join(dir, 'test', 'fixtures'), { recursive: true });
    for (const file of ['server/feature-tree.json', 'server/features.js', 'server/migrations.js'])
        cpSync(path.join(root, file), path.join(dir, file));
    cpSync(path.join(root, 'test/fixtures/feature-matrix.json'), path.join(dir, 'test/fixtures/feature-matrix.json'));
}

function appendLine(file, line) {
    const text = readFileSync(file, 'utf8');
    const next = text.endsWith('\n') ? `${text}${line}\n` : `${text}\n${line}\n`;
    writeFileSync(file, next);
    return next.split('\n').length - 1;
}

test('docs link check: the real docs have links, endpoints and no failures', () => {
    const result = run(root);
    const counts = summary(result.stdout);
    assert.ok(counts, result.stdout);
    assert.equal(result.status, 0, result.stdout);
    assert.ok(counts.links > 0, `links ${counts.links}`);
    assert.ok(counts.endpoints > 0, `endpoints ${counts.endpoints}`);
    assert.equal(counts.failures, 0);
});

test('docs link check: one planted dead relative link is the only failure and names the file and line', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'docs-link-dead-'));
    try {
        copyDocs(dir);
        const file = path.join(dir, 'docs', 'performance.md');
        const line = appendLine(file, '[Missing page](./no-such-doc.md)');
        const result = run(dir);
        const counts = summary(result.stdout);
        assert.equal(result.status, 1);
        assert.equal(counts.failures, 1, result.stdout);
        assert.match(result.stdout, new RegExp(`docs/performance\\.md:${line}:`));
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('docs link check: one planted unknown endpoint is the only failure and names the file and line', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'docs-link-endpoint-'));
    try {
        copyDocs(dir);
        const file = path.join(dir, 'docs', 'performance.md');
        const line = appendLine(file, 'GET /api/cms/zzz-not-registered');
        const result = run(dir);
        const counts = summary(result.stdout);
        assert.equal(result.status, 1);
        assert.equal(counts.failures, 1, result.stdout);
        assert.match(result.stdout, new RegExp(`docs/performance\\.md:${line}:`));
        assert.match(result.stdout, /zzz-not-registered/);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
