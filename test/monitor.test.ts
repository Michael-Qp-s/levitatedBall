import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { WebSocketEvent } from '../src/shared/types.ts';
import { EventLog } from '../src/main/monitor/eventLog.ts';
import { binaryPreview, redactPayload, truncateUtf8 } from '../src/main/monitor/redact.ts';

function makeEvent(partial: Partial<WebSocketEvent> = {}): WebSocketEvent {
  return {
    id: randomUUID(),
    connectionId: 'c1',
    timestamp: Date.now(),
    pageUrl: 'https://example.com/app',
    socketUrl: 'wss://example.com/ws',
    eventType: 'received',
    direction: 'incoming',
    dataType: 'text',
    payloadPreview: 'hello',
    payloadSize: 5,
    source: 'devtools',
    ...partial,
  };
}

test('脱敏 JSON 中的敏感字段', () => {
  const result = redactPayload(
    JSON.stringify({
      Authorization: 'Bearer abcdef123456',
      password: 'p@ss',
      nested: { token: 'secret-token', keep: 'value' },
    }),
  );
  assert.ok(result.includes('"keep":"value"'));
  assert.ok(!result.includes('abcdef123456'));
  assert.ok(!result.includes('p@ss'));
  assert.ok(!result.includes('secret-token'));
  assert.ok(result.includes('***'));
});

test('脱敏非 JSON 文本中的 Bearer Token', () => {
  const result = redactPayload('Authorization: Bearer abcdef123456789');
  assert.ok(!result.includes('abcdef123456789'));
  assert.ok(result.includes('Bearer ***'));
});

test('UTF-8 截断不会产生非法字符', () => {
  const result = truncateUtf8('你好世界', 6);
  assert.equal(result, '你好…');
  assert.equal(truncateUtf8('abc', 10), 'abc');
});

test('二进制预览为十六进制且带长度', () => {
  const preview = binaryPreview(Buffer.from([1, 2, 3, 255]), 4);
  assert.equal(preview, '01 02 03 ff');
  const long = binaryPreview(Buffer.alloc(300, 1), 4);
  assert.ok(long.includes('300 bytes'));
});

test('EventLog 支持查询与清空', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'lb-log-'));
  const log = new EventLog({
    dir,
    maxSizeBytes: 10 * 1024 * 1024,
    retentionDays: 7,
    onError: (error) => assert.fail(error.message),
  });
  try {
    await log.init();
    log.append(makeEvent({ eventType: 'sent', direction: 'outgoing', payloadPreview: 'outgoing-1' }));
    log.append(makeEvent({ payloadPreview: 'incoming-1' }));
    log.append(makeEvent({ connectionId: 'c2', payloadPreview: 'other' }));
    await log.flush();

    assert.equal(log.query().length, 3);
    assert.equal(log.query({ direction: 'outgoing' }).length, 1);
    assert.equal(log.query({ connectionId: 'c2' }).length, 1);
    assert.equal(log.query({ text: 'incoming' }).length, 1);
    assert.equal(log.query({ since: Date.now() + 1000 }).length, 0);

    const entries = await readdir(dir);
    assert.ok(entries.includes('ws-events.jsonl'));

    await log.clear();
    const after = await log.query();
    assert.equal(after.length, 0);
  } finally {
    await log.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('EventLog 达到容量上限后轮转', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'lb-log-rotate-'));
  const log = new EventLog({
    dir,
    maxSizeBytes: 2048,
    retentionDays: 7,
    onError: (error) => assert.fail(error.message),
  });
  try {
    await log.init();
    for (let index = 0; index < 20; index += 1) {
      log.append(
        makeEvent({
          id: randomUUID(),
          payloadPreview: `payload-${index}-${'x'.repeat(400)}`,
          payloadSize: 400,
        }),
      );
      await log.flush();
    }
    const entries = await readdir(dir);
    const rotated = entries.filter((name) => name !== 'ws-events.jsonl');
    assert.ok(rotated.length >= 1, `期望存在轮转文件，实际: ${entries.join(', ')}`);
  } finally {
    await log.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('EventLog 初始化时清理过期日志', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'lb-log-retention-'));
  try {
    await mkdir(dir, { recursive: true });
    const oldFile = path.join(dir, 'ws-events-old.jsonl');
    await writeFile(oldFile, '{"old":true}\n', 'utf8');
    const old = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
    await utimes(oldFile, old, old);

    const log = new EventLog({ dir, maxSizeBytes: 1024 * 1024, retentionDays: 1 });
    await log.init();
    await log.close();

    const entries = await readdir(dir);
    assert.equal(entries.includes('ws-events-old.jsonl'), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
