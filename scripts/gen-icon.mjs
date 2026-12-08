import { deflateSync } from 'node:zlib';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const size = 512;

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  crcTable[n] = c >>> 0;
}

function crc32(buffer) {
  let c = 0xffffffff;
  for (let index = 0; index < buffer.length; index += 1) {
    c = crcTable[(c ^ buffer[index]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const typeBuffer = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crcBuffer = Buffer.alloc(4);
  crcBuffer.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
  return Buffer.concat([length, typeBuffer, data, crcBuffer]);
}

const raw = Buffer.alloc((size * 4 + 1) * size);
const center = (size - 1) / 2;
const radius = size * 0.42;
const coreRadius = size * 0.135;

for (let y = 0; y < size; y += 1) {
  const rowStart = y * (size * 4 + 1);
  raw[rowStart] = 0;
  for (let x = 0; x < size; x += 1) {
    const offset = rowStart + 1 + x * 4;
    const dx = (x - center) / radius;
    const dy = (y - center) / radius;
    const distance = Math.sqrt(dx * dx + dy * dy);

    let r = 0;
    let g = 0;
    let b = 0;
    let a = 0;

    if (distance <= 1) {
      const shade = Math.max(0, 1 - distance);
      const highlight = Math.max(0, 1 - Math.hypot((x - size * 0.36) / radius, (y - size * 0.3) / radius));
      r = 18 + 26 * shade + 30 * highlight;
      g = 24 + 34 * shade + 34 * highlight;
      b = 36 + 52 * shade + 40 * highlight;
      a = 255;
    }

    const coreDistance = Math.hypot((x - center) / coreRadius, (y - center) / coreRadius);
    if (coreDistance <= 1) {
      const glow = Math.max(0, 1 - coreDistance);
      r = 60 + 120 * glow;
      g = 110 + 120 * glow;
      b = 240 + 15 * glow;
      a = 255;
    }
    const halo = Math.hypot((x - center) / (coreRadius * 1.9), (y - center) / (coreRadius * 1.9));
    if (halo > 1 && halo < 1.5 && a > 0) {
      const strength = (1.5 - halo) * 2;
      r = Math.min(255, r + 40 * strength);
      g = Math.min(255, g + 70 * strength);
      b = Math.min(255, b + 90 * strength);
    }

    raw[offset] = Math.round(r);
    raw[offset + 1] = Math.round(g);
    raw[offset + 2] = Math.round(b);
    raw[offset + 3] = Math.round(a);
  }
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(size, 0);
ihdr.writeUInt32BE(size, 4);
ihdr[8] = 8;
ihdr[9] = 6;
ihdr[10] = 0;
ihdr[11] = 0;
ihdr[12] = 0;

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);

const root = process.cwd();
const outputDir = path.join(root, 'build');
await mkdir(outputDir, { recursive: true });
await writeFile(path.join(outputDir, 'icon.png'), png);
console.log(`图标已生成: build/icon.png (${size}x${size})`);
