<p align="center">
  <img src="assets/icon.png" width="96" alt="Baltee Records logo">
</p>

<h1 align="center">Baltee Records</h1>
<p align="center"><b>Clear screen. Clear voice.</b> A simple Windows screen recorder for lessons, tutorials and sessions.</p>

<p align="center">
  <img src="assets/screenshot.webp" width="860" alt="Baltee Records main window: screen preview, record button, microphone and system sound, motion, framing and voice settings">
</p>

---

## Download & install

1. Go to **[Releases](../../releases/latest)** and download `BalteeRecords-Setup-x.y.z.exe`.
2. Run it. Windows may show "Windows protected your PC" because the app isn't code-signed yet. Click **More info → Run anyway**.
3. Open **Baltee Records** from the Start menu or the desktop shortcut.

Your recordings are saved in **Videos › Baltee Records**.

## What it does

| | |
|---|---|
| **One-click recording** | Pick a screen or window from thumbnails, press the big red button. A 3-second countdown, then the app gets out of your way. |
| **Floating control bar** | Timer, mic level, pause, stop and zoom, always on top and **never visible in your video**. |
| **Crystal-clear voice** | Noise suppression, echo cancellation, auto volume and "Voice enhance" (rumble cut, clarity boost, gentle compression), plus live level meters. |
| **System sound** | Records what your PC plays (videos, Zoom/Meet/Teams participants), mixed with your mic, each with its own volume. |
| **Zoom & framing** | Smooth zoom up to 4×, zoom that **follows your mouse**, click-to-focus, and framing presets: Full, 16:9, 9:16 (Shorts/Reels), 1:1, 4:3, or **Custom**: drag a box on the preview to record exactly that part of the screen. |
| **Motion (fps)** | 60, 30, **25 (Balanced, recommended for teaching)**, 15, or 5 fps. |
| **Smart shrink** | After you stop, the video is re-encoded at constant *quality* on your graphics card. The recorder has to spend the same amount of data every second, even when nothing moves; Smart shrink removes that waste. On a real 26-minute lesson (1440p, 30 fps) the file went from 741 MB to 386 MB (48% smaller) in about 3 minutes, with the same resolution, motion and voice (the audio is copied untouched). Videos with lots of motion shrink less. You can skip it for any recording. |
| **Crash-safe saving** | Video is written to disk every second. If the PC or app crashes, open **Library → Recover**. |
| **Preview & export** | Instant preview, then one click: **Original**, **1080p Space-saver** (exactly 1920×1080, small files) or **4K Ultra** (exactly 3840×2160, max detail). Shows the estimated size, progress and time left, and you can cancel. Optional speed-up (1.25×, 1.5×, 2×, 8× time-lapse). |
| **Fast exports** | Uses your graphics card (NVIDIA / Intel / AMD) when it can, and falls back to the CPU automatically. |

### Global shortcuts (while recording)

| Keys | Action |
|---|---|
| `Ctrl` `Alt` `S` | Stop |
| `Ctrl` `Alt` `P` | Pause / resume |
| `Ctrl` `Alt` `↑` / `↓` | Zoom in / out |
| `Ctrl` `Alt` `0` | Reset zoom |
| `Ctrl` `Alt` `F` | Zoom follows mouse on/off |

### Tips for the best quality

- Record your **Entire screen** at **25 fps** with **High** quality and **Smart shrink** on. That's ideal for teaching.
- Why do 30 and 60 fps take more space? They store more pictures every second (60 fps is twice as many as 30). In 1.1, 60 fps records about 1.3× the data of 30 fps (it was 1.5×), and Smart shrink then roughly halves the file.
- Wear **headphones** when recording calls, so other people's voices don't echo into your mic.
- Keep the mic meter in the **green** while you talk, not red.
- Export **1080p** for sharing or uploading, and **4K** when fine detail matters.

---

## For developers

**Stack:** Electron + TypeScript (no framework, no bundler), FFmpeg (bundled via `ffmpeg-static`), electron-builder.

```
src/
  main/            Electron main process (Node)
    main.ts        windows, IPC, screen-source handler + system-audio loopback, shortcuts, exports
    store.ts       streams recording chunks to disk, finalizes/remuxes, library, crash recovery
    ffmpeg.ts      FFmpeg runner with progress, GPU encoder detection, export presets
    preload.ts     secure bridge exposed as window.baltee
    smoke.ts       developer self-test (only runs when BALTEE_SMOKE_DIR is set)
  renderer/        UI (browser side)
    index.html / styles.css / app.ts    main window and views
    audio.ts       mic processing chain, system audio, mixer, meters
    compositor.ts  live zoom / pan / framing (insertable streams + OffscreenCanvas)
    recorder.ts    MediaRecorder → 1-second chunks → disk
    settings.ts    saved preferences + bitrate model
    hud.html/.ts   floating recording bar
  shared/types.ts  types shared across processes (the IPC contract)
```

### Run locally

```bash
npm install
npm start          # build + launch
npm run dist       # build the Windows installer into release/
```

If npm says install scripts were blocked, run
`npm install-scripts approve electron ffmpeg-static electron-winstaller` and then `npm rebuild`.

### Self-test

```bash
# PowerShell
$env:BALTEE_SMOKE_DIR="smoke-out"; npx electron .
# also record ~10 s and export 1080p + 4K:
$env:BALTEE_SMOKE_RECORD="1"; npx electron .
```

Screenshots of each screen are written to `smoke-out/`. The self-test uses its own settings and
recordings folder inside `smoke-out/`, so it never touches your real recordings.

### Releasing a new version

1. Bump `version` in `package.json`.
2. Commit, then tag and push: `git tag v1.0.1 && git push --tags`.
3. GitHub Actions builds the installer and attaches it to a new Release automatically.
