// FFmpeg helpers: running jobs with progress, probing files, picking the
// fastest working H.264 encoder (GPU first, CPU fallback) and building export args.
import { spawn, ChildProcess } from 'node:child_process';
import ffmpegStatic from 'ffmpeg-static';
import type { EncoderInfo, ExportPreset, RecordQuality } from '../shared/types';

export const ffmpegPath: string = String(ffmpegStatic ?? 'ffmpeg').replace('app.asar', 'app.asar.unpacked');

export interface RunOptions {
  /** Expected output duration, used to turn ffmpeg's out_time into a percentage. */
  totalMs?: number | null;
  onProgress?: (percent: number, etaSec: number | null) => void;
  onSpawn?: (child: ChildProcess) => void;
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export function runFfmpeg(args: string[], opts: RunOptions = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    const withProgress = !!opts.onProgress;
    const full = ['-hide_banner', '-nostdin', ...(withProgress ? ['-progress', 'pipe:1', '-nostats'] : []), ...args];
    const child = spawn(ffmpegPath, full, { windowsHide: true });
    opts.onSpawn?.(child);
    let stdout = '';
    let stderr = '';
    const started = Date.now();
    child.stdout.on('data', (d: Buffer) => {
      const text = d.toString();
      if (!withProgress) { stdout += text; return; }
      const matches = [...text.matchAll(/out_time_(?:us|ms)=(\d+)/g)];
      const last = matches[matches.length - 1];
      if (last && opts.totalMs) {
        const doneMs = Number(last[1]) / 1000;
        const frac = Math.max(0, Math.min(1, doneMs / opts.totalMs));
        const elapsed = (Date.now() - started) / 1000;
        const eta = frac > 0.02 ? (elapsed / frac) * (1 - frac) : null;
        opts.onProgress!(frac * 100, eta);
      }
    });
    child.stderr.on('data', (d: Buffer) => {
      stderr += d.toString();
      if (stderr.length > 200_000) stderr = stderr.slice(-100_000);
    });
    child.on('error', (err) => resolve({ code: -1, stdout, stderr: stderr + String(err) }));
    child.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }));
  });
}

export interface ProbeInfo {
  durationMs: number | null;
  width: number | null;
  height: number | null;
  videoCodec: string | null;
  hasAudio: boolean;
}

export async function probe(file: string): Promise<ProbeInfo> {
  const { stderr } = await runFfmpeg(['-i', file]);
  const d = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr);
  const v = /Stream[^\n]*Video:\s*([a-z0-9_]+)[^\n]*?\s(\d{2,5})x(\d{2,5})/.exec(stderr);
  return {
    durationMs: d ? (Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3])) * 1000 : null,
    width: v ? Number(v[2]) : null,
    height: v ? Number(v[3]) : null,
    videoCodec: v ? v[1] : null,
    hasAudio: /Stream[^\n]*Audio:/.test(stderr),
  };
}

const HW_ENCODERS: Array<[string, string]> = [
  ['h264_nvenc', 'NVIDIA GPU'],
  ['h264_qsv', 'Intel GPU'],
  ['h264_amf', 'AMD GPU'],
];

let encoderPromise: Promise<EncoderInfo> | null = null;

/** Detects (once) the fastest H.264 encoder that actually works on this PC. */
export function detectEncoder(): Promise<EncoderInfo> {
  encoderPromise ??= (async () => {
    const { stdout } = await runFfmpeg(['-encoders']);
    for (const [enc, label] of HW_ENCODERS) {
      if (!stdout.includes(enc)) continue;
      const test = await runFfmpeg([
        '-f', 'lavfi', '-i', 'color=c=black:s=1280x720:r=30:d=0.3',
        '-c:v', enc, '-pix_fmt', 'yuv420p', '-f', 'null', '-',
      ]);
      if (test.code === 0) return { encoder: enc, hardware: true, label };
    }
    return { encoder: 'libx264', hardware: false, label: 'CPU' };
  })();
  return encoderPromise;
}

interface PresetSpec {
  box: [number, number];
  cq: number;
  crf: number;
  bitrate: string;
  maxrate: string;
  bufsize: string;
  audio: string;
}

export const PRESETS: Record<ExportPreset, PresetSpec> = {
  '1080p': { box: [1920, 1080], cq: 25, crf: 24, bitrate: '4M', maxrate: '6M', bufsize: '12M', audio: '160k' },
  '4k': { box: [3840, 2160], cq: 19, crf: 18, bitrate: '24M', maxrate: '45M', bufsize: '90M', audio: '256k' },
};

