/*
 * Mailfish – writing and sending: creates drafts (new, reply, forward), keeps their attachments,
 * remembers open drafts in the encrypted store, builds the message, and runs the outbox with its
 * "undo send" delay.
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import dns from 'node:dns';
import { promises as fs } from 'node:fs';
import https from 'node:https';
import type net from 'node:net';
import path from 'node:path';
import type { Account, ComposeAttachment, ComposeDraft, ComposeMode, Identity, MailAddress, MainEvent, MessageRef, OutboxItem, Settings } from '../../shared/types';
import type { ContactsService } from '../contacts/service';
import type { TraceLog } from '../dev/trace';
import type { Store } from '../store/store';
import { AppError, errorMessage, newId } from '../util';
import { EMAIL_PATTERN, type Vault } from '../vault/vault';
import type { MailManager } from './manager';
import { buildMessage, buildReadReceipt, escapeHtml, formatAddress, formatAddressList, headerValue, htmlToText, parseAddressList, parseListUnsubscribe, safeFileName, type BuiltMessage, type OutgoingAttachment, type ParsedAttachment, type ParsedMessage } from './mime';
import { sanitizeComposeHtml, sanitizeHtml } from './sanitize';
import { SmtpError, submitMessage, type SmtpOptions } from './smtp';
import { plainAllowed, plainRefused } from './session';
import { CertificateError, type TlsPolicy } from './tls';
import { VIEW_SCHEME, Viewer, isPrivateAddress, type DraftResource, type ViewResource, type ViewTheme } from './viewer';

const AREA = 'outbox';
const MAX_DRAFT_BYTES = 150 * 1024 * 1024;
const QUOTE_STYLE = 'margin: 0 0 0 0.8ex; border-left: 2px solid #b5b5b5; padding-left: 1ex';

const MIME_TYPES: Record<string, string> = {
  txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', html: 'text/html', htm: 'text/html', xml: 'application/xml', json: 'application/json', pdf: 'application/pdf', zip: 'application/zip', '7z': 'application/x-7z-compressed',
  gz: 'application/gzip', tar: 'application/x-tar', rar: 'application/vnd.rar', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml', ico: 'image/x-icon',
  tif: 'image/tiff', tiff: 'image/tiff', heic: 'image/heic', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4', flac: 'audio/flac', mp4: 'video/mp4', mov: 'video/quicktime', mkv: 'video/x-matroska', webm: 'video/webm',
  avi: 'video/x-msvideo', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', odt: 'application/vnd.oasis.opendocument.text', ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odp: 'application/vnd.oasis.opendocument.presentation', rtf: 'application/rtf', eml: 'message/rfc822', ics: 'text/calendar', vcf: 'text/vcard', asc: 'application/pgp-keys', sig: 'application/pgp-signature', epub: 'application/epub+zip',
};

export function mimeTypeOf(filename: string): string {
  return MIME_TYPES[filename.toLowerCase().split('.').pop() ?? ''] ?? 'application/octet-stream';
}

interface Stashed {
  info: ComposeAttachment;
  content: Buffer;
  /** Taken from a received message: sent along, but never shown inside the editor. */
  foreign: boolean;
}

interface DraftEntry {
  /** The latest state the editor reported; null until it reports one. */
  draft: ComposeDraft | null;
  attachments: Map<string, Stashed>;
  draftRef: MessageRef | null;
  saving: Promise<unknown>;
}

interface OutboxEntry {
  item: OutboxItem;
  draft: ComposeDraft;
  raw: Buffer;
  rawWithBcc: Buffer;
  envelope: { from: string; to: string[] };
  messageId: string;
  recipients: MailAddress[];
  timer: NodeJS.Timeout | null;
}

interface StoredState {
  drafts: { draft: ComposeDraft; draftRef: MessageRef | null; attachments: (ComposeAttachment & { foreign: boolean })[] }[];
  outbox: { item: OutboxItem; draft: ComposeDraft; envelope: { from: string; to: string[] }; messageId: string; recipients: MailAddress[] }[];
}

export interface ComposeHost {
  store: Store;
  vault: Vault;
  settings(): Settings;
  trace: TraceLog;
  policy: TlsPolicy;
  mail: MailManager;
  contacts: ContactsService;
  viewer: Viewer;
  appVersion: string;
  /** Regional format for the "On … wrote:" line. */
  locale(): string;
  emit(event: MainEvent): void;
  askPassword(account: Account, service: 'imap' | 'smtp', error: string): Promise<string | null>;
  askTrust(error: CertificateError, service: string): Promise<boolean>;
}

/** "mailto:a@b.org?subject=Hi&body=Text" → its parts. */
export function parseMailto(url: string): { to: string; cc: string; bcc: string; subject: string; body: string } | null {
  if (!/^mailto:/i.test(url)) return null;
  const rest = url.slice(7);
  const question = rest.indexOf('?');
  const decode = (text: string): string => {
    try {
      return decodeURIComponent(text);
    } catch {
      return text;
    }
  };
  const out = { to: decode(question < 0 ? rest : rest.slice(0, question)), cc: '', bcc: '', subject: '', body: '' };
  if (question >= 0) {
    for (const pair of rest.slice(question + 1).split('&')) {
      const eq = pair.indexOf('=');
      const key = decode(eq < 0 ? pair : pair.slice(0, eq)).toLowerCase();
      const value = decode(eq < 0 ? '' : pair.slice(eq + 1));
      if (key === 'to') out.to = out.to ? `${out.to}, ${value}` : value;
      else if (key === 'cc' || key === 'bcc' || key === 'subject' || key === 'body') out[key] = value;
    }
  }
  return out;
}

