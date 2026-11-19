/**
 * The page head while a React host shows the admin (the package export './ClientCMS'). On mount the
 * admin adds its own robots meta, noindex,nofollow, even when the host page already has one (a
 * crawler follows the strictest robots rule it finds), and notes the host's <html lang> and title,
 * which the admin changes while it is open. On unmount it removes its meta and puts the lang and the
 * title back, so the host's other pages are indexed and labelled as before. The prebuilt /admin page
 * does not need this: its index.html is the admin's own and carries the robots meta. No React here.
 */
export const ADMIN_HEAD_ATTR = 'data-cms-admin';

const pages = new WeakMap();

/**
 * Take over the head of doc (default: document) and return the undo. Mounts are counted per
 * document, so the host's head comes back when the last admin on the page has unmounted. Calling
 * the undo twice is safe.
 * @param {Document|null} [doc]
 * @returns {() => void}
 */
export function enterAdminHead(doc = typeof document === 'undefined' ? null : document) {
  const root = doc?.documentElement;
  if (!doc?.head || !root) return () => {};
  let page = pages.get(doc);
  if (!page) {
    const meta = doc.createElement('meta');
    meta.setAttribute('name', 'robots');
    meta.setAttribute('content', 'noindex,nofollow');
    meta.setAttribute(ADMIN_HEAD_ATTR, 'robots');
    doc.head.appendChild(meta);
    page = { mounts: 0, meta, lang: root.getAttribute('lang'), title: doc.title };
    pages.set(doc, page);
  }
  page.mounts += 1;
  let left = false;
  return () => {
    if (left) return;
    left = true;
    page.mounts -= 1;
    if (page.mounts > 0) return;
    pages.delete(doc);
    page.meta.remove();
    if (page.lang === null) root.removeAttribute('lang');
    else root.setAttribute('lang', page.lang);
    doc.title = page.title;
  };
}
