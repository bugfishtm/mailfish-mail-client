/*
 * Mailfish – one IMAP account at work: its connections, its folders, and keeping the encrypted
 * local copy in step with the server.
 *
 * Two connections per account: one waits in the inbox for new mail (IDLE), one does the work.
 * Everything the work connection does goes through a queue, so that what the user asks for
 * overtakes background synchronisation.
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import net from 'node:net';
import { ImapFlow, type FetchMessageObject, type ImapFlowOptions, type MailboxObject, type SearchObject } from 'imapflow';
import type { Account, AccountStatus, FolderInfo, MainEvent, MessageMeta, Settings, SpecialRole, TlsDetails } from '../../shared/types';
import { findFolderPath, isWithin, renamedPath } from '../../shared/foldertree';
import type { TraceLog } from '../dev/trace';
import type { Store } from '../store/store';
import { AppError, errorMessage } from '../util';
import { FolderIndex, mailArea } from './folder-index';
import { LIST_HEADERS, decodePartial, fileAttachments, findPreviewPart, htmlToText, makePreview, metaFromFetch, parseMessage } from './mime';
import { CertificateError, explainSocketError, imapTransport, type TlsPolicy } from './tls';

/** Queue priorities: lower runs first. */
const USER = 0;
const SYNC = 1;
const BACKFILL = 2;
const PREFETCH = 3;

const HEADER_CHUNK = 250;
const ROLE_FLAGS: Record<string, SpecialRole> = { '\\Inbox': 'inbox', '\\Sent': 'sent', '\\Drafts': 'drafts', '\\Trash': 'trash', '\\Junk': 'junk', '\\Archive': 'archive', '\\All': 'archive' };
const ROLE_NAMES: Record<Exclude<SpecialRole, 'inbox'>, string> = { sent: 'Sent', drafts: 'Drafts', trash: 'Trash', junk: 'Junk', archive: 'Archive' };

export interface SessionHost {
  store: Store;
  trace: TraceLog;
  policy: TlsPolicy;
  appVersion: string;
  settings(): Settings;
  emit(event: MainEvent): void;
  /** The current record of the account, passwords included; undefined once it was deleted. */
  account(id: string): Account | undefined;
  /** Asks for the password; resolves with it, or null when the user gave up. */
  askPassword(account: Account, service: 'imap' | 'smtp', error: string): Promise<string | null>;
  /** Shows the certificate; resolves true when the user decided to trust it. */
  askTrust(error: CertificateError, service: string): Promise<boolean>;
  /** Messages that arrived in a folder that had been synchronised before. */
  arrived(session: AccountSession, folder: string, metas: MessageMeta[]): Promise<void>;
}

interface Job {
  priority: number;
  generation: number;
  run: (client: ImapFlow) => Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
}