function textParagraphs(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => `<div>${escapeHtml(line) || '<br>'}</div>`)
    .join('');
}

function quoteText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .trimEnd()
    .split('\n')
    .map((line) => (line.startsWith('>') ? `>${line}` : `> ${line}`))
    .join('\n');
}

export class Composer {
  private readonly drafts = new Map<string, DraftEntry>();
  private readonly outbox = new Map<string, OutboxEntry>();
  private stateTimer: NodeJS.Timeout | null = null;
  private loaded = false;

  constructor(private readonly host: ComposeHost) {
    host.viewer.setDraftResources((draftId, attachmentId): DraftResource | null => {
      const stashed = this.drafts.get(draftId)?.attachments.get(attachmentId);
      return stashed ? { mimeType: stashed.info.mimeType, content: stashed.content, foreign: stashed.foreign } : null;
    });
  }

  /* ------------------------------------------------------------ */
  /* Keeping state                                                  */
  /* ------------------------------------------------------------ */

  /** After unlocking: reads the drafts that were open and the messages still waiting to be sent. */
  async load(): Promise<void> {
    const state = await this.host.store.readJson<StoredState>(AREA, 'state');
    for (const stored of state?.drafts ?? []) {
      if (!stored?.draft?.id) continue;
      const attachments = new Map<string, Stashed>();
      for (const info of stored.attachments ?? []) {
        const content = await this.host.store.read(AREA, `att|${stored.draft.id}|${info.id}`).catch(() => null);
        if (!content) continue;
        const { foreign, ...rest } = info;
        attachments.set(info.id, { info: rest, content, foreign: Boolean(foreign) });
      }
      stored.draft.attachments = stored.draft.attachments.filter((a) => attachments.has(a.id));
      this.drafts.set(stored.draft.id, { draft: stored.draft, attachments, draftRef: stored.draftRef ?? null, saving: Promise.resolve() });
    }
    for (const stored of state?.outbox ?? []) {
      if (!stored?.item?.id) continue;
      const raw = await this.host.store.read(AREA, `raw|${stored.item.id}`).catch(() => null);
      if (!raw) continue;
      const rawWithBcc = (await this.host.store.read(AREA, `rawbcc|${stored.item.id}`).catch(() => null)) ?? raw;
      const item = { ...stored.item };
      if (item.state === 'sending') {
        // Nobody knows whether the server took it. Sending it twice would be worse than asking.
        item.state = 'failed';
        item.error = 'Mailfish was closed while this message was being sent. Look into the Sent folder of the recipient or your own before sending it again.';
      }
      const entry: OutboxEntry = { item, draft: stored.draft, raw, rawWithBcc, envelope: stored.envelope, messageId: stored.messageId, recipients: stored.recipients ?? [], timer: null };
      this.outbox.set(item.id, entry);
      if (item.state === 'waiting') this.schedule(entry);
    }
    this.loaded = true;
    this.publish();
  }

  /** Before locking: timers stop and nothing decrypted stays in memory. What is waiting stays in the store. */
  async unload(): Promise<void> {
    await this.persistState();
    for (const entry of this.outbox.values()) if (entry.timer) clearTimeout(entry.timer);
    if (this.stateTimer) clearTimeout(this.stateTimer);
    this.stateTimer = null;
    this.drafts.clear();
    this.outbox.clear();
    this.loaded = false;
  }

  private touch(): void {
    if (!this.loaded || this.stateTimer) return;
    this.stateTimer = setTimeout(() => {
      this.stateTimer = null;
      void this.persistState();
    }, 400);
  }

  private async persistState(): Promise<void> {
    if (!this.loaded || !this.host.store.isOpen) return;
    const state: StoredState = {
      drafts: [...this.drafts.values()]
        .filter((entry): entry is DraftEntry & { draft: ComposeDraft } => entry.draft !== null)
        .map((entry) => ({ draft: entry.draft, draftRef: entry.draftRef, attachments: [...entry.attachments.values()].map((s) => ({ ...s.info, foreign: s.foreign })) })),
      outbox: [...this.outbox.values()].map((entry) => ({ item: entry.item, draft: entry.draft, envelope: entry.envelope, messageId: entry.messageId, recipients: entry.recipients })),
    };
    await this.host.store.writeJson(AREA, 'state', state).catch(() => undefined);
  }

  /** Writes everything again (after the store got a new key). */
  async persistAll(): Promise<void> {
    for (const [draftId, entry] of this.drafts) for (const stashed of entry.attachments.values()) await this.host.store.write(AREA, `att|${draftId}|${stashed.info.id}`, stashed.content);
    for (const entry of this.outbox.values()) {
      await this.host.store.write(AREA, `raw|${entry.item.id}`, entry.raw);
      if (entry.rawWithBcc !== entry.raw) await this.host.store.write(AREA, `rawbcc|${entry.item.id}`, entry.rawWithBcc);
    }
    await this.persistState();
  }

  private publish(): void {
    this.host.emit({ type: 'outbox', items: this.outboxList() });
  }

  /* ------------------------------------------------------------ */
  /* Drafts                                                         */
  /* ------------------------------------------------------------ */

  private entry(draftId: string): DraftEntry {
    let entry = this.drafts.get(draftId);
    if (!entry) this.drafts.set(draftId, (entry = { draft: null, attachments: new Map(), draftRef: null, saving: Promise.resolve() }));
    return entry;
  }

