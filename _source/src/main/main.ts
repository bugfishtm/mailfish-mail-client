/*
 * Mailfish – a private, encrypted e-mail and contacts client.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) <https://bugfish.eu>
 *
 * This program is free software: you can redistribute it and/or modify it under
 * the terms of the GNU General Public License, version 3, as published by the
 * Free Software Foundation.
 *
 * This program is distributed in the hope that it will be useful, but WITHOUT
 * ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS
 * FOR A PARTICULAR PURPOSE. See the GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License along with
 * this program. If not, see <https://www.gnu.org/licenses/>.
 */
import { app, BrowserWindow, clipboard, dialog, Menu, nativeImage, Notification, powerMonitor, protocol, screen, session, shell, type Session, type WebContents } from 'electron';
import { existsSync, promises as fsp } from 'node:fs';
import path from 'node:path';
import { BUILTIN_THEMES } from '../shared/defaults';
import type { MainEvent, Settings } from '../shared/types';
import { Core, type LockReason } from './core';
import { registerIpc } from './ipc';
import { VIEW_SCHEME } from './mail/viewer';
import { ensureDataDir, resolveLocation } from './paths';
import { createHandlers, type Desktop } from './rpc';
import { paintDot, TrayIcon, UNREAD_COLOR } from './tray';

// Windows groups taskbar buttons by this id and remembers an icon for it. A development build runs inside electron.exe:
// with the same id its icon would end up on the installed program.
const APP_ID = app.isPackaged ? 'eu.bugfish.mailfish' : 'eu.bugfish.mailfish.development';

/* ------------------------------------------------------------------ */
/* Start-up: decide where the data lives before Chromium touches disk   */
/* ------------------------------------------------------------------ */

app.setName('Mailfish');
// A development build never opens the vault of an installed copy by accident: it has a folder of its own.
const appDataDir = path.join(app.getPath('appData'), app.isPackaged ? 'Mailfish' : 'Mailfish Development');
const location = resolveLocation({
  appDataDir,
  exeDir: path.dirname(app.getPath('exe')),
  argv: process.argv.slice(1),
  env: process.env,
  packaged: app.isPackaged,
});
ensureDataDir(location.dataDir);

// Chromium keeps a little state of its own (GPU cache and the like). In portable and forced mode
// it goes next to the data so that nothing is left in the profile. Nothing of your mail is in
// there: the user interface runs in a session that only exists in memory (see below).
const runtimeDir = location.source === 'portable' || location.source === 'forced' ? path.join(location.dataDir, 'runtime') : path.join(appDataDir, 'runtime');
app.setPath('userData', runtimeDir);
app.setPath('sessionData', runtimeDir);

// A released build must not be scriptable from outside through the debugging interfaces.
const debugSwitches = ['remote-debugging-port', 'remote-debugging-pipe', 'inspect', 'inspect-brk', 'inspect-port', 'js-flags'];
if (app.isPackaged && debugSwitches.some((name) => app.commandLine.hasSwitch(name))) {
  dialog.showErrorBox('Mailfish', 'Mailfish does not start with debugging switches on the command line.');
  app.exit(1);
}

app.enableSandbox();
app.commandLine.appendSwitch('disable-features', 'HardwareMediaKeyHandling,MediaSessionService,Translate,AutofillServerCommunication');
// Every frame of another origin gets a process of its own – the frame that shows a message in particular.
app.commandLine.appendSwitch('site-per-process');
// The window never talks to the network (mail connections are made by the main process itself),
// so the browser side needs no proxy – and must not go looking for one (WPAD) on the local network.
app.commandLine.appendSwitch('no-proxy-server');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.exit(0);

// The user interface is served from its own scheme instead of file://, so the page has a real
// origin and cannot read files. Messages are served from a second scheme, one origin per message.
const rendererRoot = path.join(__dirname, '..', 'renderer');
const UI_SCHEME = 'mailfish';
const UI_ORIGIN = `${UI_SCHEME}://app`;
const rendererUrl = `${UI_ORIGIN}/index.html`;
protocol.registerSchemesAsPrivileged([
  { scheme: UI_SCHEME, privileges: { standard: true, secure: true } },
  { scheme: VIEW_SCHEME, privileges: { standard: true, secure: true } },
]);

