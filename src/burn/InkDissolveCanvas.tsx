import { useEffect, useRef } from 'react';
import { burnSound } from './burnAudio';

interface InkParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  baseAlpha: number;
  delay: number;
  wobbleSpeed: number;
  wobbleOffset: number;
}

const MAX_PARTICLES = 2800;

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string[] {
  const paragraphs = text.split('\n');
  const lines: string[] = [];
  for (const para of paragraphs) {
    if (!para) {
      lines.push('');
      continue;
    }
    let line = '';
    for (const ch of para) {
      const test = line + ch;
      if (ctx.measureText(test).width > maxWidth && line) {
        lines.push(line);
        line = ch;
      } else {
        line = test;
      }
    }
    if (line) lines.push(line);
  }
  return lines;
}

interface InkDissolveCanvasProps {
  /** 需要化作墨屑飘散的文本；传 sourceCanvas 时可为 null */
  text?: string | null;
  /** 可选：直接从离屏画布快照（如手写笔迹）采样消散 */
  sourceCanvas?: HTMLCanvasElement | null;
  /** 每次变化都会重新触发一次消散动画 */
  runId: number;
  inkColor?: string;
  fontSize?: number;
  durationMs?: number;
  soundEnabled?: boolean;
  className?: string;
  onComplete?: () => void;
}

