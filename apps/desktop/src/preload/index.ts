import { contextBridge, ipcRenderer } from 'electron';
import { exposePhase3SunriseApi } from './expose-api.js';

exposePhase3SunriseApi(
  contextBridge,
  (channel: string, payload?: unknown) => ipcRenderer.invoke(channel, payload),
  (channel: string, listener: (payload: unknown) => void) => {
    const wrapped = (_event: unknown, payload: unknown): void => {
      listener(payload);
    };
    ipcRenderer.on(channel, wrapped);
    return () => {
      ipcRenderer.removeListener(channel, wrapped);
    };
  },
);
