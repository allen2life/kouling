import {
  BUFFER_LOW_THRESHOLD,
  BUFFER_MAX,
  CHUNK_SIZE,
  READ_SLAB_SIZE,
  decodeChunk,
  encodeChunk,
  encodeFileHeader,
  waitIceComplete,
  inspectDirectRoute,
  type ControlMessage,
} from './protocol';
import type { SignalData } from '../types';

export interface OutgoingSession {
  fileId: string;
  file: File;
  cursor: number;
  doneSending: boolean;
  cancelled: boolean;
  bytesSent: number; // 本次会话已发送的字节数
  startedAt: number;
  headerBytes?: Uint8Array;
}

export interface PeerLinkCallbacks {
  sendSignal: (to: string, data: SignalData) => boolean;
  onConnected: (link: PeerLink) => void;
  onDisconnected: (link: PeerLink, reason: string) => void;
  onControl: (link: PeerLink, msg: ControlMessage) => void;
  onBinary: (link: PeerLink, fileId: string, data: Uint8Array) => void;
}

const CONNECT_TIMEOUT = 12000;

export class PeerLink {
  readonly remotePeerId: string;
  readonly myPeerId: string;
  readonly stunUrls: string[];
  readonly cb: PeerLinkCallbacks;
  pc: RTCPeerConnection;
  dc: RTCDataChannel | null = null;
  isInitiator: boolean;
  makingOffer = false;
  closed = false;
  connected = false;
  routeType?: string;
  connectTimer: number | null = null;
  outgoingSessions = new Map<string, OutgoingSession>();
  pumpRunning = false;
  private disconnectNotified = false;
  private connectedNotified = false;

  constructor(myPeerId: string, remotePeerId: string, stunUrls: string[], isInitiator: boolean, cb: PeerLinkCallbacks) {
    this.myPeerId = myPeerId;
    this.remotePeerId = remotePeerId;
    // 只使用 STUN，绝不配置 TURN，保证零中转
    this.stunUrls = stunUrls.filter((u) => u.startsWith('stun:'));
    this.isInitiator = isInitiator;
    this.cb = cb;
    this.pc = new RTCPeerConnection({
      iceServers: this.stunUrls.map((url) => ({ urls: url })),
      iceTransportPolicy: 'all',
    });
    this.pc.onconnectionstatechange = () => this.handleConnState();
    this.pc.oniceconnectionstatechange = () => {
      if (this.pc.iceConnectionState === 'failed') this.handleConnState();
    };

    if (isInitiator) {
      this.attachChannel(this.pc.createDataChannel('wh', { ordered: true }));
    }
    this.pc.ondatachannel = (ev) => {
      this.attachChannel(ev.channel);
    };
  }

  private attachChannel(dc: RTCDataChannel): void {
    if (this.dc && this.dc !== dc) {
      try {
        this.dc.close();
      } catch {
        // ignore
      }
    }
    this.dc = dc;
    dc.binaryType = 'arraybuffer';
    dc.bufferedAmountLowThreshold = BUFFER_LOW_THRESHOLD;
    dc.onopen = () => {
      if (this.closed) return;
      void this.verifyDirect();
    };
    dc.onmessage = (ev) => {
      if (this.closed) return;
      if (typeof ev.data === 'string') {
        try {
          const msg = JSON.parse(ev.data) as ControlMessage;
          if (msg && typeof msg.type === 'string') this.cb.onControl(this, msg);
        } catch {
          // 非 JSON 控制消息忽略
        }
      } else if (ev.data instanceof ArrayBuffer) {
        const parsed = decodeChunk(ev.data);
        if (parsed) this.cb.onBinary(this, parsed.fileId, parsed.data);
      }
    };
    dc.onclose = () => {
      if (!this.closed) this.notifyDisconnected('数据通道已关闭');
    };
    dc.onerror = () => {
      if (!this.closed) this.notifyDisconnected('数据通道发生错误');
    };
  }

  private handleConnState(): void {
    if (this.closed) return;
    const s = this.pc.connectionState;
    if (s === 'connected') {
      void this.verifyDirect();
    } else if (s === 'failed') {
      this.notifyDisconnected('ICE 连接失败');
    } else if (s === 'disconnected' && this.connected) {
      window.setTimeout(() => {
        if (!this.closed && this.pc.connectionState === 'disconnected') {
          this.notifyDisconnected('点对点连接中断');
        }
      }, 3000);
    }
  }

  private async verifyDirect(): Promise<void> {
    try {
      const res = await inspectDirectRoute(this.pc);
      if (this.closed) return;
      if (!res.ok) {
        this.close();
        this.notifyDisconnected('检测到中转链路，已按零中转规则断开');
        return;
      }
      this.routeType = res.routeType || 'host';
    } catch {
      this.routeType = 'host';
    }
    if (this.dc?.readyState === 'open' && !this.connectedNotified) {
      this.connectedNotified = true;
      this.connected = true;
      this.clearConnectTimer();
      this.cb.onConnected(this);
    }
  }

