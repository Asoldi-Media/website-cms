/**
 * One boot migration. Categories gain parentId and handle. Nothing is renamed or removed,
 * and products.json is not read or written. A second run finds nothing to add and does not write.
 */
import { withCategoryFields } from '../categories.js';

/** @type {{id: string, train: string, description: string, run: Function}} */
export const migration = {
    id: '2.4.0-categories-v2',
    train: '2.4.0',
    description: 'Add a parent and a handle to each category. Products stay as they are.',
    /**
     * @param {{readJson: Function, writeJson: Function}} ctx
     * @returns {{changed: number}}
     */
    run(ctx) {
        const raw = ctx.readJson('categories.json', null);
        const { changed, rows } = withCategoryFields(raw);
        if (!changed)
            return { changed: 0 };
        ctx.writeJson('categories.json', rows);
        return { changed };
    },
};
