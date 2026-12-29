import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef } from 'react';
import { burnSound } from './burnAudio';
import { renderSmoothStroke, type RawInkPoint, type RawInkStroke } from './inkCodec';

export interface InkPadHandle {
  getStrokes: () => RawInkStroke[];
  undo: () => number;
  clear: () => void;
  /** 生成当前画布的离屏快照，供墨屑消散动画直接采样 */
  snapshotCanvas: () => HTMLCanvasElement | null;
}

interface InkPadCanvasProps {
  inkColor: string;
  soundEnabled: boolean;
  disabled?: boolean;
  baseWidth?: number;
  className?: string;
  onStrokeStart?: () => void;
  onStrokeEnd?: (strokeCount: number) => void;
  onStrokesChange?: (strokeCount: number) => void;
}

function toRenderPoints(points: RawInkPoint[]) {
  const out = new Array<{ x: number; y: number; pressure: number; dt: number }>(points.length);
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    out[i] = {
      x: p.x,
      y: p.y,
      pressure: p.pressure,
      dt: i === 0 ? 0 : Math.max(1, p.time - points[i - 1].time),
    };
  }
  return out;
}

const InkPadCanvas = forwardRef<InkPadHandle, InkPadCanvasProps>(function InkPadCanvas(
  {
    inkColor,
    soundEnabled,
    disabled = false,
    baseWidth = 3.2,
    className = '',
    onStrokeStart,
    onStrokeEnd,
    onStrokesChange,
  },
  ref,
) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const staticCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const activeCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const strokesRef = useRef<RawInkStroke[]>([]);
  const activeStrokeRef = useRef<RawInkStroke | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const sizeRef = useRef<{ w: number; h: number; dpr: number }>({ w: 300, h: 300, dpr: 1 });

  const redrawStatic = useCallback(() => {
    const canvas = staticCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const { w, h } = sizeRef.current;
    ctx.clearRect(0, 0, w, h);
    for (const s of strokesRef.current) {
      renderSmoothStroke(ctx, toRenderPoints(s.points), s.baseWidth, inkColor, 1);
    }
  }, [inkColor]);

  const redrawActive = useCallback(() => {
    const canvas = activeCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const { w, h } = sizeRef.current;
    ctx.clearRect(0, 0, w, h);
    const active = activeStrokeRef.current;
    if (active) {
      renderSmoothStroke(ctx, toRenderPoints(active.points), active.baseWidth, inkColor, 1);
    }
  }, [inkColor]);

  // 切换皮肤墨色时仅重绘底层已落定笔画
  useEffect(() => {
    redrawStatic();
    redrawActive();
  }, [inkColor, redrawStatic, redrawActive]);

  // 高分屏尺寸同步（setTransform 避免反复 scale 累加）
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const resize = () => {
      const rect = container.getBoundingClientRect();
      const w = Math.max(120, Math.round(rect.width));
      const h = Math.max(120, Math.round(rect.height));
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      sizeRef.current = { w, h, dpr };

      for (const el of [staticCanvasRef.current, activeCanvasRef.current]) {
        if (!el) continue;
        el.width = Math.round(w * dpr);
        el.height = Math.round(h * dpr);
        const ctx = el.getContext('2d');
        if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
      redrawStatic();
      redrawActive();
    };

    resize();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    ro?.observe(container);
    window.addEventListener('resize', resize);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', resize);
    };
  }, [redrawStatic, redrawActive]);

  useImperativeHandle(
    ref,
    () => ({
      getStrokes: () => strokesRef.current,
      undo: () => {
        if (strokesRef.current.length === 0) return 0;
        strokesRef.current.pop();
        redrawStatic();
        const count = strokesRef.current.length;
        onStrokesChange?.(count);
        return count;
      },
      clear: () => {
        strokesRef.current = [];
        activeStrokeRef.current = null;
        activePointerIdRef.current = null;
        redrawStatic();
        redrawActive();
        onStrokesChange?.(0);
      },
      snapshotCanvas: () => {
        const staticEl = staticCanvasRef.current;
        const activeEl = activeCanvasRef.current;
        if (!staticEl || !activeEl) return null;
        const snap = document.createElement('canvas');
        snap.width = staticEl.width;
        snap.height = staticEl.height;
        const ctx = snap.getContext('2d');
        if (!ctx) return null;
        ctx.drawImage(staticEl, 0, 0);
        ctx.drawImage(activeEl, 0, 0);
        return snap;
      },
    }),
    [redrawStatic, redrawActive, onStrokesChange],
  );

  const getLocalPoint = (e: React.PointerEvent<HTMLCanvasElement>): RawInkPoint => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
      pressure: e.pointerType === 'pen' && e.pressure > 0 ? e.pressure : 0.5,
      time: performance.now(),
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (disabled) return;
    // 仅响应主键或单指，避免多指误画
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if (activePointerIdRef.current !== null) return;

    activePointerIdRef.current = e.pointerId;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore capture errors
    }

    const pt = getLocalPoint(e);
    activeStrokeRef.current = { points: [pt], baseWidth };
    onStrokeStart?.();
    burnSound.playScratch(soundEnabled);
    redrawActive();
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (disabled) return;
    if (activePointerIdRef.current !== e.pointerId || !activeStrokeRef.current) return;

    const pt = getLocalPoint(e);
    const pts = activeStrokeRef.current.points;
    const prev = pts[pts.length - 1];
    if (prev && Math.hypot(pt.x - prev.x, pt.y - prev.y) < 0.8) return;

    pts.push(pt);
    burnSound.playScratch(soundEnabled);
    redrawActive();
  };

  const finishStroke = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    activePointerIdRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }

    const active = activeStrokeRef.current;
    activeStrokeRef.current = null;

    if (active && active.points.length > 0) {
      strokesRef.current.push(active);
      const staticCtx = staticCanvasRef.current?.getContext('2d');
      if (staticCtx) {
        renderSmoothStroke(staticCtx, toRenderPoints(active.points), active.baseWidth, inkColor, 1);
      } else {
        redrawStatic();
      }
      redrawActive();
      const count = strokesRef.current.length;
      onStrokesChange?.(count);
      onStrokeEnd?.(count);
    } else {
      redrawActive();
    }
  };

  return (
    <div
      ref={containerRef}
      className={`relative w-full h-full touch-none select-none overflow-hidden ${className}`}
    >
      <canvas
        ref={staticCanvasRef}
        aria-hidden="true"
        className="absolute inset-0 w-full h-full pointer-events-none"
      />
      <canvas
        ref={activeCanvasRef}
        aria-label="手写密信画板"
        role="img"
        className={`absolute inset-0 w-full h-full touch-none ${
          disabled ? 'cursor-default pointer-events-none' : 'cursor-crosshair'
        }`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishStroke}
        onPointerCancel={finishStroke}
      />
    </div>
  );
});

export default InkPadCanvas;
