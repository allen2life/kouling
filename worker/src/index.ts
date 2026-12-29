import { AuthConfigError, authorizeHole, extractBearerToken, issueToken, verifyToken } from './auth';
import { cleanupExpiredMessages } from './cleanup';
import {
  BURN_EXPIRE_TIERS,
  CODE_LANGS,
  FILE_EXPIRE_TIERS,
  MAX_BURN_BYTES,
  MAX_BURN_INK_BYTES,
  MAX_BURN_INK_POINTS,
  MAX_BURN_INK_STROKES,
  MAX_GIF_FRAMES,
  MAX_UNREAD_BURN_PER_HOLE,
  STATS_CACHE_TTL_SECONDS,
  TEXT_EXPIRE_TIERS,
  TOKEN_TTL_SECONDS,
  maxTierSeconds,
  tierSeconds,
} from './config';
import {
  atomicBurnOpen,
  bindP2PPeer,
  countUnreadBurnMessages,
  createMessage,
  enterHole,
  extendMessage,
  getGlobalFileBytes,
  getGlobalStats,
  getHoleFileBytes,
  getHoleStats,
  getMessageById,
  listMessages,
  parseMetaJson,
  rowToDto,
} from './db';
import { HoleRoom } from './holeRoom';
import { ImageValidationError, sniffAndValidateImage } from './media';
import type { Env, MessageKind } from './types';
import {
  cleanDisplayName,
  cleanPeerId,
  cleanTag,
  countChars,
  formatMB,
  getRuntimeConfig,
  getUtf8ByteLength,
  hasPlaintextField,
  hasPlaintextFormField,
  isStrictPeerId,
  isValidHash64,
  jsonError,
  jsonResponse,
  normalizeHash64,
  nowUnixSec,
  randomHex,
} from './utils';

export { HoleRoom };

const ALLOWED_HOLE_ID_RE = /^[0-9a-f]{64}$/;

function parseAllowedOrigins(env: Env): string[] {
  return (env.CORS_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function isOriginAllowed(request: Request, env: Env): boolean {
  const origin = request.headers.get('Origin');
  if (!origin) return true;
  try {
    const reqUrl = new URL(request.url);
    const originUrl = new URL(origin);
    if (originUrl.host.toLowerCase() === reqUrl.host.toLowerCase()) {
      return true;
    }
  } catch {
    return false;
  }
  const allowed = parseAllowedOrigins(env);
  return allowed.includes('*') || allowed.includes(origin);
}

function getCorsOriginHeader(request: Request, env: Env): string | null {
  const origin = request.headers.get('Origin');
  if (!origin) return null;
  const allowed = parseAllowedOrigins(env);
  if (allowed.includes('*') || allowed.includes(origin)) {
    return origin;
  }
  return null;
}

function withSecurityHeaders(
  response: Response,
  request: Request,
  env: Env,
  isApi: boolean,
): Response {
  // WebSocket 101 响应不可重新包装 body
  if (response.status === 101) return response;

  const headers = new Headers(response.headers);
  if (!headers.has('X-Content-Type-Options')) {
    headers.set('X-Content-Type-Options', 'nosniff');
  }
  if (!headers.has('X-Frame-Options')) {
    headers.set('X-Frame-Options', 'DENY');
  }
  if (!headers.has('Referrer-Policy')) {
    headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  }
  if (!headers.has('Cross-Origin-Resource-Policy')) {
    headers.set('Cross-Origin-Resource-Policy', 'same-site');
  }
  if (isApi) {
    const corsOrigin = getCorsOriginHeader(request, env);
    if (corsOrigin) {
      headers.set('Access-Control-Allow-Origin', corsOrigin);
      const vary = headers.get('Vary') ?? '';
      if (!vary.toLowerCase().includes('origin')) {
        headers.append('Vary', 'Origin');
      }
    }
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function getRoomStub(env: Env, holeId: string): DurableObjectStub {
  const id = env.HOLE_ROOM.idFromName(holeId);
  return env.HOLE_ROOM.get(id);
}

async function broadcastToRoom(env: Env, holeId: string, event: unknown): Promise<void> {
  try {
    const stub = getRoomStub(env, holeId);
    await stub.fetch('https://room/broadcast', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(event),
    });
  } catch (err) {
    console.error('DO broadcast error:', err);
  }
}

async function checkHoleRate(env: Env, holeId: string, kind: 'msg' | 'upload'): Promise<boolean> {
  const stub = getRoomStub(env, holeId);
  const res = await stub.fetch('https://room/rate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind }),
  });
  const data = (await res.json()) as { ok?: boolean };
  return data.ok !== false;
}

type JsonReadResult =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; error: Response };

async function readJsonObject(request: Request): Promise<JsonReadResult> {
  try {
    const raw = await request.text();
    if (getUtf8ByteLength(raw) > 2 * 1024 * 1024) {
      return { ok: false, error: jsonError('请求格式错误', 400) };
    }
    const parsed: unknown = JSON.parse(raw);
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const obj = parsed as Record<string, unknown>;
      if (hasPlaintextField(obj)) {
        return {
          ok: false,
          error: jsonError('本服务绝不接收明文口令，请仅传输双哈希凭证', 400, 'plaintext_kouling_rejected'),
        };
      }
      return { ok: true, data: obj };
    }
    return { ok: false, error: jsonError('请求格式错误', 400) };
  } catch {
    return { ok: false, error: jsonError('请求格式错误', 400) };
  }
}

