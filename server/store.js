/** JSON files for users, catalog, orders, leads, posts, and settings under dataPath/cms. */
import { readFileSync, existsSync, mkdirSync } from 'fs';
import { join } from 'path';
import bcrypt from 'bcryptjs';
import { assignHandles, inputText, nextHandle, normalizeCategory, normalizePrice, normalizeProduct, pruneProductRefs, slugifyHandle, upgradeLegacyProduct } from './catalog.js';
import { categoryHandle, categoryTreeError, takenCategorySlugs } from './categories.js';
import { collectionHandle, findCollection, normalizeCollection, takenCollectionSlugs, validateCollectionRules } from './collections.js';
import { applyCustomValues, validateCustomFieldList } from './custom-fields.js';
import { normalizeOrder, normalizeSettings } from './orders.js';
import { filterLeads, normalizeLead, normalizeList, slugifyListName } from './leads.js';
import { normalizePost, publishDuePost, slugify as slugifyPost } from './blog.js';
import { pushRevision } from './posts/revisions.js';
import { normalizeRank, normalizeUserLang, publicUser } from './ranks.js';
import { normalizeAnalytics } from './analytics.js';
import { normalizePayments } from './payments.js';
import { normalizeSubmission } from './forms.js';
import { appendPriceLog } from './shop/product.js';
import { writeJsonAtomic } from './atomic-write.js';
const SALT_ROUNDS = 12;
/** CMS JSON store for one site data directory. */
export function createStore(dataPath) {
    const dir = join(dataPath, 'cms');
    const USERS_PATH = join(dir, 'users.json');
    const ADMIN_PATH = join(dir, 'admin.json');
    const PRODUCTS_PATH = join(dir, 'products.json');
    const CATEGORIES_PATH = join(dir, 'categories.json');
    const COLLECTIONS_PATH = join(dir, 'collections.json');
    const CUSTOM_FIELDS_PATH = join(dir, 'custom-fields.json');
    const ORDERS_PATH = join(dir, 'orders.json');
    const SETTINGS_PATH = join(dir, 'settings.json');
    const LISTS_PATH = join(dir, 'lists.json');
    const LEADS_PATH = join(dir, 'leads.json');
    const POSTS_PATH = join(dir, 'posts.json');
    const BLOG_PULL_TOMBSTONES_PATH = join(dir, 'blog-queue-tombstones.json');
    const BLOG_AUTO_PATH = join(dir, 'blog-auto.json');
    const BLOG_PULL_TOMBSTONE_MS = 365 * 24 * 60 * 60 * 1000;
    const ANALYTICS_PATH = join(dir, 'analytics.json');
    const PAYMENTS_PATH = join(dir, 'payments.json');
    const SUBMISSIONS_PATH = join(dir, 'submissions.json'); // inbox-type form submissions
    /** Optional rules for posts (regulated sites): set by setPostRules, see server/regulated.js. */
    let postRules = null;
    function ensureDir() {
        if (!existsSync(dir))
            mkdirSync(dir, { recursive: true });
    }
    function readJson(path, fallback) {
        ensureDir();
        if (!existsSync(path))
            return fallback;
        try {
            return JSON.parse(readFileSync(path, 'utf8'));
        }
        catch {
            return fallback;
        }
    }
    function writeJson(path, value) {
        ensureDir();
        // Temp file + rename (atomic-write.js): a crash or a killed process never leaves half a JSON file.
        writeJsonAtomic(path, value);
    }
    function normalizeStoredUser(raw) {
        if (!raw || typeof raw !== 'object')
            return null;
        const createdAt = raw.createdAt || new Date().toISOString();
        const lang = normalizeUserLang(raw.lang);
        return {
            id: String(raw.id || ''),
            username: String(raw.username || '').trim(),
            passwordHash: String(raw.passwordHash || ''),
            name: String(raw.name || '').trim(),
            email: String(raw.email || '').trim().toLowerCase(),
            avatarUrl: String(raw.avatarUrl || '').trim(),
            rank: normalizeRank(raw.rank),
            // Stored only once the user picks an admin language, so older files stay as they were.
            ...(lang ? { lang } : {}),
            createdAt,
        };
    }
    function readUsers() {
        return (readJson(USERS_PATH, []) || []).map(normalizeStoredUser).filter((user) => user && user.id);
    }
    function writeUsers(users) {
        writeJson(USERS_PATH, users.map(normalizeStoredUser).filter(Boolean));
    }
    function readAdmin() {
        return readJson(ADMIN_PATH, null);
    }
    function writeAdmin(admin) {
        writeJson(ADMIN_PATH, admin);
    }
    /** { lang } when the owner has chosen an admin language, else {} (a new password keeps the choice). */
    function adminLangField(admin) {
        const lang = normalizeUserLang(admin?.lang);
        return lang ? { lang } : {};
    }
    function migrateProducts(raw) {
        const rows = Array.isArray(raw) ? raw : [];
        const migrated = [];
        let changed = false;
        for (const row of rows) {
            const product = normalizeProduct(row);
            if (!product || !product.id) {
                changed = true;
                continue;
            }
            migrated.push(product);
            if (product.categoryId !== (row.categoryId || '') ||
                product.allergens !== (row.allergens || '') ||
                product.subtitle !== (row.subtitle || '') ||
                JSON.stringify(product.bullets) !== JSON.stringify(Array.isArray(row.bullets) ? row.bullets : []) ||
                product.cta !== (row.cta || '') ||
                product.updatedAt !== row.updatedAt) {
                changed = true;
            }
        }
        return { products: migrated, changed };
    }
    function readProducts() {
        const { products, changed } = migrateProducts(readJson(PRODUCTS_PATH, []));
        if (changed)
            writeJson(PRODUCTS_PATH, products);
        return pruneProductRefs(assignHandles(products));
    }
    function takenHandles(products, exceptId) {
        const used = new Set();
        for (const product of products) {
            if (!product || product.id === exceptId)
                continue;
            if (product.handle)
                used.add(product.handle);
            if (product.id)
                used.add(product.id);
        }
        return used;
    }
    function writeProducts(products) {
        writeJson(PRODUCTS_PATH, products.map((row) => normalizeProduct(row)).filter(Boolean));
    }
    function migrateCategories(raw) {
        const rows = Array.isArray(raw) ? raw : [];
        return rows.map((row) => normalizeCategory(row)).filter((row) => row && row.id);
    }
    function readCategories() {
        const categories = migrateCategories(readJson(CATEGORIES_PATH, []));
        return categories.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
    }
    function writeCategories(categories) {
        writeJson(CATEGORIES_PATH, categories.map((row) => normalizeCategory(row)).filter(Boolean));
    }
    function nextId() {
        return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    }
    function revisionAuthor(author) {
        return String(author?.id || author?.userId || '');
    }
    /** categoryId and categoryIds, with the legacy id kept first when it was missing from the list. */
    function productCategoryIds(product) {
        const ids = Array.isArray(product?.categoryIds) ? product.categoryIds.filter(Boolean) : [];
        if (product?.categoryId && !ids.includes(product.categoryId))
            return [product.categoryId, ...ids];
        return ids;
    }
    function readCollections() {
        const rows = readJson(COLLECTIONS_PATH, []);
        return (Array.isArray(rows) ? rows : [])
            .map((row) => normalizeCollection(row))
            .filter(Boolean)
            .sort((a, b) => a.sortOrder - b.sortOrder || a.title.localeCompare(b.title));
    }
    function writeCollections(collections) {
        writeJson(COLLECTIONS_PATH, collections.map((row) => normalizeCollection(row)).filter(Boolean));
    }
    function customFieldDefinitions() {
        const raw = readJson(CUSTOM_FIELDS_PATH, null);
        if (!Array.isArray(raw) || !raw.length)
            return null;
        const parsed = validateCustomFieldList(raw);
        return parsed.ok ? parsed.definitions : null;
    }
    function checkedCustom(custom) {
        const definitions = customFieldDefinitions();
        if (!definitions)
            return { ok: true };
        const applied = applyCustomValues(custom, definitions);
        if (!applied.ok)
            return { ok: false, status: 422, error: 'Invalid custom fields', errors: applied.errors };
        return { ok: true, custom: applied.custom };
    }
    function collectionRules(input) {
        if (input.rules === undefined)
            return { ok: true, rules: { match: 'all', conditions: [] } };
        return validateCollectionRules(input.rules);
    }
    function collectionSlug(input, rows, exceptId) {
        const used = takenCollectionSlugs(rows, exceptId);
        if (input.handle == null || String(input.handle).trim() === '')
            return { ok: true, handle: collectionHandle(input.title, used) };
        const slug = slugifyHandle(input.handle);
        if (!slug)
            return { ok: false, error: 'Invalid handle' };
        return { ok: true, handle: used.has(slug) ? collectionHandle(slug, used) : slug };
    }
    return {
        async hashPassword(plain) {
            return bcrypt.hash(plain, SALT_ROUNDS);
        },
        async verifyPassword(plain, hash) {
            return bcrypt.compare(plain, hash);
        },
        async getAdmin() {
            return readAdmin();
        },
        /** True when the name is the site admin's or a staff login's (case-insensitive), read now. */
        isKnownUsername(username) {
            const name = String(username || '').trim().toLowerCase();
            if (!name)
                return false;
            const admin = readAdmin();
            if (admin && String(admin.username || '').trim().toLowerCase() === name)
                return true;
            return readUsers().some((u) => String(u.username || '').toLowerCase() === name);
        },
        async setAdminCredentials(username, password) {
            const hash = await this.hashPassword(password);
            writeAdmin({ username, passwordHash: hash, ...adminLangField(readAdmin()) });
        },
        applyAdminHash(username, passwordHash) {
            if (!passwordHash)
                return { ok: false, error: 'Password hash required' };
            const current = readAdmin() || {};
            writeAdmin({
                username: String(username || current.username || 'admin').trim() || 'admin',
                passwordHash,
                ...adminLangField(current),
            });
            return { ok: true };
        },
        /** The site owner's admin language ('nb' or 'en'), kept next to the owner's login. */
        setAdminLang(lang) {
            const current = readAdmin();
            const value = normalizeUserLang(lang);
            if (!current || !value)
                return { ok: false, error: current ? 'Unsupported language' : 'Admin not found' };
            writeAdmin({ ...current, lang: value });
            return { ok: true, lang: value };
        },
        async verifyAdmin(username, password) {
            const admin = readAdmin();
            if (!admin || admin.username !== username)
                return false;
            return this.verifyPassword(password, admin.passwordHash);
        },
        getAllUsers() {
            return readUsers();
        },
        getPublicUsers() {
            return readUsers().map(publicUser);
        },
        getUserById(id) {
            return readUsers().find((u) => u.id === id) || null;
        },
        getUserByUsername(username) {
            return readUsers().find((u) => u.username.toLowerCase() === String(username || '').toLowerCase()) || null;
        },
        async createUser(username, password, extra = {}) {
            const users = readUsers();
            if (users.some((u) => u.username.toLowerCase() === String(username || '').toLowerCase())) {
                return { ok: false, error: 'Username already exists' };
            }
            const id = String(Date.now());
            const passwordHash = await this.hashPassword(password);
            const user = normalizeStoredUser({
                id,
                username,
                passwordHash,
                name: extra.name,
                email: extra.email,
                avatarUrl: extra.avatarUrl,
                rank: extra.rank,
                createdAt: new Date().toISOString(),
            });
            users.push(user);
            writeUsers(users);
            return { ok: true, user: publicUser(user) };
        },
        async updateUser(id, patch = {}) {
            const users = readUsers();
            const i = users.findIndex((u) => u.id === id);
            if (i === -1)
                return { ok: false, error: 'User not found' };
            if (patch.username !== undefined) {
                const newUsername = String(patch.username || '').trim();
                if (!newUsername)
                    return { ok: false, error: 'Username is required' };
                if (users.some((u) => u.username.toLowerCase() === newUsername.toLowerCase() && u.id !== id)) {
                    return { ok: false, error: 'Username already exists' };
                }
                users[i].username = newUsername;
            }
            if (patch.name !== undefined)
                users[i].name = String(patch.name || '').trim();
            if (patch.email !== undefined)
                users[i].email = String(patch.email || '').trim().toLowerCase();
            if (patch.avatarUrl !== undefined)
                users[i].avatarUrl = String(patch.avatarUrl || '').trim();
            if (patch.rank !== undefined)
                users[i].rank = normalizeRank(patch.rank);
            if (patch.lang !== undefined && normalizeUserLang(patch.lang))
                users[i].lang = normalizeUserLang(patch.lang);
            if (patch.password)
                users[i].passwordHash = await this.hashPassword(patch.password);
            writeUsers(users);
            return { ok: true, user: publicUser(users[i]) };
        },
        async updateUserPassword(id, newPassword) {
            return this.updateUser(id, { password: newPassword });
        },
        async updateUserUsername(id, newUsername) {
            return this.updateUser(id, { username: newUsername });
        },
        async deleteUser(id) {
            const users = readUsers();
            const filtered = users.filter((u) => u.id !== id);
            if (filtered.length === users.length)
                return { ok: false, error: 'User not found' };
            writeUsers(filtered);
            return { ok: true };
        },
        async verifyEmployee(username, password) {
            const user = this.getUserByUsername(username);
            if (!user)
                return { ok: false };
            const valid = await this.verifyPassword(password, user.passwordHash);
            return valid
                ? { ok: true, user: { id: user.id, username: user.username, rank: normalizeRank(user.rank), name: user.name, email: user.email } }
                : { ok: false };
        },
        getAllCategories() {
            return readCategories();
        },
        getCategoryById(id) {
            return readCategories().find((category) => category.id === id) || null;
        },
        createCategory(input = {}) {
            const trimmed = String(input?.name || '').trim();
            if (!trimmed)
                return { ok: false, error: 'Category name is required' };
            const categories = readCategories();
            if (categories.some((category) => category.name.toLowerCase() === trimmed.toLowerCase())) {
                return { ok: false, error: 'Category already exists' };
            }
            const now = new Date().toISOString();
            const maxSort = categories.reduce((max, category) => Math.max(max, category.sortOrder || 0), -1);
            const used = takenCategorySlugs(categories);
            let handle;
            if (input.handle == null || String(input.handle).trim() === '')
                handle = categoryHandle(trimmed, used);
            else {
                const slug = slugifyHandle(input.handle);
                if (!slug)
                    return { ok: false, error: 'Invalid handle' };
                handle = used.has(slug) ? categoryHandle(slug, used) : slug;
            }
            const category = normalizeCategory({
                id: nextId(),
                name: trimmed,
                parentId: input.parentId ? String(input.parentId) : null,
                handle,
                sortOrder: Number.isFinite(Number(input.sortOrder)) ? Number(input.sortOrder) : maxSort + 1,
                createdAt: now,
                updatedAt: now,
            });
            const problem = categoryTreeError([...categories, category]);
            if (problem)
                return { ok: false, status: 422, error: problem };
            categories.push(category);
            writeCategories(categories);
            return { ok: true, category };
        },
        updateCategory(id, input = {}) {
            const categories = readCategories();
            const i = categories.findIndex((category) => category.id === id);
            if (i === -1)
                return { ok: false, error: 'Category not found' };
            const body = input && typeof input === 'object' ? input : {};
            const next = categories.map((category) => ({ ...category }));
            const current = next[i];
            if (body.name !== undefined) {
                const trimmed = String(body.name || '').trim();
                if (!trimmed)
                    return { ok: false, error: 'Category name is required' };
                if (next.some((category) => category.name.toLowerCase() === trimmed.toLowerCase() && category.id !== id)) {
                    return { ok: false, error: 'Category already exists' };
                }
                current.name = trimmed;
            }
            if (body.sortOrder !== undefined) {
                current.sortOrder = Number.isFinite(Number(body.sortOrder)) ? Number(body.sortOrder) : current.sortOrder;
            }
            if (Object.prototype.hasOwnProperty.call(body, 'parentId'))
                current.parentId = body.parentId ? String(body.parentId) : null;
            if (Object.prototype.hasOwnProperty.call(body, 'handle')) {
                const slug = slugifyHandle(body.handle);
                if (!slug)
                    return { ok: false, error: 'Invalid handle' };
                const used = takenCategorySlugs(next, id);
                current.handle = used.has(slug) ? categoryHandle(slug, used) : slug;
            }
            current.updatedAt = new Date().toISOString();
            const problem = categoryTreeError(next);
            if (problem)
                return { ok: false, status: 422, error: problem };
            writeCategories(next);
            return { ok: true, category: next[i] };
        },
        deleteCategory(id, { moveTo } = {}) {
            const categories = readCategories();
            if (!categories.some((category) => category.id === id))
                return { ok: false, error: 'Category not found' };
            const products = readProducts();
            const occupied = categories.some((category) => category.parentId === id) || products.some((product) => productCategoryIds(product).includes(id));
            const destination = moveTo == null || moveTo === '' ? '' : String(moveTo);
            if (occupied && !destination)
                return { ok: false, status: 409, error: 'Category has products or subcategories. Pass moveTo to move them.' };
            if (occupied && (destination === id || !categories.some((category) => category.id === destination)))
                return { ok: false, status: 422, error: 'moveTo must be a different category that exists' };
            const now = new Date().toISOString();
            let nextCategories = categories.filter((category) => category.id !== id);
            if (occupied)
                nextCategories = nextCategories.map((category) => (category.parentId === id ? { ...category, parentId: destination, updatedAt: now } : category));
            const problem = categoryTreeError(nextCategories);
            if (problem)
                return { ok: false, status: 422, error: problem };
            let changed = false;
            const nextProducts = products.map((product) => {
                const ids = productCategoryIds(product);
                if (!ids.includes(id))
                    return product;
                const categoryIds = [];
                for (const item of ids) {
                    const nextIdValue = item === id ? destination : item;
                    if (nextIdValue && !categoryIds.includes(nextIdValue))
                        categoryIds.push(nextIdValue);
                }
                changed = true;
                return { ...product, categoryIds, categoryId: categoryIds[0] || '', updatedAt: now };
            });
            writeCategories(nextCategories);
            if (changed)
                writeProducts(nextProducts);
            return { ok: true };
        },
        getAllCollections() {
            return readCollections();
        },
        getCollection(idOrHandle) {
            return findCollection(readCollections(), idOrHandle);
        },
        createCollection(input = {}) {
            const title = String(input?.title || '').trim();
            if (!title)
                return { ok: false, error: 'Title is required' };
            const kind = input.kind === undefined || input.kind === 'manual' ? 'manual' : (input.kind === 'smart' ? 'smart' : '');
            if (!kind)
                return { ok: false, error: 'Invalid kind' };
            if (input.productIds !== undefined && !Array.isArray(input.productIds))
                return { ok: false, status: 422, code: 'invalid_products', error: 'productIds must be a list' };
            const rules = collectionRules(input);
            if (!rules.ok)
                return rules;
            const rows = readCollections();
            const slug = collectionSlug({ ...input, title }, rows);
            if (!slug.ok)
                return slug;
            const now = new Date().toISOString();
            const maxSort = rows.reduce((max, row) => Math.max(max, row.sortOrder || 0), -1);
            const collection = normalizeCollection({
                id: nextId(),
                title,
                kind,
                handle: slug.handle,
                productIds: input.productIds === undefined ? [] : input.productIds,
                rules: rules.rules,
                sortOrder: input.sortOrder !== undefined ? input.sortOrder : maxSort + 1,
                createdAt: now,
                updatedAt: now,
            });
            rows.push(collection);
            writeCollections(rows);
            return { ok: true, collection };
        },
        updateCollection(id, input = {}) {
            const rows = readCollections();
            const i = rows.findIndex((row) => row.id === id);
            if (i === -1)
                return { ok: false, error: 'Collection not found' };
            const body = input && typeof input === 'object' ? input : {};
            const current = { ...rows[i] };
            if (body.title !== undefined) {
                const title = String(body.title || '').trim();
                if (!title)
                    return { ok: false, error: 'Title is required' };
                current.title = title;
            }
            if (body.kind !== undefined) {
                if (body.kind !== 'manual' && body.kind !== 'smart')
                    return { ok: false, error: 'Invalid kind' };
                current.kind = body.kind;
            }
            if (body.rules !== undefined || current.kind === 'smart') {
                const rules = collectionRules({ rules: body.rules !== undefined ? body.rules : current.rules });
                if (!rules.ok)
                    return rules;
                current.rules = rules.rules;
            }
            if (Object.prototype.hasOwnProperty.call(body, 'productIds')) {
                if (!Array.isArray(body.productIds))
                    return { ok: false, status: 422, code: 'invalid_products', error: 'productIds must be a list' };
                current.productIds = body.productIds;
            }
            if (body.sortOrder !== undefined)
                current.sortOrder = Number.isFinite(Number(body.sortOrder)) ? Number(body.sortOrder) : current.sortOrder;
            if (Object.prototype.hasOwnProperty.call(body, 'handle')) {
                const slug = collectionSlug({ handle: body.handle, title: current.title }, rows, id);
                if (!slug.ok)
                    return slug;
                current.handle = slug.handle;
            }
            current.updatedAt = new Date().toISOString();
            const collection = normalizeCollection(current);
            const problem = current.kind === 'smart' ? validateCollectionRules(collection.rules) : { ok: true };
            if (!problem.ok)
                return problem;
            rows[i] = collection;
            writeCollections(rows);
            return { ok: true, collection };
        },
        deleteCollection(id) {
            const rows = readCollections();
            const next = rows.filter((row) => row.id !== id);
            if (next.length === rows.length)
                return { ok: false, error: 'Collection not found' };
            writeCollections(next);
            return { ok: true };
        },
        getCustomFields() {
            const raw = readJson(CUSTOM_FIELDS_PATH, []);
            return Array.isArray(raw) ? raw : [];
        },
        /** Validated definitions, or null when no schema is stored. */
        getCustomFieldSchema() {
            return customFieldDefinitions();
        },
        saveCustomFields(input) {
            const parsed = validateCustomFieldList(input);
            if (!parsed.ok)
                return parsed;
            writeJson(CUSTOM_FIELDS_PATH, parsed.definitions);
            return { ok: true, definitions: parsed.definitions };
        },
        getAllProducts() {
            return readProducts().sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
        },
        getProductById(id) {
            return readProducts().find((p) => p.id === id) || null;
        },
        isHandleAvailable(handle, exceptId) {
            const slug = slugifyHandle(handle);
            if (!slug)
                return false;
            return !takenHandles(readProducts(), exceptId).has(slug);
        },
        suggestHandle(handle, exceptId) {
            return nextHandle(handle, takenHandles(readProducts(), exceptId));
        },
        createProduct(input) {
            const name = inputText(input?.name).trim();
            if (!name)
                return { ok: false, error: 'Product name is required' };
            const products = readProducts();
            const now = new Date().toISOString();
            const maxSort = products.reduce((max, product) => Math.max(max, product.sortOrder || 0), -1);
            const used = takenHandles(products);
            const provided = input && Object.prototype.hasOwnProperty.call(input, 'handle') ? input.handle : undefined;
            let handle;
            if (provided == null || (typeof provided === 'string' && provided.trim() === ''))
                handle = nextHandle(name, used);
            else {
                const slug = slugifyHandle(provided);
                if (!slug)
                    return { ok: false, error: 'Invalid handle', code: 'handle-invalid' };
                if (used.has(slug))
                    return { ok: false, error: 'Handle is taken', code: 'handle-taken', suggestion: nextHandle(slug, used) };
                handle = slug;
            }
            const customCheck = checkedCustom(input?.custom);
            if (!customCheck.ok)
                return customCheck;
            const product = normalizeProduct({
                ...input,
                ...(customCheck.custom !== undefined ? { custom: customCheck.custom } : {}),
                id: nextId(),
                name,
                handle,
                status: input?.status === 'draft' ? 'draft' : 'active',
                productType: input?.productType || input?.layout || '',
                sortOrder: input?.sortOrder !== undefined ? input.sortOrder : maxSort + 1,
                createdAt: now,
                updatedAt: now,
            }, { defaultProductType: input?.productType || input?.defaultProductType || 'normal' });
            product.priceLog = appendPriceLog(null, product);
            products.push(product);
            writeProducts(products);
            return { ok: true, product };
        },
        updateProduct(id, input) {
            const products = readProducts();
            const i = products.findIndex((p) => p.id === id);
            if (i === -1)
                return { ok: false, error: 'Product not found' };
            const current = products[i];
            const body = input && typeof input === 'object' ? input : {};
            let handleHistory = current.handleHistory;
            if (Object.prototype.hasOwnProperty.call(body, 'handle')) {
                const nextSlug = slugifyHandle(body.handle);
                if (!nextSlug)
                    return { ok: false, error: 'Invalid handle', code: 'handle-invalid' };
                const used = takenHandles(products, id);
                if (nextSlug !== current.handle && used.has(nextSlug))
                    return { ok: false, error: 'Handle is taken', code: 'handle-taken', suggestion: nextHandle(nextSlug, used) };
                if (nextSlug !== current.handle && current.handle) {
                    handleHistory = [...(current.handleHistory || []).filter((item) => slugifyHandle(item) !== nextSlug), current.handle];
                }
            }
            const merged = {
                ...current,
                ...body,
                id: current.id,
                name: body.name !== undefined ? body.name : current.name,
                handle: Object.prototype.hasOwnProperty.call(body, 'handle') ? body.handle : current.handle,
                handleHistory,
                createdAt: current.createdAt,
                updatedAt: new Date().toISOString(),
            };
            if (Object.prototype.hasOwnProperty.call(body, 'imageUrl') && !Object.prototype.hasOwnProperty.call(body, 'images')) {
                const url = String(body.imageUrl ?? '');
                const images = (current.images || []).map((image) => ({ ...image }));
                if (!url)
                    images.shift();
                else if (images.length)
                    images[0] = { ...images[0], url };
                else
                    images.push({ url, alt: '' });
                merged.images = images;
                merged.imageUrl = url;
            }
            // A new price without a label (an admin form or the site editor that knows only `price`) must show:
            // the old label would hide it.
            if (Object.prototype.hasOwnProperty.call(body, 'price') && !Object.prototype.hasOwnProperty.call(body, 'priceLabel') &&
                current.priceLabel && normalizePrice(body.price) !== current.price) {
                merged.priceLabel = '';
            }
            if (Object.prototype.hasOwnProperty.call(body, 'categoryId') && !Object.prototype.hasOwnProperty.call(body, 'categoryIds')) {
                const categoryId = String(body.categoryId || '');
                const rest = (current.categoryIds || []).slice(1);
                merged.categoryIds = categoryId ? [categoryId, ...rest.filter((item) => item !== categoryId)] : rest;
                merged.categoryId = categoryId;
            }
            // Only a save that sends custom values is checked against the schema: a stock
            // adjust or a status toggle must not fail on a field added after the product.
            if (Object.prototype.hasOwnProperty.call(body, 'custom')) {
                const customCheck = checkedCustom(merged.custom);
                if (!customCheck.ok)
                    return customCheck;
                if (customCheck.custom !== undefined)
                    merged.custom = customCheck.custom;
            }
            const next = normalizeProduct(merged);
            if (!String(next.name || '').trim())
                return { ok: false, error: 'Product name is required' };
            next.priceLog = appendPriceLog(current, next);
            products[i] = next;
            writeProducts(products);
            return { ok: true, product: products[i] };
        },
        deleteProduct(id) {
            const products = readProducts();
            const filtered = products.filter((p) => p.id !== id);
            if (filtered.length === products.length)
                return { ok: false, error: 'Product not found' };
            writeProducts(filtered);
            return { ok: true };
        },
        getSettings(fallbackPreset = 'normal') {
            return normalizeSettings(readJson(SETTINGS_PATH, {}), fallbackPreset);
        },
        writeSettings(patch, fallbackPreset = 'normal') {
            const next = normalizeSettings({ ...this.getSettings(fallbackPreset), ...patch }, fallbackPreset);
            writeJson(SETTINGS_PATH, next);
            return next;
        },
        getAllOrders() {
            const rows = readJson(ORDERS_PATH, []);
            return (Array.isArray(rows) ? rows : [])
                .map((row) => normalizeOrder(row))
                .filter((row) => row && row.id)
                .sort((a, b) => String(b.purchasedAt || '').localeCompare(String(a.purchasedAt || '')));
        },
        getOrderById(id) {
            return this.getAllOrders().find((order) => order.id === id) || null;
        },
        /**
         * Add an order. `assignNumber(order)` (optional) is called once the order is valid and returns its
         * number, so an order that is refused never uses a number of a gap-free series.
         */
        createOrder(input, { assignNumber = null } = {}) {
            const orders = this.getAllOrders();
            const now = new Date().toISOString();
            const order = normalizeOrder({
                ...input,
                id: nextId(),
                createdAt: now,
                updatedAt: now,
                purchasedAt: input?.purchasedAt || now,
            });
            if (!order.customerName && !order.customerEmail) {
                return { ok: false, error: 'Customer name or email is required' };
            }
            if (!order.productName && !order.productId) {
                return { ok: false, error: 'Product is required' };
            }
            if (typeof assignNumber === 'function') {
                order.number = String(assignNumber(order) || order.number);
            }
            orders.push(order);
            writeJson(ORDERS_PATH, orders);
            return { ok: true, order };
        },
        /**
         * Add many orders with one read and one write (the historic import). Each input is checked like
         * createOrder; `assignNumber(order)` runs for the valid ones only. Returns { orders, rejected: [{ index, error }] }.
         */
        createOrders(inputs, { assignNumber = null } = {}) {
            const orders = this.getAllOrders();
            const created = [];
            const rejected = [];
            const now = new Date().toISOString();
            (Array.isArray(inputs) ? inputs : []).forEach((input, index) => {
                const order = normalizeOrder({ ...input, id: nextId(), createdAt: now, updatedAt: now, purchasedAt: input?.purchasedAt || now });
                if (!order.customerName && !order.customerEmail) {
                    rejected.push({ index, error: 'Customer name or email is required' });
                    return;
                }
                if (!order.productName && !order.productId) {
                    rejected.push({ index, error: 'Product is required' });
                    return;
                }
                if (typeof assignNumber === 'function') {
                    order.number = String(assignNumber(order) || order.number);
                }
                orders.push(order);
                created.push(order);
            });
            if (created.length) {
                writeJson(ORDERS_PATH, orders);
            }
            return { orders: created, rejected };
        },
        updateOrder(id, input) {
            const orders = this.getAllOrders();
            const i = orders.findIndex((order) => order.id === id);
            if (i === -1)
                return { ok: false, error: 'Order not found' };
            const current = orders[i];
            const next = normalizeOrder({
                ...current,
                ...input,
                id: current.id,
                createdAt: current.createdAt,
                updatedAt: new Date().toISOString(),
            });
            orders[i] = next;
            writeJson(ORDERS_PATH, orders);
            return { ok: true, order: next };
        },
        deleteOrders(ids) {
            const drop = new Set(ids);
            const orders = this.getAllOrders();
            const kept = orders.filter((order) => !drop.has(order.id));
            writeJson(ORDERS_PATH, kept);
            return orders.length - kept.length;
        },
        ensureDefaultList() {
            const lists = this.getAllLists();
            if (lists.length)
                return lists[0];
            return this.createList({ name: 'Website forms', slug: 'website-forms' }).list;
        },
        getAllLists() {
            const rows = readJson(LISTS_PATH, []);
            return (Array.isArray(rows) ? rows : []).map((row) => normalizeList(row)).filter((row) => row && row.id);
        },
        getListById(id) {
            return this.getAllLists().find((list) => list.id === id) || null;
        },
        getListBySlug(slug) {
            const needle = String(slug || '').trim().toLowerCase();
            return this.getAllLists().find((list) => list.slug === needle || list.id === needle) || null;
        },
        createList({ name, slug, id } = {}) {
            const trimmed = String(name || '').trim();
            if (!trimmed)
                return { ok: false, error: 'List name is required' };
            const lists = this.getAllLists();
            const nextSlug = slugifyListName(slug || trimmed);
            if (lists.some((list) => list.slug === nextSlug))
                return { ok: false, error: 'List slug already exists' };
            const wantedId = String(id || '').trim();
            if (wantedId && lists.some((list) => list.id === wantedId))
                return { ok: false, error: 'List id already exists' };
            const now = new Date().toISOString();
            /** Seed list ids are kept so Step 3 form bindings resolve 1:1. */
            const list = normalizeList({ id: wantedId || nextId(), name: trimmed, slug: nextSlug, createdAt: now, updatedAt: now });
            lists.push(list);
            writeJson(LISTS_PATH, lists);
            return { ok: true, list };
        },
        /**
         * Seed lists from cms.site.json once. Existing lists (by id or slug) are kept;
         * returns a map seedListId → live list id for binding resolution.
         */
        seedLists(seedLists = []) {
            const idMap = {};
            for (const seed of Array.isArray(seedLists) ? seedLists : []) {
                if (!seed || !seed.name)
                    continue;
                const existing = (seed.id && this.getListById(seed.id)) || this.getListBySlug(seed.slug || seed.name);
                if (existing) {
                    idMap[seed.id || existing.id] = existing.id;
                    continue;
                }
                const created = this.createList({ name: seed.name, slug: seed.slug, id: seed.id });
                if (created.ok)
                    idMap[seed.id || created.list.id] = created.list.id;
            }
            return idMap;
        },
        /**
         * First boot only. Live products.json is the source of truth after that —
         * re-publish must never overwrite client-entered catalog rows.
         */
        seedCatalog({ products = [], categories = [], catalogs = [] } = {}) {
            if (readProducts().length)
                return { seeded: false, reason: 'already-has-products' };
            let seedN = 0;
            const rowId = (row) => {
                const id = String(row?.id || '').trim();
                if (id)
                    return id;
                seedN += 1;
                return `seed-${seedN}`;
            };
            const catRows = [];
            const prodRows = [];
            const addCategory = (row, layout) => {
                if (!row || typeof row !== 'object')
                    return;
                const id = rowId(row);
                const nested = Array.isArray(row.products) ? row.products : (Array.isArray(row.items) ? row.items : null);
                catRows.push(normalizeCategory({ ...row, id, name: row.name || row.categoryName }));
                for (const item of nested || []) {
                    if (!item || typeof item !== 'object')
                        continue;
                    prodRows.push({
                        ...item,
                        id: rowId(item),
                        categoryId: item.categoryId || id,
                        productType: item.productType || item.layout || layout || '',
                    });
                }
            };
            for (const row of Array.isArray(categories) ? categories : [])
                addCategory(row);
            for (const row of Array.isArray(products) ? products : []) {
                if (row && typeof row === 'object')
                    prodRows.push({ ...row, id: rowId(row) });
            }
            for (const catalog of Array.isArray(catalogs) ? catalogs : []) {
                for (const row of Array.isArray(catalog?.categories) ? catalog.categories : [])
                    addCategory(row, catalog?.layout || '');
            }
            const prods = assignHandles(prodRows
                .map((row) => upgradeLegacyProduct(normalizeProduct(row)))
                .filter((row) => row && row.id && String(row.name || '').trim()));
            const cats = catRows.filter((row) => row && row.id);
            if (!prods.length)
                return { seeded: false, reason: 'empty' };
            if (cats.length)
                writeCategories(cats);
            writeProducts(prods);
            return { seeded: true, products: prods.length, categories: cats.length };
        },
        getAllSubmissions() {
            const rows = readJson(SUBMISSIONS_PATH, []);
            return (Array.isArray(rows) ? rows : [])
                .map((row) => normalizeSubmission(row))
                .filter((row) => row && row.id)
                .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
        },
        querySubmissions({ formId, unread } = {}) {
            const wantForm = String(formId || '').trim();
            return this.getAllSubmissions().filter((row) => {
                if (wantForm && row.formId !== wantForm)
                    return false;
                if (unread === true && row.read)
                    return false;
                return true;
            });
        },
        createSubmission(input) {
            const row = normalizeSubmission({ ...input, id: input?.id || nextId(), createdAt: new Date().toISOString() });
            if (!row)
                return { ok: false, error: 'Invalid submission' };
            const rows = this.getAllSubmissions();
            rows.unshift(row);
            /** Cap the inbox so the JSON file stays bounded. */
            writeJson(SUBMISSIONS_PATH, rows.slice(0, 5000));
            return { ok: true, submission: row };
        },
        updateSubmission(id, patch = {}) {
            const rows = this.getAllSubmissions();
            const index = rows.findIndex((row) => row.id === String(id));
            if (index === -1)
                return { ok: false, error: 'Submission not found' };
            rows[index] = normalizeSubmission({ ...rows[index], ...patch, id: rows[index].id, createdAt: rows[index].createdAt });
            writeJson(SUBMISSIONS_PATH, rows);
            return { ok: true, submission: rows[index] };
        },
        deleteSubmission(id) {
            const rows = this.getAllSubmissions();
            const next = rows.filter((row) => row.id !== String(id));
            if (next.length === rows.length)
                return { ok: false, error: 'Submission not found' };
            writeJson(SUBMISSIONS_PATH, next);
            return { ok: true };
        },
        getAllLeads() {
            const rows = readJson(LEADS_PATH, []);
            return (Array.isArray(rows) ? rows : [])
                .map((row) => normalizeLead(row))
                .filter((row) => row && row.id)
                .sort((a, b) => String(b.signupAt || '').localeCompare(String(a.signupAt || '')));
        },
        queryLeads(query) {
            return filterLeads(this.getAllLeads(), query);
        },
        upsertLead(input) {
            const lead = normalizeLead({ ...input, id: input?.id || nextId() });
            if (!lead.email)
                return { ok: false, error: 'Email is required' };
            if (!lead.listId)
                return { ok: false, error: 'List is required' };
            const leads = this.getAllLeads();
            const existing = leads.findIndex((row) => row.listId === lead.listId && row.email === lead.email);
            const now = new Date().toISOString();
            if (existing >= 0) {
                const merged = normalizeLead({
                    ...leads[existing],
                    ...lead,
                    id: leads[existing].id,
                    createdAt: leads[existing].createdAt,
                    signupAt: leads[existing].signupAt,
                    updatedAt: now,
                    marketingAccept: lead.marketingAccept || leads[existing].marketingAccept,
                    marketingAcceptAt: lead.marketingAccept
                        ? lead.marketingAcceptAt || now
                        : leads[existing].marketingAcceptAt,
                    termsAccept: lead.termsAccept || leads[existing].termsAccept,
                    termsAcceptedAt: lead.termsAccept
                        ? lead.termsAcceptedAt || now
                        : leads[existing].termsAcceptedAt,
                });
                leads[existing] = merged;
                writeJson(LEADS_PATH, leads);
                return { ok: true, lead: merged, created: false };
            }
            lead.createdAt = now;
            lead.updatedAt = now;
            leads.push(lead);
            writeJson(LEADS_PATH, leads);
            return { ok: true, lead, created: true };
        },
        deleteLead(id) {
            const leads = this.getAllLeads();
            const next = leads.filter((row) => row.id !== String(id));
            if (next.length === leads.length)
                return { ok: false, error: 'Contact not found' };
            writeJson(LEADS_PATH, next);
            return { ok: true };
        },
        /** `{gate(next, previous, meta), holds(post)}` or null. `holds` answers the version a due post is kept as (pending), or null. */
        setPostRules(rules) {
            postRules = rules && typeof rules === 'object' ? rules : null;
        },
        getAllPosts() {
            const now = new Date();
            const rows = readJson(POSTS_PATH, []);
            let changed = false;
            const posts = (Array.isArray(rows) ? rows : [])
                .map((row) => {
                const next = publishDuePost(row, now, { hold: postRules?.holds });
                if (next && row && next.status !== row.status)
                    changed = true;
                return next;
            })
                .filter((row) => row && row.id)
                .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
            if (changed)
                writeJson(POSTS_PATH, posts);
            return posts;
        },
        getPostById(id) {
            return this.getAllPosts().find((post) => post.id === id) || null;
        },
        getPostBySlug(slug) {
            const needle = String(slug || '').trim().toLowerCase();
            return this.getAllPosts().find((post) => post.slug === needle || post.id === needle) || null;
        },
        createPost(input, author = {}, meta = {}) {
            const title = String(input?.title || '').trim();
            if (!title)
                return { ok: false, error: 'Title is required' };
            const posts = this.getAllPosts();
            const now = new Date().toISOString();
            let slug = slugifyPost(input?.slug || title);
            if (posts.some((post) => post.slug === slug))
                slug = `${slug}-${Date.now().toString(36)}`;
            const post = normalizePost({
                ...input,
                id: nextId(),
                title,
                slug,
                authorId: author.id || input?.authorId || '',
                authorName: author.name || author.username || input?.authorName || '',
                publishedAt: input?.status === 'published' ? input?.publishedAt || now : input?.publishedAt || '',
                createdAt: now,
                updatedAt: now,
                revisions: undefined,
                approval: undefined,
            });
            const gated = postRules?.gate ? postRules.gate(post, null, { by: author.id || author.username || author.name || '', ...meta }) : { ok: true, post };
            if (!gated.ok)
                return gated;
            const stored = gated.post;
            stored.revisions = pushRevision(null, stored, { now, by: revisionAuthor(author) });
            posts.unshift(stored);
            writeJson(POSTS_PATH, posts);
            return { ok: true, post: stored };
        },
        updatePost(id, input, author = {}, meta = {}) {
            const posts = this.getAllPosts();
            const i = posts.findIndex((post) => post.id === id);
            if (i === -1)
                return { ok: false, error: 'Post not found' };
            const current = posts[i];
            const now = new Date().toISOString();
            const next = normalizePost({
                ...current,
                ...input,
                id: current.id,
                slug: input?.slug ? slugifyPost(input.slug) : current.slug,
                authorId: current.authorId || author.id || '',
                authorName: input?.authorName || current.authorName || author.name || author.username || '',
                createdAt: current.createdAt,
                updatedAt: now,
                revisions: current.revisions,
                publishedAt: input?.status === 'published' && !current.publishedAt
                    ? (String(input?.publishedAt || '').trim() || now)
                    : input?.publishedAt !== undefined
                        ? input.publishedAt
                        : current.publishedAt,
            });
            if (!next.title)
                return { ok: false, error: 'Title is required' };
            const gated = postRules?.gate ? postRules.gate(next, current, { by: author.id || author.username || author.name || '', ...meta }) : { ok: true, post: next };
            if (!gated.ok)
                return gated;
            const stored = gated.post;
            stored.revisions = pushRevision(current, stored, { now, by: revisionAuthor(author) });
            posts[i] = stored;
            writeJson(POSTS_PATH, posts);
            return { ok: true, post: stored };
        },
        restorePostRevision(id, n, author = {}) {
            const posts = this.getAllPosts();
            const i = posts.findIndex((post) => post.id === id);
            if (i === -1)
                return { ok: false, error: 'Post not found' };
            const current = posts[i];
            const revision = (current.revisions || []).find((row) => row.n === Number(n));
            if (!revision)
                return { ok: false, error: 'Revision not found' };
            const now = new Date().toISOString();
            const next = normalizePost({
                ...current,
                title: revision.title,
                excerpt: revision.excerpt,
                blocks: revision.blocks,
                categories: revision.categories,
                tags: revision.tags,
                status: revision.status,
                updatedAt: now,
                revisions: current.revisions,
            });
            const gated = postRules?.gate ? postRules.gate(next, current, { by: author.id || author.username || author.name || '' }) : { ok: true, post: next };
            if (!gated.ok)
                return gated;
            const stored = gated.post;
            stored.revisions = pushRevision(current, stored, { now, by: revisionAuthor(author) });
            posts[i] = stored;
            writeJson(POSTS_PATH, posts);
            return { ok: true, post: stored };
        },
        publishDuePosts(now = new Date()) {
            if (!existsSync(POSTS_PATH))
                return 0;
            const when = now instanceof Date ? now : new Date(now);
            const rows = readJson(POSTS_PATH, []);
            if (!Array.isArray(rows) || !rows.length)
                return 0;
            let flipped = 0;
            const posts = [];
            for (const row of rows) {
                const next = publishDuePost(row, when, { hold: postRules?.holds });
                if (!next || !next.id) {
                    posts.push(row);
                    continue;
                }
                const before = String(row?.status || '').trim().toLowerCase();
                if (before === 'scheduled' && next.status === 'published')
                    flipped += 1;
                posts.push(next);
            }
            if (!flipped)
                return 0;
            writeJson(POSTS_PATH, posts);
            return flipped;
        },
        deletePost(id) {
            const posts = this.getAllPosts();
            const filtered = posts.filter((post) => post.id !== id);
            if (filtered.length === posts.length)
                return { ok: false, error: 'Post not found' };
            writeJson(POSTS_PATH, filtered);
            return { ok: true };
        },
        /** Pulled item ids, so a post the client deleted is not created again. */
        blogPullTombstones() {
            const rows = readJson(BLOG_PULL_TOMBSTONES_PATH, []);
            return Array.isArray(rows) ? rows.filter((row) => row && typeof row === 'object' && row.id) : [];
        },
        blogPullTombstone(id) {
            return this.blogPullTombstones().find((row) => row.id === id) || null;
        },
        rememberBlogPull(entry) {
            const id = String(entry?.id || '').trim();
            if (!id)
                return;
            const rows = this.blogPullTombstones().filter((row) => row.id !== id);
            const refusedHash = String(entry.refusedHash || '');
            const row = {
                id,
                contentHash: String(entry.contentHash || ''),
                pulledAt: String(entry.pulledAt || new Date().toISOString()),
                fingerprint: String(entry.fingerprint || ''),
                status: String(entry.status || ''),
                slug: String(entry.slug || ''),
                refused: entry.refused === true,
            };
            if (refusedHash)
                row.refusedHash = refusedHash;
            if (entry.refused === true || refusedHash) {
                row.reason = String(entry.reason || '');
                row.blockedTerms = Array.isArray(entry.blockedTerms) ? entry.blockedTerms : [];
            }
            // The last ack did not land. The next tick sends it again.
            if (entry.ackOwed === true)
                row.ackOwed = true;
            rows.push(row);
            writeJson(BLOG_PULL_TOMBSTONES_PATH, rows.slice(-500));
        },
        /** The last cadence (0-3) saved for the automatic-posts control, or null. */
        blogAutoCadence() {
            const row = readJson(BLOG_AUTO_PATH, null);
            const value = row && typeof row === 'object' ? row.postsPerWeek : null;
            return Number.isInteger(value) && value >= 0 && value <= 3 ? value : null;
        },
        rememberBlogAutoCadence(value) {
            if (!Number.isInteger(value) || value < 0 || value > 3)
                return;
            writeJson(BLOG_AUTO_PATH, { postsPerWeek: value });
        },
        expiredBlogPullTombstones(now) {
            const cutoff = Number(now) - BLOG_PULL_TOMBSTONE_MS;
            return this.blogPullTombstones().filter((row) => {
                const at = Date.parse(row.pulledAt);
                return Number.isFinite(at) && at < cutoff;
            });
        },
        dropExpiredBlogPullTombstones(now) {
            const expired = new Set(this.expiredBlogPullTombstones(now).map((row) => row.id));
            if (!expired.size)
                return { action: 'delete', removed: 0 };
            writeJson(BLOG_PULL_TOMBSTONES_PATH, this.blogPullTombstones().filter((row) => !expired.has(row.id)));
            return { action: 'delete', removed: expired.size };
        },
        getAnalytics(defaults = {}) {
            return normalizeAnalytics(readJson(ANALYTICS_PATH, {}), defaults);
        },
        writeAnalytics(patch, defaults = {}) {
            const next = normalizeAnalytics({ ...this.getAnalytics(defaults), ...patch }, defaults);
            writeJson(ANALYTICS_PATH, next);
            return next;
        },
        getPayments() {
            return normalizePayments(readJson(PAYMENTS_PATH, {}));
        },
        writePayments(patch) {
            const current = this.getPayments();
            const next = normalizePayments({
                ...current,
                ...patch,
                stripe: { ...current.stripe, ...(patch.stripe || {}) },
                paypal: { ...current.paypal, ...(patch.paypal || {}) },
                updatedAt: new Date().toISOString(),
            });
            writeJson(PAYMENTS_PATH, next);
            return next;
        },
    };
}
