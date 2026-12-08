/**
 * 构建时注入的更新清单地址（CDN 上的 stable.json / beta.json）。
 * 通过 esbuild define 注入，开发与测试环境默认为空。
 */
declare const __BUILTIN_UPDATE_MANIFEST_URL__: string;

export const BUILTIN_UPDATE_MANIFEST_URL: string =
  typeof __BUILTIN_UPDATE_MANIFEST_URL__ === 'string' ? __BUILTIN_UPDATE_MANIFEST_URL__ : '';

/** 配置值为空时回退到构建时内置的 CDN 清单地址。 */
export function resolveManifestUrl(configured: string, builtin = BUILTIN_UPDATE_MANIFEST_URL): string {
  return configured.trim() || builtin.trim();
}