async function handleEnter(request: Request, env: Env): Promise<Response> {
  const parsed = await readJsonObject(request);
  if (!parsed.ok) return parsed.error;
  const data = parsed.data;

  const rawRoomHash = data.roomHash;
  const rawRoomToken = data.roomToken;
  if (!isValidHash64(rawRoomHash) || !isValidHash64(rawRoomToken)) {
    return jsonError('树洞哈希凭证格式不正确（需 64 位十六进制）', 400);
  }
  const roomHash = normalizeHash64(rawRoomHash);
  const roomToken = normalizeHash64(rawRoomToken);

  const { hole, matched } = await enterHole(env.DB, roomHash, roomToken, nowUnixSec());
  if (!matched) {
    return jsonError('树洞凭证不匹配', 401);
  }
  const token = await issueToken(env, hole.id);
  return jsonResponse({
    holeId: hole.id,
    token,
    expiresIn: TOKEN_TTL_SECONDS,
  });
}

function validateBurnInkPayload(
  raw: string,
): { ok: true; strokeCount: number; pointCount: number } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: '手写笔迹数据格式错误' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: '手写笔迹数据格式错误' };
  }
  const obj = parsed as { v?: unknown; ar?: unknown; s?: unknown };
  if (obj.v !== 1) {
    return { ok: false, error: '不支持的手写笔迹版本' };
  }
  if (typeof obj.ar !== 'number' || !Number.isFinite(obj.ar) || obj.ar < 0.05 || obj.ar > 20) {
    return { ok: false, error: '手写画布比例不合法' };
  }
  if (!Array.isArray(obj.s) || obj.s.length === 0) {
    return { ok: false, error: '手写内容不能为空' };
  }
  if (obj.s.length > MAX_BURN_INK_STROKES) {
    return { ok: false, error: `手写笔画数超过上限（最多 ${MAX_BURN_INK_STROKES} 笔）` };
  }

  let totalPoints = 0;
  for (const stroke of obj.s) {
    if (!Array.isArray(stroke) || stroke.length !== 2) {
      return { ok: false, error: '手写笔画结构不合法' };
    }
    const [baseWidth, pts] = stroke as [unknown, unknown];
    if (typeof baseWidth !== 'number' || !Number.isFinite(baseWidth) || baseWidth <= 0 || baseWidth > 60) {
      return { ok: false, error: '手写笔宽不合法' };
    }
    if (!Array.isArray(pts) || pts.length < 4 || pts.length % 4 !== 0) {
      return { ok: false, error: '手写轨迹数据不合法' };
    }
    const pointCount = pts.length / 4;
    totalPoints += pointCount;
    if (totalPoints > MAX_BURN_INK_POINTS) {
      return { ok: false, error: `手写点数超过上限（最多 ${MAX_BURN_INK_POINTS} 点）` };
    }

    let x = 0;
    let y = 0;
    for (let i = 0; i < pts.length; i += 4) {
      const a = pts[i];
      const b = pts[i + 1];
      const p = pts[i + 2];
      const dt = pts[i + 3];
      if (
        typeof a !== 'number' || !Number.isInteger(a) ||
        typeof b !== 'number' || !Number.isInteger(b) ||
        typeof p !== 'number' || !Number.isInteger(p) || p < 0 || p > 100 ||
        typeof dt !== 'number' || !Number.isInteger(dt) || dt < 0 || dt > 60000
      ) {
        return { ok: false, error: '手写坐标点不合法' };
      }
      if (i === 0) {
        x = a;
        y = b;
      } else {
        x += a;
        y += b;
      }
      if (x < -50 || x > 1050 || y < -50 || y > 1050) {
        return { ok: false, error: '手写坐标超出范围' };
      }
    }
  }

  return { ok: true, strokeCount: obj.s.length, pointCount: totalPoints };
}