  private clearConnectTimer(): void {
    if (this.connectTimer !== null) {
      window.clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
  }

  async startOffer(): Promise<void> {
    this.connectTimer = window.setTimeout(() => {
      if (!this.connected && !this.closed) {
        this.close();
        this.notifyDisconnected('connect-timeout');
      }
    }, CONNECT_TIMEOUT);
    await this.makeOffer();
  }

  private async makeOffer(): Promise<void> {
    try {
      this.makingOffer = true;
      await this.pc.setLocalDescription(await this.pc.createOffer());
      await waitIceComplete(this.pc, 1500);
      if (this.closed || !this.pc.localDescription) return;
      this.cb.sendSignal(this.remotePeerId, { kind: 'offer', sdp: this.pc.localDescription.sdp });
    } finally {
      this.makingOffer = false;
    }
  }

  async handleSignal(data: SignalData): Promise<void> {
    if (this.closed) return;
    try {
      if (data.kind === 'offer') {
        const polite = this.myPeerId < this.remotePeerId;
        const readyForOffer = !this.makingOffer && (this.pc.signalingState === 'stable' || this.pc.signalingState === 'have-remote-offer');
        if (!polite && !readyForOffer) return;
        if (this.pc.signalingState !== 'stable') {
          try {
            await this.pc.setLocalDescription({ type: 'rollback' });
          } catch {
            // ignore
          }
        }
        await this.pc.setRemoteDescription({ type: 'offer', sdp: data.sdp });
        await this.pc.setLocalDescription(await this.pc.createAnswer());
        await waitIceComplete(this.pc, 1500);
        if (this.closed || !this.pc.localDescription) return;
        this.cb.sendSignal(this.remotePeerId, { kind: 'answer', sdp: this.pc.localDescription.sdp });
      } else if (data.kind === 'answer') {
        if (this.pc.signalingState === 'have-local-offer') {
          await this.pc.setRemoteDescription({ type: 'answer', sdp: data.sdp });
        }
      }
    } catch {
      if (!this.closed) {
        this.close();
        this.notifyDisconnected('信令协商失败');
      }
    }
  }

  sendControl(msg: ControlMessage): boolean {
    if (this.dc && this.dc.readyState === 'open') {
      this.dc.send(JSON.stringify(msg));
      return true;
    }
    return false;
  }

  // 事件驱动高速发送泵：批量读 2MiB 块 + 仅由 bufferedamountlow 背压驱动，彻底避免 setTimeout(0) 锁速与后台节流
  kickPump(): void {
    if (this.pumpRunning || this.closed) return;
    this.pumpRunning = true;
    void this.runPump().finally(() => {
      this.pumpRunning = false;
      if (!this.closed && this.dc && this.dc.readyState === 'open') {
        for (const s of this.outgoingSessions.values()) {
          if (!s.cancelled && !s.doneSending) {
            this.kickPump();
            break;
          }
        }
      }
    });
  }

  private async waitBackpressure(): Promise<void> {
    while (this.dc && this.dc.readyState === 'open' && this.dc.bufferedAmount >= BUFFER_MAX && !this.closed) {
      await new Promise<void>((resolve) => {
        const dc = this.dc!;
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          dc.removeEventListener('bufferedamountlow', onLow);
          dc.removeEventListener('close', onLow);
          window.clearTimeout(t);
          resolve();
        };
        const onLow = () => finish();
        const t = window.setTimeout(finish, 300);
        dc.addEventListener('bufferedamountlow', onLow);
        dc.addEventListener('close', onLow);
      });
    }
  }

  private async runPump(): Promise<void> {
    while (!this.closed && this.dc && this.dc.readyState === 'open') {
      const active = Array.from(this.outgoingSessions.values()).filter((s) => !s.cancelled && !s.doneSending);
      if (active.length === 0) break;

      const slabSize = active.length > 1 ? 512 * 1024 : READ_SLAB_SIZE;
      for (const session of active) {
        if (this.closed || !this.dc || this.dc.readyState !== 'open') return;
        if (session.cancelled || session.doneSending) continue;
        if (session.cursor >= session.file.size) {
          session.doneSending = true;
          this.sendControl({ type: 'file-done', fileId: session.fileId });
          continue;
        }

        if (!session.headerBytes) {
          session.headerBytes = encodeFileHeader(session.fileId);
        }

        // 一次批量读入 2 MiB（异步读盘本身会自然让出事件循环，无需受 15.6ms 节流的 setTimeout）
        const slabEnd = Math.min(session.cursor + slabSize, session.file.size);
        const slabBuf = await session.file.slice(session.cursor, slabEnd).arrayBuffer();
        if (this.closed || !this.dc || this.dc.readyState !== 'open') return;
        if (session.cancelled || session.doneSending) continue;

        const slabView = new Uint8Array(slabBuf);
        let offset = 0;
        while (offset < slabView.byteLength) {
          if (session.cancelled || session.doneSending || this.closed || !this.dc || this.dc.readyState !== 'open') {
            break;
          }
          if (this.dc.bufferedAmount >= BUFFER_MAX) {
            await this.waitBackpressure();
            if (session.cancelled || session.doneSending || this.closed || !this.dc || this.dc.readyState !== 'open') {
              break;
            }
          }
          const end = Math.min(offset + CHUNK_SIZE, slabView.byteLength);
          const slice = slabView.subarray(offset, end);
          this.dc.send(encodeChunk(session.headerBytes, slice));
          offset = end;
          session.cursor += slice.byteLength;
          session.bytesSent += slice.byteLength;
        }

        if (!session.cancelled && !session.doneSending && session.cursor >= session.file.size) {
          session.doneSending = true;
          this.sendControl({ type: 'file-done', fileId: session.fileId });
        }
      }
    }
  }

  private notifyDisconnected(reason: string): void {
    if (this.disconnectNotified) return;
    this.disconnectNotified = true;
    this.cb.onDisconnected(this, reason);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.connected = false;
    this.clearConnectTimer();
    this.outgoingSessions.clear();
    if (this.dc) {
      try {
        this.dc.close();
      } catch {
        // ignore
      }
      this.dc = null;
    }
    try {
      this.pc.close();
    } catch {
      // ignore
    }
  }
}
