/*
 * Mailfish – the mail manager: all accounts together. It answers what the interface asks for
 * (message lists, opening a message, moving, deleting, searching) and runs the filter rules on
 * mail that arrives.
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { isRiskyFile } from '../../shared/defaults';
import { renamedPath } from '../../shared/foldertree';
import { matchQuery, needsServer, parseQuery, toImapSearch, type ParsedQuery } from '../../shared/query';
import type {
  Account,
  AccountStatus,
  AttachmentInfo,
  CacheStats,
  EndpointTest,
  FilterAction,
  FilterRule,
  FilterRunResult,
  FilterTrace,
  FolderInfo,
  ListRequest,
  ListResult,
  MainEvent,
  MessageAnalysis,
  MessageFacts,
  MessageMeta,
  MessageRef,
  MessageRow,
  MessageView,
  OpenOptions,
  SaveDialogOptions,
  ServerEndpoint,
  Settings,
  SpecialRole,
  TlsDetails,
} from '../../shared/types';
import type { ContactsService } from '../contacts/service';
import type { TraceLog } from '../dev/trace';
import { LearningFilter, tokenize } from '../filters/bayes';
import { evaluateRules, rulesNeedContent, spamReasons, type FilterContext, type FilterInput, type FilterOutcome } from '../filters/engine';
import type { Store } from '../store/store';
import { AppError, errorMessage } from '../util';
import type { Vault } from '../vault/vault';
import type { FolderIndex } from './folder-index';
import { ImapFlow } from 'imapflow';
import { escapeHtml, fileAttachments, headerValue, headerValues, htmlToText, isNameSpoof, mimeTree, normalizeSubject, parseAddressList, parseHeaderBlock, parseListUnsubscribe, parseMessage, parseReceived, safeFileName, shownInline, unreadableMessage, type ParsedMessage } from './mime';
import { sanitizeHtml, textToHtml } from './sanitize';
import { AccountSession, explainImapError, type SessionHost } from './session';
import { SmtpClient } from './smtp';
import { CertificateError, imapTransport, type TlsPolicy } from './tls';
import { Viewer, canPreview, type ViewResource } from './viewer';

const SEP = '\u001f';

export function messageId(ref: MessageRef): string {
  return `${ref.accountId}${SEP}${ref.folder}${SEP}${ref.uid}`;
}

export function parseMessageRef(id: string): MessageRef | null {
  const parts = id.split(SEP);
  const uid = Number(parts[2]);
  return parts.length === 3 && Number.isInteger(uid) ? { accountId: parts[0], folder: parts[1], uid } : null;
}

/** What only the desktop shell can do; injected so that the mail engine itself runs without it (tests). */
export interface Shell {
  saveDialog(options: SaveDialogOptions): Promise<string | null>;
  pickFolder(title: string): Promise<string | null>;
  openPath(file: string): Promise<void>;
  /** A private folder for files handed to other programs; emptied when the vault locks. */
  tempDir(): Promise<string>;
  print(url: string): Promise<void>;
}

export interface MailHost {
  store: Store;
  vault: Vault;
  settings(): Settings;
  trace: TraceLog;
  policy: TlsPolicy;
  viewer: Viewer;
  contacts: ContactsService;
  learning: LearningFilter;
  shell: Shell;
  appVersion: string;
  emit(event: MainEvent): void;
  askPassword(account: Account, service: 'imap' | 'smtp', error: string): Promise<string | null>;
  askTrust(error: CertificateError, service: string): Promise<boolean>;
}

interface Located {
  session: AccountSession;
  index: FolderIndex;
  meta: MessageMeta;
}

interface ListEntry {
  session: AccountSession;
  index: FolderIndex;
  meta: MessageMeta;
  role: SpecialRole | null;
}

interface CachedList {
  key: string;
  stamp: string;
  version: number;
  rows: { entry: ListEntry; thread: ListEntry[] }[];
  unread: number;
  errors: string[];
}

interface OpenMessage {
  ref: MessageRef;
  parsed: ParsedMessage;
  source: Buffer;
}

export class MailManager {
  private readonly sessions = new Map<string, AccountSession>();
  private started = false;
  private readonly lists: CachedList[] = [];
  private listVersion = 1;
  /** Message ids the server found for a query text (searches in message bodies). */
  private readonly serverHits = new Map<string, Set<string>>();
  private readonly parsedCache = new Map<string, OpenMessage>();
  private readonly viewTokens = new Map<string, MessageRef>();
  private contactsStamp = 0;

  constructor(readonly host: MailHost) {}

  /* ------------------------------------------------------------ */
  /* Accounts                                                       */
  /* ------------------------------------------------------------ */

  private sessionHost(): SessionHost {
    const host = this.host;
    return {
      store: host.store,
      trace: host.trace,
      policy: host.policy,
      appVersion: host.appVersion,
      settings: () => host.settings(),
      emit: (event) => host.emit(event),
      account: (id) => host.vault.findAccount(id),
      askPassword: (account, service, error) => host.askPassword(account, service, error),
      askTrust: (error, service) => host.askTrust(error, service),
      arrived: (session, folder, metas) => this.arrived(session, folder, metas),
    };
  }

