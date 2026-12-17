// Draws build/icon.png (256×256: a rounded blue square, a white play triangle, a red record dot), with no image
// libraries: 4×4 supersampling, then a PNG written by hand. electron-builder makes the .ico from it.
// Replace build/icon.png with a designed one any time: this only writes it when it's missing (--force redraws).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'build', 'icon.png');
if (fs.existsSync(out) && !process.argv.includes('--force')) process.exit(0);

const N = 256, S = 4;
const inRoundRect = (x, y, m, r) => {
  const lo = m + r, hi = N - m - r;
  const cx = Math.min(Math.max(x, lo), hi), cy = Math.min(Math.max(y, lo), hi);
  return x >= m && x <= N - m && y >= m && y <= N - m && (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
};
const inTriangle = (x, y) => {   // pointing right, a little left of centre
  const [ax, ay, bx, by, cx, cy] = [92, 70, 92, 186, 190, 128];
  const s = (px, py, qx, qy, rx, ry) => (px - rx) * (qy - ry) - (qx - rx) * (py - ry);
  const d1 = s(x, y, ax, ay, bx, by), d2 = s(x, y, bx, by, cx, cy), d3 = s(x, y, cx, cy, ax, ay);
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
};
const inDot = (x, y) => (x - 196) ** 2 + (y - 60) ** 2 <= 22 ** 2;

const px = Buffer.alloc(N * N * 4);
for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
  let r = 0, g = 0, b = 0, a = 0;
  for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
    const sx = x + (i + 0.5) / S, sy = y + (j + 0.5) / S;
    if (!inRoundRect(sx, sy, 8, 48)) continue;
    let c;
    if (inDot(sx, sy)) c = [235, 64, 52];
    else if (inTriangle(sx, sy)) c = [255, 255, 255];
    else { const t = sy / N; c = [Math.round(37 + 20 * t), Math.round(99 - 40 * t), Math.round(235 - 60 * t)]; }   // blue, darker down
    r += c[0]; g += c[1]; b += c[2]; a += 255;
  }
  const n = S * S, k = (y * N + x) * 4, cov = a / 255;
  px[k] = cov ? Math.round(r / cov) : 0; px[k + 1] = cov ? Math.round(g / cov) : 0; px[k + 2] = cov ? Math.round(b / cov) : 0; px[k + 3] = Math.round(a / n);
}

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = buf => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(N, 0); ihdr.writeUInt32BE(N, 4); ihdr[8] = 8; ihdr[9] = 6;   // 8-bit RGBA
const raw = Buffer.alloc(N * (N * 4 + 1));
for (let y = 0; y < N; y++) { raw[y * (N * 4 + 1)] = 0; px.copy(raw, y * (N * 4 + 1) + 1, y * N * 4, (y + 1) * N * 4); }
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]));
console.log(`icon: ${out}`);