  private stash(draftId: string, filename: string, mimeType: string, content: Buffer, inline: boolean, foreign: boolean, contentId = ''): ComposeAttachment {
    const entry = this.entry(draftId);
    let total = content.length;
    for (const existing of entry.attachments.values()) total += existing.content.length;
    if (total > MAX_DRAFT_BYTES) throw new AppError(`The attachments of one message may be ${MAX_DRAFT_BYTES / 1048576} MB in total. Mail servers accept far less; share large files with a link instead.`, 'TOO_LARGE');
    const id = newId();
    const name = safeFileName(filename, inline ? 'picture' : 'attachment');
    const info: ComposeAttachment = { id, filename: name, mimeType: mimeType || mimeTypeOf(name), size: content.length, inline, contentId: inline ? contentId.replace(/^<|>$/g, '') || `${id}@mailfish` : '' };
    entry.attachments.set(id, { info, content, foreign });
    if (this.host.store.isOpen) void this.host.store.write(AREA, `att|${draftId}|${id}`, content).catch(() => undefined);
    this.touch();
    return info;
  }

  private draftUrl(draftId: string, attachmentId: string): string {
    return `${VIEW_SCHEME}://draft/${draftId}/${attachmentId}`;
  }

  private identityFor(account: Account, addresses: MailAddress[]): Identity {
    const wanted = new Set(addresses.map((a) => a.address.toLowerCase()));
    return account.identities.find((i) => wanted.has(i.email.toLowerCase())) ?? account.identities.find((i) => i.id === account.defaultIdentityId) ?? account.identities[0];
  }

  private signatureOf(identity: Identity | undefined): string {
    if (!identity?.signatureId) return '';
    return this.host.vault.data.signatures.find((s) => s.id === identity.signatureId)?.html ?? '';
  }

  private date(timestamp: number): string {
    try {
      return new Intl.DateTimeFormat(this.host.locale() || undefined, { dateStyle: 'full', timeStyle: 'short' }).format(new Date(timestamp));
    } catch {
      return new Date(timestamp).toString();
    }
  }

