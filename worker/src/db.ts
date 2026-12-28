import { MAX_EXPIRATION_SECONDS } from './config';
import { HoleRow, MessageRow, SortType } from './types';
import { generateId, getUnixStamp } from './utils';

const SORT_ORDER_MAP: Record<SortType, string> = {
  created_desc: 'created_at DESC, rowid DESC',
  created_asc: 'created_at ASC, rowid ASC',
  expire_desc: 'expire_at DESC, rowid DESC',
  expire_asc: 'expire_at ASC, rowid ASC',
};

export function isValidSortType(value: string): value is SortType {
  return value in SORT_ORDER_MAP;
}

export async function createHole(db: D1Database, name: string, pwd: string): Promise<HoleRow> {
  const holeId = generateId();
  const createdAt = getUnixStamp();

  await db
    .prepare('INSERT INTO holes (id, name, pwd, created_at) VALUES (?, ?, ?, ?)')
    .bind(holeId, name, pwd, createdAt)
    .run();

  return {
    id: holeId,
    name,
    pwd,
    total_messages: 0,
    total_bytes: 0,
    valid_messages: 0,
    valid_bytes: 0,
    created_at: createdAt,
    updated_at: 0,
  };
}

export async function getHoleByPwd(db: D1Database, pwd: string): Promise<HoleRow | null> {
  const row = await db
    .prepare('SELECT * FROM holes WHERE pwd = ?')
    .bind(pwd)
    .first<HoleRow>();
  return row ?? null;
}

export async function getHoleById(db: D1Database, holeId: string): Promise<HoleRow | null> {
  const row = await db
    .prepare('SELECT * FROM holes WHERE id = ?')
    .bind(holeId)
    .first<HoleRow>();
  return row ?? null;
}

export async function getActiveMessageCount(db: D1Database, holeId: string): Promise<number> {
  const now = getUnixStamp();
  const row = await db
    .prepare('SELECT COUNT(*) AS cnt FROM messages WHERE hole_id = ? AND expire_at > ?')
    .bind(holeId, now)
    .first<{ cnt: number }>();
  return row ? Number(row.cnt) : 0;
}

