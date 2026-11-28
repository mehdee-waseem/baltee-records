// Baltee Records — UI controller.
// Views: record (ready/configure) → live (recording) → saving → preview (export).
import { AudioEngine } from './audio.js';
import { Compositor, cropSize, MAX_ZOOM } from './compositor.js';
import { Recorder } from './recorder.js';
import {
  DEFAULT_RECT, FPS_INFO, loadSettings, saveSettings, videoBitrate, type Rect, type Settings,
} from './settings.js';
import {
  $, $$, confirmDialog, errMsg, fmtBytes, fmtDate, fmtEta, fmtTime, h, toast,
} from './util.js';
import type {
  ExportPreset, FinalizeProgress, HudCommand, RecordingInfo, SourceInfo,
} from '../shared/types.js';

const api = window.baltee;
const S: Settings = loadSettings();
const audio = new AudioEngine();

type View = 'record' | 'live' | 'saving' | 'preview' | 'library' | 'help';

interface LiveSession {
  display: MediaStream;
  videoTrack: MediaStreamTrack;
  comp: Compositor | null;
  recorder: Recorder;
  width: number;
  height: number;
  started: boolean;
  stopping: boolean;
  ticker: number;
  isScreen: boolean;
}

let currentView: View = 'record';
let sources: SourceInfo[] = [];
let currentSource: SourceInfo | null = null;
let pickerTab: 'screen' | 'window' = 'screen';
let live: LiveSession | null = null;
let previewItem: RecordingInfo | null = null;
let exportJob: string | null = null;
let lastExport: string | null = null;
let cancelCountdown: (() => void) | null = null;

// ------------------------------------------------------------------ views

function showView(v: View): void {
  currentView = v;
  for (const el of $$('.view')) el.hidden = el.id !== `view-${v}`;
  const navKey = v === 'library' || v === 'help' ? v : 'record';
  for (const b of $$<HTMLButtonElement>('.nav')) {
    b.classList.toggle('on', b.dataset.nav === navKey);
    b.disabled = v === 'live' || v === 'saving';
  }
  if (v === 'library') void refreshLibrary();
}

for (const b of $$<HTMLButtonElement>('.nav')) {
  b.addEventListener('click', () => {
    const target = b.dataset.nav as View;
    if (target === 'record' && previewItem && currentView === 'preview') { showView('record'); return; }
    showView(target);
  });
}

// --------------------------------------------------------------- settings

function bindSettings(): void {
  for (const el of $$('[data-setting]')) {
    const key = el.dataset.setting as keyof Settings;
    if (el.classList.contains('seg')) {
      el.addEventListener('click', (e) => {
        const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-value]');
        if (!b) return;
        const raw = b.dataset.value!;
        setSetting(key, (typeof S[key] === 'number' ? Number(raw) : raw) as never);
      });
    } else if (el instanceof HTMLInputElement && el.type === 'checkbox') {
      el.addEventListener('change', () => setSetting(key, el.checked as never));
    } else if (el instanceof HTMLInputElement && el.type === 'range') {
      el.addEventListener('input', () => setSetting(key, Number(el.value) as never));
    } else if (el instanceof HTMLSelectElement) {
      el.addEventListener('change', () => setSetting(key, el.value as never));
    }
  }
  renderSettings();
}

function renderSettings(): void {
  for (const el of $$('[data-setting]')) {
    const key = el.dataset.setting as keyof Settings;
    const v = S[key];
    if (el.classList.contains('seg')) {
      for (const b of $$<HTMLButtonElement>('button[data-value]', el)) b.classList.toggle('on', b.dataset.value === String(v));
    } else if (el instanceof HTMLInputElement && el.type === 'checkbox') {
      el.checked = !!v;
    } else if (el instanceof HTMLInputElement && el.type === 'range') {
      el.value = String(v);
    } else if (el instanceof HTMLSelectElement && [...el.options].some((o) => o.value === v)) {
      el.value = String(v);
    }
  }
  for (const el of $$('[data-show]')) el.hidden = !S[el.dataset.show as keyof Settings];
  for (const el of $$('[data-on]')) el.classList.toggle('on', !!S[el.dataset.on as keyof Settings]);
  $('#micVolOut').textContent = `${S.micVol}%`;
  $('#sysVolOut').textContent = `${S.sysVol}%`;
  $('#sysStatus').textContent = S.sys ? 'On · records PC audio' : 'Off';
  updateMicStatus();
  updateEstimate();
  updateFrameGuide();
}

function setSetting<K extends keyof Settings>(key: K, value: Settings[K]): void {
  if (S[key] === value) return;
  S[key] = value;
  saveSettings(S);
  renderSettings();
  switch (key) {
    case 'mic':
      if (value) void openMic(); else { audio.closeMic(); updateMicStatus(); }
      break;
    case 'micId': case 'echo': case 'noise': case 'agc': case 'enhance':
      if (S.mic) void openMic();
      break;
    case 'micVol': audio.setMicVolume(S.micVol); break;
    case 'sysVol': audio.setSysVolume(S.sysVol); break;
  }
}

// ----------------------------------------------------------------- audio