  /** Creates the starting point for the editor. Nothing is stored on the server yet. */
  async create(mode: ComposeMode, ref: MessageRef | null, options: { accountId?: string; to?: string; subject?: string; body?: string; format?: 'html' | 'plain' }): Promise<ComposeDraft> {
    const settings = this.host.settings();
    const accounts = this.host.vault.data.accounts.filter((a) => a.enabled);
    const account = this.host.vault.findAccount(ref?.accountId ?? options.accountId ?? '') ?? accounts[0] ?? this.host.vault.data.accounts[0];
    if (!account) throw new AppError('Add a mail account first.', 'NO_ACCOUNT');
    const id = newId();
    this.entry(id);
    const mailto = options.to ? parseMailto(options.to.trim()) : null;
    const draft: ComposeDraft = {
      id,
      accountId: account.id,
      identityId: account.defaultIdentityId,
      to: parseAddressList(mailto ? mailto.to : (options.to ?? '')),
      cc: parseAddressList(mailto?.cc ?? ''),
      bcc: parseAddressList(mailto?.bcc ?? ''),
      replyTo: [],
      subject: mailto?.subject || options.subject || '',
      format: options.format ?? settings.compose.format,
      html: '',
      text: '',
      attachments: [],
      related: null,
      inReplyTo: '',
      references: [],
      draftRef: null,
      requestReceipt: false,
      priority: 'normal',
      extraHeaders: [],
    };
    const bodyText = mailto?.body || options.body || '';
    let original: ParsedMessage | null = null;
    let originalSource: Buffer | null = null;
    let originalDate = 0;
    let role: string | null = null;
    if (ref && mode !== 'new') {
      const located = await this.host.mail.locate(ref);
      const loaded = await this.host.mail.load(ref);
      original = loaded.parsed;
      originalSource = loaded.source;
      originalDate = located.meta.date || located.meta.received;
      role = located.session.roleOf(ref.folder);
    }
    const own = new Set([account.email, ...account.identities.map((i) => i.email)].map((a) => a.toLowerCase()));
    const notOwn = (list: MailAddress[]): MailAddress[] => list.filter((a) => !own.has(a.address.toLowerCase()));
    const unique = (list: MailAddress[]): MailAddress[] => {
      const seen = new Set<string>();
      return list.filter((a) => a.address && !seen.has(a.address.toLowerCase()) && Boolean(seen.add(a.address.toLowerCase())));
    };

    /** The original's HTML for the editor; inline pictures are carried along when `pictures` is set. */
    const adoptHtml = (parsed: ParsedMessage, pictures: boolean, foreign: boolean): string => {
      if (!parsed.html.trim()) return textParagraphs(parsed.text);
      const byCid = new Map(parsed.attachments.filter((a) => a.contentId && a.mimeType.startsWith('image/')).map((a) => [a.contentId.toLowerCase(), a]));
      const adopted = new Map<ParsedAttachment, string>();
      return sanitizeComposeHtml(parsed.html, (src) => {
        if (!pictures || !/^cid:/i.test(src)) return null;
        const attachment = byCid.get(src.slice(4).trim().replace(/^<|>$/g, '').toLowerCase());
        if (!attachment) return null;
        let attachmentId = adopted.get(attachment);
        if (!attachmentId) {
          const info = this.stash(id, attachment.filename, attachment.mimeType, attachment.content, true, foreign, attachment.contentId);
          draft.attachments.push(info);
          attachmentId = info.id;
          adopted.set(attachment, attachmentId);
        }
        return this.draftUrl(id, attachmentId);
      });
    };
    /** Everything else of the original becomes an ordinary attachment. */
    const adoptFiles = (parsed: ParsedMessage): void => {
      const carried = new Set(draft.attachments.filter((a) => a.inline).map((a) => a.contentId.toLowerCase()));
      for (const attachment of parsed.attachments) {
        if (attachment.contentId && carried.has(attachment.contentId.toLowerCase())) continue;
        draft.attachments.push(this.stash(id, attachment.filename, attachment.mimeType, attachment.content, false, true));
      }
    };

    let quoteHtml = '';
    let quoteTextBlock = '';
    if (original && (mode === 'reply' || mode === 'replyAll')) {
      const fromSelf = original.from.some((a) => own.has(a.address.toLowerCase()));
      const replyTarget = original.replyTo.length ? original.replyTo : original.from;
      // Answering a message you sent yourself continues the conversation with its recipients.
      draft.to = unique(fromSelf ? original.to : replyTarget);
      if (mode === 'replyAll') {
        if (fromSelf) draft.cc = unique(original.cc);
        else {
          const taken = new Set(draft.to.map((a) => a.address.toLowerCase()));
          draft.cc = unique(notOwn([...original.to, ...original.cc])).filter((a) => !taken.has(a.address.toLowerCase()));
        }
      }
      draft.identityId = this.identityFor(account, [...original.to, ...original.cc]).id;
      draft.subject = /^\s*re\s*:/i.test(original.subject) ? original.subject : `Re: ${original.subject}`;
      draft.inReplyTo = original.messageId;
      draft.references = [...original.references, original.messageId].filter(Boolean).slice(-20);
      draft.related = { ref: ref as MessageRef, mode: 'reply' };
      if (settings.compose.quoteOriginal) {
        const who = original.from[0] ? formatAddress(original.from[0]) : 'somebody';
        const line = `On ${this.date(originalDate)}, ${who} wrote:`;
        quoteHtml = `<div>${escapeHtml(line)}</div><blockquote style="${QUOTE_STYLE}">${adoptHtml(original, false, true)}</blockquote>`;
        quoteTextBlock = `${line}\n${quoteText(original.text || htmlToText(original.html))}`;
      }
    } else if (original && mode === 'forward') {
      draft.subject = /^\s*(fwd?|wg)\s*:/i.test(original.subject) ? original.subject : `Fwd: ${original.subject}`;
      draft.references = [...original.references, original.messageId].filter(Boolean).slice(-20);
      draft.related = { ref: ref as MessageRef, mode: 'forward' };
      draft.identityId = this.identityFor(account, [...original.to, ...original.cc]).id;
      const head = [
        '---------- Forwarded message ----------',
        `From: ${formatAddressList(original.from)}`,
        `Date: ${this.date(originalDate)}`,
        `Subject: ${original.subject}`,
        `To: ${formatAddressList(original.to)}`,
        ...(original.cc.length ? [`Cc: ${formatAddressList(original.cc)}`] : []),
      ];
      quoteHtml = `<div>${head.map(escapeHtml).join('<br>')}</div><div><br></div><div>${adoptHtml(original, true, true)}</div>`;
      quoteTextBlock = `${head.join('\n')}\n\n${original.text || htmlToText(original.html)}`;
      adoptFiles(original);
    } else if (original && originalSource && mode === 'forwardAttachment') {
      draft.subject = /^\s*(fwd?|wg)\s*:/i.test(original.subject) ? original.subject : `Fwd: ${original.subject}`;
      draft.related = { ref: ref as MessageRef, mode: 'forward' };
      draft.attachments.push(this.stash(id, `${safeFileName(original.subject || 'message').slice(0, 80)}.eml`, 'message/rfc822', originalSource, false, true));
    } else if (original && (mode === 'edit' || mode === 'editAsNew')) {
      const isDraft = mode === 'edit' && role === 'drafts';
      draft.to = original.to;
      draft.cc = original.cc;
      draft.bcc = original.bcc;
      draft.replyTo = isDraft ? original.replyTo : [];
      draft.subject = original.subject;
      draft.format = original.html.trim() ? 'html' : 'plain';
      draft.html = original.html.trim() ? adoptHtml(original, true, !isDraft) : '';
      draft.text = original.text || htmlToText(original.html);
      adoptFiles(original);
      if (isDraft) {
        draft.inReplyTo = original.inReplyTo;
        draft.references = original.references;
        draft.draftRef = ref;
        this.entry(id).draftRef = ref;
        draft.identityId = this.identityFor(account, original.from).id;
        draft.requestReceipt = Boolean(headerValue(original.headers, 'disposition-notification-to'));
        const priority = headerValue(original.headers, 'x-priority');
        draft.priority = priority.startsWith('1') || priority.startsWith('2') ? 'high' : priority.startsWith('4') || priority.startsWith('5') ? 'low' : 'normal';
      }
    }

    if (!(original && (mode === 'edit' || mode === 'editAsNew'))) {
      const identity = account.identities.find((i) => i.id === draft.identityId);
      const signature = this.signatureOf(identity);
      const signatureHtml = signature ? `<div class="mf-signature">${signature}</div>` : '';
      const signatureText = signature ? `-- \n${htmlToText(signature).trim()}` : '';
      const intro = bodyText ? textParagraphs(bodyText) : '<div><br></div>';
      const below = Boolean(quoteHtml) && mode !== 'forward' && settings.compose.replyPosition === 'below';
      if (below) {
        draft.html = `${quoteHtml}${intro}${signatureHtml ? `<div><br></div>${signatureHtml}` : ''}`;
        draft.text = [quoteTextBlock, bodyText, signatureText].filter((part, index) => part || index === 1).join('\n\n');
      } else {
        draft.html = `${intro}${signatureHtml ? `<div><br></div>${signatureHtml}` : ''}${quoteHtml ? `<div><br></div>${quoteHtml}` : ''}`;
        draft.text = [bodyText, signatureText, quoteTextBlock].filter((part, index) => part || index === 0).join('\n\n');
      }
    }
    this.entry(id).draft = draft;
    this.touch();
    return draft;
  }

