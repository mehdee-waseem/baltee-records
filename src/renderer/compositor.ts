// Live zoom & framing. Reads raw screen frames, crops them to the chosen
// aspect ratio or custom region, applies a smoothly eased zoom/pan, and emits
// a new video track at a steady frame rate. Runs fine while the window is minimised.
import type { Aspect, Rect } from './settings.js';

const RATIOS: Record<Exclude<Aspect, 'source' | 'custom'>, number> = {
  '16:9': 16 / 9,
  '9:16': 9 / 16,
  '1:1': 1,
  '4:3': 4 / 3,
};

export const ZOOM_STEPS = [1, 1.25, 1.5, 2, 2.5, 3, 4];
export const MAX_ZOOM = 4;

const FULL: Rect = { x: 0, y: 0, w: 1, h: 1 };
const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Output size for a source of sw×sh pixels. */
export function cropSize(sw: number, sh: number, aspect: Aspect, rect: Rect = FULL): { width: number; height: number } {
  if (aspect === 'custom') return { width: even(sw * rect.w), height: even(sh * rect.h) };
  if (aspect === 'source') return { width: even(sw), height: even(sh) };
  const r = RATIOS[aspect];
  return sw / sh > r ? { width: even(sh * r), height: even(sh) } : { width: even(sw), height: even(sw / r) };
}

export interface CompositorOptions {
  fps: number;
  aspect: Aspect;
  rect: Rect;
  follow: boolean;
}

export class Compositor {
  readonly track: MediaStreamTrackGeneratorLike;
  readonly width: number;
  readonly height: number;
  follow: boolean;

  /** Area of the source we may show (fractions). Full screen for ratio presets. */
  private readonly region: Rect;
  private readonly ratio: number;
  private readonly canvas: OffscreenCanvas;
  private readonly ctx: OffscreenCanvasRenderingContext2D;
  private readonly writer: WritableStreamDefaultWriter<VideoFrame>;
  private readonly reader: ReadableStreamDefaultReader<VideoFrame>;
  private frame: VideoFrame | null;
  private stopped = false;
  private timer = 0;
  private inflight = 0;
  private last = performance.now();
  private zoom = 1;
  zoomTarget = 1;
  private fx: number;
  private fy: number;
  private fxT: number;
  private fyT: number;
  private cursor: { x: number; y: number } | null = null;

  static supported(): boolean {
    return typeof MediaStreamTrackProcessor !== 'undefined' && typeof MediaStreamTrackGenerator !== 'undefined';
  }

  static async create(source: MediaStreamTrack, opts: CompositorOptions): Promise<Compositor> {
    const reader = new MediaStreamTrackProcessor({ track: source, maxBufferSize: 2 }).readable.getReader();
    const first = await reader.read();
    if (first.done || !first.value) throw new Error('No video frames from the selected source');
    return new Compositor(reader, first.value, opts);
  }

  private constructor(reader: ReadableStreamDefaultReader<VideoFrame>, first: VideoFrame, opts: CompositorOptions) {
    this.reader = reader;
    this.frame = first;
    this.follow = opts.follow;
    this.region = opts.aspect === 'custom' ? { ...opts.rect } : { ...FULL };
    const { width, height } = cropSize(first.displayWidth, first.displayHeight, opts.aspect, opts.rect);
    this.width = width;
    this.height = height;
    this.ratio = width / height;
    this.fx = this.fxT = this.region.x + this.region.w / 2;
    this.fy = this.fyT = this.region.y + this.region.h / 2;
    this.canvas = new OffscreenCanvas(width, height);
    const ctx = this.canvas.getContext('2d', { alpha: false, desynchronized: true });
    if (!ctx) throw new Error('Canvas not available');
    this.ctx = ctx;
    this.ctx.imageSmoothingEnabled = true;
    this.ctx.imageSmoothingQuality = 'high';
    this.track = new MediaStreamTrackGenerator({ kind: 'video' });
    this.writer = this.track.writable.getWriter();
    void this.pump();
    this.timer = window.setInterval(() => this.tick(), 1000 / opts.fps);
    this.tick();
  }

  private async pump(): Promise<void> {
    while (!this.stopped) {
      let res: ReadableStreamReadResult<VideoFrame>;
      try { res = await this.reader.read(); } catch { break; }
      if (res.done) break;
      if (this.stopped) { res.value.close(); break; }
      this.frame?.close();
      this.frame = res.value;
    }
  }

