// Baltee Records — main process.
// Owns windows, the screen-source picker, system audio loopback, files on disk,
// global shortcuts, the floating recording bar (HUD) and FFmpeg exports.
import {
  app, BrowserWindow, desktopCapturer, dialog, globalShortcut, ipcMain, screen, session, shell,
} from 'electron';
import type { ChildProcess } from 'node:child_process';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { buildExportArgs, detectEncoder, probe, runFfmpeg } from './ffmpeg';
import { runSmoke } from './smoke';
import { RecordingStore } from './store';
import type {
  ExportRequest, FinishMeta, HudCommand, HudState, SourceInfo,
} from '../shared/types';

const APP_TITLE = 'Baltee Records';
const HUD_TITLE = 'Baltee Records HUD';
const RENDERER = path.join(__dirname, '..', 'renderer');
const PRELOAD = path.join(__dirname, 'preload.js');
const ICON = path.join(__dirname, '..', '..', 'assets', 'icon.png');

app.setAppUserModelId('com.baltee.records');
if (process.env.BALTEE_SMOKE_DIR) {
  // Self-test runs with its own settings and recordings folder, never the user's.
  const root = path.resolve(process.env.BALTEE_SMOKE_DIR);
  app.setPath('userData', path.join(root, 'userdata'));
  process.env.BALTEE_RECORDINGS_DIR ??= path.join(root, 'recordings');
}
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

let mainWin: BrowserWindow | null = null;
let hudWin: BrowserWindow | null = null;
let store: RecordingStore;
let pending: { id: string; audio: boolean } | null = null;
let selectedDisplay: Electron.Display | null = null;
let cursorTimer: NodeJS.Timeout | null = null;
const jobs = new Map<string, { child: ChildProcess | null; cancelled: boolean; output: string }>();

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => {
  if (!mainWin) return;
  if (mainWin.isMinimized()) mainWin.restore();
  mainWin.focus();
});

function createMainWindow(): void {
  mainWin = new BrowserWindow({
    width: 1240,
    height: 800,
    minWidth: 1020,
    minHeight: 660,
    title: APP_TITLE,
    icon: ICON,
    backgroundColor: '#0d0f13',
    show: false,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#0d0f13', symbolColor: '#c7ccd6', height: 40 },
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      sandbox: true,
      // Keep capture, zoom and timers running at full speed while minimised.
      backgroundThrottling: false,
    },
  });
  mainWin.removeMenu();
  mainWin.loadFile(path.join(RENDERER, 'index.html'));
  mainWin.once('ready-to-show', () => {
    mainWin?.show();
    if (process.env.BALTEE_SMOKE_DIR && mainWin) void runSmoke(mainWin, () => app.quit());
  });
  mainWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWin.on('closed', () => {
    mainWin = null;
    hudWin?.destroy();
    app.quit();
  });
}

function showHud(): void {
  const area = screen.getPrimaryDisplay().workArea;
  const width = 470;
  const height = 64;
  if (!hudWin) {
    hudWin = new BrowserWindow({
      width,
      height,
      x: area.x + Math.round((area.width - width) / 2),
      y: area.y + 14,
      title: HUD_TITLE,
      frame: false,
      transparent: true,
      resizable: false,
      maximizable: false,
      minimizable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      hasShadow: false,
      show: false,
      webPreferences: { preload: PRELOAD, contextIsolation: true, sandbox: true, backgroundThrottling: false },
    });
    hudWin.setAlwaysOnTop(true, 'screen-saver');
    // Keep the control bar out of the recording itself.
    hudWin.setContentProtection(true);
    hudWin.loadFile(path.join(RENDERER, 'hud.html'));
    hudWin.once('ready-to-show', () => hudWin?.showInactive());
    hudWin.on('closed', () => { hudWin = null; });
  } else {
    hudWin.showInactive();
  }
}

function hideHud(): void {
  hudWin?.hide();
}

function sendHudCommand(cmd: HudCommand): void {
  mainWin?.webContents.send('hud:command', cmd);
}

function registerShortcuts(): void {
  const map: Array<[string, HudCommand]> = [
    ['CommandOrControl+Alt+S', 'stop'],
    ['CommandOrControl+Alt+P', 'toggle-pause'],
    ['CommandOrControl+Alt+Up', 'zoom-in'],
    ['CommandOrControl+Alt+Down', 'zoom-out'],
    ['CommandOrControl+Alt+0', 'zoom-reset'],
    ['CommandOrControl+Alt+F', 'toggle-follow'],
  ];
  for (const [accel, cmd] of map) {
    try { globalShortcut.register(accel, () => sendHudCommand(cmd)); } catch { /* taken by another app */ }
  }
}

