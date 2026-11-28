// MediaRecorder wrapper that streams 1-second chunks straight to disk via the
// main process, with pause/resume and an accurate elapsed-time clock.
import type { FinishMeta, RecordingInfo } from '../shared/types.js';

const MIME_CANDIDATES: Array<[string, 'mp4' | 'webm']> = [
  ['video/mp4;codecs=avc1.640033,mp4a.40.2', 'mp4'],
  ['video/mp4;codecs=avc1,mp4a.40.2', 'mp4'],
  ['video/webm;codecs=h264,opus', 'webm'],
  ['video/webm;codecs=vp9,opus', 'webm'],
  ['video/webm;codecs=vp8,opus', 'webm'],
  ['video/webm', 'webm'],
];

export function pickMime(): { mime: string; ext: 'mp4' | 'webm' } {
  for (const [mime, ext] of MIME_CANDIDATES) {
    if (MediaRecorder.isTypeSupported(mime)) return { mime, ext };
  }
  return { mime: '', ext: 'webm' };
}

export class Recorder {
  private mr: MediaRecorder | null = null;
  private id = '';
  private chain: Promise<void> = Promise.resolve();
  private startTs = 0;
  private pausedMs = 0;
  private pauseStart = 0;
  private stopTs = 0;
  private failed = false;
  bytes = 0;
  mime = '';
  onFatal: ((err: Error) => void) | null = null;

  async start(stream: MediaStream, videoBitsPerSecond: number): Promise<void> {
    const { mime, ext } = pickMime();
    this.mime = mime;
    this.id = await window.baltee.recStart(ext);
    const mr = new MediaRecorder(stream, {
      ...(mime ? { mimeType: mime } : {}),
      videoBitsPerSecond,
      audioBitsPerSecond: 192_000,
    });
    this.mime = mr.mimeType || mime;
    mr.ondataavailable = (e) => {
      if (!e.data.size) return;
      this.bytes += e.data.size;
      const blob = e.data;
      this.chain = this.chain.then(async () => {
        if (this.failed) return;
        try {
          await window.baltee.recChunk(this.id, await blob.arrayBuffer());
        } catch (err) {
          this.failed = true;
          this.onFatal?.(err instanceof Error ? err : new Error(String(err)));
        }
      });
    };
    mr.onerror = () => this.onFatal?.(new Error('The recorder stopped unexpectedly'));
    mr.start(1000);
    this.mr = mr;
    this.startTs = performance.now();
  }

  get paused(): boolean {
    return this.mr?.state === 'paused';
  }

  pause(): void {
    if (this.mr?.state !== 'recording') return;
    this.mr.pause();
    this.pauseStart = performance.now();
  }

  resume(): void {
    if (this.mr?.state !== 'paused') return;
    this.mr.resume();
    this.pausedMs += performance.now() - this.pauseStart;
  }

  elapsed(): number {
    if (!this.startTs) return 0;
    const now = this.stopTs || (this.paused ? this.pauseStart : performance.now());
    return Math.max(0, now - this.startTs - this.pausedMs);
  }

  /** Stops capture and waits until every chunk is safely on disk. */
  async stop(): Promise<void> {
    const mr = this.mr;
    if (!mr || mr.state === 'inactive') { await this.chain; return; }
    if (mr.state === 'paused') this.resume();
    this.stopTs = performance.now();
    await new Promise<void>((resolve) => {
      mr.onstop = () => resolve();
      mr.stop();
    });
    await this.chain;
  }

  finish(meta: Omit<FinishMeta, 'mime' | 'durationMs'>): Promise<RecordingInfo> {
    return window.baltee.recFinish(this.id, { ...meta, mime: this.mime, durationMs: this.elapsed() });
  }

  async abort(): Promise<void> {
    await this.stop().catch(() => undefined);
    if (this.id) await window.baltee.recAbort(this.id);
  }
}