async function openMic(): Promise<void> {
  try {
    await audio.openMic({ deviceId: S.micId, echo: S.echo, noise: S.noise, agc: S.agc, enhance: S.enhance });
    audio.setMicVolume(S.micVol);
    await refreshDevices();
  } catch (e) {
    toast(`Microphone unavailable: ${errMsg(e)}`, 'error', 6000);
  }
  updateMicStatus();
}

function updateMicStatus(): void {
  const status = $('#micStatus');
  if (!S.mic) status.textContent = 'Off';
  else if (audio.micStream) status.textContent = audio.micLabel || 'Ready';
  else status.textContent = 'Not connected';
}

async function refreshDevices(): Promise<void> {
  const sel = $<HTMLSelectElement>('#micSelect');
  const devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput');
  sel.replaceChildren(h('option', { value: '' }, 'System default microphone'));
  devices
    .filter((d) => d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications')
    .forEach((d, i) => sel.append(h('option', { value: d.deviceId }, d.label || `Microphone ${i + 1}`)));
  sel.value = [...sel.options].some((o) => o.value === S.micId) ? S.micId : '';
}

navigator.mediaDevices.addEventListener('devicechange', () => { void refreshDevices(); });

let meterLevels = { mic: 0, sys: 0 };
function meterLoop(): void {
  requestAnimationFrame(meterLoop);
  for (const which of ['mic', 'sys'] as const) {
    const { level, hot } = audio.level(which);
    meterLevels[which] = Math.max(level, meterLevels[which] * 0.9);
    for (const m of $$(`[data-meter="${which}"]`)) {
      const bar = m.firstElementChild as HTMLElement;
      bar.style.width = `${(meterLevels[which] * 100).toFixed(1)}%`;
      bar.style.setProperty('--full', `${m.clientWidth}px`);
      m.classList.toggle('hot', hot);
    }
  }
}

// --------------------------------------------------------------- sources

function sourceSize(): { width: number; height: number } {
  return { width: currentSource?.width ?? 1920, height: currentSource?.height ?? 1080 };
}

function updateEstimate(): void {
  const { width, height } = sourceSize();
  const out = cropSize(width, height, S.aspect, S.customRect);
  const bps = videoBitrate(out.width, out.height, S.fps, S.quality) + 192_000;
  const mbPerMin = (bps * 60) / 8 / 1e6;
  const fmt = (n: number) => (n < 10 ? n.toFixed(1) : String(Math.round(n)));
  $('#estimate').textContent = S.shrink
    ? `≈ ${fmt(mbPerMin * 0.3)}–${fmt(mbPerMin * 0.6)} MB / min`
    : `≈ ${fmt(mbPerMin)} MB / min`;
  $('#estimateSub').textContent = `${out.width} × ${out.height} · ${S.fps} fps${S.shrink ? ' · after Smart shrink' : ''}`;
  const info = FPS_INFO[S.fps];
  if (info) {
    $('#fpsName').textContent = `${info.name}:`;
    $('#fpsHint').textContent = info.hint;
  }
}

// ---- custom framing editor (drag on the source preview)

const MIN_CROP = 0.05;
type CropMode = 'move' | 'new' | 'n' | 's' | 'e' | 'w' | 'nw' | 'ne' | 'sw' | 'se';
let cropDrag: { mode: CropMode; px: number; py: number; start: Rect; pointerId: number } | null = null;

/** Places the crop layer exactly over the letterboxed thumbnail image. */
function layoutCropLayer(): void {
  const layer = $('#cropLayer');
  const box = $('#sourceThumbBtn');
  const img = $<HTMLImageElement>('#sourceThumb');
  const { width, height } = sourceSize();
  const iw = img.naturalWidth || width;
  const ih = img.naturalHeight || height;
  const scale = Math.min(box.clientWidth / iw, box.clientHeight / ih);
  const w = iw * scale;
  const hgt = ih * scale;
  layer.style.left = `${(box.clientWidth - w) / 2}px`;
  layer.style.top = `${(box.clientHeight - hgt) / 2}px`;
  layer.style.width = `${w}px`;
  layer.style.height = `${hgt}px`;
}

function renderCropBox(): void {
  const r = S.customRect;
  const el = $('#cropBox');
  el.style.left = `${r.x * 100}%`;
  el.style.top = `${r.y * 100}%`;
  el.style.width = `${r.w * 100}%`;
  el.style.height = `${r.h * 100}%`;
  const { width, height } = sourceSize();
  const out = cropSize(width, height, 'custom', r);
  $('#cropSize').textContent = `${out.width} × ${out.height}`;
}

function cropPoint(e: PointerEvent): { x: number; y: number } {
  const rect = $('#cropLayer').getBoundingClientRect();
  return {
    x: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
    y: Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)),
  };
}

