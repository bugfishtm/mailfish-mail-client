/*
 * Mailfish – everything the user interface can ask for, as plain functions. The arguments come
 * from the sandboxed page and are checked here. ipc.ts connects these functions to Electron;
 * the tests call them directly.
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { AppInfo, ListRequest, MessageRef, OpenDialogOptions, OpenOptions, RpcMethods, SaveDialogOptions, SendMethods, UiState, ViewKind } from '../shared/types';
import { DavClient } from './contacts/carddav';
import type { Core, LockReason } from './core';
import { dnsReport, serverReport } from './dev/report';
import { rulesToSieve } from './filters/sieve';
import { discoverConfig } from './mail/autoconfig';
import { findThunderbirdProfiles, importThunderbird, previewOf, readThunderbirdProfile, thunderbirdRoots } from './import/thunderbird';
import { protectionDemo } from './mail/demo';
import { sanitizeFragment } from './mail/sanitize';
import { plainAllowed } from './mail/session';
import { VIEW_SCHEME } from './mail/viewer';
import { changeLocation, checkLocationChange, describeLocation, probeDirectory, SETTINGS_FILE, STORE_FOLDER, VAULT_FILE, type ResolvedLocation } from './paths';
import { AppError, errorMessage, pathExists } from './util';
import { toPublicBook } from './vault/vault';

/** What only the desktop shell can do. */
export interface Desktop {
  info(): AppInfo;
  location: ResolvedLocation;
  /** Folder with LICENSE and THIRD-PARTY-NOTICES.txt. */
  resourcesDir: string;
  openExternal(url: string): Promise<void>;
  relaunch(): void;
  quit(): void;
  setTitleBar(colors: { color: string; symbolColor: string }): void;
  setBadge(count: number): void;
  replaceMisspelling(word: string): void;
  addToDictionary(word: string): void;
  openDialog(options: OpenDialogOptions): Promise<string[] | null>;
  saveDialog(options: SaveDialogOptions): Promise<string | null>;
  clipboardWrite(text: string): Promise<void> | void;
  clipboardRead(): Promise<string> | string;
  clipboardClear(): void;
  /** Resolves when everything is written and the keys are gone. */
  lock(reason: LockReason): void | Promise<void>;
  noteActivity(): void;
}

export type Handlers = { [K in keyof RpcMethods]: (...args: Parameters<RpcMethods[K]>) => ReturnType<RpcMethods[K]> | Promise<ReturnType<RpcMethods[K]>> };
export type SendHandlers = { [K in keyof SendMethods]: (...args: Parameters<SendMethods[K]>) => void };

/** Methods that work while the vault is locked. */
export const ALLOWED_WHILE_LOCKED = new Set<string>([
  'app.info',
  'app.openExternal',
  'app.relaunch',
  'app.quit',
  'app.thirdPartyNotices',
  'app.licenseText',
  'app.setTitleBar',
  'app.setBadge',
  'storage.location',
  'storage.probe',
  'storage.setLocation',
  'storage.resetLocation',
  'settings.get',
  'settings.update',
  'vault.status',
  'vault.create',
  'vault.unlock',
  'vault.lock',
  'dialog.open',
]);

/* ---- argument checks ---- */

function str(value: unknown, name: string, max = 65536): string {
  if (typeof value !== 'string' || value.length > max) throw new AppError(`Invalid ${name}.`, 'INVALID');
  return value;
}

function strList(value: unknown, name: string, max = 100000): string[] {
  if (!Array.isArray(value) || value.length > max || value.some((v) => typeof v !== 'string')) throw new AppError(`Invalid ${name}.`, 'INVALID');
  return value as string[];
}

function ref(value: unknown): MessageRef {
  const r = value as MessageRef | null;
  if (!r || typeof r !== 'object' || typeof r.accountId !== 'string' || typeof r.folder !== 'string' || !Number.isInteger(r.uid) || r.uid <= 0 || r.folder.length > 2000) throw new AppError('Invalid message.', 'INVALID');
  return { accountId: r.accountId, folder: r.folder, uid: r.uid };
}

function refs(value: unknown): MessageRef[] {
  if (!Array.isArray(value) || value.length > 100000) throw new AppError('Invalid messages.', 'INVALID');
  return value.map(ref);
}

function folderPath(value: unknown): string {
  const p = str(value, 'folder', 2000);
  if (!p.trim() || /[\r\n\0]/.test(p)) throw new AppError('This is not a valid folder name.', 'INVALID');
  return p;
}

