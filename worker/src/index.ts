import {
  ALLOWED_FILE_EXTENSIONS,
  ALLOWED_IMAGE_EXTENSIONS,
  CODE_DISK_TXT_EXTENSIONS,
  IMAGE_MIME_BY_EXT,
  MAX_CONTENT_LENGTH,
  MAX_EXPIRATION_SECONDS,
  MAX_FILE_LENGTH,
  MAX_GIF_FRAMES,
  MAX_HOLE_STORAGE,
  MAX_IMAGE_LENGTH,
  MAX_MESSAGES_PER_HOLE,
  MAX_MSGTEXT_LENGTH,
} from './config';
import { cleanupExpiredMessages } from './cleanup';
import {
  createHole,
  createMessageWithStats,
  ExpirationError,
  getActiveMessageByFilePath,
  getActiveMessageCount,
  getHoleById,
  getHoleByPwd,
  getMessages,
  isValidSortType,
  updateMessageExpiration,
} from './db';
import { ImageValidationError, validateImageBytes } from './media';
import { Env, HoleRow } from './types';
import {
  buildAttachmentDisposition,
  calExpireIn,
  extractExtension,
  generateId,
  generatePwd,
  getUtf8ByteLength,
  isSafePathSegment,
  isValidPwd,
  normalizeUploadRelPath,
  parseIntStrict,
  sanitizeDisplayFilename,
} from './utils';

function parseAllowedOrigins(env: Env): string[] {
  const raw = env.CORS_ORIGINS ?? '';
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function getCorsOrigin(request: Request, env: Env): string | null {
  const origin = request.headers.get('Origin');
  if (!origin) {
    return null;
  }
  const allowed = parseAllowedOrigins(env);
  if (allowed.includes('*')) {
    return origin;
  }
  if (allowed.includes(origin)) {
    return origin;
  }
  return null;
}

function withSecurityAndCors(
  response: Response,
  request: Request,
  env: Env,
  isApi: boolean
): Response {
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
    const allowedOrigin = getCorsOrigin(request, env);
    if (allowedOrigin) {
      headers.set('Access-Control-Allow-Origin', allowedOrigin);
      const existingVary = headers.get('Vary') ?? '';
      if (!existingVary.toLowerCase().includes('origin')) {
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

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
    },
  });
}

async function readJsonObject(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = await request.json();
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

function safeDecodeSegment(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

async function validateHole(
  db: D1Database,
  rawHoleId: string
): Promise<{ hole: HoleRow } | { error: Response }> {
  const holeId = safeDecodeSegment(rawHoleId);
  if (!holeId || !isSafePathSegment(holeId)) {
    return { error: jsonResponse({ error: '无效的树洞ID' }, 400) };
  }
  const hole = await getHoleById(db, holeId);
  if (!hole) {
    return { error: jsonResponse({ error: '树洞不存在' }, 404) };
  }
  return { hole };
}

async function checkHoleQuota(
  db: D1Database,
  hole: HoleRow,
  addedBytes: number
): Promise<Response | null> {
  const activeCount = await getActiveMessageCount(db, hole.id);
  if (activeCount >= MAX_MESSAGES_PER_HOLE) {
    return jsonResponse(
      { error: `该树洞有效消息数量已达上限(${MAX_MESSAGES_PER_HOLE}条)` },
      400
    );
  }
  // 当树洞已无未过期消息时，避免历史未清理统计值造成永久锁死
  const effectiveBytes = activeCount === 0 ? 0 : Number(hole.valid_bytes || 0);
  if (effectiveBytes + addedBytes > MAX_HOLE_STORAGE) {
    return jsonResponse(
      { error: `该树洞存储空间已达上限(${Math.floor(MAX_HOLE_STORAGE / (1024 * 1024))}MB)` },
      413
    );
  }
  return null;
}

function isUniqueConstraintError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes('UNIQUE constraint failed') || msg.includes('SQLITE_CONSTRAINT');
}

async function handleCreateHole(request: Request, env: Env): Promise<Response> {
  const data = await readJsonObject(request);
  if (!data) {
    return jsonResponse({ error: '请求体必须是合法的JSON' }, 400);
  }

  const name = String(data.name ?? '').trim();
  let pwd = String(data.pwd ?? '').trim();

  if (!name) {
    return jsonResponse({ error: '树洞名称不能为空' }, 400);
  }
  if (name.length > 20) {
    return jsonResponse({ error: '树洞名称不能超过20个字符' }, 400);
  }

  if (!pwd) {
    for (let i = 0; i < 5; i++) {
      const candidate = generatePwd();
      const existing = await getHoleByPwd(env.DB, candidate);
      if (!existing) {
        pwd = candidate;
        break;
      }
    }
    if (!pwd) {
      return jsonResponse({ error: '生成口令失败，请重试' }, 500);
    }
  } else if (!isValidPwd(pwd)) {
    return jsonResponse({ error: '口令格式不正确' }, 400);
  }

  if (await getHoleByPwd(env.DB, pwd)) {
    return jsonResponse({ error: '口令已被使用' }, 400);
  }

  try {
    const hole = await createHole(env.DB, name, pwd);
    return jsonResponse({ hole_id: hole.id, pwd });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      return jsonResponse({ error: '口令已被使用' }, 400);
    }
    throw err;
  }
}