function applyCropDrag(e: PointerEvent): void {
  if (!cropDrag) return;
  const p = cropPoint(e);
  const s = cropDrag.start;
  const dx = p.x - cropDrag.px;
  const dy = p.y - cropDrag.py;
  const c = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  let { x, y, w, h: ht } = s;
  const mode = cropDrag.mode;
  if (mode === 'move') {
    x = c(s.x + dx, 0, 1 - s.w);
    y = c(s.y + dy, 0, 1 - s.h);
  } else if (mode === 'new') {
    x = Math.min(cropDrag.px, p.x);
    y = Math.min(cropDrag.py, p.y);
    w = Math.abs(p.x - cropDrag.px);
    ht = Math.abs(p.y - cropDrag.py);
  } else {
    if (mode.includes('w')) { x = c(s.x + dx, 0, s.x + s.w - MIN_CROP); w = s.x + s.w - x; }
    if (mode.includes('e')) { w = c(s.w + dx, MIN_CROP, 1 - s.x); }
    if (mode.includes('n')) { y = c(s.y + dy, 0, s.y + s.h - MIN_CROP); ht = s.y + s.h - y; }
    if (mode.includes('s')) { ht = c(s.h + dy, MIN_CROP, 1 - s.y); }
  }
  S.customRect = { x, y, w, h: ht };
  renderCropBox();
}

$('#cropLayer').addEventListener('pointerdown', (e) => {
  if (S.aspect !== 'custom' || e.button !== 0) return;
  e.preventDefault();
  e.stopPropagation();
  const target = e.target as HTMLElement;
  const handle = target.dataset.h as CropMode | undefined;
  const mode: CropMode = handle ?? (target.closest('#cropBox') ? 'move' : 'new');
  const p = cropPoint(e);
  cropDrag = { mode, px: p.x, py: p.y, start: { ...S.customRect }, pointerId: e.pointerId };
  $('#cropLayer').setPointerCapture(e.pointerId);
});
$('#cropLayer').addEventListener('pointermove', (e) => { if (cropDrag?.pointerId === e.pointerId) applyCropDrag(e); });
const endCropDrag = (e: PointerEvent) => {
  if (!cropDrag || cropDrag.pointerId !== e.pointerId) return;
  const start = cropDrag.start;
  cropDrag = null;
  if (S.customRect.w < MIN_CROP || S.customRect.h < MIN_CROP) S.customRect = start; // a click, not a box
  saveSettings(S);
  renderCropBox();
  updateEstimate();
};
$('#cropLayer').addEventListener('pointerup', endCropDrag);
$('#cropLayer').addEventListener('pointercancel', endCropDrag);
$('#cropLayer').addEventListener('click', (e) => e.stopPropagation());
$('#cropReset').addEventListener('click', () => {
  S.customRect = { ...DEFAULT_RECT };
  saveSettings(S);
  renderCropBox();
  updateEstimate();
});

function updateFrameGuide(): void {
  const guide = $('#frameGuide');
  const custom = S.aspect === 'custom' && !!currentSource;
  $('#cropLayer').hidden = !custom;
  $('#cropHint').hidden = !custom;
  $('#sourceThumbBtn').classList.toggle('cropping', custom);
  $('#sourceThumbBtn').title = custom ? 'Drag to choose the part of the screen to record' : 'Choose what to record';
  if (custom) {
    guide.hidden = true;
    layoutCropLayer();
    renderCropBox();
    return;
  }
  if (S.aspect === 'source' || !currentSource) { guide.hidden = true; return; }
  const { width, height } = sourceSize();
  const out = cropSize(width, height, S.aspect);
  // The source is letterboxed inside the thumbnail box (object-fit: contain).
  const boxEl = $('#sourceThumbBtn');
  const box = boxEl.clientWidth && boxEl.clientHeight ? boxEl.clientWidth / boxEl.clientHeight : 16 / 9;
  const srcAR = width / height;
  const srcW = srcAR > box ? 100 : (srcAR / box) * 100;
  const srcH = srcAR > box ? (box / srcAR) * 100 : 100;
  guide.style.width = `${(out.width / width) * srcW}%`;
  guide.style.height = `${(out.height / height) * srcH}%`;
  guide.hidden = false;
}

function renderSourceCard(): void {
  const img = $<HTMLImageElement>('#sourceThumb');
  if (!currentSource) {
    img.hidden = true;
    $('#sourceEmpty').hidden = false;
    $('#sourceName').textContent = 'Nothing selected';
    $('#sourceKind').textContent = 'Source';
  } else {
    img.src = currentSource.thumbnail;
    img.hidden = false;
    $('#sourceEmpty').hidden = true;
    $('#sourceName').textContent = currentSource.name;
    $('#sourceKind').textContent = currentSource.kind === 'screen'
      ? `Screen${currentSource.width ? ` · ${currentSource.width} × ${currentSource.height}` : ''}`
      : 'Window';
  }
  updateEstimate();
  updateFrameGuide();
}

async function loadSources(): Promise<void> {
  try {
    sources = await api.getSources();
  } catch (e) {
    toast(`Couldn't list screens: ${errMsg(e)}`, 'error');
    sources = [];
  }
  currentSource = sources.find((s) => s.id === S.sourceId)
    ?? (currentSource ? sources.find((s) => s.id === currentSource!.id) : undefined)
    ?? sources.find((s) => s.kind === 'screen')
    ?? null;
  renderSourceCard();
}

