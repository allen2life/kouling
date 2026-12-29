import { constantTimeEqual } from './utils';
import type { HoleRow, HoleStats, MessageDTO, MessageKind, MessageRow, Stats } from './types';

function parseMetaJson(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // ignore malformed meta
  }
  return {};
}

export function rowToDto(row: MessageRow): MessageDTO {
  return {
    id: Number(row.id),
    holeId: row.hole_id,
    kind: row.kind,
    // 阅后即焚消息在列表与广播中严禁泄露正文
    content: row.kind === 'burn' ? '' : row.content,
    meta: parseMetaJson(row.meta),
    senderTag: row.sender_tag,
    peerId: row.peer_id,
    createdAt: Number(row.created_at),
    expireAt: Number(row.expire_at),
  };
}

export async function enterHole(
  db: D1Database,
  roomHash: string,
  roomToken: string,
  now: number,
): Promise<{ hole: HoleRow; created: boolean; matched: boolean }> {
  const existing = await db
    .prepare('SELECT id, room_token, created_at, last_active_at FROM holes WHERE id = ?')
    .bind(roomHash)
    .first<HoleRow>();

  if (existing) {
    if (!constantTimeEqual(existing.room_token, roomToken)) {
      return { hole: existing, created: false, matched: false };
    }
    await db
      .prepare('UPDATE holes SET last_active_at = ? WHERE id = ?')
      .bind(now, existing.id)
      .run();
    return { hole: { ...existing, last_active_at: now }, created: false, matched: true };
  }

  await db
    .prepare(
      'INSERT OR IGNORE INTO holes (id, room_token, created_at, last_active_at) VALUES (?, ?, ?, ?)',
    )
    .bind(roomHash, roomToken, now, now)
    .run();

  const row = await db
    .prepare('SELECT id, room_token, created_at, last_active_at FROM holes WHERE id = ?')
    .bind(roomHash)
    .first<HoleRow>();

  if (!row) {
    throw new Error('Failed to create or load hole');
  }
  const matched = constantTimeEqual(row.room_token, roomToken);
  return { hole: row, created: matched && row.created_at === now, matched };
}

