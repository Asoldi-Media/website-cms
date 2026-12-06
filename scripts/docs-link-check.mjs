/**
 * Check README.md and docs markdown for relative links and /api/cms endpoints.
 * No network. Prints `links checked N, endpoints checked M, failures K` and exits 1 when K > 0 or N == 0.
 *
 * Usage: node scripts/docs-link-check.mjs [root]
 *
 * Routes come from server/feature-routes.js. Documented paths drop the `/api/cms` mount the same
 * way that file stores them (Express `req.path` after the mount), then `routeFeatureFor` matches
 * a `:param` by position and a `USE` prefix.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { routeFeatureFor } from '../server/feature-routes.js';

const SCRIPT_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
const METHOD_RE = new RegExp(`\\b(${METHODS.join('|')})\\s+(\\/api\\/cms\\/[^\\s\`'"<>)\\]]+)`, 'g');
const PATH_RE = /`(\/api\/cms\/[^`\s]+)`/g;
const LINK_RE = /!?\[(?:[^\]\\]|\\.)*\]\(\s*<?([^)\s>]+)>?(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;
const PUNCT = /[\u2000-\u206F\u2E00-\u2E7F\\'!"#$%&()*+,./:;<=>?@[\]^`{|}~]/g;

/** GitHub heading slug. Letters outside ASCII, including æ, ø and å, stay. */
export function headingSlug(text) {
    return String(text || '')
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/`([^`]*)`/g, '$1')
        .replace(/<[^>]+>/g, '')
        .replace(/[*_]+/g, '')
        .toLowerCase()
        .trim()
        .replace(PUNCT, '')
        .replace(/\s/g, '-');
}

/** Slugs for ATX headings, with GitHub's `-1`, `-2` suffix on repeats. Skips fenced code. */
export function headingSlugs(markdown) {
    const slugs = [];
    const seen = new Map();
    let fence = '';
    for (const line of String(markdown).split('\n')) {
        const mark = fenceMark(line);
        if (mark) {
            if (!fence) fence = mark;
            else if (mark[0] === fence[0] && mark.length >= fence.length) fence = '';
            continue;
        }
        if (fence) continue;
        const heading = /^(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/.exec(line);
        if (!heading) continue;
        const base = headingSlug(heading[2]);
        const n = seen.get(base) || 0;
        seen.set(base, n + 1);
        slugs.push(n === 0 ? base : `${base}-${n}`);
    }
    return slugs;
}

function fenceMark(line) {
    const match = /^( {0,3})(`{3,}|~{3,})/.exec(line);
    return match ? match[2] : '';
}

function walkMd(dir, out) {
    for (const name of readdirSync(dir)) {
        const full = path.join(dir, name);
        const st = statSync(full);
        if (st.isDirectory()) walkMd(full, out);
        else if (name.endsWith('.md')) out.push(full);
    }
    return out;
}

function filesOf(root) {
    const readme = path.join(root, 'README.md');
    const docs = path.join(root, 'docs');
    const out = [];
    try {
        if (statSync(readme).isFile()) out.push(readme);
    } catch { /* no readme */ }
    try {
        if (statSync(docs).isDirectory()) walkMd(docs, out);
    } catch { /* no docs */ }
    return out;
}