export function videoEncoderArgs(encoder: string, preset: ExportPreset): string[] {
  const p = PRESETS[preset];
  switch (encoder) {
    case 'h264_nvenc':
      return ['-c:v', 'h264_nvenc', '-preset', 'p5', '-rc', 'vbr', '-cq', String(p.cq), '-b:v', '0',
        '-maxrate', p.maxrate, '-bufsize', p.bufsize, '-profile:v', 'high'];
    case 'h264_qsv':
      return ['-c:v', 'h264_qsv', '-preset', 'medium', '-global_quality', String(p.cq), '-profile:v', 'high'];
    case 'h264_amf':
      return ['-c:v', 'h264_amf', '-quality', 'balanced', '-rc', 'vbr_peak', '-b:v', p.bitrate,
        '-maxrate', p.maxrate, '-bufsize', p.bufsize, '-profile:v', 'high'];
    default:
      return ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(p.crf),
        '-maxrate', p.maxrate, '-bufsize', p.bufsize, '-profile:v', 'high'];
  }
}

/**
 * Smart shrink: the live recorder must spend a steady bitrate every second,
 * even when the screen is still. Re-encoding at constant *quality* spends bits
 * only where the picture changes, so slides and talking-over-a-screen get far
 * smaller with no visible loss. Resolution, frame timing and the audio track
 * (copied untouched) stay exactly as recorded.
 */
const SHRINK_Q: Record<RecordQuality, number> = { standard: 28, high: 26, max: 22 };

export function shrinkArgs(opts: {
  input: string; output: string; encoder: string; quality: RecordQuality; hasAudio: boolean;
}): string[] {
  const q = SHRINK_Q[opts.quality] ?? SHRINK_Q.high;
  let video: string[];
  switch (opts.encoder) {
    case 'h264_nvenc':
      video = ['-c:v', 'h264_nvenc', '-preset', 'p3', '-tune', 'hq', '-rc', 'vbr', '-cq', String(q), '-b:v', '0',
        '-spatial-aq', '1', '-temporal-aq', '1', '-profile:v', 'high'];
      break;
    case 'h264_qsv':
      video = ['-c:v', 'h264_qsv', '-preset', 'medium', '-global_quality', String(q), '-profile:v', 'high'];
      break;
    case 'h264_amf':
      video = ['-c:v', 'h264_amf', '-quality', 'quality', '-rc', 'cqp', '-qp_i', String(q - 2), '-qp_p', String(q),
        '-profile:v', 'high'];
      break;
    default:
      video = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(q - 2), '-profile:v', 'high'];
  }
  return [
    '-y', '-hwaccel', 'auto', '-i', opts.input,
    '-map', '0:v:0',
    ...(opts.hasAudio ? ['-map', '0:a:0', '-c:a', 'copy'] : []),
    ...video,
    '-pix_fmt', 'yuv420p',
    '-fps_mode', 'passthrough',
    '-movflags', '+faststart',
    opts.output,
  ];
}

/** atempo only accepts 0.5–2.0 per filter, so chain it for bigger speed-ups. */
function atempoChain(speed: number): string {
  const parts: string[] = [];
  let s = speed;
  while (s > 2) { parts.push('atempo=2'); s /= 2; }
  parts.push(`atempo=${s.toFixed(4)}`);
  return parts.join(',');
}

export function buildExportArgs(opts: {
  input: string; output: string; encoder: string; preset: ExportPreset;
  speed: number; width: number; height: number; hasAudio: boolean;
}): string[] {
  const p = PRESETS[opts.preset];
  const portrait = opts.height > opts.width;
  const [bw, bh] = portrait ? [p.box[1], p.box[0]] : p.box;
  const vf = [`scale=w=${bw}:h=${bh}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos`];
  // Near-16:9 sources (e.g. 16:10 laptop screens) get thin bars so the file is
  // exactly 1920×1080 / 3840×2160. Very different shapes (1:1, 4:3) keep their shape.
  const diff = Math.abs(opts.width / opts.height / (bw / bh) - 1);
  if (diff > 0.005 && diff < 0.15) vf.push(`pad=${bw}:${bh}:(ow-iw)/2:(oh-ih)/2:color=black`);
  // Rounding to even sizes leaves a tiny pixel-aspect skew; square pixels play right everywhere.
  vf.push('setsar=1');
  if (opts.speed !== 1) vf.push(`setpts=PTS/${opts.speed}`);
  vf.push('format=yuv420p');
  const timelapse = opts.speed > 2;
  const audio = !opts.hasAudio || timelapse
    ? ['-an']
    : ['-map', '0:a:0?', '-c:a', 'aac', '-b:a', p.audio, '-ar', '48000',
       ...(opts.speed !== 1 ? ['-af', atempoChain(opts.speed)] : [])];
  return [
    '-y', '-i', opts.input,
    '-map', '0:v:0',
    '-vf', vf.join(','),
    ...videoEncoderArgs(opts.encoder, opts.preset),
    ...audio,
    '-movflags', '+faststart',
    opts.output,
  ];
}
