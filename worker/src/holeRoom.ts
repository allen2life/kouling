import { DurableObject } from 'cloudflare:workers';
import {
  MAX_MESSAGES_PER_MIN,
  MAX_RENAME_PER_10S,
  MAX_SIGNAL_BYTES,
  MAX_SIGNAL_PER_10S,
  MAX_UPLOADS_PER_MIN,
  WS_TICKET_TTL_SECONDS,
} from './config';
import type { Env } from './types';
import { cleanPeerId, cleanTag, jsonError, jsonResponse, randomHex } from './utils';

interface PeerAttachment {
  peerId: string;
  tag: string;
}

interface PeerInfo {
  peerId: string;
  tag: string;
}

const encoder = new TextEncoder();

export class HoleRoom extends DurableObject<Env> {
  private signalHits = new Map<string, number[]>();
  private renameHits = new Map<string, number[]>();
  private rateHits = new Map<string, number[]>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // 25s 客户端心跳由平台自动回复，不唤醒 DO
    this.ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair('{"type":"ping"}', '{"type":"pong"}'),
    );
    this.ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS ws_tickets (
        token TEXT PRIMARY KEY,
        expire_at INTEGER NOT NULL
      )`,
    );
  }

  private checkSlidingWindow(key: string, limit: number, windowMs: number): boolean {
    const now = Date.now();
    const cutoff = now - windowMs;
    const prev = this.rateHits.get(key) ?? [];
    const next = prev.filter((t) => t > cutoff);
    if (next.length >= limit) {
      this.rateHits.set(key, next);
      return false;
    }
    next.push(now);
    this.rateHits.set(key, next);
    return true;
  }

  private allowSignal(peerId: string): boolean {
    const now = Date.now();
    const cutoff = now - 10_000;
    const prev = this.signalHits.get(peerId) ?? [];
    const next = prev.filter((t) => t > cutoff);
    if (next.length >= MAX_SIGNAL_PER_10S) {
      this.signalHits.set(peerId, next);
      return false;
    }
    next.push(now);
    this.signalHits.set(peerId, next);
    return true;
  }

  private allowRename(peerId: string): boolean {
    const now = Date.now();
    const cutoff = now - 10_000;
    const prev = this.renameHits.get(peerId) ?? [];
    const next = prev.filter((t) => t > cutoff);
    if (next.length >= MAX_RENAME_PER_10S) {
      this.renameHits.set(peerId, next);
      return false;
    }
    next.push(now);
    this.renameHits.set(peerId, next);
    return true;
  }

  private getPeers(exclude?: WebSocket): PeerInfo[] {
    const seen = new Set<string>();
    const peers: PeerInfo[] = [];
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === exclude) continue;
      const att = ws.deserializeAttachment() as PeerAttachment | null;
      if (!att || !att.peerId || seen.has(att.peerId)) continue;
      seen.add(att.peerId);
      peers.push({ peerId: att.peerId, tag: att.tag });
    }
    return peers;
  }

  private broadcastPayload(payload: string, exclude?: WebSocket): void {
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === exclude) continue;
      try {
        ws.send(payload);
      } catch {
        try {
          ws.close(1011, 'send failed');
        } catch {
          // ignore
        }
      }
    }
  }

  private handleLeave(ws: WebSocket): void {
    const att = ws.deserializeAttachment() as PeerAttachment | null;
    if (!att?.peerId) return;
    const remainingPeers = this.getPeers(ws);
    const stillOnline = remainingPeers.some((p) => p.peerId === att.peerId);
    if (!stillOnline) {
      this.signalHits.delete(att.peerId);
      this.renameHits.delete(att.peerId);
      const ev = JSON.stringify({
        type: 'peer-left',
        peerId: att.peerId,
        onlineCount: remainingPeers.length,
      });
      this.broadcastPayload(ev, ws);
    }
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/ticket' && request.method === 'POST') {
      const nowMs = Date.now();
      const holeId = (await request.json().catch(() => ({}))) as { holeId?: string };
      if (!holeId.holeId) {
        return jsonError('缺少 holeId', 400);
      }
      this.ctx.storage.sql.exec('DELETE FROM ws_tickets WHERE expire_at <= ?', nowMs);
      const rawToken = randomHex(24);
      const expireAt = nowMs + WS_TICKET_TTL_SECONDS * 1000;
      this.ctx.storage.sql.exec(
        'INSERT INTO ws_tickets (token, expire_at) VALUES (?, ?)',
        rawToken,
        expireAt,
      );
      return jsonResponse({
        ticket: `${holeId.holeId}.${rawToken}`,
        expiresIn: WS_TICKET_TTL_SECONDS,
      });
    }

    if (url.pathname === '/broadcast' && request.method === 'POST') {
      const body = await request.text();
      this.broadcastPayload(body);
      return jsonResponse({ ok: true });
    }

    if (url.pathname === '/rate' && request.method === 'POST') {
      const body = (await request.json().catch(() => ({}))) as { kind?: string };
      if (body.kind === 'upload') {
        const ok = this.checkSlidingWindow('upload', MAX_UPLOADS_PER_MIN, 60_000);
        return jsonResponse({ ok });
      }
      const ok = this.checkSlidingWindow('msg', MAX_MESSAGES_PER_MIN, 60_000);
      return jsonResponse({ ok });
    }

    if (url.pathname === '/ws' && request.method === 'GET') {
      const upgradeHeader = request.headers.get('Upgrade');
      if (!upgradeHeader || upgradeHeader.toLowerCase() !== 'websocket') {
        return new Response('Expected WebSocket upgrade', { status: 426 });
      }

      const fullTicket = url.searchParams.get('ticket') ?? '';
      const dotIdx = fullTicket.indexOf('.');
      const rawToken = dotIdx > 0 ? fullTicket.slice(dotIdx + 1) : '';
      if (!rawToken) {
        return jsonError('连接凭证无效或已过期', 401);
      }

      const nowMs = Date.now();
      const consumed = this.ctx.storage.sql
        .exec(
          'DELETE FROM ws_tickets WHERE token = ? AND expire_at > ? RETURNING token',
          rawToken,
          nowMs,
        )
        .toArray();

      if (consumed.length === 0) {
        return jsonError('连接凭证无效或已过期', 401);
      }

      const peerId = cleanPeerId(url.searchParams.get('peerId') ?? '');
      if (!peerId) {
        return jsonError('peerId 不合法', 400);
      }
      const tag = cleanTag(url.searchParams.get('tag') ?? '');

      const pair = new WebSocketPair();
      const client = pair[0];
      const server = pair[1];

      this.ctx.acceptWebSocket(server);
      const attachment: PeerAttachment = { peerId, tag };
      server.serializeAttachment(attachment);

      const peers = this.getPeers();
      const hello = JSON.stringify({
        type: 'hello',
        selfPeerId: peerId,
        peers,
        onlineCount: peers.length,
      });
      const joined = JSON.stringify({
        type: 'peer-joined',
        peer: { peerId, tag },
        onlineCount: peers.length,
      });

      server.send(hello);
      this.broadcastPayload(joined, server);

      return new Response(null, { status: 101, webSocket: client });
    }

    return new Response('Not Found', { status: 404 });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== 'string') return;
    if (encoder.encode(message).byteLength > MAX_SIGNAL_BYTES) return;

    let parsed: { type?: string; to?: string; data?: unknown; tag?: unknown };
    try {
      parsed = JSON.parse(message) as { type?: string; to?: string; data?: unknown; tag?: unknown };
    } catch {
      return;
    }

    if (parsed.type === 'ping') {
      try {
        ws.send('{"type":"pong"}');
      } catch {
        // ignore
      }
      return;
    }

    if (parsed.type === 'peer-rename') {
      if (typeof parsed.tag !== 'string') return;
      const att = ws.deserializeAttachment() as PeerAttachment | null;
      if (!att?.peerId) return;
      if (!this.allowRename(att.peerId)) return;
      const nextTag = cleanTag(parsed.tag);
      if (nextTag === att.tag) return;
      ws.serializeAttachment({ peerId: att.peerId, tag: nextTag });
      const ev = JSON.stringify({
        type: 'peer-updated',
        peer: { peerId: att.peerId, tag: nextTag },
      });
      this.broadcastPayload(ev);
      return;
    }

    if (parsed.type !== 'signal' || typeof parsed.to !== 'string' || !parsed.to || !parsed.data) {
      return;
    }

    const att = ws.deserializeAttachment() as PeerAttachment | null;
    if (!att?.peerId) return;
    if (!this.allowSignal(att.peerId)) return;

    const out = JSON.stringify({
      type: 'signal',
      from: att.peerId,
      fromTag: att.tag,
      data: parsed.data,
    });

    for (const target of this.ctx.getWebSockets()) {
      const targetAtt = target.deserializeAttachment() as PeerAttachment | null;
      if (targetAtt?.peerId === parsed.to) {
        try {
          target.send(out);
        } catch {
          try {
            target.close(1011, 'send failed');
          } catch {
            // ignore
          }
        }
      }
    }
  }

  async webSocketClose(ws: WebSocket, _code: number, _reason: string, _wasClean: boolean): Promise<void> {
    this.handleLeave(ws);
    try {
      ws.close();
    } catch {
      // ignore
    }
  }

  async webSocketError(ws: WebSocket, _error: unknown): Promise<void> {
    this.handleLeave(ws);
    try {
      ws.close(1011, 'error');
    } catch {
      // ignore
    }
  }
}
