/**
 * 纯 Web Audio API 实时合成纸笔摩擦声与吸墨消散共鸣声（零外部音频素材）
 */
class BurnSoundController {
  private ctx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private lastScratchAt = 0;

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
    if (!this.noiseBuffer) {
      const len = this.ctx.sampleRate;
      this.noiseBuffer = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = this.noiseBuffer.getChannelData(0);
      for (let i = 0; i < len; i++) {
        data[i] = Math.random() * 2 - 1;
      }
    }
    return this.ctx;
  }

  playScratch(enabled: boolean): void {
    if (!enabled) return;
    const now = performance.now();
    if (now - this.lastScratchAt < 65) return;
    this.lastScratchAt = now;
    try {
      const ctx = this.ensureContext();
      if (!ctx || !this.noiseBuffer) return;
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;

      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(2200 + Math.random() * 800, ctx.currentTime);
      filter.Q.setValueAtTime(3.4, ctx.currentTime);

      const gain = ctx.createGain();
      const t = ctx.currentTime;
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.04, t + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.055);

      src.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);
      src.start(t);
      src.stop(t + 0.065);
    } catch {
      // 浏览器自动播放策略拦截时静默降级
    }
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