  async attachFiles(draftId: string, paths: string[], inline: boolean): Promise<ComposeAttachment[]> {
    const out: ComposeAttachment[] = [];
    for (const file of paths.slice(0, 200)) {
      const stat = await fs.stat(file);
      if (!stat.isFile()) throw new AppError(`"${path.basename(file)}" is a folder. Compress it into a ZIP file to send it.`, 'BAD_REQUEST');
      if (stat.size > MAX_DRAFT_BYTES) throw new AppError(`"${path.basename(file)}" is too large to be sent by e-mail.`, 'TOO_LARGE');
      const content = await fs.readFile(file);
      const mimeType = mimeTypeOf(file);
      out.push(this.stash(draftId, path.basename(file), mimeType, content, inline && mimeType.startsWith('image/'), false));
    }
    return out;
  }

  attachData(draftId: string, filename: string, mimeType: string, base64: string, inline: boolean): ComposeAttachment {
    if (!/^[A-Za-z0-9+/=\s]*$/.test(base64)) throw new AppError('The pasted data cannot be read.', 'BAD_REQUEST');
    const content = Buffer.from(base64, 'base64');
    const type = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(mimeType) ? mimeType.toLowerCase() : mimeTypeOf(filename);
    return this.stash(draftId, filename, type, content, inline && type.startsWith('image/'), false);
  }

  removeAttachment(draftId: string, attachmentId: string): void {
    const entry = this.drafts.get(draftId);
    if (!entry?.attachments.delete(attachmentId)) return;
    if (this.host.store.isOpen) void this.host.store.remove(AREA, `att|${draftId}|${attachmentId}`).catch(() => undefined);
    if (entry.draft) entry.draft.attachments = entry.draft.attachments.filter((a) => a.id !== attachmentId);
    this.touch();
  }

  /** The editor reports what it holds. Only kept locally, encrypted. */
  journal(draft: ComposeDraft): void {
    const entry = this.entry(draft.id);
    entry.draft = { ...draft, attachments: draft.attachments.filter((a) => entry.attachments.has(a.id)), draftRef: entry.draftRef };
    this.touch();
  }

  /** Drafts that were open when Mailfish was locked or closed, to be opened again. */
  recover(): ComposeDraft[] {
    const waiting = new Set([...this.outbox.values()].map((e) => e.draft.id));
    return [...this.drafts.values()].map((e) => e.draft).filter((d): d is ComposeDraft => d !== null && !waiting.has(d.id));
  }

  private async forget(draftId: string): Promise<void> {
    const entry = this.drafts.get(draftId);
    if (!entry) return;
    this.drafts.delete(draftId);
    if (this.host.store.isOpen) for (const attachmentId of entry.attachments.keys()) await this.host.store.remove(AREA, `att|${draftId}|${attachmentId}`).catch(() => undefined);
    this.touch();
  }

  /** Closes a draft; the copy in the Drafts folder goes too when asked for. */
  async discard(draftId: string, deleteServerCopy: boolean): Promise<void> {
    const entry = this.drafts.get(draftId);
    if (!entry) return;
    await entry.saving.catch(() => undefined);
    const ref = entry.draftRef;
    await this.forget(draftId);
    if (deleteServerCopy && ref) await this.host.mail.session(ref.accountId).remove(ref.folder, [ref.uid]).catch(() => undefined);
  }

  /* ------------------------------------------------------------ */
  /* Building                                                       */
  /* ------------------------------------------------------------ */