async function handleVerifyHole(request: Request, env: Env): Promise<Response> {
  const data = await readJsonObject(request);
  if (!data) {
    return jsonResponse({ error: '请求体必须是合法的JSON' }, 400);
  }

  const pwd = String(data.pwd ?? '').trim();
  if (!pwd) {
    return jsonResponse({ error: '口令不能为空' }, 400);
  }
  if (!isValidPwd(pwd)) {
    return jsonResponse({ error: '口令格式不正确' }, 400);
  }

  const hole = await getHoleByPwd(env.DB, pwd);
  if (!hole) {
    return jsonResponse({ error: '口令无效' }, 404);
  }

  return jsonResponse(hole);
}

async function handleGetHole(rawHoleId: string, env: Env): Promise<Response> {
  const validated = await validateHole(env.DB, rawHoleId);
  if ('error' in validated) {
    return validated.error;
  }
  return jsonResponse(validated.hole);
}

async function handleGetMessages(
  request: Request,
  rawHoleId: string,
  env: Env
): Promise<Response> {
  const validated = await validateHole(env.DB, rawHoleId);
  if ('error' in validated) {
    return validated.error;
  }

  const url = new URL(request.url);
  const sortParam = url.searchParams.get('sort') ?? 'created_desc';
  if (!isValidSortType(sortParam)) {
    return jsonResponse({ error: '无效的排序参数' }, 400);
  }

  const lastId = url.searchParams.get('lastId') || null;
  const beforeId = url.searchParams.get('beforeId') || null;
  const rawLimit = url.searchParams.get('limit');
  const limit = rawLimit === null ? 50 : parseIntStrict(rawLimit);
  if (limit === null || limit < 1 || limit > 100) {
    return jsonResponse({ error: '无效的limit参数' }, 400);
  }

  const { messages, hasMore } = await getMessages(env.DB, validated.hole.id, sortParam, {
    lastId,
    beforeId,
    limit,
  });

  return jsonResponse({
    messages,
    has_more: hasMore,
  });
}

async function handleCreateMessage(
  request: Request,
  rawHoleId: string,
  env: Env
): Promise<Response> {
  const validated = await validateHole(env.DB, rawHoleId);
  if ('error' in validated) {
    return validated.error;
  }

  const data = await readJsonObject(request);
  if (!data) {
    return jsonResponse({ error: '请求体必须是合法的JSON' }, 400);
  }

  const content = String(data.content ?? '').trim();
  const msgType = String(data.type || 'text');
  if (msgType !== 'text' && msgType !== 'code') {
    return jsonResponse({ error: '不支持的消息类型' }, 400);
  }

  const expireTier = parseIntStrict(data.expire_in === undefined ? 1 : data.expire_in);
  if (expireTier === null || expireTier < 1 || expireTier > 6) {
    return jsonResponse({ error: '无效的过期时间档位' }, 400);
  }
  const expireIn = calExpireIn(expireTier);

  if (!content) {
    return jsonResponse({ error: '消息内容不能为空' }, 400);
  }

  const contentBytes = getUtf8ByteLength(content);
  if (contentBytes > MAX_MSGTEXT_LENGTH) {
    return jsonResponse(
      { error: `消息长度超过限制(${Math.floor(MAX_MSGTEXT_LENGTH / 1024)}KB)` },
      413
    );
  }

  const quotaErr = await checkHoleQuota(env.DB, validated.hole, contentBytes);
  if (quotaErr) {
    return quotaErr;
  }

  const message = await createMessageWithStats(env.DB, {
    holeId: validated.hole.id,
    content,
    msgType,
    expireIn,
    filePath: null,
    fileSize: 0,
    statsBytes: contentBytes,
  });

  return jsonResponse({ message_id: message.id });
}

