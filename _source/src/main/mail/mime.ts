/*
 * Mailfish – reading and writing e-mail: headers, addresses, MIME parts, previews.
 *
 * Messages are parsed in the main process only. Nothing in here executes, renders or fetches
 * anything; the output is plain data.
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { randomBytes } from 'node:crypto';
import PostalMime, { addressParser, decodeWords, type Address } from 'postal-mime';
import MailComposer from 'nodemailer/lib/mail-composer';
import type { FetchMessageObject, MessageAddressObject, MessageStructureObject } from 'imapflow';
import type { AuthResults, AuthVerdict, HeaderLine, MailAddress, MessageMeta, MimeNode, ReceivedHop } from '../../shared/types';

/*
 * Windows-1252 is what a large part of all mail is written in, and "latin1", "iso-8859-1" and "us-ascii" are the
 * same decoder by the encoding standard. Some versions of the runtime decode its bytes 0x80–0x9F (the euro sign,
 * typographic quotes, dashes, the ellipsis) as invisible control characters instead. Where that is the case the
 * decoder is completed – for the MIME parser as well, which uses the same one; elsewhere nothing is touched.
 */
const WINDOWS_1252_HIGH = '\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178';
if (new TextDecoder('windows-1252').decode(Uint8Array.of(0x80, 0x93)) !== '\u20ac\u201c') {
  const decode = TextDecoder.prototype.decode;
  TextDecoder.prototype.decode = function (this: TextDecoder, ...args: Parameters<TextDecoder['decode']>): string {
    const text = decode.apply(this, args);
    return this.encoding === 'windows-1252' ? text.replace(/[\u0080-\u009f]/g, (char) => WINDOWS_1252_HIGH[char.charCodeAt(0) - 0x80]) : text;
  };
}

/* ------------------------------------------------------------------ */
/* Addresses                                                            */
/* ------------------------------------------------------------------ */

export function cleanText(value: unknown): string {
  // Control characters (and bidi overrides, used to disguise file names and senders) never reach the interface.
  return String(value ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '')
    .trim();
}

export function toAddresses(list: MessageAddressObject[] | undefined): MailAddress[] {
  const out: MailAddress[] = [];
  for (const entry of list ?? []) {
    const address = cleanText(entry.address).toLowerCase();
    const name = cleanText(entry.name);
    if (address || name) out.push({ name, address });
  }
  return out;
}

/** Parses "Name <a@b>, c@d" as typed by a person or found in a header. */
export function parseAddressList(text: string): MailAddress[] {
  if (!text || !text.trim()) return [];
  try {
    const out: MailAddress[] = [];
    for (const entry of addressParser(text, { flatten: true })) {
      if (!('address' in entry) || !entry.address) continue;
      out.push({ name: cleanText(entry.name), address: cleanText(entry.address).toLowerCase() });
    }
    return out;
  } catch {
    return [];
  }
}

