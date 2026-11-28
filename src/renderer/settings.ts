// User preferences, remembered between sessions.

export type Aspect = 'source' | '16:9' | '9:16' | '1:1' | '4:3';
export type Quality = 'standard' | 'high' | 'max';

export interface Settings {
  sourceId: string | null;
  mic: boolean;
  micId: string;
  sys: boolean;
  echo: boolean;
  noise: boolean;
  agc: boolean;
  enhance: boolean;
  micVol: number;
  sysVol: number;
  fps: number;
  aspect: Aspect;
  zoom: boolean;
  follow: boolean;
  quality: Quality;
  countdown: boolean;
  hide: boolean;
}

export const DEFAULTS: Settings = {
  sourceId: null,
  mic: true,
  micId: '',
  sys: true,
  echo: true,
  noise: true,
  agc: true,
  enhance: true,
  micVol: 100,
  sysVol: 80,
  fps: 30,
  aspect: 'source',
  zoom: true,
  follow: true,
  quality: 'high',
  countdown: true,
  hide: true,
};

const KEY = 'baltee-settings-v1';

export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    return { ...DEFAULTS, ...(raw ? (JSON.parse(raw) as Partial<Settings>) : {}) };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveSettings(s: Settings): void {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* storage unavailable */ }
}

/** Target video bitrate at 1920×1080 / 30 fps. Screen content compresses well. */
const BASE_1080P30: Record<Quality, number> = { standard: 3e6, high: 5e6, max: 9e6 };

/**
 * Bitrate grows slower than pixel count and frame rate (bigger frames and more
 * frames are each more compressible), so long sessions stay a sensible size.
 * High @ 1080p30 ≈ 38 MB/min, @ 2560×1600 ≈ 60 MB/min.
 */
export function videoBitrate(width: number, height: number, fps: number, q: Quality): number {
  const pixels = (width * height) / (1920 * 1080);
  const bps = BASE_1080P30[q] * Math.pow(pixels, 0.75) * Math.pow(Math.max(fps, 5) / 30, 0.6);
  return Math.round(Math.min(50e6, Math.max(1.5e6, bps)));
}
