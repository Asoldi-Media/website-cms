/** GrapesJS email templates in email-templates.json. Asoldi sites can seed presets. */
import { existsSync, mkdirSync, readFileSync } from 'fs';
import { writeJsonAtomic } from './atomic-write.js';
import { join } from 'path';
const MERGE_FIELDS = [
    { token: '{{firstName}}', label: 'Fornavn' },
    { token: '{{fullName}}', label: 'Fullt navn' },
    { token: '{{businessName}}', label: 'Bedrift' },
    { token: '{{email}}', label: 'E-post' },
];
/** Merge fields the email engine fills (server/email/render.js); offered next to the four above on engine sites. */
const ENGINE_MERGE_FIELDS = [
    { token: '{{shopName}}', label: 'Butikknavn' },
    { token: '{{shopUrl}}', label: 'Nettbutikkens adresse' },
    { token: '{{cartLines}}', label: 'Handlekurvens varer' },
    { token: '{{cartTotal}}', label: 'Handlekurv, totalt' },
    { token: '{{recoveryUrl}}', label: 'Lenke til handlekurven' },
    { token: '{{discountCode}}', label: 'Rabattkode' },
    { token: '{{discountText}}', label: 'Rabatt, tekst' },
    { token: '{{discountExpires}}', label: 'Rabatt gyldig til' },
    { token: '{{orderNumber}}', label: 'Ordrenummer' },
    { token: '{{productName}}', label: 'Produktnavn' },
    { token: '{{reviewButtons}}', label: 'Omtaleknapper' },
    { token: '{{googleReviewUrl}}', label: 'Google-omtale, lenke' },
    { token: '{{lastOrderDate}}', label: 'Siste ordre, dato' },
    { token: '{{lastProductName}}', label: 'Sist kjøpte produkt' },
    { token: '{{confirmUrl}}', label: 'Bekreftelseslenke' },
    { token: '{{productUrl}}', label: 'Produktlenke' },
    { token: '{{unsubscribeUrl}}', label: 'Avmeldingslenke' },
    { token: '{{preferencesUrl}}', label: 'Innstillingslenke' },
    { token: '{{footerText}}', label: 'Bunntekst' },
    { token: '{{senderLegalName}}', label: 'Avsender, juridisk navn' },
    { token: '{{senderOrgNumber}}', label: 'Avsender, org.nr.' },
    { token: '{{senderPersonalName}}', label: 'Avsender, personnavn' },
    { token: '{{senderAddress}}', label: 'Avsender, adresse' },
    { token: '{{senderEmail}}', label: 'Avsender, e-post' },
    { token: '{{year}}', label: 'Årstall' },
];
const EMPTY_HTML = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;background:#ffffff;">
  <tr>
    <td style="padding:32px 24px;font-family:Arial,Helvetica,sans-serif;color:#1a1a1a;">
      <h1 style="margin:0 0 16px;font-size:24px;font-weight:normal;">Ny e-post</h1>
      <p style="margin:0 0 12px;">Hei {{firstName}},</p>
      <p style="margin:0;">Importer en HTML-mal eller bygg den med blokkene til venstre.</p>
    </td>
  </tr>
</table>`;
const ASOLDI_PRESETS = [
    {
        key: 'thank-you',
        name: 'Velkomst / møtebekreftelse',
        subject: 'Bekreftet: møte med {{businessName}}',
        preheader: 'Vi har satt av tid til dere.',
    },
    {
        key: 'reminder-24h',
        name: 'Påminnelse 24 timer',
        subject: 'Påminnelse: møte om 24 timer',
        preheader: 'Møtet starter om 24 timer.',
    },
    {
        key: 'reminder-1h',
        name: 'Påminnelse 1 time',
        subject: 'Påminnelse: møte om 1 time',
        preheader: 'Møtet starter om 1 time.',
    },
];
/** Merge-field labels the email editor offers. `engine: true` adds the fields the email engine fills. */
export function mergeFieldsMeta({ engine = false } = {}) {
    return engine ? [...MERGE_FIELDS, ...ENGINE_MERGE_FIELDS] : MERGE_FIELDS;
}
/** True for Asoldi-hosted sites, which start with welcome and reminder templates. */
export function shouldSeedAsoldiPresets(config = {}) {
    const env = String(process.env.CMS_SEED_ASOLDI_EMAILS || '').trim().toLowerCase();
    if (env === '1' || env === 'true')
        return true;
    if (env === '0' || env === 'false')
        return false;
    const key = String(process.env.CMS_SITE_KEY || config.id || '').toLowerCase();
    const domain = String(config.domain || process.env.CMS_PUBLIC_URL || '').toLowerCase();
    const name = String(config.name || '').toLowerCase();
    return key.includes('asoldi') || domain.includes('asoldi.com') || name === 'asoldi';
}
function nowIso() {
    return new Date().toISOString();
}
function makeId() {
    return `tpl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}
