/**
 * The admin's style scope for React hosts. The package export './ClientCMS' brings its own
 * stylesheet (admin-dist/client-cms.css), and every rule in it sits under this class. ClientCMS puts
 * the class on <html> while the admin is mounted and takes it off when the admin unmounts, so the
 * host's other pages never match an admin rule. No React here: the build reads the name too.
 */
export const ADMIN_SCOPE = 'cms-admin-scope';

const mounts = new WeakMap();

/**
 * Put the scope class on root (default: <html>) and return the undo. Mounts are counted per root,
 * so the class stays until the last admin on the page has unmounted. Calling the undo twice is safe.
 * @param {Element|null} [root]
 * @returns {() => void}
 */
export function enterAdminScope(root = typeof document === 'undefined' ? null : document.documentElement) {
  if (!root?.classList) return () => {};
  mounts.set(root, (mounts.get(root) || 0) + 1);
  root.classList.add(ADMIN_SCOPE);
  let left = false;
  return () => {
    if (left) return;
    left = true;
    const remaining = Math.max(0, (mounts.get(root) || 1) - 1);
    mounts.set(root, remaining);
    if (remaining === 0) root.classList.remove(ADMIN_SCOPE);
  };
}
