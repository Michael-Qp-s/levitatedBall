const SENSITIVE_KEY =
  /^(authorization|proxy-authorization|cookie|set-cookie|token|access_token|refresh_token|id_token|password|passwd|secret|client_secret|api[_-]?key|x-api-key|session[_-]?id)$/i;

const REDACTED = '***';

/** 递归脱敏敏感字段；解析失败时退回文本替换。 */
export function redactPayload(text: string): string {
  const trimmed = text.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return JSON.stringify(redactValue(parsed));
    } catch {
      // 非完整 JSON，按文本处理
    }
  }

  let result = text;
  result = result.replace(
    /("?(?:authorization|proxy-authorization|cookie|set-cookie|token|access_token|refresh_token|id_token|password|passwd|secret|client_secret|api[_-]?key|x-api-key|session[_-]?id)"?\s*[:=]\s*")([^"]*)(")/gi,
    (_match, prefix: string, _value: string, suffix: string) => `${prefix}${REDACTED}${suffix}`,
  );
  result = result.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=\-]{6,}/gi, `$1 ${REDACTED}`);
  return result;
}

function redactValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactValue);
  if (value !== null && typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      result[key] = SENSITIVE_KEY.test(key) ? REDACTED : redactValue(child);
    }
    return result;
  }
  return value;
}

/** 按 UTF-8 字节数截断，避免多字节字符被截断成乱码。 */
export function truncateUtf8(text: string, maxBytes: number): string {
  const buffer = Buffer.from(text, 'utf8');
  if (buffer.length <= maxBytes) return text;
  return `${buffer.subarray(0, maxBytes).toString('utf8')}…`;
}

/** 二进制预览：十六进制，限制字节数。 */
export function binaryPreview(buffer: Buffer, maxBytes: number): string {
  const slice = buffer.subarray(0, Math.min(maxBytes, 256));
  const hex = slice.toString('hex').replace(/(..)/g, '$1 ').trim();
  return buffer.length > slice.length ? `${hex} … (${buffer.length} bytes)` : hex;
}
