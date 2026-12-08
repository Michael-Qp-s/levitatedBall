import { createPublicKey, verify as verifySignature } from 'node:crypto';
import type { UpdateManifest, UpdateManifestPlatform } from '../../shared/types.ts';
import { parseSemver } from './semver.ts';

export const PLATFORM_FORMATS = ['dmg', 'zip', 'exe', 'appimage', 'deb'] as const;

export interface ManifestParseResult {
  ok: boolean;
  manifest?: UpdateManifest;
  error?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 签名覆盖的规范化字符串。客户端与签名脚本必须保持一致。
 * 版本号、通道、平台、大小、哈希、下载地址任一被篡改都会导致校验失败。
 */
export function manifestSignaturePayload(
  manifest: Pick<UpdateManifest, 'version' | 'channel' | 'publishedAt'>,
  platformKey: string,
  platform: UpdateManifestPlatform,
): string {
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

export function verifyPlatformSignature(
  manifest: UpdateManifest,
  platformKey: string,
  platform: UpdateManifestPlatform,
  publicKeyPem: string,
): boolean {
  try {
    const key = createPublicKey(publicKeyPem);
    const payload = Buffer.from(manifestSignaturePayload(manifest, platformKey, platform), 'utf8');
    const signature = Buffer.from(platform.signature, 'base64');
    if (signature.length === 0) return false;
    return verifySignature(null, payload, key, signature);
  } catch {
    return false;
  }
}

export function parseUpdateManifest(raw: unknown): ManifestParseResult {
  if (!isRecord(raw)) return { ok: false, error: '更新清单不是对象' };
  const { version, channel, releaseNotes, publishedAt, platforms } = raw;

  if (typeof version !== 'string' || !parseSemver(version)) {
    return { ok: false, error: '更新清单版本号无效' };
  }
  if (typeof channel !== 'string' || !channel.trim()) {
    return { ok: false, error: '更新清单缺少通道信息' };
  }
  if (typeof publishedAt !== 'string' || !publishedAt.trim()) {
    return { ok: false, error: '更新清单缺少发布日期' };
  }
  if (releaseNotes !== undefined && typeof releaseNotes !== 'string') {
    return { ok: false, error: '更新说明格式无效' };
  }
  if (!isRecord(platforms) || Object.keys(platforms).length === 0) {
    return { ok: false, error: '更新清单缺少平台产物' };
  }

  const normalizedPlatforms: Record<string, UpdateManifestPlatform> = {};
  for (const [key, value] of Object.entries(platforms)) {
    if (!isRecord(value)) {
      return { ok: false, error: `平台 ${key} 的产物信息无效` };
    }
    const { url, size, sha256, signature, format } = value;
    if (typeof url !== 'string' || !url.trim()) {
      return { ok: false, error: `平台 ${key} 缺少下载地址` };
    }
    if (typeof size !== 'number' || !Number.isInteger(size) || size <= 0) {
      return { ok: false, error: `平台 ${key} 的文件大小无效` };
    }
    if (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(sha256)) {
      return { ok: false, error: `平台 ${key} 的 SHA-256 格式无效` };
    }
    if (typeof signature !== 'string' || !/^[A-Za-z0-9+/=]{20,}$/.test(signature)) {
      return { ok: false, error: `平台 ${key} 的签名格式无效` };
    }
    if (
      typeof format !== 'string' ||
      !(PLATFORM_FORMATS as readonly string[]).includes(format)
    ) {
      return { ok: false, error: `平台 ${key} 的安装包格式无效` };
    }
    normalizedPlatforms[key] = {
      url: url.trim(),
      size,
      sha256: sha256.toLowerCase(),
      signature,
      format: format as UpdateManifestPlatform['format'],
    };
  }

  return {
    ok: true,
    manifest: {
      version,
      channel,
      releaseNotes: typeof releaseNotes === 'string' ? releaseNotes : '',
      publishedAt,
      platforms: normalizedPlatforms,
    },
  };
}

export function platformKey(platform: string = process.platform, arch: string = process.arch): string {
  return `${platform}-${arch}`;
}