function startCursor(): void {
  stopCursor();
  cursorTimer = setInterval(() => {
    if (!mainWin || !selectedDisplay) return;
    const p = screen.getCursorScreenPoint();
    const b = selectedDisplay.bounds;
    mainWin.webContents.send('cursor', { x: (p.x - b.x) / b.width, y: (p.y - b.y) / b.height });
  }, 33);
}

function stopCursor(): void {
  if (cursorTimer) clearInterval(cursorTimer);
  cursorTimer = null;
}

function registerIpc(): void {
  ipcMain.handle('sources:list', async (): Promise<SourceInfo[]> => {
    const sources = await desktopCapturer.getSources({
      types: ['screen', 'window'],
      thumbnailSize: { width: 640, height: 360 },
      fetchWindowIcons: true,
    });
    const displays = screen.getAllDisplays();
    return sources
      .filter((s) => s.name !== APP_TITLE && s.name !== HUD_TITLE)
      .map((s, i): SourceInfo => {
        const kind = s.id.startsWith('screen:') ? 'screen' : 'window';
        const d = displays.find((x) => String(x.id) === s.display_id) ?? (kind === 'screen' ? displays[i] : undefined);
        const info: SourceInfo = {
          id: s.id,
          name: kind === 'screen' ? (displays.length > 1 ? s.name : 'Entire screen') : s.name,
          kind,
          thumbnail: s.thumbnail.toDataURL(),
          icon: s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.toDataURL() : null,
        };
        if (kind === 'screen' && d) {
          info.width = Math.round(d.bounds.width * d.scaleFactor);
          info.height = Math.round(d.bounds.height * d.scaleFactor);
        }
        return info;
      });
  });

  ipcMain.handle('sources:select', async (_e, id: string, audio: boolean) => {
    pending = { id, audio };
    selectedDisplay = null;
    if (id.startsWith('screen:')) {
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } });
      const src = sources.find((s) => s.id === id);
      const displays = screen.getAllDisplays();
      selectedDisplay = displays.find((d) => String(d.id) === src?.display_id) ?? (displays.length === 1 ? displays[0] : null);
    }
  });

  ipcMain.handle('rec:start', (_e, ext: string) => store.start(ext));
  ipcMain.handle('rec:chunk', (_e, id: string, data: ArrayBuffer) => store.chunk(id, data));
  ipcMain.handle('rec:abort', (_e, id: string) => store.abort(id));
  ipcMain.handle('rec:finish', (e, id: string, meta: FinishMeta) =>
    store.finish(id, meta, (p) => e.sender.send('rec:finalize-progress', p)));
  ipcMain.handle('rec:skip-shrink', () => store.skipShrink());

  ipcMain.handle('rec:mode', (_e, on: boolean, opts: { hideWindow: boolean; followCursor: boolean }) => {
    if (!mainWin) return;
    if (on) {
      mainWin.setContentProtection(true);
      showHud();
      registerShortcuts();
      startCursor();
      if (opts.hideWindow) mainWin.minimize();
    } else {
      globalShortcut.unregisterAll();
      stopCursor();
      hideHud();
      mainWin.setContentProtection(false);
      if (mainWin.isMinimized()) mainWin.restore();
      mainWin.show();
      mainWin.focus();
    }
  });

  ipcMain.on('hud:update', (_e, state: HudState) => hudWin?.webContents.send('hud:state', state));
  ipcMain.on('hud:command', (_e, cmd: HudCommand) => sendHudCommand(cmd));

  ipcMain.handle('library:list', () => store.list());
  ipcMain.handle('library:info', (_e, file: string) => store.ensureMeta(file));
  ipcMain.handle('library:reveal', (_e, file: string) => { shell.showItemInFolder(file); });
  ipcMain.handle('library:open-folder', async () => { await store.init(); await shell.openPath(store.dir); });
  ipcMain.handle('library:play', async (_e, file: string) => { await shell.openPath(file); });
  ipcMain.handle('library:delete', (_e, file: string) => store.remove(file));
  ipcMain.handle('library:recover', (e, file: string) => {
    if (!store.isRaw(file)) throw new Error('Not a recoverable file');
    return store.finalize(file, null, (p) => e.sender.send('rec:finalize-progress', p));
  });
  ipcMain.handle('library:save-as', async (_e, file: string) => {
    if (!mainWin) return null;
    const res = await dialog.showSaveDialog(mainWin, {
      title: 'Save a copy',
      defaultPath: path.join(app.getPath('desktop'), path.basename(file)),
      filters: [{ name: 'Video', extensions: [path.extname(file).slice(1) || 'mp4'] }],
    });
    if (res.canceled || !res.filePath) return null;
    await fsp.copyFile(file, res.filePath);
    return res.filePath;
  });

  ipcMain.handle('export:encoder', () => detectEncoder());

  ipcMain.handle('export:start', async (e, req: ExportRequest) => {
    const jobId = `job${Date.now().toString(36)}`;
    const sender = e.sender;
    const base = path.basename(req.input, path.extname(req.input));
    const label = req.preset === '4k' ? '4K' : '1080p';
    const speedTag = req.speed !== 1 ? ` ${req.speed}x` : '';
    const output = await store.uniquePath(`${base} (${label}${speedTag})`, '.mp4');
    const job = { child: null as ChildProcess | null, cancelled: false, output };
    jobs.set(jobId, job);

    void (async () => {
      try {
        sender.send('export:progress', { jobId, percent: 0, etaSec: null, stage: 'Preparing…' });
        const info = await probe(req.input);
        const width = info.width ?? req.width ?? 1920;
        const height = info.height ?? req.height ?? 1080;
        const durationMs = info.durationMs ?? req.durationMs;
        const totalMs = durationMs ? durationMs / req.speed : null;
        const enc = await detectEncoder();
        const attempt = async (encoder: string) => runFfmpeg(
          buildExportArgs({
            input: req.input, output, encoder, preset: req.preset, speed: req.speed,
            width, height, hasAudio: info.hasAudio,
          }),
          {
            totalMs,
            onSpawn: (c) => { job.child = c; },
            onProgress: (percent, etaSec) => sender.send('export:progress', {
              jobId, percent, etaSec, stage: `Encoding with ${encoder === 'libx264' ? 'CPU' : enc.label}`,
            }),
          },
        );
        let res = await attempt(enc.encoder);
        if (res.code !== 0 && !job.cancelled && enc.encoder !== 'libx264') {
          res = await attempt('libx264'); // GPU encoder refused this video — fall back to CPU.
        }
        if (job.cancelled) throw new Error('cancelled');
        if (res.code !== 0) throw new Error(lastLines(res.stderr));
        const meta = await probe(output);
        const saved = await store.saveMeta(output, {
          durationMs: meta.durationMs ?? undefined, width: meta.width ?? undefined, height: meta.height ?? undefined,
        });
        sender.send('export:done', { jobId, output, sizeBytes: saved.sizeBytes });
      } catch (err) {
        await fsp.rm(output, { force: true }).catch(() => undefined);
        sender.send('export:error', { jobId, message: String((err as Error).message ?? err), cancelled: job.cancelled });
      } finally {
        jobs.delete(jobId);
      }
    })();
    return jobId;
  });

  ipcMain.handle('export:cancel', (_e, jobId: string) => {
    const job = jobs.get(jobId);
    if (!job) return;
    job.cancelled = true;
    job.child?.kill();
  });
}

function lastLines(text: string): string {
  return text.trim().split(/\r?\n/).slice(-3).join(' ').slice(0, 400) || 'FFmpeg failed';
}

app.whenReady().then(async () => {
  store = new RecordingStore();
  await store.init();

  // Electron needs a handler to answer getDisplayMedia(): we hand back the source
  // the user picked in our own picker, plus Windows system-audio loopback.
  session.defaultSession.setDisplayMediaRequestHandler(async (_req, callback) => {
    const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 1, height: 1 } });
    const src = sources.find((s) => s.id === pending?.id) ?? sources.find((s) => s.id.startsWith('screen:'));
    if (!src) { callback({}); return; }
    if (pending?.audio && process.platform === 'win32') callback({ video: src, audio: 'loopback' });
    else callback({ video: src });
  });

  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => {
    cb(['media', 'display-capture', 'fullscreen', 'clipboard-sanitized-write'].includes(permission));
  });

  registerIpc();
  createMainWindow();
  void detectEncoder();
});

app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => app.quit());
