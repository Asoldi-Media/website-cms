/**
 * Keeps every unchanged panel (an element with the cms-legacy class) repaired as it renders and changes:
 * names for controls, titles for frames, keyboard reach for scrolling regions (legacy-a11y.js).
 * One observer for the page; it goes away when the panels are rebuilt and the class is no longer used.
 */
import { t } from '../i18n/index.js';
import { repairLegacy } from '../panels/shared/legacy-a11y.js';
import '../panels/shared/texts.js';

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
