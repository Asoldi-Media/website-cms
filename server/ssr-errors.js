/** The answer for a page the server could not build: 503, retry hint, no indexing, counted in the health body. */
import { noteSsrError } from './health.js';
import { esc } from './sanitize.js';
import { storefrontStrings } from './i18n/index.js';

export const RETRY_AFTER_SECONDS = 30;

function plainPage(strings) {
  const s = strings || storefrontStrings('nb');
  return `<!doctype html><html lang="${esc(s.locale.html)}"><head><meta charset="utf-8"><meta name="robots" content="noindex"><title>${esc(s.content.unavailableTitle)}</title></head><body><h1>${esc(s.content.unavailableTitle)}</h1><p>${esc(s.content.unavailableBody)}</p></body></html>`;
}

/**
 * Send the 503 page. `render()` returns the page inside the site shell; when it throws or is not given, a plain page
 * is sent. The error is counted (health `ssr.errors24h`) and never shown to the visitor. A response that already
 * started is ended as it is.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {unknown} error
 * @param {{render?: (() => string)|null, strings?: object, log?: {error?: Function}}} [options]
 */
export function sendUnavailable(req, res, error, { render = null, strings = null, log = console } = {}) {
  noteSsrError();
  try {
    log.error?.(`[client-cms] a page could not be built: ${String(error?.message || error).slice(0, 200)}`);
  } catch {
    /* logging must not matter */
  }
  if (res.headersSent) {
    res.end();
    return;
  }
  let html;
  try {
    html = render ? String(render() || '') : '';
  } catch {
    html = '';
  }
  if (!html) html = plainPage(strings);
  res.status(503);
  res.setHeader('Retry-After', String(RETRY_AFTER_SECONDS));
  res.setHeader('X-Robots-Tag', 'noindex');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Content-Length', Buffer.byteLength(html));
  if (req.method === 'HEAD') res.end();
  else res.end(html);
}
