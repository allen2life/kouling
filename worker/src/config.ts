export interface ExpireTier {
  key: string;
  label: string;
  seconds: number;
}

export const TEXT_EXPIRE_TIERS: ExpireTier[] = [
  { key: '2h', label: '2小时', seconds: 7200 },
  { key: '4h', label: '4小时', seconds: 14400 },
  { key: '1d', label: '1天', seconds: 86400 },
  { key: '3d', label: '3天', seconds: 259200 },
  { key: '7d', label: '7天', seconds: 604800 },
];

export const FILE_EXPIRE_TIERS: ExpireTier[] = [
  { key: '2h', label: '2小时', seconds: 7200 },
  { key: '4h', label: '4小时', seconds: 14400 },
  { key: '1d', label: '1天', seconds: 86400 },
  { key: '3d', label: '3天', seconds: 259200 },
];

export const BURN_EXPIRE_TIERS: ExpireTier[] = [
  { key: 'never', label: '未读永存', seconds: 0 },
  { key: '2h', label: '2小时兜底', seconds: 7200 },
  { key: '1d', label: '1天兜底', seconds: 86400 },
  { key: '7d', label: '7天兜底', seconds: 604800 },
];

export const DEFAULT_FILE_MAX_BYTES = 5 * 1024 * 1024; // 5MB
export const DEFAULT_HOLE_QUOTA_BYTES = 100 * 1024 * 1024; // 100MB
export const DEFAULT_GLOBAL_QUOTA_BYTES = 2 * 1024 * 1024 * 1024; // 2GB
export const DEFAULT_MEMORY_RECEIVE_LIMIT = 200 * 1024 * 1024; // 200MB
export const DEFAULT_MAX_TEXT_LEN = 20000;
export const MAX_BURN_BYTES = 6 * 1024; // 6KB UTF-8（纯文字）
export const MAX_BURN_INK_BYTES = 1 * 1024 * 1024; // 1MB UTF-8（手写笔迹）
export const MAX_BURN_INK_STROKES = 2000;
export const MAX_BURN_INK_POINTS = 60000;
export const MAX_UNREAD_BURN_PER_HOLE = 50;
export const MAX_GIF_FRAMES = 300;

export const TOKEN_TTL_SECONDS = 6 * 3600; // 6h
export const WS_TICKET_TTL_SECONDS = 30;
export const MAX_SIGNAL_BYTES = 128 * 1024;
export const MAX_SIGNAL_PER_10S = 120;
export const MAX_RENAME_PER_10S = 10;
export const MAX_MESSAGES_PER_MIN = 120;
export const MAX_UPLOADS_PER_MIN = 10;

export const R2_DELETE_BATCH_SIZE = 1000;
export const CLEANUP_DB_BATCH_SIZE = 500;
export const CLEANUP_DB_DELETE_CHUNK_SIZE = 80;
export const IDLE_HOLE_TTL_SECONDS = 24 * 3600;
export const STATS_CACHE_TTL_SECONDS = 60;

export const DEFAULT_PUBLIC_STUN_URLS = [
  'stun:stun.cloudflare.com:3478',
  'stun:stun.l.google.com:19302',
];

export const CODE_LANGS = new Set([
  'cpp',
  'c',
  'python',
  'js',
  'ts',
  'java',
  'go',
  'rust',
  'json',
  'html',
  'css',
  'plain',
]);

export function tierSeconds(tiers: ExpireTier[], key: string): number | null {
  for (const t of tiers) {
    if (t.key === key) return t.seconds;
  }
  return null;
}

export function maxTierSeconds(tiers: ExpireTier[]): number {
  let max = 0;
  for (const t of tiers) {
    if (t.seconds > max) max = t.seconds;
  }
  return max;
}
