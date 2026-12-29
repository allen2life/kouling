export function fmtNumber(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '0';
  if (n < 1000) return String(Math.floor(n));
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}K`;
  if (n < 1_000_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  return `${(n / 1_000_000_000).toFixed(1)}G`;
}

export function formatTime(unix: number): string {
  const d = new Date(unix * 1000);
  const now = new Date();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  ) {
    return `${hh}:${mm}`;
  }
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const da = String(d.getDate()).padStart(2, '0');
  return `${mo}-${da} ${hh}:${mm}`;
}

export function formatRemain(expireAt: number, nowSec: number): string {
  const sec = Math.max(0, expireAt - nowSec);
  if (sec <= 0) return '即将过期';
  if (sec < 60) return `${sec}秒后过期`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}分钟后过期`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h < 24) return m ? `${h}小时${m}分后过期` : `${h}小时后过期`;
  const d = Math.floor(h / 24);
  const rh = h % 24;
  return rh ? `${d}天${rh}小时后过期` : `${d}天后过期`;
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // 降级到传统方式
    }
  }
  const previousFocus = document.activeElement as HTMLElement | null;
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none;';
  document.body.appendChild(textarea);
  textarea.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  } finally {
    textarea.remove();
    try {
      previousFocus?.focus?.({ preventScroll: true });
    } catch {
      // ignore
    }
  }
  return ok;
}

const SERVER_IMAGE_MIMES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'image/webp']);
const SERVER_IMAGE_EXT_RE = /\.(jpe?g|png|gif|webp)$/i;

export function isSupportedServerImage(file: File): boolean {
  if (file.type && SERVER_IMAGE_MIMES.has(file.type.toLowerCase())) {
    return true;
  }
  if (!file.type && SERVER_IMAGE_EXT_RE.test(file.name)) {
    return true;
  }
  return false;
}
