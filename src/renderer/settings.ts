// User preferences, remembered between sessions.
import type { RecordQuality } from '../shared/types.js';

export type Aspect = 'source' | '16:9' | '9:16' | '1:1' | '4:3' | 'custom';
export type Quality = RecordQuality;

/** Part of the source to record, as fractions (0–1) of its width/height. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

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
  customRect: Rect;
  zoom: boolean;
  follow: boolean;
  quality: Quality;
  shrink: boolean;
  countdown: boolean;
  hide: boolean;
}

export const DEFAULT_RECT: Rect = { x: 0.1, y: 0.1, w: 0.8, h: 0.8 };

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
  fps: 25,
  aspect: 'source',
  customRect: { ...DEFAULT_RECT },
  zoom: true,
  follow: true,
  quality: 'high',
  shrink: true,
  countdown: true,
  hide: true,
};

export const FPS_INFO: Record<number, { name: string; hint: string }> = {
  60: { name: 'Extra smooth', hint: 'Games, fast scrolling and animations.' },
  30: { name: 'Smooth', hint: 'Videos and lively demos.' },
  25: { name: 'Balanced', hint: 'Recommended for teaching: smooth motion, smaller files.' },
  15: { name: 'Light', hint: 'Small files. Fine for slides with a little movement.' },
  5: { name: 'Slides', hint: 'Step-by-step slides. Smallest files.' },
};

const KEY = 'baltee-settings-v1';

function validRect(r: unknown): r is Rect {
  const o = r as Rect;
  return !!o && [o.x, o.y, o.w, o.h].every((n) => typeof n === 'number' && n >= 0 && n <= 1)
    && o.w >= 0.04 && o.h >= 0.04 && o.x + o.w <= 1.0001 && o.y + o.h <= 1.0001;
}

export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    const s: Settings = { ...DEFAULTS, ...(raw ? (JSON.parse(raw) as Partial<Settings>) : {}) };
    if (!validRect(s.customRect)) s.customRect = { ...DEFAULT_RECT };
    if (!FPS_INFO[s.fps]) s.fps = DEFAULTS.fps;
    return s;
  } catch {
    return { ...DEFAULTS, customRect: { ...DEFAULT_RECT } };
  }
}

export function saveSettings(s: Settings): void {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* storage unavailable */ }
}

/** Target video bitrate at 1920×1080 / 30 fps. Screen content compresses well. */
const BASE_1080P30: Record<Quality, number> = { standard: 3e6, high: 5e6, max: 9e6 };

/**
 * Live recording bitrate. It grows much slower than pixel count and frame rate:
 * at higher frame rates neighbouring frames are almost identical, so each extra
 * frame costs few bits. 60 fps ≈ 1.3× the size of 30 fps (not 2×), 25 fps ≈ 0.94×.
 * Smart shrink then cuts the saved file further.
 */
export function videoBitrate(width: number, height: number, fps: number, q: Quality): number {
  const pixels = (width * height) / (1920 * 1080);
  const bps = BASE_1080P30[q] * Math.pow(pixels, 0.75) * Math.pow(Math.max(fps, 5) / 30, 0.35);
  return Math.round(Math.min(50e6, Math.max(1.5e6, bps)));
}
