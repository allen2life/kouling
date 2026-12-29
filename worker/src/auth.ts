import { TOKEN_TTL_SECONDS } from './config';
import type { Env } from './types';
import { nowUnixSec } from './utils';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export class AuthConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthConfigError';
  }
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlDecode(str: string): Uint8Array | null {
  try {
    const padded = str.replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (padded.length % 4)) % 4;
    const binary = atob(padded + '='.repeat(padLen));
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

async function importHmacKey(env: Env): Promise<CryptoKey> {
  const secret = (env.AUTH_SECRET ?? '').trim();
  if (!secret) {
    throw new AuthConfigError('服务器未配置 AUTH_SECRET');
  }
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
}

interface TokenPayload {
  h: string;
  exp: number;
}

export async function issueToken(env: Env, holeId: string): Promise<string> {
  const key = await importHmacKey(env);
  const payload: TokenPayload = {
    h: holeId,
    exp: nowUnixSec() + TOKEN_TTL_SECONDS,
  };
  const payloadB64 = base64UrlEncode(encoder.encode(JSON.stringify(payload)));
  const sigBuf = await crypto.subtle.sign('HMAC', key, encoder.encode(payloadB64));
  const sigB64 = base64UrlEncode(new Uint8Array(sigBuf));
  return `${payloadB64}.${sigB64}`;
}

export async function verifyToken(env: Env, token: string): Promise<string | null> {
  const trimmed = token.trim();
  if (!trimmed) return null;
  const dotIdx = trimmed.indexOf('.');
  if (dotIdx <= 0 || dotIdx !== trimmed.lastIndexOf('.')) return null;

  const payloadB64 = trimmed.slice(0, dotIdx);
  const sigB64 = trimmed.slice(dotIdx + 1);
  const sigBytes = base64UrlDecode(sigB64);
  if (!sigBytes) return null;

  const key = await importHmacKey(env);
  const valid = await crypto.subtle.verify(
    'HMAC',
    key,
    sigBytes,
    encoder.encode(payloadB64),
  );
  if (!valid) return null;

  const payloadBytes = base64UrlDecode(payloadB64);
  if (!payloadBytes) return null;
  try {
    const parsed = JSON.parse(decoder.decode(payloadBytes)) as Partial<TokenPayload>;
    if (typeof parsed.h !== 'string' || !parsed.h || typeof parsed.exp !== 'number') {
      return null;
    }
    if (parsed.exp <= nowUnixSec()) {
      return null;
    }
    return parsed.h;
  } catch {
    return null;
  }
}

export function extractBearerToken(request: Request): string {
  const auth = request.headers.get('Authorization') ?? '';
  if (auth.startsWith('Bearer ')) {
    return auth.slice(7).trim();
  }
  return '';
}

export async function authorizeHole(
  request: Request,
  env: Env,
  expectedHoleId: string,
): Promise<{ status: number; error: string } | null> {
  const token = extractBearerToken(request);
  if (!token) {
    return { status: 401, error: '请先输入口令验证' };
  }
  const holeId = await verifyToken(env, token);
  if (!holeId) {
    return { status: 401, error: '请先输入口令验证' };
  }
  if (holeId !== expectedHoleId) {
    return { status: 403, error: '无权访问该口令空间' };
  }
  return null;
}
