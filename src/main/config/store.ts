import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { AppConfig } from '../../shared/types.ts';
import { DEFAULT_CONFIG } from './defaults.ts';
import { mergeConfig, normalizeConfig } from './schema.ts';

export interface ConfigStoreOptions {
  /** 配置文件绝对路径 */
  filePath: string;
  /** 打包时内置的默认配置（优先于代码默认值） */
  defaults?: AppConfig;
  onWarning?: (message: string) => void;
}

/**
 * 版本化配置存储：
 * - 原子写入（临时文件 + fsync + rename）
 * - 文件损坏时备份原文件并回退默认值
 */
export class ConfigStore {
  private readonly filePath: string;
  private readonly defaults: AppConfig;
  private readonly onWarning: (message: string) => void;
  private config: AppConfig;

  constructor(options: ConfigStoreOptions) {
    this.filePath = options.filePath;
    this.defaults = structuredClone(options.defaults ?? DEFAULT_CONFIG);
    this.config = structuredClone(this.defaults);
    this.onWarning = options.onWarning ?? (() => {});
  }

  get path(): string {
    return this.filePath;
  }

  get current(): AppConfig {
    return this.config;
  }

  async load(): Promise<AppConfig> {
    let text: string;
    try {
      text = await fs.readFile(this.filePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.onWarning(`读取配置失败：${(error as Error).message}`);
      }
      this.config = structuredClone(this.defaults);
      await this.save(this.config);
      return this.config;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      await this.backupCorruptFile('json');
      this.onWarning(`配置文件不是合法 JSON，已备份并恢复默认值：${(error as Error).message}`);
      this.config = structuredClone(this.defaults);
      await this.save(this.config);
      return this.config;
    }

    const { config, warnings } = normalizeConfig(mergeConfig(this.defaults, parsed));
    for (const warning of warnings) this.onWarning(warning);
    this.config = config;

    // 首次加载或发生迁移时立即回写，保证磁盘结构一致
    if (JSON.stringify(parsed) !== JSON.stringify(config)) {
      await this.save(config);
    }
    return config;
  }

  async save(config: AppConfig): Promise<void> {
    this.config = config;
    await fs.mkdir(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    const tmpPath = `${this.filePath}.${process.pid}.tmp`;
    const json = `${JSON.stringify(config, null, 2)}\n`;
    const handle = await fs.open(tmpPath, 'w', 0o600);
    try {
      await handle.writeFile(json, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(tmpPath, this.filePath);
  }

  private async backupCorruptFile(reason: string): Promise<void> {
    const backup = `${this.filePath}.corrupt-${reason}-${Date.now()}.bak`;
    try {
      await fs.rename(this.filePath, backup);
    } catch {
      // 备份失败不阻塞应用启动
    }
  }
}
