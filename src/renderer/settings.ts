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

/** Bits per pixel per frame for the master recording. */
const BPP: Record<Quality, number> = { standard: 0.06, high: 0.1, max: 0.16 };

export function videoBitrate(width: number, height: number, fps: number, q: Quality): number {
  const bps = width * height * Math.max(fps, 10) * BPP[q];
  return Math.round(Math.min(60e6, Math.max(2e6, bps)));
}
