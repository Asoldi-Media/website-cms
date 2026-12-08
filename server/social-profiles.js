/**
 * Social profile links: six https addresses stored in the `social` section of site-settings.json.
 *
 * The settings spec already seeds that section (settings-spec.js). An owner save stamps `social`
 * in the edit map, so a later spec leaves the saved addresses alone. Empty text clears one network.
 * A value that is not an https address on that network is rejected; it is never rewritten.
 *
 * `social.link` is filled here. The contract registry already reserves the name, so it stays out of
 * the live slot list until that release (the same way review slots are filled early).
 */
import { sectionHash } from './settings-spec.js';
import { publicConfig } from './public-config.js';
import { indexHtml, Splicer } from './html-splice.js';

export const SOCIAL_NETWORKS = Object.freeze(['facebook', 'instagram', 'linkedin', 'tiktok', 'youtube', 'x']);
export const SOCIAL_LINK_SLOT = 'social.link';

const HOSTS = Object.freeze({
    facebook: ['facebook.com', 'fb.com', 'fb.me'],
    instagram: ['instagram.com'],
    linkedin: ['linkedin.com'],
    tiktok: ['tiktok.com'],
    youtube: ['youtube.com', 'youtu.be'],
    x: ['x.com', 'twitter.com'],
});
const MAX_URL = 300;

function hasControl(value) {
    for (let i = 0; i < value.length; i += 1) {
        const code = value.charCodeAt(i);
        if (code <= 31 || code === 127)
            return true;
    }
    return false;
}

const plain = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function hostOk(hostname, roots) {
    const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
    return roots.some((root) => host === root || host.endsWith(`.${root}`));
}

/** The trimmed https address, or '' when it is empty or not allowed for `net`. */
export function profileUrl(net, value) {
    if (!Object.prototype.hasOwnProperty.call(HOSTS, net) || typeof value !== 'string')
        return '';
    if (value.length > MAX_URL || hasControl(value))
        return '';
    const trimmed = value.trim();
    if (!trimmed)
        return '';
    let parsed;
    try {
        parsed = new URL(trimmed);
    }
    catch {
        return '';
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password)
        return '';
    if (!hostOk(parsed.hostname, HOSTS[net]))
        return '';
    return trimmed;
}

/** All six networks, with '' where nothing is stored. */
export function socialForm(raw) {
    const input = plain(raw) ? raw : {};
    const out = {};
    for (const net of SOCIAL_NETWORKS)
        out[net] = typeof input[net] === 'string' ? input[net] : '';
    return out;
}

/** Only addresses that pass the host rules. Extra keys are dropped. */
export function publishedSocial(raw) {
    const input = plain(raw) ? raw : {};
    const out = {};
    for (const net of SOCIAL_NETWORKS) {
        const url = profileUrl(net, input[net]);
        if (url)
            out[net] = url;
    }
    return out;
}

/**
 * Check a save. `{ ok: true, values }` holds only the networks the body sent (`''` clears one).
 * `{ ok: false, errors: { network: 'url'|'text' } }` rejects the body; nothing is rewritten.
 */
export function validateSocial(input) {
    if (!plain(input))
        return { ok: false, errors: { social: 'text' } };
    const errors = {};
    const values = {};
    for (const net of SOCIAL_NETWORKS) {
        if (!Object.prototype.hasOwnProperty.call(input, net))
            continue;
        const raw = input[net];
        if (typeof raw !== 'string') {
            errors[net] = 'text';
            continue;
        }
        if (!raw.trim()) {
            if (hasControl(raw) || raw.length > MAX_URL)
                errors[net] = 'url';
            else
                values[net] = '';
            continue;
        }
        const url = profileUrl(net, raw);
        if (!url)
            errors[net] = 'url';
        else
            values[net] = url;
    }
    return Object.keys(errors).length ? { ok: false, errors } : { ok: true, values };
}

/**
 * Store for the social section. `siteSettings` is createSiteSettings(); `settingsSpec` gives
 * stampEdited and locked. read() is the form (every network, blanks included). published() is
 * the map a page and the public profile may show.
 */
export function createSocialSettings({ siteSettings, settingsSpec, clock = () => Date.now() }) {
    const read = () => {
        const values = socialForm(siteSettings.read().social);
        return { values, rev: sectionHash(values) };
    };
    const published = () => publishedSocial(siteSettings.read().social);

    function write(input, expectedRev) {
        const checked = validateSocial(input);
        if (!checked.ok)
            return { status: 400, body: { message: 'Invalid settings', errors: checked.errors } };
        return settingsSpec.locked(() => {
            const current = read();
            if (expectedRev !== undefined && String(expectedRev) !== current.rev)
                return { status: 409, body: { message: 'The settings changed since you opened the page.', ...current } };
            const merged = { ...current.values, ...checked.values };
            const stored = {};
            for (const net of SOCIAL_NETWORKS) {
                if (merged[net])
                    stored[net] = merged[net];
            }
            siteSettings.write('social', stored, new Date(clock()).toISOString());
            settingsSpec.stampEdited('social');
            const values = socialForm(stored);
            return { status: 200, body: { values, rev: sectionHash(values) } };
        });
    }

    return { read, write, published };
}

/**
 * Public profile. `name` comes from the public-config allowlist. Contact is only the general
 * settings e-mail and phone. Social is only saved profile addresses. Nothing else is copied.
 */
export function siteProfile({ config, contact, social } = {}) {
    const name = publicConfig(config).name;
    const email = typeof contact?.email === 'string' ? contact.email.trim() : '';
    const phone = typeof contact?.phone === 'string' ? contact.phone.trim() : '';
    const out = {
        name: typeof name === 'string' ? name : '',
        contact: {},
        social: publishedSocial(social),
    };
    if (email)
        out.contact.email = email;
    if (phone)
        out.contact.phone = phone;
    return out;
}

const SLOT = 'data-cms-slot';
const SOCIAL_ATTR = 'data-cms-social';
const MISSING = 'data-cms-missing';

/**
 * Fill `[data-cms-slot="social.link"][data-cms-social="<net>"]`. A saved address becomes `href`
 * with `rel="noopener noreferrer"`; `target` is left as the template wrote it. An empty network
 * is hidden the same way other fillers hide an empty slot.
 */
export function fillSocialSlots(html, profiles) {
    const source = String(html ?? '');
    if (!source.includes(SOCIAL_LINK_SLOT))
        return source;
    const links = publishedSocial(profiles);
    const index = indexHtml(source);
    const sp = new Splicer(index);
    for (const el of index.elements) {
        if (el.attribs[SLOT] !== SOCIAL_LINK_SLOT)
            continue;
        const net = String(el.attribs[SOCIAL_ATTR] || '').trim().toLowerCase();
        const url = links[net];
        if (!url) {
            if (el.attribs[MISSING] === 'keep')
                continue;
            if (!('hidden' in el.attribs))
                sp.setAttr(el, 'hidden', true);
            if (!el.void)
                sp.setInner(el, '');
            continue;
        }
        sp.setAttr(el, 'href', url);
        sp.setAttr(el, 'rel', 'noopener noreferrer');
        if ('hidden' in el.attribs)
            sp.setAttr(el, 'hidden', null);
    }
    return sp.edits.length ? sp.apply() : source;
}
