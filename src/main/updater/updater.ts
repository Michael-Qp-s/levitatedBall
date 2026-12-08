import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type {
  AppConfig,
  UpdateManifest,
  UpdateManifestPlatform,
  UpdateState,
} from '../../shared/types.ts';
import { validateManifestUrl } from '../security/url.ts';
import { parseUpdateManifest, platformKey, verifyPlatformSignature } from './manifest.ts';
import { isNewerVersion, isPrerelease } from './semver.ts';

interface LoggerLike {
  info(message: string, meta?: unknown): void;
  warn(message: string, meta?: unknown): void;
  error(message: string, meta?: unknown): void;
}

export interface UpdaterOptions {
  currentVersion: string;
  publicKeyPem: string;
  getConfig: () => AppConfig;
  updatesDir: string;
  tempDir: string;
  fetchImpl?: typeof fetch;
  platform?: string;
  arch?: string;
  /** 打开已校验的安装包；返回非空字符串表示错误 */
  openPath: (filePath: string) => Promise<string>;
  logger: LoggerLike;
  onState?: (state: UpdateState) => void;
}

const CHECK_TIMEOUT_MS = 15_000;

/**
 * 更新生命周期：检查清单 → 校验签名 → 下载 → 校验大小/SHA-256 → 打开安装包。
 * 旧版本文件不会被替换，安装失败时仍可直接启动旧版本。
 */
export class Updater {
  private readonly currentVersion: string;
  private readonly publicKeyPem: string;
  private readonly getConfig: () => AppConfig;
  private readonly updatesDir: string;
  private readonly tempDir: string;
  private readonly fetchImpl: typeof fetch;
  private readonly platform: string;
  private readonly arch: string;
  private readonly openPath: (filePath: string) => Promise<string>;
  private readonly logger: LoggerLike;
  private readonly onState: (state: UpdateState) => void;

  private state: UpdateState;
  private manifest: UpdateManifest | null = null;
  private platformEntry: UpdateManifestPlatform | null = null;
  private manifestUrl = '';
  private artifactPath: string | null = null;
  private downloadAbort: AbortController | null = null;
  private cancelRequested = false;
  private lastProgressAt = 0;

  constructor(options: UpdaterOptions) {
    this.currentVersion = options.currentVersion;
    this.publicKeyPem = options.publicKeyPem;
    this.getConfig = options.getConfig;
    this.updatesDir = options.updatesDir;
    this.tempDir = options.tempDir;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.platform = options.platform ?? process.platform;
    this.arch = options.arch ?? process.arch;
    this.openPath = options.openPath;
    this.logger = options.logger;
    this.onState = options.onState ?? (() => {});
    this.state = {
      phase: 'idle',
      currentVersion: this.currentVersion,
      availableVersion: null,
      releaseNotes: null,
      progress: 0,
      receivedBytes: 0,
      totalBytes: 0,
      bytesPerSecond: 0,
      error: null,
      artifactPath: null,
      format: null,
    };
  }

  getState(): UpdateState {
    return { ...this.state };
  }

