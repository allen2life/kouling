export interface Env {
  DB: D1Database;
  UPLOADS: R2Bucket;
  ASSETS?: Fetcher;
  CORS_ORIGINS?: string;
}

export type SortType = 'created_desc' | 'created_asc' | 'expire_desc' | 'expire_asc';

export interface HoleRow {
  id: string;
  name: string;
  pwd: string;
  total_messages: number;
  total_bytes: number;
  valid_messages: number;
  valid_bytes: number;
  created_at: number;
  updated_at: number;
}

export interface MessageRow {
  id: string;
  hole_id: string;
  content: string;
  type: 'text' | 'code' | 'image' | 'file';
  file_path: string | null;
  created_at: number;
  expire_at: number;
}
