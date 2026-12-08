import { contextBridge, ipcRenderer } from 'electron';
import type {
  AppState,
  BallApi,
  MonitorFilter,
  OverlayName,
  SaveConfigResult,
  WebSocketEvent,
} from '../shared/types.ts';

const api: BallApi = {
  getState: () => ipcRenderer.invoke('app:getState') as Promise<AppState>,
  getVersion: () => ipcRenderer.invoke('app:getVersion') as Promise<string>,
  togglePanel: () => ipcRenderer.invoke('panel:toggle') as Promise<void>,
  setOverlay: (overlay: OverlayName) =>
    ipcRenderer.invoke('panel:setOverlay', overlay) as Promise<void>,
  dragStart: (x: number, y: number) =>
    ipcRenderer.invoke('ball:dragStart', x, y) as Promise<void>,
  dragEnd: () => ipcRenderer.invoke('ball:dragEnd') as Promise<void>,
  contextMenu: () => ipcRenderer.invoke('ball:contextMenu') as Promise<void>,
  hideBall: () => ipcRenderer.invoke('ball:hide') as Promise<void>,
  saveConfig: (patch: unknown) =>
    ipcRenderer.invoke('config:save', patch) as Promise<SaveConfigResult>,
  webNavigate: (url: string) =>
    ipcRenderer.invoke('web:navigate', url) as Promise<{ ok: boolean; error?: string }>,
  webBack: () => ipcRenderer.invoke('web:back') as Promise<void>,
  webForward: () => ipcRenderer.invoke('web:forward') as Promise<void>,
  webReload: () => ipcRenderer.invoke('web:reload') as Promise<void>,
  webCopyUrl: () => ipcRenderer.invoke('web:copyUrl') as Promise<string>,
  monitorQuery: (filter: MonitorFilter) =>
    ipcRenderer.invoke('monitor:query', filter) as Promise<WebSocketEvent[]>,
  monitorClear: () => ipcRenderer.invoke('monitor:clear') as Promise<void>,
  updateCheck: () => ipcRenderer.invoke('update:check') as Promise<void>,
  updateDownload: () => ipcRenderer.invoke('update:download') as Promise<void>,
  updateCancel: () => ipcRenderer.invoke('update:cancel') as Promise<void>,
  updateInstall: () => ipcRenderer.invoke('update:install') as Promise<void>,
  quit: () => ipcRenderer.invoke('app:quit') as Promise<void>,
  onState: (listener) => {
    const handler = (_event: unknown, state: AppState) => listener(state);
    ipcRenderer.on('app:state', handler);
    return () => ipcRenderer.removeListener('app:state', handler);
  },
  onMonitorEvent: (listener) => {
    const handler = (_event: unknown, event: WebSocketEvent) => listener(event);
    ipcRenderer.on('monitor:event', handler);
    return () => ipcRenderer.removeListener('monitor:event', handler);
  },
  onNotice: (listener) => {
    const handler = (_event: unknown, message: string) => listener(message);
    ipcRenderer.on('ui:notice', handler);
    return () => ipcRenderer.removeListener('ui:notice', handler);
  },
};

contextBridge.exposeInMainWorld('ballApi', api);