function renderPicker(): void {
  const grid = $('#pickerGrid');
  for (const b of $$<HTMLButtonElement>('#pickerTabs button')) b.classList.toggle('on', b.dataset.tab === pickerTab);
  const list = sources.filter((s) => s.kind === pickerTab);
  if (!list.length) {
    grid.replaceChildren(h('div', { class: 'picker-loading' }, pickerTab === 'window' ? 'No windows found. Open the app you want to record, then refresh.' : 'No screens found.'));
    return;
  }
  grid.replaceChildren(...list.map((s) => {
    const name = h('div', { class: 'pick-name' });
    if (s.icon) name.append(h('img', { src: s.icon, alt: '' }));
    name.append(h('span', { text: s.name, title: s.name }));
    const btn = h('button', { class: `pick${currentSource?.id === s.id ? ' on' : ''}` },
      h('div', { class: 'pick-img' }, h('img', { src: s.thumbnail, alt: '' })), name);
    btn.addEventListener('click', () => {
      currentSource = s;
      S.sourceId = s.id;
      saveSettings(S);
      renderSourceCard();
      $('#picker').hidden = true;
    });
    return btn;
  }));
}

async function openPicker(): Promise<void> {
  $('#picker').hidden = false;
  $('#pickerGrid').replaceChildren(h('div', { class: 'picker-loading' }, 'Looking for screens and windows…'));
  await loadSources();
  if (currentSource) pickerTab = currentSource.kind;
  renderPicker();
}

$('#changeSource').addEventListener('click', () => void openPicker());
$('#sourceThumbBtn').addEventListener('click', () => { if (S.aspect !== 'custom') void openPicker(); });
$('#sourceThumbBtn').addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && S.aspect !== 'custom') { e.preventDefault(); void openPicker(); }
});
$<HTMLImageElement>('#sourceThumb').addEventListener('load', updateFrameGuide);
$('#pickerCancel').addEventListener('click', () => { $('#picker').hidden = true; });
$('#pickerRefresh').addEventListener('click', () => void openPicker());
$('#picker').addEventListener('click', (e) => { if (e.target === $('#picker')) $('#picker').hidden = true; });
for (const b of $$<HTMLButtonElement>('#pickerTabs button')) {
  b.addEventListener('click', () => { pickerTab = b.dataset.tab as 'screen' | 'window'; renderPicker(); });
}

// ------------------------------------------------------------- recording

function countdown(seconds: number): Promise<boolean> {
  return new Promise((resolve) => {
    const overlay = $('#countdown');
    const num = $('#countNum');
    let n = seconds;
    const paint = () => {
      num.textContent = String(n);
      num.style.animation = 'none';
      void num.offsetWidth;
      num.style.animation = '';
    };
    overlay.hidden = false;
    paint();
    const t = window.setInterval(() => {
      n -= 1;
      if (n <= 0) finish(true); else paint();
    }, 1000);
    const finish = (ok: boolean) => {
      clearInterval(t);
      overlay.hidden = true;
      cancelCountdown = null;
      resolve(ok);
    };
    cancelCountdown = () => finish(false);
  });
}

async function startRecording(): Promise<void> {
  if (live) return;
  if (!currentSource) { await openPicker(); return; }
  const recBtn = $<HTMLButtonElement>('#recBtn');
  recBtn.disabled = true;
  let session: LiveSession | null = null;
  try {
    await audio.resume();
    // Refresh the source list so a re-opened window still resolves.
    sources = await api.getSources();
    const fresh = sources.find((s) => s.id === currentSource!.id);
    if (!fresh) {
      toast('That window is no longer open. Please choose a source again.', 'warn');
      await openPicker();
      return;
    }
    currentSource = fresh;
    await api.selectSource(fresh.id, S.sys);
    const display = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: S.fps, max: S.fps } },
      audio: S.sys,
    });
    const videoTrack = display.getVideoTracks()[0];
    try { videoTrack.contentHint = 'detail'; } catch { /* optional */ }
    const sysTrack = display.getAudioTracks()[0] ?? null;
    if (S.sys && !sysTrack) toast("System sound couldn't be captured on this PC — recording your mic only.", 'warn', 6000);

    if (S.mic && !audio.micStream) await openMic();
    audio.attachSystem(S.sys ? sysTrack : null);
    audio.setSysVolume(S.sysVol);

    const wantComp = S.zoom || S.aspect !== 'source';
    let comp: Compositor | null = null;
    if (wantComp && Compositor.supported()) {
      comp = await Compositor.create(videoTrack, {
        fps: S.fps, aspect: S.aspect, rect: S.customRect, follow: S.follow && fresh.kind === 'screen',
      });
    } else if (wantComp) {
      toast('Zoom & framing are not available here — recording the full source.', 'warn');
    }
    const outTrack = comp ? comp.track : videoTrack;
    const st = videoTrack.getSettings();
    const width = comp?.width ?? st.width ?? 1920;
    const height = comp?.height ?? st.height ?? 1080;
    const mixTrack = audio.startMix(S.mic && !!audio.micStream, !!sysTrack && S.sys);
    const stream = new MediaStream(mixTrack ? [outTrack, mixTrack] : [outTrack]);

    session = {
      display, videoTrack, comp, recorder: new Recorder(), width, height,
      started: false, stopping: false, ticker: 0, isScreen: fresh.kind === 'screen',
    };
    live = session;
    videoTrack.addEventListener('ended', () => {
      if (live !== session) return;
      if (session!.started) { toast('The recorded window or screen closed — recording stopped.', 'warn'); void stopRecording(); }
      else cancelCountdown?.();
    });

    const liveVideo = $<HTMLVideoElement>('#liveVideo');
    liveVideo.srcObject = new MediaStream([outTrack]);
    void liveVideo.play().catch(() => undefined);
    $('#zoomCtl').hidden = !comp;
    $('#zoomPill').hidden = !comp;
    $('#followBtn').hidden = !session.isScreen;
    setFollowUi();
    updatePauseUi();
    showView('live');

    if (S.countdown && !(await countdown(3))) {
      await teardown(true);
      showView('record');
      return;
    }
    if (live !== session) return;

    session.recorder.onFatal = (err) => {
      toast(`Couldn't keep saving the recording: ${err.message}`, 'error', 8000);
      void stopRecording();
    };
    await session.recorder.start(stream, videoBitrate(width, height, S.fps, S.quality));
    session.started = true;
    session.ticker = window.setInterval(tickLive, 200);
    tickLive();
    await api.setRecordingMode(true, { hideWindow: S.hide, followCursor: !!comp && session.isScreen });
  } catch (e) {
    const name = e instanceof DOMException ? e.name : '';
    if (name !== 'NotAllowedError' && name !== 'AbortError') toast(`Couldn't start recording: ${errMsg(e)}`, 'error', 7000);
    if (session) await teardown(true);
    showView('record');
  } finally {
    recBtn.disabled = false;
  }
}