  /** Visible part of the source, in source pixels, for a given zoom/focus. */
  private viewRect(sw: number, sh: number, zoom: number, fx: number, fy: number) {
    const rx = this.region.x * sw;
    const ry = this.region.y * sh;
    const rw = this.region.w * sw;
    const rh = this.region.h * sh;
    let cw: number;
    let ch: number;
    if (rw / rh > this.ratio) { ch = rh; cw = rh * this.ratio; } else { cw = rw; ch = rw / this.ratio; }
    const vw = cw / zoom;
    const vh = ch / zoom;
    const cx = clamp(fx * sw, rx + vw / 2, rx + rw - vw / 2);
    const cy = clamp(fy * sh, ry + vh / 2, ry + rh - vh / 2);
    return { x: cx - vw / 2, y: cy - vh / 2, w: vw, h: vh };
  }

  private tick(): void {
    const f = this.frame;
    if (this.stopped || !f || this.inflight > 1) return;
    const now = performance.now();
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    const kz = 1 - Math.exp(-dt / 0.16);
    const kf = 1 - Math.exp(-dt / 0.22);
    this.zoom += (this.zoomTarget - this.zoom) * kz;
    if (Math.abs(this.zoomTarget - this.zoom) < 0.002) this.zoom = this.zoomTarget;
    this.fx += (this.fxT - this.fx) * kf;
    this.fy += (this.fyT - this.fy) * kf;

    const r = this.viewRect(f.displayWidth, f.displayHeight, this.zoom, this.fx, this.fy);
    try {
      this.ctx.drawImage(f, r.x, r.y, r.w, r.h, 0, 0, this.width, this.height);
      const out = new VideoFrame(this.canvas, { timestamp: Math.round(now * 1000) });
      this.inflight++;
      this.writer.write(out).catch(() => out.close()).finally(() => { this.inflight--; });
    } catch {
      /* a frame was closed mid-draw; the next tick will catch up */
    }
  }

  private center(): void {
    this.fxT = this.region.x + this.region.w / 2;
    this.fyT = this.region.y + this.region.h / 2;
  }

  setZoom(z: number): void {
    const prev = this.zoomTarget;
    this.zoomTarget = clamp(z, 1, MAX_ZOOM);
    if (prev <= 1.01 && this.zoomTarget > 1.01 && this.follow && this.cursor) {
      this.fxT = this.cursor.x;
      this.fyT = this.cursor.y;
    }
    if (this.zoomTarget <= 1.001) this.center();
  }

  zoomIn(): void {
    this.setZoom(ZOOM_STEPS.find((s) => s > this.zoomTarget + 0.01) ?? MAX_ZOOM);
  }

  zoomOut(): void {
    this.setZoom([...ZOOM_STEPS].reverse().find((s) => s < this.zoomTarget - 0.01) ?? 1);
  }

  reset(): void {
    this.setZoom(1);
  }

  /** Cursor position on the recorded screen, 0..1 (screens only). */
  setCursor(x: number, y: number): void {
    if (x < 0 || x > 1 || y < 0 || y > 1) return;
    this.cursor = { x, y };
    if (!this.follow || this.zoomTarget <= 1.01 || !this.frame) return;
    // Only pan when the cursor leaves the calm centre of the current view.
    const sw = this.frame.displayWidth;
    const sh = this.frame.displayHeight;
    const view = this.viewRect(sw, sh, this.zoomTarget, this.fxT, this.fyT);
    const hw = (view.w / sw / 2) * 0.6;
    const hh = (view.h / sh / 2) * 0.6;
    const cx = (view.x + view.w / 2) / sw;
    const cy = (view.y + view.h / 2) / sh;
    let nx = cx;
    let ny = cy;
    if (x > cx + hw) nx = x - hw; else if (x < cx - hw) nx = x + hw;
    if (y > cy + hh) ny = y - hh; else if (y < cy - hh) ny = y + hh;
    const halfW = view.w / sw / 2;
    const halfH = view.h / sh / 2;
    this.fxT = clamp(nx, this.region.x + halfW, this.region.x + this.region.w - halfW);
    this.fyT = clamp(ny, this.region.y + halfH, this.region.y + this.region.h - halfH);
  }

  /** Point clicked on the (already zoomed) preview becomes the new focus. */
  focusAtOutput(nx: number, ny: number): void {
    const f = this.frame;
    if (!f) return;
    const sw = f.displayWidth;
    const sh = f.displayHeight;
    const r = this.viewRect(sw, sh, this.zoom, this.fx, this.fy);
    this.fxT = (r.x + nx * r.w) / sw;
    this.fyT = (r.y + ny * r.h) / sh;
    if (this.zoomTarget <= 1.01) this.setZoom(2);
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    clearInterval(this.timer);
    this.reader.cancel().catch(() => undefined);
    this.frame?.close();
    this.frame = null;
    this.writer.close().catch(() => undefined);
    this.track.stop();
  }
}