/** Drop a query, a fragment and a trailing optional `[?...`, then the mount prefix. */
export function endpointPath(raw) {
    let value = String(raw || '');
    const cut = value.search(/[?#[]/);
    if (cut >= 0) value = value.slice(0, cut);
    value = value.replace(/[.,;:]+$/, '');
    if (value.length > 1 && value.endsWith('/')) value = value.slice(0, -1);
    if (value === '/api/cms') return '/';
    if (value.startsWith('/api/cms/')) return value.slice('/api/cms'.length);
    return value;
}

function knownEndpoint(method, raw) {
    const target = endpointPath(raw);
    if (!target.startsWith('/')) return false;
    if (method) return routeFeatureFor(method, target) !== null;
    return METHODS.some((item) => routeFeatureFor(item, target) !== null);
}

function overlaps(spans, start, end) {
    return spans.some((span) => start < span.end && end > span.start);
}

function endpointsIn(text) {
    const found = [];
    const spans = [];
    for (const match of text.matchAll(METHOD_RE)) {
        const start = match.index;
        const end = start + match[0].length;
        spans.push({ start, end });
        found.push({ method: match[1], path: match[2], index: start });
    }
    for (const match of text.matchAll(PATH_RE)) {
        const start = match.index;
        const end = start + match[0].length;
        if (overlaps(spans, start, end)) continue;
        found.push({ method: '', path: match[1], index: start });
    }
    return found;
}

function lineAt(text, index) {
    let line = 1;
    for (let i = 0; i < index && i < text.length; i += 1) {
        if (text[i] === '\n') line += 1;
    }
    return line;
}

/** Mask fenced code so markdown links inside an example are not links. Endpoints stay. */
function withoutFences(text) {
    let fence = '';
    return text.split('\n').map((line) => {
        const mark = fenceMark(line);
        if (mark) {
            if (!fence) fence = mark;
            else if (mark[0] === fence[0] && mark.length >= fence.length) fence = '';
            return '';
        }
        return fence ? '' : line;
    }).join('\n');
}

function isExternal(href) {
    return /^(https?:)?\/\//i.test(href) || /^https?:/i.test(href);
}

/**
 * @param {string} root
 * @returns {{ links: number, endpoints: number, failures: { file: string, line: number, message: string }[] }}
 */
export function checkDocs(root) {
    const failures = [];
    let links = 0;
    let endpoints = 0;
    const slugCache = new Map();
    const slugsOf = (file) => {
        if (!slugCache.has(file)) {
            let text = '';
            try { text = readFileSync(file, 'utf8'); } catch { text = ''; }
            slugCache.set(file, new Set(headingSlugs(text)));
        }
        return slugCache.get(file);
    };
    for (const file of filesOf(root)) {
        const text = readFileSync(file, 'utf8');
        const rel = path.relative(root, file).split(path.sep).join('/');
        const visible = withoutFences(text);
        for (const match of visible.matchAll(LINK_RE)) {
            const href = match[1];
            if (!href || /^(mailto:|tel:|javascript:)/i.test(href)) continue;
            links += 1;
            const line = lineAt(visible, match.index);
            if (isExternal(href)) continue;
            let hash = '';
            let pathPart = href;
            const hashAt = href.indexOf('#');
            if (hashAt >= 0) {
                pathPart = href.slice(0, hashAt);
                hash = decodeHash(href.slice(hashAt + 1));
            }
            let target = file;
            if (pathPart) {
                let decoded = pathPart;
                try { decoded = decodeURIComponent(pathPart); } catch { /* keep raw */ }
                target = path.resolve(path.dirname(file), decoded);
            }
            let exists = false;
            try { exists = statSync(target).isFile() || statSync(target).isDirectory(); } catch { exists = false; }
            if (!exists) {
                failures.push({ file: rel, line, message: `missing file ${href}` });
                continue;
            }
            if (hash && statSync(target).isFile()) {
                if (!slugsOf(target).has(headingSlug(hash).replace(PUNCT, '').replace(/\s/g, '-'))) {
                    // The fragment is already a slug. Compare it to the heading slugs as written.
                    if (!slugsOf(target).has(hash.toLowerCase()))
                        failures.push({ file: rel, line, message: `missing heading #${hash}` });
                }
            }
        }
        for (const endpoint of endpointsIn(text)) {
            endpoints += 1;
            if (!knownEndpoint(endpoint.method, endpoint.path)) {
                const label = endpoint.method ? `${endpoint.method} ${endpoint.path}` : endpoint.path;
                failures.push({ file: rel, line: lineAt(text, endpoint.index), message: `unknown endpoint ${label}` });
            }
        }
    }
    return { links, endpoints, failures };
}

function decodeHash(value) {
    try { return decodeURIComponent(value); } catch { return value; }
}

function main() {
    const root = path.resolve(process.argv[2] || SCRIPT_ROOT);
    const result = checkDocs(root);
    for (const failure of result.failures)
        console.log(`${failure.file}:${failure.line}: ${failure.message}`);
    console.log(`links checked ${result.links}, endpoints checked ${result.endpoints}, failures ${result.failures.length}`);
    if (result.failures.length > 0 || result.links === 0) process.exit(1);
}

const ranDirect = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (ranDirect) main();
