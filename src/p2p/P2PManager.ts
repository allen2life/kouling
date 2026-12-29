/*
 * P2PManager — 纯 WebRTC DataChannel 点对点文件传输管理器
 *
 * 核心原则：
 * - 零 TURN 中转（仅配置 STUN，连接建立后通过 getStats 校验候选对不为 relay）。
 * - 一条有序可靠 DataChannel（名称 'wh'）：字符串为 JSON 控制帧，二进制帧为 37 字节头（0x02 + 36 字节 fileId）+ ≤60KiB 文件切片。
 * - 发送端 2 MiB 批量读盘 + 事件驱动 bufferedamountlow 背压（无 setTimeout 锁速）。
 * - 接收端三条路径：
 *   1) 默认 IndexedDB 分块持久化（HTTP/HTTPS 全平台可用，2 MiB 原子提交，支持暂停与跨页面刷新断点续传）；
 *   2) File System Access API 直存磁盘（桌面端推荐超大文件，2 MiB 聚合写盘，句柄存 IndexedDB 支持暂停与跨刷新续传）；
 *   3) 内存 Blob 兜底（无痕模式或 IndexedDB 不可用时自动降级）。
 */
import {
  MAX_DOWNLOADS,
  MAX_UPLOADS,
  RESUME_TTL_MS,
} from '../config';
import type { SignalData } from '../types';
import { PeerLink } from './PeerLink';
import { formatBytes, type ControlMessage } from './protocol';
import {
  PERSIST_RESUME_TTL_MS,
  appendChunkAtomic,
  cleanupExpiredTasks,
  deleteTask,
  isResumeStoreAvailable,
  listTasksForHole,
  readAllChunks,
  saveTaskMeta,
  type FileSystemFileHandleLike,
  type FileSystemWritableFileStreamLike,
  type PersistedTaskMeta,
} from './resumeStore';

export type DownloadStatus =
  | 'queued'
  | 'connecting'
  | 'transferring'
  | 'paused'
  | 'done'
  | 'error'
  | 'cancelled'
  | 'interrupted';

export type DownloadMode = 'disk' | 'idb' | 'memory';

export interface DownloadTaskView {
  key: string;
  fileId: string;
  name: string;
  size: number;
  mime: string;
  peerId: string;
  status: DownloadStatus;
  queuePosition?: number;
  error?: string;
  mode: DownloadMode;
  routeType?: string;
  bytesTotal: number;
  bytesReceivedCurrent: number;
  progress: number; // 0~100
  speed: number; // B/s
  etaSeconds: number | null;
  blobUrl?: string;
  canResume: boolean;
  restoredFromStore?: boolean;
  updatedAt: number;
}

export interface OutgoingPeerView {
  peerId: string;
  bytesSent: number;
  size: number;
  progress: number;
  speed: number;
  done: boolean;
}

const WRITE_BATCH_BYTES = 4 * 1024 * 1024; // 4 MiB 聚合写入磁盘 / IndexedDB，兼顾吞吐与断点粒度

interface DownloadTask {
  key: string;
  fileId: string;
  name: string;
  size: number;
  mime: string;
  peerId: string;
  status: DownloadStatus;
  error?: string;
  mode: DownloadMode;
  handle?: FileSystemFileHandleLike;
  writable?: FileSystemWritableFileStreamLike;
  /** 仅 memory 兜底模式使用 */
  memChunks: Uint8Array[];
  /** 待聚合刷盘的分片（disk / idb 模式共用） */
  pendingChunks: Uint8Array[];
  pendingBytes: number;
  /** 已出队正在写入磁盘/IndexedDB 的字节数 */
  inflightBytes: number;
  /** 已安全提交到底层存储（disk / idb / memChunks）的精确字节数 */
  committedBytes: number;
  /** 本次会话启动时的起始偏移 */
  sessionStartOffset: number;
  /** 本次会话新收到的字节数 */
  sessionBytes: number;
  /** IndexedDB 下一个块序号 */
  nextSeq: number;
  restoredFromStore: boolean;
  routeType?: string;
  speedSamples: { t: number; bytes: number }[];
  speed: number;
  blobUrl?: string;
  updatedAt: number;
  lastChunkAt: number;
  reqTimer?: number | null;
  ioChain: Promise<void>;
}

interface PendingUploadRequest {
  link: PeerLink;
  msg: Extract<ControlMessage, { type: 'file-request' }>;
  queuedAt: number;
}

export interface P2PManagerOptions {
  holeId: string;
  myPeerId: string;
  sendSignal: (to: string, data: SignalData) => boolean;
  getStunUrls?: () => string[];
  getStunConfig?: () => { stunUrls: string[]; stunEnabled?: boolean; stunPort?: string };
}

interface WindowWithSavePicker extends Window {
  showSaveFilePicker?: (options?: { suggestedName?: string }) => Promise<FileSystemFileHandleLike>;
}

export function supportsSavePicker(): boolean {
  return typeof (window as unknown as WindowWithSavePicker).showSaveFilePicker === 'function';
}

function concatUint8Arrays(parts: Uint8Array[], totalBytes: number): Uint8Array {
  if (parts.length === 1 && parts[0].byteLength === totalBytes) {
    return parts[0];
  }
  const out = new Uint8Array(totalBytes);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.byteLength;
  }
  return out;
}

export class P2PManager {
  readonly holeId: string;
  readonly myPeerId: string;
  private opts: P2PManagerOptions;
  private links = new Map<string, PeerLink>();
  private localFiles = new Map<string, File>();
  private downloads = new Map<string, DownloadTask>();
  private pendingUploads: PendingUploadRequest[] = [];
  private activeUploads = new Set<string>(); // `${remotePeerId}:${fileId}`
  private listeners = new Set<() => void>();
  private statsTimer: number | null = null;
  private cleanupTimer: number | null = null;
  private wakeLock: { release: () => Promise<void> } | null = null;
  private closed = false;
  private emitScheduled = false;
  private idbAvailable = true;

