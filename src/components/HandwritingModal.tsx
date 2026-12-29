import React, { useCallback, useEffect, useRef, useState } from 'react';

interface Point {
  x: number;
  y: number;
  pressure: number;
  time: number;
}

interface Stroke {
  points: Point[];
  color: string;
  baseWidth: number;
}

interface HandwritingModalProps {
  isOpen: boolean;
  sending: boolean;
  onClose: () => void;
  onSend: (file: File) => Promise<boolean>;
}

const INK_COLORS = [
  { label: '黑色', value: '#1f2937' },
  { label: '深蓝', value: '#1d4ed8' },
  { label: '朱红', value: '#dc2626' },
];

const BRUSH_SIZES = [
  { label: '细', value: 2.2 },
  { label: '中', value: 3.6 },
  { label: '粗', value: 5.4 },
];

const EXPORT_PADDING = 32;
const EXPORT_MAX_DIM = 1600;
const EXPORT_BG_COLOR = '#ffffff';
const MIN_EXPORT_SIZE = 120;

function calculateStrokeWidth(current: Point, prev: Point | null, baseWidth: number): number {
  if (!prev) return baseWidth;
  const dist = Math.hypot(current.x - prev.x, current.y - prev.y);
  const timeDiff = Math.max(1, current.time - prev.time);
  const speed = dist / timeDiff;

  const pressureFactor = current.pressure > 0 ? current.pressure * 1.4 : 1.0;
  const speedFactor = Math.max(0.4, Math.min(1.6, 1.2 - speed * 0.15));

  return Math.max(1.2, baseWidth * pressureFactor * speedFactor);
}

