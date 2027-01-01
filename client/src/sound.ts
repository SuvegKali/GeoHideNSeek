// Synthesized retro UI sound effects (WebAudio, no audio assets).
// Created lazily on first user interaction to satisfy browser autoplay rules.

type OscType = OscillatorType;

let ctx: AudioContext | null = null;
let muted = false;
try {
  muted = localStorage.getItem('ghns:sound') === 'off';
} catch {
  muted = false;
}

export function soundEnabled(): boolean {
  return !muted;
}

export function setSoundEnabled(on: boolean): void {
  muted = !on;
  try {
    localStorage.setItem('ghns:sound', on ? 'on' : 'off');
  } catch {
    // Storage blocked — preference just won't persist.
  }
  if (on) ensureCtx();
}

function ensureCtx(): AudioContext | null {
  if (muted) return null;
  try {
    if (!ctx) {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
    }
    if (ctx.state === 'suspended') void ctx.resume();
    return ctx;
  } catch {
    return null;
  }
}

function tone(freq: number, durSec: number, type: OscType = 'square', gainVal = 0.05, delaySec = 0, slideTo?: number): void {
  const a = ensureCtx();
  if (!a) return;
  try {
    const t0 = a.currentTime + delaySec;
    const osc = a.createOscillator();
    const gain = a.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t0 + durSec);
    gain.gain.setValueAtTime(gainVal, t0);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + durSec);
    osc.connect(gain).connect(a.destination);
    osc.start(t0);
    osc.stop(t0 + durSec + 0.02);
  } catch {
    // Audio unavailable — stay silent.
  }
}

/** Krillion-style blips, synthesized. */
export const sfx = {
  click(): void {
    tone(660, 0.06, 'square', 0.035);
  },
  select(): void {
    tone(523, 0.06, 'square', 0.045);
    tone(880, 0.09, 'square', 0.05, 0.06);
  },
  dropPin(): void {
    tone(330, 0.08, 'sine', 0.08);
    tone(165, 0.14, 'sine', 0.08, 0.06);
  },
  lock(): void {
    tone(440, 0.09, 'square', 0.06);
    tone(660, 0.09, 'square', 0.06, 0.09);
    tone(990, 0.18, 'square', 0.07, 0.18);
  },
  found(): void {
    [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.13, 'triangle', 0.09, i * 0.09));
  },
  partial(): void {
    tone(440, 0.12, 'triangle', 0.08);
    tone(587, 0.2, 'triangle', 0.08, 0.12);
  },
  miss(): void {
    tone(170, 0.28, 'sawtooth', 0.06, 0, 95);
  },
  roundStart(): void {
    tone(392, 0.1, 'square', 0.055);
    tone(587, 0.16, 'square', 0.06, 0.1);
  },
  tick(): void {
    tone(1250, 0.04, 'square', 0.03);
  },
  error(): void {
    tone(135, 0.18, 'sawtooth', 0.055);
  },
};

/** Short blip on any button press. Call once at startup. */
export function initClickSound(): void {
  document.addEventListener('click', (e) => {
    if ((e.target as HTMLElement | null)?.closest('button')) sfx.click();
  });
}
