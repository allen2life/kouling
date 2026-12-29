import type { Config } from './types';

const tiers = [
  { key: '2h', label: '2小时', seconds: 7200 },
  { key: '4h', label: '4小时', seconds: 14400 },
  { key: '1d', label: '1天', seconds: 86400 },
  { key: '3d', label: '3天', seconds: 259200 },
];

export const DEFAULT_CONFIG: Config = {
  fileMaxBytes: 5 * 1024 * 1024,
  holeQuotaBytes: 100 * 1024 * 1024,
  globalQuotaBytes: 2 * 1024 * 1024 * 1024,
  memoryReceiveLimit: 200 * 1024 * 1024,
  maxTextLen: 20000,
  maxBurnBytes: 6 * 1024,
  maxBurnInkBytes: 1 * 1024 * 1024,
  maxBurnInkStrokes: 2000,
  maxBurnInkPoints: 60000,
  maxUnreadBurn: 50,
  textExpireTiers: [...tiers, { key: '7d', label: '7天', seconds: 604800 }],
  fileExpireTiers: tiers,
  burnExpireTiers: [
    { key: 'never', label: '未读永存', seconds: 0 },
    { key: '2h', label: '2小时兜底', seconds: 7200 },
    { key: '1d', label: '1天兜底', seconds: 86400 },
    { key: '7d', label: '7天兜底', seconds: 604800 },
  ],
  stunUrls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'],
  stunEnabled: false,
};

export const MAX_DOWNLOADS = 2;
export const MAX_UPLOADS = 3;
export const RESUME_TTL_MS = 10 * 60 * 1000;
export const CONNECT_TIMEOUT_MS = 12000;
export const CHUNK_SIZE = 60 * 1024;
export const FRAME_HEADER_SIZE = 37;
export const MAX_TAG_LEN = 20;
