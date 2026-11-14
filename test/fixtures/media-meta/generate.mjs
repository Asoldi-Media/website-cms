/**
 * Builds the ten synthetic image headers used by the media metadata tests.
 * Every file is generated here. Nothing in this folder is a photograph.
 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { imageSize } from '../../../server/image-size.js';

const GENERATOR = 'generate.mjs';

function png(width, height) {
  const buf = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

function jpeg({ width, height, progressive = false, exif = false }) {
  const payload = Buffer.alloc(exif ? 64 : 48, 0x20);
  if (exif) payload.write('Exif\0\0', 0, 'ascii');
  const app = Buffer.alloc(4 + payload.length);
  app[0] = 0xff;
  app[1] = 0xe1;
  app.writeUInt16BE(2 + payload.length, 2);
  payload.copy(app, 4);
  const sof = Buffer.alloc(10);
  sof[0] = 0xff;
  sof[1] = progressive ? 0xc2 : 0xc0;
  sof.writeUInt16BE(8, 2);
  sof[4] = 8;
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  sof[9] = 1;
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app, sof]);
}

function gif(version, width, height) {
  const buf = Buffer.alloc(10);
  buf.write(version, 0, 'ascii');
  buf.writeUInt16LE(width, 6);
  buf.writeUInt16LE(height, 8);
  return buf;
}

function webpLossy(width, height) {
  const data = Buffer.alloc(10);
  data[3] = 0x9d;
  data[4] = 0x01;
  data[5] = 0x2a;
  data.writeUInt16LE(width & 0x3fff, 6);
  data.writeUInt16LE(height & 0x3fff, 8);
  const chunk = Buffer.alloc(8 + data.length);
  chunk.write('VP8 ', 0, 'ascii');
  chunk.writeUInt32LE(data.length, 4);
  data.copy(chunk, 8);
  const body = Buffer.concat([Buffer.from('WEBP', 'ascii'), chunk]);
  const riff = Buffer.alloc(8);
  riff.write('RIFF', 0, 'ascii');
  riff.writeUInt32LE(body.length, 4);
  return Buffer.concat([riff, body]);
}

function webpLossless(width, height) {
  const bits = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14);
  const data = Buffer.alloc(5);
  data[0] = 0x2f;
  data.writeUInt32LE(bits >>> 0, 1);
  const chunk = Buffer.alloc(8 + data.length);
  chunk.write('VP8L', 0, 'ascii');
  chunk.writeUInt32LE(data.length, 4);
  data.copy(chunk, 8);
  const body = Buffer.concat([Buffer.from('WEBP', 'ascii'), chunk]);
  const riff = Buffer.alloc(8);
  riff.write('RIFF', 0, 'ascii');
  riff.writeUInt32LE(body.length, 4);
  return Buffer.concat([riff, body]);
}

function svg(attrs) {
  const head = '<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg" data-pad="';
  const tail = `" ${attrs}></svg>\n`;
  const pad = 'a'.repeat(tail.length + 8);
  return Buffer.from(`${head}${pad}${tail}`, 'utf8');
}

const SPECS = [
  { name: 'square.png', type: 'png', width: 32, height: 16, bytes: () => png(32, 16) },
  { name: 'wide.png', type: 'png', width: 80, height: 60, bytes: () => png(80, 60) },
  { name: 'exif.jpg', type: 'jpeg', width: 320, height: 240, bytes: () => jpeg({ width: 320, height: 240, exif: true }) },
  { name: 'progressive.jpg', type: 'jpeg', width: 160, height: 90, bytes: () => jpeg({ width: 160, height: 90, progressive: true }) },
  { name: 'lossy.webp', type: 'webp', width: 16, height: 16, bytes: () => webpLossy(16, 16) },
  { name: 'lossless.webp', type: 'webp', width: 64, height: 48, bytes: () => webpLossless(64, 48) },
  { name: 'old.gif', type: 'gif', width: 12, height: 8, bytes: () => gif('GIF87a', 12, 8) },
  { name: 'new.gif', type: 'gif', width: 40, height: 30, bytes: () => gif('GIF89a', 40, 30) },
  { name: 'units.svg', type: 'svg', width: 192, height: 96, bytes: () => svg('width="2in" height="1in"') },
  { name: 'viewbox.svg', type: 'svg', width: 640, height: 480, bytes: () => svg('viewBox="0 0 640 480"') },
];

/** The ten headers and the manifest that describes them. */
export function buildFixtures() {
  const files = SPECS.map((spec) => {
    const bytes = spec.bytes();
    const size = imageSize(bytes);
    if (!size || size.width !== spec.width || size.height !== spec.height || size.type !== spec.type) {
      throw new Error(`${spec.name} parsed as ${JSON.stringify(size)}`);
    }
    const half = bytes.subarray(0, Math.floor(bytes.length / 2));
    if (imageSize(half) !== null) throw new Error(`${spec.name} still has a size in the first half`);
    return {
      name: spec.name,
      bytes,
      width: spec.width,
      height: spec.height,
      type: spec.type,
      provenance: { kind: 'generated', generator: GENERATOR },
    };
  });
  const manifest = {
    files: files.map(({ name, width, height, type, provenance }) => ({ name, width, height, type, provenance })),
  };
  return { files, manifest };
}

const here = dirname(fileURLToPath(import.meta.url));
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { files, manifest } = buildFixtures();
  for (const file of files) writeFileSync(join(here, file.name), file.bytes);
  writeFileSync(join(here, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
}