function tickLive(): void {
  if (!live) return;
  const elapsed = live.recorder.elapsed();
  const paused = live.recorder.paused;
  $('#liveTimer').textContent = fmtTime(elapsed);
  $('#liveSize').textContent = fmtBytes(live.recorder.bytes);
  const zoom = live.comp?.zoomTarget ?? 1;
  $('#zoomPill').textContent = `${zoom.toFixed(2).replace(/0$/, '')}×`;
  const slider = $<HTMLInputElement>('#zoomSlider');
  if (document.activeElement !== slider) slider.value = String(zoom);
  document.title = `${paused ? '❚❚' : '●'} ${fmtTime(elapsed)} · Baltee Records`;
  api.hudUpdate({
    elapsedMs: elapsed,
    paused,
    level: meterLevels.mic,
    zoom,
    follow: !!live.comp?.follow,
    zoomEnabled: !!live.comp,
  });
}

function updatePauseUi(): void {
  const paused = !!live?.recorder.paused;
  const btn = $('#pauseBtn');
  btn.querySelector('use')!.setAttribute('href', paused ? '#i-play' : '#i-pause');
  btn.querySelector('span')!.textContent = paused ? 'Resume' : 'Pause';
  $('#liveBadge').classList.toggle('paused', paused);
  $('#liveState').textContent = paused ? 'PAUSED' : 'REC';
}

function togglePause(): void {
  if (!live?.started) return;
  if (live.recorder.paused) live.recorder.resume(); else live.recorder.pause();
  updatePauseUi();
  tickLive();
}

function setFollowUi(): void {
  $('#followBtn').classList.toggle('on', !!live?.comp?.follow);
}

async function teardown(abortFile: boolean): Promise<void> {
  const s = live;
  if (!s) return;
  live = null;
  clearInterval(s.ticker);
  if (abortFile && s.started) await s.recorder.abort();
  s.comp?.stop();
  s.display.getTracks().forEach((t) => t.stop());
  audio.stopMix();
  audio.attachSystem(null);
  $<HTMLVideoElement>('#liveVideo').srcObject = null;
  document.title = 'Baltee Records';
  if (s.started) await api.setRecordingMode(false, { hideWindow: false, followCursor: false });
}

async function stopRecording(): Promise<void> {
  const s = live;
  if (!s || s.stopping) return;
  if (!s.started) { cancelCountdown?.(); return; }
  s.stopping = true;
  clearInterval(s.ticker);
  await api.setRecordingMode(false, { hideWindow: false, followCursor: false });
  resetSavingView();
  showView('saving');
  try {
    await s.recorder.stop();
    const { width, height } = s;
    s.started = false; // file is complete; teardown must not delete it
    await teardown(false);
    const info = await s.recorder.finish({ width, height, quality: S.quality, shrink: S.shrink });
    if (info.shrunkFrom) {
      const saved = Math.round((1 - info.sizeBytes / info.shrunkFrom) * 100);
      toast(`Saved · Smart shrink: ${fmtBytes(info.shrunkFrom)} → ${fmtBytes(info.sizeBytes)} (${saved}% smaller)`, 'ok', 7000);
    } else {
      toast('Saved to Videos › Baltee Records', 'ok');
    }
    await openPreview(info);
  } catch (e) {
    await teardown(false);
    toast(`Saving failed: ${errMsg(e)}. Check the Library — the recording can usually be recovered.`, 'error', 9000);
    showView('library');
  }
}