  constructor(opts: P2PManagerOptions) {
    this.holeId = opts.holeId;
    this.myPeerId = opts.myPeerId;
    this.opts = opts;
    this.statsTimer = window.setInterval(() => this.tickStats(), 500);
    this.cleanupTimer = window.setInterval(() => this.cleanupExpiredResume(), 30_000);
    document.addEventListener('visibilitychange', this.onVisibility);
    void this.hydrateFromStore();
  }

  private async hydrateFromStore(): Promise<void> {
    this.idbAvailable = await isResumeStoreAvailable();
    if (!this.idbAvailable || this.closed) return;
    void cleanupExpiredTasks();
    const metas = await listTasksForHole(this.holeId);
    if (this.closed || metas.length === 0) return;
    let added = false;
    for (const m of metas) {
      // 避免覆盖已经主动发起的同 fileId 任务
      const already = Array.from(this.downloads.values()).some((d) => d.fileId === m.fileId);
      if (already) continue;
      const key = `${m.fileId}::${m.peerId}`;
      const task: DownloadTask = {
        key,
        fileId: m.fileId,
        name: m.name,
        size: m.size,
        mime: m.mime || 'application/octet-stream',
        peerId: m.peerId,
        status: 'paused',
        mode: m.mode === 'disk' && m.handle ? 'disk' : 'idb',
        handle: m.handle,
        memChunks: [],
        pendingChunks: [],
        pendingBytes: 0,
        inflightBytes: 0,
        committedBytes: m.bytesReceived,
        sessionStartOffset: m.bytesReceived,
        sessionBytes: 0,
        nextSeq: m.nextSeq || 0,
        restoredFromStore: true,
        speedSamples: [],
        speed: 0,
        updatedAt: m.updatedAt,
        lastChunkAt: 0,
        ioChain: Promise.resolve(),
      };
      this.downloads.set(key, task);
      added = true;
    }
    if (added) this.emit();
  }

