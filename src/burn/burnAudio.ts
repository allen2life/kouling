/**
 * 纯 Web Audio API 实时合成吸墨消散共鸣声（零外部音频素材）
 */
class BurnSoundController {
  private ctx: AudioContext | null = null;

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this.ctx) {
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  playAbsorb(enabled: boolean): void {
    if (!enabled) return;
    try {
      const ctx = this.ensureContext();
      if (!ctx) return;
      const t = ctx.currentTime;

      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(145, t);
      osc.frequency.exponentialRampToValueAtTime(52, t + 1.1);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.075, t + 0.18);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 1.1);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(t);
      osc.stop(t + 1.15);
    } catch {
      // 静默降级
    }
  }
}

export const burnSound = new BurnSoundController();

const SOUND_KEY = 'kouling_burn_sound';

export function loadBurnSoundPref(): boolean {
  try {
    const raw = localStorage.getItem(SOUND_KEY);
    if (raw === null) return true;
    return raw === '1';
  } catch {
    return true;
  }
}

export function saveBurnSoundPref(enabled: boolean): void {
  try {
    localStorage.setItem(SOUND_KEY, enabled ? '1' : '0');
  } catch {
    // ignore
  }
}

export type BurnSkin = 'parchment' | 'midnight';

const SKIN_KEY = 'kouling_burn_skin';

export function loadBurnSkinPref(): BurnSkin {
  try {
    return localStorage.getItem(SKIN_KEY) === 'parchment' ? 'parchment' : 'midnight';
  } catch {
    return 'midnight';
  }
}

export function saveBurnSkinPref(skin: BurnSkin): void {
  try {
    localStorage.setItem(SKIN_KEY, skin);
  } catch {
    // ignore
  }
}