$('#recBtn').addEventListener('click', () => void startRecording());
$('#pauseBtn').addEventListener('click', togglePause);
$('#stopBtn').addEventListener('click', () => void stopRecording());
$('#zoomIn').addEventListener('click', () => { live?.comp?.zoomIn(); tickLive(); });
$('#zoomOut').addEventListener('click', () => { live?.comp?.zoomOut(); tickLive(); });
$('#zoomReset').addEventListener('click', () => { live?.comp?.reset(); tickLive(); });
$<HTMLInputElement>('#zoomSlider').max = String(MAX_ZOOM);
$<HTMLInputElement>('#zoomSlider').addEventListener('input', (e) => {
  live?.comp?.setZoom(Number((e.target as HTMLInputElement).value));
});
$('#followBtn').addEventListener('click', () => {
  if (!live?.comp) return;
  live.comp.follow = !live.comp.follow;
  setFollowUi();
});
$('#liveStage').addEventListener('click', (e) => {
  const comp = live?.comp;
  if (!comp) return;
  const video = $<HTMLVideoElement>('#liveVideo');
  const rect = video.getBoundingClientRect();
  // Account for letterboxing inside the <video> element (object-fit: contain).
  const scale = Math.min(rect.width / comp.width, rect.height / comp.height);
  const w = comp.width * scale;
  const hgt = comp.height * scale;
  const x = (e.clientX - rect.left - (rect.width - w) / 2) / w;
  const y = (e.clientY - rect.top - (rect.height - hgt) / 2) / hgt;
  if (x < 0 || x > 1 || y < 0 || y > 1) return;
  comp.follow = false;
  setFollowUi();
  comp.focusAtOutput(x, y);
  tickLive();
});

api.onCursor((p) => live?.comp?.setCursor(p.x, p.y));
function resetSavingView(): void {
  $('#saveTitle').textContent = 'Saving your recording…';
  $('#saveText').textContent = 'Making the file seekable and ready to play anywhere.';
  $<HTMLElement>('#saveBar').style.width = '0%';
  $('#savePct').textContent = '';
  $('#saveEta').textContent = '';
  $('#skipShrink').hidden = true;
}

api.onFinalizeProgress((p: FinalizeProgress) => {
  if (p.stage === 'shrink') {
    $('#saveTitle').textContent = 'Smart shrink: making the file smaller…';
    $('#saveText').textContent = `Same resolution, motion and voice; only wasted space is removed. Using your ${p.engine ?? 'PC'}.`;
    $('#skipShrink').hidden = false;
  }
  $<HTMLElement>('#saveBar').style.width = `${p.percent.toFixed(1)}%`;
  $('#savePct').textContent = `${Math.floor(p.percent)}%`;
  $('#saveEta').textContent = fmtEta(p.etaSec);
});

$('#skipShrink').addEventListener('click', () => {
  $<HTMLButtonElement>('#skipShrink').hidden = true;
  $('#saveTitle').textContent = 'Keeping the full-size file…';
  void api.recSkipShrink();
});

api.onHudCommand((cmd: HudCommand) => {
  if (!live) return;
  switch (cmd) {
    case 'stop': void stopRecording(); break;
    case 'toggle-pause': togglePause(); break;
    case 'zoom-in': live.comp?.zoomIn(); break;
    case 'zoom-out': live.comp?.zoomOut(); break;
    case 'zoom-reset': live.comp?.reset(); break;
    case 'toggle-follow':
      if (live.comp && live.isScreen) { live.comp.follow = !live.comp.follow; setFollowUi(); }
      break;
  }
  tickLive();
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && cancelCountdown) cancelCountdown();
});

window.addEventListener('beforeunload', (e) => {
  if (live?.started) { e.preventDefault(); e.returnValue = ''; }
});

// --------------------------------------------------------------- preview

function selectedPreset(): ExportPreset | 'original' {
  return (document.querySelector<HTMLInputElement>('input[name="preset"]:checked')?.value ?? '1080p') as ExportPreset | 'original';
}

function estimateBytes(preset: ExportPreset, item: RecordingInfo, speed: number): number | null {
  if (!item.durationMs) return null;
  const sec = item.durationMs / 1000 / speed;
  const sourceBps = (item.sizeBytes * 8) / (item.durationMs / 1000);
  const audioBps = speed > 2 ? 0 : preset === '4k' ? 256_000 : 160_000;
  const pixels = (item.width ?? 1920) * (item.height ?? 1080);
  const videoBps = preset === '1080p'
    ? Math.min(sourceBps * (pixels > 2_100_000 ? 0.6 : 0.8), 4_500_000)
    : Math.min(Math.max(sourceBps * 1.6, 9_000_000), 24_000_000);
  return ((videoBps + audioBps) * sec) / 8;
}

