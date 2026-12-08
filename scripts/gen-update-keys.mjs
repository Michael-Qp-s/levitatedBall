import { generateKeyPairSync } from 'node:crypto';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const publicPath = path.join(root, 'resources', 'update-public-key.pem');
const privatePath = path.join(root, '.dev-keys', 'update-private-key.pem');
const force = process.argv.includes('--force');

async function exists(file) {
  try {
    await readFile(file);
    return true;
  } catch {
    return false;
  }
}

if (!force && (await exists(publicPath)) && (await exists(privatePath))) {
  console.log('密钥已存在：');
  console.log(`  公钥（随应用发布）: ${path.relative(root, publicPath)}`);
  console.log(`  私钥（仅本地，勿提交）: ${path.relative(root, privatePath)}`);
  console.log('如需重新生成，请加 --force（旧签名将全部失效）。');
  process.exit(0);
}

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
await mkdir(path.dirname(publicPath), { recursive: true });
await mkdir(path.dirname(privatePath), { recursive: true });

await writeFile(
  publicPath,
  publicKey.export({ type: 'spki', format: 'pem' }),
  'utf8',
);
await writeFile(
  privatePath,
  privateKey.export({ type: 'pkcs8', format: 'pem' }),
  { encoding: 'utf8', mode: 0o600 },
);
await chmod(privatePath, 0o600);

console.log('已生成 Ed25519 更新签名密钥：');
console.log(`  公钥（随应用发布）: ${path.relative(root, publicPath)}`);
console.log(`  私钥（仅本地，勿提交）: ${path.relative(root, privatePath)}`);