async function handleUpdateExpiration(
  request: Request,
  rawHoleId: string,
  rawMessageId: string,
  env: Env
): Promise<Response> {
  const validated = await validateHole(env.DB, rawHoleId);
  if ('error' in validated) {
    return validated.error;
  }

  const messageId = safeDecodeSegment(rawMessageId);
  if (!messageId) {
    return jsonResponse({ error: '消息不存在' }, 404);
  }

  const data = await readJsonObject(request);
  if (!data) {
    return jsonResponse({ error: '请求体必须是合法的JSON' }, 400);
  }

  const expireTier = parseIntStrict(data.expire_in === undefined ? 1 : data.expire_in);
  if (expireTier === null || expireTier < 1 || expireTier > 6) {
    return jsonResponse({ error: '无效的过期时间' }, 400);
  }
  const expireSeconds = calExpireIn(expireTier);

  try {
    const newExpireAt = await updateMessageExpiration(
      env.DB,
      validated.hole.id,
      messageId,
      expireSeconds,
      MAX_EXPIRATION_SECONDS
    );
    if (newExpireAt === null) {
      return jsonResponse({ error: '消息不存在' }, 404);
    }
    return jsonResponse({ success: true, expire_at: newExpireAt });
  } catch (err) {
    if (err instanceof ExpirationError) {
      return jsonResponse({ error: err.message }, 400);
    }
    throw err;
  }
}

async function handleUploadImage(
  request: Request,
  rawHoleId: string,
  env: Env
): Promise<Response> {
  const validated = await validateHole(env.DB, rawHoleId);
  if ('error' in validated) {
    return validated.error;
  }

  const contentLengthHeader = request.headers.get('Content-Length');
  if (contentLengthHeader) {
    const contentLength = Number(contentLengthHeader);
    if (Number.isFinite(contentLength) && contentLength > MAX_CONTENT_LENGTH) {
      return jsonResponse(
        { error: `文件大小超过限制(${Math.floor(MAX_IMAGE_LENGTH / (1024 * 1024))}MB)` },
        413
      );
    }
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return jsonResponse({ error: '没有上传文件' }, 400);
  }

  const entry = formData.get('image');
  if (!entry || typeof entry === 'string') {
    return jsonResponse({ error: '没有上传文件' }, 400);
  }

  const file = entry as File;
  if (!file.name) {
    return jsonResponse({ error: '文件名不能为空' }, 400);
  }

  const ext = extractExtension(file.name);
  if (!ext || !ALLOWED_IMAGE_EXTENSIONS.has(ext)) {
    return jsonResponse({ error: '不支持的文件类型' }, 400);
  }

  if (file.size > MAX_IMAGE_LENGTH) {
    return jsonResponse(
      { error: `文件大小超过限制(${Math.floor(MAX_IMAGE_LENGTH / (1024 * 1024))}MB)` },
      413
    );
  }

  const rawBytes = new Uint8Array(await file.arrayBuffer());
  if (rawBytes.byteLength > MAX_IMAGE_LENGTH) {
    return jsonResponse(
      { error: `文件大小超过限制(${Math.floor(MAX_IMAGE_LENGTH / (1024 * 1024))}MB)` },
      413
    );
  }

  try {
    validateImageBytes(rawBytes, ext, MAX_GIF_FRAMES);
  } catch (err) {
    const errMsg =
      err instanceof ImageValidationError ? err.message : '无效或损坏的图片文件';
    return jsonResponse({ error: errMsg }, 400);
  }

  const fileSize = rawBytes.byteLength;
  const quotaErr = await checkHoleQuota(env.DB, validated.hole, fileSize);
  if (quotaErr) {
    return quotaErr;
  }

  const filename = `${generateId()}.${ext}`;
  const r2Key = `images/${validated.hole.id}/${filename}`;
  const filePath = `/uploads/${r2Key}`;

  await env.UPLOADS.put(r2Key, rawBytes, {
    httpMetadata: {
      contentType: IMAGE_MIME_BY_EXT[ext] ?? 'application/octet-stream',
    },
  });

  try {
    const message = await createMessageWithStats(env.DB, {
      holeId: validated.hole.id,
      content: filename,
      msgType: 'image',
      expireIn: 7200,
      filePath,
      fileSize,
      statsBytes: fileSize,
    });
    return jsonResponse({
      message_id: message.id,
      file_path: message.file_path,
    });
  } catch (err) {
    await env.UPLOADS.delete(r2Key).catch(() => {});
    throw err;
  }
}