function chunks<T>(list: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** Turns what the IMAP library or the network reported into something a person can act on. */
/**
 * "No encryption" exists for test servers and for programs on this computer that hand mail on (a bridge, a local
 * proxy). A line without encryption is opened only to this computer itself – an address that never leaves it – or
 * while advanced mode is on. So a password does not cross a network readable because of a setting somebody forgot.
 */
export function plainAllowed(host: string, advancedMode: boolean): boolean {
  if (advancedMode) return true;
  const address = String(host ?? '').trim().replace(/^\[|\]$/g, '');
  // Only the address itself counts: a name such as "localhost" is whatever the name service says it is.
  return net.isIP(address) === 4 ? /^127\./.test(address) : net.isIP(address) === 6 && /^(0{1,4}:){7}0{0,3}1$|^::0{0,3}1$/.test(address);
}

/** How a message that was filed by hand is recognised when a synchronisation finds it. */
function filedKey(path: string, meta: MessageMeta): string {
  return `${path}\u001f${meta.messageId || `${meta.date}|${meta.subject}`}`;
}

export function plainRefused(what: string, host: string): AppError {
  return new AppError(`This account is set to reach ${what} (${host}) without encryption. Mailfish only does that while advanced mode is switched on – choose TLS or STARTTLS in the account settings, or switch advanced mode on under Settings › General.`, 'NO_TLS');
}

export function explainImapError(err: unknown, host: string, port: number): AppError {
  if (err instanceof AppError) return err;
  const e = err as { message?: string; code?: string; authenticationFailed?: boolean; responseText?: string; responseStatus?: string; serverResponseCode?: string };
  if (e?.authenticationFailed) {
    const said = e.responseText ? ` The server said: ${e.responseText}` : '';
    return new AppError(`The server did not accept the user name or password.${said}`, 'AUTH');
  }
  if (e?.code === 'NoConnection' || e?.code === 'EConnectionClosed') return new AppError(`There is no connection to ${host}.`, 'OFFLINE');
  if (e?.code === 'CONNECT_TIMEOUT' || e?.code === 'ETIMEOUT') return new AppError(`${host}:${port} did not answer in time.`, 'OFFLINE');
  if (e?.code && /^(E[A-Z]+|ERR_SSL_|ERR_TLS_)/.test(e.code)) return new AppError(explainSocketError(err, host, port), 'OFFLINE');
  if (e?.responseText) return new AppError(`The server answered: ${e.responseText}`, e.serverResponseCode || 'IMAP');
  if (/STARTTLS/i.test(e?.message ?? '')) return new AppError(`${host} does not offer STARTTLS on port ${port}. Mailfish does not continue without encryption.`, 'NO_TLS');
  return new AppError(e?.message || String(err), 'IMAP');
}

export class AccountSession {
  status: AccountStatus;
  private account: Account;
  private readonly folders = new Map<string, FolderInfo>();
  private readonly indexes = new Map<string, FolderIndex>();
  private work: ImapFlow | null = null;
  private connecting: Promise<ImapFlow> | null = null;
  private idle: ImapFlow | null = null;
  private jobs: Job[] = [];
  private busy = false;
  private stopped = true;
  /** Grows on every stop; background jobs of an earlier life are dropped. */
  private generation = 0;
  private timer: NodeJS.Timeout | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private retryDelay = 15000;
  private readonly pokes = new Map<string, NodeJS.Timeout>();
  private readonly syncing = new Map<string, Promise<void>>();
  private snapshot = new Map<string, string>();
  private passwordOverride: string | null = null;
  /** Folders in which the working connection saw something happen since they were last compared. */
  private readonly dirty = new Set<string>();
  private asking = false;
  private tls: TlsDetails | null = null;
  private foldersLoaded = false;
  /** Messages whose download was tried without success; not tried again in this session. */
  private readonly noBody = new Set<string>();

  constructor(
    private readonly host: SessionHost,
    account: Account,
  ) {
    this.account = account;
    this.status = { accountId: account.id, state: 'offline', detail: '', progress: null, capabilities: [], tls: null, serverId: null, lastSyncAt: null, quota: null };
  }

  get id(): string {
    return this.account.id;
  }

  get current(): Account {
    return this.account;
  }

  private get area(): string {
    return mailArea(this.account.id);
  }

  private setStatus(patch: Partial<AccountStatus>): void {
    this.status = { ...this.status, ...patch };
    this.host.emit({ type: 'account-status', status: this.status });
  }

  /* ------------------------------------------------------------ */
  /* Connections                                                    */
  /* ------------------------------------------------------------ */

  /** The account wants an unencrypted line and advanced mode is off: no connection is made. */
  private get plainOff(): boolean {
    return this.account.imap.security === 'none' && !plainAllowed(this.account.imap.host, this.host.settings().general.advancedMode);
  }

  private makeClient(channel: string, extra: Partial<ImapFlowOptions> = {}): ImapFlow {
    const account = this.account;
    const settings = this.host.settings();
    const trace = this.host.trace;
    const log = (entry: { src?: string; msg?: string; err?: unknown }): void => {
      if (!trace.active) return;
      if ((entry.src === 's' || entry.src === 'c') && entry.msg) trace.add(account.id, channel, entry.src, entry.msg);
      else if (entry.msg) trace.add(account.id, channel, 'i', entry.msg);
      else if (entry.err) trace.add(account.id, channel, 'i', errorMessage(entry.err));
    };
    if (account.imap.security === 'none') trace.add(account.id, channel, 'i', 'This connection is NOT encrypted.');
    return new ImapFlow({
      host: account.imap.host,
      port: account.imap.port,
      secure: account.imap.security === 'tls',
      // "starttls" means: upgrade or fail. There is no silent fallback to an open line.
      doSTARTTLS: account.imap.security === 'starttls' ? true : account.imap.security === 'none' ? false : undefined,
      auth: { user: account.imap.username, pass: this.passwordOverride ?? account.imap.password ?? '' },
      transport: imapTransport(this.host.policy, (details) => {
        this.tls = details;
        trace.add(account.id, channel, 'i', `TLS ${details.protocol} ${details.cipher} – ${details.subject}${details.pinned ? ' (pinned certificate)' : ''}`);
      }),
      logger: { debug: log, info: log, warn: log, error: log },
      // By default the server learns nothing about the program that connects.
      clientInfo: settings.privacy.identifyClient
        ? { name: 'Mailfish', version: this.host.appVersion, vendor: false, 'support-url': false, os: false, 'os-version': false }
        : { name: false, version: false, vendor: false, 'support-url': false, os: false, 'os-version': false },
      connectionTimeout: 30000,
      greetingTimeout: 20000,
      maxIdleTime: 4 * 60 * 1000,
      maxLiteralSize: 256 * 1024 * 1024,
      maxLineLength: 64 * 1024 * 1024,
      ...extra,
    });
  }

  private translate(err: unknown): AppError {
    return explainImapError(err, this.account.imap.host, this.account.imap.port);
  }

  private ensureWork(): Promise<ImapFlow> {
    if (this.work && this.work.usable) return Promise.resolve(this.work);
    this.connecting ??= (async () => {
      if (this.plainOff) throw plainRefused('the incoming mail server', this.account.imap.host);
      // An account taken over from another program has no password yet: ask before the server counts a failed login.
      if (!(this.passwordOverride ?? this.account.imap.password)) throw new AppError('No password is saved for this account yet.', 'NO_PASSWORD');
      const client = this.makeClient('imap');
      client.on('error', () => undefined);
      try {
        await client.connect();
      } catch (err) {
        try {
          client.close();
        } catch {
          /* already gone */
        }
        throw this.translate(err);
      }
      client.on('close', () => {
        if (this.work === client) {
          this.work = null;
          if (!this.stopped) this.onConnectionLost();
        }
      });
      // The working connection keeps the folder it used last open and hears about changes in it.
      for (const name of ['exists', 'flags', 'expunge'] as const) {
        client.on(name, (event: { path: string }) => {
          this.dirty.add(event.path);
          this.poke(event.path, 400);
        });
      }
      this.work = client;
      const info = client.serverInfo ? Object.fromEntries(Object.entries(client.serverInfo).map(([k, v]) => [k, String(v)])) : null;
      this.setStatus({ capabilities: [...client.capabilities.keys()].sort(), tls: this.tls, serverId: info });
      return client;
    })().finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  private onConnectionLost(): void {
    if (this.status.state === 'online' || this.status.state === 'syncing') {
      this.setStatus({ state: 'connecting', detail: 'Connection lost, reconnecting…', progress: null });
      this.scheduleRetry();
    }
  }

  private scheduleRetry(): void {
    if (this.stopped || this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (!this.stopped) void this.connectAndSync();
    }, this.retryDelay);
    this.retryDelay = Math.min(this.retryDelay * 2, 5 * 60 * 1000);
  }

  private enqueue<T>(priority: number, run: (client: ImapFlow) => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.jobs.push({ priority, generation: this.generation, run, resolve: resolve as (value: unknown) => void, reject });
      void this.pump();
    });
  }

  private async pump(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      while (this.jobs.length) {
        let best = 0;
        for (let i = 1; i < this.jobs.length; i++) if (this.jobs[i].priority < this.jobs[best].priority) best = i;
        const job = this.jobs.splice(best, 1)[0];
        if (job.generation !== this.generation) {
          job.reject(new AppError('The account was disconnected.', 'OFFLINE'));
          continue;
        }
        try {
          const client = await this.ensureWork();
          job.resolve(await job.run(client));
        } catch (err) {
          job.reject(this.translate(err));
        }
      }
    } finally {
      this.busy = false;
    }
  }

  /** Reads the cached folder list and connects. */
  async start(): Promise<void> {
    this.stopped = false;
    this.retryDelay = 15000;
    await this.loadFolders();
    if (!this.account.enabled) {
      this.setStatus({ state: 'offline', detail: 'This account is switched off.', progress: null });
      return;
    }
    void this.connectAndSync();
  }

  private async loadFolders(): Promise<void> {
    if (this.foldersLoaded) return;
    this.foldersLoaded = true;
    const cached = await this.host.store.readJson<FolderInfo[]>(this.area, 'folders');
    if (Array.isArray(cached) && !this.folders.size) {
      for (const info of cached) if (info && typeof info.path === 'string') this.folders.set(info.path, { ...info, accountId: this.account.id });
      this.host.emit({ type: 'folders-changed', accountId: this.account.id });
    }
  }

  /** Connects, reads the folder list and brings every folder up to date. */
  async connectAndSync(): Promise<void> {
    if (this.stopped) return;
    const generation = this.generation;
    try {
      this.setStatus({ state: 'connecting', detail: `Connecting to ${this.account.imap.host}…`, progress: null });
      await this.enqueue(SYNC, (client) => this.refreshFolders(client));
      this.retryDelay = 15000;
      this.setStatus({ state: 'syncing', detail: 'Checking for new mail…' });
      const inbox = this.roleFolder('inbox') ?? 'INBOX';
      await this.syncFolder(inbox).catch((err) => {
        if (!this.folders.has(inbox)) return;
        throw err;
      });
      void this.startIdle();
      void this.readQuota();
      const order: (SpecialRole | null)[] = ['drafts', 'sent', 'archive', 'junk', 'trash', null];
      const rest = [...this.folders.values()].filter((f) => f.selectable && f.path !== inbox).sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role));
      let done = 0;
      for (const folder of rest) {
        if (this.stopped || generation !== this.generation) return;
        this.setStatus({ state: 'syncing', detail: `Synchronising ${folder.name}…`, progress: rest.length ? done / rest.length : null });
        await this.syncFolder(folder.path, BACKFILL).catch(() => undefined);
        done++;
      }
      if (this.stopped || generation !== this.generation) return;
      this.setStatus({ state: 'online', detail: '', progress: null, lastSyncAt: Date.now() });
      this.scheduleCheck();
    } catch (err) {
      if (this.stopped || generation !== this.generation) return;
      await this.onConnectError(err);
    }
  }

  private async onConnectError(err: unknown): Promise<void> {
    const error = err instanceof AppError ? err : this.translate(err);
    if (error instanceof CertificateError) {
      this.setStatus({ state: 'needs-trust', detail: error.message, progress: null, tls: error.details });
      if (this.asking) return;
      this.asking = true;
      const trusted = await this.host.askTrust(error, 'IMAP').finally(() => (this.asking = false));
      if (trusted && !this.stopped) void this.connectAndSync();
      return;
    }
    if (error.code === 'AUTH' || error.code === 'NO_PASSWORD') {
      this.setStatus({ state: 'needs-password', detail: error.message, progress: null });
      if (this.asking) return;
      this.asking = true;
      const password = await this.host.askPassword(this.account, 'imap', error.code === 'NO_PASSWORD' ? '' : error.message).finally(() => (this.asking = false));
      if (password !== null && !this.stopped) {
        this.passwordOverride = password;
        void this.connectAndSync();
      }
      return;
    }
    this.setStatus({ state: error.code === 'OFFLINE' ? 'offline' : 'error', detail: error.message, progress: null });
    if (error.code !== 'NO_TLS') this.scheduleRetry();
  }

  private async startIdle(): Promise<void> {
    if (this.stopped || this.idle || !this.account.sync.push || this.plainOff) return;
    const inbox = this.roleFolder('inbox') ?? 'INBOX';
    const client = this.makeClient('imap idle', { autoIdleDelay: 1000, disableCompression: true });
    this.idle = client;
    client.on('error', () => undefined);
    client.on('exists', (event: { path: string }) => this.poke(event.path, 250));
    client.on('flags', (event: { path: string }) => this.poke(event.path, 1500));
    client.on('expunge', (event: { path: string }) => this.poke(event.path, 1500));
    client.on('close', () => {
      if (this.idle !== client) return;
      this.idle = null;
      if (!this.stopped) setTimeout(() => void this.startIdle(), 30000);
    });
    try {
      await client.connect();
      await client.mailboxOpen(inbox, { readOnly: true });
    } catch {
      if (this.idle === client) this.idle = null;
      try {
        client.close();
      } catch {
        /* already gone */
      }
    }
  }

  /** Something changed on the server: look at the folder soon (calls within the delay are merged). */
  private poke(path: string, delayMs: number): void {
    if (this.stopped || this.pokes.has(path)) return;
    this.pokes.set(
      path,
      setTimeout(() => {
        this.pokes.delete(path);
        void this.syncFolder(path).catch(() => undefined);
      }, delayMs),
    );
  }

  private scheduleCheck(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const minutes = this.account.sync.intervalMinutes;
    if (this.stopped || minutes <= 0) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.checkAll().finally(() => this.scheduleCheck());
    }, minutes * 60 * 1000);
  }

  /** Looks at every folder and synchronises those in which something happened. */
  async checkAll(force = false): Promise<void> {
    if (this.stopped || !this.account.enabled) return;
    if (this.status.state !== 'online' && this.status.state !== 'syncing') {
      if (this.retryTimer) {
        clearTimeout(this.retryTimer);
        this.retryTimer = null;
      }
      return this.connectAndSync();
    }
    try {
      const before = new Map(this.snapshot);
      await this.enqueue(SYNC, (client) => this.refreshFolders(client));
      const changed = [...this.folders.values()].filter((f) => f.selectable && (force || before.get(f.path) !== this.snapshot.get(f.path)));
      if (changed.length) this.setStatus({ state: 'syncing', detail: 'Checking for new mail…' });
      for (const folder of changed) await this.syncFolder(folder.path).catch(() => undefined);
      this.setStatus({ state: 'online', detail: '', progress: null, lastSyncAt: Date.now() });
    } catch (err) {
      await this.onConnectError(err);
    }
  }

  private async readQuota(): Promise<void> {
    try {
      const quota = await this.enqueue(BACKFILL, async (client) => (client.capabilities.has('QUOTA') ? client.getQuota(this.roleFolder('inbox') ?? 'INBOX') : false));
      if (quota && quota.storage && typeof quota.storage.usage === 'number' && typeof quota.storage.limit === 'number' && quota.storage.limit > 0) {
        this.setStatus({ quota: { usedKb: Math.round(quota.storage.usage / 1024), limitKb: Math.round(quota.storage.limit / 1024) } });
      }
    } catch {
      /* quota is a nicety */
    }
  }

  /** Closes the connections and writes what is pending. The local copy stays. */
  async stop(): Promise<void> {
    this.stopped = true;
    this.generation++;
    for (const timer of [this.timer, this.retryTimer, ...this.pokes.values()]) if (timer) clearTimeout(timer);
    this.timer = null;
    this.retryTimer = null;
    this.pokes.clear();
    const clients = [this.work, this.idle];
    this.work = null;
    this.idle = null;
    for (const client of clients) {
      if (!client) continue;
      try {
        client.close();
      } catch {
        /* already closed */
      }
    }
    await Promise.all([...this.indexes.values()].map((index) => index.flush()));
    this.status = { ...this.status, state: 'offline', detail: '', progress: null };
  }

  /** The account was edited: take over the new settings and reconnect when the server part changed. */
  async update(account: Account): Promise<void> {
    const before = this.account;
    this.account = account;
    const serverChanged = JSON.stringify([before.imap, before.enabled, before.sync.push, before.sync.subscribedOnly, before.special]) !== JSON.stringify([account.imap, account.enabled, account.sync.push, account.sync.subscribedOnly, account.special]);
    if (!serverChanged) {
      this.scheduleCheck();
      return;
    }
    this.passwordOverride = null;
    await this.stop();
    await this.start();
  }

  /* ------------------------------------------------------------ */
  /* Folders                                                        */
  /* ------------------------------------------------------------ */

  folderList(): FolderInfo[] {
    return [...this.folders.values()];
  }

  folder(path: string): FolderInfo | undefined {
    return this.folders.get(path);
  }

  roleFolder(role: SpecialRole): string | null {
    for (const folder of this.folders.values()) if (folder.role === role) return folder.path;
    return role === 'inbox' && this.folders.has('INBOX') ? 'INBOX' : null;
  }

  roleOf(path: string): SpecialRole | null {
    return this.folders.get(path)?.role ?? null;
  }

  /** The folder for a role; created on the server when the account has none. */
  async ensureRoleFolder(role: Exclude<SpecialRole, 'inbox'>): Promise<string> {
    const existing = this.roleFolder(role);
    if (existing) return existing;
    const created = await this.enqueue(USER, async (client) => {
      // Servers that keep everything below the inbox announce it as the personal namespace.
      const prefix = client.namespace?.prefix ?? '';
      const path = `${prefix}${ROLE_NAMES[role]}`;
      try {
        await client.mailboxCreate(path);
      } catch (err) {
        if (!/exist/i.test(errorMessage(err))) throw err;
      }
      await client.mailboxSubscribe(path).catch(() => undefined);
      await this.refreshFolders(client, { [role]: path });
      return path;
    });
    return this.roleFolder(role) ?? created;
  }

  private async refreshFolders(client: ImapFlow, extraHints: Partial<Record<string, string>> = {}): Promise<void> {
    const account = this.account;
    const hints = { ...account.special, ...extraHints };
    const list = await client.list({
      statusQuery: { messages: true, unseen: true, uidNext: true, uidValidity: true, highestModseq: client.capabilities.has('CONDSTORE') || client.capabilities.has('QRESYNC') },
      specialUseHints: { sent: hints.sent, drafts: hints.drafts, trash: hints.trash, junk: hints.junk, archive: hints.archive },
    });
    const taken = new Set<SpecialRole>();
    const next = new Map<string, FolderInfo>();
    const snapshot = new Map<string, string>();
    // Folders chosen by hand win over what the server says, and that over a guess from the name.
    const rank = (source: string | undefined): number => (source === 'user' ? 0 : source === 'extension' ? 1 : 2);
    const sorted = [...list].sort((a, b) => rank(a.specialUseSource) - rank(b.specialUseSource));
    const roles = new Map<string, SpecialRole>();
    for (const entry of sorted) {
      let role: SpecialRole | null = entry.path.toUpperCase() === 'INBOX' ? 'inbox' : entry.specialUse ? (ROLE_FLAGS[entry.specialUse] ?? null) : null;
      for (const [key, path] of Object.entries(hints)) if (path && path === entry.path) role = key as SpecialRole;
      if (role && !taken.has(role)) {
        taken.add(role);
        roles.set(entry.path, role);
      }
    }
    for (const entry of list) {
      const role = roles.get(entry.path) ?? null;
      const selectable = !entry.flags.has('\\Noselect') && !entry.flags.has('\\NonExistent');
      if (account.sync.subscribedOnly && !entry.subscribed && !role) continue;
      const previous = this.folders.get(entry.path);
      const index = this.indexes.get(entry.path);
      next.set(entry.path, {
        accountId: account.id,
        path: entry.path,
        name: entry.name,
        delimiter: entry.delimiter,
        parent: entry.parentPath,
        role,
        flags: [...entry.flags],
        subscribed: entry.subscribed,
        selectable,
        total: entry.status?.messages ?? previous?.total ?? 0,
        unread: entry.status?.unseen ?? previous?.unread ?? 0,
        cached: index?.isLoaded ? index.messages.size : (previous?.cached ?? 0),
        lastSyncAt: previous?.lastSyncAt,
      });
      snapshot.set(entry.path, [entry.status?.messages, entry.status?.unseen, entry.status?.uidNext, String(entry.status?.uidValidity ?? ''), String(entry.status?.highestModseq ?? '')].join('|'));
    }
    const removed = [...this.folders.keys()].filter((path) => !next.has(path));
    this.folders.clear();
    for (const [path, info] of next) this.folders.set(path, info);
    this.snapshot = snapshot;
    for (const path of removed) {
      const index = this.indexFor(path);
      this.indexes.delete(path);
      await index.reset().catch(() => undefined);
    }
    this.saveFolders();
  }

  private saveFolders(): void {
    void this.host.store.writeJson(this.area, 'folders', [...this.folders.values()]).catch(() => undefined);
    this.host.emit({ type: 'folders-changed', accountId: this.account.id });
  }

  private indexFor(path: string): FolderIndex {
    let index = this.indexes.get(path);
    if (!index) {
      index = new FolderIndex(this.host.store, this.account.id, path);
      this.indexes.set(path, index);
    }
    return index;
  }

  /** The local copy of a folder, loaded from the encrypted store when needed. */
  async index(path: string): Promise<FolderIndex> {
    const index = this.indexFor(path);
    await index.load();
    return index;
  }

  /** Loads the local copies of all folders (for views and searches that span the account). */
  async allIndexes(): Promise<FolderIndex[]> {
    await this.loadFolders();
    return Promise.all([...this.folders.values()].filter((f) => f.selectable).map((f) => this.index(f.path)));
  }

  private noteCounts(path: string, index: FolderIndex): void {
    const info = this.folders.get(path);
    if (!info) return;
    info.cached = index.messages.size;
    if (index.state.complete) {
      info.total = index.messages.size;
      info.unread = index.stats.unread;
    }
  }

  private changed(path: string): void {
    this.host.emit({ type: 'messages-changed', accountId: this.account.id, folder: path });
  }

  async createFolder(path: string): Promise<void> {
    await this.enqueue(USER, async (client) => {
      await client.mailboxCreate(path);
      await client.mailboxSubscribe(path).catch(() => undefined);
      await this.refreshFolders(client);
    });
  }

  /** Renames a folder or moves it to another place in the tree. Returns the path the server gave it. */
  async renameFolder(path: string, newPath: string): Promise<string> {
    if (this.roleOf(path) === 'inbox') throw new AppError('The inbox cannot be renamed or moved.', 'REFUSED');
    const delimiter = this.folder(path)?.delimiter || '/';
    const below = [...this.folders.values()].filter((f) => f.subscribed && isWithin(f.path, path, delimiter)).map((f) => f.path);
    const actual = await this.enqueue(USER, async (client) => {
      const result = await client.mailboxRename(path, newPath);
      const now = result?.newPath || newPath;
      // Not every server takes the subscriptions along, neither of the folder nor of those below it.
      for (const old of new Set([path, ...below])) {
        await client.mailboxSubscribe(renamedPath(old, path, now, delimiter)).catch(() => undefined);
        await client.mailboxUnsubscribe(old).catch(() => undefined);
      }
      await this.refreshFolders(client);
      return now;
    });
    if (this.folder(actual)?.selectable) void this.syncFolder(actual).catch(() => undefined);
    return actual;
  }

  /** The folder a filter rule means, even when this server writes the path differently. */
  findFolder(path: string): string {
    return findFolderPath(this.folders.values(), path) ?? path;
  }

  async deleteFolder(path: string): Promise<void> {
    if (this.roleOf(path) === 'inbox') throw new AppError('The inbox cannot be deleted.', 'REFUSED');
    await this.enqueue(USER, async (client) => {
      await client.mailboxUnsubscribe(path).catch(() => undefined);
      await client.mailboxDelete(path);
      await this.refreshFolders(client);
    });
  }

  async subscribe(path: string, subscribed: boolean): Promise<void> {
    await this.enqueue(USER, async (client) => {
      if (subscribed) await client.mailboxSubscribe(path);
      else await client.mailboxUnsubscribe(path);
      await this.refreshFolders(client);
    });
  }

  /* ------------------------------------------------------------ */
  /* Synchronisation                                                */
  /* ------------------------------------------------------------ */

  /** Brings the local copy of one folder in step with the server. Calls for the same folder share one run. */
  syncFolder(path: string, priority = SYNC): Promise<void> {
    const running = this.syncing.get(path);
    if (running) return running;
    const run = (async () => {
      let rest: number[] | null = null;
      const fresh: MessageMeta[] = [];
      do {
        const result: { fresh: MessageMeta[]; rest: number[] } = await this.enqueue(rest ? BACKFILL : priority, (client) => this.syncStep(client, path, rest));
        fresh.push(...result.fresh);
        rest = result.rest.length ? result.rest : null;
      } while (rest && !this.stopped);
      if (fresh.length && !this.stopped) await this.host.arrived(this, path, fresh).catch(() => undefined);
      if (!this.stopped) this.prefetch(path);
    })().finally(() => this.syncing.delete(path));
    this.syncing.set(path, run);
    return run;
  }

  /**
   * One step: compares with the server, or – when `rest` is given – only fetches the next batch
   * of message headers that are still missing. Large folders are done in many small steps so
   * that the user's own actions never wait long.
   */
  private async syncStep(client: ImapFlow, path: string, rest: number[] | null): Promise<{ fresh: MessageMeta[]; rest: number[] }> {
    const info = this.folders.get(path);
    if (info && !info.selectable) return { fresh: [], rest: [] };
    const index = await this.index(path);
    const open = client.mailbox;
    const lock = await client.getMailboxLock(path);
    const fresh: MessageMeta[] = [];
    try {
      const box = client.mailbox as MailboxObject;
      // A folder that was still open has not been asked for its state again: what the connection knows
      // about it is as old as the last command. NOOP lets the server report what happened since.
      const reused = open !== false && open === client.mailbox;
      if (reused && !rest) await client.noop();
      const validity = String(box.uidValidity);
      let missing: number[];
      let firstRun = false;
      let previousNext = 0;

      if (rest) {
        if (index.state.uidValidity !== validity) return { fresh: [], rest: [] };
        missing = rest;
      } else {
        if (index.state.uidValidity && index.state.uidValidity !== validity) {
          // The server renumbered the folder: everything known about it is void.
          await index.reset();
        }
        firstRun = index.state.lastSyncAt === 0;
        previousNext = index.state.uidNext;
        index.state.uidValidity = validity;
        const modseq = box.highestModseq !== undefined && !box.noModseq ? String(box.highestModseq) : '';
        const unchanged = reused
          ? !firstRun && index.state.complete && !this.dirty.has(path) && box.exists === index.messages.size
          : !firstRun && index.state.complete && box.uidNext === index.state.uidNext && box.exists === index.messages.size && modseq !== '' && modseq === index.state.highestModseq;
        this.dirty.delete(path);
        if (unchanged) {
          index.state.lastSyncAt = Date.now();
          index.touchState();
          if (info) info.lastSyncAt = index.state.lastSyncAt;
          return { fresh: [], rest: [] };
        }

        // 1. Which messages are there?
        const found = box.exists ? await client.search({ all: true }, { uid: true }) : [];
        const uids = Array.isArray(found) ? found : [];
        const onServer = new Set(uids);
        let removed = 0;
        for (const meta of [...index.messages.values()]) {
          if (onServer.has(meta.uid)) continue;
          if (meta.cached) void this.host.store.remove(this.area, index.bodyName(meta.uid));
          index.delete(meta.uid);
          removed++;
        }

        // 2. What happened to the flags of the ones already known?
        let newestChange = modseq ? BigInt(modseq) : 0n;
        if (index.messages.size) {
          const since = !firstRun && modseq && index.state.highestModseq ? BigInt(index.state.highestModseq) : undefined;
          for await (const msg of client.fetch('1:*', { uid: true, flags: true }, since !== undefined ? { uid: true, changedSince: since } : { uid: true })) {
            if (typeof msg.modseq === 'bigint' && msg.modseq > newestChange) newestChange = msg.modseq;
            const meta = index.get(msg.uid);
            if (!meta || !msg.flags) continue;
            const flags = [...msg.flags];
            if (flags.length !== meta.flags.length || flags.some((f) => !meta.flags.includes(f))) {
              meta.flags = flags;
              index.touch(meta.uid);
            }
          }
        }

        const leaving = this.leaving.get(path);
        missing = uids.filter((uid) => !index.messages.has(uid) && !leaving?.has(uid)).sort((a, b) => b - a);
        // The numbers of a folder that stayed open may be behind; never let them go backwards.
        index.state.uidNext = Math.max(box.uidNext, uids.reduce((max, uid) => Math.max(max, uid + 1), 0));
        index.state.exists = uids.length;
        index.state.highestModseq = modseq ? String(newestChange) : '';
        if (removed) this.changed(path);
      }

      // 3. Headers of the messages that are new here, newest first.
      const batch = missing.slice(0, HEADER_CHUNK);
      const remaining = missing.slice(HEADER_CHUNK);
      if (batch.length) {
        const added: { meta: MessageMeta; msg: FetchMessageObject }[] = [];
        for await (const msg of client.fetch(batch, { uid: true, flags: true, envelope: true, internalDate: true, size: true, bodyStructure: true, headers: LIST_HEADERS }, { uid: true })) {
          const meta = metaFromFetch(msg);
          index.set(meta);
          added.push({ meta, msg });
          // What the user moved or copied here by hand is no new mail: no filters, no notification.
          const filed = this.filed.delete(filedKey(path, meta));
          if (!filed && !firstRun && !rest && previousNext > 0 && meta.uid >= previousNext) fresh.push(meta);
        }
        await this.fetchPreviews(client, index, added);
      }

      index.state.complete = remaining.length === 0;
      index.state.lastSyncAt = Date.now();
      index.touchState();
      this.noteCounts(path, index);
      if (info) info.lastSyncAt = index.state.lastSyncAt;
      if (!index.state.complete && this.status.state === 'syncing') {
        const total = index.messages.size + remaining.length;
        this.setStatus({ detail: `Synchronising ${info?.name ?? path} (${index.messages.size} of ${total})…`, progress: total ? index.messages.size / total : null });
      }
      this.saveFolders();
      this.changed(path);
      return { fresh, rest: remaining };
    } finally {
      lock.release();
    }
  }

  /** A few hundred bytes of the text part of every new message, for the preview line of the list. */
  private async fetchPreviews(client: ImapFlow, index: FolderIndex, added: { meta: MessageMeta; msg: FetchMessageObject }[]): Promise<void> {
    const groups = new Map<string, { uids: number[]; parts: Map<number, NonNullable<ReturnType<typeof findPreviewPart>>> }>();
    for (const { meta, msg } of added) {
      const part = findPreviewPart(msg.bodyStructure);
      if (!part) continue;
      let group = groups.get(part.part);
      if (!group) groups.set(part.part, (group = { uids: [], parts: new Map() }));
      group.uids.push(meta.uid);
      group.parts.set(meta.uid, part);
    }
    for (const [key, group] of groups) {
      try {
        for await (const msg of client.fetch(group.uids, { uid: true, bodyParts: [{ key, start: 0, maxLength: 900 }] }, { uid: true })) {
          const data = msg.bodyParts ? [...msg.bodyParts.values()][0] : undefined;
          const part = group.parts.get(msg.uid);
          const meta = index.get(msg.uid);
          if (!data || !part || !meta) continue;
          const text = decodePartial(data, part.encoding, part.charset);
          meta.preview = makePreview(part.html ? htmlToText(text) : text);
          index.touch(meta.uid);
        }
      } catch {
        /* previews are a nicety; the list works without them */
      }
    }
  }

  /** Downloads the messages the account keeps for offline reading, a few at a time, with the lowest priority. */
  private prefetch(path: string): void {
    const days = this.account.sync.offlineDays;
    if (days === 0 || this.stopped) return;
    const role = this.roleOf(path);
    if (role === 'junk' || role === 'trash') return;
    const generation = this.generation;
    void (async () => {
      const index = await this.index(path);
      const oldest = days < 0 ? 0 : Date.now() - days * 86400000;
      const limit = Math.max(16, this.account.sync.offlineMaxKb) * 1024;
      for (let round = 0; round < 400; round++) {
        if (this.stopped || generation !== this.generation) return;
        const wanted = [...index.messages.values()]
          .filter((m) => !m.cached && m.size <= limit && m.received >= oldest && !this.noBody.has(`${path}|${m.uid}`))
          .sort((a, b) => b.received - a.received)
          .slice(0, 12)
          .map((m) => m.uid);
        if (!wanted.length) return;
        try {
          const got = await this.enqueue(PREFETCH, (client) => this.download(client, path, wanted));
          if (!got) return;
        } catch {
          return;
        }
      }
    })();
  }

  private async download(client: ImapFlow, path: string, uids: number[]): Promise<number> {
    const index = await this.index(path);
    const lock = await client.getMailboxLock(path);
    let count = 0;
    try {
      if (String((client.mailbox as MailboxObject).uidValidity) !== index.state.uidValidity) return 0;
      for await (const msg of client.fetch(uids, { uid: true, source: true }, { uid: true })) {
        if (!msg.source) continue;
        await this.keepSource(index, msg.uid, msg.source);
        count++;
      }
    } finally {
      lock.release();
    }
    // Asked for but not delivered: the message is gone, the next synchronisation removes it.
    for (const uid of uids) if (!index.get(uid)?.cached) this.noBody.add(`${path}|${uid}`);
    if (count) {
      this.noteCounts(path, index);
      this.changed(path);
    }
    return count;
  }

  private async keepSource(index: FolderIndex, uid: number, source: Buffer): Promise<void> {
    await this.host.store.write(this.area, index.bodyName(uid), source);
    const meta = index.get(uid);
    if (!meta) return;
    meta.cached = true;
    try {
      const parsed = await parseMessage(source);
      meta.preview = makePreview(parsed.text, parsed.html) || meta.preview;
      meta.attachments = fileAttachments(parsed).length;
    } catch {
      /* the source is kept even when it cannot be parsed */
    }
    index.touch(uid);
  }

  /* ------------------------------------------------------------ */
  /* Messages                                                       */
  /* ------------------------------------------------------------ */

  /** The complete source of a message: from the encrypted store, else from the server (and then kept). */
  async source(path: string, uid: number, keep = true): Promise<Buffer> {
    const index = await this.index(path);
    const meta = index.get(uid);
    if (meta?.cached) {
      const stored = await this.host.store.read(this.area, index.bodyName(uid)).catch(() => null);
      if (stored) return stored;
      meta.cached = false;
      index.touch(uid);
    }
    const source = await this.enqueue(USER, async (client) => {
      const lock = await client.getMailboxLock(path);
      try {
        const msg = await client.fetchOne(String(uid), { uid: true, source: true }, { uid: true });
        return msg && msg.source ? msg.source : null;
      } finally {
        lock.release();
      }
    });
    if (!source) throw new AppError('The message is no longer on the server.', 'GONE');
    if (keep && meta) await this.keepSource(index, uid, source);
    return source;
  }

  async setFlags(path: string, uids: number[], add: string[], remove: string[]): Promise<void> {
    if (!uids.length || (!add.length && !remove.length)) return;
    const index = await this.index(path);
    for (const uid of uids) {
      const meta = index.get(uid);
      if (!meta) continue;
      const flags = new Set(meta.flags);
      for (const flag of add) flags.add(flag);
      for (const flag of remove) flags.delete(flag);
      meta.flags = [...flags];
      index.touch(uid);
    }
    this.noteCounts(path, index);
    this.saveFolders();
    this.changed(path);
    try {
      await this.enqueue(USER, async (client) => {
        const lock = await client.getMailboxLock(path);
        try {
          if (add.length) await client.messageFlagsAdd(uids, add, { uid: true });
          if (remove.length) await client.messageFlagsRemove(uids, remove, { uid: true });
        } finally {
          lock.release();
        }
      });
    } catch (err) {
      // The server did not follow: show what it really has.
      void this.syncFolder(path).catch(() => undefined);
      throw err;
    }
  }

  /** Messages the user has just moved away or deleted: a synchronisation that is under way must not bring them back. */
  private readonly leaving = new Map<string, Set<number>>();

  /** Messages that were filed into a folder by hand and that the next synchronisation will find there. */
  private readonly filed = new Set<string>();

  private noteFiled(path: string, metas: MessageMeta[]): void {
    if (this.filed.size > 5000) this.filed.clear();
    for (const meta of metas) this.filed.add(filedKey(path, meta));
  }

  private setLeaving(path: string, uids: number[], on: boolean): void {
    let set = this.leaving.get(path);
    if (on) {
      if (!set) this.leaving.set(path, (set = new Set()));
      for (const uid of uids) set.add(uid);
    } else if (set) {
      for (const uid of uids) set.delete(uid);
      if (!set.size) this.leaving.delete(path);
    }
  }

  /** Moves messages to another folder of the same account. The local copies move along. */
  async move(path: string, uids: number[], destination: string): Promise<void> {
    if (!uids.length || path === destination) return;
    const index = await this.index(path);
    const metas = uids.map((uid) => index.get(uid)).filter((m): m is MessageMeta => Boolean(m));
    const bodies = new Map<number, string>(metas.filter((m) => m.cached).map((m) => [m.uid, index.bodyName(m.uid)]));
    this.setLeaving(path, uids, true);
    for (const meta of metas) index.delete(meta.uid);
    this.noteCounts(path, index);
    this.changed(path);
    try {
      const result = await this.enqueue(USER, async (client) => {
        const lock = await client.getMailboxLock(path);
        try {
          return await client.messageMove(uids, destination, { uid: true });
        } finally {
          lock.release();
        }
      });
      // The library answers "false" when the server refuses; the messages are still where they were.
      if (!result) throw new AppError(`The server did not move the message${uids.length === 1 ? '' : 's'} to "${this.folder(destination)?.name ?? destination}".${this.folder(destination) ? '' : ' There is no such folder.'}`, 'REFUSED');
      const target = await this.index(destination);
      const map = result.uidMap;
      this.noteFiled(destination, map ? metas.filter((m) => !map.get(m.uid)) : metas);
      if (map && result.uidValidity !== undefined && (!target.state.uidValidity || target.state.uidValidity === String(result.uidValidity))) {
        target.state.uidValidity ||= String(result.uidValidity);
        for (const meta of metas) {
          const newUid = map.get(meta.uid);
          if (!newUid) continue;
          const moved: MessageMeta = { ...meta, uid: newUid, cached: false };
          const body = bodies.get(meta.uid);
          if (body) {
            const data = await this.host.store.read(this.area, body).catch(() => null);
            if (data) {
              await this.host.store.write(this.area, target.bodyName(newUid), data);
              moved.cached = true;
            }
          }
          target.set(moved);
        }
        this.noteCounts(destination, target);
        this.changed(destination);
      }
      for (const name of bodies.values()) void this.host.store.remove(this.area, name);
      this.saveFolders();
      void this.syncFolder(destination).catch(() => undefined);
    } catch (err) {
      for (const meta of metas) index.set(meta);
      this.noteCounts(path, index);
      this.changed(path);
      void this.syncFolder(path).catch(() => undefined);
      throw err;
    } finally {
      this.setLeaving(path, uids, false);
    }
  }

  async copy(path: string, uids: number[], destination: string): Promise<void> {
    if (!uids.length) return;
    const index = await this.index(path);
    this.noteFiled(destination, uids.map((uid) => index.get(uid)).filter((m): m is MessageMeta => Boolean(m)));
    const result = await this.enqueue(USER, async (client) => {
      const lock = await client.getMailboxLock(path);
      try {
        return await client.messageCopy(uids, destination, { uid: true });
      } finally {
        lock.release();
      }
    });
    if (!result) throw new AppError(`The server did not copy the message${uids.length === 1 ? '' : 's'} to "${this.folder(destination)?.name ?? destination}".`, 'REFUSED');
    void this.syncFolder(destination).catch(() => undefined);
  }

  /** Removes messages for good. */
  async remove(path: string, uids: number[]): Promise<void> {
    if (!uids.length) return;
    const index = await this.index(path);
    const metas = uids.map((uid) => index.get(uid)).filter((m): m is MessageMeta => Boolean(m));
    for (const meta of metas) {
      if (meta.cached) void this.host.store.remove(this.area, index.bodyName(meta.uid));
      index.delete(meta.uid);
    }
    this.setLeaving(path, uids, true);
    this.noteCounts(path, index);
    this.saveFolders();
    this.changed(path);
    try {
      await this.enqueue(USER, async (client) => {
        const lock = await client.getMailboxLock(path);
        try {
          for (const part of chunks(uids, 500)) if (!(await client.messageDelete(part, { uid: true }))) throw new AppError('The server did not delete the messages.', 'REFUSED');
        } finally {
          lock.release();
        }
      });
    } catch (err) {
      this.setLeaving(path, uids, false);
      void this.syncFolder(path).catch(() => undefined);
      throw err;
    }
    this.setLeaving(path, uids, false);
  }

  /** Deletes every message of a folder; returns how many there were. */
  async emptyFolder(path: string): Promise<number> {
    const count = await this.enqueue(USER, async (client) => {
      const lock = await client.getMailboxLock(path);
      try {
        const exists = (client.mailbox as MailboxObject).exists;
        if (exists) await client.messageDelete('1:*');
        return exists;
      } finally {
        lock.release();
      }
    });
    await this.syncFolder(path).catch(() => undefined);
    return count;
  }

  async markAllRead(path: string): Promise<void> {
    const index = await this.index(path);
    const unread = [...index.messages.values()].filter((m) => !m.flags.includes('\\Seen')).map((m) => m.uid);
    for (const part of chunks(unread, 1000)) await this.setFlags(path, part, ['\\Seen'], []);
  }

  /** Stores a message in a folder (drafts, sent mail, imports). Returns its UID when the server tells. */
  async append(path: string, raw: Buffer, flags: string[], date?: Date): Promise<number | null> {
    const result = await this.enqueue(USER, (client) => client.append(path, raw, flags, date));
    void this.syncFolder(path).catch(() => undefined);
    return result && typeof result.uid === 'number' ? result.uid : null;
  }

  /**
   * Stores a message that comes from another account. It is part of the local copy at once, so that the next
   * synchronisation does not take it for new mail. Resolves only when the server has confirmed the message.
   */
  async adopt(path: string, raw: Buffer, original: MessageMeta): Promise<void> {
    const info = this.folder(path);
    if (!info?.selectable) throw new AppError(`There is no folder "${path}" in ${this.account.name || this.account.email}.`, 'GONE');
    const date = new Date(original.received || original.date || Date.now());
    let flags = original.flags.filter((f) => !/^\\(recent|deleted)$/i.test(f));
    const result = await this.enqueue(USER, async (client) => {
      try {
        return await client.append(path, raw, flags, date);
      } catch (err) {
        // Some servers refuse a message because of a tag they do not know. Refused means not stored: try without the tags.
        const system = flags.filter((f) => f.startsWith('\\'));
        if (!/^(NO|BAD)$/i.test((err as { responseStatus?: string }).responseStatus ?? '') || system.length === flags.length) throw err;
        flags = system;
        return client.append(path, raw, flags, date);
      }
    });
    if (!result) throw new AppError(`The server of ${this.account.name || this.account.email} did not take the message.`, 'REFUSED');
    const index = await this.index(path);
    if (result.uid && result.uidValidity !== undefined && index.state.lastSyncAt && index.state.uidValidity === String(result.uidValidity)) {
      index.set({ ...original, uid: result.uid, flags, cached: false });
      if (this.account.sync.offlineDays !== 0) await this.keepSource(index, result.uid, raw);
      this.noteCounts(path, index);
      this.saveFolders();
      this.changed(path);
    } else this.noteFiled(path, [original]);
    void this.syncFolder(path).catch(() => undefined);
  }

  /** Asks the server which messages of a folder match; needs a connection. */
  async search(path: string, query: SearchObject): Promise<number[]> {
    return this.enqueue(USER, async (client) => {
      const lock = await client.getMailboxLock(path);
      try {
        const found = await client.search(query, { uid: true });
        return Array.isArray(found) ? found : [];
      } finally {
        lock.release();
      }
    });
  }

  /** Throws the local copy of this account away (the messages on the server stay). */
  async clearLocal(): Promise<void> {
    this.generation++;
    this.indexes.clear();
    this.snapshot.clear();
    await this.host.store.removeArea(this.area).catch(() => undefined);
    for (const info of this.folders.values()) info.cached = 0;
    this.host.emit({ type: 'folders-changed', accountId: this.account.id });
  }

  loadedIndexes(): FolderIndex[] {
    return [...this.indexes.values()].filter((index) => index.isLoaded);
  }
}