const UI_CSP = `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: ${VIEW_SCHEME}:; frame-src ${VIEW_SCHEME}:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
const UI_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

let mainWindow: BrowserWindow | null = null;
let quitting = false;
const iconFile = path.join(__dirname, 'icon.png');
let unread = 0;

function send(event: MainEvent): void {
  const win = mainWindow;
  if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
  try {
    win.webContents.send('mailfish:event', event);
  } catch {
    /* the window is going away */
  }
}

function focusWindow(): void {
  const win = mainWindow;
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

/* ------------------------------------------------------------------ */
/* The engine                                                           */
/* ------------------------------------------------------------------ */

function notifyNewMail(event: Extract<MainEvent, { type: 'new-mail' }>): void {
  const current = core.settings.get().notifications;
  if (!current.enabled || !Notification.isSupported()) return;
  if (current.onlyInbox && event.folder.toUpperCase() !== 'INBOX') return;
  const win = mainWindow;
  if (win && !win.isDestroyed() && win.isFocused()) return;
  const account = core.vault.unlocked ? core.vault.findAccount(event.accountId) : undefined;
  const title = event.count > 1 ? `${event.count} new messages` : 'New message';
  const lines: string[] = [];
  if (current.content !== 'none' && event.from) lines.push(event.from);
  if (current.content === 'full' && event.subject) lines.push(event.subject);
  if (account && core.vault.data.accounts.length > 1) lines.push(account.name);
  const notification = new Notification({ title, body: lines.join('\n'), silent: false });
  notification.on('click', () => {
    focusWindow();
    send({ type: 'menu', command: `open-folder\u001f${event.accountId}\u001f${event.folder}` });
  });
  notification.show();
}

const core = new Core({
  dataDir: location.dataDir,
  appVersion: app.getVersion(),
  // Asked for when it is needed: Electron only knows the locale once it is ready.
  locale: () => (app.isReady() ? app.getSystemLocale() : ''),
  emit: (event) => {
    if (event.type === 'new-mail') notifyNewMail(event);
    send(event);
  },
  shell: {
    saveDialog: async (options) => {
      const win = mainWindow;
      if (!win) return null;
      const result = await dialog.showSaveDialog(win, { title: options.title, defaultPath: options.defaultPath, filters: options.filters });
      return result.canceled || !result.filePath ? null : result.filePath;
    },
    pickFolder: async (title) => {
      const win = mainWindow;
      if (!win) return null;
      const result = await dialog.showOpenDialog(win, { title, properties: ['openDirectory', 'createDirectory'] });
      return result.canceled || !result.filePaths.length ? null : result.filePaths[0];
    },
    openPath: async (file) => {
      const error = await shell.openPath(file);
      if (error) throw new Error(error);
    },
    print: (url) => printView(url),
  },
});

/* ------------------------------------------------------------------ */
/* Locking                                                              */
/* ------------------------------------------------------------------ */

let idleTimer: NodeJS.Timeout | null = null;
let lastActivity = Date.now();
let clearClipboard: () => void = () => undefined;

function lock(reason: LockReason): Promise<void> {
  if (!core.vault.unlocked) return Promise.resolve();
  clearClipboard();
  setBadge(0);
  return core.lock(reason).catch(() => undefined);
}

function noteActivity(): void {
  lastActivity = Date.now();
}

function startIdleWatch(): void {
  if (idleTimer) clearInterval(idleTimer);
  idleTimer = setInterval(() => {
    const minutes = core.settings.get().security.autoLockMinutes;
    if (!core.unlocked || minutes <= 0) return;
    if (Date.now() - lastActivity >= minutes * 60_000) lock('idle');
  }, 5_000);
  idleTimer.unref();
}

core.vault.on('unlocked', noteActivity);
core.vault.on('unlocked', () => tray.update({ unlocked: true }));
core.vault.on('locked', () => tray.update({ unlocked: false, unread: 0 }));

/* ------------------------------------------------------------------ */
/* Window                                                               */
/* ------------------------------------------------------------------ */

function themeColors(current: Settings): { color: string; symbolColor: string } {
  const theme = [...BUILTIN_THEMES, ...current.appearance.customThemes].find((t) => t.id === current.appearance.themeId) ?? BUILTIN_THEMES[0];
  return { color: theme.colors.bgSunken, symbolColor: theme.colors.text };
}

function restoredBounds(current: Settings): { width: number; height: number; x?: number; y?: number } {
  const { width, height, x, y } = current.window;
  if (typeof x !== 'number' || typeof y !== 'number') return { width, height };
  // Only reuse a position that is still on a connected display.
  const visible = screen.getAllDisplays().some((display) => {
    const area = display.workArea;
    return x + 120 < area.x + area.width && x + width - 120 > area.x && y >= area.y - 10 && y + 60 < area.y + area.height;
  });
  return visible ? { width, height, x, y } : { width, height };
}

/** A small filled circle for the taskbar: there is unread mail. No number, no sender – nothing to read over a shoulder. */
function badgeImage(color: string): Electron.NativeImage {
  const size = 32;
  const pixels = Buffer.alloc(size * size * 4);
  paintDot(pixels, size, size / 2, size / 2, 14, color);
  return nativeImage.createFromBitmap(pixels, { width: size, height: size });
}

/** The icon in the notification area. Without it (switched off, or no such area) closing the window ends the program. */
const tray = new TrayIcon(iconFile, {
  show: () => focusWindow(),
  compose: () => {
    focusWindow();
    send({ type: 'menu', command: 'compose' });
  },
  sync: () => {
    if (core.unlocked) void core.mail.syncAll();
  },
  lock: () => void lock('manual'),
  quit: () => quit(),
});

function setBadge(count: number): void {
  unread = count;
  tray.update({ unread: count });
  const win = mainWindow;
  if (!win || win.isDestroyed()) return;
  const show = count > 0 && core.settings.get().notifications.taskbarBadge;
  try {
    if (process.platform === 'win32') win.setOverlayIcon(show ? badgeImage(UNREAD_COLOR) : null, show ? 'Unread mail' : '');
    else app.setBadgeCount(show ? count : 0);
  } catch {
    /* not supported everywhere */
  }
}

function applySettings(win: BrowserWindow, current: Settings): void {
  try {
    win.setContentProtection(current.security.blockScreenCapture);
  } catch {
    /* not supported everywhere */
  }
  if (!win.webContents.isDestroyed()) {
    win.webContents.setZoomFactor(current.appearance.uiScale);
    try {
      win.webContents.session.setSpellCheckerEnabled(current.compose.spellcheck);
    } catch {
      /* not supported everywhere */
    }
  }
  try {
    // The page draws a 40 px title bar; the window buttons have to grow with the zoom.
    win.setTitleBarOverlay({ height: Math.round(40 * current.appearance.uiScale) });
  } catch {
    /* not supported on this platform */
  }
  setBadge(unread);
  tray.setEnabled(current.general.trayIcon);
}

/** The session of the user interface exists in memory only: no cache, no cookies, no history on disk. */
function uiSession(): Session {
  return session.fromPartition('mailfish-ui', { cache: false });
}

function serveSchemes(ses: Session): void {
  // The files of the user interface, and nothing else, at mailfish://app/.
  ses.protocol.handle(UI_SCHEME, async (request) => {
    try {
      const url = new URL(request.url);
      if (request.method !== 'GET' || url.host !== 'app') return new Response(null, { status: 403 });
      const relative = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
      const file = path.resolve(rendererRoot, relative);
      if (!file.startsWith(rendererRoot + path.sep)) return new Response(null, { status: 403 });
      const type = UI_TYPES[path.extname(file).toLowerCase()];
      if (!type) return new Response(null, { status: 404 });
      const data = await fsp.readFile(file);
      return new Response(new Uint8Array(data), {
        headers: {
          'content-type': type,
          'x-content-type-options': 'nosniff',
          'cache-control': 'no-store',
          ...(type.startsWith('text/html') ? { 'content-security-policy': UI_CSP } : {}),
        },
      });
    } catch {
      return new Response(null, { status: 404 });
    }
  });
  // Messages, their pictures and contact photos at mailfish-view://…; answered from memory.
  ses.protocol.handle(VIEW_SCHEME, (request) => (core.unlocked ? core.viewer.handle({ url: request.url, method: request.method }) : new Response(null, { status: 403 })));
}

function hardenSession(ses: Session): void {
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  if (typeof ses.setDevicePermissionHandler === 'function') ses.setDevicePermissionHandler(() => false);
  // Nothing the window shows may reach the network: every request that is not one of the
  // application's own files or a prepared message is cancelled. Remote pictures are fetched by
  // the main process – without cookies, without a referrer – and handed to the frame.
  ses.webRequest.onBeforeRequest((details, callback) => {
    const url = details.url;
    const own = url.startsWith(`${UI_ORIGIN}/`) || url.startsWith(`${VIEW_SCHEME}://`);
    const inline = url.startsWith('data:') || url.startsWith('blob:') || url === 'about:blank' || url === 'about:srcdoc';
    const devtools = !app.isPackaged && (url.startsWith('devtools:') || url.startsWith('chrome-extension:'));
    callback({ cancel: !(own || inline || devtools) });
  });
  ses.on('will-download', (event) => event.preventDefault());
  // Spell checking uses the dictionaries of Windows. Should the browser ever want to fetch one of
  // its own, the request ends at this computer instead of at a dictionary server.
  ses.setSpellCheckerDictionaryDownloadURL('http://127.0.0.1:9/');
}