function renderExportOptions(): void {
  const item = previewItem;
  if (!item) return;
  const preset = selectedPreset();
  const speed = Number($<HTMLSelectElement>('#speedSel').value);
  const original = preset === 'original';
  $('#speedField').classList.toggle('disabled', original);
  $('#sizeOriginal').textContent = fmtBytes(item.sizeBytes);
  const e1 = estimateBytes('1080p', item, speed);
  const e4 = estimateBytes('4k', item, speed);
  $('#size1080').textContent = e1 ? `≈ ${fmtBytes(e1)}` : '';
  $('#size4k').textContent = e4 ? `≈ ${fmtBytes(e4)}` : '';
  $('#exportLabel').textContent = original ? 'Save a copy as…' : preset === '4k' ? 'Export 4K Ultra' : 'Export 1080p';
  $('#exportBtn').querySelector('use')!.setAttribute('href', original ? '#i-copy' : '#i-export');
  const note = $('#exportNote');
  const w = item.width ?? 0;
  const hh = item.height ?? 0;
  if (preset === '4k' && w && Math.max(w, hh) < 3840) {
    note.textContent = `Your recording is ${w} × ${hh}. 4K export upscales it with a high-quality filter — sharper on 4K screens and YouTube, but a bigger file.`;
    note.hidden = false;
  } else if (!original && speed > 2) {
    note.textContent = 'Time-lapse removes the sound and plays 8× faster.';
    note.hidden = false;
  } else {
    note.hidden = true;
  }
  const busy = !!exportJob;
  $<HTMLButtonElement>('#exportBtn').disabled = busy;
}

async function openPreview(info: RecordingInfo): Promise<void> {
  const full = (await api.libraryInfo(info.path)) ?? info;
  previewItem = full;
  lastExport = null;
  const video = $<HTMLVideoElement>('#previewVideo');
  video.src = `${full.fileUrl}?v=${full.sizeBytes}`;
  $('#previewTitle').textContent = full.name;
  const facts: Array<[string, string]> = [
    ['Length', full.durationMs ? fmtTime(full.durationMs) : '—'],
    ['Resolution', full.width ? `${full.width} × ${full.height}` : '—'],
    ['File size', fmtBytes(full.sizeBytes)],
    ['Format', full.ext.toUpperCase()],
  ];
  $('#previewFacts').replaceChildren(...facts.map(([k, v]) => h('div', { class: 'fact' }, h('small', { text: k }), h('b', { text: v }))));
  if (!document.querySelector('input[name="preset"]:checked')) $<HTMLInputElement>('input[name="preset"][value="1080p"]').checked = true;
  $('#doneBox').hidden = true;
  $('#jobBox').hidden = !exportJob;
  renderExportOptions();
  showView('preview');
}

for (const r of $$<HTMLInputElement>('input[name="preset"]')) r.addEventListener('change', renderExportOptions);
$('#speedSel').addEventListener('change', renderExportOptions);

$('#exportBtn').addEventListener('click', async () => {
  const item = previewItem;
  if (!item || exportJob) return;
  const preset = selectedPreset();
  if (preset === 'original') {
    const saved = await api.saveCopyAs(item.path).catch((e) => { toast(errMsg(e), 'error'); return null; });
    if (saved) {
      lastExport = saved;
      showDone(`Copy saved · ${saved.split(/[\\/]/).pop()}`);
    }
    return;
  }
  $('#doneBox').hidden = true;
  $('#jobBox').hidden = false;
  $('#jobStage').textContent = 'Preparing…';
  $('#jobPct').textContent = '0%';
  $('#jobEta').textContent = '';
  $<HTMLElement>('#jobBar').style.width = '0%';
  exportJob = 'starting';
  renderExportOptions();
  try {
    exportJob = await api.exportStart({
      input: item.path,
      preset,
      speed: Number($<HTMLSelectElement>('#speedSel').value),
      durationMs: item.durationMs,
      width: item.width,
      height: item.height,
    });
  } catch (e) {
    exportJob = null;
    $('#jobBox').hidden = true;
    toast(`Export failed to start: ${errMsg(e)}`, 'error');
    renderExportOptions();
  }
});

$('#jobCancel').addEventListener('click', () => { if (exportJob && exportJob !== 'starting') void api.exportCancel(exportJob); });

api.onExportProgress((p) => {
  if (p.jobId !== exportJob) return;
  $('#jobStage').textContent = p.stage;
  $('#jobPct').textContent = `${Math.floor(p.percent)}%`;
  $('#jobEta').textContent = fmtEta(p.etaSec);
  $<HTMLElement>('#jobBar').style.width = `${p.percent.toFixed(1)}%`;
});

api.onExportDone((r) => {
  if (r.jobId !== exportJob) return;
  exportJob = null;
  lastExport = r.output;
  $('#jobBox').hidden = true;
  showDone(`Exported · ${fmtBytes(r.sizeBytes)} · ${r.output.split(/[\\/]/).pop()}`);
  renderExportOptions();
  toast('Export finished', 'ok');
});

api.onExportError((e) => {
  if (e.jobId !== exportJob) return;
  exportJob = null;
  $('#jobBox').hidden = true;
  renderExportOptions();
  if (e.cancelled) toast('Export cancelled');
  else toast(`Export failed: ${e.message}`, 'error', 9000);
});