  private onVisibility = (): void => {
    if (document.visibilityState === 'visible') this.updateWakeLock();
  };

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    if (this.emitScheduled) return;
    this.emitScheduled = true;
    queueMicrotask(() => {
      this.emitScheduled = false;
      if (this.closed) return;
      for (const l of this.listeners) l();
    });
  }

  // ---------------- 本地源文件管理 ----------------

  registerLocalFile(fileId: string, file: File): void {
    this.localFiles.set(fileId, file);
    this.emit();
  }

  unregisterLocalFile(fileId: string): void {
    this.localFiles.delete(fileId);
    this.emit();
  }

  hasLocalFile(fileId: string): boolean {
    return this.localFiles.has(fileId);
  }

  getLocalFile(fileId: string): File | undefined {
    return this.localFiles.get(fileId);
  }

  getOutgoingForFile(fileId: string): OutgoingPeerView[] {
    const views: OutgoingPeerView[] = [];
    const file = this.localFiles.get(fileId);
    for (const link of this.links.values()) {
      const s = link.outgoingSessions.get(fileId);
      if (!s || s.cancelled) continue;
      const sent = s.bytesSent;
      views.push({
        peerId: link.remotePeerId,
        bytesSent: sent,
        size: file?.size ?? s.file.size,
        progress: s.file.size > 0 ? Math.min(100, (sent / s.file.size) * 100) : 0,
        speed: 0,
        done: s.doneSending && sent >= s.file.size,
      });
    }
    return views;
  }

  private toMeta(t: DownloadTask): PersistedTaskMeta {
    return {
      fileId: t.fileId,
      holeId: this.holeId,
      name: t.name,
      size: t.size,
      mime: t.mime,
      peerId: t.peerId,
      mode: t.mode === 'disk' ? 'disk' : 'idb',
      bytesReceived: t.committedBytes,
      nextSeq: t.nextSeq,
      updatedAt: Date.now(),
      handle: t.mode === 'disk' ? t.handle : undefined,
    };
  }

  // ---------------- 下载方接口 ----------------

  /** 必须在用户点击事件的同步调用栈里直接调用（内部第一时间调 showSaveFilePicker） */
  async startDownload(opts: {
    fileId: string;
    name: string;
    size: number;
    mime: string;
    peerId: string;
    toDisk?: boolean;
  }): Promise<void> {
    if (this.closed) return;
    const { fileId, name, size, mime, peerId } = opts;
    const key = `${fileId}::${peerId}`;

    const existing = this.downloads.get(key);
    if (existing && existing.status === 'done' && existing.blobUrl) {
      this.saveBlobUrl(existing.blobUrl, existing.name);
      return;
    }

    let handle: FileSystemFileHandleLike | undefined;
    let writable: FileSystemWritableFileStreamLike | undefined;
    const useDisk = Boolean(opts.toDisk) && supportsSavePicker();

    if (useDisk) {
      // 注意：此处不能有任何前置 await，否则浏览器抛 SecurityError
      try {
        handle = await (window as unknown as WindowWithSavePicker).showSaveFilePicker!({
          suggestedName: name,
        });
      } catch (err) {
        if ((err as DOMException)?.name === 'AbortError') return;
        handle = undefined;
      }
    }

    // 清理同 fileId 的旧任务与持久化残留
    for (const [k, old] of Array.from(this.downloads.entries())) {
      if (old.fileId === fileId && old.status !== 'done') {
        this.cleanupDownloadResources(old, false);
        this.downloads.delete(k);
      }
    }
    await deleteTask(fileId);

    const mode: DownloadMode = handle ? 'disk' : this.idbAvailable ? 'idb' : 'memory';

    const task: DownloadTask = {
      key,
      fileId,
      name,
      size,
      mime: mime || 'application/octet-stream',
      peerId,
      status: 'queued',
      mode,
      handle,
      memChunks: [],
      pendingChunks: [],
      pendingBytes: 0,
      inflightBytes: 0,
      committedBytes: 0,
      sessionStartOffset: 0,
      sessionBytes: 0,
      nextSeq: 0,
      restoredFromStore: false,
      speedSamples: [],
      speed: 0,
      updatedAt: Date.now(),
      lastChunkAt: 0,
      ioChain: Promise.resolve(),
    };

    if (handle) {
      try {
        writable = await handle.createWritable({ keepExistingData: false });
        task.writable = writable;
        void saveTaskMeta(this.toMeta(task));
      } catch {
        task.mode = this.idbAvailable ? 'idb' : 'memory';
        task.handle = undefined;
      }
    } else if (mode === 'idb') {
      void saveTaskMeta(this.toMeta(task));
    }

    this.downloads.set(key, task);
    this.emit();
    this.pumpDownloadQueue();
  }

  /** 暂停传输：保留并落盘已收进度，支持稍后或刷新页面后继续传输 */
  pauseDownload(key: string): void {
    const t = this.downloads.get(key);
    if (!t) return;
    if (t.status !== 'transferring' && t.status !== 'connecting' && t.status !== 'queued') return;
    t.status = 'paused';
    t.speed = 0;
    t.speedSamples = [];
    t.error = undefined;
    t.updatedAt = Date.now();
    this.clearReqTimer(t);

    const link = this.links.get(t.peerId);
    link?.sendControl({ type: 'file-cancel', fileId: t.fileId, reason: '接收方暂停' });
    if (!this.hasOtherActiveTransfer(t)) {
      this.dropLink(t.peerId, false);
    }

    // 把尚未刷盘的尾块同步刷入底层存储并关闭 disk writable（使已写字节落盘生效）
    this.enqueueTaskIo(t, async () => {
      await this.flushPending(t, true);
      if (t.mode === 'disk' && t.writable) {
        const w = t.writable;
        t.writable = undefined;
        try {
          await w.close();
        } catch {
          // ignore
        }
        await saveTaskMeta(this.toMeta(t));
      }
      this.emit();
    });

    this.pumpDownloadQueue();
    this.updateWakeLock();
    this.emit();
  }

  /** 主动取消传输：终止任务并清理已缓存的断点分片 */
  cancelDownload(key: string): void {
    const t = this.downloads.get(key);
    if (!t) return;
    t.status = 'cancelled';
    t.speed = 0;
    t.speedSamples = [];
    t.error = undefined;
    t.updatedAt = Date.now();
    t.restoredFromStore = false;
    this.clearReqTimer(t);

    const link = this.links.get(t.peerId);
    link?.sendControl({ type: 'file-cancel', fileId: t.fileId, reason: '接收方取消' });
    if (!this.hasOtherActiveTransfer(t)) {
      this.dropLink(t.peerId, false);
    }

    t.memChunks = [];
    t.pendingChunks = [];
    t.pendingBytes = 0;
    t.inflightBytes = 0;
    t.committedBytes = 0;
    t.sessionStartOffset = 0;
    t.sessionBytes = 0;
    t.nextSeq = 0;
    this.cleanupDownloadResources(t, true);
    void deleteTask(t.fileId);

    this.pumpDownloadQueue();
    this.updateWakeLock();
    this.emit();
  }

  private hasOtherActiveTransfer(self: DownloadTask): boolean {
    for (const t of this.downloads.values()) {
      if (t.key !== self.key && t.peerId === self.peerId && (t.status === 'transferring' || t.status === 'connecting')) {
        return true;
      }
    }
    return false;
  }

  /** 继续传输或重试（必须在用户点击手势内调用，以支持磁盘句柄权限恢复） */
  async retryDownload(key: string, newPeerId?: string): Promise<void> {
    const t = this.downloads.get(key);
    if (!t) return;
    this.clearReqTimer(t);

    // 1. 磁盘直写模式：在任何非用户手势 await 前先请求文件句柄写权限（跨刷新续传必需）
    let diskHandleReady = false;
    let diskActualSize = 0;
    if (t.mode === 'disk' && t.handle) {
      try {
        let perm: string = 'granted';
        if (typeof t.handle.queryPermission === 'function') {
          perm = await t.handle.queryPermission({ mode: 'readwrite' });
        }
        if (perm !== 'granted' && typeof t.handle.requestPermission === 'function') {
          perm = await t.handle.requestPermission({ mode: 'readwrite' });
        }
        if (perm === 'granted') {
          diskHandleReady = true;
          if (typeof t.handle.getFile === 'function') {
            const f = await t.handle.getFile();
            diskActualSize = f.size;
          } else {
            diskActualSize = t.committedBytes;
          }
        }
      } catch {
        diskHandleReady = false;
      }
    }

    const oldPeerId = t.peerId;
    const link = this.links.get(oldPeerId);
    link?.sendControl({ type: 'file-cancel', fileId: t.fileId, reason: '重新开始接收' });
    if (!this.hasOtherActiveTransfer(t)) {
      this.dropLink(oldPeerId, false);
    }

    // 等待之前的刷盘队列完成，确保 committedBytes 精确无竞争
    await t.ioChain.catch(() => {});
    await this.flushPending(t, true);
    if (t.mode === 'disk' && t.writable) {
      const w = t.writable;
      t.writable = undefined;
      await w.close().catch(() => {});
    }

    // 发送方刷新重新关联源文件后 peerId 会变，允许无缝切到新 peerId 续传
    if (newPeerId && newPeerId !== t.peerId) {
      const nextKey = `${t.fileId}::${newPeerId}`;
      this.downloads.delete(t.key);
      t.peerId = newPeerId;
      t.key = nextKey;
      this.downloads.set(nextKey, t);
    }

    const ttl = t.mode === 'memory' ? RESUME_TTL_MS : PERSIST_RESUME_TTL_MS;
    const withinTTL = t.updatedAt > 0 && Date.now() - t.updatedAt < ttl;
    const canResume =
      withinTTL &&
      t.status !== 'done' &&
      t.status !== 'cancelled' &&
      t.committedBytes > 0 &&
      t.committedBytes < t.size;

    t.error = undefined;
    t.speed = 0;
    t.speedSamples = [];
    t.lastChunkAt = 0;
    t.restoredFromStore = false;
    t.sessionBytes = 0;
    t.status = 'queued';
    t.updatedAt = Date.now();

    if (t.mode === 'disk' && t.handle && diskHandleReady) {
      if (canResume) {
        // 以磁盘实际已提交大小与记录值的较小者为准，杜绝强刷丢 .crswap 造成的文件空洞
        const safeOffset = Math.min(t.committedBytes, diskActualSize);
        t.committedBytes = safeOffset;
        t.sessionStartOffset = safeOffset;
        try {
          t.writable = await t.handle.createWritable({ keepExistingData: safeOffset > 0 });
          await saveTaskMeta(this.toMeta(t));
        } catch {
          // 降级到 idb / memory 从头开始
          t.mode = this.idbAvailable ? 'idb' : 'memory';
          t.handle = undefined;
          t.committedBytes = 0;
          t.sessionStartOffset = 0;
          t.nextSeq = 0;
          await deleteTask(t.fileId);
        }
      } else {
        t.committedBytes = 0;
        t.sessionStartOffset = 0;
        t.nextSeq = 0;
        try {
          t.writable = await t.handle.createWritable({ keepExistingData: false });
          await saveTaskMeta(this.toMeta(t));
        } catch {
          t.mode = this.idbAvailable ? 'idb' : 'memory';
          t.handle = undefined;
          await deleteTask(t.fileId);
        }
      }
    } else if (t.mode === 'disk') {
      // 用户拒绝或句柄失效：降级到 idb / memory 重新接收
      t.mode = this.idbAvailable ? 'idb' : 'memory';
      t.handle = undefined;
      t.committedBytes = 0;
      t.sessionStartOffset = 0;
      t.nextSeq = 0;
      await deleteTask(t.fileId);
    } else if (t.mode === 'idb') {
      if (canResume) {
        t.sessionStartOffset = t.committedBytes;
        await saveTaskMeta(this.toMeta(t));
      } else {
        t.committedBytes = 0;
        t.sessionStartOffset = 0;
        t.nextSeq = 0;
        await deleteTask(t.fileId);
        await saveTaskMeta(this.toMeta(t));
      }
    } else {
      // memory 兜底模式
      if (canResume) {
        t.sessionStartOffset = t.committedBytes;
      } else {
        t.memChunks = [];
        t.committedBytes = 0;
        t.sessionStartOffset = 0;
      }
    }

    this.emit();
    this.pumpDownloadQueue();
  }

  saveDownloadAgain(key: string): void {
    const t = this.downloads.get(key);
    if (!t || !t.blobUrl) return;
    this.saveBlobUrl(t.blobUrl, t.name);
  }

  removeDownload(key: string): void {
    const t = this.downloads.get(key);
    if (!t) return;
    this.dropLink(t.peerId, false);
    this.cleanupDownloadResources(t, true);
    void deleteTask(t.fileId);
    this.downloads.delete(key);
    this.emit();
  }

  getDownloads(): DownloadTaskView[] {
    const views: DownloadTaskView[] = [];
    const queued = Array.from(this.downloads.values()).filter((t) => t.status === 'queued');
    for (const t of this.downloads.values()) {
      const bytesTotal = t.committedBytes + t.inflightBytes + t.pendingBytes;
      const pos = t.status === 'queued' ? queued.indexOf(t) + 1 : undefined;
      const eta = t.speed > 0 && t.status === 'transferring' ? Math.max(0, (t.size - bytesTotal) / t.speed) : null;
      const ttl = t.mode === 'memory' ? RESUME_TTL_MS : PERSIST_RESUME_TTL_MS;
      const resumableStatus = t.status === 'paused' || t.status === 'interrupted' || t.status === 'error';
      views.push({
        key: t.key,
        fileId: t.fileId,
        name: t.name,
        size: t.size,
        mime: t.mime,
        peerId: t.peerId,
        status: t.status,
        queuePosition: pos,
        error: t.error,
        mode: t.mode,
        routeType: t.routeType,
        bytesTotal,
        bytesReceivedCurrent: t.sessionBytes,
        progress: t.size > 0 ? Math.min(100, (bytesTotal / t.size) * 100) : 0,
        speed: t.speed,
        etaSeconds: eta,
        blobUrl: t.blobUrl,
        canResume: resumableStatus && bytesTotal > 0 && bytesTotal < t.size && Date.now() - t.updatedAt < ttl,
        restoredFromStore: t.restoredFromStore,
        updatedAt: t.updatedAt,
      });
    }
    return views;
  }

  private saveBlobUrl(url: string, name: string): void {
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => a.remove(), 1000);
  }

  private pumpDownloadQueue(): void {
    if (this.closed) return;
    let active = 0;
    for (const t of this.downloads.values()) {
      if (t.status === 'connecting' || t.status === 'transferring') active++;
    }
    for (const t of this.downloads.values()) {
      if (active >= MAX_DOWNLOADS) break;
      if (t.status !== 'queued') continue;
      active++;
      this.beginConnectDownload(t);
    }
    this.emit();
  }

  private beginConnectDownload(t: DownloadTask): void {
    t.status = 'connecting';
    t.error = undefined;
    t.updatedAt = Date.now();
    const existing = this.links.get(t.peerId);
    if (existing && existing.connected && existing.dc?.readyState === 'open') {
      t.routeType = existing.routeType || 'host';
      this.sendFileRequest(t);
      return;
    }
    this.dropLink(t.peerId, false);
    const link = this.createLink(t.peerId, true);
    this.emit();
    void link.startOffer();
  }

  private sendFileRequest(t: DownloadTask): void {
    const link = this.links.get(t.peerId);
    if (!link || link.closed) return;
    const offset = t.committedBytes;
    t.sessionStartOffset = offset;
    t.sessionBytes = 0;
    link.sendControl({ type: 'file-request', fileId: t.fileId, offset });
    t.status = 'transferring';
    t.updatedAt = Date.now();
    this.clearReqTimer(t);
    t.reqTimer = window.setTimeout(() => {
      if (t.status === 'transferring' && t.sessionBytes === 0) {
        t.status = 'interrupted';
        t.error = '等待对端发送数据超时，请点“继续传输”重试';
        this.enqueueTaskIo(t, async () => {
          await this.flushPending(t, true);
          this.cleanupDownloadResources(t, false, true);
          this.emit();
        });
        this.updateWakeLock();
        this.emit();
      }
    }, 30_000);
  }

  private clearReqTimer(t: DownloadTask): void {
    if (t.reqTimer !== null && t.reqTimer !== undefined) {
      window.clearTimeout(t.reqTimer);
      t.reqTimer = null;
    }
  }

  private cleanupDownloadResources(t: DownloadTask, abortDisk: boolean, keepBlobs = false): void {
    this.clearReqTimer(t);
    if (t.writable) {
      const w = t.writable;
      t.writable = undefined;
      if (abortDisk) {
        w.abort().catch(() => w.close().catch(() => {}));
      } else {
        w.close().catch(() => {});
      }
    }
    if (!keepBlobs && t.blobUrl) {
      URL.revokeObjectURL(t.blobUrl);
      t.blobUrl = undefined;
    }
  }

  private cleanupExpiredResume(): void {
    let changed = false;
    for (const t of this.downloads.values()) {
      const ttl = t.mode === 'memory' ? RESUME_TTL_MS : PERSIST_RESUME_TTL_MS;
      if (
        (t.status === 'paused' || t.status === 'interrupted' || t.status === 'cancelled' || t.status === 'error') &&
        Date.now() - t.updatedAt > ttl
      ) {
        this.cleanupDownloadResources(t, false, false);
        t.memChunks = [];
        t.pendingChunks = [];
        t.pendingBytes = 0;
        t.inflightBytes = 0;
        t.committedBytes = 0;
        t.sessionBytes = 0;
        void deleteTask(t.fileId);
        changed = true;
      }
    }
    if (changed) this.emit();
  }

  // ---------------- 批量刷盘（disk / IndexedDB） ----------------

  private async writeBatch(t: DownloadTask, batch: Uint8Array[], bytes: number): Promise<boolean> {
    if (bytes === 0) return true;
    try {
      if (t.mode === 'disk') {
        if (!t.writable) return false;
        await t.writable.write(new Blob(batch));
        t.committedBytes += bytes;
        void saveTaskMeta(this.toMeta(t));
        return true;
      }

      if (t.mode === 'idb') {
        const merged = concatUint8Arrays(batch, bytes);
        const seq = t.nextSeq;
        const nextMeta: PersistedTaskMeta = {
          ...this.toMeta(t),
          bytesReceived: t.committedBytes + bytes,
          nextSeq: seq + 1,
        };
        const ok = await appendChunkAtomic(nextMeta, seq, merged);
        if (ok) {
          t.committedBytes += bytes;
          t.nextSeq = seq + 1;
          return true;
        }
        // IndexedDB 写满或异常时，降级把历史块与当前块保留在内存兜底，不中断本次接收
        const prev = await readAllChunks(t.fileId);
        t.memChunks = [...prev, merged];
        t.mode = 'memory';
        t.committedBytes += bytes;
        void deleteTask(t.fileId);
        return true;
      }

      for (const b of batch) t.memChunks.push(b);
      t.committedBytes += bytes;
      return true;
    } catch {
      return false;
    } finally {
      t.inflightBytes = Math.max(0, t.inflightBytes - bytes);
    }
  }

  private async flushPending(t: DownloadTask, force: boolean): Promise<boolean> {
    if (t.pendingBytes === 0) return true;
    if (!force && t.pendingBytes < WRITE_BATCH_BYTES) return true;

    const batch = t.pendingChunks;
    const bytes = t.pendingBytes;
    t.pendingChunks = [];
    t.pendingBytes = 0;
    t.inflightBytes += bytes;
    return this.writeBatch(t, batch, bytes);
  }

  // ---------------- 连接与信令 ----------------

  private resolveStunUrls(): string[] {
    if (this.opts.getStunConfig) {
      const cfg = this.opts.getStunConfig();
      const custom = (cfg.stunUrls || []).filter((u) => u.startsWith('stun:'));
      if (custom.length > 0) return custom;
      if (cfg.stunEnabled === false) return [];
      const port = (cfg.stunPort || '3478').trim();
      if (!port || port === '0' || port === 'off' || port === '-1') return [];
      return [`stun:${window.location.hostname}:${port}`];
    }
    const urls = this.opts.getStunUrls ? this.opts.getStunUrls() : [];
    const custom = urls.filter((u) => u.startsWith('stun:'));
    return custom.length > 0 ? custom : [`stun:${window.location.hostname}:3478`];
  }

  private createLink(remotePeerId: string, isInitiator: boolean): PeerLink {
    const stunUrls = this.resolveStunUrls();
    const link = new PeerLink(this.myPeerId, remotePeerId, stunUrls, isInitiator, {
      sendSignal: (to, data) => this.opts.sendSignal(to, data),
      onConnected: (l) => this.handleLinkConnected(l),
      onDisconnected: (l, reason) => this.handleLinkDisconnected(l, reason),
      onControl: (l, msg) => this.handleControl(l, msg),
      onBinary: (l, fileId, data) => this.handleBinary(l, fileId, data),
    });
    this.links.set(remotePeerId, link);
    return link;
  }

  private dropLink(remotePeerId: string, notifyClose: boolean): void {
    const link = this.links.get(remotePeerId);
    if (!link) return;
    this.links.delete(remotePeerId);
    link.close();
    for (const key of Array.from(this.activeUploads)) {
      if (key.startsWith(remotePeerId + ':')) this.activeUploads.delete(key);
    }
    this.pendingUploads = this.pendingUploads.filter((p) => p.link !== link);
    if (notifyClose) this.pumpPendingUploads();
  }

  async handleSignal(from: string, data: SignalData): Promise<void> {
    if (this.closed) return;
    let link = this.links.get(from);
    if (data.kind === 'offer') {
      if (!link || link.closed) {
        link = this.createLink(from, false);
      }
    } else if (!link) {
      return;
    }
    await link.handleSignal(data);
  }

  peerLeft(peerId: string): void {
    const link = this.links.get(peerId);
    if (link) {
      link.close();
      this.handleLinkDisconnected(link, '对方已离开房间');
      return;
    }
    let changed = false;
    for (const t of this.downloads.values()) {
      if (t.peerId === peerId && (t.status === 'connecting' || t.status === 'transferring')) {
        t.status = 'interrupted';
        t.error = '对方已离开房间';
        t.speed = 0;
        t.updatedAt = Date.now();
        this.enqueueTaskIo(t, async () => {
          await this.flushPending(t, true);
          this.cleanupDownloadResources(t, false, true);
          this.emit();
        });
        changed = true;
      }
    }
    if (changed) {
      this.pumpDownloadQueue();
      this.updateWakeLock();
      this.emit();
    }
  }

  private handleLinkConnected(link: PeerLink): void {
    link.routeType = link.routeType || 'host';
    for (const t of this.downloads.values()) {
      if (t.peerId === link.remotePeerId && t.status === 'connecting') {
        t.routeType = link.routeType;
        this.sendFileRequest(t);
      }
    }
    link.kickPump();
    this.emit();
  }

  private handleLinkDisconnected(link: PeerLink, reason: string): void {
    if (this.links.get(link.remotePeerId) === link) {
      this.links.delete(link.remotePeerId);
    }
    for (const t of this.downloads.values()) {
      if (t.peerId !== link.remotePeerId) continue;
      if (t.status === 'connecting' || t.status === 'transferring') {
        t.status =
          reason === 'connect-timeout' || reason.includes('直连') || reason.includes('中转')
            ? 'error'
            : 'interrupted';
        t.error =
          reason === 'connect-timeout' || reason.includes('中转')
            ? reason === 'connect-timeout'
              ? '当前网络无法点对点直连（本工具不使用中转服务器）。建议让对方连接和你同一个 WiFi，或一起改连手机热点后重试'
              : reason
            : reason || '连接中断';
        t.speed = 0;
        t.updatedAt = Date.now();
        this.enqueueTaskIo(t, async () => {
          await this.flushPending(t, true);
          this.cleanupDownloadResources(t, false, true);
          this.emit();
        });
      }
    }
    for (const key of Array.from(this.activeUploads)) {
      if (key.startsWith(link.remotePeerId + ':')) this.activeUploads.delete(key);
    }
    this.pendingUploads = this.pendingUploads.filter((p) => p.link !== link);
    this.pumpDownloadQueue();
    this.pumpPendingUploads();
    this.updateWakeLock();
    this.emit();
  }

  // ---------------- 控制与二进制帧处理 ----------------

  private handleControl(link: PeerLink, msg: ControlMessage): void {
    switch (msg.type) {
      case 'file-request': {
        const file = this.localFiles.get(msg.fileId);
        if (!file) {
          link.sendControl({ type: 'file-cancel', fileId: msg.fileId, reason: '发送方本地源文件不存在或未重新关联' });
          return;
        }
        const offset = Math.max(0, Math.min(Number(msg.offset) || 0, file.size));
        const reqKey = `${link.remotePeerId}:${msg.fileId}`;
        if (!this.activeUploads.has(reqKey)) {
          if (this.activeUploads.size >= MAX_UPLOADS) {
            this.pendingUploads.push({ link, msg, queuedAt: Date.now() });
            this.emit();
            return;
          }
          this.activeUploads.add(reqKey);
        }
        link.outgoingSessions.set(msg.fileId, {
          fileId: msg.fileId,
          file,
          cursor: offset,
          doneSending: false,
          cancelled: false,
          bytesSent: offset,
          startedAt: Date.now(),
        });
        link.sendControl({
          type: 'file-start',
          fileId: msg.fileId,
          offset,
          size: file.size,
          name: file.name,
          mime: file.type || 'application/octet-stream',
        });
        link.kickPump();
        this.emit();
        break;
      }
      case 'file-start': {
        const t = this.downloads.get(`${msg.fileId}::${link.remotePeerId}`);
        if (t) this.enqueueTaskIo(t, () => this.handleFileStart(link, t, msg));
        break;
      }
      case 'file-done': {
        const t = this.downloads.get(`${msg.fileId}::${link.remotePeerId}`);
        if (t) this.enqueueTaskIo(t, () => this.handleFileDone(link, t));
        break;
      }
      case 'file-ack': {
        const s = link.outgoingSessions.get(msg.fileId);
        if (s) {
          s.doneSending = true;
          s.bytesSent = s.file.size;
          link.outgoingSessions.delete(msg.fileId);
        }
        this.activeUploads.delete(`${link.remotePeerId}:${msg.fileId}`);
        this.pumpPendingUploads();
        this.emit();
        break;
      }
      case 'file-cancel': {
        const s = link.outgoingSessions.get(msg.fileId);
        if (s) {
          s.cancelled = true;
          link.outgoingSessions.delete(msg.fileId);
        }
        this.activeUploads.delete(`${link.remotePeerId}:${msg.fileId}`);
        for (const t of this.downloads.values()) {
          if (
            t.fileId === msg.fileId &&
            t.peerId === link.remotePeerId &&
            (t.status === 'transferring' || t.status === 'connecting')
          ) {
            t.status = 'error';
            t.error = msg.reason || '对方取消了发送';
            t.speed = 0;
            t.updatedAt = Date.now();
            this.enqueueTaskIo(t, async () => {
              await this.flushPending(t, true);
              this.cleanupDownloadResources(t, false, true);
              this.emit();
            });
            this.pumpDownloadQueue();
          }
        }
        this.pumpPendingUploads();
        this.emit();
        break;
      }
    }
  }

  private enqueueTaskIo(t: DownloadTask, job: () => Promise<void>): void {
    t.ioChain = t.ioChain.catch(() => {}).then(job).catch(() => {});
  }

  private failDownload(t: DownloadTask, reason: string, link?: PeerLink): void {
    if (t.status === 'error' || t.status === 'cancelled' || t.status === 'done') return;
    t.status = 'error';
    t.error = reason;
    t.speed = 0;
    t.updatedAt = Date.now();
    this.clearReqTimer(t);
    link?.sendControl({ type: 'file-cancel', fileId: t.fileId, reason });
    this.cleanupDownloadResources(t, false, true);
    this.pumpDownloadQueue();
    this.updateWakeLock();
    this.emit();
  }

  private pumpPendingUploads(): void {
    while (this.pendingUploads.length > 0 && this.activeUploads.size < MAX_UPLOADS) {
      const next = this.pendingUploads.shift()!;
      if (next.link.closed) continue;
      this.handleControl(next.link, next.msg);
    }
    this.emit();
  }

  private async handleFileStart(
    link: PeerLink,
    t: DownloadTask,
    msg: Extract<ControlMessage, { type: 'file-start' }>,
  ): Promise<void> {
    if (t.status === 'cancelled' || t.status === 'paused' || t.status === 'done' || t.status === 'error') return;
    if (msg.offset !== t.sessionStartOffset) {
      t.pendingChunks = [];
      t.pendingBytes = 0;
      t.committedBytes = 0;
      t.sessionStartOffset = 0;
      t.sessionBytes = 0;
      t.nextSeq = 0;
      if (t.mode === 'disk' && t.writable) {
        try {
          await t.writable.truncate(0);
          await t.writable.seek(0);
        } catch {
          this.failDownload(t, '重置本地目标文件失败，请重试', link);
          return;
        }
      } else if (t.mode === 'idb') {
        await deleteTask(t.fileId);
        await saveTaskMeta(this.toMeta(t));
      } else {
        t.memChunks = [];
      }
      if (msg.offset !== 0) {
        link.sendControl({ type: 'file-request', fileId: t.fileId, offset: 0 });
        return;
      }
    } else if (t.mode === 'disk' && t.writable) {
      try {
        await t.writable.seek(msg.offset);
      } catch {
        this.failDownload(t, '定位本地目标文件失败，请重试', link);
        return;
      }
    }
    t.status = 'transferring';
    t.size = msg.size || t.size;
    t.lastChunkAt = Date.now();
    t.updatedAt = Date.now();
    this.updateWakeLock();
    this.emit();
  }

  private handleBinary(inLink: PeerLink, fileId: string, data: Uint8Array): void {
    const t = this.downloads.get(`${fileId}::${inLink.remotePeerId}`);
    if (!t || t.status !== 'transferring') return;
    const bytes = data.byteLength;
    t.sessionBytes += bytes;
    t.lastChunkAt = Date.now();
    t.updatedAt = Date.now();
    t.speedSamples.push({ t: performance.now(), bytes });

    if (t.mode === 'memory') {
      t.memChunks.push(data);
      t.committedBytes += bytes;
      return;
    }

    // 同步收集分片，达到 4 MiB 时一次性提交到异步 IO 队列，彻底消除每 60 KiB 的 Promise 调度开销
    t.pendingChunks.push(data);
    t.pendingBytes += bytes;
    if (t.pendingBytes >= WRITE_BATCH_BYTES) {
      const batch = t.pendingChunks;
      const batchBytes = t.pendingBytes;
      t.pendingChunks = [];
      t.pendingBytes = 0;
      t.inflightBytes += batchBytes;
      this.enqueueTaskIo(t, async () => {
        if (t.status === 'cancelled' || t.status === 'error') {
          t.inflightBytes = Math.max(0, t.inflightBytes - batchBytes);
          return;
        }
        const ok = await this.writeBatch(t, batch, batchBytes);
        if (!ok && t.status === 'transferring') {
          this.failDownload(t, '写入本地缓存/磁盘失败（可能磁盘空间不足或权限受限）', inLink);
        }
      });
    }
  }

  private async handleFileDone(link: PeerLink, t: DownloadTask): Promise<void> {
    if (t.status === 'done' || t.status === 'cancelled' || t.status === 'paused' || t.status === 'error') return;
    this.clearReqTimer(t);

    const total = t.committedBytes + t.pendingBytes;
    if (total !== t.size) {
      await this.flushPending(t, true);
      t.status = 'error';
      t.error = `文件不完整（收到 ${formatBytes(total)}，应为 ${formatBytes(t.size)}），可点击继续传输`;
      t.speed = 0;
      t.updatedAt = Date.now();
      this.cleanupDownloadResources(t, false, true);
      this.pumpDownloadQueue();
      this.updateWakeLock();
      this.emit();
      return;
    }

    try {
      if (t.mode === 'disk' && t.writable) {
        const ok = await this.flushPending(t, true);
        if (!ok) throw new Error('flush failed');
        await t.writable.close();
        t.writable = undefined;
        void deleteTask(t.fileId);
      } else if (t.mode === 'idb') {
        // 读取已持久化的分块 + 内存里未满 2MiB 的最后尾块，合并生成下载文件并清理 IndexedDB
        const tailChunks = t.pendingChunks;
        t.pendingChunks = [];
        t.pendingBytes = 0;
        const stored = t.nextSeq > 0 ? await readAllChunks(t.fileId) : [];
        const blob = new Blob([...stored, ...tailChunks], { type: t.mime });
        t.committedBytes = total;
        t.blobUrl = URL.createObjectURL(blob);
        this.saveBlobUrl(t.blobUrl, t.name);
        void deleteTask(t.fileId);
      } else {
        const blob = new Blob(t.memChunks, { type: t.mime });
        t.blobUrl = URL.createObjectURL(blob);
        t.memChunks = [];
        this.saveBlobUrl(t.blobUrl, t.name);
      }
      link.sendControl({ type: 'file-ack', fileId: t.fileId });
      t.status = 'done';
      t.speed = 0;
      t.updatedAt = Date.now();
      setTimeout(() => {
        if (this.links.get(link.remotePeerId) === link && !this.hasActiveTransferOnLink(link)) {
          link.close();
          if (this.links.get(link.remotePeerId) === link) this.links.delete(link.remotePeerId);
        }
      }, 1500);
    } catch {
      t.status = 'error';
      t.error = '写入文件失败，请重试';
      t.speed = 0;
      this.cleanupDownloadResources(t, false, true);
    }
    this.pumpDownloadQueue();
    this.updateWakeLock();
    this.emit();
  }

  private hasActiveTransferOnLink(link: PeerLink): boolean {
    for (const t of this.downloads.values()) {
      if (t.peerId === link.remotePeerId && (t.status === 'transferring' || t.status === 'connecting')) return true;
    }
    return link.outgoingSessions.size > 0;
  }

  // ---------------- 速度计算与屏幕常亮 ----------------

  private tickStats(): void {
    if (this.closed) return;
    const now = performance.now();
    const wallNow = Date.now();
    for (const t of this.downloads.values()) {
      if (t.status !== 'transferring') {
        t.speed = 0;
        continue;
      }
      if (t.lastChunkAt > 0 && wallNow - t.lastChunkAt > 30_000) {
        t.status = 'interrupted';
        t.error = '传输长时间无响应，请点击“继续传输”重试';
        t.speed = 0;
        t.updatedAt = wallNow;
        this.enqueueTaskIo(t, async () => {
          await this.flushPending(t, true);
          this.cleanupDownloadResources(t, false, true);
          this.emit();
        });
        if (!this.hasOtherActiveTransfer(t)) this.dropLink(t.peerId, false);
        this.pumpDownloadQueue();
        continue;
      }
      t.speedSamples = t.speedSamples.filter((s) => now - s.t <= 2000);
      if (t.speedSamples.length >= 2) {
        const first = t.speedSamples[0];
        const last = t.speedSamples[t.speedSamples.length - 1];
        const dt = (last.t - first.t) / 1000;
        const sumBytes = t.speedSamples.reduce((acc, s, i) => (i === 0 ? 0 : acc + s.bytes), 0);
        t.speed = dt > 0.05 ? sumBytes / dt : 0;
      } else {
        t.speed = 0;
      }
    }
    this.emit();
    this.updateWakeLock();
  }

  hasActiveTransfer(): boolean {
    if (this.activeUploads.size > 0) return true;
    for (const t of this.downloads.values()) {
      if (t.status === 'connecting' || t.status === 'transferring') return true;
    }
    return false;
  }

  private updateWakeLock(): void {
    const hasActive =
      Array.from(this.downloads.values()).some((t) => t.status === 'connecting' || t.status === 'transferring') ||
      this.activeUploads.size > 0;
    const nav = navigator as Navigator & { wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> } };
    if (hasActive && !this.wakeLock && nav.wakeLock && document.visibilityState === 'visible') {
      nav.wakeLock
        .request('screen')
        .then((lock) => {
          this.wakeLock = lock;
          if (!hasActive) void this.releaseWakeLock();
        })
        .catch(() => {});
    } else if (!hasActive && this.wakeLock) {
      void this.releaseWakeLock();
    }
  }

  private async releaseWakeLock(): Promise<void> {
    const lock = this.wakeLock;
    this.wakeLock = null;
    if (lock) {
      try {
        await lock.release();
      } catch {
        // ignore
      }
    }
  }

  private lastUploadSample = new Map<string, { bytes: number; t: number; speed: number }>();

  getOutgoingForFileWithSpeed(fileId: string): OutgoingPeerView[] {
    const base = this.getOutgoingForFile(fileId);
    const now = performance.now();
    return base.map((b) => {
      const key = `${fileId}::${b.peerId}`;
      const prev = this.lastUploadSample.get(key);
      let speed = prev?.speed || 0;
      if (!prev || now - prev.t >= 500 || b.done) {
        speed = prev && now > prev.t ? ((b.bytesSent - prev.bytes) / (now - prev.t)) * 1000 : 0;
        this.lastUploadSample.set(key, { bytes: b.bytesSent, t: now, speed });
      }
      return { ...b, speed: b.done ? 0 : speed };
    });
  }

  getPendingUploadCount(): number {
    return this.pendingUploads.length;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    document.removeEventListener('visibilitychange', this.onVisibility);
    if (this.statsTimer !== null) window.clearInterval(this.statsTimer);
    if (this.cleanupTimer !== null) window.clearInterval(this.cleanupTimer);
    for (const t of this.downloads.values()) {
      // 注意：页面卸载/切换房间时不删除 IndexedDB 断点，方便下次回来继续续传
      this.cleanupDownloadResources(t, false);
      if (t.blobUrl) URL.revokeObjectURL(t.blobUrl);
    }
    this.downloads.clear();
    for (const link of this.links.values()) link.close();
    this.links.clear();
    this.localFiles.clear();
    void this.releaseWakeLock();
    this.listeners.clear();
  }
}
