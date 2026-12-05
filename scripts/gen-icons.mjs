/**
 * Generates minimal PNG icons for the 360 Proctor PWA.
 * Pure Node.js — no extra dependencies.
 * Run: node scripts/gen-icons.mjs
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT = join(__dirname, '..', 'apps', 'web', 'public');
mkdirSync(OUT, { recursive: true });

// Colours — dark bg, accent blue circle
const BG = [11, 13, 16];       // #0b0d10
const CIRCLE = [76, 201, 240]; // #4cc9f0

// ── CRC32 ──────────────────────────────────────────────────────────────────────
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c;
  }
  return t;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (const b of buf) crc = CRC_TABLE[(crc ^ b) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const t  = Buffer.from(type, 'ascii');
  const len = Buffer.allocUnsafe(4); len.writeUInt32BE(data.length);
  const crc = Buffer.allocUnsafe(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
  return Buffer.concat([len, t, data, crc]);
}

// ── PNG builder ────────────────────────────────────────────────────────────────
function makePng(size) {
  // IHDR: RGB, 8-bit, no interlace
  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;

  // Raw scanlines: filter(1) + RGB pixels
  const raw = Buffer.allocUnsafe(size * (1 + size * 3));
  const cx = size / 2, cy = size / 2;
  const outerR = size * 0.46;  // big circle
  const innerR = size * 0.28;  // inner hole → ring effect

  for (let y = 0; y < size; y++) {
    const base = y * (1 + size * 3);
    raw[base] = 0; // filter: None
    for (let x = 0; x < size; x++) {
      const dx = x - cx, dy = y - cy;
      const d2 = dx * dx + dy * dy;
      const inRing = d2 <= outerR * outerR && d2 >= innerR * innerR;
      const px = base + 1 + x * 3;
      const col = inRing ? CIRCLE : BG;
      raw[px] = col[0]; raw[px + 1] = col[1]; raw[px + 2] = col[2];
    }
  }

  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

writeFileSync(join(OUT, 'icon-192.png'), makePng(192));
writeFileSync(join(OUT, 'icon-512.png'), makePng(512));
writeFileSync(join(OUT, 'apple-touch-icon.png'), makePng(180));

console.log('✓ icons written to apps/web/public/');