export function formatAddress(address: MailAddress): string {
  if (!address.name || address.name === address.address) return address.address;
  const safe = /^[\w .'-]+$/.test(address.name) ? address.name : `"${address.name.replace(/(["\\])/g, '\\$1')}"`;
  return `${safe} <${address.address}>`;
}

export function formatAddressList(list: MailAddress[]): string {
  return list.map(formatAddress).join(', ');
}

export function domainOf(address: string): string {
  const at = address.lastIndexOf('@');
  return at < 0 ? '' : address.slice(at + 1).toLowerCase();
}

/** "paypal.com" for "mail.paypal.com": good enough to compare where two addresses belong. */
export function baseDomain(domain: string): string {
  const parts = domain.toLowerCase().split('.').filter(Boolean);
  if (parts.length <= 2) return parts.join('.');
  const secondLevel = ['co', 'com', 'org', 'net', 'gov', 'ac', 'edu'];
  const keep = secondLevel.includes(parts[parts.length - 2]) && parts[parts.length - 1].length === 2 ? 3 : 2;
  return parts.slice(-keep).join('.');
}

/** The display name shows an e-mail address that is not the real one: "service@bank.com" <x@evil.example>. */
export function isNameSpoof(address: MailAddress | undefined): boolean {
  if (!address?.name || !address.address) return false;
  const shown = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/.exec(address.name);
  if (!shown) return false;
  return baseDomain(domainOf(shown[0].toLowerCase())) !== baseDomain(domainOf(address.address));
}

/* ------------------------------------------------------------------ */
/* Headers                                                              */
/* ------------------------------------------------------------------ */

/** Splits a raw header block into unfolded, decoded lines. */
export function parseHeaderBlock(block: Buffer | string): HeaderLine[] {
  const text = typeof block === 'string' ? block : block.toString('latin1');
  const end = text.search(/\r?\n\r?\n/);
  const lines = (end >= 0 ? text.slice(0, end) : text).split(/\r?\n/);
  const out: HeaderLine[] = [];
  let current = '';
  const flush = (): void => {
    if (!current) return;
    const colon = current.indexOf(':');
    if (colon > 0) {
      const raw = current.slice(colon + 1).trim();
      let value = raw;
      try {
        // Header bytes outside ASCII are UTF-8 on modern servers (RFC 6532).
        value = decodeWords(/[\u0080-\u00ff]/.test(raw) ? Buffer.from(raw, 'latin1').toString('utf8') : raw);
      } catch {
        /* keep the raw value */
      }
      out.push({ name: current.slice(0, colon).trim(), value: cleanText(value) });
    }
    current = '';
  };
  for (const line of lines) {
    if (/^[ \t]/.test(line) && current) current += ` ${line.trim()}`;
    else {
      flush();
      current = line;
    }
  }
  flush();
  return out;
}

export function headerValues(headers: HeaderLine[], name: string): string[] {
  const wanted = name.toLowerCase();
  return headers.filter((h) => h.name.toLowerCase() === wanted).map((h) => h.value);
}

export function headerValue(headers: HeaderLine[], name: string): string {
  return headerValues(headers, name)[0] ?? '';
}

export function parseMessageIds(text: string): string[] {
  return [...new Set((text.match(/<[^<>\s]+>/g) ?? []).map((id) => id.slice(1, -1)))];
}

const VERDICTS: AuthVerdict[] = ['pass', 'fail', 'softfail', 'neutral', 'none', 'temperror', 'permerror', 'policy'];

function verdict(text: string | undefined): AuthVerdict {
  const value = (text ?? '').toLowerCase();
  if (value === 'hardfail') return 'fail';
  return (VERDICTS as string[]).includes(value) ? (value as AuthVerdict) : '';
}

/**
 * Reads the Authentication-Results header written by the receiving mail server. Only the first
 * one counts: it is the one your own server added last. Anything further down may have been
 * put there by the sender.
 */
export function parseAuthResults(headers: HeaderLine[]): AuthResults {
  const result: AuthResults = { spf: '', dkim: '', dmarc: '', server: '' };
  const lines = headerValues(headers, 'authentication-results');
  if (lines.length) {
    const first = lines[0];
    result.server = first.split(';')[0].trim().split(/\s+/)[0] ?? '';
    // Several headers of the same server (one per check) are common.
    for (const line of lines) {
      if ((line.split(';')[0].trim().split(/\s+/)[0] ?? '') !== result.server) continue;
      for (const method of ['spf', 'dkim', 'dmarc'] as const) {
        const match = new RegExp(`(?:^|[;\\s])${method}\\s*=\\s*([a-z]+)`, 'i').exec(line);
        if (!match) continue;
        const value = verdict(match[1]);
        // One passing DKIM signature is enough.
        if (method === 'dkim' && result.dkim === 'pass') continue;
        if (value) result[method] = value;
      }
    }
  }
  if (!result.spf) {
    const spf = /^\s*([a-z]+)/i.exec(headerValue(headers, 'received-spf'));
    if (spf) result.spf = verdict(spf[1]);
  }
  return result;
}

/** What the spam filter of the mail server said (SpamAssassin, Rspamd, Microsoft and friends). */
export function parseServerSpam(headers: HeaderLine[]): { flag: boolean; score: number | null } {
  let flag = false;
  let score: number | null = null;
  const num = (text: string | undefined): number | null => {
    if (text === undefined) return null;
    const value = Number.parseFloat(text);
    return Number.isFinite(value) ? value : null;
  };
  const xFlag = headerValue(headers, 'x-spam-flag').toLowerCase();
  if (xFlag.startsWith('yes') || xFlag === 'true') flag = true;
  const status = headerValue(headers, 'x-spam-status');
  if (/^\s*yes\b/i.test(status)) flag = true;
  score = num(/score=(-?[\d.]+)/i.exec(status)?.[1]) ?? num(/hits=(-?[\d.]+)/i.exec(status)?.[1]);
  score ??= num(headerValue(headers, 'x-spam-score') || undefined);
  score ??= num(headerValue(headers, 'x-rspamd-score') || undefined);
  score ??= num(/\[(-?[\d.]+)\s*\/\s*[\d.]+\]/.exec(headerValue(headers, 'x-spamd-result'))?.[1]);
  const action = headerValue(headers, 'x-rspamd-action').toLowerCase();
  if (action.includes('reject') || action.includes('add header') || action.includes('rewrite subject')) flag = true;
  if (/^\s*(spam|yes)\b/i.test(headerValue(headers, 'x-spam'))) flag = true;
  const scl = num(/SCL:(-?\d+)/i.exec(headerValue(headers, 'x-forefront-antispam-report'))?.[1]);
  if (scl !== null && scl >= 5) flag = true;
  const level = headerValue(headers, 'x-spam-level');
  if (score === null && /^\*+$/.test(level.trim())) score = level.trim().length;
  return { flag, score };
}

export function parsePriority(headers: HeaderLine[]): number {
  const x = /^\s*([1-5])/.exec(headerValue(headers, 'x-priority'));
  if (x) return Number(x[1]);
  const importance = (headerValue(headers, 'importance') || headerValue(headers, 'priority')).toLowerCase();
  if (importance.startsWith('high') || importance.startsWith('urgent')) return 1;
  if (importance.startsWith('low') || importance.startsWith('non-urgent')) return 5;
  return 0;
}

export function parseListUnsubscribe(headers: HeaderLine[]): { url: string; mailto: string; oneClick: boolean } | null {
  const value = headerValue(headers, 'list-unsubscribe');
  if (!value) return null;
  let url = '';
  let mailto = '';
  for (const part of value.match(/<[^<>]+>/g) ?? []) {
    const target = part.slice(1, -1).trim();
    if (/^https:\/\//i.test(target) && !url) url = target;
    else if (/^mailto:/i.test(target) && !mailto) mailto = target;
  }
  if (!url && !mailto) return null;
  return { url, mailto, oneClick: Boolean(url) && /one-click/i.test(headerValue(headers, 'list-unsubscribe-post')) };
}

/** The Received lines, oldest hop first. */
export function parseReceived(headers: HeaderLine[]): ReceivedHop[] {
  const hops: ReceivedHop[] = [];
  for (const raw of headerValues(headers, 'received').reverse()) {
    const semicolon = raw.lastIndexOf(';');
    const time = semicolon >= 0 ? Date.parse(raw.slice(semicolon + 1).trim()) : NaN;
    const body = semicolon >= 0 ? raw.slice(0, semicolon) : raw;
    // Words inside a comment – "(using TLSv1.3 with cipher …)" – are not the keywords of the line.
    let depth = 0;
    let outside = '';
    for (let i = 0; i < body.length; i++) {
      if (body[i] === '(') depth++;
      outside += depth > 0 ? '_' : body[i];
      if (body[i] === ')' && depth > 0) depth--;
    }
    const pick = (word: string): string => {
      const found = new RegExp(`(?:^|\\s)${word}\\s+(.+?)(?=\\s+(?:from|by|with|via|id|for)\\s|$)`, 'i').exec(outside);
      if (!found) return '';
      const start = found.index + found[0].length - found[1].length;
      return body.slice(start, start + found[1].length).trim();
    };
    const withProto = pick('with');
    hops.push({
      from: pick('from'),
      by: pick('by'),
      with: withProto,
      time: Number.isNaN(time) ? 0 : time,
      delay: 0,
      tls: /ESMTPS|ESMTPSA|TLS|HTTPS|LMTPS/i.test(withProto) || /\(using TLS|version=TLS|cipher=/i.test(body),
      raw,
    });
  }
  for (let i = 1; i < hops.length; i++) {
    if (hops[i].time && hops[i - 1].time) hops[i].delay = Math.max(0, Math.round((hops[i].time - hops[i - 1].time) / 1000));
  }
  return hops;
}

/* ------------------------------------------------------------------ */
/* Text helpers                                                         */
/* ------------------------------------------------------------------ */

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', copy: '©', reg: '®', euro: '€', laquo: '«', raquo: '»', bull: '•', middot: '·', zwnj: '', zwj: '', shy: '' };

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (whole, body: string) => {
    if (body[0] === '#') {
      const code = body[1].toLowerCase() === 'x' ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return '';
      try {
        return String.fromCodePoint(code);
      } catch {
        return '';
      }
    }
    return ENTITIES[body.toLowerCase()] ?? whole;
  });
}

/** A tolerant HTML → text conversion for previews, quotes and the plain-text alternative. */
export function htmlToText(html: string): string {
  let text = html
    .replace(/<!--[\s\S]*?(-->|$)/g, '')
    .replace(/<(head|style|script|title|noscript|template|svg)\b[\s\S]*?(<\/\1\s*>|$)/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|h[1-6]|li|blockquote|table|section|article|header|footer|pre|ul|ol)\s*>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '• ')
    .replace(/<hr\b[^>]*>/gi, '\n――――――――\n')
    .replace(/<\/t[dh]\s*>/gi, '\t')
    .replace(/<[^>]*(>|$)/g, '');
  text = decodeEntities(text)
    .replace(/[\u200b-\u200d\u2060\ufeff\u00ad\u034f]/g, '')
    .replace(/\r/g, '')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n');
  return text.trim();
}

