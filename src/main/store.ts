// Recording storage: chunks from the renderer are appended straight to a file
// on disk (crash-safe, no RAM build-up). On finish the raw file is remuxed so
// it has a proper duration and seeks correctly in every player.
import { app, shell } from 'electron';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { probe, runFfmpeg } from './ffmpeg';
import type { FinishMeta, RecordingInfo } from '../shared/types';

const VIDEO_EXT = new Set(['.mp4', '.webm', '.mkv']);

interface ActiveRec {
  ws: fs.WriteStream;
  file: string;
  error: Error | null;
}

interface Sidecar {
  durationMs?: number;
  width?: number;
  height?: number;
}

export class RecordingStore {
  readonly dir = path.join(app.getPath('videos'), 'Baltee Records');
  private readonly rawDir = path.join(this.dir, '.raw');
  private readonly metaDir = path.join(this.dir, '.meta');
  private active = new Map<string, ActiveRec>();

  async init(): Promise<void> {
    await fsp.mkdir(this.rawDir, { recursive: true });
    await fsp.mkdir(this.metaDir, { recursive: true });
  }

  start(ext: string): string {
    const safeExt = ext === 'mp4' ? 'mp4' : 'webm';
    const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const file = path.join(this.rawDir, `${id}.${safeExt}`);
    const ws = fs.createWriteStream(file);
    const rec: ActiveRec = { ws, file, error: null };
    ws.on('error', (e) => { rec.error = e; });
    this.active.set(id, rec);
    return id;
  }

  async chunk(id: string, data: ArrayBuffer): Promise<void> {
    const rec = this.active.get(id);
    if (!rec) throw new Error('Recording is not active');
    if (rec.error) throw rec.error;
    if (!rec.ws.write(Buffer.from(data))) await once(rec.ws, 'drain');
  }

  async abort(id: string): Promise<void> {
    const rec = this.active.get(id);
    if (!rec) return;
    this.active.delete(id);
    await new Promise<void>((res) => rec.ws.end(() => res()));
    await fsp.rm(rec.file, { force: true });
  }

  async finish(id: string, meta: FinishMeta, onProgress: (p: number) => void): Promise<RecordingInfo> {
    const rec = this.active.get(id);
    if (!rec) throw new Error('Recording is not active');
    this.active.delete(id);
    await new Promise<void>((res) => rec.ws.end(() => res()));
    return this.finalize(rec.file, meta, onProgress);
  }

  /** Turns a raw capture file into a clean, seekable video in the library. */
  async finalize(raw: string, meta: Partial<FinishMeta> | null, onProgress: (p: number) => void): Promise<RecordingInfo> {
    const stat = await fsp.stat(raw);
    const info = await probe(raw);
    const isH264 = info.videoCodec === 'h264';
    const outExt = isH264 ? '.mp4' : path.extname(raw);
    const created = new Date(stat.birthtimeMs || stat.mtimeMs || Date.now());
    const out = await this.uniquePath(`Recording ${stamp(created)}`, outExt);
    const durationMs = meta?.durationMs || info.durationMs || null;

    const audioArgs = info.hasAudio ? ['-c:a', 'aac', '-b:a', '192k'] : [];
    const args = isH264
      ? ['-y', '-fflags', '+genpts', '-i', raw, '-map', '0', '-c:v', 'copy', ...audioArgs, '-movflags', '+faststart', out]
      : ['-y', '-fflags', '+genpts', '-i', raw, '-map', '0', '-c', 'copy', out];
    const res = await runFfmpeg(args, { totalMs: durationMs, onProgress: (p) => onProgress(p) });

    if (res.code !== 0 || (await fileSize(out)) === 0) {
      // Remux failed: keep the raw file as-is rather than lose anything.
      await fsp.rm(out, { force: true });
      const fallback = await this.uniquePath(path.basename(out, outExt), path.extname(raw));
      await fsp.rename(raw, fallback);
      return this.saveMeta(fallback, { durationMs: durationMs ?? undefined, width: meta?.width, height: meta?.height });
    }
    await fsp.rm(raw, { force: true });
    const after = await probe(out);
    return this.saveMeta(out, {
      durationMs: after.durationMs ?? durationMs ?? undefined,
      width: after.width ?? meta?.width,
      height: after.height ?? meta?.height,
    });
  }

