import { useEffect, useRef, useState } from 'react';
import { isAllowedSegmentChar } from '../pwd';

interface Props {
  values: [string, string, string];
  onChange: (v: [string, string, string]) => void;
  onSubmit?: () => void;
  highlight?: boolean;
  autoFocus?: boolean;
  variant?: 'classic' | 'card';
}

function sanitizeSegment(raw: string): { cleaned: string; hadInvalid: boolean; truncated: boolean } {
  const chars = Array.from(raw);
  const valid: string[] = [];
  let hadInvalid = false;
  for (const ch of chars) {
    if (isAllowedSegmentChar(ch)) {
      valid.push(ch);
    } else if (ch !== '.') {
      hadInvalid = true;
    }
  }
  const truncated = valid.length > 6;
  return {
    cleaned: valid.slice(0, 6).join(''),
    hadInvalid,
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
    }, 2600);
  };

  const commitPart = (idx: number, raw: string) => {
    const { cleaned, hadInvalid, truncated } = sanitizeSegment(raw);
    if (hadInvalid || truncated) {
      flashHint('每段最多6个英文、数字、下划线或中文字符');
    }
    const next: [string, string, string] = [...values];
    next[idx] = cleaned;
    onChange(next);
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
    commitPart(idx, raw);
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
    commitPart(idx, raw);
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
      commitPart(idx, raw);
    }
  };

  const handlePaste = (e: React.ClipboardEvent, idx: number) => {
    let text = (e.clipboardData.getData('text') || '').trim();
    // 支持直接粘贴完整邀请链接（如 http://.../#/?pwd=abc.def.123）
    const pwdMatch = text.match(/[?&]pwd=([^&#\s]+)/i);
    if (pwdMatch) {
      try {
        text = decodeURIComponent(pwdMatch[1]);
      } catch {
        text = pwdMatch[1];
      }
    }
    if (text.includes('.')) {
      e.preventDefault();
      composingIdxRef.current = null;
      setComposingVal([null, null, null]);
      const segs = text
        .split('.')
        .slice(0, 3)
        .map((s) => Array.from(s).filter(isAllowedSegmentChar).slice(0, 6).join(''));
      const next: [string, string, string] = [segs[0] || '', segs[1] || '', segs[2] || ''];
      onChange(next);
      const lastIdx = Math.min(2, Math.max(0, segs.length - 1));
      setTimeout(() => refs.current[lastIdx]?.focus(), 0);
    } else {
      e.preventDefault();
      commitPart(idx, text);
    }
  };

  const placeholders = ['X', 'Y', 'Z'];
  const ids = ['inputX', 'inputY', 'inputZ'];
  const isClassic = variant === 'classic';

  return (
    <div className="w-full">
      <div
        className={
          isClassic
            ? `flex items-center justify-center space-x-2 rounded-lg transition-all ${
                highlight ? 'ring-2 ring-primary/60 bg-indigo-50/40 py-1' : ''
              }`
            : `inline-flex items-center gap-1.5 sm:gap-2.5 rounded-xl bg-white p-2.5 sm:px-4 sm:py-3 border transition-all ${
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
                      ? 'text-gray-700 font-bold mr-2 select-none'
                      : 'text-xl font-bold text-gray-500 mx-1 select-none'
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
                type="text"
                inputMode="text"
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                autoFocus={autoFocus && idx === 0}
                aria-label={`口令第 ${idx + 1} 段`}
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

                  if (e.key === '.') {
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
                    ? 'w-[76px] sm:w-20 px-2 py-1.5 text-base sm:text-sm border border-gray-300 rounded bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-primary focus:border-primary text-center'
                    : 'w-[5rem] sm:w-24 px-2 py-2 text-base font-mono border border-gray-300 rounded-lg bg-gray-50 focus:bg-white text-gray-900 focus:outline-none focus:ring-2 focus:ring-primary text-center'
                }
              />
            </div>
          );
        })}
      </div>
      {hint && <p className="mt-1.5 text-xs text-amber-600 text-center">{hint}</p>}
    </div>
  );
}
