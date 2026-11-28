// Developer self-test. Only runs when BALTEE_SMOKE_DIR is set:
//   BALTEE_SMOKE_DIR=out npx electron .            → screenshots of the main views
//   BALTEE_SMOKE_RECORD=1 (also set)                → records ~12 s (custom frame, 60 fps, zoom),
//                                                     Smart shrink, then exports 1080p and 4K
// Settings and recordings live under BALTEE_SMOKE_DIR, never the user's own folders.
import { BrowserWindow } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function runSmoke(win: BrowserWindow, quit: () => void): Promise<void> {
  const dir = process.env.BALTEE_SMOKE_DIR;
  if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  const wc = win.webContents;
  wc.on('console-message', (...args: unknown[]) => {
    const first = args[0] as { message?: string; level?: string } | undefined;
    console.log(`[renderer] ${first?.level ?? ''} ${first?.message ?? String(args[2] ?? '')}`);
  });
  const js = <T = unknown>(code: string) => wc.executeJavaScript(code, true) as Promise<T>;
  const shot = async (name: string) => {
    const img = await win.webContents.capturePage();
    fs.writeFileSync(path.join(dir, `${name}.png`), img.toPNG());
    console.log(`[smoke] screenshot ${name}`);
  };
  try {
    await wait(3500);
    await shot('1-record');
    await js(`document.querySelector('[data-nav="library"]').click()`);
    await wait(1200);
    await shot('2-library');
    await js(`document.querySelector('[data-nav="help"]').click()`);
    await wait(500);
    await shot('3-help');
    await js(`document.querySelector('[data-nav="record"]').click()`);
    await js(`document.querySelector('#changeSource').click()`);
    await wait(2500);
    await shot('4-picker');
    await js(`document.querySelector('#pickerCancel').click()`);

    if (process.env.BALTEE_SMOKE_RECORD) {
      await js(`(() => { const s = JSON.parse(localStorage.getItem('baltee-settings-v1') || '{}');
        Object.assign(s, { countdown: false, hide: true, fps: 60, quality: 'high', shrink: true, aspect: 'custom', customRect: { x: 0.05, y: 0.08, w: 0.62, h: 0.72 }, zoom: true });
        localStorage.setItem('baltee-settings-v1', JSON.stringify(s)); location.reload(); })()`);
      await wait(4000);
      await shot('4b-custom-frame');
      await js(`document.querySelector('#recBtn').click()`);
      await wait(2500);
      await js(`document.querySelector('#zoomIn').click(); document.querySelector('#zoomIn').click();`);
      await wait(1500);
      await shot('5-live');
      const hud = BrowserWindow.getAllWindows().find((w) => w.getTitle().includes('HUD'));
      if (hud) { fs.writeFileSync(path.join(dir, '5b-hud.png'), (await hud.webContents.capturePage()).toPNG()); console.log('[smoke] hud visible', hud.isVisible(), 'main minimized', win.isMinimized()); }
      await wait(9000);
      await js(`document.querySelector('#stopBtn').click()`);
      await wait(1800);
      await shot('5c-saving');
      for (let i = 0; i < 120; i++) {
        await wait(500);
        if (await js<boolean>(`!document.querySelector('#view-preview').hidden`)) break;
      }
      await wait(1500);
      await shot('6-preview');
      console.log('[smoke] toast', await js(`document.querySelector('#toasts').innerText.replace(/\\n/g,' | ')`));
      console.log('[smoke] facts', await js(`document.querySelector('#previewFacts').innerText.replace(/\\n/g,' ')`));
      await js(`document.querySelector('#exportBtn').click()`);
      for (let i = 0; i < 120; i++) {
        await wait(500);
        if (await js<boolean>(`!document.querySelector('#doneBox').hidden`)) break;
      }
      await shot('7-exported');
      console.log('[smoke] export', await js(`document.querySelector('#doneText').innerText`));
      await js(`document.querySelector('input[value="4k"]').click(); document.querySelector('#exportBtn').click()`);
      for (let i = 0; i < 120; i++) { await wait(500); if (await js<boolean>(`!document.querySelector('#doneBox').hidden && document.querySelector('#doneText').innerText.includes('4K')`)) break; }
      console.log('[smoke] export4k', await js(`document.querySelector('#doneText').innerText`));
    }
  } catch (e) {
    console.log('[smoke] failed', e);
  }
  quit();
}
