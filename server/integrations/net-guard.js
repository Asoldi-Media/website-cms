/**
 * SSRF-safe outbound HTTP. The host is resolved once, private and local addresses are refused,
 * and the connection is pinned to the vetted address. The original Host header and TLS SNI stay.
 * Redirects are not followed. The response body is read up to 64 KB. http is refused unless
 * `allowInsecureForTests` is set.
 */
import http from 'node:http';
import https from 'node:https';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

export const OUTBOUND_BODY_CAP = 64 * 1024;
export const OUTBOUND_TIMEOUT_MS = 10_000;

/** One address class. Anything other than `public` must not be connected to. */
export function classifyAddress(ip) {
    const text = normalizeIp(ip);
    if (!text) return 'invalid';
    if (isIP(text) === 4) return classifyV4(text);
    if (isIP(text) === 6) return classifyV6(text);
    return 'invalid';
}

function normalizeIp(ip) {
    let text = String(ip ?? '').trim().toLowerCase();
    if (text.startsWith('[') && text.endsWith(']')) text = text.slice(1, -1);
    const zone = text.indexOf('%');
    if (zone >= 0) text = text.slice(0, zone);
    return text;
}

function ipv4ToInt(ip) {
    const parts = String(ip).split('.');
    if (parts.length !== 4) return null;
    let n = 0;
    for (const part of parts) {
        if (!/^\d{1,3}$/.test(part)) return null;
        const value = Number(part);
        if (value > 255) return null;
        n = ((n << 8) | value) >>> 0;
    }
    return n;
}

function inCidr(n, base, bits) {
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return (n & mask) === (base & mask);
}

function classifyV4(ip) {
    const n = ipv4ToInt(ip);
    if (n == null) return 'invalid';
    if (inCidr(n, ipv4ToInt('0.0.0.0'), 8)) return 'unspecified';
    if (inCidr(n, ipv4ToInt('127.0.0.0'), 8)) return 'loopback';
    if (inCidr(n, ipv4ToInt('10.0.0.0'), 8)) return 'private';
    if (inCidr(n, ipv4ToInt('100.64.0.0'), 10)) return 'cgnat';
    if (inCidr(n, ipv4ToInt('169.254.0.0'), 16)) return 'link-local';
    if (inCidr(n, ipv4ToInt('172.16.0.0'), 12)) return 'private';
    if (inCidr(n, ipv4ToInt('192.168.0.0'), 16)) return 'private';
    if (inCidr(n, ipv4ToInt('224.0.0.0'), 4)) return 'multicast';
    if (inCidr(n, ipv4ToInt('240.0.0.0'), 4)) return 'invalid';
    return 'public';
}