function isView(url: string | undefined): boolean {
  return typeof url === 'string' && url.startsWith(`${VIEW_SCHEME}://`);
}

function viewToken(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

/** What happens inside the frame that shows a message is reported to the interface; the frame itself can do nothing. */
function watchMessageFrame(contents: WebContents): void {
  contents.on('will-frame-navigate', (event) => {
    if (event.isMainFrame) {
      event.preventDefault();
      return;
    }
    // The interface puts a prepared message into the frame; everything else is a click on a link.
    if (isView(event.url) && !isView(event.initiator?.url)) return;
    event.preventDefault();
    const from = event.frame?.url ?? event.initiator?.url ?? '';
    if (/^(https?:|mailto:)/i.test(event.url)) send({ type: 'mail-link', token: isView(from) ? viewToken(from) : '', url: event.url });
  });
  contents.on('context-menu', (_event, params) => {
    if (isView(params.frameURL)) {
      send({ type: 'mail-context', x: params.x, y: params.y, linkUrl: /^(https?:|mailto:)/i.test(params.linkURL) ? params.linkURL : '', selection: params.selectionText.slice(0, 20000), imageUrl: isView(params.srcURL) ? params.srcURL : '' });
    } else if (params.isEditable && params.misspelledWord) {
      send({ type: 'spell-context', x: params.x, y: params.y, word: params.misspelledWord, suggestions: params.dictionarySuggestions.slice(0, 8) });
    }
  });
  contents.on('before-input-event', (_event, input) => {
    if (!app.isPackaged && input.type === 'keyDown' && input.key === 'F12') contents.toggleDevTools();
    if (input.type !== 'keyDown') return;
    // Keys pressed while a message has the focus never reach the page; pass them on so that shortcuts keep working.
    const focused = (contents as WebContents & { focusedFrame?: Electron.WebFrameMain | null }).focusedFrame;
    if (focused && isView(focused.url)) send({ type: 'frame-key', key: input.key, code: input.code, ctrl: input.control || input.meta, shift: input.shift, alt: input.alt });
  });
}

/** Tells the taskbar which program this window belongs to: its icon and how it is started again when it is pinned. */
function describeWindow(win: BrowserWindow): void {
  if (process.platform !== 'win32') return;
  try {
    const own = location.source === 'forced' ? ` "--data-dir=${location.dataDir}"` : '';
    win.setAppDetails({
      appId: APP_ID,
      ...(app.isPackaged ? { appIconPath: process.execPath, appIconIndex: 0, relaunchCommand: `"${process.execPath}"${own}`, relaunchDisplayName: 'Mailfish' } : {}),
    });
  } catch {
    /* only a detail of the taskbar */
  }
}

/** Out of sight, still running: the program stays in the notification area. */
function hideToTray(win: BrowserWindow): void {
  win.hide();
  if (core.settings.get().security.lockOnMinimize) void lock('minimize');
}

function createWindow(): void {
  const current = core.settings.get();
  const colors = themeColors(current);
  const win = new BrowserWindow({
    ...restoredBounds(current),
    minWidth: 860,
    minHeight: 560,
    show: false,
    title: 'Mailfish',
    backgroundColor: colors.color,
    icon: existsSync(iconFile) ? iconFile : undefined,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: colors.color, symbolColor: colors.symbolColor, height: Math.round(40 * current.appearance.uiScale) },
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      session: uiSession(),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      spellcheck: true,
      navigateOnDragDrop: false,
      backgroundThrottling: false,
      devTools: !app.isPackaged,
      disableDialogs: true,
      safeDialogs: true,
    },
  });
  mainWindow = win;
  describeWindow(win);
  if (current.window.maximized) win.maximize();

  win.once('ready-to-show', () => {
    applySettings(win, core.settings.get());
    win.show();
  });
  win.webContents.on('did-finish-load', () => applySettings(win, core.settings.get()));

  // Remember size and position.
  let boundsTimer: NodeJS.Timeout | null = null;
  const saveBounds = (): void => {
    if (boundsTimer) clearTimeout(boundsTimer);
    boundsTimer = setTimeout(() => {
      if (win.isDestroyed() || win.isMinimized()) return;
      const bounds = win.getNormalBounds();
      core.settings.update({ window: { width: bounds.width, height: bounds.height, x: bounds.x, y: bounds.y, maximized: win.isMaximized() } }, { silent: true });
    }, 400);
  };
  win.on('resize', saveBounds);
  win.on('move', saveBounds);
  win.on('maximize', saveBounds);
  win.on('unmaximize', saveBounds);

  win.on('minimize', () => {
    if (core.settings.get().general.minimizeToTray && tray.visible) hideToTray(win);
    else if (core.settings.get().security.lockOnMinimize) void lock('minimize');
  });
  win.on('focus', () => win.flashFrame(false));

  win.on('close', (event) => {
    if (!quitting && core.settings.get().general.closeToTray && tray.visible) {
      event.preventDefault();
      hideToTray(win);
      return;
    }
    quitting = true;
  });
  // Windows is shutting down or the user signs out: closing must not be held up.
  win.on('session-end', () => {
    quitting = true;
  });
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
    core.prompts.cancelAll();
  });

  // The page is replaced when the renderer dies; nothing of the old state survives, so everything locks.
  win.webContents.on('render-process-gone', (_event, details) => {
    if (quitting || details.reason === 'clean-exit') return;
    void core.lock('manual').then(() => {
      if (!win.isDestroyed()) void win.loadURL(rendererUrl);
    });
  });

  watchMessageFrame(win.webContents);
  void win.loadURL(rendererUrl);
}

