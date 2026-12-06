/**
 * One boot migration. Each post gains categories, tags and a reading time.
 * The original posts file is copied once, byte for byte, so it can be put back.
 */
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { writeFileAtomic } from '../atomic-write.js';
import { normalizePostV2 } from '../posts/model.js';

const COPY_NAME = 'posts.v1-copy.json';

function cmsDirOf(ctx) {
    return ctx.cmsDir || join(ctx.dataPath, 'cms');
}

function postsPath(ctx) {
    return join(cmsDirOf(ctx), 'posts.json');
}

function copyPath(ctx) {
    return join(cmsDirOf(ctx), COPY_NAME);
}

/** Keep the original file bytes the first time posts change. An existing copy is left as it is. */
function saveCopyOnce(ctx) {
    const dest = copyPath(ctx);
    if (existsSync(dest))
        return;
    writeFileAtomic(dest, readFileSync(postsPath(ctx)));
}

/**
 * Put posts.json back from the stored copy, byte for byte. Nothing is written when there is no copy.
 * @param {{cmsDir?: string, dataPath?: string}} ctx
 * @returns {{restored: boolean}}
 */
export function reverse(ctx) {
    const src = copyPath(ctx);
    if (!existsSync(src))
        return { restored: false };
    writeFileAtomic(postsPath(ctx), readFileSync(src));
    return { restored: true };
}

/** @type {{id: string, train: string, description: string, run: Function, reverse: Function}} */
export const migration = {
    id: '2.4.0-posts-v2',
    train: '2.4.0',
    description: 'Add categories, tags and a reading time to each post, and save the original posts file once so it can be put back.',
    /**
     * Rewrite posts.json through the current post normaliser. A second run finds nothing to change and does not write.
     * @param {{readJson: Function, writeJson: Function, cmsDir?: string, dataPath?: string}} ctx
     * @returns {{changed: number}}
     */
    run(ctx) {
        const raw = ctx.readJson('posts.json', null);
        if (!Array.isArray(raw))
            return { changed: 0 };
        const next = raw.map((row) => normalizePostV2(row)).filter((row) => row && row.id);
        const same = next.length === raw.length && next.every((row, index) => JSON.stringify(row) === JSON.stringify(raw[index]));
        if (same)
            return { changed: 0 };
        saveCopyOnce(ctx);
        ctx.writeJson('posts.json', next);
        const changed = next.length === raw.length
            ? next.filter((row, index) => JSON.stringify(row) !== JSON.stringify(raw[index])).length
            : Math.max(next.length, raw.length);
        return { changed };
    },
    reverse,
};