  private async build(draft: ComposeDraft, forSending: boolean): Promise<{ built: BuiltMessage; account: Account; recipients: MailAddress[] }> {
    const account = this.host.vault.findAccount(draft.accountId);
    if (!account) throw new AppError('The account of this message no longer exists.', 'NOT_FOUND');
    const identity = account.identities.find((i) => i.id === draft.identityId) ?? account.identities.find((i) => i.id === account.defaultIdentityId) ?? account.identities[0];
    if (!identity) throw new AppError('This account has no sender address.', 'INVALID');
    const settings = this.host.settings();
    const entry = this.entry(draft.id);
    const clean = (list: MailAddress[]): MailAddress[] => list.map((a) => ({ name: a.name.replace(/[\r\n]+/g, ' ').trim(), address: a.address.trim() })).filter((a) => a.address);
    const to = clean(draft.to);
    const cc = clean(draft.cc);
    const bcc = [...clean(draft.bcc)];
    for (const extra of parseAddressList(identity.autoBcc)) if (!bcc.some((a) => a.address.toLowerCase() === extra.address.toLowerCase())) bcc.push(extra);
    if (forSending) {
      if (!to.length && !cc.length && !bcc.length) throw new AppError('Add at least one recipient.', 'NO_RECIPIENTS');
      for (const recipient of [...to, ...cc, ...bcc]) if (!EMAIL_PATTERN.test(recipient.address)) throw new AppError(`"${recipient.address}" is not a valid e-mail address.`, 'INVALID');
    }
    const used = new Set<string>();
    const prefix = `${VIEW_SCHEME}://draft/${draft.id}/`;
    let html = '';
    if (draft.format === 'html') {
      html = sanitizeComposeHtml(draft.html, (src) => {
        if (/^cid:/i.test(src)) return null;
        if (!src.startsWith(prefix)) return null;
        const stashed = entry.attachments.get(src.slice(prefix.length).replace(/\/$/, ''));
        if (!stashed || !stashed.info.inline) return null;
        used.add(stashed.info.id);
        return `cid:${stashed.info.contentId}`;
      });
    }
    const attachments: OutgoingAttachment[] = [];
    for (const info of draft.attachments) {
      const stashed = entry.attachments.get(info.id);
      if (!stashed) throw new AppError(`The attachment "${info.filename}" is no longer available. Remove it and attach the file again.`, 'NOT_FOUND');
      // A picture that was removed from the text is not sent along invisibly.
      if (stashed.info.inline && !used.has(info.id)) continue;
      attachments.push({ filename: stashed.info.filename, mimeType: stashed.info.mimeType, content: stashed.content, inline: stashed.info.inline, contentId: stashed.info.contentId });
    }
    const built = await buildMessage({
      from: { name: identity.name, address: identity.email },
      to,
      cc,
      bcc,
      replyTo: draft.replyTo.length ? clean(draft.replyTo) : parseAddressList(identity.replyTo),
      subject: draft.subject.replace(/[\r\n]+/g, ' ').trim(),
      html,
      text: draft.format === 'html' ? htmlToText(html) : draft.text,
      attachments,
      inReplyTo: draft.inReplyTo,
      references: draft.references,
      utcDate: settings.privacy.utcDates,
      organization: identity.organization,
      priority: draft.priority,
      requestReceipt: draft.requestReceipt,
      userAgent: settings.privacy.userAgentHeader ? `Mailfish/${this.host.appVersion}` : '',
      extraHeaders: settings.general.advancedMode ? draft.extraHeaders : [],
    });
    return { built, account, recipients: [...to, ...cc, ...bcc] };
  }

  /** Stores the draft in the Drafts folder of its account and removes the copy it replaces. */
  saveDraft(draft: ComposeDraft): Promise<MessageRef | null> {
    this.journal(draft);
    const entry = this.entry(draft.id);
    const run = entry.saving
      .catch(() => undefined)
      .then(async () => {
        const { built, account } = await this.build(draft, false);
        const session = this.host.mail.session(account.id);
        const folder = await session.ensureRoleFolder('drafts');
        let uid = await session.append(folder, built.rawWithBcc, ['\\Draft', '\\Seen']);
        if (uid === null) {
          // The server did not say where it put the message: find it by its Message-ID.
          const found = await session.search(folder, { header: { 'message-id': built.messageId } }).catch(() => []);
          uid = found.length ? Math.max(...found) : null;
        }
        const previous = entry.draftRef;
        entry.draftRef = uid === null ? null : { accountId: account.id, folder, uid };
        if (entry.draft) entry.draft.draftRef = entry.draftRef;
        if (previous && !(entry.draftRef && previous.folder === entry.draftRef.folder && previous.uid === entry.draftRef.uid)) {
          await this.host.mail.session(previous.accountId).remove(previous.folder, [previous.uid]).catch(() => undefined);
        }
        this.touch();
        return entry.draftRef;
      });
    entry.saving = run.catch(() => undefined);
    return run;
  }

  /** What the recipients will get, shown in the sandbox. Returns the address of the view. */
  async preview(draft: ComposeDraft, theme: ViewTheme): Promise<string> {
    this.journal(draft);
    const entry = this.entry(draft.id);
    const inline: ViewResource[] = [];
    const token = Viewer.newToken();
    const prefix = `${VIEW_SCHEME}://draft/${draft.id}/`;
    const byCid = new Map<string, Stashed>();
    const html =
      draft.format === 'html'
        ? sanitizeComposeHtml(draft.html, (src) => {
            const stashed = src.startsWith(prefix) ? entry.attachments.get(src.slice(prefix.length)) : undefined;
            if (!stashed?.info.inline) return null;
            byCid.set(stashed.info.contentId.toLowerCase(), stashed);
            return `cid:${stashed.info.contentId}`;
          })
        : `<pre style="white-space: pre-wrap; font: inherit">${escapeHtml(draft.text)}</pre>`;
    const result = sanitizeHtml(html, {
      cidUrl: (cid) => {
        const stashed = byCid.get(cid.toLowerCase());
        if (!stashed) return null;
        inline.push({ mimeType: stashed.info.mimeType, content: stashed.content });
        return Viewer.pathFor('cid', token, inline.length - 1);
      },
      remoteImage: () => null,
      blockTrackers: false,
      collapseQuotes: false,
    });
    this.host.viewer.create({ token, body: result.html, css: '', theme, plain: false, darkReader: false, textSize: 14, inline, attachments: new Map(), remote: [] });
    return this.host.viewer.urlOf(token);
  }

  /* ------------------------------------------------------------ */
  /* Outbox                                                         */
  /* ------------------------------------------------------------ */

