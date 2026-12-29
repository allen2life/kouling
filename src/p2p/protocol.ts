export const CHUNK_TYPE = 0x02;
export const HEADER_LEN = 37; // 1 字节类型 + 36 字节 ASCII fileId
export const CHUNK_SIZE = 60 * 1024; // 61440 字节负载，加 37 字节头后为 61477 字节，低于跨浏览器 64 KiB 安全上限
export const READ_SLAB_SIZE = 2 * 1024 * 1024; // 发送端单次读盘 2 MiB，再内存切帧
export const BUFFER_LOW_THRESHOLD = 256 * 1024; // 256 KiB 低水位及时唤醒发送泵，保持管道满载
export const BUFFER_MAX = 1024 * 1024; // 1 MiB 高水位背压，避免突灌溢出 UDP/SCTP 引发丢包退避

export type ControlMessage =
  | { type: 'file-request'; fileId: string; offset: number }
  | { type: 'file-start'; fileId: string; offset: number; size: number; name: string; mime: string }
  | { type: 'file-done'; fileId: string }
  | { type: 'file-ack'; fileId: string }
  | { type: 'file-cancel'; fileId: string; reason?: string };

export function encodeFileHeader(fileId: string): Uint8Array {
  const head = new Uint8Array(HEADER_LEN);
  head[0] = CHUNK_TYPE;
  for (let i = 0; i < 36; i++) head[1 + i] = fileId.charCodeAt(i) || 0;
  return head;
}

export function encodeChunk(fileId: string | Uint8Array, data: ArrayBuffer | Uint8Array): Uint8Array {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  const out = new Uint8Array(HEADER_LEN + bytes.byteLength);
  if (typeof fileId === 'string') {
    out[0] = CHUNK_TYPE;
    for (let i = 0; i < 36; i++) out[1 + i] = fileId.charCodeAt(i) || 0;
  } else {
    out.set(fileId, 0);
  }
  out.set(bytes, HEADER_LEN);
  return out;
}

/** 零拷贝解码：直接返回指向原始 ArrayBuffer 负载区的 Uint8Array 视图，避免每片 60KiB 拷贝 */
export function decodeChunk(buffer: ArrayBuffer): { fileId: string; data: Uint8Array } | null {
  if (buffer.byteLength < HEADER_LEN) return null;
  const head = new Uint8Array(buffer, 0, HEADER_LEN);
  if (head[0] !== CHUNK_TYPE) return null;
  let fileId = '';
  for (let i = 1; i <= 36; i++) fileId += String.fromCharCode(head[i]);
  return { fileId, data: new Uint8Array(buffer, HEADER_LEN) };
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatSpeed(bps: number): string {
  return `${formatBytes(bps)}/s`;
}

export function formatEta(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return '估算中…';
  if (sec <= 1) return '即将完成';
  if (sec < 60) return `约 ${Math.ceil(sec)} 秒`;
  return `约 ${Math.ceil(sec / 60)} 分钟`;
}

export function waitIceComplete(pc: RTCPeerConnection, timeoutMs = 1500): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    let done = false;
    let idleTimer: number | null = null;
    let hasSrflx = false;
    const finish = () => {
      if (done) return;
      done = true;
      pc.removeEventListener('icegatheringstatechange', onChange);
      pc.removeEventListener('icecandidate', onCand);
      window.clearTimeout(timer);
      if (idleTimer !== null) window.clearTimeout(idleTimer);
      resolve();
    };
    const onChange = () => {
      if (pc.iceGatheringState === 'complete') finish();
    };
    const onCand = (ev: RTCPeerConnectionIceEvent) => {
      const cand = ev.candidate?.candidate || '';
      if (!ev.candidate) {
        finish();
        return;
      }
      if (cand.includes(' typ srflx ')) hasSrflx = true;
      if (hasSrflx) {
        if (idleTimer !== null) window.clearTimeout(idleTimer);
        idleTimer = window.setTimeout(finish, 150);
      }
    };
    const timer = window.setTimeout(finish, timeoutMs);
    pc.addEventListener('icegatheringstatechange', onChange);
    pc.addEventListener('icecandidate', onCand);
  });
}

export async function inspectDirectRoute(pc: RTCPeerConnection): Promise<{ ok: boolean; routeType?: string; localType?: string; remoteType?: string }> {
  const stats = await pc.getStats();
  let pair: Record<string, any> | null = null;
  const candidates = new Map<string, Record<string, any>>();
  stats.forEach((report) => {
    const r = report as unknown as Record<string, any>;
    if (r.type === 'transport' && r.selectedCandidatePairId) {
      candidates.set('__selectedId__', { id: r.selectedCandidatePairId });
    }
    if (r.type === 'local-candidate' || r.type === 'remote-candidate') {
      candidates.set(r.id, r);
    }
  });
  const selId = candidates.get('__selectedId__')?.id;
  if (selId) {
    stats.forEach((report) => {
      const r = report as unknown as Record<string, any>;
      if (r.type === 'candidate-pair' && r.id === selId) pair = r;
    });
  }
  if (!pair) {
    stats.forEach((report) => {
      const r = report as unknown as Record<string, any>;
      if (!pair && r.type === 'candidate-pair' && r.state === 'succeeded' && r.nominated) pair = r;
    });
  }
  if (!pair) return { ok: true };
  const p = pair as Record<string, any>;
  const local = p.localCandidateId ? candidates.get(p.localCandidateId) : undefined;
  const remote = p.remoteCandidateId ? candidates.get(p.remoteCandidateId) : undefined;
  const localType = local?.candidateType as string | undefined;
  const remoteType = remote?.candidateType as string | undefined;
  if (localType === 'relay' || remoteType === 'relay') return { ok: false, localType, remoteType };
  const routeType = localType === 'host' && remoteType === 'host' ? 'host' : localType || remoteType || 'host';
  return { ok: true, routeType, localType, remoteType };
}
