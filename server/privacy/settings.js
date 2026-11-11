/**
 * The site's personal-data settings ({dataPath}/cms/privacy-settings.json), set through the `privacy`
 * section of the settings spec (server/cms-spec-schema.js):
 *   { retention: { mode: 'report' | 'delete' } }
 * `report` (the default, also for a missing or damaged file) makes the daily retention job count what
 * it would remove and report it, removing nothing; `delete` lets it remove. A site is switched to
 * `delete` on its own, after its report was read.
 */
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { writeJsonAtomic } from '../atomic-write.js';

export const RETENTION_MODES = Object.freeze(['report', 'delete']);
export const DEFAULT_RETENTION_MODE = 'report';

function isPlainObject(value) {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** {dataPath}/cms/privacy-settings.json */
export function privacySettingsPath(dataPath) {
    return join(String(dataPath || ''), 'cms', 'privacy-settings.json');
}

/** The settings with their defaults: { retention: { mode } }. */
export function normalizePrivacySettings(raw) {
    const src = isPlainObject(raw) ? raw : {};
    const mode = RETENTION_MODES.includes(src.retention?.mode) ? src.retention.mode : DEFAULT_RETENTION_MODE;
    return { retention: { mode } };
}

/** The stored settings (defaults when the file is missing or damaged). */
export function readPrivacySettings(dataPath) {
    try {
        const file = privacySettingsPath(dataPath);
        return normalizePrivacySettings(existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {});
    }
    catch {
        return normalizePrivacySettings({});
    }
}

/** Register the `privacy` section with a settings spec: a section merges into the stored settings. */
export function registerPrivacySection(settingsSpec, { dataPath }) {
    settingsSpec.registerSection('privacy', {
        apply(value) {
            const current = readPrivacySettings(dataPath);
            const src = isPlainObject(value) ? value : {};
            const next = normalizePrivacySettings({ ...current, ...src, retention: { ...current.retention, ...(isPlainObject(src.retention) ? src.retention : {}) } });
            writeJsonAtomic(privacySettingsPath(dataPath), next);
        },
        read: () => {
            const file = privacySettingsPath(dataPath);
            return existsSync(file) ? readPrivacySettings(dataPath) : undefined;
        },
    });
}