  outboxList(): OutboxItem[] {
    return [...this.outbox.values()].map((e) => ({ ...e.item })).sort((a, b) => a.sendAt - b.sendAt);
  }

  private schedule(entry: OutboxEntry): void {
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      entry.timer = null;
      void this.deliver(entry);
    }, Math.max(0, entry.item.sendAt - Date.now()));
  }

  /** Puts the message into the outbox. It leaves after the "undo send" delay. */
  async send(draft: ComposeDraft): Promise<OutboxItem> {
    this.journal(draft);
    const draftEntry = this.entry(draft.id);
    await draftEntry.saving.catch(() => undefined);
    const { built, account, recipients } = await this.build(draft, true);
    const delay = Math.max(0, Math.min(120, this.host.settings().compose.undoSendSeconds));
    const item: OutboxItem = {
      id: newId(),
      accountId: account.id,
      subject: draft.subject,
      to: recipients
        .slice(0, 3)
        .map((r) => r.name || r.address)
        .join(', ') + (recipients.length > 3 ? ` and ${recipients.length - 3} more` : ''),
      state: 'waiting',
      sendAt: Date.now() + delay * 1000,
      error: '',
      size: built.raw.length,
    };
    const entry: OutboxEntry = { item, draft: { ...draft, draftRef: draftEntry.draftRef }, raw: built.raw, rawWithBcc: built.rawWithBcc, envelope: built.envelope, messageId: built.messageId, recipients, timer: null };
    this.outbox.set(item.id, entry);
    if (this.host.store.isOpen) {
      await this.host.store.write(AREA, `raw|${item.id}`, built.raw);
      if (built.rawWithBcc !== built.raw) await this.host.store.write(AREA, `rawbcc|${item.id}`, built.rawWithBcc);
    }
    await this.persistState();
    this.schedule(entry);
    this.publish();
    return { ...item };
  }

  private smtpOptions(account: Account, password?: string): SmtpOptions {
    const same = account.smtp.sameAsImap;
    return {
      host: account.smtp.host,
      port: account.smtp.port,
      security: account.smtp.security,
      username: same ? account.imap.username : account.smtp.username,
      password: password ?? (same ? account.imap.password : account.smtp.password) ?? '',
      noAuth: account.smtp.noAuth,
      policy: this.host.policy,
      trace: this.host.trace.channel(account.id, 'smtp'),
    };
  }

  /** Hands a message to the outgoing server; asks once when the certificate or the password is the problem. */
  private async submit(accountId: string, envelope: { from: string; to: string[] }, raw: Buffer): Promise<void> {
    let password: string | undefined;
    for (let attempt = 0; ; attempt++) {
      const account = this.host.vault.findAccount(accountId);
      if (!account) throw new AppError('The account of this message no longer exists.', 'NOT_FOUND');
      if (account.smtp.security === 'none' && !plainAllowed(account.smtp.host, this.host.settings().general.advancedMode)) throw plainRefused('the outgoing mail server', account.smtp.host);
      try {
        await submitMessage(this.smtpOptions(account, password), envelope, raw);
        return;
      } catch (err) {
        if (attempt === 0 && err instanceof CertificateError && (await this.host.askTrust(err, 'SMTP'))) continue;
        if (attempt === 0 && err instanceof SmtpError && err.code === 'AUTH' && !account.smtp.noAuth) {
          const entered = await this.host.askPassword(account, 'smtp', err.message);
          if (entered !== null) {
            password = entered;
            continue;
          }
        }
        throw err;
      }
    }
  }

  private async deliver(entry: OutboxEntry): Promise<void> {
    if (entry.item.state === 'sending' || !this.outbox.has(entry.item.id)) return;
    entry.item.state = 'sending';
    entry.item.error = '';
    this.publish();
    await this.persistState();
    try {
      await this.submit(entry.item.accountId, entry.envelope, entry.raw);
    } catch (err) {
      if (!this.outbox.has(entry.item.id)) return;
      entry.item.state = 'failed';
      entry.item.error = errorMessage(err);
      this.publish();
      await this.persistState();
      return;
    }
    // The message is on its way. What follows is bookkeeping; none of it may make the message look unsent.
    entry.item.state = 'sent';
    this.outbox.delete(entry.item.id);
    this.publish();
    const account = this.host.vault.findAccount(entry.item.accountId);
    const draft = entry.draft;
    try {
      const session = this.host.mail.session(entry.item.accountId);
      if (account?.saveSent) {
        const folder = await session.ensureRoleFolder('sent');
        await session.append(folder, entry.rawWithBcc, ['\\Seen']);
      }
      if (draft.related) {
        const related = draft.related;
        await this.host.mail.session(related.ref.accountId).setFlags(related.ref.folder, [related.ref.uid], [related.mode === 'reply' ? '\\Answered' : '$Forwarded'], []).catch(() => undefined);
      }
      const draftRef = this.drafts.get(draft.id)?.draftRef ?? draft.draftRef;
      if (draftRef) await this.host.mail.session(draftRef.accountId).remove(draftRef.folder, [draftRef.uid]).catch(() => undefined);
    } catch (err) {
      this.host.trace.add(entry.item.accountId, 'smtp', 'i', `Sent, but the copy could not be filed: ${errorMessage(err)}`);
    }
    this.host.contacts.noteRecipients(entry.recipients, this.host.settings().compose.collectAddresses);
    await this.forget(draft.id);
    if (this.host.store.isOpen) {
      await this.host.store.remove(AREA, `raw|${entry.item.id}`).catch(() => undefined);
      await this.host.store.remove(AREA, `rawbcc|${entry.item.id}`).catch(() => undefined);
    }
    await this.persistState();
  }

  /** "Undo send": takes the message out of the outbox and gives the draft back to the editor. */
  async outboxCancel(id: string): Promise<ComposeDraft | null> {
    const entry = this.outbox.get(id);
    if (!entry || entry.item.state === 'sending') return null;
    if (entry.timer) clearTimeout(entry.timer);
    this.outbox.delete(id);
    if (this.host.store.isOpen) {
      await this.host.store.remove(AREA, `raw|${id}`).catch(() => undefined);
      await this.host.store.remove(AREA, `rawbcc|${id}`).catch(() => undefined);
    }
    await this.persistState();
    this.publish();
    return this.drafts.has(entry.draft.id) ? entry.draft : null;
  }

  outboxRetry(id: string): void {
    const entry = this.outbox.get(id);
    if (!entry || entry.item.state === 'sending') return;
    entry.item.state = 'waiting';
    entry.item.sendAt = Date.now();
    entry.item.error = '';
    this.publish();
    this.schedule(entry);
  }

  /** Before quitting: what is still inside its "undo" delay leaves now. */
  async flush(timeoutMs: number): Promise<void> {
    const waiting = [...this.outbox.values()].filter((e) => e.item.state === 'waiting');
    for (const entry of waiting) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.timer = null;
    }
    if (!waiting.length) return;
    await Promise.race([Promise.all(waiting.map((e) => this.deliver(e))), new Promise((resolve) => setTimeout(resolve, timeoutMs))]);
  }

  get pending(): number {
    return [...this.outbox.values()].filter((e) => e.item.state === 'waiting' || e.item.state === 'sending').length;
  }

  /* ------------------------------------------------------------ */
  /* Small messages Mailfish writes itself                          */
  /* ------------------------------------------------------------ */

  /** Answers a request for a read receipt. Only ever called because the user clicked the button. */
  async sendReceipt(ref: MessageRef): Promise<void> {
    const { session, meta } = await this.host.mail.locate(ref);
    const { parsed } = await this.host.mail.load(ref);
    const to = parseAddressList(headerValue(parsed.headers, 'disposition-notification-to'))[0]?.address;
    if (!to || !EMAIL_PATTERN.test(to)) throw new AppError('This message does not ask for a read receipt.', 'BAD_REQUEST');
    const account = session.current;
    const identity = this.identityFor(account, [...meta.to, ...meta.cc]);
    const receipt = buildReadReceipt({ from: { name: identity.name, address: identity.email }, to, originalMessageId: meta.messageId, originalSubject: meta.subject, utcDate: this.host.settings().privacy.utcDates });
    await this.submit(account.id, receipt.envelope, receipt.raw);
    await session.setFlags(ref.folder, [ref.uid], ['$MDNSent'], []).catch(() => undefined);
  }

  /**
   * Unsubscribes from a mailing list the way the sender asks for it: a one-click request
   * (RFC 8058) or an e-mail. When the list only offers a web page, its address is returned
   * and the interface asks before opening it.
   */
  async unsubscribe(ref: MessageRef): Promise<{ done: boolean; openUrl: string }> {
    const { session } = await this.host.mail.locate(ref);
    const { parsed } = await this.host.mail.load(ref);
    const info = parseListUnsubscribe(parsed.headers);
    if (!info) throw new AppError('This message does not say how to unsubscribe.', 'BAD_REQUEST');
    if (info.url && info.oneClick && (await oneClickUnsubscribe(info.url))) return { done: true, openUrl: '' };
    const mailto = info.mailto ? parseMailto(info.mailto) : null;
    if (mailto && parseAddressList(mailto.to).length) {
      const draft = await this.create('new', null, { accountId: session.id, to: mailto.to, subject: mailto.subject || 'unsubscribe', body: mailto.body || 'unsubscribe', format: 'plain' });
      // Exactly what the list asked for: no signature, nothing else.
      draft.text = mailto.body || 'unsubscribe';
      draft.html = '';
      await this.send(draft);
      return { done: true, openUrl: '' };
    }
    return { done: false, openUrl: info.url };
  }
}

/** The request RFC 8058 describes: one POST, no cookies, no redirects, never to an address inside the local network. */
function oneClickUnsubscribe(target: string): Promise<boolean> {
  return new Promise((resolve) => {
    let url: URL;
    try {
      url = new URL(target);
    } catch {
      return resolve(false);
    }
    if (url.protocol !== 'https:') return resolve(false);
    const lookup: net.LookupFunction = (hostname, options, callback) => {
      dns.lookup(hostname, options, (err, address, family) => {
        const all = Array.isArray(address) ? address.map((a) => a.address) : [address];
        if (!err && all.some(isPrivateAddress)) return callback(new Error('Address inside the local network'), address as never, family as never);
        callback(err, address as never, family as never);
      });
    };
    const body = 'List-Unsubscribe=One-Click';
    const request = https.request(url, { method: 'POST', lookup, agent: false, timeout: 15000, headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body), 'User-Agent': 'Mozilla/5.0' } }, (response) => {
      response.resume();
      const status = response.statusCode ?? 0;
      resolve(status >= 200 && status < 300);
    });
    request.on('timeout', () => request.destroy());
    request.on('error', () => resolve(false));
    request.end(body);
  });
}
