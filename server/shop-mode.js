/**
 * The shop mode: `sell` (the shop takes orders), `display` (products are shown, nothing is bought),
 * `closed` (the shop is not open yet) or `none` (no shop).
 *
 * The mode lives in its own file, {dataPath}/cms/shop-mode.json, that older CMS versions never read or
 * write. A rollback to such a version followed by an admin save therefore cannot reset it.
 *
 * Which mode applies, in this order:
 *  1. the file;
 *  2. the `shop.mode` settings section a version without this store kept for later (site-settings.json);
 *  3. `sell` for a version 1 seed or a site without a seed setup (today's behaviour);
 *  4. `closed` for a version 2 seed whose setup is an e-commerce plan and names no mode;
 *  5. `sell`.
 * The settings applier (settings-spec.js) writes the file when a `shop.mode` section arrives; the owner's own
 * change goes through `write` and is stamped as an edit, so a later spec reports a conflict instead of
 * overwriting it.
 */
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { writeJsonAtomic } from './atomic-write.js';
import { isShopSetup } from './setup-source.js';

/** The modes the file may hold. */
export const SHOP_MODE_VALUES = Object.freeze(['sell', 'display', 'closed', 'none']);

/** {dataPath}/cms/shop-mode.json */
export function shopModePath(dataPath) {
    return join(String(dataPath || ''), 'cms', 'shop-mode.json');
}

function validMode(value) {
    const mode = String((value && typeof value === 'object' ? value.mode : value) || '').trim();
    return SHOP_MODE_VALUES.includes(mode) ? mode : '';
}

/** True when the mode lets a visitor buy. Anything else (display, closed, none) refuses a purchase. */
export function modeSells(mode) {
    return mode === 'sell';
}

/**
 * The shop mode store of one site. `seed()` returns the normalized seed, `siteSettings` is the
 * site-settings store (createSiteSettings) for the section an older version kept.
 */
export function createShopMode({ dataPath, seed = () => null, siteSettings = null, clock = () => Date.now() } = {}) {
    const file = shopModePath(dataPath);

    /** The file's row { mode, at, source, rev, by }, or null. */
    function read() {
        try {
            if (!existsSync(file))
                return null;
            const raw = JSON.parse(readFileSync(file, 'utf8'));
            const mode = validMode(raw);
            return mode ? { mode, at: String(raw.at || ''), source: String(raw.source || ''), rev: Number(raw.rev) || 0, by: String(raw.by || '') } : null;
        }
        catch {
            return null;
        }
    }

    /** Save the mode. Throws on a value that is not a mode. */
    function write(value, { source = 'admin', rev = 0, by = '' } = {}) {
        const mode = validMode(value);
        if (!mode)
            throw new Error(`Unknown shop mode ${JSON.stringify(value)}.`);
        const row = { mode, at: new Date(clock()).toISOString(), source: String(source).slice(0, 20), rev: Number(rev) || 0, by: String(by || '').slice(0, 80) };
        writeJsonAtomic(file, row);
        return row;
    }

    /** { mode, source }: the mode that applies and where it came from (file, section, default-v1, default-closed, default). */
    function resolve() {
        const stored = read();
        if (stored)
            return { mode: stored.mode, source: 'file' };
        const kept = validMode(siteSettings?.read?.()?.['shop.mode']);
        if (kept)
            return { mode: kept, source: 'section' };
        const current = seed();
        const closedByDefault = Number(current?.version) >= 2 && current?.setup && isShopSetup(current.setup);
        return closedByDefault ? { mode: 'closed', source: 'default-closed' } : { mode: 'sell', source: current && Number(current.version) >= 2 ? 'default' : 'default-v1' };
    }

    /** The settings-spec section handler: the applier writes the file. */
    const section = {
        apply: (value, ctx = {}) => {
            write(value, { source: ctx.source || 'spec', rev: ctx.rev || 0 });
        },
        read: () => {
            const stored = read();
            return stored ? { mode: stored.mode } : undefined;
        },
    };

    return { read, write, resolve, mode: () => resolve().mode, section };
}
