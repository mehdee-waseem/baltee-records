// Types shared by the main process, preload bridge and renderer.

export type SourceKind = 'screen' | 'window';

export interface SourceInfo {
  id: string;
  name: string;
  kind: SourceKind;
  thumbnail: string;
  icon: string | null;
  /** Physical pixel size, known for screens only. */
  width?: number;
  height?: number;
}

export interface RecordingInfo {
  path: string;
  name: string;
  fileUrl: string;
  sizeBytes: number;
  createdMs: number;
  durationMs: number | null;
  width: number | null;
  height: number | null;
  ext: string;
  /** Left over from a crash / unexpected exit and can be repaired. */
  recoverable?: boolean;
  /** Size in bytes before Smart shrink, when it made the file smaller. */
  shrunkFrom?: number;
}

export type RecordQuality = 'standard' | 'high' | 'max';

export interface FinishMeta {
  durationMs: number;
  width: number;
  height: number;
  mime: string;
  quality: RecordQuality;
  /** Re-encode with constant-quality settings after saving to cut file size. */
  shrink: boolean;
}

export interface FinalizeProgress {
  stage: 'save' | 'shrink';
  percent: number;
  etaSec: number | null;
  engine?: string;
}

export type ExportPreset = '1080p' | '4k';

export interface ExportRequest {
  input: string;
  preset: ExportPreset;
  speed: number;
  durationMs: number | null;
  width: number | null;
  height: number | null;
}

export interface ExportProgress {
  jobId: string;
  percent: number;
  etaSec: number | null;
  stage: string;
}

export interface ExportResult {
  jobId: string;
  output: string;
  sizeBytes: number;
}

export interface ExportError {
  jobId: string;
  message: string;
  cancelled: boolean;
}

export type HudCommand =
  | 'toggle-pause'
  | 'stop'
  | 'zoom-in'
  | 'zoom-out'
  | 'zoom-reset'
  | 'toggle-follow';

export interface HudState {
  elapsedMs: number;
  paused: boolean;
  level: number;
  zoom: number;
  follow: boolean;
  zoomEnabled: boolean;
}

export interface CursorPoint {
  x: number;
  y: number;
}

export interface EncoderInfo {
  encoder: string;
  hardware: boolean;
  label: string;
}

type Unsubscribe = () => void;

export interface BalteeApi {
  getSources(): Promise<SourceInfo[]>;
  selectSource(id: string, withSystemAudio: boolean): Promise<void>;

  recStart(ext: string): Promise<string>;
  recChunk(id: string, data: ArrayBuffer): Promise<void>;
  recFinish(id: string, meta: FinishMeta): Promise<RecordingInfo>;
  recAbort(id: string): Promise<void>;
  recSkipShrink(): Promise<void>;
  onFinalizeProgress(cb: (p: FinalizeProgress) => void): Unsubscribe;

  setRecordingMode(on: boolean, opts: { hideWindow: boolean; followCursor: boolean }): Promise<void>;
  onCursor(cb: (p: CursorPoint) => void): Unsubscribe;
  hudUpdate(state: HudState): void;
  onHudCommand(cb: (cmd: HudCommand) => void): Unsubscribe;
  /** HUD window side */
  onHudState(cb: (state: HudState) => void): Unsubscribe;
  hudCommand(cmd: HudCommand): void;

  libraryList(): Promise<RecordingInfo[]>;
  libraryInfo(path: string): Promise<RecordingInfo | null>;
  libraryReveal(path: string): Promise<void>;
  libraryOpenFolder(): Promise<void>;
  libraryPlay(path: string): Promise<void>;
  libraryDelete(path: string): Promise<boolean>;
  libraryRecover(path: string): Promise<RecordingInfo>;
  saveCopyAs(path: string): Promise<string | null>;

  encoderInfo(): Promise<EncoderInfo>;
  exportStart(req: ExportRequest): Promise<string>;
  exportCancel(jobId: string): Promise<void>;
  onExportProgress(cb: (p: ExportProgress) => void): Unsubscribe;
  onExportDone(cb: (r: ExportResult) => void): Unsubscribe;
  onExportError(cb: (e: ExportError) => void): Unsubscribe;
}
