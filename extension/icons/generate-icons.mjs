/**
 * Generates the extension icon set as PNGs.
 *
 * Written by hand against the PNG spec rather than pulling in an image library:
 * the icons are four flat shapes, and this keeps the repo dependency-free while
 * leaving the artwork reviewable as code instead of opaque binaries.
 *
 *   node extension/icons/generate-icons.mjs
 */
import zlib from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT_DIR = path.dirname(fileURLToPath(import.meta.url));
const SIZES = [16, 32, 48, 128];

// --- PNG encoding -----------------------------------------------------------

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function encodePng(size, rgba) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: RGBA
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // adaptive filtering
  ihdr[12] = 0; // no interlace

  // Each scanline is prefixed with its filter type; 0 means "none".
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// --- Artwork ----------------------------------------------------------------

const hex = (value) => [
  parseInt(value.slice(1, 3), 16),
  parseInt(value.slice(3, 5), 16),
  parseInt(value.slice(5, 7), 16),
];

/** Signed distance to a rounded rectangle; negative inside. */
function roundedRectDistance(x, y, half, radius) {
  const dx = Math.abs(x) - (half - radius);
  const dy = Math.abs(y) - (half - radius);
  const outside = Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
  return outside + Math.min(Math.max(dx, dy), 0) - radius;
}

function composite(base, layer, alpha) {
  return base.map((channel, i) => Math.round(channel * (1 - alpha) + layer[i] * alpha));
}

/**
 * The mark: a rounded indigo tile with a white lens and a coloured pupil —
 * "an eye on the screen". The pupil turns red for the recording variant so the
 * paused state is distinguishable at 16px.
 */
function drawIcon(size, { pupil }) {
  const tile = hex('#4f46e5');
  const lens = [255, 255, 255];
  const pupilColor = hex(pupil);

  const rgba = Buffer.alloc(size * size * 4);
  const SS = 4; // supersampling factor, for antialiased edges at 16px
  const half = size / 2;

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;

      for (let sy = 0; sy < SS; sy += 1) {
        for (let sx = 0; sx < SS; sx += 1) {
          const px = x + (sx + 0.5) / SS - half;
          const py = y + (sy + 0.5) / SS - half;

          if (roundedRectDistance(px, py, half, size * 0.24) > 0) continue;

          let color = tile;
          const radius = Math.hypot(px, py);
          if (radius < size * 0.3) color = composite(color, lens, 1);
          if (radius < size * 0.14) color = composite(color, pupilColor, 1);

          r += color[0];
          g += color[1];
          b += color[2];
          a += 255;
        }
      }

      const samples = SS * SS;
      const offset = (y * size + x) * 4;
      const coverage = a / samples / 255;
      // Premultiplied averages would darken the edge; divide by covered samples.
      const covered = Math.max(a / 255, 1);
      rgba[offset] = Math.round(r / covered);
      rgba[offset + 1] = Math.round(g / covered);
      rgba[offset + 2] = Math.round(b / covered);
      rgba[offset + 3] = Math.round(coverage * 255);
    }
  }

  return rgba;
}

for (const size of SIZES) {
  fs.writeFileSync(
    path.join(OUT_DIR, `icon-${size}.png`),
    encodePng(size, drawIcon(size, { pupil: '#4f46e5' })),
  );
  fs.writeFileSync(
    path.join(OUT_DIR, `icon-rec-${size}.png`),
    encodePng(size, drawIcon(size, { pupil: '#dc2626' })),
  );
}

console.log(`Wrote ${SIZES.length * 2} icons to ${OUT_DIR}`);