function handleConfig(env: Env): Response {
  const cfg = getRuntimeConfig(env);
  return jsonResponse({
    fileMaxBytes: cfg.fileMaxBytes,
    holeQuotaBytes: cfg.holeQuotaBytes,
    globalQuotaBytes: cfg.globalQuotaBytes,
    memoryReceiveLimit: cfg.memoryReceiveLimit,
    maxTextLen: cfg.maxTextLen,
    maxBurnBytes: MAX_BURN_BYTES,
    maxBurnInkBytes: MAX_BURN_INK_BYTES,
    maxBurnInkStrokes: MAX_BURN_INK_STROKES,
    maxBurnInkPoints: MAX_BURN_INK_POINTS,
    maxUnreadBurn: MAX_UNREAD_BURN_PER_HOLE,
    textExpireTiers: TEXT_EXPIRE_TIERS,
    fileExpireTiers: FILE_EXPIRE_TIERS,
    burnExpireTiers: BURN_EXPIRE_TIERS,
    stunUrls: cfg.stunUrls,
    stunEnabled: false,
  });
}

let statsMemoryCache: { expiresAtMs: number; body: string } | null = null;

async function handleStats(
  request: Request,
  env: Env,
  ctx?: ExecutionContext,
): Promise<Response> {
  const cacheHeaders = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': `public, max-age=${STATS_CACHE_TTL_SECONDS}`,
  };
  const nowMs = Date.now();
  if (statsMemoryCache && statsMemoryCache.expiresAtMs > nowMs) {
    return new Response(statsMemoryCache.body, { status: 200, headers: cacheHeaders });
  }

  const edgeCache = typeof caches !== 'undefined' ? caches.default : null;
  const cacheUrl = new URL('/api/stats', request.url);
  const edgeCacheKey = new Request(cacheUrl.toString(), { method: 'GET' });
  if (edgeCache) {
    try {
      const cached = await edgeCache.match(edgeCacheKey);
      if (cached) {
        const body = await cached.text();
        statsMemoryCache = { expiresAtMs: nowMs + STATS_CACHE_TTL_SECONDS * 1000, body };
        return new Response(body, { status: 200, headers: cacheHeaders });
      }
    } catch {
      // 边缘缓存读取异常时回退到 D1 查询
    }
  }

  const cfg = getRuntimeConfig(env);
  const stats = await getGlobalStats(env.DB, cfg.globalQuotaBytes, nowUnixSec());
  const body = JSON.stringify(stats);
  statsMemoryCache = { expiresAtMs: nowMs + STATS_CACHE_TTL_SECONDS * 1000, body };
  const response = new Response(body, { status: 200, headers: cacheHeaders });

  if (edgeCache) {
    const putPromise = edgeCache.put(edgeCacheKey, response.clone()).catch(() => {
      // 忽略边缘缓存写入失败
    });
    if (ctx) {
      ctx.waitUntil(putPromise);
    }
  }

  return response;
}

async function handleListMessages(
  request: Request,
  env: Env,
  holeId: string,
): Promise<Response> {
  const authErr = await authorizeHole(request, env, holeId);
  if (authErr) return jsonError(authErr.error, authErr.status);

  const url = new URL(request.url);
  const beforeId = Number.parseInt(url.searchParams.get('beforeId') ?? '0', 10) || 0;
  let limit = Number.parseInt(url.searchParams.get('limit') ?? '30', 10);
  if (!Number.isFinite(limit) || limit <= 0) limit = 30;
  limit = Math.max(1, Math.min(100, limit));

  const now = nowUnixSec();
  const [{ messages, hasMore }, stats] = await Promise.all([
    listMessages(env.DB, holeId, beforeId, limit, now),
    getHoleStats(env.DB, holeId, now),
  ]);

  return jsonResponse({ messages, hasMore, stats });
}

