import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { AppConfig, UpdateManifest, UpdateManifestPlatform } from '../src/shared/types.ts';
import { DEFAULT_CONFIG } from '../src/main/config/defaults.ts';
import { normalizeConfig } from '../src/main/config/schema.ts';
import { resolveManifestUrl } from '../src/main/updater/builtin.ts';
import {
  manifestSignaturePayload,
  parseUpdateManifest,
  verifyPlatformSignature,
} from '../src/main/updater/manifest.ts';
import { compareSemver, isNewerVersion, parseSemver } from '../src/main/updater/semver.ts';
import { Updater } from '../src/main/updater/updater.ts';

const logger = {
  info: () => {},
  warn: () => {},
  error: () => {},
};

function createKeys() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    privateKey,
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
}

function buildManifest(
  artifact: Buffer,
  privateKey: ReturnType<typeof createKeys>['privateKey'],
  version = '0.2.0',
): UpdateManifest {
  const sha256 = createHash('sha256').update(artifact).digest('hex');
  const platform: UpdateManifestPlatform = {
    url: '/artifact.dmg',
    size: artifact.length,
    sha256,
    signature: '',
    format: 'dmg',
  };
  const manifest: UpdateManifest = {
    version,
    channel: 'stable',
    releaseNotes: '测试版本',
    publishedAt: '2026-12-01T00:00:00.000Z',
    platforms: { 'darwin-arm64': platform },
  };
  const payload = manifestSignaturePayload(manifest, 'darwin-arm64', platform);
  platform.signature = sign(null, Buffer.from(payload, 'utf8'), privateKey).toString('base64');
  return manifest;
}

async function startUpdateServer(
  manifest: UpdateManifest,
  artifact: Buffer,
): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const server = createServer((request, response) => {
    if (request.url === '/manifest.json') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(manifest));
      return;
    }
    if (request.url === '/artifact.dmg') {
      response.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': artifact.length,
      });
      response.end(artifact);
      return;
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function makeConfig(baseUrl: string): AppConfig {
  const { config } = normalizeConfig(structuredClone(DEFAULT_CONFIG));
  config.updates.manifestUrl = `${baseUrl}/manifest.json`;
  config.security.allowInsecureLocalhost = true;
  return config;
}

test('更新清单地址优先使用设置值，留空回退到构建时 CDN 地址', () => {
  assert.equal(
    resolveManifestUrl('https://self.example.com/stable.json', 'https://cdn.example.com/stable.json'),
    'https://self.example.com/stable.json',
  );
  assert.equal(
    resolveManifestUrl('', 'https://cdn.example.com/stable.json'),
    'https://cdn.example.com/stable.json',
  );
  assert.equal(resolveManifestUrl('   ', '  https://cdn.example.com/stable.json  '), 'https://cdn.example.com/stable.json');
  assert.equal(resolveManifestUrl('', ''), '');
});

test('semver 比较覆盖预发布版本', () => {
  assert.equal(compareSemver('1.2.3', '1.2.4'), -1);
  assert.equal(compareSemver('v1.2.3', '1.2.3'), 0);
  assert.equal(compareSemver('1.0.0-alpha', '1.0.0-alpha.1'), -1);
  assert.equal(compareSemver('1.0.0-alpha.1', '1.0.0-alpha.beta'), -1);
  assert.equal(compareSemver('1.0.0-beta', '1.0.0-rc.1'), -1);
  assert.equal(compareSemver('1.0.0-rc.1', '1.0.0'), -1);
  assert.equal(isNewerVersion('1.1.0', '1.0.9'), true);
  assert.equal(isNewerVersion('1.0.0', '1.0.0'), false);
  assert.equal(parseSemver('bad'), null);
});

test('清单解析拒绝无效哈希与格式', () => {
  const { privateKey } = createKeys();
  const manifest = buildManifest(Buffer.from('payload'), privateKey);
  assert.equal(parseUpdateManifest(manifest).ok, true);

  const badHash = structuredClone(manifest);
  badHash.platforms['darwin-arm64']!.sha256 = 'xyz';
  assert.equal(parseUpdateManifest(badHash).ok, false);

  const badFormat = structuredClone(manifest) as unknown as {
    platforms: Record<string, { format: string }>;
  };
  badFormat.platforms['darwin-arm64']!.format = 'msi';
  assert.equal(parseUpdateManifest(badFormat).ok, false);

  assert.equal(parseUpdateManifest({}).ok, false);
});

test('Ed25519 签名校验能发现篡改', () => {
  const { privateKey, publicKeyPem } = createKeys();
  const manifest = buildManifest(Buffer.from('payload'), privateKey);
  const platform = manifest.platforms['darwin-arm64']!;
  assert.equal(verifyPlatformSignature(manifest, 'darwin-arm64', platform, publicKeyPem), true);

  const tampered = { ...platform, size: platform.size + 1 };
  assert.equal(verifyPlatformSignature(manifest, 'darwin-arm64', tampered, publicKeyPem), false);

  const otherKeys = createKeys();
  assert.equal(verifyPlatformSignature(manifest, 'darwin-arm64', platform, otherKeys.publicKeyPem), false);
});