function normalizeTemplate(raw = {}) {
    const createdAt = String(raw.createdAt || nowIso());
    return {
        id: String(raw.id || makeId()),
        key: String(raw.key || '').trim(),
        name: String(raw.name || 'Uten navn').trim(),
        subject: String(raw.subject || '').trim(),
        preheader: String(raw.preheader || '').trim(),
        html: String(raw.html || EMPTY_HTML),
        grapesProject: raw.grapesProject && typeof raw.grapesProject === 'object' ? raw.grapesProject : null,
        preset: Boolean(raw.preset),
        // System templates (server/email/brand-templates.js) carry more fields; other rows keep their old shape.
        ...(raw.system === true ? { system: true, kind: String(raw.kind || '').trim(), version: Number(raw.version) || 0, ...(raw.edited === true ? { edited: true } : {}) } : {}),
        createdAt,
        updatedAt: String(raw.updatedAt || createdAt),
    };
}
/** CRUD for email-templates.json in the site data dir. */
export function createEmailTemplateStore(dataPath) {
    const dir = join(dataPath, 'cms');
    const file = join(dir, 'email-templates.json');
    function ensureDir() {
        if (!existsSync(dir))
            mkdirSync(dir, { recursive: true });
    }
    function readAll() {
        ensureDir();
        if (!existsSync(file))
            return [];
        try {
            const rows = JSON.parse(readFileSync(file, 'utf8'));
            return (Array.isArray(rows) ? rows : []).map(normalizeTemplate);
        }
        catch {
            return [];
        }
    }
    function writeAll(rows) {
        ensureDir();
        writeJsonAtomic(file, rows.map(normalizeTemplate));
    }
    return {
        list(options = {}) {
            const rows = readAll();
            if (!options.seedAsoldi)
                return rows;
            const keys = new Set(rows.map((row) => row.key).filter(Boolean));
            let changed = false;
            for (const preset of ASOLDI_PRESETS) {
                if (keys.has(preset.key))
                    continue;
                rows.push(normalizeTemplate({
                    ...preset,
                    id: `preset-${preset.key}`,
                    html: EMPTY_HTML,
                    preset: true,
                }));
                changed = true;
            }
            if (changed)
                writeAll(rows);
            return rows;
        },
        getById(id) {
            const target = String(id || '').trim();
            return this.list().find((row) => row.id === target || row.key === target) || null;
        },
        save(input = {}) {
            const rows = this.list();
            // A caller never makes a system row: those fields are set below from the stored row, or by seedSystem and resetSystem.
            // eslint-disable-next-line no-unused-vars
            const { system, kind, version, edited, ...plain } = input;
            const incoming = normalizeTemplate({
                ...plain,
                id: String(input.id || makeId()),
                updatedAt: nowIso(),
            });
            if (!incoming.name)
                return { ok: false, error: 'Name is required' };
            const index = rows.findIndex((row) => row.id === incoming.id);
            if (index === -1) {
                incoming.createdAt = nowIso();
                rows.push(incoming);
            }
            else {
                const previous = rows[index];
                incoming.createdAt = previous.createdAt;
                incoming.preset = previous.preset || incoming.preset;
                if (previous.system === true) {
                    // A system template keeps its key and kind; changing its HTML marks it as the owner's.
                    incoming.system = true;
                    incoming.key = previous.key;
                    incoming.kind = previous.kind;
                    incoming.version = previous.version;
                    incoming.edited = previous.edited === true || incoming.html !== previous.html;
                    if (!incoming.edited)
                        delete incoming.edited;
                }
                rows[index] = incoming;
            }
            writeAll(rows);
            return { ok: true, template: incoming };
        },
        importHtml(input = {}) {
            const html = String(input.html || '').trim();
            if (!html)
                return { ok: false, error: 'HTML is required' };
            return this.save({
                name: input.name || 'Importert mal',
                subject: input.subject || '',
                preheader: input.preheader || '',
                html,
                grapesProject: input.grapesProject || null,
                key: input.key || '',
                preset: false,
            });
        },
        /**
         * Add the generated system templates that are missing (by key). A row the owner already has
         * under that key is never touched. Returns the keys added.
         */
        seedSystem(generated = []) {
            const rows = this.list();
            const keys = new Set(rows.map((row) => row.key).filter(Boolean));
            const added = [];
            for (const template of generated) {
                if (!template?.key || keys.has(template.key))
                    continue;
                rows.push(normalizeTemplate({ ...template, id: `system-${template.key}`, system: true }));
                added.push(template.key);
            }
            if (added.length)
                writeAll(rows);
            return added;
        },
        /** Replace a system template by the generator's output (reset). Returns the row, or null for an unknown key. */
        resetSystem(key, generated) {
            if (!generated?.key || generated.key !== key)
                return null;
            const rows = this.list();
            const index = rows.findIndex((row) => row.key === key);
            const createdAt = index === -1 ? nowIso() : rows[index].createdAt;
            const row = normalizeTemplate({ ...generated, id: index === -1 ? `system-${key}` : rows[index].id, system: true, createdAt, updatedAt: nowIso(), grapesProject: null });
            if (index === -1)
                rows.push(row);
            else
                rows[index] = row;
            writeAll(rows);
            return row;
        },
        delete(id) {
            const target = this.list().find((row) => row.id === id || row.key === id);
            if (target?.system === true)
                return { ok: false, error: 'A system template cannot be deleted; reset it instead', code: 'system_template' };
            const rows = this.list();
            const next = rows.filter((row) => row.id !== id && row.key !== id);
            if (next.length === rows.length)
                return { ok: false, error: 'Template not found' };
            writeAll(next);
            return { ok: true };
        },
    };
}