function listRequest(value: unknown): ListRequest {
  const r = value as ListRequest | null;
  if (!r || typeof r !== 'object' || !r.view || typeof r.view !== 'object') throw new AppError('Invalid request.', 'INVALID');
  return {
    view: r.view,
    query: str(r.query ?? '', 'search', 4000),
    scope: r.scope === 'account' || r.scope === 'all' ? r.scope : 'folder',
    sort: ['date', 'from', 'subject', 'size'].includes(r.sort) ? r.sort : 'date',
    ascending: Boolean(r.ascending),
    conversations: Boolean(r.conversations),
    offset: Number.isInteger(r.offset) ? r.offset : 0,
    limit: Number.isInteger(r.limit) ? r.limit : 100,
  };
}

/** What the interface asks to remember, reduced to what it may contain. */
function uiState(value: unknown): UiState {
  const raw = (value ?? {}) as Partial<UiState>;
  const view = raw.lastView as ViewKind | null | undefined;
  let lastView: ViewKind | null = null;
  if (view && view.kind === 'folder' && typeof view.accountId === 'string' && typeof view.folder === 'string' && view.accountId.length <= 64 && view.folder.length <= 1000) lastView = { kind: 'folder', accountId: view.accountId, folder: view.folder };
  else if (view && view.kind === 'unified' && ['inbox', 'unread', 'flagged', 'drafts', 'sent', 'junk', 'trash', 'archive'].includes(view.role)) lastView = { kind: 'unified', role: view.role };
  else if (view && view.kind === 'tag' && typeof view.keyword === 'string' && view.keyword.length <= 200) lastView = { kind: 'tag', keyword: view.keyword };
  const collapsed = Array.isArray(raw.collapsed) ? raw.collapsed.filter((c): c is string => typeof c === 'string' && c.length <= 1100).slice(0, 2000) : [];
  const folderOrder: UiState['folderOrder'] = {};
  if (raw.folderOrder && typeof raw.folderOrder === 'object') {
    for (const [accountId, paths] of Object.entries(raw.folderOrder).slice(0, 200)) {
      if (!/^[A-Za-z0-9-]{1,64}$/.test(accountId) || !Array.isArray(paths)) continue;
      const known = [...new Set(paths.filter((p): p is string => typeof p === 'string' && p.length > 0 && p.length <= 1000))].slice(0, 5000);
      if (known.length) folderOrder[accountId] = known;
    }
  }
  return { lastView, collapsed, folderOrder };
}

function openOptions(value: unknown): OpenOptions {
  const o = (value ?? {}) as Partial<OpenOptions>;
  const color = (c: unknown, fallback: string): string => (typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c) ? c : fallback);
  const theme = (o.theme ?? {}) as Partial<OpenOptions['theme']>;
  return {
    mode: o.mode === 'html' || o.mode === 'text' || o.mode === 'source' ? o.mode : undefined,
    loadImages: Boolean(o.loadImages),
    theme: { dark: Boolean(theme.dark), bg: color(theme.bg, '#ffffff'), text: color(theme.text, '#1b1b1b'), muted: color(theme.muted, '#666666'), accent: color(theme.accent, '#0b6bcb'), border: color(theme.border, '#d0d0d0') },
    darkReader: Boolean(o.darkReader),
    textSize: typeof o.textSize === 'number' && o.textSize >= 9 && o.textSize <= 32 ? o.textSize : 14,
    collapseQuotes: Boolean(o.collapseQuotes),
    monospace: Boolean(o.monospace),
  };
}

const TRACKING_PARAMETERS = /^(utm_[a-z0-9_]+|fbclid|gclid|gclsrc|dclid|gbraid|wbraid|msclkid|mc_cid|mc_eid|_hsenc|_hsmi|hsctatracking|mkt_tok|igshid|yclid|twclid|ttclid|li_fat_id|vero_id|vero_conv|oly_anon_id|oly_enc_id|s_cid|wickedid|_openstat|ml_subscriber|ml_subscriber_hash|rb_clickid|srsltid)$/i;

/** Removes the parameters that only exist to follow the reader around the web. */
export function cleanLink(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return url;
    let changed = false;
    for (const key of [...parsed.searchParams.keys()]) {
      if (TRACKING_PARAMETERS.test(key)) {
        parsed.searchParams.delete(key);
        changed = true;
      }
    }
    return changed ? parsed.toString() : url;
  } catch {
    return url;
  }
}