export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** One line of text for the message list. */
export function makePreview(text: string, html = ''): string {
  let source = text && text.trim() ? text : htmlToText(html);
  // Preheader padding of newsletters (͏ ‌ and friends) and quoted text carry no information.
  source = source
    .replace(/[\u200b-\u200f\u2060\ufeff\u00ad\u034f\u2007\u200c]/g, '')
    .split('\n')
    .filter((line) => !/^\s*>/.test(line))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  return source.slice(0, 220);
}

export function normalizeSubject(subject: string): string {
  let s = subject.trim();
  for (;;) {
    const next = s.replace(/^\s*(re|aw|fwd?|wg|sv|vs|antw|tr|rv)\s*(\[\d+\])?\s*:\s*/i, '').replace(/^\s*\[[^\]]{1,40}\]\s*/, (tag) => (s.length - tag.length > 0 ? '' : tag));
    if (next === s) break;
    s = next;
  }
  return s.trim().toLowerCase();
}

/* ------------------------------------------------------------------ */
/* What a FETCH of the message list tells                               */
/* ------------------------------------------------------------------ */

/** Header lines requested together with the envelope: everything the list and the spam rules need. */
export const LIST_HEADERS = [
  'references',
  'list-id',
  'list-unsubscribe',
  'list-unsubscribe-post',
  'authentication-results',
  'received-spf',
  'x-spam-flag',
  'x-spam-status',
  'x-spam-score',
  'x-spam-level',
  'x-spam',
  'x-rspamd-score',
  'x-rspamd-action',
  'x-spamd-result',
  'x-forefront-antispam-report',
  'x-priority',
  'importance',
  'priority',
  'disposition-notification-to',
];

