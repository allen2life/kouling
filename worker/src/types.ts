export interface Env {
  DB: D1Database;
  UPLOADS: R2Bucket;
  HOLE_ROOM: DurableObjectNamespace;
  ASSETS?: Fetcher;
  AUTH_SECRET?: string;
  CORS_ORIGINS?: string;
  PUBLIC_STUN_URLS?: string;
  FILE_MAX_BYTES?: string;
  HOLE_QUOTA_BYTES?: string;
  GLOBAL_QUOTA_BYTES?: string;
  MEMORY_RECEIVE_LIMIT?: string;
  MAX_TEXT_LEN?: string;
}

export type MessageKind = 'text' | 'code' | 'file' | 'p2p_file' | 'burn';

export interface HoleRow {
  id: string;
  room_token: string;
  created_at: number;
  last_active_at: number;
}

export interface MessageRow {
  id: number;
  hole_id: string;
  kind: MessageKind;
  content: string;
  meta: string;
  file_path: string;
  file_size: number;
  sender_tag: string;
  peer_id: string;
  created_at: number;
  expire_at: number;
}

export interface MessageDTO {
  id: number;
  holeId: string;
  kind: MessageKind;
  content: string;
  meta: Record<string, unknown>;
  senderTag: string;
  peerId: string;
  createdAt: number;
  expireAt: number;
}

export interface HoleStats {
  validMessages: number;
  validBytes: number;
}

export interface Stats {
  holes: number;
  activeHoles: number;
  messages: number;
  filesUsedBytes: number;
  globalQuotaBytes: number;
}

export interface RuntimeConfig {
  fileMaxBytes: number;
  holeQuotaBytes: number;
  globalQuotaBytes: number;
  memoryReceiveLimit: number;
  maxTextLen: number;
  stunUrls: string[];
}