  /** Called when the vault opens: every account connects and synchronises. */
  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    for (const account of this.host.vault.data.accounts) {
      const session = new AccountSession(this.sessionHost(), account);
      this.sessions.set(account.id, session);
      void session.start().catch(() => undefined);
    }
  }

  /** Called before the vault locks: connections close, pending changes are written, nothing decrypted stays behind. */
  async stop(): Promise<void> {
    this.started = false;
    const sessions = [...this.sessions.values()];
    this.sessions.clear();
    this.lists.length = 0;
    this.serverHits.clear();
    this.parsedCache.clear();
    this.viewTokens.clear();
    this.host.viewer.clear();
    await Promise.all(sessions.map((s) => s.stop().catch(() => undefined)));
  }

  /** The accounts in the vault changed. */
  async accountsChanged(): Promise<void> {
    if (!this.started) return;
    const accounts = new Map(this.host.vault.data.accounts.map((a) => [a.id, a]));
    for (const [id, session] of [...this.sessions]) {
      if (accounts.has(id)) continue;
      this.sessions.delete(id);
      await session.stop().catch(() => undefined);
      await session.clearLocal().catch(() => undefined);
    }
    for (const [id, account] of accounts) {
      const existing = this.sessions.get(id);
      if (existing) await existing.update(account).catch(() => undefined);
      else {
        const session = new AccountSession(this.sessionHost(), account);
        this.sessions.set(id, session);
        void session.start().catch(() => undefined);
      }
    }
    this.lists.length = 0;
  }

  session(accountId: string): AccountSession {
    const session = this.sessions.get(accountId);
    if (!session) throw new AppError('This account no longer exists.', 'NOT_FOUND');
    return session;
  }

  statuses(): AccountStatus[] {
    return [...this.sessions.values()].map((s) => s.status);
  }

  async connect(accountId: string): Promise<void> {
    await this.session(accountId).checkAll(true);
  }

  async disconnect(accountId: string): Promise<void> {
    const session = this.session(accountId);
    await session.stop();
    this.host.emit({ type: 'account-status', status: session.status });
  }

  folders(accountId: string): FolderInfo[] {
    return this.session(accountId).folderList();
  }

  allFolders(): FolderInfo[] {
    return [...this.sessions.values()].flatMap((s) => s.folderList());
  }

  async sync(accountId: string, folder: string | null): Promise<void> {
    const session = this.session(accountId);
    if (folder) await session.syncFolder(folder);
    else await session.checkAll(true);
  }

  async syncAll(): Promise<void> {
    await Promise.all([...this.sessions.values()].map((s) => s.checkAll(true).catch(() => undefined)));
  }

  /** Tries a server with the given settings: connects, logs in, and reports what it found. */
  async testEndpoint(service: 'imap' | 'smtp', endpoint: ServerEndpoint & { accountId?: string; noAuth?: boolean }): Promise<EndpointTest> {
    const started = Date.now();
    const result: EndpointTest = { ok: false, error: '', certificate: null, needsTrust: false, capabilities: [], greeting: '', tls: null, millis: 0 };
    const stored = endpoint.accountId ? this.host.vault.findAccount(endpoint.accountId) : undefined;
    // An empty password in the form means "the one that is saved".
    const password = endpoint.password ?? (service === 'imap' ? stored?.imap.password : stored?.smtp.sameAsImap ? stored.imap.password : stored?.smtp.password) ?? '';
    if (endpoint.security === 'none' && !this.host.settings().general.advancedMode) {
      result.error = 'Unencrypted connections are only available in advanced mode.';
      return result;
    }
    const trace = this.host.trace.channel(endpoint.accountId ?? '', `test ${service}`);
    try {
      if (service === 'imap') {
        let tls: TlsDetails | null = null;
        const client = new ImapFlow({
          host: endpoint.host,
          port: endpoint.port,
          secure: endpoint.security === 'tls',
          doSTARTTLS: endpoint.security === 'starttls' ? true : endpoint.security === 'none' ? false : undefined,
          auth: { user: endpoint.username, pass: password },
          transport: imapTransport(this.host.policy, (details) => (tls = details)),
          logger: {
            debug: (e: { src?: string; msg?: string }) => e.msg && trace(e.src === 's' ? 's' : e.src === 'c' ? 'c' : 'i', e.msg),
            info: () => undefined,
            warn: () => undefined,
            error: () => undefined,
          },
          clientInfo: { name: false, version: false, vendor: false, 'support-url': false, os: false, 'os-version': false },
          connectionTimeout: 20000,
          verifyOnly: true,
        });
        client.on('error', () => undefined);
        try {
          await client.connect();
        } catch (err) {
          throw explainImapError(err, endpoint.host, endpoint.port);
        }
        result.capabilities = [...client.capabilities.keys()].sort();
        result.greeting = client.greeting ?? '';
        result.tls = tls;
      } else {
        const client = await SmtpClient.connect({ host: endpoint.host, port: endpoint.port, security: endpoint.security, username: endpoint.username, password, noAuth: Boolean(endpoint.noAuth), policy: this.host.policy, trace });
        try {
          result.greeting = client.greeting.split('\n')[0];
          result.capabilities = [...client.extensions.keys()].sort();
          result.tls = client.tls;
          await client.login();
        } finally {
          await client.quit();
        }
      }
      result.ok = true;
    } catch (err) {
      result.error = errorMessage(err);
      if (err instanceof CertificateError) {
        result.needsTrust = true;
        result.certificate = err.details;
      }
    }
    result.millis = Date.now() - started;
    return result;
  }

  /* ------------------------------------------------------------ */
  /* Lists                                                          */
  /* ------------------------------------------------------------ */

  /** Views are rebuilt when contacts change (the "known sender" mark). */
  contactsChanged(): void {
    this.contactsStamp++;
  }

  private async gather(request: ListRequest, query: ParsedQuery): Promise<{ session: AccountSession; index: FolderIndex }[]> {
    const view = request.view;
    const out: { session: AccountSession; index: FolderIndex }[] = [];
    const searching = !query.empty;
    const everything = async (sessions: AccountSession[], skip: SpecialRole[]): Promise<void> => {
      for (const session of sessions) {
        for (const index of await session.allIndexes()) {
          const role = session.roleOf(index.path);
          if (role && skip.includes(role)) continue;
          out.push({ session, index });
        }
      }
    };
    const all = [...this.sessions.values()];
    if (searching && request.scope === 'all') {
      await everything(all, ['trash', 'junk']);
      return out;
    }
    if (view.kind === 'folder') {
      const session = this.sessions.get(view.accountId);
      if (!session) return out;
      if (searching && request.scope === 'account') await everything([session], ['trash', 'junk']);
      else out.push({ session, index: await session.index(view.folder) });
      return out;
    }
    if (view.kind === 'tag') {
      await everything(all, ['trash', 'junk']);
      return out;
    }
    if (view.role === 'unread') await everything(all, ['trash', 'junk', 'drafts', 'sent']);
    else if (view.role === 'flagged') await everything(all, ['trash', 'junk']);
    else {
      for (const session of all) {
        const folder = session.roleFolder(view.role);
        if (folder) out.push({ session, index: await session.index(folder) });
      }
    }
    return out;
  }

  async list(request: ListRequest): Promise<ListResult> {
    const tags = this.host.vault.data.tags;
    const query = parseQuery(request.query);
    const sources = await this.gather(request, query);
    const key = JSON.stringify([request.view, request.query, request.scope, request.sort, request.ascending, request.conversations]);
    const stamp = `${sources.map((s) => `${s.session.id}/${s.index.path}:${s.index.version}`).join(',')}|${this.contactsStamp}|${this.serverHits.get(request.query)?.size ?? 0}`;
    let cached = this.lists.find((l) => l.key === key);
    if (!cached || cached.stamp !== stamp) {
      const view = request.view;
      const hits = this.serverHits.get(request.query);
      const tagName = new Map(tags.map((t) => [t.keyword.toLowerCase(), t.name.toLowerCase()]));
      const entries: ListEntry[] = [];
      let unread = 0;
      for (const { session, index } of sources) {
        const role = session.roleOf(index.path);
        const accountName = session.current.name;
        const folderName = session.folder(index.path)?.name ?? index.path;
        for (const meta of index.messages.values()) {
          const seen = meta.flags.includes('\\Seen');
          if (view.kind === 'unified' && view.role === 'unread' && seen) continue;
          if (view.kind === 'unified' && view.role === 'flagged' && !meta.flags.includes('\\Flagged')) continue;
          if (view.kind === 'tag' && !meta.flags.some((f) => f.toLowerCase() === view.keyword.toLowerCase())) continue;
          if (!query.empty) {
            const known = meta.from[0] ? this.host.contacts.isKnown(meta.from[0].address) : false;
            const local = matchQuery(query, {
              subject: meta.subject,
              from: meta.from,
              to: meta.to,
              cc: meta.cc,
              preview: meta.preview,
              date: meta.date,
              size: meta.size,
              flags: meta.flags,
              attachments: meta.attachments,
              listId: meta.listId,
              known,
              folder: folderName,
              accountName,
              tagNames: meta.flags.map((f) => tagName.get(f.toLowerCase()) ?? '').filter(Boolean),
            });
            if (!local && !hits?.has(messageId({ accountId: session.id, folder: index.path, uid: meta.uid }))) continue;
          }
          if (!seen) unread++;
          entries.push({ session, index, meta, role });
        }
      }

      const sortValue = (e: ListEntry): string | number => {
        switch (request.sort) {
          case 'from':
            return (e.role === 'sent' || e.role === 'drafts' ? (e.meta.to[0]?.name || e.meta.to[0]?.address) : (e.meta.from[0]?.name || e.meta.from[0]?.address) ?? '').toLowerCase();
          case 'subject':
            return normalizeSubject(e.meta.subject);
          case 'size':
            return e.meta.size;
          default:
            return e.meta.date || e.meta.received;
        }
      };
      const direction = request.ascending ? 1 : -1;
      const compare = (a: ListEntry, b: ListEntry): number => {
        const x = sortValue(a);
        const y = sortValue(b);
        const primary = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y));
        return primary !== 0 ? primary * direction : (b.meta.date || b.meta.received) - (a.meta.date || a.meta.received);
      };

      let rows: CachedList['rows'];
      if (request.conversations) {
        // Messages belong together when one names the other in References or In-Reply-To.
        const parent = new Map<string, string>();
        const find = (x: string): string => {
          let root = x;
          while (parent.get(root) !== undefined && parent.get(root) !== root) root = parent.get(root) as string;
          let current = x;
          while (parent.get(current) !== undefined && parent.get(current) !== root) {
            const next = parent.get(current) as string;
            parent.set(current, root);
            current = next;
          }
          return root;
        };
        const union = (a: string, b: string): void => {
          const ra = find(a);
          const rb = find(b);
          if (ra !== rb) parent.set(ra, rb);
        };
        const keyOf = (e: ListEntry): string => e.meta.messageId || `uid:${e.session.id}/${e.index.path}/${e.meta.uid}`;
        for (const e of entries) {
          const own = keyOf(e);
          if (!parent.has(own)) parent.set(own, own);
          for (const ref of [...e.meta.references.slice(-12), e.meta.inReplyTo]) {
            if (!ref) continue;
            if (!parent.has(ref)) parent.set(ref, ref);
            union(own, ref);
          }
        }
        const groups = new Map<string, ListEntry[]>();
        for (const e of entries) {
          const root = find(keyOf(e));
          const group = groups.get(root);
          if (group) group.push(e);
          else groups.set(root, [e]);
        }
        rows = [...groups.values()].map((thread) => {
          thread.sort((a, b) => (b.meta.date || b.meta.received) - (a.meta.date || a.meta.received));
          return { entry: thread[0], thread };
        });
        rows.sort((a, b) => compare(a.entry, b.entry));
      } else {
        rows = entries.sort(compare).map((entry) => ({ entry, thread: [entry] }));
      }
      const fresh: CachedList = { key, stamp, version: ++this.listVersion, rows, unread, errors: query.errors };
      const at = this.lists.findIndex((l) => l.key === key);
      if (at >= 0) this.lists.splice(at, 1);
      this.lists.unshift(fresh);
      if (this.lists.length > 6) this.lists.length = 6;
      cached = fresh;
    }
    const offset = Math.max(0, request.offset);
    const limit = Math.min(500, Math.max(1, request.limit));
    return {
      version: cached.version,
      total: cached.rows.length,
      unread: cached.unread,
      rows: cached.rows.slice(offset, offset + limit).map((row) => this.toRow(row.entry, row.thread)),
      offset,
      queryErrors: cached.errors,
    };
  }

  private toRow(entry: ListEntry, thread: ListEntry[]): MessageRow {
    const { session, index, meta, role } = entry;
    const ref: MessageRef = { accountId: session.id, folder: index.path, uid: meta.uid };
    const outgoing = role === 'sent' || role === 'drafts';
    const people = outgoing ? meta.to : meta.from;
    const flags = new Set(meta.flags.map((f) => f.toLowerCase()));
    const id = messageId(ref);
    return {
      id,
      ref,
      subject: meta.subject,
      who: outgoing ? people.map((p) => p.name || p.address).join(', ') : people[0]?.name || people[0]?.address || '',
      whoAddress: people[0]?.address ?? '',
      date: meta.date || meta.received,
      size: meta.size,
      preview: meta.preview,
      seen: flags.has('\\seen'),
      flagged: flags.has('\\flagged'),
      answered: flags.has('\\answered'),
      forwarded: flags.has('$forwarded'),
      draft: flags.has('\\draft') || role === 'drafts',
      junk: flags.has('$junk') || role === 'junk',
      attachments: meta.attachments,
      keywords: meta.flags.filter((f) => !f.startsWith('\\')),
      threadSize: thread.length,
      threadUnread: thread.filter((t) => !t.meta.flags.includes('\\Seen')).length,
      threadId: thread.length > 1 ? messageId({ accountId: thread[thread.length - 1].session.id, folder: thread[thread.length - 1].index.path, uid: thread[thread.length - 1].meta.uid }) : id,
      threadIds: thread.length > 1 ? thread.map((t) => messageId({ accountId: t.session.id, folder: t.index.path, uid: t.meta.uid })) : undefined,
      spamScore: meta.spamScore,
      priority: meta.priority,
      known: meta.from[0] ? this.host.contacts.isKnown(meta.from[0].address) : false,
      role,
    };
  }

  /** The list lines of single messages (the members of a conversation, for example). Messages that are gone are left out. */
  async rows(refs: MessageRef[]): Promise<MessageRow[]> {
    const out: MessageRow[] = [];
    for (const ref of refs.slice(0, 500)) {
      try {
        const located = await this.locate(ref);
        const entry: ListEntry = { ...located, role: located.session.roleOf(ref.folder) };
        out.push(this.toRow(entry, [entry]));
      } catch {
        /* no longer there */
      }
    }
    return out;
  }

  /** Who wrote messages, to whom and about what: from this the filter assistant suggests a rule. */
  async facts(refs: MessageRef[]): Promise<MessageFacts[]> {
    const out: MessageFacts[] = [];
    for (const ref of refs.slice(0, 200)) {
      try {
        const { session, meta } = await this.locate(ref);
        const list = /<([^<>]+)>/.exec(meta.listId);
        out.push({
          accountId: ref.accountId,
          folder: ref.folder,
          role: session.roleOf(ref.folder),
          from: meta.from[0]?.address ?? '',
          name: meta.from[0]?.name ?? '',
          to: [...meta.to, ...meta.cc].map((a) => a.address).filter(Boolean).slice(0, 50),
          subject: meta.subject,
          listId: (list ? list[1] : meta.listId).trim(),
        });
      } catch {
        /* no longer there */
      }
    }
    return out;
  }

  /** Lets the server search where the local copy cannot (message text that was never downloaded, header lines). */
  async searchServer(request: ListRequest): Promise<{ found: number; error: string }> {
    const query = parseQuery(request.query);
    if (query.empty) return { found: 0, error: '' };
    const tags = this.host.vault.data.tags;
    const imapQuery = toImapSearch(query, (name) => tags.find((t) => t.name.toLowerCase() === name.toLowerCase())?.keyword ?? name);
    const sources = await this.gather(request, query);
    const hits = new Set<string>();
    const errors: string[] = [];
    for (const { session, index } of sources) {
      try {
        for (const uid of await session.search(index.path, imapQuery)) hits.add(messageId({ accountId: session.id, folder: index.path, uid }));
      } catch (err) {
        errors.push(`${session.current.name}: ${errorMessage(err)}`);
        break;
      }
    }
    this.serverHits.set(request.query, hits);
    if (this.serverHits.size > 20) this.serverHits.delete(this.serverHits.keys().next().value as string);
    return { found: hits.size, error: errors[0] ?? '' };
  }

  needsServerSearch(queryText: string): boolean {
    return needsServer(parseQuery(queryText));
  }

  /* ------------------------------------------------------------ */
  /* One message                                                    */
  /* ------------------------------------------------------------ */

  async locate(ref: MessageRef): Promise<Located> {
    const session = this.session(ref.accountId);
    const index = await session.index(ref.folder);
    const meta = index.get(ref.uid);
    if (!meta) throw new AppError('This message is no longer in the folder.', 'GONE');
    return { session, index, meta };
  }

  /** The parsed message; the last few are kept in memory because opening is followed by replying, saving attachments and so on. */
  async load(ref: MessageRef): Promise<OpenMessage> {
    const id = messageId(ref);
    const hit = this.parsedCache.get(id);
    if (hit) return hit;
    const source = await this.session(ref.accountId).source(ref.folder, ref.uid);
    let parsed: ParsedMessage;
    try {
      parsed = await parseMessage(source);
    } catch (error) {
      // A message the parser refuses is still a message in the folder: it can be looked at as source, moved and deleted.
      parsed = unreadableMessage(source, error instanceof Error ? error.message : String(error));
    }
    const entry: OpenMessage = { ref, parsed, source };
    this.parsedCache.set(id, entry);
    if (this.parsedCache.size > 8) this.parsedCache.delete(this.parsedCache.keys().next().value as string);
    return entry;
  }

  private attachmentsOf(parsed: ParsedMessage): AttachmentInfo[] {
    // Only a picture the sandbox shows in the text is "inline"; everything else is a file the reader can save.
    const inline = shownInline(parsed);
    return parsed.attachments.map((a, id) => ({ id, filename: a.filename, mimeType: a.mimeType, size: a.content.length, inline: inline[id], contentId: a.contentId, risky: isRiskyFile(a.filename) }));
  }

  /** Prepares a message for the sandboxed frame and returns what the interface shows around it. */
  async open(ref: MessageRef, options: OpenOptions): Promise<MessageView> {
    const { session, meta } = await this.locate(ref);
    const { parsed, source } = await this.load(ref);
    const settings = this.host.settings();
    const role = session.roleOf(ref.folder);
    const sender = meta.from[0]?.address ?? parsed.from[0]?.address ?? '';
    const hasHtml = parsed.html.trim() !== '';
    const hasText = parsed.text.trim() !== '';
    const mode = options.mode ?? (hasHtml && !(settings.reading.preferPlainText && hasText) ? 'html' : 'text');

    // Remote pictures: never in junk unless asked for this once; otherwise the setting, then the decision for this sender.
    const policy = settings.privacy.remoteImages;
    let loadImages = false;
    if (policy !== 'never') {
      if (options.loadImages) loadImages = true;
      else if (role !== 'junk') loadImages = policy === 'always' || this.host.vault.imageDecision(sender) === true;
    }

    const inline: ViewResource[] = [];
    const remote: string[] = [];
    const viewToken = Viewer.newToken();

    let body = '';
    let css = '';
    let links: MessageView['links'] = [];
    let remoteImages = 0;
    let trackersBlocked = 0;
    let removed = { scripts: 0, forms: 0, embeds: 0, styles: 0 };
    const attachmentInfos = this.attachmentsOf(parsed);

    if (mode === 'html' && hasHtml) {
      const byCid = new Map(parsed.attachments.filter((a) => a.contentId).map((a) => [a.contentId.toLowerCase(), a]));
      const result = sanitizeHtml(parsed.html, {
        cidUrl: (cid) => {
          const key = cid.replace(/^<|>$/g, '').toLowerCase();
          let attachment = byCid.get(key);
          if (!attachment && key.includes('%')) {
            // "cid:" addresses may be written percent-encoded (RFC 2392): "logo%40example.org".
            try {
              attachment = byCid.get(decodeURIComponent(key));
            } catch {
              /* not an encoded id */
            }
          }
          if (!attachment || !attachment.mimeType.startsWith('image/') || !canPreview(attachment.mimeType)) return null;
          inline.push({ mimeType: attachment.mimeType, content: attachment.content });
          return Viewer.pathFor('cid', viewToken, inline.length - 1);
        },
        remoteImage: (url) => {
          if (!loadImages) return null;
          let at = remote.indexOf(url);
          if (at < 0) {
            if (remote.length >= 400) return null;
            remote.push(url);
            at = remote.length - 1;
          }
          return Viewer.pathFor('img', viewToken, at);
        },
        blockTrackers: settings.privacy.blockTrackers,
        collapseQuotes: options.collapseQuotes,
      });
      ({ links, remoteImages, trackersBlocked, removed } = result);
      body = result.html;
      css = result.css;
    } else if (mode === 'source') {
      const cut = source.length > 2_000_000;
      body = `<div class="mf-source">${escapeHtml(source.subarray(0, 2_000_000).toString('utf8'))}${cut ? '\n\n… (shortened, save the source to see all of it)' : ''}</div>`;
    } else {
      const text = hasText ? parsed.text : htmlToText(parsed.html);
      const result = textToHtml(text, options.collapseQuotes);
      body = result.html;
      links = result.links;
    }

    const previews = new Map<number, ViewResource>();
    parsed.attachments.forEach((a, id) => {
      if (canPreview(a.mimeType) && a.content.length <= 30 * 1024 * 1024) previews.set(id, { mimeType: a.mimeType, content: a.content, filename: a.filename });
    });
    this.host.viewer.create({ token: viewToken, body, css, theme: options.theme, plain: mode !== 'html' || !hasHtml, darkReader: options.darkReader, textSize: options.textSize, monospace: options.monospace, inline, attachments: previews, remote });
    this.viewTokens.set(viewToken, ref);

    // A message the user opens and keeps is an example of good mail for the learning filter.
    const filterSettings = this.host.vault.data.filterSettings;
    if (filterSettings.learning && role !== 'junk' && role !== 'trash' && role !== 'drafts' && role !== 'sent' && !meta.flags.some((f) => f.toLowerCase() === '$junk')) {
      const key = meta.messageId || messageId(ref);
      if (this.host.learning.learnedAs(key) === undefined) this.host.learning.train(key, this.tokensOf(meta, parsed), false);
    }

    const receipt = settings.privacy.readReceipts === 'ask' ? (parseAddressList(headerValue(parsed.headers, 'disposition-notification-to'))[0]?.address ?? '') : '';
    return {
      ref,
      id: messageId(ref),
      meta,
      url: this.host.viewer.urlOf(viewToken),
      token: viewToken,
      mode: mode === 'html' && !hasHtml ? 'text' : mode,
      hasHtml,
      hasText,
      attachments: attachmentInfos,
      remoteImages,
      imagesLoaded: loadImages && remote.length > 0,
      trackersBlocked,
      removed,
      links: links.slice(0, 500),
      listUnsubscribe: parseListUnsubscribe(parsed.headers),
      senderKnown: sender ? this.host.contacts.isKnown(sender) : false,
      nameSpoof: isNameSpoof(meta.from[0]),
      receiptTo: receipt && !meta.flags.some((f) => f.toLowerCase() === '$mdnsent') ? receipt : '',
      role,
      folderName: session.folder(ref.folder)?.name ?? ref.folder,
      accountName: session.current.name,
    };
  }

  closeView(token: string): void {
    this.host.viewer.close(token);
    this.viewTokens.delete(token);
  }

  /** The message a sandbox token belongs to (links clicked in the frame are reported with it). */
  refOfView(token: string): MessageRef | undefined {
    return this.viewTokens.get(token);
  }

  private tokensOf(meta: MessageMeta, parsed: ParsedMessage): string[] {
    const text = parsed.text || htmlToText(parsed.html);
    const hosts = [...(parsed.html + ' ' + parsed.text).matchAll(/https?:\/\/([a-z0-9.-]+)/gi)].map((m) => m[1]).slice(0, 60);
    return tokenize(meta, text, [...new Set(hosts)]);
  }

  async analyse(ref: MessageRef): Promise<MessageAnalysis> {
    const { parsed, source } = await this.load(ref);
    const limit = 512 * 1024;
    const auth: MessageAnalysis['auth'] = [];
    for (const line of headerValues(parsed.headers, 'authentication-results')) {
      for (const part of line.split(';').slice(1)) {
        const match = /^\s*([a-z0-9-]+)\s*=\s*([a-z]+)\s*(.*)$/is.exec(part);
        if (match) auth.push({ method: match[1].toLowerCase(), result: match[2].toLowerCase(), detail: match[3].trim() });
      }
    }
    const spf = headerValue(parsed.headers, 'received-spf');
    if (spf && !auth.some((a) => a.method === 'spf')) auth.push({ method: 'spf', result: spf.split(/\s+/)[0].toLowerCase(), detail: spf.slice(spf.indexOf(' ') + 1) });
    let filterTrace: FilterTrace | null = null;
    try {
      filterTrace = (await this.evaluate(ref, null)).trace;
    } catch {
      /* the analysis is still useful without it */
    }
    return {
      headers: parsed.headers,
      structure: mimeTree(source),
      hops: parseReceived(parsed.headers),
      auth,
      source: source.subarray(0, limit).toString('utf8'),
      sourceTruncated: source.length > limit,
      size: source.length,
      filterTrace,
    };
  }

  /* ------------------------------------------------------------ */
  /* Actions                                                        */
  /* ------------------------------------------------------------ */

  private group(refs: MessageRef[]): { session: AccountSession; folder: string; uids: number[] }[] {
    const groups = new Map<string, { session: AccountSession; folder: string; uids: number[] }>();
    for (const ref of refs) {
      const key = `${ref.accountId}${SEP}${ref.folder}`;
      let group = groups.get(key);
      if (!group) groups.set(key, (group = { session: this.session(ref.accountId), folder: ref.folder, uids: [] }));
      if (!group.uids.includes(ref.uid)) group.uids.push(ref.uid);
    }
    return [...groups.values()];
  }

  async setFlags(refs: MessageRef[], change: { seen?: boolean; flagged?: boolean; answered?: boolean; junk?: boolean; addKeywords?: string[]; removeKeywords?: string[] }): Promise<void> {
    const add: string[] = [...(change.addKeywords ?? [])];
    const remove: string[] = [...(change.removeKeywords ?? [])];
    const set = (flag: string, value: boolean | undefined): void => {
      if (value === true) add.push(flag);
      else if (value === false) remove.push(flag);
    };
    set('\\Seen', change.seen);
    set('\\Flagged', change.flagged);
    set('\\Answered', change.answered);
    if (change.junk === true) {
      add.push('$Junk');
      remove.push('$NotJunk');
    } else if (change.junk === false) {
      add.push('$NotJunk');
      remove.push('$Junk');
    }
    for (const keyword of [...add, ...remove]) if (!/^[\\$]?[A-Za-z0-9_.$-]+$/.test(keyword)) throw new AppError(`"${keyword}" cannot be used as a keyword.`, 'BAD_REQUEST');
    await Promise.all(this.group(refs).map((g) => g.session.setFlags(g.folder, g.uids, add, remove)));
  }

  /** Renames a folder or moves it in the tree; filter rules and chosen special folders that name it follow. */
  async renameFolder(accountId: string, path: string, newPath: string): Promise<string> {
    const session = this.session(accountId);
    const delimiter = session.folder(path)?.delimiter || '/';
    const now = await session.renameFolder(path, newPath);
    // A rule for several accounts names the folder of each of them: it only follows when no other account has such a folder.
    const shared = [...this.sessions.values()].filter((s) => s !== session && s.folder(path)).map((s) => s.id);
    await this.host.vault.folderRenamed(accountId, shared, (p) => renamedPath(p, path, now, delimiter));
    return now;
  }

  /** Moves messages into a folder – of their own account, or of the account that is named – or into the folder with a role. */
  async move(refs: MessageRef[], target: { folder: string; accountId?: string } | { role: SpecialRole }, operationId?: string): Promise<void> {
    const groups = this.group(refs);
    if (!('folder' in target)) {
      for (const g of groups) await g.session.move(g.folder, g.uids, target.role === 'inbox' ? (g.session.roleFolder('inbox') ?? 'INBOX') : await g.session.ensureRoleFolder(target.role));
      return;
    }
    const to = target.accountId ? this.session(target.accountId) : null;
    if (!to && new Set(groups.map((g) => g.session.id)).size > 1) throw new AppError('Messages of several accounts cannot be moved into one folder without saying in which account it is.', 'BAD_REQUEST');
    for (const g of groups) if (!to || g.session === to) await g.session.move(g.folder, g.uids, target.folder);
    if (to) await this.transfer(groups.filter((g) => g.session !== to), to, target.folder, true, operationId);
  }

  async copy(refs: MessageRef[], folder: string, accountId?: string, operationId?: string): Promise<void> {
    const groups = this.group(refs);
    const to = accountId ? this.session(accountId) : null;
    for (const g of groups) if (!to || g.session === to) await g.session.copy(g.folder, g.uids, folder);
    if (to) await this.transfer(groups.filter((g) => g.session !== to), to, folder, false, operationId);
  }

  /**
   * Brings messages into a folder of another account. No server can do that by itself, so every message is fetched,
   * stored at the other server with its flags and its date, and – when moving – removed from where it was only after
   * the other server has confirmed it. Whatever goes wrong on the way, no message is lost: at worst it is in both places.
   */
  private async transfer(groups: { session: AccountSession; folder: string; uids: number[] }[], to: AccountSession, destination: string, move: boolean, operationId?: string): Promise<void> {
    const total = groups.reduce((n, g) => n + g.uids.length, 0);
    if (!total) return;
    const opId = operationId ?? `transfer-${Date.now()}`;
    const label = `${move ? 'Moving' : 'Copying'} to ${to.current.name || to.current.email}`;
    let done = 0;
    try {
      for (const g of groups) {
        const index = await g.session.index(g.folder);
        let stored: number[] = [];
        const release = async (): Promise<void> => {
          const uids = stored;
          stored = [];
          if (!move || !uids.length) return;
          await g.session.remove(g.folder, uids).catch((err) => {
            throw new AppError(`${uids.length === 1 ? 'The message is' : `${uids.length} messages are`} now in both accounts: ${uids.length === 1 ? 'it' : 'they'} could not be removed from ${g.session.current.name || g.session.current.email}. ${errorMessage(err)}`, 'PARTIAL');
          });
        };
        try {
          // Oldest first, so that the numbers at the new place follow the order of arrival.
          for (const uid of [...g.uids].sort((a, b) => a - b)) {
            const meta = index.get(uid);
            if (meta) {
              await to.adopt(destination, await g.session.source(g.folder, uid, false), meta);
              stored.push(uid);
            }
            done++;
            this.host.emit({ type: 'operation', opId, label, done, total, finished: false });
            if (stored.length >= 20) await release();
          }
        } catch (err) {
          await release();
          if (done && total > 1) throw new AppError(`${done} of ${total} messages were ${move ? 'moved' : 'copied'}, then it stopped: ${errorMessage(err)}`, 'PARTIAL');
          throw err;
        }
        await release();
      }
    } finally {
      this.host.emit({ type: 'operation', opId, label, done, total, finished: true });
    }
  }

  /** Moves to the trash – or removes for good when asked to, when already in trash or junk, or when the account is set up that way. */
  async delete(refs: MessageRef[], permanent: boolean): Promise<void> {
    for (const g of this.group(refs)) {
      const role = g.session.roleOf(g.folder);
      if (permanent || role === 'trash' || role === 'junk' || g.session.current.deleteMode === 'permanent') await g.session.remove(g.folder, g.uids);
      else await g.session.move(g.folder, g.uids, await g.session.ensureRoleFolder('trash'));
    }
  }

  /** "This is junk" / "this is not junk": teaches the learning filter, marks the messages and files them. */
  async junk(refs: MessageRef[], junk: boolean): Promise<void> {
    const learning = this.host.vault.data.filterSettings.learning;
    for (const g of this.group(refs)) {
      const index = await g.session.index(g.folder);
      if (learning) {
        for (const uid of g.uids.slice(0, 200)) {
          const meta = index.get(uid);
          if (!meta) continue;
          const key = meta.messageId || messageId({ accountId: g.session.id, folder: g.folder, uid });
          try {
            const tokens = meta.cached ? this.tokensOf(meta, (await this.load({ accountId: g.session.id, folder: g.folder, uid })).parsed) : tokenize(meta, meta.preview);
            this.host.learning.train(key, tokens, junk);
          } catch {
            this.host.learning.train(key, tokenize(meta, meta.preview), junk);
          }
        }
      }
      await g.session.setFlags(g.folder, g.uids, junk ? ['$Junk'] : ['$NotJunk'], junk ? ['$NotJunk'] : ['$Junk']);
      const role = g.session.roleOf(g.folder);
      if (junk && role !== 'junk') await g.session.move(g.folder, g.uids, await g.session.ensureRoleFolder('junk'));
      else if (!junk && role === 'junk') await g.session.move(g.folder, g.uids, g.session.roleFolder('inbox') ?? 'INBOX');
    }
  }

  /* ---- attachments and files ---- */

  async saveAttachment(ref: MessageRef, attachmentId: number): Promise<string | null> {
    const { parsed } = await this.load(ref);
    const attachment = parsed.attachments[attachmentId];
    if (!attachment) throw new AppError('This attachment does not exist.', 'NOT_FOUND');
    const target = await this.host.shell.saveDialog({ title: 'Save attachment', defaultPath: attachment.filename });
    if (!target) return null;
    await fs.writeFile(target, attachment.content);
    return target;
  }

  async saveAllAttachments(ref: MessageRef): Promise<number> {
    const { parsed } = await this.load(ref);
    // Exactly the files the reader lists: everything but the pictures the message shows inside its text.
    const listed = this.attachmentsOf(parsed);
    const files = parsed.attachments.filter((_a, id) => !listed[id].inline);
    if (!files.length) return 0;
    const dir = await this.host.shell.pickFolder('Save all attachments to…');
    if (!dir) return 0;
    let count = 0;
    for (const attachment of files) {
      // Existing files are never overwritten: "name (2).ext".
      const ext = path.extname(attachment.filename);
      const base = attachment.filename.slice(0, attachment.filename.length - ext.length);
      for (let n = 1; n < 500; n++) {
        const target = path.join(dir, n === 1 ? attachment.filename : `${base} (${n})${ext}`);
        try {
          await fs.writeFile(target, attachment.content, { flag: 'wx' });
          count++;
          break;
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
        }
      }
    }
    return count;
  }

  /** Hands an attachment to the program Windows uses for it. Files that can run code are never opened this way. */
  async openAttachment(ref: MessageRef, attachmentId: number): Promise<void> {
    const { parsed } = await this.load(ref);
    const attachment = parsed.attachments[attachmentId];
    if (!attachment) throw new AppError('This attachment does not exist.', 'NOT_FOUND');
    if (isRiskyFile(attachment.filename)) throw new AppError(`"${attachment.filename}" is a kind of file that can run code. Mailfish does not open it directly. Save it first if you are sure about it.`, 'RISKY');
    const dir = await this.host.shell.tempDir();
    const target = path.join(dir, `${Date.now().toString(36)}-${safeFileName(attachment.filename)}`);
    await fs.writeFile(target, attachment.content, { flag: 'wx' });
    await this.host.shell.openPath(target);
  }

  async saveSource(ref: MessageRef): Promise<string | null> {
    const { parsed, source } = await this.load(ref);
    const target = await this.host.shell.saveDialog({ title: 'Save message', defaultPath: `${safeFileName(parsed.subject || 'message').slice(0, 80)}.eml`, filters: [{ name: 'E-mail message', extensions: ['eml'] }] });
    if (!target) return null;
    await fs.writeFile(target, source);
    return target;
  }

  async print(ref: MessageRef, options: OpenOptions): Promise<void> {
    const view = await this.open(ref, { ...options, darkReader: false, collapseQuotes: false, theme: { dark: false, bg: '#ffffff', text: '#000000', muted: '#555555', accent: '#0b6bcb', border: '#cccccc' } });
    try {
      await this.host.shell.print(view.url);
    } finally {
      this.closeView(view.token);
    }
  }

  /* ------------------------------------------------------------ */
  /* Filters                                                        */
  /* ------------------------------------------------------------ */

  private filterContext(): FilterContext {
    const data = this.host.vault.data;
    return { lists: data.lists, settings: data.filterSettings, tagName: (keyword) => data.tags.find((t) => t.keyword.toLowerCase() === keyword.toLowerCase())?.name ?? keyword };
  }

  private async filterInput(session: AccountSession, folder: string, meta: MessageMeta, withContent: boolean): Promise<FilterInput> {
    const input: FilterInput = { accountId: session.id, meta, senderKnown: meta.from[0] ? this.host.contacts.isKnown(meta.from[0].address) : false, learned: -1, now: Date.now() };
    if (withContent && meta.size <= 8 * 1024 * 1024) {
      try {
        const { parsed } = await this.load({ accountId: session.id, folder, uid: meta.uid });
        const clean = parsed.html ? sanitizeHtml(parsed.html, { cidUrl: () => null, remoteImage: () => null, blockTrackers: false, collapseQuotes: false }) : null;
        const text = parsed.text || clean?.text || '';
        input.content = {
          headers: parsed.headers.length ? parsed.headers : parseHeaderBlock(''),
          text,
          links: clean?.links ?? textToHtml(parsed.text, false).links,
          remoteImages: clean?.remoteImages ?? 0,
          // The rules see the same files as the reader's list: a part cannot hide from them behind a Content-ID.
          attachments: fileAttachments(parsed).map((a) => ({ filename: a.filename, mimeType: a.mimeType })),
        };
        if (this.host.vault.data.filterSettings.learning) input.learned = this.host.learning.probability(this.tokensOf(meta, parsed));
      } catch {
        /* judged by what the list knows */
      }
    }
    return input;
  }

  /** What the rules (all of them, or a single one being edited) would do with a message. Nothing is changed. */
  async evaluate(ref: MessageRef, rule: FilterRule | null): Promise<FilterOutcome> {
    const { session, meta } = await this.locate(ref);
    const input = await this.filterInput(session, ref.folder, meta, true);
    return evaluateRules(rule ? [{ ...rule, enabled: true }] : this.host.vault.data.filters, input, this.filterContext());
  }

  private async applyOutcome(session: AccountSession, folder: string, meta: MessageMeta, outcome: FilterOutcome): Promise<{ moved: boolean }> {
    const add: string[] = [];
    let destination: string | null = null;
    let remove = false;
    for (const action of outcome.actions as FilterAction[]) {
      switch (action.type) {
        case 'markRead':
          add.push('\\Seen');
          break;
        case 'flag':
          add.push('\\Flagged');
          break;
        case 'tag':
          if (/^[\\$]?[A-Za-z0-9_.$-]+$/.test(action.keyword)) add.push(action.keyword);
          break;
        case 'copy':
          await session.copy(folder, [meta.uid], session.findFolder(action.folder));
          break;
        case 'move':
          destination = session.findFolder(action.folder);
          break;
        case 'archive':
          destination = await session.ensureRoleFolder('archive');
          break;
        case 'trash':
          destination = await session.ensureRoleFolder('trash');
          break;
        case 'junk':
          add.push('$Junk');
          destination = await session.ensureRoleFolder('junk');
          break;
        case 'delete':
          remove = true;
          break;
        default:
          break;
      }
    }
    const missing = [...new Set(add)].filter((flag) => !meta.flags.includes(flag));
    if (missing.length) await session.setFlags(folder, [meta.uid], missing, []);
    if (remove) {
      await session.remove(folder, [meta.uid]);
      return { moved: true };
    }
    if (destination && destination !== folder) {
      await session.move(folder, [meta.uid], destination);
      return { moved: true };
    }
    return { moved: false };
  }

  /** New mail arrived: run the rules, then tell the interface about what stayed in the inbox. */
  private async arrived(session: AccountSession, folder: string, metas: MessageMeta[]): Promise<void> {
    const role = session.roleOf(folder);
    const data = this.host.vault.data;
    const announce: MessageMeta[] = [];
    if (role === 'inbox' && data.filterSettings.enabled && data.filters.some((r) => r.enabled)) {
      const withContent = rulesNeedContent(data.filters) || data.filterSettings.learning;
      const context = this.filterContext();
      const index = await session.index(folder);
      const counts = new Map<string, number>();
      for (const meta of metas) {
        try {
          const input = await this.filterInput(session, folder, meta, withContent);
          const outcome = evaluateRules(data.filters, input, context);
          meta.spamScore = outcome.score;
          meta.spamReasons = spamReasons(outcome.trace);
          index.touch(meta.uid);
          for (const id of outcome.matchedRuleIds) counts.set(id, (counts.get(id) ?? 0) + 1);
          const { moved } = await this.applyOutcome(session, folder, meta, outcome);
          if (!moved && !outcome.silent && !meta.flags.includes('\\Seen')) announce.push(meta);
        } catch {
          announce.push(meta);
        }
      }
      if (counts.size) await this.host.vault.noteFilterMatches(counts).catch(() => undefined);
    } else if (role !== 'junk' && role !== 'trash' && role !== 'sent' && role !== 'drafts') {
      announce.push(...metas.filter((m) => !m.flags.includes('\\Seen')));
    }
    if (!announce.length) return;
    const newest = announce.reduce((a, b) => ((b.date || b.received) > (a.date || a.received) ? b : a));
    this.host.emit({ type: 'new-mail', accountId: session.id, folder, count: announce.length, from: newest.from[0]?.name || newest.from[0]?.address || '', subject: newest.subject });
  }

  /** Runs rules over a whole folder, on request. */
  async runFilters(accountId: string, folder: string, ruleIds: string[] | null, operationId?: string): Promise<FilterRunResult> {
    const session = this.session(accountId);
    const index = await session.index(folder);
    const data = this.host.vault.data;
    const rules = data.filters.filter((r) => r.enabled && (!ruleIds || ruleIds.includes(r.id)));
    const result: FilterRunResult = { examined: 0, matched: 0, moved: 0, junk: 0, errors: [] };
    if (!rules.length) return result;
    const withContent = rulesNeedContent(rules);
    const context = this.filterContext();
    const metas = [...index.messages.values()].sort((a, b) => b.uid - a.uid);
    const opId = operationId ?? `filters-${Date.now()}`;
    const counts = new Map<string, number>();
    for (const meta of metas) {
      try {
        const input = await this.filterInput(session, folder, meta, withContent);
        const outcome = evaluateRules(rules, input, context);
        result.examined++;
        if (outcome.matchedRuleIds.length) result.matched++;
        if (outcome.junk) result.junk++;
        for (const id of outcome.matchedRuleIds) counts.set(id, (counts.get(id) ?? 0) + 1);
        // Without the junk decision of the complete rule set, a partial run only applies explicit actions.
        const effective = ruleIds ? { ...outcome, actions: outcome.actions.filter((a) => a.type !== 'junk' || outcome.trace.outcome[0]?.startsWith('Junk: a rule')) } : outcome;
        if (!ruleIds) {
          meta.spamScore = outcome.score;
          meta.spamReasons = spamReasons(outcome.trace);
          index.touch(meta.uid);
        }
        if ((await this.applyOutcome(session, folder, meta, effective)).moved) result.moved++;
      } catch (err) {
        if (result.errors.length < 5) result.errors.push(errorMessage(err));
      }
      if (result.examined % 10 === 0) this.host.emit({ type: 'operation', opId, label: 'Running filters', done: result.examined, total: metas.length, finished: false });
    }
    this.host.emit({ type: 'operation', opId, label: 'Running filters', done: metas.length, total: metas.length, finished: true });
    if (counts.size) await this.host.vault.noteFilterMatches(counts).catch(() => undefined);
    return result;
  }

  /* ------------------------------------------------------------ */
  /* Storage                                                        */
  /* ------------------------------------------------------------ */

  async cacheStats(): Promise<CacheStats> {
    const disk = await this.host.store.stats();
    let messages = 0;
    let bodies = 0;
    let folders = 0;
    for (const session of this.sessions.values()) {
      for (const index of await session.allIndexes()) {
        folders++;
        messages += index.messages.size;
        bodies += index.stats.cached;
      }
    }
    return { ...disk, messages, bodies, folders };
  }

  /** Deletes the local copies of mail (of one account or of all) and fetches the lists again. */
  async clearCache(accountId: string | null): Promise<void> {
    const sessions = accountId ? [this.session(accountId)] : [...this.sessions.values()];
    this.lists.length = 0;
    this.parsedCache.clear();
    for (const session of sessions) {
      await session.stop();
      await session.clearLocal();
      await session.start();
    }
  }
}
