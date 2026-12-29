import { useEffect, useRef, useState } from 'react';
import type { P2PManager, DownloadTaskView } from '../p2p/P2PManager';
import { supportsSavePicker } from '../p2p/P2PManager';
import { formatBytes, formatEta, formatSpeed } from '../p2p/protocol';
import type { Message } from '../types';

interface Props {
  message: Message;
  p2p: P2PManager;
  myPeerId: string;
  onlinePeers: { peerId: string; tag: string }[];
  sentFileIds: Set<string>;
  memoryLimit: number;
  onBindPeer: (msgId: number, peerId: string) => Promise<void>;
  onMarkSent: (fileId: string) => void;
  onError: (msg: string) => void;
}

export default function P2PFileCard({
  message,
  p2p,
  myPeerId,
  onlinePeers,
  sentFileIds,
  memoryLimit,
  onBindPeer,
  onMarkSent,
  onError,
}: Props) {
  const fileId = message.meta.fileId || '';
  const size = Number(message.meta.size || 0);
  const mime = message.meta.mime || 'application/octet-stream';
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lightboxRef = useRef<HTMLDialogElement | null>(null);
  const [binding, setBinding] = useState(false);
  const [confirmLarge, setConfirmLarge] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!previewUrl) return;
    const dialog = lightboxRef.current;
    if (!dialog) return;
    if (!dialog.open) {
      try {
        dialog.showModal();
      } catch {
        // ignore
      }
    }
    const onClose = () => setPreviewUrl(null);
    dialog.addEventListener('close', onClose);
    return () => {
      dialog.removeEventListener('close', onClose);
      if (dialog.open) dialog.close();
    };
  }, [previewUrl]);

  const senderPeerId = message.peerId;
  const hasLocal = p2p.hasLocalFile(fileId);
  const isMine = senderPeerId === myPeerId || hasLocal || sentFileIds.has(fileId);
  const senderOnline = Boolean(senderPeerId) && onlinePeers.some((p) => p.peerId === senderPeerId);

  const allDownloads = p2p.getDownloads().filter((d) => d.fileId === fileId);
  const task: DownloadTaskView | undefined =
    allDownloads.find((d) => d.peerId === senderPeerId) ||
    allDownloads.sort((a, b) => b.updatedAt - a.updatedAt)[0];

  const outgoing = p2p.getOutgoingForFileWithSpeed(fileId);

  const startDownload = async (toDisk: boolean) => {
    if (!senderPeerId) return;
    try {
      await p2p.startDownload({ fileId, name: message.content, size, mime, peerId: senderPeerId, toDisk });
    } catch (err) {
      onError((err as Error)?.message || '无法启动点对点接收');
    }
  };

  const handleClickDownload = (toDisk: boolean) => {
    if (!toDisk && size > memoryLimit && !supportsSavePicker()) {
      setConfirmLarge(true);
      return;
    }
    void startDownload(toDisk);
  };

  const handlePickSource = async (file: File | undefined) => {
    if (!file) return;
    if (file.name !== message.content || file.size !== size) {
      if (
        !window.confirm(
          `选择的文件（${file.name}，${formatBytes(file.size)}）与卡片原文件（${message.content}，${formatBytes(size)}）不完全一致，仍要继续关联吗？`,
        )
      ) {
        return;
      }
    }
    setBinding(true);
    try {
      p2p.registerLocalFile(fileId, file);
      await onBindPeer(message.id, myPeerId);
      onMarkSent(fileId);
    } catch (err) {
      p2p.unregisterLocalFile(fileId);
      onError((err as Error)?.message || '关联失败');
    } finally {
      setBinding(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const renderDownloadStatus = (t: DownloadTaskView) => {
    if (t.status === 'queued') {
      return (
        <div className="mt-2.5 text-xs text-indigo-700 bg-indigo-50 rounded-lg px-3 py-2 flex items-center justify-between">
          <span>排队中（第 {t.queuePosition || 1} 位），同时最多下载 2 个文件…</span>
          <button
            type="button"
            onClick={() => p2p.cancelDownload(t.key)}
            className="text-gray-500 hover:text-red-600 ml-2"
          >
            取消
          </button>
        </div>
      );
    }
    if (t.status === 'connecting') {
      return (
        <div className="mt-2.5 rounded-lg bg-indigo-50 px-3 py-2 text-xs text-indigo-700 flex items-center justify-between gap-2">
          <span className="flex items-center gap-2">
            <span className="inline-block w-3.5 h-3.5 border-2 border-indigo-400 border-t-indigo-700 rounded-full animate-spin shrink-0" />
            正在直连对方浏览器（仅 STUN 打洞，不走中转）…
          </span>
          <button
            type="button"
            onClick={() => p2p.cancelDownload(t.key)}
            className="text-gray-500 hover:text-red-600 shrink-0"
          >
            取消
          </button>
        </div>
      );
    }
    if (t.status === 'error' || t.status === 'interrupted') {
      const isNetFail =
        t.error && (t.error.includes('直连') || t.error.includes('中转') || t.error.includes('WiFi'));
      return (
        <div className="mt-2.5 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2.5 text-xs text-amber-800 space-y-2">
          <p className="font-medium text-amber-900">
            {t.status === 'interrupted' ? '传输中断' : '直连失败'}
          </p>
          <p>
            {isNetFail
              ? t.error
              : t.error ||
                '当前网络无法点对点直连（本工具不使用中转服务器）。建议双方连接同一 WiFi 或同一手机热点后重试。'}
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void p2p.retryDownload(t.key, senderPeerId || undefined)}
              disabled={!senderOnline}
              className="px-3 py-1 rounded bg-amber-600 text-white font-medium hover:bg-amber-700 disabled:opacity-50"
            >
              {t.canResume && t.bytesTotal > 0 ? `继续传输（从 ${formatBytes(t.bytesTotal)}）` : '重试'}
            </button>
            <button
              type="button"
              onClick={() => p2p.removeDownload(t.key)}
              className="px-3 py-1 rounded bg-white text-gray-600 border border-gray-200"
            >
              关闭提示
            </button>
          </div>
        </div>
      );
    }
    if (t.status === 'paused') {
      return (
        <div className="mt-2.5 rounded-lg bg-amber-50/80 border border-amber-200 p-3 text-xs space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-amber-900">
              {t.restoredFromStore
                ? `已恢复上次断点 ${t.progress.toFixed(1)}%`
                : `已暂停 ${t.progress.toFixed(1)}%`}
            </span>
            <span className="text-gray-600">
              {formatBytes(t.bytesTotal)} / {formatBytes(t.size)}
            </span>
          </div>
          <div className="h-2 rounded-full bg-white overflow-hidden">
            <div
              className="h-full bg-amber-500 transition-all duration-300"
              style={{ width: `${t.progress}%` }}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void p2p.retryDownload(t.key, senderPeerId || undefined)}
                disabled={!senderOnline}
                className="px-3 py-1 rounded bg-primary hover:bg-opacity-90 text-white font-medium disabled:opacity-50 transition-colors"
              >
                {t.bytesTotal > 0 ? `继续传输（从 ${formatBytes(t.bytesTotal)}）` : '继续传输'}
              </button>
              <button
                type="button"
                onClick={() => p2p.cancelDownload(t.key)}
                className="px-2.5 py-1 rounded bg-white text-gray-600 hover:text-red-600 border border-gray-200"
              >
                取消并清除缓存
              </button>
            </div>
            {!senderOnline && (
              <span className="text-[11px] text-amber-700">等待发送方上线后即可续传</span>
            )}
          </div>
        </div>
      );
    }
    if (t.status === 'transferring') {
      return (
        <div className="mt-2.5 rounded-lg bg-indigo-50/70 border border-indigo-100 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs mb-1.5">
            <span className="font-medium text-indigo-700">
              传输中 {t.progress.toFixed(1)}%
              {t.routeType && (
                <span className="ml-1.5 text-indigo-500">
                  （{t.routeType === 'host' ? '同局域网直连' : '公网打洞直连'}）
                </span>
              )}
            </span>
            <span className="text-gray-600">
              {formatSpeed(t.speed)} · {formatEta(t.etaSeconds)}
            </span>
          </div>
          <div className="h-2 rounded-full bg-white overflow-hidden">
            <div
              className="h-full bg-primary transition-all duration-300"
              style={{ width: `${t.progress}%` }}
            />
          </div>
          <div className="mt-1.5 flex items-center justify-between text-[11px] text-gray-500">
            <span>
              {formatBytes(t.bytesTotal)} / {formatBytes(t.size)}
            </span>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => p2p.pauseDownload(t.key)}
                className="text-amber-700 hover:underline font-medium"
              >
                暂停
              </button>
              <button
                type="button"
                onClick={() => p2p.cancelDownload(t.key)}
                className="text-red-600 hover:underline"
              >
                取消
              </button>
            </div>
          </div>
        </div>
      );
    }
    if (t.status === 'done') {
      return (
        <div className="mt-2.5 rounded-lg bg-emerald-50 border border-emerald-100 px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2">
          <span className="text-emerald-700 font-medium">
            ✓ 接收完成{t.mode === 'disk' ? '（已直接写入磁盘）' : ''}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {t.mode !== 'disk' && t.blobUrl && (
              <>
                <button
                  type="button"
                  onClick={() => p2p.saveDownloadAgain(t.key)}
                  className="px-2.5 py-1 rounded bg-white text-primary border border-indigo-200 hover:bg-indigo-50"
                >
                  再次保存
                </button>
                {mime.startsWith('image/') && (
                  <button
                    type="button"
                    onClick={() => setPreviewUrl(t.blobUrl!)}
                    className="px-2.5 py-1 rounded bg-white text-primary border border-indigo-200 hover:bg-indigo-50"
                  >
                    预览图片
                  </button>
                )}
              </>
            )}
            <button
              type="button"
              onClick={() => void p2p.retryDownload(t.key, senderPeerId || undefined)}
              className="text-gray-500 hover:text-primary"
            >
              重新接收
            </button>
          </div>
        </div>
      );
    }
    if (t.status === 'cancelled') {
      return (
        <div className="mt-2.5 flex items-center justify-between text-xs text-gray-500 bg-gray-50 rounded-lg px-3 py-2">
          <span>已取消接收</span>
          <button
            type="button"
            onClick={() => void p2p.retryDownload(t.key, senderPeerId || undefined)}
            className="text-primary font-medium hover:underline"
          >
            重新接收
          </button>
        </div>
      );
    }
    return null;
  };

  return (
    <div className="rounded-lg bg-gray-50/70 border border-gray-200/80 p-3">
      {/* 头部信息：文件名、大小、P2P 标签与状态 */}
      <div className="flex flex-wrap items-start justify-between gap-2.5">
        <div className="flex items-start gap-2.5 min-w-0 flex-1">
          <div
            className="w-9 h-9 shrink-0 rounded-lg bg-indigo-50 text-primary flex items-center justify-center text-lg"
            aria-hidden="true"
          >
            ⚡
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium text-gray-800 break-all" title={message.content}>
              {message.content}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-gray-500">
              <span>{formatBytes(size)}</span>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-indigo-50 text-primary text-[11px] font-medium">
                ⚡ 浏览器点对点直传
              </span>
              {!isMine && (
                <span className="inline-flex items-center gap-1 text-[11px]">
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${senderOnline ? 'bg-emerald-500' : 'bg-gray-400'}`}
                  />
                  <span className={senderOnline ? 'text-emerald-600' : 'text-gray-500'}>
                    {senderOnline ? '发送方在线' : '发送方离线'}
                  </span>
                </span>
              )}
            </div>
          </div>
        </div>

        {/* 接收方主操作按钮 */}
        {!isMine && senderOnline && (!task || task.status === 'cancelled') && (
          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => handleClickDownload(false)}
              className="px-3.5 py-1.5 rounded-lg bg-primary hover:bg-opacity-90 text-white text-xs font-medium transition-colors"
            >
              下载
            </button>
            {supportsSavePicker() && size > 5 * 1024 * 1024 && (
              <button
                type="button"
                onClick={() => handleClickDownload(true)}
                className="px-2.5 py-1.5 rounded-lg bg-white text-primary hover:bg-indigo-50 text-xs font-medium border border-indigo-200 transition-colors"
              >
                直存磁盘
              </button>
            )}
          </div>
        )}
      </div>

      {/* 发送方视角 */}
      {isMine ? (
        <div className="mt-2.5 pt-2.5 border-t border-gray-200/70 text-xs space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-gray-600">
              {senderPeerId === myPeerId && hasLocal
                ? '等待对方接收 · 请保持页面打开'
                : hasLocal
                  ? '已关联本地源文件，可供接收'
                  : '页面已刷新，需重新关联源文件才能继续分享'}
            </span>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={binding}
              className="px-2.5 py-1 rounded bg-white border border-gray-200 text-primary hover:bg-indigo-50 text-xs transition-colors"
            >
              {binding ? '关联中…' : hasLocal ? '重新选择源文件' : '重新关联源文件'}
            </button>
          </div>
          {outgoing.length > 0 && (
            <div className="space-y-1.5">
              {outgoing.map((o) => (
                <div key={o.peerId} className="bg-white rounded p-2 border border-gray-100">
                  <div className="flex justify-between text-gray-600 mb-1">
                    <span>正在发送给对方</span>
                    <span>
                      {o.done ? '已发完' : `${o.progress.toFixed(0)}% · ${formatSpeed(o.speed)}`}
                    </span>
                  </div>
                  <div className="h-1.5 bg-gray-100 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-primary transition-all"
                      style={{ width: `${o.progress}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        /* 接收方状态与进度 */
        <div>
          {!senderOnline && !task && (
            <p className="mt-2 text-xs text-gray-500">
              点对点直传需发送方保持页面在线。可联系对方重新打开此树洞或重新关联源文件。
            </p>
          )}
          {task && renderDownloadStatus(task)}
        </div>
      )}

      <input
        ref={fileInputRef}
        type="file"
        className="hidden"
        onChange={(e) => void handlePickSource(e.target.files?.[0])}
      />

      {confirmLarge && (
        <div className="mt-2.5 rounded-lg bg-amber-50 border border-amber-200 p-3 text-xs text-amber-900 space-y-2">
          <p>
            当前浏览器不支持直接写入硬盘，大文件（{formatBytes(size)}）会暂存内存可能导致卡顿。建议使用桌面端 Chrome/Edge，或确认继续。
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => {
                setConfirmLarge(false);
                void startDownload(false);
              }}
              className="px-3 py-1 rounded bg-amber-600 text-white"
            >
              确认继续
            </button>
            <button
              type="button"
              onClick={() => setConfirmLarge(false)}
              className="px-3 py-1 rounded bg-white text-gray-600 border border-gray-200"
            >
              取消
            </button>
          </div>
        </div>
      )}

      {previewUrl && (
        <dialog
          ref={lightboxRef}
          {...({ closedby: 'any' } as Record<string, string>)}
          aria-label={`预览 ${message.content}`}
          className="wh-lightbox"
        >
          <div className="relative flex items-center justify-center">
            <img
              src={previewUrl}
              alt={message.content}
              className="max-w-[92vw] max-h-[88dvh] object-contain rounded-lg shadow-2xl"
            />
            <button
              type="button"
              onClick={() => lightboxRef.current?.close()}
              aria-label="关闭预览"
              className="fixed top-4 right-4 w-10 h-10 rounded-full bg-black/60 hover:bg-black/80 text-white text-2xl leading-none flex items-center justify-center"
            >
              ×
            </button>
          </div>
        </dialog>
      )}
    </div>
  );
}
