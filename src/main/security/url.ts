export interface UrlValidationOptions {
  allowInsecureLocalhost: boolean;
}

export interface UrlValidationResult {
  ok: boolean;
  url?: string;
  reason?: string;
}

function isLocalhost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '[::1]' ||
    host.endsWith('.localhost')
  );
}

/** 目标网页 URL：默认只允许 https；显式开启后允许 localhost 的 http。 */
export function validateTargetUrl(
  input: string,
  options: UrlValidationOptions,
): UrlValidationResult {
  const value = input.trim();
  if (!value) return { ok: false, reason: '请输入网址' };

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return { ok: false, reason: '网址格式不正确，需要包含协议，例如 https://example.com' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, reason: '只允许 http(s) 网址，禁止 javascript:、file: 等协议' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: '网址中不允许包含用户名或密码' };
  }
  if (parsed.protocol === 'http:') {
    const okLocal =
      options.allowInsecureLocalhost && isLocalhost(parsed.hostname) && parsed.port !== '';
    if (!okLocal) {
      return {
        ok: false,
        reason: '出于安全考虑只允许 https。开发调试时可在设置中开启“允许 localhost 的 http”，并带端口访问',
      };
    }
  }
  return { ok: true, url: parsed.toString() };
}

/** 发布清单地址：规则与目标网页一致，但允许无端口本地服务用于开发。 */
export function validateManifestUrl(
  input: string,
  options: UrlValidationOptions,
): UrlValidationResult {
  const value = input.trim();
  if (!value) return { ok: false, reason: '未配置更新服务器地址' };

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return { ok: false, reason: '更新清单地址格式不正确' };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, reason: '更新清单只允许 http(s) 地址' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: '更新清单地址不允许包含凭据' };
  }
  if (parsed.protocol === 'http:') {
    const okLocal = options.allowInsecureLocalhost && isLocalhost(parsed.hostname);
    if (!okLocal) {
      return { ok: false, reason: '更新清单必须使用 https（开发环境可显式允许 localhost）' };
    }
  }
  return { ok: true, url: parsed.toString() };
}

/** 交给系统浏览器前的外部链接白名单校验。 */
export function isSafeExternalUrl(input: string): boolean {
  try {
    const parsed = new URL(input);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export { isLocalhost };
