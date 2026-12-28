import { R2_DELETE_BATCH_SIZE } from './config';
import { Env } from './types';
import { getUnixStamp, normalizeUploadRelPath } from './utils';

export interface CleanupResult {
  deleted_messages: number;
  deleted_files: number;
  updated_holes: number;
}

export async function cleanupExpiredMessages(env: Env): Promise<CleanupResult> {
  const now = getUnixStamp();

  // 1. 先查出过期消息关联的 R2 文件路径（与下方 DELETE 使用同一 now 边界）
  const expiredFileRows = await env.DB.prepare(
    'SELECT file_path FROM messages WHERE expire_at <= ? AND file_path IS NOT NULL'
  )
    .bind(now)
    .all<{ file_path: string }>();

  const r2KeysSet = new Set<string>();
  for (const row of expiredFileRows.results ?? []) {
    if (row.file_path) {
      const key = normalizeUploadRelPath(row.file_path);
      if (key) {
        r2KeysSet.add(key);
      }
    }
  }

  // 2. 在 D1 同一批次内删除过期消息并重算所有树洞的有效消息数和有效字节数（纯 D1，无需遍历 R2）
  const deleteExpiredStmt = env.DB.prepare('DELETE FROM messages WHERE expire_at <= ?').bind(now);

  const recalcHolesStmt = env.DB.prepare(
    `UPDATE holes
     SET valid_messages = COALESCE((
           SELECT COUNT(*)
           FROM messages m
           WHERE m.hole_id = holes.id AND m.expire_at > ?
         ), 0),
         valid_bytes = COALESCE((
           SELECT SUM(
             CASE
               WHEN m.type IN ('image', 'file') THEN COALESCE(m.file_size, 0)
               ELSE LENGTH(CAST(m.content AS BLOB))
             END
           )
           FROM messages m
           WHERE m.hole_id = holes.id AND m.expire_at > ?
         ), 0),
         updated_at = ?`
  ).bind(now, now, now);

  const [deleteResult, updateResult] = await env.DB.batch([deleteExpiredStmt, recalcHolesStmt]);

  const deletedMessages = Number(deleteResult.meta?.changes ?? 0);
  const updatedHoles = Number(updateResult.meta?.changes ?? 0);

  // 3. D1 提交成功后再按每批最多 1000 个 key 删除对应 R2 对象
  const r2Keys = Array.from(r2KeysSet);
  let deletedFiles = 0;
  for (let i = 0; i < r2Keys.length; i += R2_DELETE_BATCH_SIZE) {
    const chunk = r2Keys.slice(i, i + R2_DELETE_BATCH_SIZE);
    try {
      await env.UPLOADS.delete(chunk);
      deletedFiles += chunk.length;
    } catch (err) {
      console.error('R2 批量删除过期文件失败:', err);
    }
  }

  return {
    deleted_messages: deletedMessages,
    deleted_files: deletedFiles,
    updated_holes: updatedHoles,
  };
}
