import { createWsTicket } from './api';
import type { PeerInfo, SignalData, WSServerEvent } from './types';

export interface WsCallbacks {
  onStatus?: (connected: boolean) => void;
  onEvent?: (ev: WSServerEvent) => void;
  onReconnectSync?: () => void;
}

export class ChatSocket {
  private ws: WebSocket | null = null;
  private holeId: string;
  private peerId: string;
  private tag: string;
  private cb: WsCallbacks;
  private closed = false;
  private reconnectTimer: number | null = null;
  private retry = 0;
  private everConnected = false;
  private heartbeatTimer: number | null = null;
  private pongTimer: number | null = null;
  connected = false;
  onlineCount = 1;
  peers: PeerInfo[] = [];

  constructor(holeId: string, peerId: string, tag: string, cb: WsCallbacks) {
    this.holeId = holeId;
    this.peerId = peerId;
    this.tag = tag;
    this.cb = cb;
  }

  start(): void {
    this.closed = false;
    void this.connect();
  }

  private async connect(): Promise<void> {
    if (this.closed) return;
    let ticket: string;
    try {
      // 每次连接/重连都重新申请一次性 ticket（30 秒有效，不可复用）
      ticket = await createWsTicket(this.holeId);
    } catch {
      this.scheduleReconnect();
      return;
    }
    if (this.closed) return;
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${location.host}/ws?ticket=${encodeURIComponent(ticket)}&peerId=${encodeURIComponent(this.peerId)}&tag=${encodeURIComponent(this.tag)}`;
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;

    ws.onopen = () => {
      if (this.closed || this.ws !== ws) return;
      this.connected = true;
      this.cb.onStatus?.(true);
      if (this.everConnected) this.cb.onReconnectSync?.();
      this.everConnected = true;
      this.retry = 0;
      if (this.heartbeatTimer !== null) window.clearInterval(this.heartbeatTimer);
      this.clearPongTimer();
      this.heartbeatTimer = window.setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'ping' }));
          this.clearPongTimer();
          this.pongTimer = window.setTimeout(() => {
            if (!this.closed && this.ws === ws) {
              try {
                ws.close();
              } catch {
                // ignore
              }
            }
          }, 12_000);
        }
      }, 25_000);
    };

    ws.onmessage = (e) => {
      if (this.closed || typeof e.data !== 'string') return;
      this.clearPongTimer();
      try {
        const msg = JSON.parse(e.data) as WSServerEvent & Record<string, unknown>;
        if (msg.type === 'pong') return;
        if (msg.type === 'hello') {
          this.peers = msg.peers || [];
          this.onlineCount = msg.onlineCount ?? this.peers.length;
        } else if (msg.type === 'peer-joined') {
          const p = msg.peer;
          if (p && !this.peers.some((x) => x.peerId === p.peerId)) {
            this.peers = [...this.peers, p];
          }
          this.onlineCount = msg.onlineCount ?? this.peers.length;
        } else if (msg.type === 'peer-updated') {
          const p = msg.peer;
          if (p) {
            this.peers = this.peers.map((x) => (x.peerId === p.peerId ? { ...x, tag: p.tag } : x));
          }
        } else if (msg.type === 'peer-left') {
          this.peers = this.peers.filter((p) => p.peerId !== msg.peerId);
          this.onlineCount = msg.onlineCount ?? this.peers.length;
        }
        this.cb.onEvent?.(msg);
      } catch {
        // 忽略非 JSON 帧
      }
    };

    ws.onclose = () => {
      if (this.ws === ws) this.ws = null;
      const wasConnected = this.connected;
      this.connected = false;
      if (this.heartbeatTimer !== null) {
        window.clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
      }
      this.clearPongTimer();
      if (wasConnected || this.retry === 0) this.cb.onStatus?.(false);
      this.scheduleReconnect();
    };

    ws.onerror = () => {
      try {
        ws.close();
      } catch {
        // ignore
      }
    };
  }

  private scheduleReconnect(): void {
    if (this.closed || this.reconnectTimer !== null) return;
    const delay = Math.min(30000, 1000 * Math.pow(2, this.retry)) * (0.85 + Math.random() * 0.3);
    this.retry += 1;
    this.cb.onStatus?.(false);
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delay);
  }

  sendSignal(to: string, data: SignalData): boolean {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'signal', to, data }));
      return true;
    }
    return false;
  }

  updateTag(newTag: string): boolean {
    this.tag = newTag;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'peer-rename', tag: newTag }));
      return true;
    }
    return false;
  }

  private clearPongTimer(): void {
    if (this.pongTimer !== null) {
      window.clearTimeout(this.pongTimer);
      this.pongTimer = null;
    }
  }

  close(): void {
    this.closed = true;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    this.clearPongTimer();
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.connected = false;
  }
}