async function handleUploadFile(
  request: Request,
  rawHoleId: string,
  env: Env
): Promise<Response> {
  const validated = await validateHole(env.DB, rawHoleId);
  if ('error' in validated) {
    return validated.error;
  }

  const contentLengthHeader = request.headers.get('Content-Length');
  if (contentLengthHeader) {
    const contentLength = Number(contentLengthHeader);
    if (Number.isFinite(contentLength) && contentLength > MAX_CONTENT_LENGTH) {
      return jsonResponse(
        { error: `文件大小超过限制(${Math.floor(MAX_FILE_LENGTH / (1024 * 1024))}MB)` },
        413
      );
    }
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return jsonResponse({ error: '没有文件' }, 400);
  }

  const entry = formData.get('file');
  if (!entry || typeof entry === 'string') {
    return jsonResponse({ error: '没有文件' }, 400);
  }

  const file = entry as File;
  if (!file.name) {
    return jsonResponse({ error: '没有选择文件' }, 400);
  }

  const ext = extractExtension(file.name);
  if (!ext || !ALLOWED_FILE_EXTENSIONS.has(ext)) {
    return jsonResponse({ error: '不支持的文件格式' }, 400);
  }

  if (file.size > MAX_FILE_LENGTH) {
    return jsonResponse(
      { error: `文件大小超过限制(${Math.floor(MAX_FILE_LENGTH / (1024 * 1024))}MB)` },
      413
    );
  }

  const rawBytes = new Uint8Array(await file.arrayBuffer());
  const fileSize = rawBytes.byteLength;
  if (fileSize > MAX_FILE_LENGTH) {
    return jsonResponse(
      { error: `文件大小超过限制(${Math.floor(MAX_FILE_LENGTH / (1024 * 1024))}MB)` },
      413
    );
  }

  const quotaErr = await checkHoleQuota(env.DB, validated.hole, fileSize);
  if (quotaErr) {
    return quotaErr;
  }

  let displayName = sanitizeDisplayFilename(file.name);
  if (!displayName) {
    displayName = `file.${ext}`;
  }

  const diskExt = CODE_DISK_TXT_EXTENSIONS.has(ext) ? 'txt' : ext;
  const uniqueFilename = `${generateId()}.${diskExt}`;
  const r2Key = `files/${validated.hole.id}/${uniqueFilename}`;
  const filePath = `/uploads/${r2Key}`;

  await env.UPLOADS.put(r2Key, rawBytes, {
    httpMetadata: {
      contentType: 'application/octet-stream',
    },
  });

  try {
    const message = await createMessageWithStats(env.DB, {
      holeId: validated.hole.id,
      content: displayName,
      msgType: 'file',
      expireIn: 7200,
      filePath,
      fileSize,
      statsBytes: fileSize,
    });
    return jsonResponse({
      message_id: message.id,
      file_path: message.file_path,
    });
  } catch (err) {
    await env.UPLOADS.delete(r2Key).catch(() => {});
    throw err;
  }
}