function showDone(text: string): void {
  $('#doneText').textContent = text;
  $('#doneBox').hidden = false;
}

$('#donePlay').addEventListener('click', () => { if (lastExport) void api.libraryPlay(lastExport); });
$('#doneReveal').addEventListener('click', () => { if (lastExport) void api.libraryReveal(lastExport); });
$('#revealBtn').addEventListener('click', () => { if (previewItem) void api.libraryReveal(previewItem.path); });
$('#backBtn').addEventListener('click', () => showView('library'));
$('#newRecBtn').addEventListener('click', () => {
  $<HTMLVideoElement>('#previewVideo').pause();
  showView('record');
});
$('#deleteBtn').addEventListener('click', async () => {
  const item = previewItem;
  if (!item) return;
  const ok = await confirmDialog('Delete this recording?', `"${item.name}" will be moved to the Recycle Bin.`, 'Delete', true);
  if (!ok) return;
  const video = $<HTMLVideoElement>('#previewVideo');
  video.pause();
  video.removeAttribute('src');
  video.load();
  if (await api.libraryDelete(item.path)) {
    previewItem = null;
    toast('Moved to the Recycle Bin');
    showView('library');
  }
});

// --------------------------------------------------------------- library

async function refreshLibrary(): Promise<void> {
  let items: RecordingInfo[] = [];
  try { items = await api.libraryList(); } catch (e) { toast(errMsg(e), 'error'); }
  $('#recoverBanner').hidden = !items.some((i) => i.recoverable);
  if (currentView !== 'library') return;
  const grid = $('#libGrid');
  $('#libEmpty').hidden = items.length > 0;
  grid.replaceChildren(...items.map(libCard));
}

function libCard(item: RecordingInfo): HTMLElement {
  const thumb = h('button', { class: 'lib-thumb', title: item.recoverable ? 'Recover' : 'Open' });
  const v = h('video', { src: `${item.fileUrl}#t=1`, preload: 'metadata', muted: '' });
  v.muted = true;
  thumb.append(v);
  if (item.durationMs) thumb.append(h('span', { class: 'dur', text: fmtTime(item.durationMs) }));
  const tag = item.recoverable ? 'UNSAVED' : /\(4K/.test(item.name) ? '4K' : /\(1080p/.test(item.name) ? '1080p' : '';
  if (tag) thumb.append(h('span', { class: `tag${item.recoverable ? ' warn' : ''}`, text: tag }));

  const open = item.recoverable
    ? h('button', { class: 'btn small primary' }, 'Recover')
    : h('button', { class: 'btn small' }, 'Open');
  const reveal = h('button', { class: 'btn small ghost icon', title: 'Show in folder' });
  reveal.innerHTML = '<svg class="ico"><use href="#i-folder"/></svg>';
  const del = h('button', { class: 'btn small ghost icon danger', title: 'Delete' });
  del.innerHTML = '<svg class="ico"><use href="#i-trash"/></svg>';

  const go = async () => {
    if (!item.recoverable) { await openPreview(item); return; }
    resetSavingView();
    showView('saving');
    try {
      const fixed = await api.libraryRecover(item.path);
      toast('Recording recovered', 'ok');
      await openPreview(fixed);
    } catch (e) {
      toast(`Couldn't recover: ${errMsg(e)}`, 'error');
      showView('library');
    }
  };
  open.addEventListener('click', go);
  thumb.addEventListener('click', go);
  reveal.addEventListener('click', () => void api.libraryReveal(item.path));
  del.addEventListener('click', async () => {
    if (!(await confirmDialog('Delete this recording?', `"${item.name}" will be moved to the Recycle Bin.`, 'Delete', true))) return;
    v.removeAttribute('src');
    v.load();
    if (await api.libraryDelete(item.path)) { toast('Moved to the Recycle Bin'); void refreshLibrary(); }
  });

  const sub = [fmtDate(item.createdMs), fmtBytes(item.sizeBytes), item.width ? `${item.width}×${item.height}` : '']
    .filter(Boolean).join(' · ');
  return h('div', { class: 'card lib-item' },
    thumb,
    h('div', { class: 'lib-body' },
      h('div', { class: 'lib-title', text: item.name, title: item.name }),
      h('div', { class: 'lib-sub', text: sub }),
      h('div', { class: 'lib-actions' }, open, reveal, del)));
}

$('#libRefresh').addEventListener('click', () => void refreshLibrary());
$('#libFolder').addEventListener('click', () => void api.libraryOpenFolder());
$('#recoverGo').addEventListener('click', () => showView('library'));

// ------------------------------------------------------------------ init

async function init(): Promise<void> {
  bindSettings();
  window.addEventListener('resize', updateFrameGuide);
  requestAnimationFrame(meterLoop);
  document.addEventListener('pointerdown', () => void audio.resume(), { capture: true });
  await loadSources();
  if (S.mic) await openMic();
  else await refreshDevices().catch(() => undefined);
  void refreshLibrary();
  api.encoderInfo().then((enc) => {
    $('#encoderTag').innerHTML = `Export engine<b>${enc.hardware ? enc.label : 'CPU'}</b>`;
  }).catch(() => undefined);
}

void init();
