import type { AppConfig } from '../../shared/types.ts';
import { DEFAULT_CONFIG } from './defaults.ts';

export interface NormalizeResult {
  config: AppConfig;
  warnings: string[];
}

type Dict = Record<string, unknown>;

function isRecord(value: unknown): value is Dict {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Dict {
  return isRecord(value) ? value : {};
}

function num(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value * 1000) / 1000));
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function str(value: unknown, fallback: string, maxLength = 2048): string {
  if (typeof value !== 'string') return fallback;
  return value.slice(0, maxLength);
}

/**
 * 将任意来源（磁盘、渲染进程）的配置规范化。
 * - 未知字段被丢弃
 * - 越界数值被夹紧
 * - 损坏结构回退到默认值并记录警告
 */
export function normalizeConfig(raw: unknown): NormalizeResult {
  const warnings: string[] = [];
  if (!isRecord(raw)) {
    if (raw !== undefined) warnings.push('配置根节点不是对象，已使用默认配置');
    return { config: structuredClone(DEFAULT_CONFIG), warnings };
  }

  const rawVersion = raw.schemaVersion;
  if (rawVersion !== undefined && rawVersion !== 1) {
    warnings.push(`未知配置版本 ${String(rawVersion)}，已按当前版本迁移`);
  }

  const win = asRecord(raw.window);
  const behavior = asRecord(raw.behavior);
  const monitoring = asRecord(raw.monitoring);
  const updates = asRecord(raw.updates);
  const security = asRecord(raw.security);
  const position = asRecord(raw.position);

  const channel = updates.channel === 'beta' ? 'beta' : 'stable';

  const config: AppConfig = {
    schemaVersion: 1,
    targetUrl: str(raw.targetUrl, '').trim(),
    window: {
      ballSize: num(win.ballSize, DEFAULT_CONFIG.window.ballSize, 40, 96),
      panelWidth: num(win.panelWidth, DEFAULT_CONFIG.window.panelWidth, 480, 4000),
      panelHeight: num(win.panelHeight, DEFAULT_CONFIG.window.panelHeight, 360, 4000),
      alwaysOnTop: bool(win.alwaysOnTop, DEFAULT_CONFIG.window.alwaysOnTop),
      opacity: num(win.opacity, DEFAULT_CONFIG.window.opacity, 0.3, 1),
    },
    behavior: {
      launchAtLogin: bool(behavior.launchAtLogin, DEFAULT_CONFIG.behavior.launchAtLogin),
      startMinimized: bool(behavior.startMinimized, DEFAULT_CONFIG.behavior.startMinimized),
      restorePageSession: bool(
        behavior.restorePageSession,
        DEFAULT_CONFIG.behavior.restorePageSession,
      ),
      openExternalLinksInBrowser: bool(
        behavior.openExternalLinksInBrowser,
        DEFAULT_CONFIG.behavior.openExternalLinksInBrowser,
      ),
    },
    monitoring: {
      enabled: bool(monitoring.enabled, DEFAULT_CONFIG.monitoring.enabled),
      capturePayload: bool(monitoring.capturePayload, DEFAULT_CONFIG.monitoring.capturePayload),
      maxPayloadBytes: num(
        monitoring.maxPayloadBytes,
        DEFAULT_CONFIG.monitoring.maxPayloadBytes,
        64,
        1024 * 1024,
      ),
      maxLogSizeMb: num(monitoring.maxLogSizeMb, DEFAULT_CONFIG.monitoring.maxLogSizeMb, 1, 1024),
      retentionDays: num(
        monitoring.retentionDays,
        DEFAULT_CONFIG.monitoring.retentionDays,
        1,
        365,
      ),
      redactSensitiveFields: bool(
        monitoring.redactSensitiveFields,
        DEFAULT_CONFIG.monitoring.redactSensitiveFields,
      ),
    },
    updates: {
      channel,
      autoCheck: bool(updates.autoCheck, DEFAULT_CONFIG.updates.autoCheck),
      manifestUrl: str(updates.manifestUrl, '').trim(),
    },
    security: {
      allowInsecureLocalhost: bool(
        security.allowInsecureLocalhost,
        DEFAULT_CONFIG.security.allowInsecureLocalhost,
      ),
    },
    position: {
      displayId: str(position.displayId, '', 128),
      x: num(position.x, DEFAULT_CONFIG.position.x, -100000, 100000),
      y: num(position.y, DEFAULT_CONFIG.position.y, -100000, 100000),
    },
  };

  return { config, warnings };
}

/** 合并已有配置与局部补丁（深合并一层，允许 null 表示忽略字段）。 */
export function mergeConfig(base: AppConfig, patch: unknown): unknown {
  if (!isRecord(patch)) return base;
  const merged: Dict = { ...base };
  for (const key of Object.keys(patch)) {
    const patchValue = patch[key];
    if (patchValue === undefined) continue;
    const baseValue = (base as unknown as Dict)[key];
    if (isRecord(baseValue) && isRecord(patchValue)) {
      merged[key] = { ...baseValue, ...patchValue };
    } else {
      merged[key] = patchValue;
    }
  }
  return merged;
}