export function countAttachments(node: MessageStructureObject | undefined): number {
  if (!node) return 0;
  if (node.childNodes?.length) {
    // A message attached as message/rfc822 counts once, whatever is inside it.
    if (node.type.toLowerCase() === 'message/rfc822') return 1;
    return node.childNodes.reduce((sum, child) => sum + countAttachments(child), 0);
  }
  const type = node.type.toLowerCase();
  const disposition = (node.disposition ?? '').toLowerCase();
  const named = Boolean(node.dispositionParameters?.filename || node.parameters?.name);
  if (disposition === 'attachment') return 1;
  if (type.startsWith('multipart/')) return 0;
  if (type === 'text/plain' || type === 'text/html') return named && disposition !== 'inline' ? 1 : 0;
  // Only a picture the reader shows in the text is no file; a program marked "inline" with a Content-ID still is one.
  if (node.id && SHOWN_IMAGE_TYPES.has(type) && (disposition === 'inline' || !named)) return 0;
  if (type === 'application/pgp-signature' || type === 'application/pkcs7-signature' || type === 'application/x-pkcs7-signature') return 0;
  return 1;
}

export interface PreviewPart {
  part: string;
  encoding: string;
  charset: string;
  html: boolean;
}

/** The body part that makes the best one-line preview: the first text/plain, else the first text/html. */
export function findPreviewPart(root: MessageStructureObject | undefined): PreviewPart | null {
  let html: PreviewPart | null = null;
  const walk = (node: MessageStructureObject): PreviewPart | null => {
    const type = node.type.toLowerCase();
    if (node.childNodes?.length) {
      if (type === 'message/rfc822') return null;
      for (const child of node.childNodes) {
        const found = walk(child);
        if (found) return found;
      }
      return null;
    }
    if ((node.disposition ?? '').toLowerCase() === 'attachment') return null;
    const info = { part: node.part ?? '1', encoding: (node.encoding ?? '7bit').toLowerCase(), charset: node.parameters?.charset ?? 'utf-8' };
    if (type === 'text/plain') return { ...info, html: false };
    if (type === 'text/html' && !html) html = { ...info, html: true };
    return null;
  };
  return root ? (walk(root) ?? html) : null;
}

export function decodeBytes(bytes: Buffer, charset: string): string {
  const label = (charset || 'utf-8').trim().toLowerCase();
  for (const name of [label, 'utf-8']) {
    try {
      return new TextDecoder(name === 'us-ascii' || name === 'ascii' ? 'utf-8' : name).decode(bytes);
    } catch {
      /* unknown label: try the next */
    }
  }
  return bytes.toString('latin1');
}

/** Decodes the first bytes of a body part (they may stop in the middle of an encoded unit). */
export function decodePartial(data: Buffer, encoding: string, charset: string): string {
  let bytes = data;
  if (encoding === 'base64') {
    const clean = data.toString('latin1').replace(/[^A-Za-z0-9+/]/g, '');
    bytes = Buffer.from(clean.slice(0, clean.length - (clean.length % 4)), 'base64');
  } else if (encoding === 'quoted-printable') {
    const text = data
      .toString('latin1')
      .replace(/=\r?\n/g, '')
      .replace(/=[0-9A-Fa-f]?$/, '');
    bytes = Buffer.from(text.replace(/=([0-9A-Fa-f]{2})/g, (_m, hex: string) => String.fromCharCode(Number.parseInt(hex, 16))), 'latin1');
  }
  return decodeBytes(bytes, charset).replace(/\ufffd+$/, '');
}

