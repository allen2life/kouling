export interface Hole {
  id: string;
  name: string;
  pwd: string;
  total_messages: number;
  total_bytes: number;
  valid_messages: number;
  valid_bytes: number;
  created_at: number;
  updated_at?: number;
  last_expire_time?: string | null;
}

export interface Message {
  id: string;
  hole_id: string;
  content: string;
  type: 'text' | 'code' | 'image' | 'file';
  file_path?: string;
  created_at: number;
  expire_at: number;
}

export type SortType = 'created_desc' | 'created_asc' | 'expire_desc' | 'expire_asc';