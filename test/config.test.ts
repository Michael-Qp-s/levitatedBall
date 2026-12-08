import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DEFAULT_CONFIG } from '../src/main/config/defaults.ts';
import { mergeConfig, normalizeConfig } from '../src/main/config/schema.ts';
import { ConfigStore } from '../src/main/config/store.ts';
import {
  isSafeExternalUrl,
  validateManifestUrl,
  validateTargetUrl,
} from '../src/main/security/url.ts';

test('normalizeConfig 夹紧越界值并丢弃未知字段', () => {
  const { config, warnings } = normalizeConfig({
    targetUrl: '  https://example.com  ',
    window: { ballSize: 10, panelWidth: 100, panelHeight: 99999, opacity: 5 },
    monitoring: { retentionDays: 0, maxPayloadBytes: 2 },
    updates: { channel: 'nightly' },
    extra: 'ignored',
  });

  assert.equal(config.targetUrl, 'https://example.com');
  assert.equal(config.window.ballSize, 40);
  assert.equal(config.window.panelWidth, 480);
  assert.equal(config.window.panelHeight, 4000);
  assert.equal(config.window.opacity, 1);
  assert.equal(config.monitoring.retentionDays, 1);
  assert.equal(config.monitoring.maxPayloadBytes, 64);
  assert.equal(config.updates.channel, 'stable');
  assert.equal(warnings.length, 0);
  assert.equal('extra' in config, false);
});

test('normalizeConfig 回退非对象输入', () => {
  const { config, warnings } = normalizeConfig('broken');
  assert.deepEqual(config, DEFAULT_CONFIG);
  assert.ok(warnings.length > 0);
});

test('mergeConfig 深合并一层', () => {
  const merged = mergeConfig(DEFAULT_CONFIG, {
    window: { ballSize: 72 },
    behavior: { launchAtLogin: true },
  });
  const { config } = normalizeConfig(merged);
  assert.equal(config.window.ballSize, 72);
  assert.equal(config.window.panelWidth, DEFAULT_CONFIG.window.panelWidth);
  assert.equal(config.behavior.launchAtLogin, true);
});

test('ConfigStore 原子保存并可重新读取', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'lb-config-'));
  try {
    const filePath = path.join(dir, 'config.json');
    const store = new ConfigStore({ filePath });
    await store.load();
    const next = structuredClone(DEFAULT_CONFIG);
    next.window.ballSize = 80;
    next.targetUrl = 'https://example.org/';
    await store.save(next);

    const reloaded = new ConfigStore({ filePath });
    const config = await reloaded.load();
    assert.equal(config.window.ballSize, 80);
    assert.equal(config.targetUrl, 'https://example.org/');
    const entries = await readdir(dir);
    assert.deepEqual(entries.filter((name) => name.endsWith('.tmp')), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('ConfigStore 损坏 JSON 自动备份并恢复默认值', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'lb-config-bad-'));
  try {
    const filePath = path.join(dir, 'config.json');
    await writeFile(filePath, '{not json', 'utf8');
    const warnings: string[] = [];
    const store = new ConfigStore({ filePath, onWarning: (message) => warnings.push(message) });
    const config = await store.load();
    assert.deepEqual(config, DEFAULT_CONFIG);
    const entries = await readdir(dir);
    assert.ok(entries.some((name) => name.includes('.corrupt-json-')));
    assert.ok(warnings.some((message) => message.includes('合法 JSON')));
    const rewritten = JSON.parse(await readFile(filePath, 'utf8')) as { schemaVersion: number };
    assert.equal(rewritten.schemaVersion, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('目标网址只允许 https，开发环境可放行 localhost', () => {
  assert.equal(validateTargetUrl('https://example.com/a', { allowInsecureLocalhost: false }).ok, true);
  assert.equal(validateTargetUrl('http://example.com', { allowInsecureLocalhost: true }).ok, false);
  assert.equal(
    validateTargetUrl('http://localhost:8787', { allowInsecureLocalhost: false }).ok,
    false,
  );
  assert.equal(
    validateTargetUrl('http://localhost:8787', { allowInsecureLocalhost: true }).ok,
    true,
  );
  assert.equal(
    validateTargetUrl('http://localhost', { allowInsecureLocalhost: true }).ok,
    false,
  );
  assert.equal(validateTargetUrl('javascript:alert(1)', { allowInsecureLocalhost: true }).ok, false);
  assert.equal(validateTargetUrl('file:///etc/passwd', { allowInsecureLocalhost: true }).ok, false);
  assert.equal(
    validateTargetUrl('https://user:pass@example.com', { allowInsecureLocalhost: false }).ok,
    false,
  );
  assert.equal(validateTargetUrl('', { allowInsecureLocalhost: false }).ok, false);
});

test('清单地址与外部链接协议校验', () => {
  assert.equal(
    validateManifestUrl('http://localhost:8790/manifest.json', {
      allowInsecureLocalhost: true,
    }).ok,
    true,
  );
  assert.equal(
    validateManifestUrl('http://localhost:8790/manifest.json', {
      allowInsecureLocalhost: false,
    }).ok,
    false,
  );
  assert.equal(
    validateManifestUrl('https://updates.example.com/manifest.json', {
      allowInsecureLocalhost: false,
    }).ok,
    true,
  );
  assert.equal(isSafeExternalUrl('https://example.com'), true);
  assert.equal(isSafeExternalUrl('mailto:a@b.com'), false);
  assert.equal(isSafeExternalUrl('javascript:alert(1)'), false);
});