async function handleCreateMessage(
  request: Request,
  env: Env,
  holeId: string,
): Promise<Response> {
  const authErr = await authorizeHole(request, env, holeId);
  if (authErr) return jsonError(authErr.error, authErr.status);

  const allowed = await checkHoleRate(env, holeId, 'msg');
  if (!allowed) {
    return jsonError('发送消息太频繁，请稍后再试', 429);
  }

  const parsed = await readJsonObject(request);
  if (!parsed.ok) return parsed.error;
  const data = parsed.data;

  const kind = String(data.kind ?? '') as MessageKind;
  let content = typeof data.content === 'string' ? data.content : '';
  const expireKeyRaw = typeof data.expireKey === 'string' ? data.expireKey : '';
  const senderTag = cleanTag(data.senderTag);
  const peerId = cleanPeerId(data.peerId);
  const rawMeta =
    data.meta && typeof data.meta === 'object' && !Array.isArray(data.meta)
      ? (data.meta as Record<string, unknown>)
      : {};

  const cfg = getRuntimeConfig(env);
  const now = nowUnixSec();
  let expireAt = 0;
  let meta: Record<string, unknown> = {};

  if (kind === 'file') {
    return jsonError('服务器文件请使用文件上传接口 /files', 400);
  }

  if (kind === 'text' || kind === 'code') {
    const sec = tierSeconds(TEXT_EXPIRE_TIERS, expireKeyRaw);
    if (sec === null) return jsonError('不支持的有效期档位', 400);
    const charLen = countChars(content);
    if (!content.trim() || charLen > cfg.maxTextLen) {
      return jsonError('文本长度不符合要求', 400);
    }
    if (kind === 'code') {
      const lang = typeof rawMeta.lang === 'string' && CODE_LANGS.has(rawMeta.lang) ? rawMeta.lang : 'plain';
      meta = { lang };
    }
    expireAt = now + sec;
  } else if (kind === 'p2p_file') {
    const sec = tierSeconds(FILE_EXPIRE_TIERS, expireKeyRaw);
    if (sec === null) return jsonError('不支持的有效期档位', 400);
    const fileId = typeof rawMeta.fileId === 'string' ? rawMeta.fileId : '';
    if (fileId.length !== 36) {
      return jsonError('点对点文件缺少有效的 fileId', 400);
    }
    const size = rawMeta.size;
    if (typeof size !== 'number' || !Number.isFinite(size) || size <= 0 || Math.trunc(size) !== size) {
      return jsonError('点对点文件大小不合法', 400);
    }
    const name = cleanDisplayName(content, 255);
    if (!name) return jsonError('文件名不能为空', 400);
    const mime = typeof rawMeta.mime === 'string' && rawMeta.mime ? rawMeta.mime : 'application/octet-stream';
    content = name;
    meta = { fileId, size, mime };
    expireAt = now + sec;
  } else if (kind === 'burn') {
    const burnKey = expireKeyRaw || 'never';
    const sec = tierSeconds(BURN_EXPIRE_TIERS, burnKey);
    if (sec === null) return jsonError('不支持的阅后即焚有效期档位', 400);
    if (!content.trim()) return jsonError('阅后即焚内容不能为空', 400);
    const isInk = rawMeta.format === 'ink';
    const byteLen = getUtf8ByteLength(content);
    if (isInk) {
      if (byteLen > MAX_BURN_INK_BYTES) {
        return jsonError(`手写密信超过大小上限（${formatMB(MAX_BURN_INK_BYTES)}MB）`, 400);
      }
    } else if (byteLen > MAX_BURN_BYTES) {
      return jsonError(`阅后即焚消息超过长度上限（${Math.floor(MAX_BURN_BYTES / 1024)}KB）`, 400);
    }
    const unreadBurnCount = await countUnreadBurnMessages(env.DB, holeId, now);
    if (unreadBurnCount >= MAX_UNREAD_BURN_PER_HOLE) {
      return jsonError(
        `该树洞未拆封阅后即焚消息已达上限（${MAX_UNREAD_BURN_PER_HOLE}条），请先拆封后再发送`,
        400,
      );
    }
    expireAt = sec === 0 ? 0 : now + sec;
    if (isInk) {
      const checked = validateBurnInkPayload(content);
      if (!checked.ok) return jsonError(checked.error, 400);
      meta = {
        format: 'ink',
        strokeCount: checked.strokeCount,
        pointCount: checked.pointCount,
        neverExpire: expireAt === 0,
      };
    } else {
      meta = { charCount: countChars(content), neverExpire: expireAt === 0 };
    }
  } else {
    return jsonError('不支持的消息类型', 400);
  }

  const row = await createMessage(env.DB, {
    holeId,
    kind,
    content,
    meta,
    senderTag,
    peerId,
    createdAt: now,
    expireAt,
  });

  const dto = rowToDto(row);
  await broadcastToRoom(env, holeId, { type: 'msg.new', message: dto });
  return jsonResponse(dto, 201);
}