test('更新流程：检查 → 下载 → 校验 → 打开安装包', async () => {
  const artifact = Buffer.from('fake-dmg-content-for-test');
  const { privateKey, publicKeyPem } = createKeys();
  const manifest = buildManifest(artifact, privateKey);
  const server = await startUpdateServer(manifest, artifact);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'lb-update-'));
  try {
    let opened = '';
    const updater = new Updater({
      currentVersion: '0.1.0',
      publicKeyPem,
      getConfig: () => makeConfig(server.baseUrl),
      updatesDir: path.join(dir, 'updates'),
      tempDir: path.join(dir, 'tmp'),
      platform: 'darwin',
      arch: 'arm64',
      openPath: async (filePath) => {
        opened = filePath;
        return '';
      },
      logger,
    });

    const checked = await updater.check();
    assert.equal(checked.phase, 'available');
    assert.equal(checked.availableVersion, '0.2.0');

    const downloaded = await updater.download();
    assert.equal(downloaded.phase, 'ready');
    assert.ok(downloaded.artifactPath);
    assert.deepEqual(await readFile(downloaded.artifactPath), artifact);

    const installed = await updater.install();
    assert.equal(installed.phase, 'ready');
    assert.equal(opened, downloaded.artifactPath);
  } finally {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('安装包哈希不匹配时拒绝完成下载', async () => {
  const artifact = Buffer.from('original-artifact-bytes');
  const tampered = Buffer.from(artifact);
  tampered[0] = tampered[0]! ^ 0xff;
  const { privateKey, publicKeyPem } = createKeys();
  const manifest = buildManifest(artifact, privateKey);
  const server = await startUpdateServer(manifest, tampered);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'lb-update-bad-'));
  try {
    const updater = new Updater({
      currentVersion: '0.1.0',
      publicKeyPem,
      getConfig: () => makeConfig(server.baseUrl),
      updatesDir: path.join(dir, 'updates'),
      tempDir: path.join(dir, 'tmp'),
      platform: 'darwin',
      arch: 'arm64',
      openPath: async () => '',
      logger,
    });

    assert.equal((await updater.check()).phase, 'available');
    const result = await updater.download();
    assert.equal(result.phase, 'error');
    assert.match(result.error ?? '', /SHA-256/);
    assert.equal(result.artifactPath, null);
  } finally {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('签名不匹配时拒绝该更新', async () => {
  const artifact = Buffer.from('artifact');
  const { privateKey } = createKeys();
  const manifest = buildManifest(artifact, privateKey);
  const server = await startUpdateServer(manifest, artifact);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'lb-update-sig-'));
  try {
    const updater = new Updater({
      currentVersion: '0.1.0',
      publicKeyPem: createKeys().publicKeyPem,
      getConfig: () => makeConfig(server.baseUrl),
      updatesDir: path.join(dir, 'updates'),
      tempDir: path.join(dir, 'tmp'),
      platform: 'darwin',
      arch: 'arm64',
      openPath: async () => '',
      logger,
    });
    const result = await updater.check();
    assert.equal(result.phase, 'error');
    assert.match(result.error ?? '', /签名/);
    assert.equal(result.availableVersion, null);
  } finally {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('CDN 目录中的 stable.json 可用相对地址指向 Windows exe', async () => {
  const artifact = Buffer.from('fake-windows-installer-exe');
  const { privateKey, publicKeyPem } = createKeys();
  const sha256 = createHash('sha256').update(artifact).digest('hex');
  const platform: UpdateManifestPlatform = {
    url: 'Levitated-Ball-0.2.0-win-x64-setup.exe',
    size: artifact.length,
    sha256,
    signature: '',
    format: 'exe',
  };
  const manifest: UpdateManifest = {
    version: '0.2.0',
    channel: 'stable',
    releaseNotes: 'Windows 版本',
    publishedAt: '2026-12-08T00:00:00.000Z',
    platforms: { 'win32-x64': platform },
  };
  platform.signature = sign(
    null,
    Buffer.from(manifestSignaturePayload(manifest, 'win32-x64', platform), 'utf8'),
    privateKey,
  ).toString('base64');

  const server = createServer((request, response) => {
    if (request.url === '/cdn/stable.json') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(manifest));
      return;
    }
    if (request.url === '/cdn/Levitated-Ball-0.2.0-win-x64-setup.exe') {
      response.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': artifact.length,
      });
      response.end(artifact);
      return;
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const dir = await mkdtemp(path.join(os.tmpdir(), 'lb-update-cdn-'));
  try {
    const config = makeConfig(baseUrl);
    config.updates.manifestUrl = `${baseUrl}/cdn/stable.json`;
    const updater = new Updater({
      currentVersion: '0.1.0',
      publicKeyPem,
      getConfig: () => config,
      updatesDir: path.join(dir, 'updates'),
      tempDir: path.join(dir, 'tmp'),
      platform: 'win32',
      arch: 'x64',
      openPath: async () => '',
      logger,
    });
    assert.equal((await updater.check()).phase, 'available');
    const result = await updater.download();
    assert.equal(result.phase, 'ready');
    assert.ok(result.artifactPath?.endsWith('.exe'));
    assert.deepEqual(await readFile(result.artifactPath!), artifact);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  }
});

test('没有新版本时状态为 up-to-date', async () => {
  const artifact = Buffer.from('same-version');
  const { privateKey, publicKeyPem } = createKeys();
  const manifest = buildManifest(artifact, privateKey, '0.1.0');
  const server = await startUpdateServer(manifest, artifact);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'lb-update-same-'));
  try {
    const updater = new Updater({
      currentVersion: '0.1.0',
      publicKeyPem,
      getConfig: () => makeConfig(server.baseUrl),
      updatesDir: path.join(dir, 'updates'),
      tempDir: path.join(dir, 'tmp'),
      platform: 'darwin',
      arch: 'arm64',
      openPath: async () => '',
      logger,
    });
    assert.equal((await updater.check()).phase, 'up-to-date');
  } finally {
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