/** Prints a prepared message from a window nobody sees. */
async function printView(url: string): Promise<void> {
  if (!isView(url)) throw new Error('Only messages can be printed.');
  const printer = new BrowserWindow({
    show: false,
    width: 820,
    height: 1100,
    parent: mainWindow ?? undefined,
    webPreferences: { session: uiSession(), sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, webSecurity: true, devTools: false },
  });
  try {
    await printer.loadURL(url);
    await new Promise<void>((resolve, reject) => {
      printer.webContents.print({ printBackground: false }, (success, reason) => {
        if (success || !reason || /cancel/i.test(reason)) resolve();
        else reject(new Error(`Printing failed: ${reason}`));
      });
    });
  } finally {
    if (!printer.isDestroyed()) printer.destroy();
  }
}

/* ------------------------------------------------------------------ */
/* Hardening                                                            */
/* ------------------------------------------------------------------ */

app.on('web-contents-created', (_event, contents) => {
  // The interface is a single local page: it never navigates, opens windows or embeds other content.
  contents.on('will-navigate', (event) => event.preventDefault());
  contents.on('will-redirect', (event) => event.preventDefault());
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.setVisualZoomLevelLimits(1, 1).catch(() => undefined);
});

/* ------------------------------------------------------------------ */
/* Life cycle                                                           */
/* ------------------------------------------------------------------ */

