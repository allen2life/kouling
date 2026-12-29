import {
  DEFAULT_FILE_MAX_BYTES,
  DEFAULT_GLOBAL_QUOTA_BYTES,
  DEFAULT_HOLE_QUOTA_BYTES,
  DEFAULT_MAX_TEXT_LEN,
  DEFAULT_MEMORY_RECEIVE_LIMIT,
  DEFAULT_PUBLIC_STUN_URLS,
} from './config';
import type { Env, RuntimeConfig } from './types';

const HASH64_PATTERN = /^[0-9a-fA-F]{64}$/;
const PEER_ID_PATTERN = /^[A-Za-z0-9_-]+$/;
const UUID_V4_LIKE_LEN = 36;
const FORBIDDEN_PLAINTEXT_FIELDS = ['pwd', 'kouling', 'passphrase'] as const;

export function isValidHash64(value: unknown): value is string {
  return typeof value === 'string' && HASH64_PATTERN.test(value);
}

export function normalizeHash64(value: string): string {
  return value.trim().toLowerCase();
}

export function constantTimeEqual(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (a.length !== b.length) return false;
  const al = a.toLowerCase();
  const bl = b.toLowerCase();
  let diff = 0;
  for (let i = 0; i < al.length; i++) {
    diff |= al.charCodeAt(i) ^ bl.charCodeAt(i);
  }
  return diff === 0;
}

export function hasPlaintextField(obj: Record<string, unknown>): boolean {
  for (const key of FORBIDDEN_PLAINTEXT_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined) {
      return true;
    }
  }
  return false;
}

export function hasPlaintextFormField(form: FormData): boolean {
  for (const key of FORBIDDEN_PLAINTEXT_FIELDS) {
    if (form.has(key)) {
      return true;
    }
  }
  return false;
}

export function cleanPeerId(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const peerId = raw.trim();
  if (!peerId || peerId.length > 64 || !PEER_ID_PATTERN.test(peerId)) {
    return '';
  }
  return peerId;
}

export function isStrictPeerId(peerId: string): boolean {
  return peerId.length === UUID_V4_LIKE_LEN && PEER_ID_PATTERN.test(peerId);
}

export function cleanTag(raw: unknown): string {
  const s = typeof raw === 'string' ? raw : '';
  const stripped = s.replace(/[\r\n\0]/g, '').trim();
  const sliced = Array.from(stripped).slice(0, 32).join('').trim();
  return sliced ? sliced : '同学';
}

export function cleanDisplayName(raw: string, maxChars = 255): string {
  const normalized = raw.replace(/\\/g, '/');
  const lastSlash = normalized.lastIndexOf('/');
  const base = lastSlash >= 0 ? normalized.slice(lastSlash + 1) : normalized;
  const cleaned = base.replace(/[\r\n\0]/g, '');
  const trimmed = Array.from(cleaned).slice(0, maxChars).join('').trim();
  if (!trimmed || trimmed === '.' || trimmed === '..') {
    return '';
  }
  return trimmed;
}

export function randomHex(bytesLen = 16): string {
  const bytes = new Uint8Array(bytesLen);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function getUtf8ByteLength(str: string): number {
  return new TextEncoder().encode(str).byteLength;
}

export function countChars(str: string): number {
  return Array.from(str).length;
}

export function nowUnixSec(): number {
  return Math.floor(Date.now() / 1000);
}

export function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const n = Number(raw.trim());
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.floor(n);
}

export function getRuntimeConfig(env: Env): RuntimeConfig {
  const stunRaw = (env.PUBLIC_STUN_URLS ?? '').trim();
  const stunUrls = stunRaw
    ? stunRaw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : DEFAULT_PUBLIC_STUN_URLS;

  return {
    fileMaxBytes: parsePositiveInt(env.FILE_MAX_BYTES, DEFAULT_FILE_MAX_BYTES),
    holeQuotaBytes: parsePositiveInt(env.HOLE_QUOTA_BYTES, DEFAULT_HOLE_QUOTA_BYTES),
    globalQuotaBytes: parsePositiveInt(env.GLOBAL_QUOTA_BYTES, DEFAULT_GLOBAL_QUOTA_BYTES),
    memoryReceiveLimit: parsePositiveInt(env.MEMORY_RECEIVE_LIMIT, DEFAULT_MEMORY_RECEIVE_LIMIT),
    maxTextLen: parsePositiveInt(env.MAX_TEXT_LEN, DEFAULT_MAX_TEXT_LEN),
    stunUrls,
  };
}

export function formatMB(bytes: number): number {
  const mb = Math.floor(bytes / (1024 * 1024));
  return mb > 0 ? mb : 1;
}

export function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
    },
  });
}

export function jsonError(message: string, status = 400, errCode?: string): Response {
  const payload = errCode ? { error: message, err_code: errCode } : { error: message };
  return jsonResponse(payload, status);
}
