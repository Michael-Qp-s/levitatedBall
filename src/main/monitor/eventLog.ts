import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { MonitorFilter, WebSocketEvent } from '../../shared/types.ts';

export interface EventLogOptions {
  dir: string;
  maxSizeBytes: number;
  retentionDays: number;
  memoryLimit?: number;
  now?: () => number;
  onError?: (error: Error) => void;
}

const CURRENT_FILE = 'ws-events.jsonl';
const ROTATED_PREFIX = 'ws-events-';
const FLUSH_DELAY_MS = 150;

/**
 * WebSocket 事件日志：
 * - 内存环形缓冲用于 UI 查询
 * - JSONL 落盘，按总容量轮转/清理，按保留天数删除
 * - 写入失败只记录错误，不影响监控与网页
 */
export class EventLog {
  private readonly dir: string;
  private maxSizeBytes: number;
  private retentionDays: number;
  private readonly memoryLimit: number;
  private readonly now: () => number;
  private readonly onError: (error: Error) => void;

  private memory: WebSocketEvent[] = [];
  private pending: string[] = [];
  private flushTimer: NodeJS.Timeout | null = null;
  private currentSize = 0;
  private queue: Promise<void> = Promise.resolve();
  private pruneTimer: NodeJS.Timeout | null = null;

  constructor(options: EventLogOptions) {
    this.dir = options.dir;
    this.maxSizeBytes = Math.max(1024, options.maxSizeBytes);
    this.retentionDays = options.retentionDays;
    this.memoryLimit = options.memoryLimit ?? 5000;
    this.now = options.now ?? Date.now;
    this.onError = options.onError ?? (() => {});
  }

  /** 配置变更后更新容量与保留策略，并立即清理超限文件。 */
  async setLimits(maxSizeBytes: number, retentionDays: number): Promise<void> {
    this.maxSizeBytes = Math.max(1024, maxSizeBytes);
    this.retentionDays = Math.max(1, retentionDays);
    await this.prune();
  }

  get currentFilePath(): string {
    return path.join(this.dir, CURRENT_FILE);
  }

  async init(): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
    await this.prune();
    try {
      const stat = await fs.stat(this.currentFilePath);
      this.currentSize = stat.size;
    } catch {
      this.currentSize = 0;
    }

    // 长期运行时也要按保留天数清理，而不是只在启动时执行
    if (!this.pruneTimer) {
      this.pruneTimer = setInterval(() => void this.prune(), 24 * 60 * 60 * 1000);
      this.pruneTimer.unref?.();
    }
  }

  append(event: WebSocketEvent): void {
    this.memory.push(event);
    if (this.memory.length > this.memoryLimit) {
      this.memory.splice(0, this.memory.length - this.memoryLimit);
    }
    this.pending.push(`${JSON.stringify(event)}\n`);
    if (this.pending.length > 5000) {
      // 极端情况下丢弃最旧的待写数据，避免内存无上限
      this.pending.splice(0, this.pending.length - 5000);
    }
    if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = null;
        void this.flush();
      }, FLUSH_DELAY_MS);
    }
  }

  query(filter: MonitorFilter = {}): WebSocketEvent[] {
    const limit = Math.min(Math.max(filter.limit ?? 500, 1), 5000);
    const text = filter.text?.trim().toLowerCase() ?? '';
    const direction = filter.direction ?? 'all';
    const matched: WebSocketEvent[] = [];

    for (const event of this.memory) {
      if (filter.since !== undefined && event.timestamp < filter.since) continue;
      if (filter.connectionId && event.connectionId !== filter.connectionId) continue;
      if (direction !== 'all' && event.direction !== direction) continue;
      if (text) {
        const haystack = [
          event.eventType,
          event.socketUrl,
          event.pageUrl,
          event.payloadPreview ?? '',
          event.errorMessage ?? '',
          event.connectionId,
        ]
          .join('\n')
          .toLowerCase();
        if (!haystack.includes(text)) continue;
      }
      matched.push(event);
    }

    return matched.slice(-limit);
  }

  async flush(): Promise<void> {
    if (this.pending.length === 0) return;
    const chunk = this.pending.join('');
    this.pending = [];
    const bytes = Buffer.byteLength(chunk);

    this.queue = this.queue
      .then(async () => {
        await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
        if (this.currentSize > 0 && this.currentSize + bytes > this.maxSizeBytes) {
          await this.rotate();
        }
        await fs.appendFile(this.currentFilePath, chunk, { mode: 0o600 });
        this.currentSize += bytes;
      })
      .catch((error: Error) => {
        this.onError(error);
      });
    await this.queue;
  }

  async clear(): Promise<void> {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    this.pending = [];
    this.memory = [];
    this.queue = this.queue.then(async () => {
      const files = await this.listEventFiles();
      for (const file of files) {
        await fs.rm(path.join(this.dir, file), { force: true });
      }
      this.currentSize = 0;
    });
    await this.queue;
  }

  async close(): Promise<void> {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.pruneTimer) {
      clearInterval(this.pruneTimer);
      this.pruneTimer = null;
    }
    await this.flush();
    await this.queue;
  }

  private async rotate(): Promise<void> {
    try {
      await fs.rename(
        this.currentFilePath,
        path.join(this.dir, `${ROTATED_PREFIX}${this.now()}.jsonl`),
      );
    } catch {
      // 当前文件不存在时忽略
    }
    this.currentSize = 0;
    await this.prune();
  }

  /** 删除过期文件，并在总容量超限时从最旧文件开始删除。 */
  private async prune(): Promise<void> {
    const files = await this.listEventFiles();
    const cutoff = this.now() - this.retentionDays * 24 * 60 * 60 * 1000;

    for (const file of files) {
      if (file === CURRENT_FILE) continue;
      const fullPath = path.join(this.dir, file);
      try {
        const stat = await fs.stat(fullPath);
        if (stat.mtimeMs < cutoff) {
          await fs.rm(fullPath, { force: true });
        }
      } catch {
        // 忽略单个文件错误
      }
    }
    await this.enforceTotalSize();
  }

  private async enforceTotalSize(): Promise<void> {
    const files = (await this.listRotatedFiles()).sort();
    let total = this.currentSize;
    for (const file of files) {
      try {
        total += (await fs.stat(path.join(this.dir, file))).size;
      } catch {
        // 文件可能已被删除
      }
    }
    while (total > this.maxSizeBytes && files.length > 1) {
      // 至少保留最新一个轮转文件，便于排查刚发生的问题
      const file = files.shift();
      if (!file) break;
      try {
        const size = (await fs.stat(path.join(this.dir, file))).size;
        await fs.rm(path.join(this.dir, file), { force: true });
        total -= size;
      } catch {
        // 忽略
      }
    }
  }

  private async listEventFiles(): Promise<string[]> {
    try {
      const entries = await fs.readdir(this.dir);
      return entries.filter(
        (file) => file === CURRENT_FILE || (file.startsWith(ROTATED_PREFIX) && file.endsWith('.jsonl')),
      );
    } catch {
      return [];
    }
  }

  private async listRotatedFiles(): Promise<string[]> {
    const files = await this.listEventFiles();
    return files.filter((file) => file !== CURRENT_FILE);
  }
}