export default function InkDissolveCanvas({
  text = null,
  sourceCanvas = null,
  runId,
  inkColor = '#1f2336',
  fontSize,
  durationMs = 1750,
  soundEnabled = true,
  className = '',
  onComplete,
}: InkDissolveCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  useEffect(() => {
    const hasText = Boolean(text && text.trim());
    if (!hasText && !sourceCanvas) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const reduced = prefersReducedMotion();
    let rafId: number | null = null;
    let timerId: number | null = null;
    let cancelled = false;

    const rect = canvas.getBoundingClientRect();
    const width = Math.max(120, Math.round(rect.width || window.innerWidth));
    const height = Math.max(80, Math.round(rect.height || window.innerHeight));
    const dpr = Math.min(2, window.devicePixelRatio || 1);

    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    let left = 0;
    let top = 0;
    let boxW = width;
    let boxH = height;

    if (sourceCanvas) {
      // 按比例居中贴合绘制快照
      const srcW = Math.max(1, sourceCanvas.width);
      const srcH = Math.max(1, sourceCanvas.height);
      const scale = Math.min(width / srcW, height / srcH);
      const drawW = srcW * scale;
      const drawH = srcH * scale;
      const dx = (width - drawW) / 2;
      const dy = (height - drawH) / 2;
      ctx.drawImage(sourceCanvas, dx, dy, drawW, drawH);
      left = Math.max(0, Math.floor(dx));
      top = Math.max(0, Math.floor(dy));
      boxW = Math.min(width - left, Math.ceil(drawW));
      boxH = Math.min(height - top, Math.ceil(drawH));
    } else {
      const resolvedFontSize =
        fontSize ?? (width < 480 ? 20 : width < 768 ? 24 : 30);
      const lineHeight = resolvedFontSize * 1.55;
      const maxWidth = Math.max(100, Math.min(720, width - 48));

      ctx.save();
      ctx.font = `${resolvedFontSize}px "LXGW WenKai", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", serif`;
      ctx.fillStyle = inkColor;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      const lines = wrapCanvasText(ctx, text!, maxWidth);
      const maxVisibleLines = Math.max(1, Math.floor((height - 24) / lineHeight));
      const renderLines = lines.slice(0, maxVisibleLines);
      const totalHeight = renderLines.length * lineHeight;
      const startY = height / 2 - totalHeight / 2 + lineHeight / 2;

      let maxMeasured = 0;
      for (let i = 0; i < renderLines.length; i++) {
        const line = renderLines[i];
        ctx.fillText(line, width / 2, startY + i * lineHeight);
        const w = ctx.measureText(line).width;
        if (w > maxMeasured) maxMeasured = w;
      }
      ctx.restore();

      const halfW = Math.max(40, maxMeasured / 2);
      const pad = 16;
      left = Math.max(0, Math.floor(width / 2 - halfW - pad));
      top = Math.max(0, Math.floor(startY - lineHeight / 2 - pad));
      boxW = Math.min(width - left, Math.ceil(halfW * 2 + pad * 2));
      boxH = Math.min(height - top, Math.ceil(totalHeight + pad * 2));
    }

    burnSound.playAbsorb(soundEnabled);

    // 尊重 prefers-reduced-motion：仅做 200ms 轻柔淡出，不跑高密度粒子
    if (reduced) {
      canvas.style.transition = 'opacity 200ms ease-out';
      canvas.style.opacity = '1';
      rafId = requestAnimationFrame(() => {
        if (!cancelled) canvas.style.opacity = '0';
      });
      timerId = window.setTimeout(() => {
        if (cancelled) return;
        ctx.clearRect(0, 0, width, height);
        canvas.style.transition = '';
        canvas.style.opacity = '1';
        onCompleteRef.current?.();
      }, 220);
      return () => {
        cancelled = true;
        if (rafId !== null) cancelAnimationFrame(rafId);
        if (timerId !== null) window.clearTimeout(timerId);
        canvas.style.transition = '';
        canvas.style.opacity = '1';
      };
    }

    let particles: InkParticle[] = [];
    try {
      const imgData = ctx.getImageData(
        Math.floor(left * dpr),
        Math.floor(top * dpr),
        Math.max(1, Math.floor(boxW * dpr)),
        Math.max(1, Math.floor(boxH * dpr)),
      );
      const data = imgData.data;
      const pw = imgData.width;
      const ph = imgData.height;
      // 大画布手写快照适度加大采样步长，避免主线程卡顿
      const baseStep = Math.max(1, Math.round(dpr));
      const areaFactor = pw * ph > 900_000 ? 2 : 1;
      const step = baseStep * areaFactor;
      const raw: { x: number; y: number; alpha: number; normX: number }[] = [];

      for (let py = 0; py < ph; py += step) {
        for (let px = 0; px < pw; px += step) {
          const alpha = data[(py * pw + px) * 4 + 3];
          if (alpha > 45) {
            raw.push({
              x: left + px / dpr,
              y: top + py / dpr,
              alpha,
              normX: px / Math.max(1, pw),
            });
          }
        }
      }

      const stride = raw.length > MAX_PARTICLES ? raw.length / MAX_PARTICLES : 1;
      for (let i = 0; i < raw.length; i += stride) {
        const pt = raw[Math.floor(i)];
        particles.push({
          x: pt.x,
          y: pt.y,
          vx: (Math.random() - 0.35) * 0.14,
          vy: -(0.06 + Math.random() * 0.18),
          size: (0.8 + Math.random() * 0.9) * (pt.alpha / 255),
          baseAlpha: pt.alpha / 255,
          delay: Math.min(0.45, pt.normX * 0.32 + Math.random() * 0.16),
          wobbleSpeed: 0.002 + Math.random() * 0.003,
          wobbleOffset: Math.random() * Math.PI * 2,
        });
      }
    } catch {
      particles = [];
    }

    if (particles.length === 0) {
      timerId = window.setTimeout(() => {
        if (!cancelled) onCompleteRef.current?.();
      }, 220);
      return () => {
        cancelled = true;
        if (timerId !== null) window.clearTimeout(timerId);
      };
    }

    const startTime = performance.now();
    const tick = (now: number) => {
      if (cancelled) return;
      const progress = Math.min(1, (now - startTime) / durationMs);
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = inkColor;

      for (let i = 0; i < particles.length; i++) {
        const p = particles[i];
        if (progress < p.delay) {
          ctx.globalAlpha = p.baseAlpha;
          ctx.fillRect(p.x - p.size * 0.5, p.y - p.size * 0.5, p.size, p.size);
          continue;
        }
        const localP = (progress - p.delay) / (1 - p.delay);
        p.vx += 0.009 + Math.sin(now * p.wobbleSpeed + p.wobbleOffset) * 0.012;
        p.vy -= 0.014 + Math.cos(now * p.wobbleSpeed * 0.8 + p.wobbleOffset) * 0.006;
        p.vx *= 0.985;
        p.vy *= 0.985;
        p.x += p.vx;
        p.y += p.vy;

        const alpha = p.baseAlpha * Math.max(0, 1 - Math.pow(localP, 1.35));
        const size = p.size * Math.max(0.25, 1 - localP * 0.55);
        if (alpha > 0.01) {
          ctx.globalAlpha = alpha;
          ctx.fillRect(p.x - size * 0.5, p.y - size * 0.5, size, size);
        }
      }
      ctx.globalAlpha = 1;

      if (progress < 1) {
        rafId = requestAnimationFrame(tick);
      } else {
        ctx.clearRect(0, 0, width, height);
        onCompleteRef.current?.();
      }
    };

    rafId = requestAnimationFrame(tick);

    return () => {
      cancelled = true;
      if (rafId !== null) cancelAnimationFrame(rafId);
      if (timerId !== null) window.clearTimeout(timerId);
    };
  }, [text, sourceCanvas, runId, inkColor, fontSize, durationMs, soundEnabled]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className={`pointer-events-none ${className}`}
    />
  );
}