export function createHandlers(core: Core, desktop: Desktop): { handlers: Handlers; sendHandlers: SendHandlers; clearSensitiveClipboard(): void } {
  const { vault, settings, mail, composer, contacts } = core;

  /** Files the user picked in a native dialog; only these may be read or written directly. */
  const approvedFiles = new Set<string>();
  const approve = (file: string): void => void approvedFiles.add(path.resolve(file).toLowerCase());
  const isApproved = (file: string): boolean => approvedFiles.has(path.resolve(file).toLowerCase());

  const requireMaster = async (password: string | undefined): Promise<void> => {
    if (!settings.get().security.revealRequiresPassword) return;
    if (!password || !(await vault.verifyPassword(password))) throw new AppError('The master password is wrong.', 'BAD_PASSWORD');
  };
  const requireAdvanced = (): void => {
    if (!settings.get().general.advancedMode) throw new AppError('Switch on advanced mode in the settings to use the developer tools.', 'REFUSED');
  };

  let clipboardTimer: NodeJS.Timeout | null = null;
  const clearSensitiveClipboard = (): void => {
    if (!clipboardTimer) return;
    clearTimeout(clipboardTimer);
    clipboardTimer = null;
    desktop.clipboardClear();
  };

  const save = async (options: SaveDialogOptions, content: string | Buffer): Promise<string | null> => {
    const target = await desktop.saveDialog(options);
    if (!target) return null;
    await fs.writeFile(target, content);
    return target;
  };

  const handlers: Handlers = {
    /* ---- application ---- */
    'app.info': () => desktop.info(),
    'app.openExternal': async (url) => {
      const parsed = new URL(str(url, 'URL', 8192));
      if (!['https:', 'http:', 'mailto:'].includes(parsed.protocol)) throw new AppError('Only web and mail links can be opened.', 'INVALID');
      await desktop.openExternal(settings.get().privacy.cleanLinks ? cleanLink(parsed.toString()) : parsed.toString());
    },
    'app.relaunch': () => desktop.relaunch(),
    'app.quit': () => desktop.quit(),
    'app.thirdPartyNotices': async () => {
      try {
        return await fs.readFile(path.join(desktop.resourcesDir, 'THIRD-PARTY-NOTICES.txt'), 'utf8');
      } catch {
        return 'The third-party notices file is missing from this build.';
      }
    },
    'app.licenseText': async () => {
      try {
        return await fs.readFile(path.join(desktop.resourcesDir, 'LICENSE'), 'utf8');
      } catch {
        return 'Mailfish is licensed under the GNU General Public License, version 3. See https://www.gnu.org/licenses/gpl-3.0.html';
      }
    },
    'app.setTitleBar': (colors) => {
      if (!/^#[0-9a-fA-F]{6}$/.test(colors?.color ?? '') || !/^#[0-9a-fA-F]{6}$/.test(colors?.symbolColor ?? '')) return;
      desktop.setTitleBar({ color: colors.color, symbolColor: colors.symbolColor });
    },
    'app.setBadge': (count) => desktop.setBadge(Number.isInteger(count) && count > 0 ? Math.min(count, 99999) : 0),

    'app.replaceMisspelling': (word) => desktop.replaceMisspelling(str(word, 'word', 200)),
    'app.addToDictionary': (word) => desktop.addToDictionary(str(word, 'word', 200)),

    /* ---- storage ---- */
    'storage.location': () => describeLocation(desktop.location),
    'storage.probe': (dir) => probeDirectory(str(dir, 'folder', 4096)),
    'storage.setLocation': async (dir, mode, removeOld) => {
      if (!['move', 'use', 'fresh'].includes(mode)) throw new AppError('Invalid mode.', 'INVALID');
      const folder = str(dir, 'folder', 4096);
      if (mode === 'move' && !core.unlocked && vault.exists()) throw new AppError('Unlock the vault before moving it.', 'LOCKED');
      // Whatever can refuse the change is asked first: the shutdown below locks the vault.
      if (!(await checkLocationChange(desktop.location, folder, mode))) throw new AppError('Mailfish already keeps its data in this folder.', 'SAME_FOLDER');
      // Everything is written and closed before the files are copied.
      await core.shutdown();
      await changeLocation(desktop.location, folder, mode, Boolean(removeOld));
      desktop.relaunch();
    },
    'storage.resetLocation': async () => {
      const move = vault.exists() && core.unlocked;
      // Asked before anything is closed. A vault that already lies in the default folder is no refusal – see below.
      await checkLocationChange(desktop.location, desktop.location.defaultDir, move ? 'move' : 'fresh').catch((err) => {
        if (!(err instanceof AppError && err.code === 'VAULT_EXISTS')) throw err;
      });
      await core.shutdown();
      await changeLocation(desktop.location, desktop.location.defaultDir, move ? 'move' : 'fresh', false).catch(async (err) => {
        // The default folder already holds a vault: simply point back at it.
        if (err instanceof AppError && err.code === 'VAULT_EXISTS') await changeLocation(desktop.location, desktop.location.defaultDir, 'use', false);
        else throw err;
      });
      desktop.relaunch();
    },
    'storage.cacheStats': () => mail.cacheStats(),
    'storage.clearCache': (accountId) => mail.clearCache(accountId === null ? null : str(accountId, 'id', 64)),
    'storage.rotateCacheKey': () => core.rotateStoreKey(),

    /* ---- settings ---- */
    'settings.get': () => settings.get(),
    'settings.update': (patch) => settings.update(patch ?? {}),
    'settings.reset': () => settings.reset(),

    /* ---- vault ---- */
    'vault.status': async () => ({ ...(await vault.status()), unlocked: core.unlocked }),
    'vault.create': (password, profile) => core.create(str(password, 'password', 1024), profile),
    'vault.unlock': async (password) => {
      try {
        await core.unlock(str(password, 'password', 1024));
        return { ok: true };
      } catch (err) {
        return { ok: false, error: errorMessage(err) };
      }
    },
    'vault.lock': async () => {
      await desktop.lock('manual');
    },
    'vault.verifyPassword': (password) => vault.verifyPassword(str(password, 'password', 1024)),
    'vault.changePassword': (current, next, profile, rotateCache) => core.changePassword(str(current, 'password', 1024), str(next, 'password', 1024), profile, Boolean(rotateCache)),
    'vault.exportBackup': async () => {
      const picked = await desktop.openDialog({ title: 'Choose a folder for the encrypted backup', directory: true });
      if (!picked?.length) return null;
      const target = path.join(picked[0], `mailfish-backup-${new Date().toISOString().slice(0, 10)}`);
      if (await pathExists(target)) throw new AppError(`"${target}" already exists. Move or rename it first.`, 'EXISTS');
      // The backup is a complete data folder: vault, settings, and the parts of the encrypted store that
      // cannot be fetched again (contacts, what the learning filter knows, unsent messages). Cached mail is left out.
      await core.contacts.persistAll();
      await core.learning.save();
      await core.store.idle();
      await fs.mkdir(target, { recursive: true });
      await fs.copyFile(vault.file, path.join(target, VAULT_FILE));
      const settingsFile = path.join(desktop.location.dataDir, SETTINGS_FILE);
      if (await pathExists(settingsFile)) await fs.copyFile(settingsFile, path.join(target, SETTINGS_FILE));
      for (const area of ['contacts', 'learning', 'outbox', 'ui']) {
        const from = core.store.areaDir(area);
        if (await pathExists(from)) await fs.cp(from, path.join(target, STORE_FOLDER, path.basename(from)), { recursive: true });
      }
      return target;
    },
    'vault.data': () => vault.publicData(),
    'ui.state': async () => uiState(await core.store.readJson('ui', 'state').catch(() => null)),
    'ui.saveState': async (state) => {
      await core.store.writeJson('ui', 'state', uiState(state));
    },

    /* ---- accounts ---- */
    'accounts.discover': (email, useProviderDatabase) => discoverConfig(str(email, 'address', 320), Boolean(useProviderDatabase)),
    'accounts.test': (service, endpoint) => {
      if (service !== 'imap' && service !== 'smtp') throw new AppError('Invalid service.', 'INVALID');
      if (!endpoint || typeof endpoint.host !== 'string' || !Number.isInteger(endpoint.port)) throw new AppError('Invalid server.', 'INVALID');
      return mail.testEndpoint(service, endpoint);
    },
    'accounts.save': (input) => {
      // "No encryption" can only be chosen in advanced mode; the engine does not connect that way without it either.
      // (A server on this computer itself is the exception – see plainAllowed.)
      const advanced = settings.get().general.advancedMode;
      for (const server of [input?.imap, input?.smtp]) {
        if (server?.security === 'none' && !plainAllowed(String(server.host ?? ''), advanced)) throw new AppError('Connections without encryption are only available in advanced mode. Choose TLS or STARTTLS.', 'INVALID');
      }
      return vault.saveAccount(input);
    },
    'accounts.delete': (id) => vault.deleteAccount(str(id, 'id', 64)),
    // A profile is read when the search found it or the user picked its folder; an address from anywhere else is refused.
    'thunderbird.profiles': async () => {
      const profiles = await findThunderbirdProfiles(await thunderbirdRoots());
      for (const profile of profiles) approve(profile.dir);
      return profiles;
    },
    'thunderbird.preview': async (dir) => {
      if (!isApproved(str(dir, 'folder', 4096))) throw new AppError('This folder was not chosen in a file dialog.', 'DENIED');
      return previewOf(await readThunderbirdProfile(path.resolve(dir)), vault.data);
    },
    'thunderbird.import': async (dir, choice) => {
      if (!isApproved(str(dir, 'folder', 4096))) throw new AppError('This folder was not chosen in a file dialog.', 'DENIED');
      const wanted = { accounts: strList(choice?.accounts, 'accounts', 1000), books: strList(choice?.books, 'books', 1000), rules: strList(choice?.rules, 'rules', 50000), tags: choice?.tags === true, connect: choice?.connect === true };
      return importThunderbird(await readThunderbirdProfile(path.resolve(dir)), wanted, { vault, contacts, advancedMode: settings.get().general.advancedMode });
    },
    'accounts.reorder': (ids) => vault.reorderAccounts(strList(ids, 'ids', 1000)),
    'accounts.revealPassword': async (id, service, masterPassword) => {
      await requireMaster(masterPassword);
      const account = vault.getAccount(str(id, 'id', 64));
      return (service === 'smtp' && !account.smtp.sameAsImap ? account.smtp.password : account.imap.password) ?? '';
    },
    'accounts.status': () => mail.statuses(),
    'accounts.connect': (id) => mail.connect(str(id, 'id', 64)),
    'accounts.disconnect': (id) => mail.disconnect(str(id, 'id', 64)),
    'accounts.trustCertificate': async (pin) => {
      await vault.savePin({ host: str(pin.host, 'host', 255), port: pin.port, fingerprint256: str(pin.fingerprint256, 'fingerprint', 200), subject: str(pin.subject, 'subject', 2000), issuer: str(pin.issuer, 'issuer', 2000), validTo: str(pin.validTo, 'date', 100), reason: str(pin.reason, 'reason', 2000) });
    },
    'certPins.delete': (id) => vault.deletePin(str(id, 'id', 64)),

    /* ---- folders ---- */
    'folders.list': (accountId) => mail.folders(str(accountId, 'id', 64)),
    'folders.all': () => mail.allFolders(),
    'folders.create': (accountId, p) => mail.session(str(accountId, 'id', 64)).createFolder(folderPath(p)),
    'folders.rename': (accountId, p, newPath) => mail.renameFolder(str(accountId, 'id', 64), folderPath(p), folderPath(newPath)),
    'folders.delete': (accountId, p) => mail.session(str(accountId, 'id', 64)).deleteFolder(folderPath(p)),
    'folders.subscribe': (accountId, p, subscribed) => mail.session(str(accountId, 'id', 64)).subscribe(folderPath(p), Boolean(subscribed)),
    'folders.empty': (accountId, p) => mail.session(str(accountId, 'id', 64)).emptyFolder(folderPath(p)),
    'folders.markAllRead': (accountId, p) => mail.session(str(accountId, 'id', 64)).markAllRead(folderPath(p)),
    'folders.sync': (accountId, p) => mail.sync(str(accountId, 'id', 64), p === null ? null : folderPath(p)),

    /* ---- messages ---- */
    'mail.list': (request) => mail.list(listRequest(request)),
    'mail.rows': (r) => mail.rows(refs(r)),
    'mail.facts': (r) => mail.facts(refs(r)),
    'mail.open': (r, options) => mail.open(ref(r), openOptions(options)),
    'mail.closeView': (token) => mail.closeView(str(token, 'token', 64)),
    'protection.demo': (theme) => protectionDemo(core.viewer, openOptions({ theme }).theme),
    'mail.analyse': (r) => mail.analyse(ref(r)),
    'mail.setFlags': (r, change) =>
      mail.setFlags(refs(r), {
        seen: typeof change?.seen === 'boolean' ? change.seen : undefined,
        flagged: typeof change?.flagged === 'boolean' ? change.flagged : undefined,
        answered: typeof change?.answered === 'boolean' ? change.answered : undefined,
        junk: typeof change?.junk === 'boolean' ? change.junk : undefined,
        addKeywords: change?.addKeywords ? strList(change.addKeywords, 'keywords', 50) : undefined,
        removeKeywords: change?.removeKeywords ? strList(change.removeKeywords, 'keywords', 50) : undefined,
      }),
    'mail.move': (r, target, opId) => {
      if (!target || typeof target !== 'object') throw new AppError('Invalid target.', 'INVALID');
      if (target && 'folder' in target) return mail.move(refs(r), { folder: folderPath(target.folder), accountId: target.accountId === undefined ? undefined : str(target.accountId, 'id', 64) }, opId === undefined ? undefined : str(opId, 'id', 64));
      if (target && 'role' in target && ['inbox', 'sent', 'drafts', 'trash', 'junk', 'archive'].includes(target.role)) return mail.move(refs(r), { role: target.role });
      throw new AppError('Invalid target.', 'INVALID');
    },
    'mail.copy': (r, folder, accountId, opId) => mail.copy(refs(r), folderPath(folder), accountId === undefined ? undefined : str(accountId, 'id', 64), opId === undefined ? undefined : str(opId, 'id', 64)),
    'mail.delete': (r, permanent) => mail.delete(refs(r), Boolean(permanent)),
    'mail.junk': (r, junk) => mail.junk(refs(r), Boolean(junk)),
    'mail.searchServer': (request) => mail.searchServer(listRequest(request)),
    'mail.saveAttachment': (r, attachmentId) => mail.saveAttachment(ref(r), Number(attachmentId)),
    'mail.saveAllAttachments': (r) => mail.saveAllAttachments(ref(r)),
    'mail.openAttachment': (r, attachmentId) => mail.openAttachment(ref(r), Number(attachmentId)),
    'mail.saveSource': (r) => mail.saveSource(ref(r)),
    'mail.print': (r, options) => mail.print(ref(r), openOptions(options)),
    'mail.sendReceipt': (r) => composer.sendReceipt(ref(r)),
    'mail.unsubscribe': (r) => composer.unsubscribe(ref(r)),
    'mail.allowImages': (sender, allow) => vault.setImageRule(str(sender, 'sender', 320), Boolean(allow)),
    'imageRules.delete': (sender) => vault.deleteImageRule(str(sender, 'sender', 320)),

    /* ---- composing ---- */
    'compose.create': (mode, r, options) => {
      if (!['new', 'reply', 'replyAll', 'forward', 'forwardAttachment', 'edit', 'editAsNew'].includes(mode)) throw new AppError('Invalid mode.', 'INVALID');
      const o = options ?? {};
      return composer.create(mode, r ? ref(r) : null, {
        accountId: typeof o.accountId === 'string' ? o.accountId : undefined,
        to: typeof o.to === 'string' ? o.to.slice(0, 20000) : undefined,
        subject: typeof o.subject === 'string' ? o.subject.slice(0, 2000) : undefined,
        body: typeof o.body === 'string' ? o.body.slice(0, 200000) : undefined,
        format: o.format === 'html' || o.format === 'plain' ? o.format : undefined,
      });
    },
    'compose.attachFiles': (draftId, paths, inline) => composer.attachFiles(str(draftId, 'id', 64), strList(paths, 'paths', 200), Boolean(inline)),
    'compose.attachData': (draftId, filename, mimeType, base64, inline) => composer.attachData(str(draftId, 'id', 64), str(filename, 'name', 255), str(mimeType, 'type', 200), str(base64, 'data', 64 * 1024 * 1024), Boolean(inline)),
    'compose.removeAttachment': (draftId, attachmentId) => composer.removeAttachment(str(draftId, 'id', 64), str(attachmentId, 'id', 64)),
    'compose.journal': (draft) => composer.journal(draft),
    'compose.recover': () => composer.recover(),
    'compose.saveDraft': (draft) => composer.saveDraft(draft),
    'compose.send': (draft) => composer.send(draft),
    'compose.discard': (draftId, deleteServerCopy) => composer.discard(str(draftId, 'id', 64), Boolean(deleteServerCopy)),
    'compose.preview': (draft, theme) => composer.preview(draft, openOptions({ theme }).theme),
    'outbox.list': () => composer.outboxList(),
    'outbox.cancel': (id) => composer.outboxCancel(str(id, 'id', 64)),
    'outbox.retry': (id) => composer.outboxRetry(str(id, 'id', 64)),

    /* ---- signatures, snippets, tags, saved searches ---- */
    'signatures.save': (signature) => vault.saveSignature({ ...signature, html: sanitizeFragment(str(signature.html, 'signature', 400000)) }),
    'signatures.delete': (id) => vault.deleteSignature(str(id, 'id', 64)),
    'snippets.save': (snippet) => vault.saveSnippet({ ...snippet, html: sanitizeFragment(str(snippet.html, 'text', 400000)) }),
    'snippets.delete': (id) => vault.deleteSnippet(str(id, 'id', 64)),
    'tags.save': (tag) => vault.saveTag(tag),
    'tags.delete': (keyword) => vault.deleteTag(str(keyword, 'keyword', 200)),
    'searches.save': (search) => vault.saveSearch(search),
    'searches.delete': (id) => vault.deleteSearch(str(id, 'id', 64)),

    /* ---- filters ---- */
    'filters.save': (rule) => vault.saveFilter(rule),
    'filters.delete': (id) => vault.deleteFilter(str(id, 'id', 64)),
    'filters.reorder': (ids) => vault.reorderFilters(strList(ids, 'ids', 5000)),
    'filters.settings': (value) => vault.saveFilterSettings(value),
    'filters.test': async (r, rule) => (await mail.evaluate(ref(r), rule ?? null)).trace,
    'filters.run': (accountId, folder, ruleIds, opId) => mail.runFilters(str(accountId, 'id', 64), folderPath(folder), ruleIds === null ? null : strList(ruleIds, 'ids', 5000), opId === undefined ? undefined : str(opId, 'id', 64)),
    'filters.restoreBuiltin': () => vault.restoreBuiltinFilters(),
    'filters.exportSieve': (ruleIds) => {
      const wanted = ruleIds === null ? null : new Set(strList(ruleIds, 'ids', 5000));
      const rules = vault.data.filters.filter((rule) => rule.enabled && (!wanted || wanted.has(rule.id)));
      const first = vault.data.accounts[0] ? mail.session(vault.data.accounts[0].id) : null;
      return rulesToSieve(rules, vault.data.lists, { junk: first?.roleFolder('junk') ?? 'Junk', trash: first?.roleFolder('trash') ?? 'Trash', archive: first?.roleFolder('archive') ?? 'Archive' });
    },
    'filters.learningStats': () => core.learning.stats,
    'filters.resetLearning': () => core.learning.reset(),
    'lists.save': (list) => vault.saveList(list),
    'lists.delete': (id) => vault.deleteList(str(id, 'id', 64)),
    'lists.addEntry': (kind, entry) => {
      if (kind !== 'block' && kind !== 'allow') throw new AppError('Invalid list.', 'INVALID');
      return vault.addListEntry(kind, str(entry, 'entry', 320));
    },

    /* ---- contacts ---- */
    'books.save': async (input) => {
      const book = await vault.saveBook(input);
      await contacts.booksChanged();
      if (book.kind === 'carddav') void contacts.sync(book.id).catch(() => undefined);
      return toPublicBook(book, contacts.count(book.id));
    },
    'books.delete': async (id) => {
      await vault.deleteBook(str(id, 'id', 64));
      await contacts.booksChanged();
    },
    'books.discover': (url, username, password) => new DavClient({ username: str(username, 'user name', 320), password: str(password, 'password', 1024), policy: core.policy, trace: core.trace.channel('', 'carddav discover'), allowHttp: contacts.allowHttp }).discover(str(url, 'address', 2000)),
    'books.sync': (id) => contacts.syncAll(id === null ? null : str(id, 'id', 64)),
    'contacts.list': (bookId, search) => contacts.list(bookId === null ? null : str(bookId, 'id', 64), str(search ?? '', 'search', 500)),
    'contacts.get': (id) => contacts.get(str(id, 'id', 64)),
    'contacts.save': (input) => {
      if (typeof input.photoPath === 'string' && !isApproved(input.photoPath)) throw new AppError('This file was not chosen in a file dialog.', 'DENIED');
      return contacts.save(input);
    },
    'contacts.delete': (ids) => contacts.delete(strList(ids, 'ids')),
    'contacts.setFavorite': (id, favorite) => contacts.setFavorite(str(id, 'id', 64), Boolean(favorite)),
    'contacts.move': (ids, bookId, copy) => contacts.move(strList(ids, 'ids'), str(bookId, 'id', 64), Boolean(copy)),
    'contacts.suggest': (text, limit) => contacts.suggest(str(text, 'text', 320), Math.min(50, Math.max(1, Number(limit) || 8))),
    'contacts.lookup': (addresses) => contacts.lookup(strList(addresses, 'addresses', 2000)),
    'contacts.photoUrl': (id) => {
      const contact = contacts.get(str(id, 'id', 64));
      return contact?.hasPhoto ? `${VIEW_SCHEME}://contact/${encodeURIComponent(contact.id)}?v=${encodeURIComponent(contact.updatedAt)}` : null;
    },
    'contacts.import': (bookId, file) => {
      if (!isApproved(str(file, 'path', 4096))) throw new AppError('This file was not chosen in a file dialog.', 'DENIED');
      return contacts.importFile(str(bookId, 'id', 64), file);
    },
    'contacts.export': (bookId, ids) => {
      const text = contacts.exportText(bookId === null ? null : str(bookId, 'id', 64), ids === null ? null : strList(ids, 'ids'));
      if (!text) throw new AppError('There is nothing to export.', 'EMPTY');
      return save({ title: 'Export contacts', defaultPath: 'contacts.vcf', filters: [{ name: 'vCard', extensions: ['vcf'] }] }, text);
    },
    'contacts.merge': (ids) => contacts.merge(strList(ids, 'ids', 100)),
    'contacts.duplicates': (bookId) => contacts.duplicates(bookId === null ? null : str(bookId, 'id', 64)),

    /* ---- developer tools ---- */
    'dev.trace': (sinceId) => core.trace.since(Number(sinceId) || 0),
    'dev.clearTrace': () => core.trace.clear(),
    'dev.saveTrace': () => save({ title: 'Save protocol log', defaultPath: `mailfish-protocol-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.log`, filters: [{ name: 'Log file', extensions: ['log', 'txt'] }] }, core.trace.text()),
    'dev.report': (accountId) => {
      requireAdvanced();
      const account = vault.getAccount(str(accountId, 'id', 64));
      return serverReport(account, core.policy, (channel) => core.trace.channel(account.id, channel));
    },
    'dev.console.open': (consoleId, target) => {
      requireAdvanced();
      if (!target || (target.protocol !== 'imap' && target.protocol !== 'smtp')) throw new AppError('Invalid target.', 'INVALID');
      return core.consoles.open(str(consoleId, 'id', 64), {
        accountId: typeof target.accountId === 'string' ? target.accountId : undefined,
        host: typeof target.host === 'string' ? target.host.slice(0, 255) : undefined,
        port: Number.isInteger(target.port) && (target.port as number) > 0 && (target.port as number) < 65536 ? target.port : undefined,
        security: target.security === 'tls' || target.security === 'starttls' || target.security === 'none' ? target.security : undefined,
        protocol: target.protocol,
        login: Boolean(target.login),
      });
    },
    'dev.console.send': (consoleId, line) => core.consoles.send(str(consoleId, 'id', 64), str(line, 'command', 100000)),
    'dev.console.close': (consoleId) => core.consoles.close(str(consoleId, 'id', 64)),
    'dev.dns': (domain) => dnsReport(str(domain, 'domain', 255)),

    'prompt.respond': (promptId, response) => core.prompts.respond(str(promptId, 'id', 64), response),

    /* ---- dialogs ---- */
    'dialog.open': async (options) => {
      const result = await desktop.openDialog({ title: options?.title, defaultPath: options?.defaultPath, directory: Boolean(options?.directory), multiple: Boolean(options?.multiple), filters: options?.filters });
      result?.forEach(approve);
      return result;
    },
    'dialog.save': async (options) => {
      const result = await desktop.saveDialog({ title: options?.title, defaultPath: options?.defaultPath, filters: options?.filters });
      if (result) approve(result);
      return result;
    },
    'dialog.readTextFile': async (file) => {
      if (!isApproved(str(file, 'path', 4096))) throw new AppError('This file was not chosen in a file dialog.', 'DENIED');
      const stats = await fs.stat(file);
      if (stats.size > 4 * 1024 * 1024) throw new AppError('The file is too large.', 'TOO_LARGE');
      return fs.readFile(file, 'utf8');
    },
    'dialog.writeTextFile': async (file, content) => {
      if (!isApproved(str(file, 'path', 4096))) throw new AppError('This file was not chosen in a file dialog.', 'DENIED');
      await fs.writeFile(file, str(content, 'content', 16 * 1024 * 1024), 'utf8');
    },

    /* ---- clipboard ---- */
    'clipboard.write': async (text, sensitive) => {
      const value = str(text, 'text', 16 * 1024 * 1024);
      await desktop.clipboardWrite(value);
      if (clipboardTimer) clearTimeout(clipboardTimer);
      clipboardTimer = null;
      const seconds = settings.get().security.clipboardClearSeconds;
      if (sensitive && seconds > 0) {
        clipboardTimer = setTimeout(() => {
          clipboardTimer = null;
          // Only clear what we put there; the user may have copied something else since.
          void Promise.resolve(desktop.clipboardRead())
            .then((now) => {
              if (now === value) desktop.clipboardClear();
            })
            .catch(() => undefined);
        }, seconds * 1000);
      }
    },
    'clipboard.read': () => desktop.clipboardRead(),
  };

  const sendHandlers: SendHandlers = {
    activity: () => desktop.noteActivity(),
  };

  return { handlers, sendHandlers, clearSensitiveClipboard };
}

/** Runs one request the way the interface sends it: checked, and refused while the vault is locked. */
export async function dispatch(core: Core, handlers: Handlers, method: unknown, args: unknown): Promise<unknown> {
  if (typeof method !== 'string' || !Object.prototype.hasOwnProperty.call(handlers, method)) throw new AppError('Unknown request.', 'INVALID');
  if (!core.unlocked && !ALLOWED_WHILE_LOCKED.has(method)) throw new AppError('The vault is locked.', 'LOCKED');
  const handler = handlers[method as keyof RpcMethods] as (...a: unknown[]) => unknown;
  return handler(...(Array.isArray(args) ? args : []));
}