  async check(): Promise<UpdateState> {
    if (this.state.phase === 'checking' || this.state.phase === 'downloading') {
      return this.getState();
    }

    this.manifest = null;
    this.platformEntry = null;
    this.artifactPath = null;
    this.setState({
      phase: 'checking',
      availableVersion: null,
      releaseNotes: null,
      progress: 0,
      receivedBytes: 0,
      totalBytes: 0,
      bytesPerSecond: 0,
      error: null,
      artifactPath: null,
      format: null,
    });

    try {
      const config = this.getConfig();
      const urlCheck = validateManifestUrl(config.updates.manifestUrl, config.security);
      if (!urlCheck.ok || !urlCheck.url) {
        throw new Error(urlCheck.reason ?? '更新服务器地址无效');
      }
      this.manifestUrl = urlCheck.url;

      this.logger.info(`检查更新: ${this.manifestUrl}`);
      const response = await this.fetchImpl(this.manifestUrl, {
        signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
        headers: { 'Cache-Control': 'no-cache', Accept: 'application/json' },
        redirect: 'follow',
      });
      if (!response.ok) {
        throw new Error(`更新服务器返回 HTTP ${response.status}`);
      }

      let raw: unknown;
      try {
        raw = await response.json();
      } catch {
        throw new Error('更新清单不是合法 JSON');
      }

      const parsed = parseUpdateManifest(raw);
      if (!parsed.ok || !parsed.manifest) {
        throw new Error(parsed.error ?? '更新清单格式无效');
      }
      const manifest = parsed.manifest;
      if (manifest.channel !== config.updates.channel) {
        throw new Error(
          `发布清单通道为 ${manifest.channel}，与当前设置 ${config.updates.channel} 不一致`,
        );
      }

      const key = platformKey(this.platform, this.arch);
      const entry = manifest.platforms[key];
      if (!entry) {
        throw new Error(`发布清单中没有适用于 ${key} 的安装包`);
      }
      if (!verifyPlatformSignature(manifest, key, entry, this.publicKeyPem)) {
        throw new Error('更新清单签名校验失败，已拒绝该更新');
      }

      this.manifest = manifest;
      this.platformEntry = entry;
      this.artifactPath = null;

      if (config.updates.channel === 'stable' && isPrerelease(manifest.version)) {
        this.setState({
          phase: 'up-to-date',
          availableVersion: null,
          releaseNotes: manifest.releaseNotes,
          format: null,
        });
        return this.getState();
      }

      if (!isNewerVersion(manifest.version, this.currentVersion)) {
        this.setState({
          phase: 'up-to-date',
          availableVersion: null,
          releaseNotes: manifest.releaseNotes,
          format: entry.format,
        });
        return this.getState();
      }

      this.setState({
        phase: 'available',
        availableVersion: manifest.version,
        releaseNotes: manifest.releaseNotes,
        totalBytes: entry.size,
        format: entry.format,
        error: null,
      });
      return this.getState();
    } catch (error) {
      this.failUpdate((error as Error).message);
      return this.getState();
    }
  }

