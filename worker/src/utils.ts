const PWD_PART_RE = /^[\u4e00-\u9fa5a-zA-Z0-9_]{0,6}$/;
const UNSAFE_FILENAME_CHARS_RE = /[\x00-\x1f\x7f/\\]+/g;
const PWD_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
const textEncoder = new TextEncoder();

export function generateId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function randomBelow(max: number): number {
  const limit = Math.floor(256 / max) * max;
  const buf = new Uint8Array(1);
  while (true) {
    crypto.getRandomValues(buf);
    if (buf[0] < limit) {
      return buf[0] % max;
    }
  }
}

export function generatePwd(): string {
  const parts: string[] = [];
  for (let i = 0; i < 3; i++) {
    const len = 2 + randomBelow(3); // 2~4 位
    let part = '';
    for (let j = 0; j < len; j++) {
      part += PWD_ALPHABET[randomBelow(PWD_ALPHABET.length)];
    }
    parts.push(part);
  }
  return parts.join('.');
}

export function isValidPwd(pwd: unknown): pwd is string {
  if (typeof pwd !== 'string' || !pwd || pwd === '..') {
    return false;
  }
  const parts = pwd.split('.');
  if (parts.length !== 3) {
    return false;
  }
  return parts.every((part) => PWD_PART_RE.test(part));
}

export function isSafePathSegment(value: unknown): value is string {
  if (typeof value !== 'string' || !value) {
    return false;
  }
  if (value === '.' || value === '..' || value.includes('..')) {
    return false;
  }
  return !value.includes('/') && !value.includes('\\') && !value.includes('\0');
}

export function sanitizeDisplayFilename(filename: string): string {
  const normalized = filename.replace(/\\/g, '/');
  const idx = normalized.lastIndexOf('/');
  const base = idx >= 0 ? normalized.slice(idx + 1) : normalized;
  return base.replace(UNSAFE_FILENAME_CHARS_RE, '_').trim();
}

export function extractExtension(filename: string): string {
  const dotIndex = filename.lastIndexOf('.');
  if (dotIndex < 0) {
    return '';
  }
  return filename.slice(dotIndex + 1).trim().toLowerCase();
}

export function getUnixStamp(): number {
  return Math.floor(Date.now() / 1000);
}

export function calExpireIn(ex: number): number {
  switch (ex) {
    case 1:
      return 7200; // 2小时
    case 2:
      return 14400; // 4小时
    case 3:
      return 86400; // 1天
    case 4:
      return 259200; // 3天
    case 5:
      return 604800; // 7天
    case 6:
      return 2592000; // 30天
    default:
      return 7200; // 默认2小时
  }
}

export function parseIntStrict(value: unknown, defaultValue: number | null = null): number | null {
  if (value === undefined || value === null) {
    return defaultValue;
  }
  if (typeof value === 'boolean') {
    return null;
  }
  if (typeof value === 'number') {
    return Number.isInteger(value) && Number.isSafeInteger(value) ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^[+-]?\d+$/.test(trimmed)) {
      return null;
    }
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}

export function getUtf8ByteLength(text: string): number {
  return textEncoder.encode(text).byteLength;
}

export function encodeRFC5987(str: string): string {
  return encodeURIComponent(str).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

export function buildAttachmentDisposition(filename: string): string {
  const safe = sanitizeDisplayFilename(filename) || 'download';
  const asciiFallback = safe
    .replace(/[^\x20-\x7e]/g, '_')
    .replace(/["\\;]/g, '_')
    .trim() || 'download';
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeRFC5987(safe)}`;
}

export function normalizeUploadRelPath(storedPath: string): string | null {
  if (!storedPath || storedPath.includes('\0') || storedPath.includes('\\')) {
    return null;
  }
  let rel = storedPath.replace(/^\/+/, '');
  if (rel.startsWith('uploads/')) {
    rel = rel.slice('uploads/'.length);
  }
  if (!rel) {
    return null;
  }
  const segments = rel.split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..' || seg.includes('..'))) {
    return null;
  }
  return rel;
}