function renderStroke(ctx: CanvasRenderingContext2D, stroke: Stroke): void {
  const { points } = stroke;
  if (points.length === 0) return;

  ctx.save();
  ctx.strokeStyle = stroke.color;
  ctx.fillStyle = stroke.color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (points.length === 1) {
    const p = points[0];
    const radius = (p.pressure > 0 ? p.pressure * stroke.baseWidth : stroke.baseWidth) / 2;
    ctx.beginPath();
    ctx.arc(p.x, p.y, Math.max(1.2, radius), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

  if (points.length === 2) {
    const [p0, p1] = points;
    ctx.lineWidth = calculateStrokeWidth(p1, p0, stroke.baseWidth);
    ctx.beginPath();
    ctx.moveTo(p0.x, p0.y);
    ctx.lineTo(p1.x, p1.y);
    ctx.stroke();
    ctx.restore();
    return;
  }

  // 补齐起点到首个中点的小段，避免落笔处缺口
  const firstMidX = (points[0].x + points[1].x) / 2;
  const firstMidY = (points[0].y + points[1].y) / 2;
  ctx.lineWidth = calculateStrokeWidth(points[1], points[0], stroke.baseWidth);
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  ctx.lineTo(firstMidX, firstMidY);
  ctx.stroke();

  // 中间段使用二次贝塞尔曲线平滑，并按速度与压力动态调节粗细
  for (let i = 1; i < points.length - 1; i++) {
    const pPrev = points[i - 1];
    const pCurr = points[i];
    const pNext = points[i + 1];

    const mid1X = (pPrev.x + pCurr.x) / 2;
    const mid1Y = (pPrev.y + pCurr.y) / 2;
    const mid2X = (pCurr.x + pNext.x) / 2;
    const mid2Y = (pCurr.y + pNext.y) / 2;

    ctx.lineWidth = calculateStrokeWidth(pCurr, pPrev, stroke.baseWidth);
    ctx.beginPath();
    ctx.moveTo(mid1X, mid1Y);
    ctx.quadraticCurveTo(pCurr.x, pCurr.y, mid2X, mid2Y);
    ctx.stroke();
  }

  // 补齐最后中点到终点的小段，避免收笔处截断
  const lastIdx = points.length - 1;
  const lastMidX = (points[lastIdx - 1].x + points[lastIdx].x) / 2;
  const lastMidY = (points[lastIdx - 1].y + points[lastIdx].y) / 2;
  ctx.lineWidth = calculateStrokeWidth(points[lastIdx], points[lastIdx - 1], stroke.baseWidth);
  ctx.beginPath();
  ctx.moveTo(lastMidX, lastMidY);
  ctx.lineTo(points[lastIdx].x, points[lastIdx].y);
  ctx.stroke();

  ctx.restore();
}

function exportStrokesToPngFile(strokes: Stroke[]): Promise<File | null> {
  if (strokes.length === 0) {
    return Promise.resolve(null);
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxBrush = 0;

  for (const stroke of strokes) {
    if (stroke.baseWidth > maxBrush) {
      maxBrush = stroke.baseWidth;
    }
    for (const p of stroke.points) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }
  }

  if (minX === Infinity) {
    return Promise.resolve(null);
  }

  // 留白覆盖最大可能笔锋半径，防止边缘笔画被裁切
  const brushMargin = Math.ceil(maxBrush * 1.4);
  const pad = EXPORT_PADDING + brushMargin;
  const rawWidth = maxX - minX + pad * 2;
  const rawHeight = maxY - minY + pad * 2;
  const contentWidth = Math.max(MIN_EXPORT_SIZE, rawWidth);
  const contentHeight = Math.max(MIN_EXPORT_SIZE, rawHeight);

  let scale = 1;
  let exportWidth = contentWidth;
  let exportHeight = contentHeight;
  if (exportWidth > EXPORT_MAX_DIM || exportHeight > EXPORT_MAX_DIM) {
    scale = Math.min(EXPORT_MAX_DIM / exportWidth, EXPORT_MAX_DIM / exportHeight);
    exportWidth *= scale;
    exportHeight *= scale;
  }

  const offscreen = document.createElement('canvas');
  offscreen.width = Math.round(exportWidth);
  offscreen.height = Math.round(exportHeight);
  const ctx = offscreen.getContext('2d');
  if (!ctx) {
    return Promise.resolve(null);
  }

  ctx.fillStyle = EXPORT_BG_COLOR;
  ctx.fillRect(0, 0, offscreen.width, offscreen.height);

  // 字迹小于最小导出尺寸时居中放置
  const offsetX = (contentWidth - (maxX - minX)) / 2 - minX;
  const offsetY = (contentHeight - (maxY - minY)) / 2 - minY;

  ctx.save();
  ctx.scale(scale, scale);
  ctx.translate(offsetX, offsetY);
  for (const stroke of strokes) {
    renderStroke(ctx, stroke);
  }
  ctx.restore();

  return new Promise((resolve) => {
    offscreen.toBlob((blob) => {
      if (!blob) {
        resolve(null);
        return;
      }
      resolve(
        new File([blob], `handwriting-${Date.now()}.png`, {
          type: 'image/png',
          lastModified: Date.now(),
        }),
      );
    }, 'image/png');
  });
}

export default function HandwritingModal({
  isOpen,
  sending,
  onClose,
  onSend,
}: HandwritingModalProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const strokesRef = useRef<Stroke[]>([]);
  const currentStrokeRef = useRef<Stroke | null>(null);
  const isDrawingRef = useRef(false);
  const activePointerIdRef = useRef<number | null>(null);
  const sendingRef = useRef(sending);
  const onCloseRef = useRef(onClose);
  sendingRef.current = sending;
  onCloseRef.current = onClose;

  const [inkColor, setInkColor] = useState(INK_COLORS[0].value);
  const [brushSize, setBrushSize] = useState(BRUSH_SIZES[1].value);
  const [strokeCount, setStrokeCount] = useState(0);

  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const rect = canvas.getBoundingClientRect();
    ctx.clearRect(0, 0, rect.width, rect.height);

    for (const stroke of strokesRef.current) {
      renderStroke(ctx, stroke);
    }
    if (currentStrokeRef.current) {
      renderStroke(ctx, currentStrokeRef.current);
    }
  }, []);

  const syncCanvasSize = useCallback(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const rect = container.getBoundingClientRect();
    const width = Math.max(1, Math.floor(rect.width));
    const height = Math.max(1, Math.floor(rect.height));
    const dpr = window.devicePixelRatio || 1;

    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;

    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    redraw();
  }, [redraw]);

  useEffect(() => {
    if (!isOpen) return;

    syncCanvasSize();
    const container = containerRef.current;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && container) {
      resizeObserver = new ResizeObserver(() => {
        syncCanvasSize();
      });
      resizeObserver.observe(container);
    }
    window.addEventListener('resize', syncCanvasSize);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !sendingRef.current) {
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      document.body.style.overflow = prevOverflow;
      resizeObserver?.disconnect();
      window.removeEventListener('resize', syncCanvasSize);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, syncCanvasSize]);

  const clearStrokes = useCallback(() => {
    strokesRef.current = [];
    currentStrokeRef.current = null;
    isDrawingRef.current = false;
    activePointerIdRef.current = null;
    setStrokeCount(0);
    redraw();
  }, [redraw]);

  const getCanvasPoint = (e: React.PointerEvent<HTMLCanvasElement>): Point => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
      pressure: e.pressure > 0 ? e.pressure : 0.5,
      time: performance.now(),
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (sending || isDrawingRef.current) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    isDrawingRef.current = true;
    activePointerIdRef.current = e.pointerId;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // 忽略部分浏览器的指针捕获异常
    }

    currentStrokeRef.current = {
      points: [getCanvasPoint(e)],
      color: inkColor,
      baseWidth: brushSize,
    };
    redraw();
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current || activePointerIdRef.current !== e.pointerId || !currentStrokeRef.current) {
      return;
    }

    currentStrokeRef.current.points.push(getCanvasPoint(e));
    redraw();
  };

  const handlePointerEnd = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current || activePointerIdRef.current !== e.pointerId) return;

    isDrawingRef.current = false;
    activePointerIdRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // 忽略指针释放异常
    }

    if (currentStrokeRef.current && currentStrokeRef.current.points.length > 0) {
      strokesRef.current.push(currentStrokeRef.current);
      currentStrokeRef.current = null;
      setStrokeCount(strokesRef.current.length);
    }
    redraw();
  };

  const handleUndo = () => {
    if (sending || strokesRef.current.length === 0) return;
    strokesRef.current.pop();
    setStrokeCount(strokesRef.current.length);
    redraw();
  };

  const handleSend = async () => {
    if (sending || strokesRef.current.length === 0) return;

    const file = await exportStrokesToPngFile(strokesRef.current);
    if (!file) {
      alert('导出手写图片失败，请重试');
      return;
    }

    const ok = await onSend(file);
    if (ok) {
      clearStrokes();
      onClose();
    }
  };

  if (!isOpen) return null;

  const hasStrokes = strokeCount > 0;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="手写板"
      className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-2 sm:p-4"
    >
      <div className="bg-white rounded-xl shadow-xl w-full max-w-3xl h-[82dvh] max-h-[680px] flex flex-col overflow-hidden">
        {/* 标题栏 */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100">
          <div className="flex items-center gap-2">
            <h2 className="text-base font-semibold text-gray-800">手写板</h2>
            <span className="text-xs text-gray-400">支持触控笔、手指和鼠标</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={sending}
            className="min-w-[28px] min-h-[28px] inline-flex items-center justify-center rounded-lg text-gray-400 hover:text-gray-700 hover:bg-gray-100 text-xl leading-none disabled:opacity-50"
            aria-label="关闭"
            title="关闭"
          >
            ×
          </button>
        </div>

        {/* 画笔工具条 */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 bg-gray-50 border-b border-gray-100">
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-1.5">
              {INK_COLORS.map((color) => (
                <button
                  key={color.value}
                  type="button"
                  title={color.label}
                  aria-label={`墨色：${color.label}`}
                  onClick={() => setInkColor(color.value)}
                  className={`w-6 h-6 rounded-full border-2 transition-transform ${
                    inkColor === color.value
                      ? 'border-primary scale-110'
                      : 'border-white shadow-sm hover:scale-105'
                  }`}
                  style={{ backgroundColor: color.value }}
                />
              ))}
            </div>

            <div className="h-4 w-px bg-gray-300" />

            <div className="flex items-center gap-1">
              {BRUSH_SIZES.map((size) => (
                <button
                  key={size.value}
                  type="button"
                  onClick={() => setBrushSize(size.value)}
                  className={`px-2 py-0.5 text-xs rounded transition-colors ${
                    brushSize === size.value
                      ? 'bg-primary text-white'
                      : 'bg-white text-gray-600 border border-gray-200 hover:bg-gray-100'
                  }`}
                >
                  {size.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleUndo}
              disabled={!hasStrokes || sending}
              className="flex items-center gap-1 px-2.5 py-1 text-xs rounded border border-gray-200 bg-white text-gray-600 hover:bg-gray-100 disabled:opacity-40 disabled:cursor-not-allowed"
              title="撤销上一笔"
            >
              <UndoIcon />
              <span>撤销</span>
            </button>
            <button
              type="button"
              onClick={clearStrokes}
              disabled={!hasStrokes || sending}
              className="flex items-center gap-1 px-2.5 py-1 text-xs rounded border border-gray-200 bg-white text-gray-600 hover:bg-gray-100 disabled:opacity-40 disabled:cursor-not-allowed"
              title="清空画板"
            >
              <TrashIcon />
              <span>清空</span>
            </button>
          </div>
        </div>

        {/* 画布区域 */}
        <div ref={containerRef} className="relative flex-1 bg-white overflow-hidden">
          {!hasStrokes && (
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none select-none px-4 text-center">
              <span className="text-sm text-gray-300">在此书写或涂鸦，发送后将以图片形式传入树洞</span>
            </div>
          )}
          <canvas
            ref={canvasRef}
            className={`block w-full h-full touch-none select-none ${
              sending ? 'cursor-wait' : 'cursor-crosshair'
            }`}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerEnd}
            onPointerCancel={handlePointerEnd}
          />
        </div>

        {/* 底部操作栏 */}
        <div className="flex items-center justify-end gap-2 px-4 py-3 border-t border-gray-100 bg-gray-50">
          <button
            type="button"
            onClick={onClose}
            disabled={sending}
            className="px-4 py-1.5 text-sm rounded-lg border border-gray-300 bg-white text-gray-700 hover:bg-gray-100 disabled:opacity-50"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => void handleSend()}
            disabled={!hasStrokes || sending}
            className={`px-4 py-1.5 text-sm rounded-lg text-white font-medium transition-colors ${
              !hasStrokes || sending
                ? 'bg-gray-300 cursor-not-allowed'
                : 'bg-primary hover:bg-opacity-90'
            }`}
          >
            {sending ? '发送中...' : '发送手写'}
          </button>
        </div>
      </div>
    </div>
  );
}

function UndoIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="w-3.5 h-3.5" aria-hidden="true">
      <path d="M9 14L4 9l5-5" />
      <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="w-3.5 h-3.5" aria-hidden="true">
      <polyline points="3 6 5 6 21 6" />
      <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
      <path d="M10 11v6M14 11v6" />
      <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
    </svg>
  );
}
