/** Pixel diff of two PNG buffers (pngjs + pixelmatch). No browser. */
import { loadModule } from './load-module.mjs';

function pngjs() {
  const mod = loadModule('pngjs');
  if (!mod?.PNG) throw new Error('pngjs is not installed. Pass --modules <dir that holds node_modules/pngjs>.');
  return mod.PNG;
}

function pixelmatch() {
  const mod = loadModule('pixelmatch');
  const fn = mod?.default || mod;
  if (typeof fn !== 'function') throw new Error('pixelmatch is not installed. Pass --modules <dir that holds node_modules/pixelmatch>.');
  return fn;
}

/** Decode a PNG buffer to { width, height, data }. */
export function readPng(buf) {
  return pngjs().sync.read(buf);
}

/** Encode a raw RGBA image. `data` is a Buffer or Uint8Array of length width*height*4. */
export function writePng({ width, height, data }) {
  const PNG = pngjs();
  const png = new PNG({ width, height });
  Buffer.from(data).copy(png.data);
  return PNG.sync.write(png);
}

/**
 * Compare two PNG buffers.
 * `threshold` is pixelmatch's per-pixel threshold (0.1 ignores anti-aliasing).
 * `ratio` is the share of pixels that differ (0..1). A different size has ratio 1 and sameSize false.
 */
export function diffPng(aBuf, bBuf, { threshold = 0.1 } = {}) {
  const a = readPng(aBuf);
  const b = readPng(bBuf);
  if (a.width !== b.width || a.height !== b.height) {
    return { sameSize: false, ratio: 1, different: null, width: a.width, height: a.height, otherWidth: b.width, otherHeight: b.height };
  }
  const different = pixelmatch()(a.data, b.data, null, a.width, a.height, { threshold });
  return { sameSize: true, ratio: different / (a.width * a.height), different, width: a.width, height: a.height };
}

/** True when the diff is over `maxRatio` (0.005 is 0.5 %, 0.001 is 0.1 %) or the size differs. */
export function overRatio(diff, maxRatio) {
  if (!diff.sameSize) return true;
  return diff.ratio > maxRatio;
}
