/*
 * Mailfish – the IPC surface between the sandboxed user interface and the main process.
 * Every request is checked: it must come from the application's own page (never from the frame
 * that shows a message), and anything beyond the lock screen requires an unlocked vault.
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { ipcMain, type BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import type { RpcResult, SendMethods } from '../shared/types';
import type { Core } from './core';
import { dispatch, type Handlers, type SendHandlers } from './rpc';
import { AppError, errorMessage } from './util';

export interface IpcContext {
  core: Core;
  handlers: Handlers;
  sendHandlers: SendHandlers;
  window(): BrowserWindow | null;
  rendererUrl: string;
}

/** True when both URLs name the same page (query and fragment do not matter). */
export function samePage(a: string, b: string): boolean {
  return a.split(/[?#]/)[0] === b.split(/[?#]/)[0];
}

export function registerIpc(ctx: IpcContext): void {
  /** Only the top frame of the application's own page may talk to the main process. */
  const trusted = (event: IpcMainInvokeEvent | IpcMainEvent): boolean => {
    const win = ctx.window();
    if (!win || event.sender !== win.webContents) return false;
    const frame = event.senderFrame;
    if (!frame || frame !== win.webContents.mainFrame) return false;
    return samePage(frame.url, ctx.rendererUrl);
  };

  ipcMain.handle('mailfish:rpc', async (event, method: unknown, args: unknown): Promise<RpcResult<unknown>> => {
    try {
      if (!trusted(event)) throw new AppError('Request rejected.', 'DENIED');
      return { ok: true, value: await dispatch(ctx.core, ctx.handlers, method, args) };
    } catch (err) {
      const code = err instanceof AppError ? err.code : ((err as NodeJS.ErrnoException)?.code as string | undefined);
      return { ok: false, error: { message: errorMessage(err), code: typeof code === 'string' ? code : undefined } };
    }
  });

  ipcMain.on('mailfish:send', (event, method: unknown, args: unknown) => {
    if (!trusted(event)) return;
    if (typeof method !== 'string' || !Object.prototype.hasOwnProperty.call(ctx.sendHandlers, method)) return;
    try {
      (ctx.sendHandlers[method as keyof SendMethods] as (...a: unknown[]) => void)(...(Array.isArray(args) ? args : []));
    } catch {
      /* fire-and-forget */
    }
  });
}
