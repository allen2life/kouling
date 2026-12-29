import {
  CLEANUP_DB_BATCH_SIZE,
  CLEANUP_DB_DELETE_CHUNK_SIZE,
  IDLE_HOLE_TTL_SECONDS,
  R2_DELETE_BATCH_SIZE,
} from './config';
import type { Env } from './types';
import { nowUnixSec } from './utils';

export interface CleanupSummary {
  deletedMessages: number;
  deletedR2Objects: number;
  deletedIdleHoles: number;
}

interface ExpiredRow {
  id: number;
  file_path: string;
}

async function deleteMessagesByIdsInChunks(db: D1Database, ids: number[]): Promise<void> {
  // Cloudflare D1 单条 SQL 绑定参数硬上限为 100，按 <= 80 分片执行避免 too many SQL variables
  for (let i = 0; i < ids.length; i += CLEANUP_DB_DELETE_CHUNK_SIZE) {
    const chunk = ids.slice(i, i + CLEANUP_DB_DELETE_CHUNK_SIZE);
    const placeholders = chunk.map(() => '?').join(',');
    await db.prepare(`DELETE FROM messages WHERE id IN (${placeholders})`)
      .bind(...chunk)
      .run();
  }
}

async function deleteR2KeysInBatches(bucket: R2Bucket, keys: string[]): Promise<number> {
  if (keys.length === 0) return 0;
  let deleted = 0;
  for (let i = 0; i < keys.length; i += R2_DELETE_BATCH_SIZE) {
    const chunk = keys.slice(i, i + R2_DELETE_BATCH_SIZE);
    await bucket.delete(chunk);
    deleted += chunk.length;
  }
  return deleted;
}

export async function cleanupExpiredMessages(
  env: Env,
  now: number = nowUnixSec(),
): Promise<CleanupSummary> {
  let deletedMessages = 0;
  let deletedR2Objects = 0;

  while (true) {
    // 仅清理 expire_at > 0 且已过期的消息，严禁误删 expire_at = 0 的未读阅后即焚消息
    const res = await env.DB.prepare(
      `SELECT id, file_path
       FROM messages
       WHERE expire_at > 0 AND expire_at <= ?
       ORDER BY id
       LIMIT ?`,
    )
      .bind(now, CLEANUP_DB_BATCH_SIZE)
      .all<ExpiredRow>();

    const rows = res.results ?? [];
    if (rows.length === 0) break;

    const ids = rows.map((r) => r.id);
    await deleteMessagesByIdsInChunks(env.DB, ids);
    deletedMessages += rows.length;

    const r2Keys = rows.map((r) => r.file_path).filter((k) => Boolean(k));
    if (r2Keys.length > 0) {
      deletedR2Objects += await deleteR2KeysInBatches(env.UPLOADS, r2Keys);
    }

    if (rows.length < CLEANUP_DB_BATCH_SIZE) break;
  }

  const idleRes = await env.DB.prepare(
    `DELETE FROM holes
     WHERE last_active_at < ?
       AND id NOT IN (SELECT DISTINCT hole_id FROM messages)`,
  )
    .bind(now - IDLE_HOLE_TTL_SECONDS)
    .run();

  return {
    deletedMessages,
    deletedR2Objects,
    deletedIdleHoles: Number(idleRes.meta.changes ?? 0),
  };
}
