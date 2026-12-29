export type MessageKind = 'text' | 'code' | 'file' | 'p2p_file' | 'burn';

export interface FileMeta {
  size: number;
  mime: string;
  ext?: string;
  isImage?: boolean;
  w?: number;
  h?: number;
}

export interface P2PMeta {
  fileId: string;
  size: number;
  mime: string;
}

export interface Message {
  id: number;
  holeId: string;
  kind: MessageKind;
  content: string;
  meta: {
    size?: number;
    mime?: string;
    ext?: string;
    isImage?: boolean;
    w?: number;
    h?: number;
    fileId?: string;
    lang?: string;
    charCount?: number;
    format?: 'text' | 'ink';
    strokeCount?: number;
    pointCount?: number;
    neverExpire?: boolean;
    [key: string]: unknown;
  };
  senderTag: string;
  peerId: string;
  createdAt: number;
  expireAt: number;
  /** 仅前端内存状态：收到 msg.burned 或拆封后标记为已焚毁 */
  burned?: boolean;
  burnedBy?: string;
  burnedAt?: number;
}

export interface BurnOpenResponse {
  id: number;
  content: string;
  meta?: Message['meta'];
  senderTag: string;
  peerId: string;
  createdAt: number;
}

export interface ExpireTier {
  key: string;
  label: string;
  seconds: number;
}

export interface Config {
  fileMaxBytes: number;
  holeQuotaBytes: number;
  globalQuotaBytes: number;
  memoryReceiveLimit: number;
  maxTextLen: number;
  maxBurnBytes: number;
  maxBurnInkBytes: number;
  maxBurnInkStrokes: number;
  maxBurnInkPoints: number;
  maxUnreadBurn: number;
  textExpireTiers: ExpireTier[];
  fileExpireTiers: ExpireTier[];
  burnExpireTiers: ExpireTier[];
  stunUrls: string[];
  stunEnabled?: boolean;
  stunPort?: string;
}

export interface Stats {
  holes: number;
  activeHoles: number;
  messages: number;
  filesUsedBytes: number;
  globalQuotaBytes: number;
}

export interface HoleStats {
  validMessages: number;
  validBytes: number;
}

export interface PeerInfo {
  peerId: string;
  tag: string;
}

export type SignalData =
  | { kind: 'offer'; sdp: string }
  | { kind: 'answer'; sdp: string };

export interface SignalMessage {
  type: 'signal';
  from: string;
  fromTag?: string;
  data: SignalData;
}

export type WSServerEvent =
  | { type: 'hello'; selfPeerId: string; peers: PeerInfo[]; onlineCount: number }
  | { type: 'peer-joined'; peer: PeerInfo; onlineCount: number }
  | { type: 'peer-updated'; peer: PeerInfo }
  | { type: 'peer-left'; peerId: string; onlineCount: number }
  | { type: 'msg.new'; message: Message }
  | { type: 'msg.update'; id: number; expireAt?: number; peerId?: string; senderTag?: string }
  | { type: 'msg.burned'; id: number; burnedBy?: string; burnedAt?: number }
  | { type: 'pong' }
  | SignalMessage;

export interface EnterResponse {
  holeId: string;
  token: string;
  expiresIn: number;
}
