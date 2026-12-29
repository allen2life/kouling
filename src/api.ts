import { clearCachedToken, getCachedRoomToken, getCachedToken, cacheToken } from './identity';
import type { BurnOpenResponse, Config, EnterResponse, HoleStats, Message, MessageKind, Stats } from './types';

export class ApiError extends Error {
  status: number;
  errCode?: string;
  constructor(message: string, status: number, errCode?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.errCode = errCode;
  }
}

async function parseError(res: Response): Promise<ApiError> {
  let msg = `请求失败（HTTP ${res.status}）`;
  let errCode: string | undefined;
  try {
    const data = await res.json();
    if (data && typeof data.error === 'string') msg = data.error;
    if (data && typeof data.err_code === 'string') errCode = data.err_code;
  } catch {
    // 非 JSON 响应保留默认提示
  }
  return new ApiError(msg, res.status, errCode);
}

export async function enterHole(roomHash: string, roomToken: string): Promise<EnterResponse> {
  const res = await fetch('/api/enter', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ roomHash, roomToken }),
  });
  if (!res.ok) throw await parseError(res);
  const data = (await res.json()) as EnterResponse;
  cacheToken(data.holeId, data.token, data.expiresIn);
  return data;
}

export async function getConfig(): Promise<Config> {
  const res = await fetch('/api/config');
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as Config;
}

export async function getStats(): Promise<Stats> {
  const res = await fetch('/api/stats');
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as Stats;
}

async function authFetch(
  holeId: string,
  path: string,
  init: RequestInit = {},
  retried = false,
): Promise<Response> {
  const token = getCachedToken(holeId);
  if (!token) throw new ApiError('尚未登录该空间', 401);
  const headers = new Headers(init.headers || {});
  headers.set('Authorization', `Bearer ${token}`);
  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(path, { ...init, headers });
  if (res.status === 401 && !retried) {
    clearCachedToken(holeId);
    const roomToken = getCachedRoomToken(holeId);
    if (roomToken) {
      await enterHole(holeId, roomToken);
      return authFetch(holeId, path, init, true);
    }
  }
  if (!res.ok) throw await parseError(res);
  return res;
}

export async function getMessages(
  holeId: string,
  beforeId?: number,
  limit = 30,
): Promise<{ messages: Message[]; hasMore: boolean; stats?: HoleStats }> {
  const qs = new URLSearchParams({ limit: String(limit) });
  if (beforeId !== undefined) qs.set('beforeId', String(beforeId));
  const res = await authFetch(holeId, `/api/holes/${encodeURIComponent(holeId)}/messages?${qs}`);
  return (await res.json()) as { messages: Message[]; hasMore: boolean; stats?: HoleStats };
}

export async function postMessage(
  holeId: string,
  body: {
    kind: MessageKind;
    content: string;
    meta: Record<string, unknown>;
    expireKey: string;
    peerId: string;
    senderTag: string;
  },
): Promise<Message> {
  const res = await authFetch(holeId, `/api/holes/${encodeURIComponent(holeId)}/messages`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
  return (await res.json()) as Message;
}

export function uploadFile(
  holeId: string,
  file: File,
  expireKey: string,
  peerId: string,
  senderTag: string,
  onProgress: (pct: number) => void,
): Promise<Message> {
  const doUpload = (token: string | null, retried = false): Promise<Message> =>
    new Promise((resolve, reject) => {
      if (!token) {
        if (!retried) {
          const roomToken = getCachedRoomToken(holeId);
          if (roomToken) {
            enterHole(holeId, roomToken)
              .then(() => doUpload(getCachedToken(holeId), true))
              .then(resolve, reject);
            return;
          }
        }
        reject(new ApiError('尚未登录该空间', 401));
        return;
      }
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `/api/holes/${encodeURIComponent(holeId)}/files`);
      xhr.setRequestHeader('Authorization', `Bearer ${token}`);
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
      };
      xhr.onload = async () => {
        if (xhr.status === 401 && !retried) {
          clearCachedToken(holeId);
          const roomToken = getCachedRoomToken(holeId);
          if (roomToken) {
            try {
              await enterHole(holeId, roomToken);
              resolve(await doUpload(getCachedToken(holeId), true));
              return;
            } catch (err) {
              reject(err);
              return;
            }
          }
        }
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            resolve(JSON.parse(xhr.responseText) as Message);
          } catch {
            reject(new ApiError('服务器响应解析失败', xhr.status));
          }
        } else {
          let msg = `上传失败（HTTP ${xhr.status}）`;
          try {
            const d = JSON.parse(xhr.responseText);
            if (d && d.error) msg = d.error;
          } catch {
            // ignore
          }
          reject(new ApiError(msg, xhr.status));
        }
      };
      xhr.onerror = () => reject(new ApiError('网络连接失败，文件上传中断', 0));
      const form = new FormData();
      form.append('file', file);
      form.append('expireKey', expireKey);
      form.append('peerId', peerId);
      form.append('senderTag', senderTag);
      xhr.send(form);
    });
  return doUpload(getCachedToken(holeId));
}

export async function fetchServerFileBlob(holeId: string, msgId: number): Promise<Blob> {
  const res = await authFetch(holeId, `/api/holes/${encodeURIComponent(holeId)}/files/${msgId}`);
  return await res.blob();
}

export function triggerBlobDownload(blob: Blob, filename: string): string {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename || 'download';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 60_000);
  return url;
}

export async function extendMessage(holeId: string, msgId: number, expireKey: string): Promise<{ id: number; expireAt: number }> {
  const res = await authFetch(holeId, `/api/holes/${encodeURIComponent(holeId)}/messages/${msgId}/extend`, {
    method: 'POST',
    body: JSON.stringify({ expireKey }),
  });
  return (await res.json()) as { id: number; expireAt: number };
}

export async function p2pBind(
  holeId: string,
  msgId: number,
  peerId: string,
  senderTag?: string,
): Promise<{ id: number; peerId: string; senderTag?: string }> {
  const res = await authFetch(holeId, `/api/holes/${encodeURIComponent(holeId)}/messages/${msgId}/p2p-bind`, {
    method: 'POST',
    body: JSON.stringify({ peerId, senderTag }),
  });
  return (await res.json()) as { id: number; peerId: string; senderTag?: string };
}

export async function createWsTicket(holeId: string): Promise<string> {
  const res = await authFetch(holeId, '/api/ws-ticket', { method: 'POST' });
  const data = (await res.json()) as { ticket: string };
  return data.ticket;
}

export async function burnOpenMessage(
  holeId: string,
  msgId: number,
  senderTag: string,
): Promise<BurnOpenResponse> {
  const res = await authFetch(
    holeId,
    `/api/holes/${encodeURIComponent(holeId)}/messages/${msgId}/burn-open`,
    {
      method: 'POST',
      body: JSON.stringify({ senderTag }),
    },
  );
  return (await res.json()) as BurnOpenResponse;
}
