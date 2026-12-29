export const PWD_REGEX = /^[\u4e00-\u9fa5A-Za-z0-9_]{0,6}\.[\u4e00-\u9fa5A-Za-z0-9_]{0,6}\.[\u4e00-\u9fa5A-Za-z0-9_]{0,6}$/;

export function isValidPwd(pwd: string): boolean {
  return pwd !== '..' && PWD_REGEX.test(pwd);
}

export function splitPwd(pwd: string): [string, string, string] {
  const parts = pwd.split('.');
  return [parts[0] ?? '', parts[1] ?? '', parts[2] ?? ''];
}

const RAND_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';

function randSegment(): string {
  const len = 3 + Math.floor((crypto.getRandomValues(new Uint32Array(1))[0] / 4294967296) * 3);
  const buf = new Uint32Array(len);
  crypto.getRandomValues(buf);
  let s = '';
  for (let i = 0; i < len; i++) s += RAND_CHARS[buf[i] % RAND_CHARS.length];
  return s;
}

export function randomPwd(): string {
  return `${randSegment()}.${randSegment()}.${randSegment()}`;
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

export function isAllowedSegmentChar(ch: string): boolean {
  return /^[\u4e00-\u9fa5A-Za-z0-9_]$/.test(ch);
}
