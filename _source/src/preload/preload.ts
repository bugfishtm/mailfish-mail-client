/*
 * mailfish – preload script. Runs sandboxed and exposes exactly four functions
 * to the user interface; the UI has no other way to reach the system.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { Bridge, MainEvent } from '../shared/types';

const listeners = new Set<(event: MainEvent) => void>();

ipcRenderer.on('mailfish:event', (_event, payload: MainEvent) => {
  for (const listener of listeners) {
    try {
      listener(payload);
    } catch (err) {
      console.error(err);
    }
  }
});

const bridge: Bridge = {
  rpc: (method, ...args) => ipcRenderer.invoke('mailfish:rpc', method, args),
  send: (method, ...args) => ipcRenderer.send('mailfish:send', method, args),
  on: (listener) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },
};

contextBridge.exposeInMainWorld('mailfish', bridge);
