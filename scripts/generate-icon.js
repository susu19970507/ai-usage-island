'use strict';
// Generates a crisp multi-size Windows .ico (256, 48, 32, 16) matching the
// AI Usage Island obsidian capsule + emerald indicator aesthetic using only Node stdlib.

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function renderIconPng(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const half = (size - 1) / 2;
  const aa = 1.35 / size;

  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0;
    const ny = (y - half) / half; // -1..1
    for (let x = 0; x < size; x++) {
      const nx = (x - half) / half; // -1..1

      // Rounded squircle outer badge (iOS/macOS style dark obsidian card)
      const ax = Math.abs(nx);
      const ay = Math.abs(ny);
      const rCorner = 0.42;
      const boxLim = 0.92 - rCorner;
      const qx = Math.max(ax - boxLim, 0);
      const qy = Math.max(ay - boxLim, 0);
      const cardDist = Math.hypot(qx, qy) - rCorner;
      const cardAlpha = 1 - smoothstep(-aa, aa, cardDist);

      if (cardAlpha <= 0.001) continue;

      // Subtle vertical obsidian gradient + top specular sheen
      const grad = (ny + 1) * 0.5;
      let r = 20 + (1 - grad) * 14;
      let g = 23 + (1 - grad) * 16;
      let b = 34 + (1 - grad) * 24;

      // Crisp 1px-like inner rim border
      const rim = smoothstep(-0.065, -0.025, cardDist) * (1 - smoothstep(-0.01, 0.015, cardDist));
      r += rim * 44;
      g += rim * 52;
      b += rim * 76;

      // Dynamic Island floating dark pill in upper-center
      const pillCx = 0;
      const pillCy = -0.14;
      const pillHalfW = 0.34;
      const pillRad = 0.23;
      const pdx = Math.max(Math.abs(nx - pillCx) - pillHalfW, 0);
      const pdy = ny - pillCy;
      const pillDist = Math.hypot(pdx, pdy) - pillRad;
      const pillAlpha = 1 - smoothstep(-aa, aa, pillDist);

      if (pillAlpha > 0) {
        const pr = 9;
        const pg = 10;
        const pb = 15;
        r = r * (1 - pillAlpha) + pr * pillAlpha;
        g = g * (1 - pillAlpha) + pg * pillAlpha;
        b = b * (1 - pillAlpha) + pb * pillAlpha;

        // Subtle pill outline
        const pillRim = smoothstep(-0.045, -0.015, pillDist) * (1 - smoothstep(-0.005, 0.015, pillDist));
        r += pillRim * 58;
        g += pillRim * 70;
        b += pillRim * 105;
      }

      // Glowing emerald status dot on left of pill
      const dotDist = Math.hypot(nx - (-0.31), ny - pillCy) - 0.105;
      const dotGlow = Math.exp(-Math.max(dotDist, 0) * 9.5) * 0.45 * pillAlpha;
      r += dotGlow * 34;
      g += dotGlow * 211;
      b += dotGlow * 153;

      const dotAlpha = 1 - smoothstep(-aa, aa, dotDist);
      if (dotAlpha > 0) {
        r = r * (1 - dotAlpha) + 46 * dotAlpha;
        g = g * (1 - dotAlpha) + 229 * dotAlpha;
        b = b * (1 - dotAlpha) + 157 * dotAlpha;
      }

      // Clean bright status bar inside right side of pill
      const barCx = 0.14;
      const barHalfW = 0.20;
      const barRad = 0.055;
      const bdx = Math.max(Math.abs(nx - barCx) - barHalfW, 0);
      const bdy = ny - pillCy;
      const barDist = Math.hypot(bdx, bdy) - barRad;
      const barAlpha = 1 - smoothstep(-aa, aa, barDist);
      if (barAlpha > 0) {
        const barFill = nx < 0.24 ? 1 : 0.28;
        const br = 99 * barFill + 230 * (1 - barFill) * 0.25;
        const bg = 179 * barFill + 235 * (1 - barFill) * 0.25;
        const bb = 255 * barFill + 245 * (1 - barFill) * 0.25;
        r = r * (1 - barAlpha) + br * barAlpha;
        g = g * (1 - barAlpha) + bg * barAlpha;
        b = b * (1 - barAlpha) + bb * barAlpha;
      }

      // Lower dual progress bars representing AI quota telemetry
      const drawTrack = (cy, fillEnd, fillR, fillG, fillB) => {
        const halfW = 0.46;
        const rad = 0.068;
        const dx = Math.max(Math.abs(nx) - halfW, 0);
        const dy = ny - cy;
        const dist = Math.hypot(dx, dy) - rad;
        const alpha = 1 - smoothstep(-aa, aa, dist);
        if (alpha <= 0) return;
        const filled = 1 - smoothstep(fillEnd - aa, fillEnd + aa, nx);
        const tr = 42 * (1 - filled) + fillR * filled;
        const tg = 48 * (1 - filled) + fillG * filled;
        const tb = 64 * (1 - filled) + fillB * filled;
        r = r * (1 - alpha) + tr * alpha;
        g = g * (1 - alpha) + tg * alpha;
        b = b * (1 - alpha) + tb * alpha;
      };

      drawTrack(0.28, 0.22, 56, 217, 169);
      drawTrack(0.51, -0.02, 139, 123, 255);

      const off = rowStart + 1 + x * 4;
      raw[off] = Math.max(0, Math.min(255, Math.round(r)));
      raw[off + 1] = Math.max(0, Math.min(255, Math.round(g)));
      raw[off + 2] = Math.max(0, Math.min(255, Math.round(b)));
      raw[off + 3] = Math.max(0, Math.min(255, Math.round(cardAlpha * 255)));
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function buildIco(sizes) {
  const images = sizes.map((size) => ({ size, data: renderIconPng(size) }));
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // ICO type
  header.writeUInt16LE(images.length, 4);

  const entries = [];
  let offset = 6 + images.length * 16;
  for (const img of images) {
    const entry = Buffer.alloc(16);
    entry[0] = img.size >= 256 ? 0 : img.size;
    entry[1] = img.size >= 256 ? 0 : img.size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4); // planes
    entry.writeUInt16LE(32, 6); // bpp
    entry.writeUInt32LE(img.data.length, 8);
    entry.writeUInt32LE(offset, 12);
    entries.push(entry);
    offset += img.data.length;
  }

  return Buffer.concat([header, ...entries, ...images.map((i) => i.data)]);
}

const outDir = path.join(__dirname, '..', 'assets');
fs.mkdirSync(outDir, { recursive: true });
const icoPath = path.join(outDir, 'icon.ico');
const pngPath = path.join(outDir, 'icon.png');
fs.writeFileSync(icoPath, buildIco([256, 64, 48, 32, 16]));
fs.writeFileSync(pngPath, renderIconPng(256));
console.log(`Generated ${icoPath} (${fs.statSync(icoPath).size} bytes) and ${pngPath}`);
