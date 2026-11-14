/**
 * Width and height from an image header. PNG, JPEG (baseline and progressive, APP and EXIF skipped),
 * WebP (VP8, VP8L, VP8X), GIF and SVG. A short or broken header returns null and does not throw.
 */

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function box(width, height, type) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) return null;
  if (width > 1_000_000 || height > 1_000_000) return null;
  return { width: Math.round(width), height: Math.round(height), type };
}

function pngSize(buf) {
  if (buf.length < 24) return null;
  for (let i = 0; i < PNG_SIG.length; i += 1) if (buf[i] !== PNG_SIG[i]) return null;
  if (buf.toString('ascii', 12, 16) !== 'IHDR') return null;
  return box(buf.readUInt32BE(16), buf.readUInt32BE(20), 'png');
}

function jpegSize(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let i = 2;
  while (i < buf.length) {
    if (buf[i] !== 0xff) return null;
    while (i < buf.length && buf[i] === 0xff) i += 1;
    if (i >= buf.length) return null;
    const marker = buf[i];
    i += 1;
    // Standalone markers carry no length (padding, restart, start and end of image).
    if (marker === 0x01 || marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (i + 1 >= buf.length) return null;
    const length = buf.readUInt16BE(i);
    if (length < 2 || i + length > buf.length) return null;
    const sof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (sof) {
      if (length < 7) return null;
      return box(buf.readUInt16BE(i + 5), buf.readUInt16BE(i + 3), 'jpeg');
    }
    i += length;
  }
  return null;
}

function gifSize(buf) {
  if (buf.length < 10) return null;
  const head = buf.toString('ascii', 0, 6);
  if (head !== 'GIF87a' && head !== 'GIF89a') return null;
  return box(buf.readUInt16LE(6), buf.readUInt16LE(8), 'gif');
}

function webpSize(buf) {
  if (buf.length < 12 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') return null;
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const tag = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const data = offset + 8;
    if (size > buf.length || data > buf.length) return null;
    if (tag === 'VP8X' && data + 10 <= buf.length) {
      const width = 1 + (buf[data + 4] | (buf[data + 5] << 8) | (buf[data + 6] << 16));
      const height = 1 + (buf[data + 7] | (buf[data + 8] << 8) | (buf[data + 9] << 16));
      return box(width, height, 'webp');
    }
    if (tag === 'VP8 ' && data + 10 <= buf.length) {
      if (buf[data + 3] !== 0x9d || buf[data + 4] !== 0x01 || buf[data + 5] !== 0x2a) return null;
      return box(buf.readUInt16LE(data + 6) & 0x3fff, buf.readUInt16LE(data + 8) & 0x3fff, 'webp');
    }
    if (tag === 'VP8L' && data + 5 <= buf.length) {
      if (buf[data] !== 0x2f) return null;
      const bits = buf.readUInt32LE(data + 1);
      return box((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1, 'webp');
    }
    offset = data + size + (size & 1);
  }
  return null;
}

function lengthToPx(raw) {
  const match = String(raw || '').trim().match(/^([0-9]*\.?[0-9]+)\s*(px|in|cm|mm|pt|pc|em|ex|%)?$/i);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value <= 0) return null;
  const unit = (match[2] || 'px').toLowerCase();
  const factor = { px: 1, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, pt: 96 / 72, pc: 16 }[unit];
  if (!factor) return null;
  return value * factor;
}

function attrValue(attrs, name) {
  const match = attrs.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i'));
  return match ? (match[1] ?? match[2] ?? '') : '';
}

function svgSize(buf) {
  const text = buf.toString('utf8');
  const open = text.match(/<svg\b([^>]*)>/i);
  if (!open) return null;
  const attrs = open[1] || '';
  const width = lengthToPx(attrValue(attrs, 'width'));
  const height = lengthToPx(attrValue(attrs, 'height'));
  if (width && height) return box(width, height, 'svg');
  const viewBox = attrValue(attrs, 'viewBox').trim().split(/[\s,]+/);
  if (viewBox.length === 4) {
    const boxWidth = Number(viewBox[2]);
    const boxHeight = Number(viewBox[3]);
    if (boxWidth > 0 && boxHeight > 0) return box(boxWidth, boxHeight, 'svg');
  }
  return null;
}

/**
 * `{width, height, type}` from the header, or null.
 * @param {Buffer|Uint8Array|string} buffer
 * @returns {{width: number, height: number, type: string}|null}
 */
export function imageSize(buffer) {
  try {
    if (buffer == null) return null;
    const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
    if (!buf.length) return null;
    if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50) return pngSize(buf);
    if (buf[0] === 0xff && buf[1] === 0xd8) return jpegSize(buf);
    if (buf.length >= 6 && buf.toString('ascii', 0, 3) === 'GIF') return gifSize(buf);
    if (buf.length >= 4 && buf.toString('ascii', 0, 4) === 'RIFF') return webpSize(buf);
    const start = buf.subarray(0, Math.min(buf.length, 400)).toString('utf8').trimStart();
    if (start.startsWith('<')) return svgSize(buf);
    return null;
  } catch {
    return null;
  }
}
