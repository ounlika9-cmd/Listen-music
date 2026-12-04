import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ICONS_DIR = path.resolve('public', 'icons');
fs.mkdirSync(ICONS_DIR, { recursive: true });

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function renderIconPng(size) {
  const raw = Buffer.alloc(size * (1 + size * 4));
  const bars = [
    { x: 0.29, h: 0.16 },
    { x: 0.375, h: 0.36 },
    { x: 0.46, h: 0.5 },
    { x: 0.545, h: 0.31 },
    { x: 0.63, h: 0.21 },
    { x: 0.715, h: 0.11 },
  ];
  const barWidth = 0.047;

  for (let y = 0; y < size; y += 1) {
    const rowStart = y * (1 + size * 4);
    raw[rowStart] = 0; // filter type 0
    const ny = y / size;

    for (let x = 0; x < size; x += 1) {
      const nx = x / size;
      // Background gradient (#131824 -> #090B10)
      const t = (nx + ny) * 0.5;
      let r = Math.round(19 * (1 - t) + 9 * t);
      let g = Math.round(24 * (1 - t) + 11 * t);
      let b = Math.round(36 * (1 - t) + 16 * t);
      let a = 255;

      // Outer subtle ring
      const dx = nx - 0.5;
      const dy = ny - 0.5;
      const dist = Math.hypot(dx, dy);
      if (Math.abs(dist - 0.33) < 0.013) {
        r = Math.round(r * 0.65 + 245 * 0.35);
        g = Math.round(g * 0.65 + 158 * 0.35);
        b = Math.round(b * 0.65 + 11 * 0.35);
      }

      // Soundwave bars (#F59E0B -> #10B981)
      for (const bar of bars) {
        const halfH = bar.h / 2;
        if (
          nx >= bar.x &&
          nx <= bar.x + barWidth &&
          ny >= 0.5 - halfH &&
          ny <= 0.5 + halfH
        ) {
          const gMix = (nx - 0.28) / 0.48;
          r = Math.round(245 * (1 - gMix) + 16 * gMix);
          g = Math.round(158 * (1 - gMix) + 185 * gMix);
          b = Math.round(11 * (1 - gMix) + 129 * gMix);
          break;
        }
      }

      const px = rowStart + 1 + x * 4;
      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
      raw[px + 3] = a;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

fs.writeFileSync(path.join(ICONS_DIR, 'icon-192.png'), renderIconPng(192));
fs.writeFileSync(path.join(ICONS_DIR, 'icon-512.png'), renderIconPng(512));
console.log('Generated icon-192.png and icon-512.png');