  async list(): Promise<RecordingInfo[]> {
    await this.init();
    const items: RecordingInfo[] = [];
    for (const f of await fsp.readdir(this.dir)) {
      if (!VIDEO_EXT.has(path.extname(f).toLowerCase())) continue;
      const info = await this.info(path.join(this.dir, f));
      if (info) items.push(info);
    }
    const activeFiles = new Set([...this.active.values()].map((r) => r.file));
    for (const f of await fsp.readdir(this.rawDir)) {
      const full = path.join(this.rawDir, f);
      if (activeFiles.has(full)) continue;
      const info = await this.info(full);
      if (info && info.sizeBytes > 0) items.push({ ...info, name: 'Unsaved recording (can be recovered)', recoverable: true });
    }
    return items.sort((a, b) => b.createdMs - a.createdMs);
  }

  isRaw(file: string): boolean {
    return path.dirname(path.resolve(file)) === path.resolve(this.rawDir);
  }

  async info(file: string): Promise<RecordingInfo | null> {
    try {
      const st = await fsp.stat(file);
      const side = await this.readMeta(file);
      return {
        path: file,
        name: path.basename(file, path.extname(file)),
        fileUrl: pathToFileURL(file).href,
        sizeBytes: st.size,
        createdMs: st.birthtimeMs || st.mtimeMs,
        durationMs: side.durationMs ?? null,
        width: side.width ?? null,
        height: side.height ?? null,
        ext: path.extname(file).slice(1).toLowerCase(),
      };
    } catch {
      return null;
    }
  }

  /** Fill in duration / size for files that have no sidecar (e.g. exports). */
  async ensureMeta(file: string): Promise<RecordingInfo | null> {
    const cur = await this.info(file);
    if (!cur || cur.durationMs) return cur;
    const p = await probe(file);
    return this.saveMeta(file, { durationMs: p.durationMs ?? undefined, width: p.width ?? undefined, height: p.height ?? undefined });
  }

  async remove(file: string): Promise<boolean> {
    if (!this.isInside(file)) return false;
    try { await shell.trashItem(file); } catch { await fsp.rm(file, { force: true }); }
    await fsp.rm(this.metaPath(file), { force: true });
    return true;
  }

  isInside(file: string): boolean {
    const rel = path.relative(this.dir, path.resolve(file));
    return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
  }

  async uniquePath(base: string, ext: string): Promise<string> {
    const clean = base.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'Recording';
    let candidate = path.join(this.dir, `${clean}${ext}`);
    for (let i = 2; await exists(candidate); i++) candidate = path.join(this.dir, `${clean} (${i})${ext}`);
    return candidate;
  }

  async saveMeta(file: string, side: Sidecar): Promise<RecordingInfo> {
    await fsp.writeFile(this.metaPath(file), JSON.stringify(side)).catch(() => undefined);
    const info = await this.info(file);
    if (!info) throw new Error('Saved file is missing');
    return info;
  }

  private metaPath(file: string): string {
    return path.join(this.metaDir, `${path.basename(file)}.json`);
  }

  private async readMeta(file: string): Promise<Sidecar> {
    try { return JSON.parse(await fsp.readFile(this.metaPath(file), 'utf8')) as Sidecar; } catch { return {}; }
  }
}

function stamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} at ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}`;
}

async function exists(p: string): Promise<boolean> {
  try { await fsp.access(p); return true; } catch { return false; }
}

async function fileSize(p: string): Promise<number> {
  try { return (await fsp.stat(p)).size; } catch { return 0; }
}