export async function createMessageWithStats(
  db: D1Database,
  params: {
    holeId: string;
    content: string;
    msgType: 'text' | 'code' | 'image' | 'file';
    expireIn: number;
    filePath: string | null;
    fileSize: number;
    statsBytes: number;
  }
): Promise<MessageRow> {
  const messageId = generateId();
  const createdAt = getUnixStamp();
  const expireAt = createdAt + params.expireIn;

  const insertMessage = db
    .prepare(
      `INSERT INTO messages (id, hole_id, content, type, file_path, file_size, created_at, expire_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      messageId,
      params.holeId,
      params.content,
      params.msgType,
      params.filePath,
      params.fileSize,
      createdAt,
      expireAt
    );

  const updateHoleStats = db
    .prepare(
      `UPDATE holes
       SET total_messages = total_messages + 1,
           total_bytes = total_bytes + ?,
           valid_messages = valid_messages + 1,
           valid_bytes = valid_bytes + ?,
           updated_at = ?
       WHERE id = ?`
    )
    .bind(params.statsBytes, params.statsBytes, createdAt, params.holeId);

  await db.batch([insertMessage, updateHoleStats]);

  return {
    id: messageId,
    hole_id: params.holeId,
    content: params.content,
    type: params.msgType,
    file_path: params.filePath,
    created_at: createdAt,
    expire_at: expireAt,
  };
}

export async function getActiveMessageByFilePath(
  db: D1Database,
  filePath: string
): Promise<Pick<MessageRow, 'id' | 'hole_id' | 'content' | 'type' | 'file_path' | 'expire_at'> | null> {
  const now = getUnixStamp();
  const row = await db
    .prepare(
      `SELECT id, hole_id, content, type, file_path, expire_at
       FROM messages
       WHERE file_path = ? AND expire_at > ?
       LIMIT 1`
    )
    .bind(filePath, now)
    .first<Pick<MessageRow, 'id' | 'hole_id' | 'content' | 'type' | 'file_path' | 'expire_at'>>();
  return row ?? null;
}

export class ExpirationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExpirationError';
  }
}

export async function updateMessageExpiration(
  db: D1Database,
  holeId: string,
  messageId: string,
  expireInSeconds: number,
  maxLifetime: number = MAX_EXPIRATION_SECONDS
): Promise<number | null> {
  const row = await db
    .prepare('SELECT created_at, expire_at FROM messages WHERE hole_id = ? AND id = ?')
    .bind(holeId, messageId)
    .first<{ created_at: number; expire_at: number }>();

  if (!row) {
    return null;
  }

  const now = getUnixStamp();
  const createdAt = Number(row.created_at);
  const currentExpireAt = Number(row.expire_at);
  const maxExpireAt = createdAt + maxLifetime;

  if (currentExpireAt <= now) {
    throw new ExpirationError('消息已过期，无法续期');
  }
  if (currentExpireAt >= maxExpireAt || now >= maxExpireAt) {
    const days = Math.max(1, Math.floor(maxLifetime / 86400));
    throw new ExpirationError(`已达最长有效期上限（${days}天）`);
  }

  const updateResult = await db
    .prepare(
      `UPDATE messages
       SET expire_at = MIN(created_at + ?, MAX(expire_at, ?) + ?)
       WHERE hole_id = ? AND id = ? AND expire_at > ?`
    )
    .bind(maxLifetime, now, expireInSeconds, holeId, messageId, now)
    .run();

  if (!updateResult.meta || updateResult.meta.changes === 0) {
    return null;
  }

  const updated = await db
    .prepare('SELECT expire_at FROM messages WHERE hole_id = ? AND id = ?')
    .bind(holeId, messageId)
    .first<{ expire_at: number }>();

  return updated ? Number(updated.expire_at) : null;
}

export async function getMessages(
  db: D1Database,
  holeId: string,
  sortBy: SortType = 'created_desc',
  options: {
    lastId?: string | null;
    beforeId?: string | null;
    limit?: number;
  } = {}
): Promise<{ messages: MessageRow[]; hasMore: boolean }> {
  const orderClause = SORT_ORDER_MAP[sortBy] ?? SORT_ORDER_MAP.created_desc;
  const sortCol = sortBy === 'expire_asc' || sortBy === 'expire_desc' ? 'expire_at' : 'created_at';
  const limit = options.limit ?? 50;
  const now = getUnixStamp();

  let query =
    'SELECT id, hole_id, content, type, file_path, created_at, expire_at FROM messages WHERE hole_id = ? AND expire_at > ?';
  const params: (string | number)[] = [holeId, now];

  if (options.lastId) {
    const anchor = await db
      .prepare(`SELECT ${sortCol} AS sort_val, rowid FROM messages WHERE hole_id = ? AND id = ?`)
      .bind(holeId, options.lastId)
      .first<{ sort_val: number; rowid: number }>();
    if (!anchor) {
      return { messages: [], hasMore: false };
    }
    const anchorVal = Number(anchor.sort_val);
    const anchorRowid = Number(anchor.rowid);
    query += ` AND (${sortCol} > ? OR (${sortCol} = ? AND rowid > ?))`;
    params.push(anchorVal, anchorVal, anchorRowid);
  } else if (options.beforeId) {
    const anchor = await db
      .prepare(`SELECT ${sortCol} AS sort_val, rowid FROM messages WHERE hole_id = ? AND id = ?`)
      .bind(holeId, options.beforeId)
      .first<{ sort_val: number; rowid: number }>();
    if (!anchor) {
      return { messages: [], hasMore: false };
    }
    const anchorVal = Number(anchor.sort_val);
    const anchorRowid = Number(anchor.rowid);
    query += ` AND (${sortCol} < ? OR (${sortCol} = ? AND rowid < ?))`;
    params.push(anchorVal, anchorVal, anchorRowid);
  }

  query += ` ORDER BY ${orderClause} LIMIT ?`;
  params.push(limit + 1);

  const result = await db.prepare(query).bind(...params).all<MessageRow>();
  const rows = result.results ?? [];
  const hasMore = rows.length > limit;
  return {
    messages: rows.slice(0, limit),
    hasMore,
  };
}
