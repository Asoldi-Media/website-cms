/**
 * CMS 1.7.2 payments writer.
 * `normalizePayments` is from 1.7.2 server/payments.js and `writePayments` is from 1.7.2
 * server/store.js. Vendored so the fixture does not need that tag in git history.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

function stripeConfigured() {
    return Boolean(String(process.env.STRIPE_SECRET_KEY || '').trim() && String(process.env.STRIPE_CONNECT_CLIENT_ID || '').trim());
}

function paypalConfigured() {
    return Boolean(String(process.env.PAYPAL_CLIENT_ID || '').trim() && String(process.env.PAYPAL_SECRET || '').trim());
}

function normalizeProvider(raw, extra = {}) {
    const row = raw && typeof raw === 'object' ? raw : {};
    return {
        enabled: row.enabled === true,
        connected: row.connected === true,
        accountId: String(row.accountId || row.merchantId || '').trim(),
        status: String(row.status || (row.connected ? 'complete' : 'not_started')),
        livemode: row.livemode === true,
        updatedAt: row.updatedAt || '',
        ...extra,
    };
}

function normalizePayments(raw) {
    const row = raw && typeof raw === 'object' ? raw : {};
    const createdAt = row.createdAt || new Date().toISOString();
    return {
        stripe: normalizeProvider(row.stripe, {
            platformReady: stripeConfigured(),
        }),
        paypal: normalizeProvider(row.paypal, {
            merchantId: String(row.paypal?.merchantId || row.paypal?.accountId || '').trim(),
            platformReady: paypalConfigured(),
        }),
        createdAt,
        updatedAt: row.updatedAt || createdAt,
    };
}

function readJson(path, fallback) {
    if (!existsSync(path))
        return fallback;
    try {
        return JSON.parse(readFileSync(path, 'utf8'));
    }
    catch {
        return fallback;
    }
}

/** Write cms/payments.json the way CMS 1.7.2 `createStore().writePayments` did. */
export function writePayments(dataPath, patch) {
    const dir = join(dataPath, 'cms');
    if (!existsSync(dir))
        mkdirSync(dir, { recursive: true });
    const paymentsPath = join(dir, 'payments.json');
    const current = normalizePayments(readJson(paymentsPath, {}));
    const next = normalizePayments({
        ...current,
        ...patch,
        stripe: { ...current.stripe, ...(patch.stripe || {}) },
        paypal: { ...current.paypal, ...(patch.paypal || {}) },
        updatedAt: new Date().toISOString(),
    });
    writeFileSync(paymentsPath, JSON.stringify(next, null, 2), 'utf8');
    return next;
}
