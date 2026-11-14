/**
 * The saved legal pages: for each kind the versions generated so far (at most 20, kept as evidence), and the
 * owner's own extra text for each page.
 *
 * {dataPath}/cms/legal.json
 *   { v: 1, nextVersion: { terms: n, ... }, extra: { terms, privacy, cookies },
 *     pages: { terms: [ { version, hash, at, language, title, html } ], ... } }
 *
 * A version number only goes up: when old versions are dropped past the 20th, the next version still follows
 * the last one. A new version is saved only when the inputs hash of the page changed.
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { writeJsonAtomic } from '../atomic-write.js';
import { LEGAL_KINDS } from './inputs.js';

export const MAX_VERSIONS = 20;
const EXTRA_MAX = 4000;

export function legalStatePath(dataPath) {
    return join(String(dataPath || ''), 'cms', 'legal.json');
}

function emptyState() {
    return { v: 1, nextVersion: {}, extra: { terms: '', privacy: '', cookies: '' }, pages: {} };
}

function read(file) {
    try {
        const raw = JSON.parse(readFileSync(file, 'utf8'));
        if (!raw || typeof raw !== 'object') return emptyState();
        const state = emptyState();
        for (const kind of LEGAL_KINDS) {
            state.extra[kind] = typeof raw.extra?.[kind] === 'string' ? raw.extra[kind].slice(0, EXTRA_MAX) : '';
            const rows = Array.isArray(raw.pages?.[kind]) ? raw.pages[kind] : [];
            state.pages[kind] = rows.filter((row) => row && Number.isInteger(row.version) && typeof row.hash === 'string' && typeof row.html === 'string').slice(-MAX_VERSIONS);
            const last = state.pages[kind].at(-1)?.version || 0;
            state.nextVersion[kind] = Math.max(Number(raw.nextVersion?.[kind]) || 0, last + 1, 1);
        }
        return state;
    } catch {
        const state = emptyState();
        for (const kind of LEGAL_KINDS) {
            state.pages[kind] = [];
            state.nextVersion[kind] = 1;
        }
        return state;
    }
}

export function createLegalStore({ dataPath, clock = () => Date.now() } = {}) {
    const file = legalStatePath(dataPath);

    function save(state) {
        mkdirSync(dirname(file), { recursive: true });
        writeJsonAtomic(file, state);
    }

    return {
        path: file,
        /** The latest saved version of a page, or null. */
        latest(kind) {
            return read(file).pages[kind]?.at(-1) || null;
        },
        /** Saved versions, newest first, without the page text. */
        history(kind) {
            return [...(read(file).pages[kind] || [])].reverse().map(({ version, hash, at, language, title }) => ({ version, hash, at, language, title }));
        },
        /** One saved version with its text, or null. */
        version(kind, number) {
            return (read(file).pages[kind] || []).find((row) => row.version === Number(number)) || null;
        },
        extra() {
            return { ...read(file).extra };
        },
        /** Replace the owner's extra text for the given kinds. Returns the stored values. */
        setExtra(values = {}) {
            const state = read(file);
            for (const kind of LEGAL_KINDS) {
                if (typeof values[kind] === 'string') state.extra[kind] = values[kind].replace(/\r\n/g, '\n').trim().slice(0, EXTRA_MAX);
            }
            save(state);
            return { ...state.extra };
        },
        /**
         * Save a new version of `kind` when `hash` differs from the latest one. Returns { changed, version }.
         */
        record(kind, { hash, html, title, language }) {
            const state = read(file);
            const list = state.pages[kind];
            const last = list.at(-1);
            if (last && last.hash === hash) return { changed: false, version: last.version, at: last.at };
            const version = state.nextVersion[kind];
            const at = new Date(clock()).toISOString();
            list.push({ version, hash, at, language, title, html });
            state.pages[kind] = list.slice(-MAX_VERSIONS);
            state.nextVersion[kind] = version + 1;
            save(state);
            return { changed: true, version, at };
        },
    };
}
