import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { burnSound, type BurnSkin } from './burnAudio';
import { parseInkPayload, renderDecodedInk } from './inkCodec';
import InkDissolveCanvas, { prefersReducedMotion } from './InkDissolveCanvas';

interface BurnRevealOverlayProps {
  text: string;
  format?: 'text' | 'ink';
  senderTag?: string;
  skin?: BurnSkin;
  soundEnabled: boolean;
  /** full: 焚语秘境全屏中央浮现；modal: 聊天室内居中沉浸卡片 */
  mode?: 'modal' | 'full';
  onFinished: () => void;
}

const PAUSE_CHARS = new Set([',', '，', '。', '.', '?', '？', '!', '！', ';', '；', '\n']);

export default function BurnRevealOverlay({
  text,
  format = 'text',
  senderTag,
  skin = 'midnight',
  soundEnabled,
  mode = 'modal',
  onFinished,
}: BurnRevealOverlayProps) {
  const [displayedLen, setDisplayedLen] = useState(0);
  const [phase, setPhase] = useState<'revealing' | 'countdown' | 'dissolving'>('revealing');
  const [remainMs, setRemainMs] = useState(0);
  const [totalCountdownMs, setTotalCountdownMs] = useState(5000);
  const [dissolveRunId, setDissolveRunId] = useState(0);
  const [dissolveSnapshot, setDissolveSnapshot] = useState<HTMLCanvasElement | null>(null);

  const revealTimerRef = useRef<number | null>(null);
  const revealRafRef = useRef<number | null>(null);
  const countdownIntervalRef = useRef<number | null>(null);
  const inkCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const finishedRef = useRef(false);

  const isInk = format === 'ink';
  const decodedInk = useMemo(() => (isInk ? parseInkPayload(text) : null), [isInk, text]);
  const chars = useMemo(() => (isInk ? [] : Array.from(text)), [isInk, text]);
  const totalChars = chars.length;

  const isParchment = skin === 'parchment';
  const inkColor = isParchment ? '#231f1a' : '#f1e7d0';

  const triggerDissolve = useCallback(() => {
    if (revealTimerRef.current !== null) {
      window.clearTimeout(revealTimerRef.current);
      revealTimerRef.current = null;
    }
    if (revealRafRef.current !== null) {
      cancelAnimationFrame(revealRafRef.current);
      revealRafRef.current = null;
    }
    if (countdownIntervalRef.current !== null) {
      window.clearInterval(countdownIntervalRef.current);
      countdownIntervalRef.current = null;
    }
    // 手写模式先拍下完整画布快照（即使在回放中途点「立即焚毁」也能直接化屑）
    if (isInk && inkCanvasRef.current) {
      const src = inkCanvasRef.current;
      const snap = document.createElement('canvas');
      snap.width = src.width;
      snap.height = src.height;
      const sctx = snap.getContext('2d');
      if (sctx) sctx.drawImage(src, 0, 0);
      setDissolveSnapshot(snap);
    } else {
      setDissolveSnapshot(null);
    }
    setPhase((prev) => {
      if (prev === 'dissolving') return prev;
      setDissolveRunId((n) => n + 1);
      return 'dissolving';
    });
  }, [isInk]);

  // 1. 显影（文字逐字 / 手写按笔顺回放）+ 自适应阅读倒计时
  useEffect(() => {
    finishedRef.current = false;
    setDissolveSnapshot(null);
    const reduced = prefersReducedMotion();

    const readingMs = isInk
      ? Math.max(5000, Math.min(12000, 4000 + (decodedInk?.strokes.length ?? 0) * 180))
      : Math.max(4500, Math.min(12000, totalChars * 160));
    setTotalCountdownMs(readingMs);

    const startCountdown = () => {
      setPhase('countdown');
      const endAt = Date.now() + readingMs;
      setRemainMs(readingMs);
      countdownIntervalRef.current = window.setInterval(() => {
        const left = Math.max(0, endAt - Date.now());
        setRemainMs(left);
        if (left <= 0) {
          triggerDissolve();
        }
      }, 100);
    };

    const cleanup = () => {
      if (revealTimerRef.current !== null) {
        window.clearTimeout(revealTimerRef.current);
        revealTimerRef.current = null;
      }
      if (revealRafRef.current !== null) {
        cancelAnimationFrame(revealRafRef.current);
        revealRafRef.current = null;
      }
      if (countdownIntervalRef.current !== null) {
        window.clearInterval(countdownIntervalRef.current);
        countdownIntervalRef.current = null;
      }
    };

    if (isInk) {
      if (!decodedInk) {
        startCountdown();
        return cleanup;
      }
      const canvas = inkCanvasRef.current;
      if (!canvas) {
        startCountdown();
        return cleanup;
      }
      const rect = canvas.getBoundingClientRect();
      const width = Math.max(120, Math.round(rect.width || 560));
      const height = Math.max(120, Math.round(rect.height || 300));
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        startCountdown();
        return cleanup;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const pad = mode === 'full' ? 28 : 18;

      if (reduced) {
        ctx.clearRect(0, 0, width, height);
        renderDecodedInk(ctx, decodedInk, width, height, inkColor, pad);
        startCountdown();
        return cleanup;
      }

      setPhase('revealing');
      const totalPts = decodedInk.totalPoints;
      // 自适应回放时长：少笔慢一些有仪式感，超多笔控制在 6.5s 内看完
      const replayMs = Math.max(1200, Math.min(6500, totalPts * 18));
      const startTime = performance.now();

      const frame = (now: number) => {
        const progress = Math.min(1, (now - startTime) / replayMs);
        const budget = Math.max(1, Math.round(progress * totalPts));
        ctx.clearRect(0, 0, width, height);
        renderDecodedInk(ctx, decodedInk, width, height, inkColor, pad, budget);
        burnSound.playScratch(soundEnabled);

        if (progress < 1) {
          revealRafRef.current = requestAnimationFrame(frame);
        } else {
          revealRafRef.current = null;
          startCountdown();
        }
      };
      revealRafRef.current = requestAnimationFrame(frame);
      return cleanup;
    }

    if (reduced || totalChars === 0) {
      setDisplayedLen(totalChars);
      startCountdown();
    } else {
      setPhase('revealing');
      setDisplayedLen(0);
      let idx = 0;

      const step = () => {
        idx += 1;
        setDisplayedLen(idx);
        burnSound.playScratch(soundEnabled);

        if (idx < totalChars) {
          const ch = chars[idx - 1];
          const base = totalChars > 180 ? 22 : totalChars > 80 ? 38 : 60;
          const delay = PAUSE_CHARS.has(ch) ? base * 3.4 : base + Math.random() * 28;
          revealTimerRef.current = window.setTimeout(step, delay);
        } else {
          startCountdown();
        }
      };

      revealTimerRef.current = window.setTimeout(step, 320);
    }

    return cleanup;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, isInk, decodedInk, totalChars, inkColor, mode, triggerDissolve]);

  const handleDissolveComplete = useCallback(() => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    onFinished();
  }, [onFinished]);

  const visibleText = chars.slice(0, displayedLen).join('');
  const progressPct = totalCountdownMs > 0 ? Math.max(0, Math.min(100, (remainMs / totalCountdownMs) * 100)) : 0;

  if (mode === 'full') {
    return (
      <div className="fixed inset-0 z-40 flex flex-col items-center justify-center p-6 sm:p-12">
        <div className="relative w-full max-w-4xl min-h-[260px] flex items-center justify-center">
          {phase !== 'dissolving' ? (
            <div className="w-full text-center space-y-6">
              {senderTag && (
                <div
                  className={`text-xs tracking-widest uppercase ${
                    isParchment ? 'text-amber-900/60' : 'text-amber-200/60'
                  }`}
                >
                  来自 {senderTag} 的{isInk ? '手写阅后即焚密信' : '阅后即焚密信'}
                </div>
              )}
              {isInk ? (
                decodedInk ? (
                  <canvas
                    ref={inkCanvasRef}
                    aria-label="手写密信显影"
                    className="w-full h-[56vh] mx-auto block"
                  />
                ) : (
                  <p className="text-sm opacity-70 py-12">手写笔迹格式异常，无法显影</p>
                )
              ) : (
                <p
                  className="wh-pre-wrap text-2xl sm:text-3xl leading-relaxed tracking-wide max-h-[58vh] overflow-y-auto px-2 select-text"
                  style={{
                    color: inkColor,
                    fontFamily:
                      '"LXGW WenKai", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", serif',
                  }}
                >
                  {visibleText}
                  {phase === 'revealing' && (
                    <span
                      className={`inline-block w-1.5 h-6 ml-1 rounded-full animate-pulse align-middle ${
                        isParchment ? 'bg-amber-900/80' : 'bg-amber-200/80'
                      }`}
                    />
                  )}
                </p>
              )}

              <div className="flex flex-col items-center gap-3 pt-2">
                {phase === 'countdown' && (
                  <div className="w-48 h-1 rounded-full overflow-hidden bg-current/15">
                    <div
                      className={`h-full transition-all duration-100 ease-linear ${
                        isParchment ? 'bg-amber-800/70' : 'bg-amber-300/80'
                      }`}
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                )}
                <div className="flex items-center gap-4 text-xs">
                  {phase === 'countdown' && (
                    <span className={isParchment ? 'text-amber-900/65' : 'text-amber-100/65'}>
                      {Math.ceil(remainMs / 1000)} 秒后化灰消散
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={triggerDissolve}
                    className={`px-4 py-1.5 rounded-full border text-xs font-medium transition-colors ${
                      isParchment
                        ? 'border-amber-900/30 text-amber-950 hover:bg-amber-900/10'
                        : 'border-amber-200/30 text-amber-100 hover:bg-amber-200/15'
                    }`}
                  >
                    立即焚毁
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <InkDissolveCanvas
              text={isInk ? null : text}
              sourceCanvas={isInk ? dissolveSnapshot : null}
              runId={dissolveRunId}
              inkColor={inkColor}
              soundEnabled={soundEnabled}
              className="w-full h-[60vh]"
              onComplete={handleDissolveComplete}
            />
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/75 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="阅后即焚密信"
    >
      <div
        className={`relative w-full max-w-xl rounded-2xl shadow-2xl border overflow-hidden transition-colors ${
          isParchment
            ? 'bg-[#f6eedb] border-amber-900/20 text-[#231f1a]'
            : 'bg-[#171923] border-amber-200/15 text-[#f1e7d0]'
        }`}
      >
        <div className="px-5 py-3 border-b border-current/10 flex items-center justify-between text-xs opacity-75">
          <span>
            🔥 {senderTag ? `来自 ${senderTag} 的${isInk ? '手写火漆密信' : '火漆密信'}` : '阅后即焚密信'} · 服务端已销毁
          </span>
          <span>
            {phase === 'countdown'
              ? `${Math.ceil(remainMs / 1000)}s 后焚毁`
              : phase === 'dissolving'
                ? '正在焚毁…'
                : '正在显影…'}
          </span>
        </div>

        <div className="relative min-h-[240px] max-h-[65vh] flex items-center justify-center p-4 sm:p-6 overflow-y-auto">
          {phase !== 'dissolving' ? (
            isInk ? (
              decodedInk ? (
                <canvas
                  ref={inkCanvasRef}
                  aria-label="手写密信显影"
                  className="w-full h-[260px] sm:h-[320px] block"
                />
              ) : (
                <p className="text-sm opacity-70">手写笔迹格式异常，无法显影</p>
              )
            ) : (
              <p
                className="wh-pre-wrap text-lg sm:text-xl leading-relaxed text-center select-text w-full"
                style={{
                  color: inkColor,
                  fontFamily:
                    '"LXGW WenKai", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", serif',
                }}
              >
                {visibleText}
                {phase === 'revealing' && (
                  <span
                    className={`inline-block w-1.5 h-5 ml-1 rounded-full animate-pulse align-middle ${
                      isParchment ? 'bg-amber-900/80' : 'bg-amber-200/80'
                    }`}
                  />
                )}
              </p>
            )
          ) : (
            <InkDissolveCanvas
              text={isInk ? null : text}
              sourceCanvas={isInk ? dissolveSnapshot : null}
              runId={dissolveRunId}
              inkColor={inkColor}
              fontSize={20}
              soundEnabled={soundEnabled}
              className={isInk ? 'w-full h-[260px] sm:h-[320px]' : 'w-full h-[220px]'}
              onComplete={handleDissolveComplete}
            />
          )}
        </div>

        {phase !== 'dissolving' && (
          <div className="px-5 py-3 border-t border-current/10 flex items-center justify-between gap-3">
            <div className="flex-1 h-1.5 rounded-full overflow-hidden bg-current/10">
              <div
                className={`h-full transition-all duration-100 ease-linear ${
                  isParchment ? 'bg-amber-800/75' : 'bg-amber-400/80'
                }`}
                style={{ width: phase === 'countdown' ? `${progressPct}%` : '100%' }}
              />
            </div>
            <button
              type="button"
              onClick={triggerDissolve}
              className="shrink-0 px-3.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-medium transition-colors"
            >
              立即焚毁
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