export function metaFromFetch(msg: FetchMessageObject): MessageMeta {
  const env = msg.envelope ?? {};
  const headers = msg.headers ? parseHeaderBlock(msg.headers) : [];
  const date = env.date ? new Date(env.date).getTime() : NaN;
  const received = msg.internalDate ? new Date(msg.internalDate).getTime() : NaN;
  const inReplyTo = parseMessageIds(env.inReplyTo ?? '')[0] ?? '';
  const references = parseMessageIds(headerValue(headers, 'references'));
  const spam = parseServerSpam(headers);
  const auth = parseAuthResults(headers);
  const meta: MessageMeta = {
    uid: msg.uid,
    messageId: parseMessageIds(env.messageId ?? '')[0] ?? cleanText(env.messageId),
    inReplyTo,
    references,
    subject: cleanText(env.subject),
    from: toAddresses(env.from),
    to: toAddresses(env.to),
    cc: toAddresses(env.cc),
    bcc: toAddresses(env.bcc),
    replyTo: toAddresses(env.replyTo),
    date: Number.isNaN(date) ? (Number.isNaN(received) ? 0 : received) : date,
    received: Number.isNaN(received) ? (Number.isNaN(date) ? 0 : date) : received,
    size: msg.size ?? 0,
    flags: [...(msg.flags ?? [])],
    attachments: countAttachments(msg.bodyStructure),
    preview: '',
    listId: headerValue(headers, 'list-id'),
    priority: parsePriority(headers),
    cached: false,
  };
  if (auth.spf || auth.dkim || auth.dmarc) meta.auth = auth;
  if (spam.flag || spam.score !== null) meta.serverSpam = spam;
  if (headerValue(headers, 'disposition-notification-to')) meta.receipt = true;
  if (headerValue(headers, 'list-unsubscribe')) meta.unsubscribe = true;
  return meta;
}

/* ------------------------------------------------------------------ */
/* Complete messages                                                    */
/* ------------------------------------------------------------------ */

export interface ParsedAttachment {
  filename: string;
  mimeType: string;
  disposition: string;
  /** Referenced by the HTML through its Content-ID. */
  related: boolean;
  contentId: string;
  content: Buffer;
}

export interface ParsedMessage {
  headers: HeaderLine[];
  subject: string;
  from: MailAddress[];
  to: MailAddress[];
  cc: MailAddress[];
  bcc: MailAddress[];
  replyTo: MailAddress[];
  messageId: string;
  inReplyTo: string;
  references: string[];
  date: number;
  html: string;
  text: string;
  attachments: ParsedAttachment[];
}

/** The picture types the sandboxed reader shows. Every other kind of picture (SVG, TIFF, HEIC …) is a file. */
export const SHOWN_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/bmp', 'image/x-icon', 'image/vnd.microsoft.icon', 'image/avif', 'image/jpg', 'image/pjpeg', 'image/x-png', 'image/x-ms-bmp']);

/**
 * Which parts are shown in place of the text instead of being files of the message – one answer per attachment.
 *
 * Only a picture the reader can show counts, and only when the HTML body points at it. Everything else is a file,
 * a program that was given a Content-ID and put next to the pictures as well. The reader's list, the paper clip in
 * the message list and the filter rules all ask here, so nothing can be visible to one and hidden from another.
 */
