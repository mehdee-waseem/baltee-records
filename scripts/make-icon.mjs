// Renders the app icon (same design as src/renderer/icon.svg) to a 512×512 PNG
// with no dependencies: anti-aliased shapes drawn into a pixel buffer.
import { writeFileSync, mkdirSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const N = 512;
const S = N / 64; // svg units → pixels
const px = Buffer.alloc(N * N * 4);

const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const top = hex('#1f2735'), bot = hex('#0d1016'), mint = hex('#2fd4b4'), red = hex('#ff4b5c');
const clamp01 = (v) => Math.max(0, Math.min(1, v));

function roundRectSDF(x, y) {
  const c = 32 * S, half = 30 * S, r = 16 * S;
  const qx = Math.abs(x - c) - (half - r), qy = Math.abs(y - c) - (half - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

for (let y = 0; y < N; y++) {
  for (let x = 0; x < N; x++) {
    const cx = x + 0.5, cy = y + 0.5;
    let a = clamp01(0.5 - roundRectSDF(cx, cy));
    const t = (cx + cy) / (2 * N);
    let col = top.map((v, i) => v + (bot[i] - v) * t);
    const d = Math.hypot(cx - 32 * S, cy - 32 * S);
    const ring = clamp01(0.5 - (Math.abs(d - 17 * S) - 2.25 * S));
    col = col.map((v, i) => v + (mint[i] - v) * ring);
    const dot = clamp01(0.5 - (d - 9 * S));
    col = col.map((v, i) => v + (red[i] - v) * dot);
    const o = (y * N + x) * 4;
    px[o] = col[0]; px[o + 1] = col[1]; px[o + 2] = col[2]; px[o + 3] = Math.round(a * 255);
  }
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};
const raw = Buffer.alloc(N * (N * 4 + 1));
for (let y = 0; y < N; y++) px.copy(raw, y * (N * 4 + 1) + 1, y * N * 4, (y + 1) * N * 4);
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(N, 0); ihdr.writeUInt32BE(N, 4); ihdr[8] = 8; ihdr[9] = 6;
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
]);
mkdirSync('assets', { recursive: true });
writeFileSync('assets/icon.png', png);
console.log('assets/icon.png written');