async function handleUploadFile(
  request: Request,
  env: Env,
  holeId: string,
): Promise<Response> {
  const authErr = await authorizeHole(request, env, holeId);
  if (authErr) return jsonError(authErr.error, authErr.status);

  const allowed = await checkHoleRate(env, holeId, 'upload');
  if (!allowed) {
    return jsonError('上传太频繁，请稍后再试', 429);
  }

  const cfg = getRuntimeConfig(env);
  const contentLength = Number(request.headers.get('Content-Length') ?? '0');
  if (Number.isFinite(contentLength) && contentLength > cfg.fileMaxBytes + 256 * 1024) {
    return jsonError(
      `图片超过服务器保存上限（${formatMB(cfg.fileMaxBytes)}MB），请使用点对点传输`,
      413,
    );
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return jsonError('上传表单解析失败', 400);
  }

  if (hasPlaintextFormField(formData)) {
    return jsonError('本服务绝不接收明文口令，请仅传输双哈希凭证', 400, 'plaintext_kouling_rejected');
  }

  const expireKey = String(formData.get('expireKey') ?? '') || '2h';
  const expireSec = tierSeconds(FILE_EXPIRE_TIERS, expireKey);
  if (expireSec === null) return jsonError('不支持的有效期档位', 400);

  const entry = formData.get('file');
  if (!entry || typeof entry === 'string') {
    return jsonError('缺少上传文件', 400);
  }
  const file = entry as File;
  if (file.size <= 0) {
    return jsonError('空文件不支持上传', 400);
  }
  if (file.size > cfg.fileMaxBytes) {
    return jsonError(
      `图片超过服务器保存上限（${formatMB(cfg.fileMaxBytes)}MB），请使用点对点传输`,
      413,
    );
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.byteLength > cfg.fileMaxBytes) {
    return jsonError(
      `图片超过服务器保存上限（${formatMB(cfg.fileMaxBytes)}MB），请使用点对点传输`,
      413,
    );
  }

  let imgInfo;
  try {
    imgInfo = sniffAndValidateImage(bytes, MAX_GIF_FRAMES);
  } catch (err) {
    const msg =
      err instanceof ImageValidationError
        ? err.message
        : '仅支持上传图片（JPEG/PNG/GIF/WebP），普通文件请使用浏览器点对点直传';
    return jsonError(msg, 400);
  }

  const now = nowUnixSec();
  const [holeUsed, globalUsed] = await Promise.all([
    getHoleFileBytes(env.DB, holeId, now),
    getGlobalFileBytes(env.DB, now),
  ]);

  if (holeUsed + bytes.byteLength > cfg.holeQuotaBytes) {
    return jsonError(
      `该口令下服务器文件已达容量上限（${formatMB(cfg.holeQuotaBytes)}MB），请使用点对点传输`,
      413,
    );
  }
  if (globalUsed + bytes.byteLength > cfg.globalQuotaBytes) {
    return jsonError('服务器临时文件空间已满，请使用点对点传输', 413);
  }

  const displayName = cleanDisplayName(file.name || 'image', 255) || 'image';
  const diskName = `${randomHex(16)}.${imgInfo.ext}`;
  const r2Key = `uploads/${holeId}/${diskName}`;
  const senderTag = cleanTag(formData.get('senderTag'));
  const peerId = cleanPeerId(formData.get('peerId'));
  const meta = {
    size: bytes.byteLength,
    mime: imgInfo.mime,
    ext: imgInfo.ext,
    isImage: true,
    w: imgInfo.w,
    h: imgInfo.h,
  };

  await env.UPLOADS.put(r2Key, bytes, {
    httpMetadata: {
      contentType: imgInfo.mime,
    },
  });

  try {
    const row = await createMessage(env.DB, {
      holeId,
      kind: 'file',
      content: displayName,
      meta,
      filePath: r2Key,
      fileSize: bytes.byteLength,
      senderTag,
      peerId,
      createdAt: now,
      expireAt: now + expireSec,
    });
    const dto = rowToDto(row);
    await broadcastToRoom(env, holeId, { type: 'msg.new', message: dto });
    return jsonResponse(dto, 201);
  } catch (err) {
    await env.UPLOADS.delete(r2Key).catch(() => {});
    throw err;
  }
}

