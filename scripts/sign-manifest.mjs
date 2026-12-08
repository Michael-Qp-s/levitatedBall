import { createHash, createPrivateKey, sign } from 'node:crypto';
import { readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * 用法：
 *   node scripts/sign-manifest.mjs [--input updates/manifest-input.json] [--key .dev-keys/update-private-key.pem] [--output updates/manifest.json]
 *
 * manifest-input.json 示例：
 * {
 *   "version": "0.2.0",
 *   "channel": "stable",
 *   "releaseNotes": "修复若干问题",
 *   "baseUrl": "https://updates.example.com/stable",
 *   "artifacts": {
 *     "darwin-arm64": { "file": "Levitated-Ball-0.2.0-arm64.dmg", "format": "dmg" }
 *   }
 * }
 */

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return fallback;
  return process.argv[index + 1] ?? fallback;
}

function signaturePayload(manifest, platformKey, platform) {
  return [
    'levitated-ball-update-v1',
    manifest.version,
    manifest.channel,
    manifest.publishedAt,
    platformKey,
    String(platform.size),
    platform.sha256.toLowerCase(),
    platform.url,
  ].join('\n');
}

const root = process.cwd();
const inputPath = path.resolve(root, arg('input', 'updates/manifest-input.json'));
const keyPath = path.resolve(root, arg('key', '.dev-keys/update-private-key.pem'));
const outputPath = path.resolve(root, arg('output', 'updates/stable.json'));

const input = JSON.parse(await readFile(inputPath, 'utf8'));
const privateKey = createPrivateKey(await readFile(keyPath, 'utf8'));
const baseDir = path.dirname(inputPath);

if (!input.version || !input.channel || !input.baseUrl || !input.artifacts) {
  throw new Error('manifest-input.json 需要包含 version、channel、baseUrl、artifacts');
}

const publishedAt = input.publishedAt ?? new Date().toISOString();
const manifest = {
  version: input.version,
  channel: input.channel,
  releaseNotes: input.releaseNotes ?? '',
  publishedAt,
  platforms: {},
};

for (const [platformKey, artifact] of Object.entries(input.artifacts)) {
  const filePath = path.resolve(baseDir, artifact.file);
  const info = await stat(filePath);
  const buffer = await readFile(filePath);
  const sha256 = createHash('sha256').update(buffer).digest('hex');
  const url =
    artifact.url ??
    `${String(input.baseUrl).replace(/\/$/, '')}/${encodeURIComponent(path.basename(filePath))}`;
  const entry = {
    url,
    size: info.size,
    sha256,
    signature: '',
    format: artifact.format,
  };
  const payload = signaturePayload({ ...manifest, publishedAt }, platformKey, entry);
  entry.signature = sign(null, Buffer.from(payload, 'utf8'), privateKey).toString('base64');
  manifest.platforms[platformKey] = entry;
  console.log(`已签名 ${platformKey}: ${path.basename(filePath)} (${info.size} 字节)`);
}

await writeFile(outputPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
console.log(`发布清单已写入: ${path.relative(root, outputPath)}`);