export function shownInline(parsed: ParsedMessage): boolean[] {
  const referenced = new Set<string>();
  for (const match of parsed.html.matchAll(/cid:([^"'\s)>]+)/gi)) {
    const id = match[1].toLowerCase();
    referenced.add(id);
    // "cid:" addresses may be written percent-encoded (RFC 2392): "logo%40example.org".
    if (id.includes('%')) {
      try {
        referenced.add(decodeURIComponent(id));
      } catch {
        /* not an encoded id */
      }
    }
  }
  return parsed.attachments.map((a) => a.related && a.contentId !== '' && SHOWN_IMAGE_TYPES.has(a.mimeType) && referenced.has(a.contentId.toLowerCase()));
}

/** The files of a message: every part that is not shown in place. */
export function fileAttachments(parsed: ParsedMessage): ParsedAttachment[] {
  const inline = shownInline(parsed);
  return parsed.attachments.filter((_a, index) => !inline[index]);
}

function flatten(list: Address[] | Address | undefined): MailAddress[] {
  const out: MailAddress[] = [];
  const add = (entry: Address): void => {
    if (entry.group) entry.group.forEach(add);
    else if (entry.address || entry.name) out.push({ name: cleanText(entry.name), address: cleanText(entry.address).toLowerCase() });
  };
  if (Array.isArray(list)) list.forEach(add);
  else if (list) add(list);
  return out;
}

function defaultFileName(mimeType: string, index: number): string {
  const extension: Record<string, string> = { 'message/rfc822': 'eml', 'text/calendar': 'ics', 'text/plain': 'txt', 'text/html': 'html', 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'text/vcard': 'vcf' };
  return `attachment-${index + 1}.${extension[mimeType] ?? 'bin'}`;
}

/** File names come from strangers: no paths, no control characters, no trailing dots or spaces. */
export function safeFileName(name: string, fallback = 'file'): string {
  let clean = cleanText(name)
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/^\.+/, '_')
    .replace(/[. ]+$/, '');
  // Device names of Windows, also with an extension or with spaces before it ("NUL .txt" is still the device).
  if (/^(con|prn|aux|nul|com\d|lpt\d)\s*(\..*)?$/i.test(clean)) clean = `_${clean}`;
  if (clean.length > 150) {
    const dot = clean.lastIndexOf('.');
    const ext = dot > 0 && clean.length - dot <= 12 ? clean.slice(dot) : '';
    clean = clean.slice(0, 150 - ext.length) + ext;
  }
  return clean || fallback;
}

export async function parseMessage(source: Buffer): Promise<ParsedMessage> {
  const mail = await PostalMime.parse(source, { attachmentEncoding: 'arraybuffer', maxNestingDepth: 64 });
  const headers = parseHeaderBlock(source.subarray(0, Math.min(source.length, 512 * 1024)));
  const time = mail.date ? Date.parse(mail.date) : NaN;
  const attachments: ParsedAttachment[] = mail.attachments.map((a, index) => {
    const content = typeof a.content === 'string' ? Buffer.from(a.content, 'utf8') : Buffer.from(a.content as ArrayBuffer);
    const mimeType = cleanText(a.mimeType || 'application/octet-stream').toLowerCase();
    return {
      filename: safeFileName(a.filename ?? '', defaultFileName(mimeType, index)),
      mimeType,
      disposition: (a.disposition ?? '').toLowerCase(),
      related: Boolean(a.related),
      contentId: cleanText(a.contentId ?? '').replace(/^<|>$/g, ''),
      content,
    };
  });
  return {
    headers,
    subject: cleanText(mail.subject),
    from: flatten(mail.from),
    to: flatten(mail.to),
    cc: flatten(mail.cc),
    bcc: flatten(mail.bcc),
    replyTo: flatten(mail.replyTo),
    messageId: parseMessageIds(mail.messageId ?? '')[0] ?? '',
    inReplyTo: parseMessageIds(mail.inReplyTo ?? '')[0] ?? '',
    references: parseMessageIds(mail.references ?? ''),
    date: Number.isNaN(time) ? 0 : time,
    html: mail.html ?? '',
    text: mail.text ?? '',
    attachments,
  };
}

/**
 * What stands in for a message the parser refuses – parts nested absurdly deep, headers of megabytes. Such a message
 * is not opened half; the reader gets its headers, a note that says why, and can still look at the source.
 */
export function unreadableMessage(source: Buffer, reason: string): ParsedMessage {
  const headers = parseHeaderBlock(source.subarray(0, Math.min(source.length, 512 * 1024)));
  const time = Date.parse(headerValue(headers, 'date'));
  const people = (name: string): MailAddress[] => parseAddressList(headerValue(headers, name));
  return {
    headers,
    subject: headerValue(headers, 'subject'),
    from: people('from'),
    to: people('to'),
    cc: people('cc'),
    bcc: people('bcc'),
    replyTo: people('reply-to'),
    messageId: parseMessageIds(headerValue(headers, 'message-id'))[0] ?? '',
    inReplyTo: parseMessageIds(headerValue(headers, 'in-reply-to'))[0] ?? '',
    references: parseMessageIds(headerValue(headers, 'references')),
    date: Number.isNaN(time) ? 0 : time,
    html: '',
    text: `Mailfish could not take this message apart: ${cleanText(reason).slice(0, 300) || 'it is not built like a message'}.\n\nNothing of it was opened. Its source can still be looked at with "Show source".`,
    attachments: [],
  };
}

/** Builds the list entry of a message from its complete source (drafts, imported files, tests). */
export function metaFromParsed(parsed: ParsedMessage, uid: number, size: number, flags: string[], received: number): MessageMeta {
  const spam = parseServerSpam(parsed.headers);
  const auth = parseAuthResults(parsed.headers);
  const meta: MessageMeta = {
    uid,
    messageId: parsed.messageId,
    inReplyTo: parsed.inReplyTo,
    references: parsed.references,
    subject: parsed.subject,
    from: parsed.from,
    to: parsed.to,
    cc: parsed.cc,
    bcc: parsed.bcc,
    replyTo: parsed.replyTo,
    date: parsed.date || received,
    received,
    size,
    flags,
    attachments: fileAttachments(parsed).length,
    preview: makePreview(parsed.text, parsed.html),
    listId: headerValue(parsed.headers, 'list-id'),
    priority: parsePriority(parsed.headers),
    cached: true,
  };
  if (auth.spf || auth.dkim || auth.dmarc) meta.auth = auth;
  if (spam.flag || spam.score !== null) meta.serverSpam = spam;
  if (headerValue(parsed.headers, 'disposition-notification-to')) meta.receipt = true;
  if (headerValue(parsed.headers, 'list-unsubscribe')) meta.unsubscribe = true;
  return meta;
}

/* ---- the MIME tree, for the developer view ---- */

function parameter(header: string, name: string): string {
  const match = new RegExp(`;\\s*${name}\\*?=\\s*("([^"]*)"|[^;\\s]*)`, 'i').exec(header);
  return match ? (match[2] ?? match[1] ?? '') : '';
}

export function mimeTree(source: Buffer, maxDepth = 12): MimeNode | null {
  const text = source.toString('latin1');
  const build = (start: number, end: number, part: string, depth: number): MimeNode => {
    const headerEnd = (() => {
      const m = /\r?\n\r?\n/.exec(text.slice(start, Math.min(end, start + 256 * 1024)));
      return m ? start + m.index : end;
    })();
    const headers = parseHeaderBlock(text.slice(start, headerEnd));
    const bodyStart = Math.min(end, headerEnd + (text.startsWith('\r\n\r\n', headerEnd) ? 4 : 2));
    const contentType = headerValue(headers, 'content-type') || 'text/plain';
    const disposition = headerValue(headers, 'content-disposition');
    const type = contentType.split(';')[0].trim().toLowerCase() || 'text/plain';
    const node: MimeNode = {
      part: part || 'root',
      type,
      size: Math.max(0, end - bodyStart),
      encoding: headerValue(headers, 'content-transfer-encoding').toLowerCase() || '7bit',
      disposition: disposition.split(';')[0].trim().toLowerCase(),
      filename: cleanText(parameter(disposition, 'filename') || parameter(contentType, 'name')),
      charset: parameter(contentType, 'charset').toLowerCase(),
      children: [],
    };
    const boundary = parameter(contentType, 'boundary');
    if (type.startsWith('multipart/') && boundary && depth < maxDepth) {
      const marker = `--${boundary}`;
      const cuts: number[] = [];
      let at = text.indexOf(marker, bodyStart);
      let closed = -1;
      while (at >= 0 && at < end) {
        const lineStart = at === 0 || text[at - 1] === '\n';
        if (lineStart) {
          if (text.startsWith('--', at + marker.length)) {
            closed = at;
            break;
          }
          cuts.push(at);
        }
        at = text.indexOf(marker, at + marker.length);
      }
      for (let i = 0; i < cuts.length && node.children.length < 200; i++) {
        const lineEnd = text.indexOf('\n', cuts[i]);
        if (lineEnd < 0) break;
        const stop = i + 1 < cuts.length ? cuts[i + 1] : closed >= 0 ? closed : end;
        // The line break in front of a boundary belongs to the boundary, not to the part (RFC 2046).
        const last = i + 1 < cuts.length || closed >= 0 ? Math.max(lineEnd + 1, stop - (text.startsWith('\r\n', stop - 2) ? 2 : 1)) : stop;
        node.children.push(build(lineEnd + 1, last, part ? `${part}.${i + 1}` : String(i + 1), depth + 1));
      }
    } else if (type === 'message/rfc822' && depth < maxDepth) {
      node.children.push(build(bodyStart, end, part ? `${part}.1` : '1', depth + 1));
    }
    return node;
  };
  try {
    return build(0, text.length, '', 0);
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Writing messages                                                     */
/* ------------------------------------------------------------------ */

export interface OutgoingAttachment {
  filename: string;
  mimeType: string;
  content: Buffer;
  inline: boolean;
  contentId: string;
}

export interface OutgoingMessage {
  from: MailAddress;
  to: MailAddress[];
  cc: MailAddress[];
  bcc: MailAddress[];
  replyTo: MailAddress[];
  subject: string;
  /** Empty for a plain-text message. */
  html: string;
  text: string;
  attachments: OutgoingAttachment[];
  inReplyTo: string;
  references: string[];
  messageId?: string;
  date?: Date;
  /** Write the Date header in UTC instead of the local time zone. */
  utcDate: boolean;
  organization: string;
  priority: 'high' | 'normal' | 'low';
  requestReceipt: boolean;
  /** Added only when the user asked for it. */
  userAgent: string;
  extraHeaders: HeaderLine[];
}

export interface BuiltMessage {
  /** The message as it is sent: without the Bcc line. */
  raw: Buffer;
  /** The copy for Sent and Drafts: with the Bcc line. */
  rawWithBcc: Buffer;
  messageId: string;
  envelope: { from: string; to: string[] };
}

export function newMessageId(fromAddress: string): string {
  // The right-hand side is the sender's domain: no machine name, no clock, nothing about this computer.
  const domain = domainOf(fromAddress) || 'mail.invalid';
  return `<${randomBytes(18).toString('base64url')}@${domain}>`;
}

/** RFC 5322 date. Local time shows where the sender is; UTC does not. */
export function formatDate(date: Date, utc: boolean): string {
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const two = (n: number): string => String(n).padStart(2, '0');
  if (utc) {
    return `${days[date.getUTCDay()]}, ${two(date.getUTCDate())} ${months[date.getUTCMonth()]} ${date.getUTCFullYear()} ${two(date.getUTCHours())}:${two(date.getUTCMinutes())}:${two(date.getUTCSeconds())} +0000`;
  }
  const offset = -date.getTimezoneOffset();
  const sign = offset < 0 ? '-' : '+';
  const zone = `${sign}${two(Math.floor(Math.abs(offset) / 60))}${two(Math.abs(offset) % 60)}`;
  return `${days[date.getDay()]}, ${two(date.getDate())} ${months[date.getMonth()]} ${date.getFullYear()} ${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())} ${zone}`;
}

const FORBIDDEN_EXTRA = new Set(['from', 'to', 'cc', 'bcc', 'subject', 'date', 'message-id', 'mime-version', 'content-type', 'content-transfer-encoding', 'sender', 'return-path', 'received']);

export async function buildMessage(message: OutgoingMessage): Promise<BuiltMessage> {
  const messageId = message.messageId || newMessageId(message.from.address);
  const headers: { key: string; value: string }[] = [];
  if (message.organization) headers.push({ key: 'Organization', value: message.organization });
  if (message.priority === 'high') headers.push({ key: 'X-Priority', value: '1 (Highest)' }, { key: 'Importance', value: 'High' });
  if (message.priority === 'low') headers.push({ key: 'X-Priority', value: '5 (Lowest)' }, { key: 'Importance', value: 'Low' });
  if (message.requestReceipt) headers.push({ key: 'Disposition-Notification-To', value: formatAddress(message.from) });
  if (message.userAgent) headers.push({ key: 'User-Agent', value: message.userAgent });
  for (const extra of message.extraHeaders) {
    const key = extra.name.trim();
    if (!/^[A-Za-z0-9-]+$/.test(key) || FORBIDDEN_EXTRA.has(key.toLowerCase())) continue;
    headers.push({ key, value: extra.value.replace(/[\r\n]+/g, ' ').trim() });
  }
  const address = (a: MailAddress): { name: string; address: string } => ({ name: a.name, address: a.address });
  const compose = async (keepBcc: boolean): Promise<Buffer> => {
    const composer = new MailComposer({
      from: address(message.from),
      to: message.to.map(address),
      cc: message.cc.map(address),
      bcc: message.bcc.map(address),
      replyTo: message.replyTo.length ? message.replyTo.map(address) : undefined,
      subject: message.subject,
      messageId,
      inReplyTo: message.inReplyTo ? `<${message.inReplyTo}>` : undefined,
      references: message.references.length ? message.references.map((id) => `<${id}>`) : undefined,
      text: message.text,
      html: message.html || undefined,
      headers,
      attachments: message.attachments.map((a) => ({
        filename: a.filename,
        content: a.content,
        contentType: a.mimeType || 'application/octet-stream',
        contentDisposition: a.inline ? 'inline' : 'attachment',
        cid: a.inline && a.contentId ? a.contentId : undefined,
      })),
      // Lets several lines start with a dot survive and keeps long lines legal.
      textEncoding: 'quoted-printable',
      disableFileAccess: true,
      disableUrlAccess: true,
    });
    const node = composer.compile();
    node.keepBcc = keepBcc;
    node.setHeader('Date', formatDate(message.date ?? new Date(), message.utcDate));
    return node.build();
  };
  const rawWithBcc = await compose(true);
  const raw = message.bcc.length ? await compose(false) : rawWithBcc;
  return {
    raw,
    rawWithBcc,
    messageId: messageId.replace(/^<|>$/g, ''),
    envelope: { from: message.from.address, to: [...new Set([...message.to, ...message.cc, ...message.bcc].map((a) => a.address))] },
  };
}

/** A read receipt (RFC 8098), sent only when the user says so. */
export function buildReadReceipt(options: { from: MailAddress; to: string; originalMessageId: string; originalSubject: string; utcDate: boolean }): { raw: Buffer; envelope: { from: string; to: string[] } } {
  const boundary = `mdn-${randomBytes(12).toString('hex')}`;
  const messageId = newMessageId(options.from.address);
  const subject = `Read: ${options.originalSubject}`.replace(/[\r\n]+/g, ' ');
  const encodedSubject = /^[\x20-\x7e]*$/.test(subject) ? subject : `=?UTF-8?B?${Buffer.from(subject, 'utf8').toString('base64')}?=`;
  const head = [
    `From: ${/^[\x20-\x7e]*$/.test(options.from.name) ? formatAddress(options.from) : options.from.address}`,
    `To: ${options.to}`,
    `Subject: ${encodedSubject}`,
    `Date: ${formatDate(new Date(), options.utcDate)}`,
    `Message-ID: ${messageId}`,
    options.originalMessageId ? `In-Reply-To: <${options.originalMessageId}>` : '',
    options.originalMessageId ? `References: <${options.originalMessageId}>` : '',
    'MIME-Version: 1.0',
    `Content-Type: multipart/report; report-type=disposition-notification; boundary="${boundary}"`,
  ].filter(Boolean);
  const report = [`Final-Recipient: rfc822;${options.from.address}`, options.originalMessageId ? `Original-Message-ID: <${options.originalMessageId}>` : '', 'Disposition: manual-action/MDN-sent-manually; displayed'].filter(Boolean);
  const body = [
    `--${boundary}`,
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    `Your message was displayed to ${options.from.address}.`,
    'This is no guarantee that the message was read or understood.',
    '',
    `--${boundary}`,
    'Content-Type: message/disposition-notification',
    '',
    ...report,
    '',
    `--${boundary}--`,
    '',
  ];
  return { raw: Buffer.from([...head, '', ...body].join('\r\n'), 'utf8'), envelope: { from: options.from.address, to: [options.to] } };
}