export async function createMessage(
  db: D1Database,
  input: {
    holeId: string;
    kind: MessageKind;
    content: string;
    meta: Record<string, unknown>;
    filePath?: string;
    fileSize?: number;
    senderTag: string;
    peerId: string;
    createdAt: number;
    expireAt: number;
  },
): Promise<MessageRow> {
  const metaStr = JSON.stringify(input.meta ?? {});
  const filePath = input.filePath ?? '';
  const fileSize = input.fileSize ?? 0;

  const [insertRes] = await db.batch([
    db
      .prepare(
        `INSERT INTO messages (hole_id, kind, content, meta, file_path, file_size, sender_tag, peer_id, created_at, expire_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        input.holeId,
        input.kind,
        input.content,
        metaStr,
        filePath,
        fileSize,
        input.senderTag,
        input.peerId,
        input.createdAt,
        input.expireAt,
      ),
    db
      .prepare('UPDATE holes SET last_active_at = ? WHERE id = ?')
      .bind(input.createdAt, input.holeId),
  ]);

  const id = Number(insertRes.meta.last_row_id);
  return {
    id,
    hole_id: input.holeId,
    kind: input.kind,
    content: input.content,
    meta: metaStr,
    file_path: filePath,
    file_size: fileSize,
    sender_tag: input.senderTag,
    peer_id: input.peerId,
    created_at: input.createdAt,
    expire_at: input.expireAt,
  };
}

export async function listMessages(
  db: D1Database,
  holeId: string,
  beforeId: number,
  limit: number,
  now: number,
): Promise<{ messages: MessageDTO[]; hasMore: boolean }> {
  const safeLimit = Math.max(1, Math.min(100, limit || 30));
  const sql =
    beforeId > 0
      ? `SELECT id, hole_id, kind, content, meta, file_path, file_size, sender_tag, peer_id, created_at, expire_at
         FROM messages
         WHERE hole_id = ? AND (expire_at = 0 OR expire_at > ?) AND id < ?
         ORDER BY id DESC
         LIMIT ?`
      : `SELECT id, hole_id, kind, content, meta, file_path, file_size, sender_tag, peer_id, created_at, expire_at
         FROM messages
         WHERE hole_id = ? AND (expire_at = 0 OR expire_at > ?)
         ORDER BY id DESC
         LIMIT ?`;

  const stmt =
    beforeId > 0
      ? db.prepare(sql).bind(holeId, now, beforeId, safeLimit + 1)
      : db.prepare(sql).bind(holeId, now, safeLimit + 1);

  const res = await stmt.all<MessageRow>();
  const rows = res.results ?? [];
  const hasMore = rows.length > safeLimit;
  const page = hasMore ? rows.slice(0, safeLimit) : rows;
  page.reverse();
  return { messages: page.map(rowToDto), hasMore };
}

export async function getMessageById(
  db: D1Database,
  holeId: string,
  msgId: number,
): Promise<MessageRow | null> {
  return db
    .prepare(
      `SELECT id, hole_id, kind, content, meta, file_path, file_size, sender_tag, peer_id, created_at, expire_at
       FROM messages
       WHERE id = ? AND hole_id = ?`,
    )
    .bind(msgId, holeId)
    .first<MessageRow>();
}

export async function countUnreadBurnMessages(
  db: D1Database,
  holeId: string,
  now: number,
): Promise<number> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS cnt
       FROM messages
       WHERE hole_id = ? AND kind = 'burn' AND (expire_at = 0 OR expire_at > ?)`,
    )
    .bind(holeId, now)
    .first<{ cnt: number }>();
  return Number(row?.cnt ?? 0);
}

export async function extendMessage(
  db: D1Database,
  holeId: string,
  msgId: number,
  seconds: number,
  maxExpireAt: number,
  now: number,
): Promise<number | null> {
  const row = await db
    .prepare(
      `UPDATE messages
       SET expire_at = MAX(expire_at, MIN(expire_at + ?, ?))
       WHERE id = ? AND hole_id = ? AND kind != 'burn' AND expire_at > ?
       RETURNING expire_at`,
    )
    .bind(seconds, maxExpireAt, msgId, holeId, now)
    .first<{ expire_at: number }>();
  return row ? Number(row.expire_at) : null;
}

export async function bindP2PPeer(
  db: D1Database,
  holeId: string,
  msgId: number,
  peerId: string,
  senderTag: string,
  now: number,
): Promise<boolean> {
  const res = senderTag
    ? await db
        .prepare(
          `UPDATE messages
           SET peer_id = ?, sender_tag = ?
           WHERE id = ? AND hole_id = ? AND kind = 'p2p_file' AND expire_at > ?`,
        )
        .bind(peerId, senderTag, msgId, holeId, now)
        .run()
    : await db
        .prepare(
          `UPDATE messages
           SET peer_id = ?
           WHERE id = ? AND hole_id = ? AND kind = 'p2p_file' AND expire_at > ?`,
        )
        .bind(peerId, msgId, holeId, now)
        .run();

  return Number(res.meta.changes ?? 0) > 0;
}

export interface BurnOpenedRow {
  id: number;
  content: string;
  meta: string;
  sender_tag: string;
  peer_id: string;
  created_at: number;
}

export async function atomicBurnOpen(
  db: D1Database,
  holeId: string,
  msgId: number,
  now: number,
): Promise<BurnOpenedRow | null> {
  const row = await db
    .prepare(
      `DELETE FROM messages
       WHERE id = ? AND hole_id = ? AND kind = 'burn' AND (expire_at = 0 OR expire_at > ?)
       RETURNING id, content, meta, sender_tag, peer_id, created_at`,
    )
    .bind(msgId, holeId, now)
    .first<BurnOpenedRow>();

  return row ?? null;
}

export { parseMetaJson };

export async function getHoleFileBytes(
  db: D1Database,
  holeId: string,
  now: number,
): Promise<number> {
  const row = await db
    .prepare(
      `SELECT COALESCE(SUM(file_size), 0) AS total
       FROM messages
       WHERE hole_id = ? AND kind = 'file' AND expire_at > ?`,
    )
    .bind(holeId, now)
    .first<{ total: number }>();
  return Number(row?.total ?? 0);
}

export async function getGlobalFileBytes(db: D1Database, now: number): Promise<number> {
  const row = await db
    .prepare(
      `SELECT COALESCE(SUM(file_size), 0) AS total
       FROM messages
       WHERE kind = 'file' AND expire_at > ?`,
    )
    .bind(now)
    .first<{ total: number }>();
  return Number(row?.total ?? 0);
}

export async function getHoleStats(
  db: D1Database,
  holeId: string,
  now: number,
): Promise<HoleStats> {
  const row = await db
    .prepare(
      `SELECT
         COUNT(*) AS cnt,
         COALESCE(SUM(CASE
           WHEN kind = 'file' THEN file_size
           WHEN kind = 'burn' THEN 0
           ELSE LENGTH(CAST(content AS BLOB))
         END), 0) AS bytes
       FROM messages
       WHERE hole_id = ? AND (expire_at = 0 OR expire_at > ?)`,
    )
    .bind(holeId, now)
    .first<{ cnt: number; bytes: number }>();
  return {
    validMessages: Number(row?.cnt ?? 0),
    validBytes: Number(row?.bytes ?? 0),
  };
}

export async function getGlobalStats(
  db: D1Database,
  globalQuotaBytes: number,
  now: number,
): Promise<Stats> {
  const [holesRow, activeRow, msgRow, filesUsedBytes] = await Promise.all([
    db.prepare('SELECT COUNT(*) AS cnt FROM holes').first<{ cnt: number }>(),
    db
      .prepare(
        `SELECT COUNT(DISTINCT h.id) AS cnt
         FROM holes h
         LEFT JOIN messages m ON m.hole_id = h.id AND (m.expire_at = 0 OR m.expire_at > ?)
         WHERE h.last_active_at >= ? OR m.id IS NOT NULL`,
      )
      .bind(now, now - 86400)
      .first<{ cnt: number }>(),
    db
      .prepare('SELECT COUNT(*) AS cnt FROM messages WHERE expire_at = 0 OR expire_at > ?')
      .bind(now)
      .first<{ cnt: number }>(),
    getGlobalFileBytes(db, now),
  ]);

  return {
    holes: Number(holesRow?.cnt ?? 0),
    activeHoles: Number(activeRow?.cnt ?? 0),
    messages: Number(msgRow?.cnt ?? 0),
    filesUsedBytes,
    globalQuotaBytes,
  };
}