async function handleDownloadFile(
  request: Request,
  env: Env,
  holeId: string,
  rawMsgId: string,
): Promise<Response> {
  const authErr = await authorizeHole(request, env, holeId);
  if (authErr) return jsonError(authErr.error, authErr.status);

  const msgId = Number.parseInt(rawMsgId, 10);
  if (!Number.isFinite(msgId) || msgId <= 0) {
    return jsonError('文件不存在或已过期', 404);
  }

  const msg = await getMessageById(env.DB, holeId, msgId);
  const now = nowUnixSec();
  if (!msg || msg.kind !== 'file' || msg.expire_at <= now || !msg.file_path) {
    return jsonError('文件不存在或已过期', 404);
  }

  const obj = await env.UPLOADS.get(msg.file_path);
  if (!obj) {
    return jsonError('文件不存在或已过期', 404);
  }

  let meta: { mime?: string; isImage?: boolean } = {};
  try {
    meta = JSON.parse(msg.meta || '{}') as { mime?: string; isImage?: boolean };
  } catch {
    meta = {};
  }

  const headers = new Headers();
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('Content-Security-Policy', "default-src 'none'; sandbox");
  headers.set('Cache-Control', 'private, max-age=60');

  const allowedMimes = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
  if (meta.isImage && meta.mime && allowedMimes.has(meta.mime)) {
    headers.set('Content-Type', meta.mime);
    headers.set('Content-Disposition', 'inline');
  } else {
    const safeName = (cleanDisplayName(msg.content, 255) || 'download').replace(/[\r\n"]/g, '');
    headers.set('Content-Type', 'application/octet-stream');
    headers.set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(safeName)}`);
  }
  headers.set('Content-Length', String(obj.size));

  return new Response(request.method === 'HEAD' ? null : obj.body, {
    status: 200,
    headers,
  });
}

async function handleExtend(
  request: Request,
  env: Env,
  holeId: string,
  rawMsgId: string,
): Promise<Response> {
  const authErr = await authorizeHole(request, env, holeId);
  if (authErr) return jsonError(authErr.error, authErr.status);

  const msgId = Number.parseInt(rawMsgId, 10);
  if (!Number.isFinite(msgId) || msgId <= 0) {
    return jsonError('消息不存在或已过期', 404);
  }

  const msg = await getMessageById(env.DB, holeId, msgId);
  if (!msg) return jsonError('消息不存在或已过期', 404);
  if (msg.kind === 'burn') {
    return jsonError('阅后即焚消息不支持延长有效期', 400);
  }

  const parsed = await readJsonObject(request);
  if (!parsed.ok) return parsed.error;
  const data = parsed.data;
  const expireKey = typeof data.expireKey === 'string' ? data.expireKey : '';
  const tiers = msg.kind === 'file' || msg.kind === 'p2p_file' ? FILE_EXPIRE_TIERS : TEXT_EXPIRE_TIERS;
  const seconds = tierSeconds(tiers, expireKey);
  if (seconds === null) return jsonError('不支持的有效期档位', 400);

  const now = nowUnixSec();
  const maxExpireAt = now + maxTierSeconds(tiers);
  const newExpireAt = await extendMessage(env.DB, holeId, msgId, seconds, maxExpireAt, now);
  if (newExpireAt === null) {
    return jsonError('消息不存在或已过期', 404);
  }

  await broadcastToRoom(env, holeId, { type: 'msg.update', id: msgId, expireAt: newExpireAt });
  return jsonResponse({ id: msgId, expireAt: newExpireAt });
}

async function handleP2PBind(
  request: Request,
  env: Env,
  holeId: string,
  rawMsgId: string,
): Promise<Response> {
  const authErr = await authorizeHole(request, env, holeId);
  if (authErr) return jsonError(authErr.error, authErr.status);

  const msgId = Number.parseInt(rawMsgId, 10);
  if (!Number.isFinite(msgId) || msgId <= 0) {
    return jsonError('消息不存在或已过期', 404);
  }

  const parsed = await readJsonObject(request);
  if (!parsed.ok) return parsed.error;
  const data = parsed.data;
  const peerId = cleanPeerId(data.peerId);
  if (!peerId || !isStrictPeerId(peerId)) {
    return jsonError('peerId 格式不正确', 400);
  }
  const senderTag =
    typeof data.senderTag === 'string' && data.senderTag.trim() ? cleanTag(data.senderTag) : '';

  const ok = await bindP2PPeer(env.DB, holeId, msgId, peerId, senderTag, nowUnixSec());
  if (!ok) return jsonError('消息不存在或已过期', 404);

  const updatePayload: { id: number; peerId: string; senderTag?: string } = senderTag
    ? { id: msgId, peerId, senderTag }
    : { id: msgId, peerId };
  await broadcastToRoom(env, holeId, { type: 'msg.update', ...updatePayload });
  return jsonResponse(updatePayload);
}

async function handleBurnOpen(
  request: Request,
  env: Env,
  holeId: string,
  rawMsgId: string,
): Promise<Response> {
  const authErr = await authorizeHole(request, env, holeId);
  if (authErr) return jsonError(authErr.error, authErr.status);

  const msgId = Number.parseInt(rawMsgId, 10);
  if (!Number.isFinite(msgId) || msgId <= 0) {
    return jsonError('该消息已被拆封焚毁或已过期', 404);
  }

  let burnedBy = cleanTag(undefined);
  const rawBody = await request.text().catch(() => '');
  if (rawBody.trim()) {
    try {
      const parsed = JSON.parse(rawBody) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const obj = parsed as Record<string, unknown>;
        if (hasPlaintextField(obj)) {
          return jsonError('本服务绝不接收明文口令，请仅传输双哈希凭证', 400, 'plaintext_kouling_rejected');
        }
        burnedBy = cleanTag(obj.senderTag);
      }
    } catch {
      // 忽略空或非 JSON 请求体，沿用默认标签
    }
  }
  const now = nowUnixSec();

  const opened = await atomicBurnOpen(env.DB, holeId, msgId, now);
  if (!opened) {
    return jsonError('该消息已被拆封焚毁或已过期', 404);
  }

  await broadcastToRoom(env, holeId, {
    type: 'msg.burned',
    id: Number(opened.id),
    burnedBy,
    burnedAt: now,
  });

  return jsonResponse({
    id: Number(opened.id),
    content: opened.content,
    meta: parseMetaJson(opened.meta),
    senderTag: opened.sender_tag,
    peerId: opened.peer_id,
    createdAt: Number(opened.created_at),
  });
}

async function handleWsTicket(request: Request, env: Env): Promise<Response> {
  const token = extractBearerToken(request);
  const holeId = await verifyToken(env, token);
  if (!holeId) {
    return jsonError('请先输入口令验证', 401);
  }
  const stub = getRoomStub(env, holeId);
  return stub.fetch('https://room/ticket', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ holeId }),
  });
}

async function handleWsUpgrade(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const ticket = url.searchParams.get('ticket') ?? '';
  const dotIdx = ticket.indexOf('.');
  const holeId = dotIdx > 0 ? ticket.slice(0, dotIdx) : '';
  if (!holeId || !ALLOWED_HOLE_ID_RE.test(holeId)) {
    return jsonError('连接凭证无效或已过期', 401);
  }
  const stub = getRoomStub(env, holeId);
  const forwardUrl = new URL(`https://room/ws${url.search}`);
  return stub.fetch(forwardUrl.toString(), request);
}

async function routeApi(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const { pathname } = url;
  const method = request.method;

  if (!isOriginAllowed(request, env)) {
    return jsonError('不允许跨源访问', 403);
  }

  if (method === 'OPTIONS') {
    const headers = new Headers();
    const corsOrigin = getCorsOriginHeader(request, env);
    if (corsOrigin) {
      headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      headers.set('Access-Control-Max-Age', '86400');
    }
    return new Response(null, { status: 204, headers });
  }

  if (pathname === '/api/health' && (method === 'GET' || method === 'HEAD')) {
    const body = method === 'HEAD' ? null : JSON.stringify({ status: 'ok', service: 'kouling' });
    return new Response(body, {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    });
  }
  if (pathname === '/api/enter' && method === 'POST') {
    return handleEnter(request, env);
  }
  if (pathname === '/api/config' && method === 'GET') {
    return handleConfig(env);
  }
  if (pathname === '/api/stats' && method === 'GET') {
    return handleStats(request, env, ctx);
  }
  if (pathname === '/api/ws-ticket' && method === 'POST') {
    return handleWsTicket(request, env);
  }

  function safeDecodeHoleId(raw: string): string | null {
    try {
      return normalizeHash64(decodeURIComponent(raw));
    } catch {
      return null;
    }
  }

  let m = pathname.match(/^\/api\/holes\/([^/]+)\/messages$/);
  if (m) {
    const holeId = safeDecodeHoleId(m[1]);
    if (!holeId) return jsonError('无效的树洞ID', 400);
    if (method === 'GET') return handleListMessages(request, env, holeId);
    if (method === 'POST') return handleCreateMessage(request, env, holeId);
  }

  m = pathname.match(/^\/api\/holes\/([^/]+)\/files$/);
  if (m && method === 'POST') {
    const holeId = safeDecodeHoleId(m[1]);
    if (!holeId) return jsonError('无效的树洞ID', 400);
    return handleUploadFile(request, env, holeId);
  }

  m = pathname.match(/^\/api\/holes\/([^/]+)\/files\/([^/]+)$/);
  if (m && (method === 'GET' || method === 'HEAD')) {
    const holeId = safeDecodeHoleId(m[1]);
    if (!holeId) return jsonError('无效的树洞ID', 400);
    return handleDownloadFile(request, env, holeId, m[2]);
  }

  m = pathname.match(/^\/api\/holes\/([^/]+)\/messages\/([^/]+)\/extend$/);
  if (m && method === 'POST') {
    const holeId = safeDecodeHoleId(m[1]);
    if (!holeId) return jsonError('无效的树洞ID', 400);
    return handleExtend(request, env, holeId, m[2]);
  }

  m = pathname.match(/^\/api\/holes\/([^/]+)\/messages\/([^/]+)\/p2p-bind$/);
  if (m && method === 'POST') {
    const holeId = safeDecodeHoleId(m[1]);
    if (!holeId) return jsonError('无效的树洞ID', 400);
    return handleP2PBind(request, env, holeId, m[2]);
  }

  m = pathname.match(/^\/api\/holes\/([^/]+)\/messages\/([^/]+)\/burn-open$/);
  if (m && method === 'POST') {
    const holeId = safeDecodeHoleId(m[1]);
    if (!holeId) return jsonError('无效的树洞ID', 400);
    return handleBurnOpen(request, env, holeId, m[2]);
  }

  return jsonError('接口不存在', 404);
}

const worker: ExportedHandler<Env> = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const isApi = url.pathname.startsWith('/api/');
    const isWs = url.pathname === '/ws';

    try {
      if (isWs) {
        if (!isOriginAllowed(request, env)) {
          return withSecurityHeaders(jsonError('不允许跨源连接', 403), request, env, false);
        }
        const res = await handleWsUpgrade(request, env);
        return withSecurityHeaders(res, request, env, false);
      }

      if (isApi) {
        const res = await routeApi(request, env, ctx);
        return withSecurityHeaders(res, request, env, true);
      }

      if (env.ASSETS) {
        const res = await env.ASSETS.fetch(request);
        return withSecurityHeaders(res, request, env, false);
      }

      return withSecurityHeaders(new Response('Not Found', { status: 404 }), request, env, false);
    } catch (err) {
      if (err instanceof AuthConfigError) {
        console.error(err.message);
        return withSecurityHeaders(jsonError(err.message, 500), request, env, isApi);
      }
      console.error('Worker unhandled error:', err);
      const res = isApi
        ? jsonError('服务器内部错误', 500)
        : new Response('Internal Server Error', { status: 500 });
      return withSecurityHeaders(res, request, env, isApi);
    }
  },

  async scheduled(
    _controller: ScheduledController,
    env: Env,
    _ctx: ExecutionContext,
  ): Promise<void> {
    const summary = await cleanupExpiredMessages(env);
    console.log('Cron cleanup completed:', JSON.stringify(summary));
  },
};

export default worker;