async function handleServeUpload(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method Not Allowed', { status: 405 });
  }

  const url = new URL(request.url);
  const rawSuffix = url.pathname.slice('/uploads/'.length);
  let decodedSuffix: string;
  try {
    decodedSuffix = decodeURIComponent(rawSuffix);
  } catch {
    return new Response('Not Found', { status: 404 });
  }

  // 同时校验解码前后的路径，防止 %2e%2e 或 %5c 绕过
  if (
    rawSuffix.includes('..') ||
    rawSuffix.includes('\\') ||
    decodedSuffix.includes('\\')
  ) {
    return new Response('Not Found', { status: 404 });
  }

  const relPath = normalizeUploadRelPath(decodedSuffix);
  if (!relPath) {
    return new Response('Not Found', { status: 404 });
  }

  const activeMsg = await getActiveMessageByFilePath(env.DB, `/uploads/${relPath}`);
  if (!activeMsg) {
    return new Response('Not Found', { status: 404 });
  }

  const object = await env.UPLOADS.get(relPath);
  if (!object) {
    return new Response('Not Found', { status: 404 });
  }

  const headers = new Headers();
  const isFileAttachment = relPath.startsWith('files/');

  if (isFileAttachment) {
    const fallbackName = relPath.slice(relPath.lastIndexOf('/') + 1);
    const downloadName = sanitizeDisplayFilename(activeMsg.content) || fallbackName;
    headers.set('Content-Type', 'application/octet-stream');
    headers.set('Content-Disposition', buildAttachmentDisposition(downloadName));
  } else {
    const ext = extractExtension(relPath);
    const contentType =
      object.httpMetadata?.contentType ??
      IMAGE_MIME_BY_EXT[ext] ??
      'application/octet-stream';
    headers.set('Content-Type', contentType);
  }

  headers.set('Content-Length', String(object.size));
  if (object.httpEtag) {
    headers.set('ETag', object.httpEtag);
  }
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Content-Security-Policy', "default-src 'none'; sandbox");
  headers.set('Cache-Control', 'private, max-age=300');

  return new Response(request.method === 'HEAD' ? null : object.body, {
    status: 200,
    headers,
  });
}

async function routeApi(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const { pathname } = url;
  const method = request.method;

  if (method === 'OPTIONS') {
    const headers = new Headers();
    const allowedOrigin = getCorsOrigin(request, env);
    if (allowedOrigin) {
      headers.set('Access-Control-Allow-Methods', 'GET, POST, PATCH, OPTIONS');
      headers.set('Access-Control-Allow-Headers', 'Content-Type');
      headers.set('Access-Control-Max-Age', '86400');
    }
    return new Response(null, { status: 204, headers });
  }

  if (pathname === '/api/holes' && method === 'POST') {
    return handleCreateHole(request, env);
  }

  if (pathname === '/api/holes/verify' && method === 'POST') {
    return handleVerifyHole(request, env);
  }

  let match = pathname.match(/^\/api\/holes\/([^/]+)$/);
  if (match && method === 'GET') {
    return handleGetHole(match[1], env);
  }

  match = pathname.match(/^\/api\/holes\/([^/]+)\/messages$/);
  if (match) {
    if (method === 'GET') {
      return handleGetMessages(request, match[1], env);
    }
    if (method === 'POST') {
      return handleCreateMessage(request, match[1], env);
    }
  }

  match = pathname.match(/^\/api\/holes\/([^/]+)\/messages\/([^/]+)$/);
  if (match && method === 'PATCH') {
    return handleUpdateExpiration(request, match[1], match[2], env);
  }

  match = pathname.match(/^\/api\/holes\/([^/]+)\/images$/);
  if (match && method === 'POST') {
    return handleUploadImage(request, match[1], env);
  }

  match = pathname.match(/^\/api\/holes\/([^/]+)\/files$/);
  if (match && method === 'POST') {
    return handleUploadFile(request, match[1], env);
  }

  return jsonResponse({ error: 'Not Found' }, 404);
}

const worker: ExportedHandler<Env> = {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const isApi = url.pathname.startsWith('/api/');
    const isUpload = url.pathname.startsWith('/uploads/');

    try {
      if (isApi) {
        const res = await routeApi(request, env);
        return withSecurityAndCors(res, request, env, true);
      }

      if (isUpload) {
        const res = await handleServeUpload(request, env);
        return withSecurityAndCors(res, request, env, false);
      }

      if (env.ASSETS) {
        const res = await env.ASSETS.fetch(request);
        return withSecurityAndCors(res, request, env, false);
      }

      return withSecurityAndCors(new Response('Not Found', { status: 404 }), request, env, false);
    } catch (err) {
      console.error('Worker unhandled error:', err);
      const res = isApi
        ? jsonResponse({ error: '服务器内部错误' }, 500)
        : new Response('Internal Server Error', { status: 500 });
      return withSecurityAndCors(res, request, env, isApi);
    }
  },

  async scheduled(
    _controller: ScheduledController,
    env: Env,
    _ctx: ExecutionContext
  ): Promise<void> {
    const summary = await cleanupExpiredMessages(env);
    console.log('Cron cleanup completed:', JSON.stringify(summary));
  },
};

export default worker;
