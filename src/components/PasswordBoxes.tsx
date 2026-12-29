import { useEffect, useRef, useState } from 'react';
import { SEGMENT_MAX_LEN, splitPastedPassphrase } from '../pwd';

interface Props {
  values: [string, string, string];
  onChange: (v: [string, string, string]) => void;
  onSubmit?: () => void;
  highlight?: boolean;
  autoFocus?: boolean;
  variant?: 'classic' | 'card';
}

const DELIMITER_RE = /[.。·]/;

function clampSegment(raw: string): { cleaned: string; hadDot: boolean; truncated: boolean } {
  const withoutDot = raw.replace(/\./g, '');
  const hadDot = withoutDot !== raw;
  const chars = Array.from(withoutDot);
  const truncated = chars.length > SEGMENT_MAX_LEN;
  return {
    cleaned: chars.slice(0, SEGMENT_MAX_LEN).join(''),
    hadDot,
    truncated,
  };
}

export default function PasswordBoxes({
  values,
  onChange,
  onSubmit,
  highlight,
  autoFocus,
  variant = 'classic',
}: Props) {
  const refs = useRef<(HTMLInputElement | null)[]>([]);
  const composingIdxRef = useRef<number | null>(null);
  const [composingVal, setComposingVal] = useState<[string | null, string | null, string | null]>([
    null,
    null,
    null,
  ]);
  const [revealed, setRevealed] = useState(false);
  const [hint, setHint] = useState('');
  const hintTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (hintTimerRef.current !== null) window.clearTimeout(hintTimerRef.current);
    };
  }, []);

  const flashHint = (msg: string) => {
    setHint(msg);
    if (hintTimerRef.current !== null) window.clearTimeout(hintTimerRef.current);
    hintTimerRef.current = window.setTimeout(() => {
      setHint('');
      hintTimerRef.current = null;
    }, 2800);
  };

  const commitPart = (idx: number, raw: string, jumpOnDelim = false) => {
    let source = raw;
    let shouldJump = false;
    if (jumpOnDelim && DELIMITER_RE.test(source)) {
      shouldJump = true;
      source = source.replace(/[.。·]/g, '');
    }
    const { cleaned, hadDot, truncated } = clampSegment(source);
    if (truncated) {
      flashHint(`每段最多 ${SEGMENT_MAX_LEN} 个字符`);
    } else if (hadDot && !shouldJump) {
      flashHint('段内不能包含半角点号 .');
    }
    const next: [string, string, string] = [...values];
    next[idx] = cleaned;
    onChange(next);

    if ((shouldJump || Array.from(cleaned).length >= SEGMENT_MAX_LEN) && idx < 2) {
      window.setTimeout(() => refs.current[idx + 1]?.focus(), 0);
    }
  };

  const handleCompositionStart = (idx: number) => {
    composingIdxRef.current = idx;
    setComposingVal((prev) => {
      const next: [string | null, string | null, string | null] = [...prev];
      next[idx] = values[idx];
      return next;
    });
  };

  const handleCompositionEnd = (idx: number, raw: string) => {
    if (composingIdxRef.current === idx) {
      composingIdxRef.current = null;
    }
    setComposingVal((prev) => {
      const next: [string | null, string | null, string | null] = [...prev];
      next[idx] = null;
      return next;
    });
    // 中文输入法上屏若含 '.' / '。' / '·'，自动去除分隔符并跳到下一格
    commitPart(idx, raw, true);
  };

  const handleChange = (idx: number, raw: string, isComposing: boolean) => {
    if (isComposing || composingIdxRef.current === idx) {
      setComposingVal((prev) => {
        const next: [string | null, string | null, string | null] = [...prev];
        next[idx] = raw;
        return next;
      });
      return;
    }
    commitPart(idx, raw, true);
  };

  const handleBlur = (idx: number) => {
    if (composingIdxRef.current === idx) {
      const raw = composingVal[idx] ?? values[idx];
      composingIdxRef.current = null;
      setComposingVal((prev) => {
        const next: [string | null, string | null, string | null] = [...prev];
        next[idx] = null;
        return next;
      });
      commitPart(idx, raw, true);
    }
  };

  const handlePaste = (e: React.ClipboardEvent, idx: number) => {
    const text = e.clipboardData.getData('text') || '';
    if (DELIMITER_RE.test(text)) {
      e.preventDefault();
      composingIdxRef.current = null;
      setComposingVal([null, null, null]);
      const split = splitPastedPassphrase(text);
      if (split) {
        onChange(split);
        window.setTimeout(() => refs.current[2]?.focus(), 0);
      } else {
        flashHint('粘贴拆分需恰好包含 3 段合法内容（用 . / 。 / · 分隔）');
      }
      return;
    }
    // 无分隔符：禁止强行均分三段，仅填入当前输入框（保留段内字符，不删空格）
    e.preventDefault();
    composingIdxRef.current = null;
    setComposingVal([null, null, null]);
    commitPart(idx, text, false);
  };

  const placeholders = ['第1段', '第2段', '第3段'];
  const ids = ['inputX', 'inputY', 'inputZ'];
  const isClassic = variant === 'classic';

  return (
    <div className="w-full">
      <div
        className={
          isClassic
            ? `flex items-center justify-center gap-1.5 rounded-lg transition-all ${
                highlight ? 'ring-2 ring-primary/60 bg-indigo-50/40 py-1' : ''
              }`
            : `inline-flex items-center gap-1.5 sm:gap-2 rounded-xl bg-white p-2.5 sm:px-3.5 sm:py-3 border transition-all ${
                highlight ? 'border-primary ring-4 ring-indigo-100' : 'border-gray-200'
              }`
        }
      >
        {[0, 1, 2].map((idx) => {
          const displayVal = composingVal[idx] !== null ? composingVal[idx]! : values[idx];
          return (
            <div key={idx} className="flex items-center">
              {idx > 0 && (
                <span
                  className={
                    isClassic
                      ? 'text-gray-700 font-bold mr-1.5 select-none'
                      : 'text-xl font-bold text-gray-500 mx-0.5 select-none'
                  }
                >
                  .
                </span>
              )}
              <input
                id={ids[idx]}
                ref={(el) => {
                  refs.current[idx] = el;
                }}
                type={revealed ? 'text' : 'password'}
                inputMode="text"
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                autoFocus={autoFocus && idx === 0}
                aria-label={`树洞口令第 ${idx + 1} 段`}
                placeholder={placeholders[idx]}
                value={displayVal}
                onCompositionStart={() => handleCompositionStart(idx)}
                onCompositionEnd={(e) => handleCompositionEnd(idx, e.currentTarget.value)}
                onChange={(e) =>
                  handleChange(idx, e.target.value, Boolean((e.nativeEvent as InputEvent).isComposing))
                }
                onBlur={() => handleBlur(idx)}
                onPaste={(e) => handlePaste(e, idx)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || composingIdxRef.current !== null) return;
                  const target = e.currentTarget;
                  const selStart = target.selectionStart ?? 0;
                  const selEnd = target.selectionEnd ?? 0;
                  const atStart = selStart === 0 && selEnd === 0;
                  const atEnd = selStart === target.value.length && selEnd === target.value.length;

                  if (e.key === '.' || e.key === '。' || e.key === '·') {
                    e.preventDefault();
                    if (idx < 2) refs.current[idx + 1]?.focus();
                  } else if (e.key === 'Backspace' && target.value.length === 0 && idx > 0) {
                    e.preventDefault();
                    refs.current[idx - 1]?.focus();
                  } else if (e.key === 'ArrowLeft' && atStart && idx > 0) {
                    e.preventDefault();
                    refs.current[idx - 1]?.focus();
                  } else if (e.key === 'ArrowRight' && atEnd && idx < 2) {
                    e.preventDefault();
                    refs.current[idx + 1]?.focus();
                  } else if (e.key === 'Enter') {
                    e.preventDefault();
                    onSubmit?.();
                  }
                }}
                className={
                  isClassic
                    ? 'w-[70px] sm:w-[74px] px-1.5 py-1.5 text-base sm:text-sm border border-gray-300 rounded bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-primary focus:border-primary text-center'
                    : 'w-[4.75rem] sm:w-24 px-2 py-2 text-base font-mono border border-gray-300 rounded-lg bg-gray-50 focus:bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-primary text-center'
                }
              />
            </div>
          );
        })}

        <button
          type="button"
          onClick={() => setRevealed((v) => !v)}
          title={revealed ? '隐藏口令' : '显示口令'}
          aria-label={revealed ? '隐藏口令' : '显示口令'}
          aria-pressed={revealed}
          className="ml-0.5 p-1.5 rounded text-gray-500 hover:text-gray-800 hover:bg-gray-100 transition-colors shrink-0"
        >
          {revealed ? <EyeOffIcon /> : <EyeIcon />}
        </button>
      </div>
      {hint && <p className="mt-1.5 text-xs text-amber-600 text-center">{hint}</p>}
    </div>
  );
}

function EyeIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4" aria-hidden="true">
      <path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function EyeOffIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="w-4 h-4" aria-hidden="true">
      <path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49" />
      <path d="M14.084 14.158a3 3 0 0 1-4.242-4.242" />
      <path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143" />
      <path d="m2 2 20 20" />
    </svg>
  );
}
