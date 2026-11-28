// Floating recording bar. Lives in its own always-on-top window that is
// excluded from screen capture, and relays button presses to the main window.
import type { HudCommand } from '../shared/types.js';

const api = window.baltee;
const el = (id: string) => document.getElementById(id) as HTMLElement;

function fmt(ms: number): string {
  const t = Math.floor(ms / 1000);
  const hh = Math.floor(t / 3600);
  const mm = Math.floor((t % 3600) / 60);
  const ss = t % 60;
  const p = (n: number) => String(n).padStart(2, '0');
  return hh ? `${hh}:${p(mm)}:${p(ss)}` : `${p(mm)}:${p(ss)}`;
}

const send = (cmd: HudCommand) => () => api.hudCommand(cmd);
el('stop').addEventListener('click', send('stop'));
el('pause').addEventListener('click', send('toggle-pause'));
el('zin').addEventListener('click', send('zoom-in'));
el('zout').addEventListener('click', send('zoom-out'));
el('zoom').addEventListener('click', send('zoom-reset'));
el('follow').addEventListener('click', send('toggle-follow'));

api.onHudState((s) => {
  el('time').textContent = fmt(s.elapsedMs);
  el('bar').classList.toggle('paused', s.paused);
  el('bar').classList.toggle('no-zoom', !s.zoomEnabled);
  el('lvl').style.width = `${Math.round(s.level * 100)}%`;
  el('zoom').textContent = `${s.zoom.toFixed(2).replace(/\.?0+$/, '')}×`;
  el('follow').classList.toggle('on', s.follow);
  el('pauseIcon').setAttribute('d', s.paused ? 'M8 5.5v13l10.5-6.5z' : 'M9 6v12M15 6v12');
});
