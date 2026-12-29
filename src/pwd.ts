// 龙族 v2 双哈希口令规范：
// - 三段独立输入，每段 1~8 个 Unicode 字符（支持中文、字母、数字、符号、表情，段内不含半角 '.'）
// - 每段仅做首尾 trim()，保留段内字符，手输与粘贴规则完全一致
// - 标准 UTF-8 字节流 + SHA-256 (FIPS 180-4) 同步计算，零外部依赖
// - roomHash  = hex(SHA-256(UTF-8(passphrase + ":id")))
// - roomToken = hex(SHA-256(UTF-8(passphrase + ":auth")))

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const utf8Encoder = new TextEncoder();

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

export function sha256Hex(message: string): string {
  const bytes = utf8Encoder.encode(message);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(bytes);
  buf[bytes.length] = 0x80;

  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    H[0] = (H[0] + a) >>> 0;
    H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0;
    H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0;
    H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0;
    H[7] = (H[7] + h) >>> 0;
  }

  return Array.from(H, (v) => v.toString(16).padStart(8, '0')).join('');
}

export const SEGMENT_MIN_LEN = 1;
export const SEGMENT_MAX_LEN = 8;
const HASH64_RE = /^[0-9a-fA-F]{64}$/;
const DELIMITER_RE = /[.。·]/;

export function isValidHash64(value: string): boolean {
  return HASH64_RE.test(value);
}

export function normalizeHash64(value: string): string {
  return value.trim().toLowerCase();
}

export function formatShortHash(hash: string): string {
  return hash ? `#${hash.slice(0, 8)}` : '#--------';
}

export function isValidSegment(part: string): boolean {
  if (typeof part !== 'string') return false;
  const trimmed = part.trim();
  if (trimmed.includes('.')) return false;
  const len = Array.from(trimmed).length;
  return len >= SEGMENT_MIN_LEN && len <= SEGMENT_MAX_LEN;
}

export function normalizeParts(parts: [string, string, string]): [string, string, string] {
  return [parts[0].trim(), parts[1].trim(), parts[2].trim()];
}

export function isValidParts(parts: [string, string, string]): boolean {
  return parts.every(isValidSegment);
}

export function joinPassphrase(parts: [string, string, string]): string {
  return normalizeParts(parts).join('.');
}

/**
 * 粘贴拆分：仅在文本包含分隔符（'.' / '。' / '·'）且恰好拆出 3 段合法内容时才返回三段；
 * 禁止对不含分隔符的普通词强行均分三段。
 */
export function splitPastedPassphrase(raw: string): [string, string, string] | null {
  if (typeof raw !== 'string') return null;
  if (!DELIMITER_RE.test(raw)) return null;
  const segs = raw.split(/[.。·]/).map((s) => s.trim());
  if (segs.length !== 3) return null;
  const parts: [string, string, string] = [segs[0], segs[1], segs[2]];
  return isValidParts(parts) ? parts : null;
}

export interface RoomCredentials {
  roomHash: string;
  roomToken: string;
}

export function deriveRoomCredentials(parts: [string, string, string]): RoomCredentials {
  const normalized = normalizeParts(parts);
  if (!isValidParts(normalized)) {
    throw new Error('口令需为 3 段，每段 1~8 个字符且不含半角点号 .');
  }
  const passphrase = normalized.join('.');
  return {
    roomHash: sha256Hex(`${passphrase}:id`),
    roomToken: sha256Hex(`${passphrase}:auth`),
  };
}

const RAND_CHARS = 'abcdefghijkmnpqrstuvwxyz23456789';

function randSegment(): string {
  const len = 4;
  const buf = new Uint32Array(len);
  crypto.getRandomValues(buf);
  let s = '';
  for (let i = 0; i < len; i++) s += RAND_CHARS[buf[i] % RAND_CHARS.length];
  return s;
}

export function randomPwdParts(): [string, string, string] {
  return [randSegment(), randSegment(), randSegment()];
}

export function uuidV4(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
