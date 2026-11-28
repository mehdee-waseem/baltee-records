<p align="center">
  <img src="assets/icon.png" width="96" alt="Baltee Records logo">
</p>

<h1 align="center">Baltee Records</h1>
<p align="center"><b>Clear screen. Clear voice.</b> A simple Windows screen recorder for lessons, tutorials and sessions.</p>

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
| **Zoom & framing** | Smooth zoom up to 4×, zoom that **follows your mouse**, click-to-focus, and framing presets: Full, 16:9, 9:16 (Shorts/Reels), 1:1, 4:3. |
| **Motion presets** | Extra smooth (60 fps), Smooth (30 fps), Light (15 fps), Slides (5 fps). |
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

- Record your **Entire screen** at **Smooth (30 fps)** with **High** quality. That's ideal for teaching.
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

Screenshots of each screen are written to `smoke-out/`.

### Releasing a new version

1. Bump `version` in `package.json`.
2. Commit, then tag and push: `git tag v1.0.1 && git push --tags`.
3. GitHub Actions builds the installer and attaches it to a new Release automatically.
