/**
 * Keeps every unchanged panel (an element with the cms-legacy class) repaired as it renders and changes:
 * names for controls, titles for frames, keyboard reach for scrolling regions (legacy-a11y.js).
 * One observer for the page, started by the first LegacyPanel that mounts and stopped when the last one
 * unmounts, so the shell entry imports nothing of it.
 */
import { t } from '../../i18n/index.js';
import { repairLegacy } from './legacy-a11y.js';
import './texts.js';

/** Start watching `doc`. Returns a function that stops it. */
export function watchLegacyPanels(doc = globalThis.document) {
  if (!doc?.body || typeof MutationObserver === 'undefined') return () => {};
  const run = () => {
    const options = {
      fallbacks: { search: t('legacy.search'), date: t('legacy.date'), field: t('legacy.field') },
      frameTitle: t('legacy.frame'),
    };
    for (const root of doc.querySelectorAll('.cms-legacy')) repairLegacy(root, options);
  };
  let timer = 0;
  const later = () => { clearTimeout(timer); timer = setTimeout(run, 50); };
  const observer = new MutationObserver(later);
  observer.observe(doc.body, { subtree: true, childList: true });
  const view = doc.defaultView;
  view?.addEventListener('resize', later);
  later();
  return () => { clearTimeout(timer); observer.disconnect(); view?.removeEventListener('resize', later); };
}

let users = 0;
let stop = null;

/** Called by each LegacyPanel while it is mounted; the watcher runs while at least one is. Returns the release function. */
export function acquireLegacyWatch(doc = globalThis.document) {
  users += 1;
  if (users === 1) stop = watchLegacyPanels(doc);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    users -= 1;
    if (users === 0 && stop) { stop(); stop = null; }
  };
}
