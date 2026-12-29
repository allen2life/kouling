import { useEffect, useRef, useState } from 'react';
import { fetchServerFileBlob, triggerBlobDownload } from '../api';
import { formatBytes } from '../p2p/protocol';
import type { Message } from '../types';

export default function FileCard({
  message,
  holeId,
  onError,
}: {
  message: Message;
  holeId: string;
  onError: (msg: string) => void;
}) {
  const isImage = Boolean(message.meta.isImage);
  const size = Number(message.meta.size || 0);
  const width = Number(message.meta.w || 0);
  const height = Number(message.meta.h || 0);
  const [imgUrl, setImgUrl] = useState<string | null>(null);
  const [imgLoading, setImgLoading] = useState(isImage);
  const [imgFailed, setImgFailed] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [zoom, setZoom] = useState(false);
  const previewBlobRef = useRef<Blob | null>(null);
  const lightboxRef = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    if (!isImage) return;
    let alive = true;
    let localUrl: string | null = null;
    setImgLoading(true);
    setImgFailed(false);
    fetchServerFileBlob(holeId, message.id)
      .then((blob) => {
        if (!alive) return;
        previewBlobRef.current = blob;
        localUrl = URL.createObjectURL(blob);
        setImgUrl(localUrl);
      })
      .catch(() => {
        if (alive) setImgFailed(true);
      })
      .finally(() => {
        if (alive) setImgLoading(false);
      });
    return () => {
      alive = false;
      previewBlobRef.current = null;
      if (localUrl) URL.revokeObjectURL(localUrl);
    };
  }, [holeId, message.id, isImage]);

  useEffect(() => {
    if (!zoom) return;
    const dialog = lightboxRef.current;
    if (!dialog) return;
    if (!dialog.open) {
      try {
        dialog.showModal();
      } catch {
        // ignore
      }
    }
    const onClose = () => setZoom(false);
    dialog.addEventListener('close', onClose);

    let cleanupOutside: (() => void) | undefined;
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      let downOutside = false;
      const isOutside = (e: PointerEvent) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      const onDown = (e: PointerEvent) => {
        downOutside = isOutside(e);
      };
      const onUp = (e: PointerEvent) => {
        if (downOutside && isOutside(e)) dialog.close();
        downOutside = false;
      };
      dialog.addEventListener('pointerdown', onDown);
      dialog.addEventListener('pointerup', onUp);
      cleanupOutside = () => {
        dialog.removeEventListener('pointerdown', onDown);
        dialog.removeEventListener('pointerup', onUp);
      };
    }

    return () => {
      dialog.removeEventListener('close', onClose);
      cleanupOutside?.();
      if (dialog.open) dialog.close();
    };
  }, [zoom]);

  const download = async () => {
    if (downloading) return;
    if (previewBlobRef.current) {
      triggerBlobDownload(previewBlobRef.current, message.content);
      return;
    }
    setDownloading(true);
    try {
      const blob = await fetchServerFileBlob(holeId, message.id);
      triggerBlobDownload(blob, message.content);
    } catch (err) {
      onError((err as Error)?.message || '图片下载失败');
    } finally {
      setDownloading(false);
    }
  };

  if (isImage) {
    return (
      <div className="space-y-2">
        {imgLoading ? (
          <div className="h-36 w-52 max-w-full rounded-lg bg-gray-100 animate-pulse flex items-center justify-center text-xs text-gray-400">
            加载图片中…
          </div>
        ) : imgUrl && !imgFailed ? (
          <button
            type="button"
            onClick={() => setZoom(true)}
            className="block rounded-lg overflow-hidden bg-gray-50 border border-gray-100 hover:opacity-95 transition-opacity focus:outline-none focus:ring-2 focus:ring-primary"
            title="点击放大预览"
          >
            <img
              src={imgUrl}
              alt={message.content}
              className="max-h-[260px] w-auto max-w-full object-contain rounded-lg"
            />
          </button>
        ) : (
          <div className="rounded-lg bg-gray-50 border border-gray-200 px-3 py-2 text-xs text-gray-500">
            图片预览加载失败，可点击下方按钮下载原图
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2 text-xs text-gray-500">
          <span className="truncate max-w-[220px] sm:max-w-sm" title={message.content}>
            {message.content}
          </span>
          {size > 0 && <span>· {formatBytes(size)}</span>}
          {width > 0 && height > 0 && (
            <span>
              · {width}×{height}
            </span>
          )}
          <button
            type="button"
            onClick={() => void download()}
            disabled={downloading}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-gray-100 hover:bg-gray-200 text-gray-700 disabled:opacity-60 transition-colors"
            title="下载原图"
          >
            <DownloadIcon />
            <span>{downloading ? '下载中…' : '下载'}</span>
          </button>
        </div>

        {zoom && imgUrl && (
          <dialog
            ref={lightboxRef}
            {...({ closedby: 'any' } as Record<string, string>)}
            aria-label={`放大预览 ${message.content}`}
            className="wh-lightbox"
          >
            <div className="relative flex items-center justify-center">
              <img
                src={imgUrl}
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

  // 兜底兼容历史遗留的非图片文件记录
  return (
    <div className="flex items-center justify-between gap-3 p-2.5 bg-gray-50 rounded-lg border border-gray-200">
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium text-gray-800 truncate" title={message.content}>
          {message.content}
        </div>
        <div className="text-xs text-gray-500 mt-0.5">{formatBytes(size)}</div>
      </div>
      <button
        type="button"
        onClick={() => void download()}
        disabled={downloading}
        className="shrink-0 px-3 py-1 rounded bg-primary hover:bg-opacity-90 disabled:opacity-60 text-white text-xs font-medium"
      >
        {downloading ? '下载中…' : '下载'}
      </button>
    </div>
  );
}

function DownloadIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="w-3.5 h-3.5"
      aria-hidden="true"
    >
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" y1="15" x2="12" y2="3" />
    </svg>
  );
}
