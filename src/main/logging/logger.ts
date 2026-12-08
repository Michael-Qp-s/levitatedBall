import { appendFileSync, mkdirSync, statSync, renameSync, existsSync } from 'node:fs';
import path from 'node:path';

export type LogLevel = 'info' | 'warn' | 'error';

/** 轻量应用日志：控制台 + 单文件上限轮转，避免无限增长。 */
export class Logger {
  private readonly filePath: string;
  private readonly maxBytes: number;
  private ready = false;

  constructor(options: { dir: string; fileName?: string; maxBytes?: number }) {
    this.filePath = path.join(options.dir, options.fileName ?? 'app.log');
    this.maxBytes = options.maxBytes ?? 5 * 1024 * 1024;
    try {
      mkdirSync(options.dir, { recursive: true, mode: 0o700 });
      this.ready = true;
    } catch (error) {
      console.error(`[logger] 无法创建日志目录: ${(error as Error).message}`);
    }
  }

  info(message: string, meta?: unknown): void {
    this.write('info', message, meta);
  }

  warn(message: string, meta?: unknown): void {
    this.write('warn', message, meta);
  }

  error(message: string, meta?: unknown): void {
    this.write('error', message, meta);
  }

  private write(level: LogLevel, message: string, meta?: unknown): void {
    const line = `[${new Date().toISOString()}] [${level}] ${message}${
      meta === undefined ? '' : ` ${safeJson(meta)}`
    }`;
    if (level === 'error') console.error(line);
    else if (level === 'warn') console.warn(line);
    else console.log(line);
    if (!this.ready) return;
    try {
      this.rotateIfNeeded();
      appendFileSync(this.filePath, `${line}\n`, { mode: 0o600 });
    } catch {
      // 日志写入失败不能影响主流程
    }
  }

  private rotateIfNeeded(): void {
    if (!existsSync(this.filePath)) return;
    const size = statSync(this.filePath).size;
    if (size < this.maxBytes) return;
    const rotated = `${this.filePath}.${Date.now()}.old`;
    try {
      renameSync(this.filePath, rotated);
    } catch {
      // 忽略轮转失败
    }
  }
}

function safeJson(value: unknown): string {
  try {
    const text = JSON.stringify(value);
    return text.length > 2000 ? `${text.slice(0, 2000)}…` : text;
  } catch {
    return String(value);
  }
}