function quit(): void {
  quitting = true;
  app.quit();
}

process.on('uncaughtException', (err) => {
  // A dropped socket must never take the whole application down.
  console.error('uncaught exception:', err);
});
process.on('unhandledRejection', (err) => {
  console.error('unhandled rejection:', err);
});

/** "mailto:" links handed over on the command line open a new message. */
function mailtoFrom(argv: string[]): string | null {
  return argv.find((arg) => /^mailto:/i.test(arg)) ?? null;
}

app.on('second-instance', (_event, argv) => {
  focusWindow();
  const mailto = mailtoFrom(argv);
  if (mailto) send({ type: 'menu', command: `compose\u001f${mailto.slice(0, 20000)}` });
});

app.on('window-all-closed', () => {
  quit();
});

app.on('before-quit', () => {
  quitting = true;
});

let cleanedUp = false;
app.on('will-quit', (event) => {
  if (cleanedUp) return;
  cleanedUp = true;
  event.preventDefault();
  clearClipboard();
  tray.destroy();
  void core
    .shutdown()
    .catch(() => undefined)
    .then(() => app.exit(0));
});

if (gotLock) {
  void app.whenReady().then(() => {
    app.setAppUserModelId(APP_ID);
    Menu.setApplicationMenu(null);
    const ses = uiSession();
    hardenSession(ses);
    serveSchemes(ses);
    // Nothing uses the default session; it is locked down all the same.
    hardenSession(session.defaultSession);

    const desktop: Desktop = {
      info: () => ({
        name: 'Mailfish',
        version: app.getVersion(),
        electron: process.versions.electron,
        chrome: process.versions.chrome,
        node: process.versions.node,
        platform: process.platform,
        arch: process.arch,
        packaged: app.isPackaged,
        locale: app.getSystemLocale(),
      }),
      location,
      resourcesDir: path.join(__dirname, '..'),
      openExternal: (url) => shell.openExternal(url),
      relaunch: () => {
        app.relaunch();
        quit();
      },
      quit,
      setTitleBar: (colors) => {
        const win = mainWindow;
        if (!win || win.isDestroyed()) return;
        try {
          win.setTitleBarOverlay({ color: colors.color, symbolColor: colors.symbolColor, height: Math.round(40 * core.settings.get().appearance.uiScale) });
          win.setBackgroundColor(colors.color);
        } catch {
          /* not supported on this platform */
        }
      },
      setBadge,
      replaceMisspelling: (word) => mainWindow?.webContents.replaceMisspelling(word),
      addToDictionary: (word) => void mainWindow?.webContents.session.addWordToSpellCheckerDictionary(word),
      openDialog: async (options) => {
        const win = mainWindow;
        if (!win) return null;
        const properties: ('openFile' | 'openDirectory' | 'multiSelections' | 'createDirectory')[] = [options.directory ? 'openDirectory' : 'openFile'];
        if (options.directory) properties.push('createDirectory');
        if (options.multiple) properties.push('multiSelections');
        const result = await dialog.showOpenDialog(win, { title: options.title, defaultPath: options.defaultPath, filters: options.filters, properties });
        return result.canceled || !result.filePaths.length ? null : result.filePaths;
      },
      saveDialog: async (options) => {
        const win = mainWindow;
        if (!win) return null;
        const result = await dialog.showSaveDialog(win, { title: options.title, defaultPath: options.defaultPath, filters: options.filters });
        return result.canceled || !result.filePath ? null : result.filePath;
      },
      clipboardWrite: (text) => clipboard.writeText(text),
      clipboardRead: () => clipboard.readText(),
      clipboardClear: () => clipboard.clear(),
      lock,
      noteActivity,
    };
    const { handlers, sendHandlers, clearSensitiveClipboard } = createHandlers(core, desktop);
    clearClipboard = clearSensitiveClipboard;
    registerIpc({ core, handlers, sendHandlers, window: () => mainWindow, rendererUrl });

    core.settings.on('changed', (current: Settings) => {
      send({ type: 'settings-changed', settings: current });
      if (mainWindow && !mainWindow.isDestroyed()) applySettings(mainWindow, current);
    });

    const systemLock = (): void => {
      if (core.settings.get().security.lockOnSystemLock) lock('system');
    };
    powerMonitor.on('lock-screen', systemLock);
    powerMonitor.on('suspend', systemLock);
    // After sleep the connections are dead; check at once instead of waiting for a timeout.
    powerMonitor.on('resume', () => {
      if (core.unlocked) void core.mail.syncAll();
    });

    startIdleWatch();
    createWindow();

    const mailto = mailtoFrom(process.argv.slice(1));
    if (mailto) mainWindow?.webContents.once('did-finish-load', () => send({ type: 'menu', command: `compose\u001f${mailto.slice(0, 20000)}` }));
  });
}
