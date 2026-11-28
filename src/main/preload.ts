// Safe bridge between the UI and the main process (window.baltee).
import { contextBridge, ipcRenderer, IpcRendererEvent } from 'electron';
import type { BalteeApi, FinalizeProgress } from '../shared/types';

function on<T>(channel: string) {
  return (cb: (value: T) => void) => {
    const handler = (_e: IpcRendererEvent, value: T) => cb(value);
    ipcRenderer.on(channel, handler);
    return () => { ipcRenderer.removeListener(channel, handler); };
  };
}

const api: BalteeApi = {
  getSources: () => ipcRenderer.invoke('sources:list'),
  selectSource: (id, audio) => ipcRenderer.invoke('sources:select', id, audio),

  recStart: (ext) => ipcRenderer.invoke('rec:start', ext),
  recChunk: (id, data) => ipcRenderer.invoke('rec:chunk', id, data),
  recFinish: (id, meta) => ipcRenderer.invoke('rec:finish', id, meta),
  recAbort: (id) => ipcRenderer.invoke('rec:abort', id),
  recSkipShrink: () => ipcRenderer.invoke('rec:skip-shrink'),
  onFinalizeProgress: on<FinalizeProgress>('rec:finalize-progress'),

  setRecordingMode: (on, opts) => ipcRenderer.invoke('rec:mode', on, opts),
  onCursor: on('cursor'),
  hudUpdate: (state) => ipcRenderer.send('hud:update', state),
  onHudCommand: on('hud:command'),
  onHudState: on('hud:state'),
  hudCommand: (cmd) => ipcRenderer.send('hud:command', cmd),

  libraryList: () => ipcRenderer.invoke('library:list'),
  libraryInfo: (p) => ipcRenderer.invoke('library:info', p),
  libraryReveal: (p) => ipcRenderer.invoke('library:reveal', p),
  libraryOpenFolder: () => ipcRenderer.invoke('library:open-folder'),
  libraryPlay: (p) => ipcRenderer.invoke('library:play', p),
  libraryDelete: (p) => ipcRenderer.invoke('library:delete', p),
  libraryRecover: (p) => ipcRenderer.invoke('library:recover', p),
  saveCopyAs: (p) => ipcRenderer.invoke('library:save-as', p),

  encoderInfo: () => ipcRenderer.invoke('export:encoder'),
  exportStart: (req) => ipcRenderer.invoke('export:start', req),
  exportCancel: (id) => ipcRenderer.invoke('export:cancel', id),
  onExportProgress: on('export:progress'),
  onExportDone: on('export:done'),
  onExportError: on('export:error'),
};

contextBridge.exposeInMainWorld('baltee', api);