/** Eight 16-bit groups, or null. A dotted IPv4 tail is expanded first. */
function ipv6Groups(ip) {
    let text = normalizeIp(ip);
    const dotted = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(text);
    if (dotted) {
        const n = ipv4ToInt(dotted[2]);
        if (n == null) return null;
        text = `${dotted[1]}${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
    }
    const halves = text.split('::');
    if (halves.length > 2) return null;
    const head = halves[0] ? halves[0].split(':') : [];
    const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
    if (halves.length === 1 && head.length !== 8) return null;
    const missing = 8 - head.length - tail.length;
    if (missing < 0) return null;
    const groups = halves.length === 2 ? [...head, ...Array(missing).fill('0'), ...tail] : head;
    if (groups.length !== 8) return null;
    const parts = [];
    for (const group of groups) {
        if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
        parts.push(Number.parseInt(group, 16));
    }
    return parts;
}

function v4FromGroups(hi, lo) {
    const n = ((hi << 16) | lo) >>> 0;
    const text = [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
    return classifyV4(text);
}

function classifyV6(ip) {
    const parts = ipv6Groups(ip);
    if (!parts) return 'invalid';
    const [a, b, c, d, e, f, g, h] = parts;
    // IPv4-mapped (::ffff:0:0/96).
    if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0 && f === 0xffff) return v4FromGroups(g, h);
    // NAT64 well-known prefix (64:ff9b::/96).
    if (a === 0x64 && b === 0xff9b && c === 0 && d === 0 && e === 0 && f === 0) return v4FromGroups(g, h);
    // 6to4 (2002::/16) embeds an IPv4 address in the next two groups.
    if (a === 0x2002) return v4FromGroups(b, c);
    if (parts.every((part) => part === 0)) return 'unspecified';
    if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0 && f === 0 && g === 0 && h === 1) return 'loopback';
    // Deprecated IPv4-compatible form (::a.b.c.d), other than :: and ::1 handled above.
    if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0 && f === 0) return v4FromGroups(g, h);
    if ((a & 0xffc0) === 0xfe80) return 'link-local';
    if ((a & 0xfe00) === 0xfc00) return 'private';
    if ((a & 0xffc0) === 0xfec0) return 'private';
    if ((a & 0xff00) === 0xff00) return 'multicast';
    return 'public';
}

function addressesFrom(value) {
    if (typeof value === 'string') return [value];
    if (Array.isArray(value)) return value.flatMap(addressesFrom);
    if (value && typeof value === 'object' && typeof value.address === 'string') return [value.address];
    return [];
}

async function defaultResolve(hostname) {
    try {
        const result = await lookup(hostname, { verbatim: true });
        return result.address;
    }
    catch {
        const error = new Error('dns');
        error.code = 'dns';
        throw error;
    }
}

function hostOf(url) {
    let host = url.hostname;
    if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
    if (host.endsWith('.')) host = host.slice(0, -1);
    return host.toLowerCase();
}

/**
 * Resolve and classify a URL. Does not connect.
 * Returns { ok, code, kind, address, url }. `code` is https_only, invalid_url, blocked_address or dns.
 */
export async function checkOutboundUrl(raw, { resolve = defaultResolve, allowInsecureForTests = false } = {}) {
    let url;
    try {
        url = new URL(String(raw || ''));
    }
    catch {
        return { ok: false, code: 'invalid_url' };
    }
    if (url.username || url.password) return { ok: false, code: 'invalid_url' };
    const httpsOk = url.protocol === 'https:';
    const httpOk = url.protocol === 'http:' && allowInsecureForTests === true;
    if (!httpsOk && !httpOk) return { ok: false, code: url.protocol === 'http:' ? 'https_only' : 'invalid_url' };
    const host = hostOf(url);
    if (!host) return { ok: false, code: 'invalid_url' };
    let addresses;
    if (isIP(host)) addresses = [host];
    else {
        let looked;
        try {
            looked = await resolve(host);
        }
        catch {
            return { ok: false, code: 'dns' };
        }
        addresses = addressesFrom(looked);
        if (!addresses.length) return { ok: false, code: 'dns' };
    }
    for (const address of addresses) {
        const kind = classifyAddress(address);
        if (kind !== 'public') return { ok: false, code: 'blocked_address', kind, address };
    }
    return { ok: true, address: addresses[0], url };
}

function cappedText(body) {
    if (body == null) return '';
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
    return buf.subarray(0, OUTBOUND_BODY_CAP).toString('utf8');
}

function defaultRequest({ protocol, ip, port, method, path, headers, servername, body, timeoutMs }) {
    const lib = protocol === 'http:' ? http : https;
    const limit = Number(timeoutMs) > 0 ? Number(timeoutMs) : OUTBOUND_TIMEOUT_MS;
    return new Promise((resolve, reject) => {
        let settled = false;
        let statusCode = 0;
        const chunks = [];
        let size = 0;
        const finish = (error) => {
            if (settled) return;
            settled = true;
            if (error && size === 0) {
                reject(error);
                return;
            }
            resolve({ status: statusCode, body: Buffer.concat(chunks).toString('utf8') });
        };
        const req = lib.request({
            host: ip,
            port,
            method: method || 'POST',
            path: path || '/',
            headers,
            servername,
        }, (res) => {
            statusCode = res.statusCode || 0;
            res.on('data', (chunk) => {
                if (size >= OUTBOUND_BODY_CAP) return;
                const slice = size + chunk.length > OUTBOUND_BODY_CAP ? chunk.subarray(0, OUTBOUND_BODY_CAP - size) : chunk;
                chunks.push(slice);
                size += slice.length;
                if (size >= OUTBOUND_BODY_CAP) res.destroy();
            });
            res.on('end', () => finish());
            res.on('error', () => finish());
        });
        req.setTimeout(limit, () => {
            const error = new Error('timeout');
            error.code = 'timeout';
            req.destroy(error);
        });
        req.on('error', (error) => finish(error?.code ? error : Object.assign(error instanceof Error ? error : new Error('network'), { code: 'network' })));
        if (body) req.write(body);
        req.end();
    });
}

/**
 * One outbound call to a vetted address. `resolve` and `request` are injectable.
 * A 3xx is returned as-is and is not followed. Throws with `code` when the URL is refused.
 */
export async function guardedRequest({ url, method = 'POST', headers = {}, body = '', resolve = defaultResolve, request = defaultRequest, timeoutMs = OUTBOUND_TIMEOUT_MS, allowInsecureForTests = false } = {}) {
    const checked = await checkOutboundUrl(url, { resolve, allowInsecureForTests });
    if (!checked.ok) {
        const error = new Error(checked.code || 'blocked');
        error.code = checked.code || 'blocked_address';
        error.kind = checked.kind;
        throw error;
    }
    const port = checked.url.port ? Number(checked.url.port) : (checked.url.protocol === 'https:' ? 443 : 80);
    const result = await request({
        protocol: checked.url.protocol,
        ip: checked.address,
        port,
        method,
        path: `${checked.url.pathname}${checked.url.search}`,
        headers: { ...headers, host: checked.url.host },
        servername: hostOf(checked.url),
        body,
        timeoutMs,
    });
    const status = Number(result?.status ?? result?.statusCode ?? 0);
    return {
        status,
        body: cappedText(result?.body),
        redirected: status >= 300 && status < 400,
    };
}