  async download(): Promise<UpdateState> {
    if (
      this.state.phase !== 'available' ||
      !this.manifest ||
      !this.platformEntry ||
      !this.manifestUrl
    ) {
      return this.getState();
    }

    const manifest = this.manifest;
    const entry = this.platformEntry;
    const controller = new AbortController();
    this.downloadAbort = controller;
    this.cancelRequested = false;
    this.lastProgressAt = 0;

    let tempPath = '';
    let handle: Awaited<ReturnType<typeof fs.open>> | null = null;

    this.setState({
      phase: 'downloading',
      progress: 0,
      receivedBytes: 0,
      totalBytes: entry.size,
      bytesPerSecond: 0,
      error: null,
      artifactPath: null,
    });

    try {
      const config = this.getConfig();
      const resolved = new URL(entry.url, this.manifestUrl).toString();
      const urlCheck = validateManifestUrl(resolved, config.security);
      if (!urlCheck.ok || !urlCheck.url) {
        throw new Error(urlCheck.reason ?? '安装包下载地址无效');
      }

      await fs.mkdir(this.updatesDir, { recursive: true, mode: 0o700 });
      await fs.mkdir(this.tempDir, { recursive: true, mode: 0o700 });
      const fileName = this.artifactFileName(manifest.version, entry);
      tempPath = path.join(this.tempDir, `.${Date.now()}-${fileName}.part`);

      const response = await this.fetchImpl(urlCheck.url, {
        signal: controller.signal,
        redirect: 'follow',
      });
      if (!response.ok || !response.body) {
        throw new Error(`下载安装包失败：HTTP ${response.status}`);
      }

      handle = await fs.open(tempPath, 'w', 0o600);
      const hash = createHash('sha256');
      const reader = response.body.getReader();
      const startedAt = Date.now();
      let received = 0;

      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        received += value.byteLength;
        if (received > entry.size) {
          throw new Error('下载内容超过清单声明的大小，已中止');
        }
        hash.update(value);
        await handle.write(value);

        const now = Date.now();
        if (now - this.lastProgressAt > 120) {
          this.lastProgressAt = now;
          const elapsed = Math.max((now - startedAt) / 1000, 0.001);
          this.setState({
            phase: 'downloading',
            receivedBytes: received,
            totalBytes: entry.size,
            progress: Math.min(99, Math.round((received / entry.size) * 100)),
            bytesPerSecond: Math.round(received / elapsed),
          });
        }
      }

      await handle.close();
      handle = null;

      if (received !== entry.size) {
        throw new Error(`下载文件大小不符（期望 ${entry.size} 字节，实际 ${received} 字节）`);
      }
      const digest = hash.digest('hex');
      if (digest !== entry.sha256) {
        throw new Error('安装包 SHA-256 校验失败，文件可能已被篡改或损坏');
      }

      this.setState({ phase: 'verifying', progress: 100, receivedBytes: received });
      const finalPath = path.join(this.updatesDir, fileName);
      await fs.rm(finalPath, { force: true });
      await fs.rename(tempPath, finalPath);
      tempPath = '';
      this.artifactPath = finalPath;

      this.logger.info(`更新包已下载并通过校验: ${finalPath}`);
      this.setState({
        phase: 'ready',
        progress: 100,
        receivedBytes: received,
        totalBytes: entry.size,
        bytesPerSecond: this.state.bytesPerSecond,
        artifactPath: finalPath,
        format: entry.format,
        error: null,
      });
      return this.getState();
    } catch (error) {
      if (handle) {
        try {
          await handle.close();
        } catch {
          // 忽略
        }
      }
      if (tempPath) await fs.rm(tempPath, { force: true }).catch(() => {});
      const cancelled =
        this.cancelRequested ||
        (error instanceof Error && error.name === 'AbortError');
      if (cancelled) {
        this.logger.info('用户取消更新下载');
        this.setState({
          phase: 'available',
          progress: 0,
          receivedBytes: 0,
          totalBytes: entry.size,
          bytesPerSecond: 0,
          error: null,
          artifactPath: null,
        });
      } else {
        this.failUpdate(`下载失败：${(error as Error).message}`);
      }
      return this.getState();
    } finally {
      this.downloadAbort = null;
      this.cancelRequested = false;
    }
  }

  cancel(): void {
    if (this.state.phase !== 'downloading') return;
    this.cancelRequested = true;
    this.downloadAbort?.abort();
  }

  async install(): Promise<UpdateState> {
    if (this.state.phase !== 'ready' || !this.artifactPath || !this.platformEntry) {
      return this.getState();
    }
    this.setState({ phase: 'verifying', error: null });
    try {
      const stat = await fs.stat(this.artifactPath);
      if (stat.size !== this.platformEntry.size) {
        throw new Error('安装包大小与清单不一致，拒绝安装');
      }
      const digest = await sha256File(this.artifactPath);
      if (digest !== this.platformEntry.sha256) {
        throw new Error('安装包 SHA-256 校验失败，拒绝安装');
      }
      if (!this.manifest) {
        throw new Error('缺少已校验的更新清单');
      }
      const key = platformKey(this.platform, this.arch);
      if (!verifyPlatformSignature(this.manifest, key, this.platformEntry, this.publicKeyPem)) {
        throw new Error('安装包签名校验失败，拒绝安装');
      }

      const openError = await this.openPath(this.artifactPath);
      if (openError) {
        throw new Error(`无法启动安装程序：${openError}`);
      }
      this.logger.info(`已打开安装包: ${this.artifactPath}`);
      this.setState({ phase: 'ready', error: null });
    } catch (error) {
      this.failUpdate((error as Error).message);
    }
    return this.getState();
  }

  private artifactFileName(version: string, entry: UpdateManifestPlatform): string {
    let base = 'update';
    try {
      base = path.basename(new URL(entry.url, this.manifestUrl || 'https://local').pathname) || base;
    } catch {
      // 使用默认名
    }
    const safeName = base.replace(/[^A-Za-z0-9._-]/g, '_');
    return `levitated-ball-${version}-${this.platform}-${this.arch}-${safeName}`;
  }

  private failUpdate(message: string): void {
    this.logger.warn(`更新失败: ${message}`);
    this.setState({
      phase: 'error',
      error: message,
      progress: 0,
      bytesPerSecond: 0,
      artifactPath: null,
    });
  }

  private setState(patch: Partial<UpdateState>): void {
    this.state = { ...this.state, ...patch };
    try {
      this.onState(this.getState());
    } catch {
      // 状态回调失败不影响更新流程
    }
  }
}

export async function sha256File(filePath: string): Promise<string> {
  const handle = await fs.open(filePath, 'r');
  const hash = createHash('sha256');
  try {
    const buffer = Buffer.alloc(1024 * 1024);
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    await handle.close();
  }
  return hash.digest('hex');
}
