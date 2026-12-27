/*
 * Mailfish – vCard reading and writing (versions 2.1, 3.0 and 4.0).
 *
 * A contact that comes from a server is never rebuilt from scratch: the properties Mailfish
 * shows are replaced, everything else – instant-messaging handles, keys, custom fields of other
 * programs – stays exactly as it was. Synchronising must not lose what Mailfish does not know.
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { randomUUID } from 'node:crypto';
import type { Contact, ContactPostal, ContactValue } from '../../shared/types';

export interface VCardProperty {
  group: string;
  /** Upper case. */
  name: string;
  /** Parameter names upper case, values as written. */
  params: Record<string, string[]>;
  /** The raw value, escapes included. */
  value: string;
}

export type VCard = VCardProperty[];

/** Properties Mailfish reads and writes; all others pass through untouched. */
const MANAGED = new Set(['FN', 'N', 'NICKNAME', 'ORG', 'TITLE', 'EMAIL', 'TEL', 'ADR', 'URL', 'BDAY', 'ANNIVERSARY', 'X-ANNIVERSARY', 'NOTE', 'CATEGORIES', 'REV']);

export function unescapeText(value: string): string {
  return value.replace(/\\([nN,;\\:])/g, (_m, c: string) => (c === 'n' || c === 'N' ? '\n' : c));
}

export function escapeText(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');
}

/** Splits a structured value ("a;b;c" or "a,b") at separators that are not escaped. */
export function splitValue(value: string, separator: ';' | ','): string[] {
  const parts: string[] = [];
  let current = '';
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === '\\' && i + 1 < value.length) {
      current += ch + value[++i];
    } else if (ch === separator) {
      parts.push(current);
      current = '';
    } else current += ch;
  }
  parts.push(current);
  return parts.map(unescapeText);
}

function decodeQuotedPrintable(value: string, charset: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < value.length; i++) {
    if (value[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(value.slice(i + 1, i + 3))) {
      bytes.push(Number.parseInt(value.slice(i + 1, i + 3), 16));
      i += 2;
    } else bytes.push(value.charCodeAt(i) & 0xff);
  }
  try {
    return new TextDecoder(charset || 'utf-8').decode(Uint8Array.from(bytes));
  } catch {
    return Buffer.from(bytes).toString('utf8');
  }
}

function parseLine(line: string): VCardProperty | null {
  // name and parameters end at the first colon that is not inside quotes
  let inQuotes = false;
  let colon = -1;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '"') inQuotes = !inQuotes;
    else if (line[i] === ':' && !inQuotes) {
      colon = i;
      break;
    }
  }
  if (colon <= 0) return null;
  const head = line.slice(0, colon);
  let value = line.slice(colon + 1);
  const parts: string[] = [];
  let current = '';
  inQuotes = false;
  for (const ch of head) {
    if (ch === '"') inQuotes = !inQuotes;
    if (ch === ';' && !inQuotes) {
      parts.push(current);
      current = '';
    } else current += ch;
  }
  parts.push(current);
  let name = parts[0].trim();
  let group = '';
  const dot = name.lastIndexOf('.');
  if (dot > 0) {
    group = name.slice(0, dot);
    name = name.slice(dot + 1);
  }
  if (!/^[A-Za-z0-9-]+$/.test(name)) return null;
  const params: Record<string, string[]> = {};
  for (const raw of parts.slice(1)) {
    const eq = raw.indexOf('=');
    // vCard 2.1 writes bare types: TEL;WORK;VOICE
    const key = (eq < 0 ? 'TYPE' : raw.slice(0, eq)).trim().toUpperCase();
    const text = eq < 0 ? raw : raw.slice(eq + 1);
    // A quoted value may hold commas of its own; only the list of types is split inside quotes as well (TYPE="voice,cell").
    const values = (key === 'TYPE' ? text.split(',') : text.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/))
      .map((v) => v.trim().replace(/^"|"$/g, ''))
      .filter(Boolean);
    if (!key) continue;
    (params[key] ??= []).push(...values);
  }
  if ((params.ENCODING ?? []).some((e) => e.toUpperCase() === 'QUOTED-PRINTABLE')) {
    value = decodeQuotedPrintable(value, params.CHARSET?.[0] ?? 'utf-8');
    delete params.ENCODING;
    delete params.CHARSET;
  }
  return { group, name: name.toUpperCase(), params, value };
}

/** Reads every card of a .vcf text. Broken lines are skipped, not fatal. */
export function parseVCards(text: string): VCard[] {
  const cards: VCard[] = [];
  // Unfold: a line that starts with a space or tab continues the previous one. Quoted-printable continues after "=".
  const unfolded = text
    .replace(/\r\n?/g, '\n')
    .replace(/=\n(?=[^\n]*\n)/g, (m, offset: number, whole: string) => {
      // The value may already run over several lines: the encoding is named on the first of them.
      let start = whole.lastIndexOf('\n', offset - 1) + 1;
      while (start > 1 && whole[start - 2] === '=') start = whole.lastIndexOf('\n', start - 2) + 1;
      return /ENCODING=QUOTED-PRINTABLE/i.test(whole.slice(start, offset)) ? '' : m;
    })
    .replace(/\n[ \t]/g, '');
  let current: VCard | null = null;
  let depth = 0;
  for (const line of unfolded.split('\n')) {
    if (!line.trim()) continue;
    const upper = line.trim().toUpperCase();
    if (upper === 'BEGIN:VCARD') {
      depth++;
      if (depth === 1) current = [];
      continue;
    }
    if (upper === 'END:VCARD') {
      depth = Math.max(0, depth - 1);
      if (depth === 0 && current) {
        cards.push(current);
        current = null;
      }
      continue;
    }
    if (!current || depth !== 1) continue;
    const property = parseLine(line);
    if (property) current.push(property);
  }
  return cards;
}

function foldLine(line: string): string {
  const bytes = Buffer.from(line, 'utf8');
  if (bytes.length <= 75) return line;
  const out: string[] = [];
  let rest = line;
  let first = true;
  while (Buffer.byteLength(rest, 'utf8') > (first ? 75 : 74)) {
    let cut = first ? 75 : 74;
    // Never cut inside a character.
    while (Buffer.byteLength(rest.slice(0, cut), 'utf8') > (first ? 75 : 74)) cut--;
    if (cut > 0 && /[\ud800-\udbff]/.test(rest[cut - 1])) cut--;
    out.push((first ? '' : ' ') + rest.slice(0, cut));
    rest = rest.slice(cut);
    first = false;
  }
  out.push((first ? '' : ' ') + rest);
  return out.join('\r\n');
}

export function serializeVCard(card: VCard): string {
  const lines = ['BEGIN:VCARD'];
  const version = card.find((p) => p.name === 'VERSION')?.value ?? '3.0';
  lines.push(`VERSION:${version}`);
  for (const p of card) {
    if (p.name === 'VERSION' || p.name === 'BEGIN' || p.name === 'END') continue;
    let head = p.group ? `${p.group}.${p.name}` : p.name;
    for (const [key, values] of Object.entries(p.params)) {
      if (!values.length) continue;
      const text = values.map((v) => (/[;:,"]/.test(v) ? `"${v.replace(/"/g, '')}"` : v)).join(',');
      head += `;${key}=${text}`;
    }
    lines.push(foldLine(`${head}:${p.value.replace(/\r?\n/g, '\\n')}`));
  }
  lines.push('END:VCARD');
  return `${lines.join('\r\n')}\r\n`;
}

function types(p: VCardProperty): string[] {
  return (p.params.TYPE ?? []).map((t) => t.toLowerCase());
}

function mainType(p: VCardProperty, known: string[]): string {
  const all = types(p).filter((t) => t !== 'pref' && t !== 'internet' && t !== 'voice');
  return all.find((t) => known.includes(t)) ?? all[0] ?? 'other';
}

/**
 * A telephone number has a place (home, work) and a kind (mobile, fax, pager) – Nextcloud and most address books offer
 * "Work mobile" or "Fax home". Both are kept, as "work,cell": one of them alone would lose the other on the next save.
 */
function phoneType(p: VCardProperty): string {
  const all = types(p).filter((t) => t !== 'pref' && t !== 'voice');
  const place = all.find((t) => t === 'home' || t === 'work');
  const kind = all.find((t) => t === 'cell' || t === 'fax' || t === 'pager');
  if (place && kind) return `${place},${kind}`;
  return kind ?? place ?? all[0] ?? 'other';
}

function isPref(p: VCardProperty): boolean {
  return types(p).includes('pref') || (p.params.PREF ?? []).some((v) => v === '1');
}

function first(card: VCard, name: string): VCardProperty | undefined {
  return card.find((p) => p.name === name);
}

function cleanDate(value: string): string {
  const v = value.trim();
  const compact = /^(\d{4})(\d{2})(\d{2})/.exec(v);
  if (compact) return `${compact[1]}-${compact[2]}-${compact[3]}`;
  const dashed = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  if (dashed) return dashed[0];
  const yearless = /^--(\d{2})-?(\d{2})/.exec(v);
  if (yearless) return `--${yearless[1]}-${yearless[2]}`;
  return '';
}

/** The fields Mailfish shows, read from a card. */
export function contactFromVCard(card: VCard): Omit<Contact, 'id' | 'bookId' | 'favorite' | 'usageCount' | 'lastUsedAt' | 'pending'> {
  const n = splitValue(first(card, 'N')?.value ?? '', ';').map((part) => part.replace(/,/g, ' ').trim());
  const org = splitValue(first(card, 'ORG')?.value ?? '', ';');
  const emails: ContactValue[] = card
    .filter((p) => p.name === 'EMAIL' && p.value.trim())
    .map((p) => ({ value: unescapeText(p.value).trim(), type: mainType(p, ['home', 'work', 'other']), pref: isPref(p) }));
  const phones: ContactValue[] = card
    .filter((p) => p.name === 'TEL' && p.value.trim())
    .map((p) => ({ value: unescapeText(p.value).trim().replace(/^tel:/i, ''), type: phoneType(p), pref: isPref(p) }));
  const addresses: ContactPostal[] = card
    .filter((p) => p.name === 'ADR')
    .map((p) => {
      const a = splitValue(p.value, ';');
      return { type: mainType(p, ['home', 'work', 'other']), street: [a[2], a[1], a[0]].filter((x) => x?.trim()).join('\n'), city: a[3] ?? '', region: a[4] ?? '', postalCode: a[5] ?? '', country: a[6] ?? '' };
    })
    .filter((a) => a.street || a.city || a.region || a.postalCode || a.country);
  const urls: ContactValue[] = card
    .filter((p) => p.name === 'URL' && p.value.trim())
    .map((p) => ({ value: unescapeText(p.value).trim(), type: mainType(p, ['home', 'work', 'other']), pref: isPref(p) }));
  const categories = card
    .filter((p) => p.name === 'CATEGORIES')
    .flatMap((p) => splitValue(p.value, ','))
    .map((c) => c.trim())
    .filter(Boolean);
  const firstName = n[1] ?? '';
  const lastName = n[0] ?? '';
  let fullName = unescapeText(first(card, 'FN')?.value ?? '').trim();
  if (!fullName) fullName = [n[3], firstName, n[2], lastName, n[4]].filter(Boolean).join(' ').trim() || unescapeText(org[0] ?? '') || emails[0]?.value || '';
  const photo = first(card, 'PHOTO');
  return {
    uid: unescapeText(first(card, 'UID')?.value ?? '').trim(),
    fullName,
    prefix: n[3] ?? '',
    firstName,
    middleName: n[2] ?? '',
    lastName,
    suffix: n[4] ?? '',
    nickname: splitValue(first(card, 'NICKNAME')?.value ?? '', ',')[0] ?? '',
    organization: org[0] ?? '',
    department: org[1] ?? '',
    title: unescapeText(first(card, 'TITLE')?.value ?? ''),
    emails,
    phones,
    addresses,
    urls,
    birthday: cleanDate(first(card, 'BDAY')?.value ?? ''),
    anniversary: cleanDate((first(card, 'ANNIVERSARY') ?? first(card, 'X-ANNIVERSARY'))?.value ?? ''),
    notes: unescapeText(first(card, 'NOTE')?.value ?? ''),
    categories: [...new Set(categories)],
    hasPhoto: Boolean(photo && photoFromVCard(card)),
    updatedAt: unescapeText(first(card, 'REV')?.value ?? ''),
  };
}

/** Writes the fields of a contact into a card; `existing` keeps everything Mailfish does not manage. */
export function contactToVCard(contact: Omit<Contact, 'id' | 'bookId' | 'favorite' | 'usageCount' | 'lastUsedAt' | 'pending' | 'hasPhoto'>, existing: VCard | null): VCard {
  const version = existing?.find((p) => p.name === 'VERSION')?.value ?? '3.0';
  const v4 = version.startsWith('4');
  const kept = (existing ?? []).filter((p) => !MANAGED.has(p.name) && p.name !== 'VERSION' && p.name !== 'UID' && p.name !== 'PRODID');
  const card: VCard = [{ group: '', name: 'VERSION', params: {}, value: version }];
  const add = (name: string, value: string, params: Record<string, string[]> = {}): void => {
    card.push({ group: '', name, params, value });
  };
  const typed = (value: ContactValue | ContactPostal, extra: string[] = []): Record<string, string[]> => {
    const list = [...extra];
    // "work,cell" is written as two types.
    for (const part of (value.type ?? '').split(',').map((t) => t.trim()).filter((t) => /^[A-Za-z0-9-]{1,40}$/.test(t) && t.toLowerCase() !== 'other')) list.push(v4 ? part.toLowerCase() : part.toUpperCase());
    const params: Record<string, string[]> = {};
    if ('pref' in value && value.pref) {
      if (v4) params.PREF = ['1'];
      else list.push('PREF');
    }
    if (list.length) params.TYPE = list;
    return params;
  };
  add('UID', escapeText(contact.uid || randomUUID()));
  add('FN', escapeText(contact.fullName || [contact.firstName, contact.lastName].filter(Boolean).join(' ') || contact.organization || contact.emails[0]?.value || 'Unnamed'));
  add('N', [contact.lastName, contact.firstName, contact.middleName, contact.prefix, contact.suffix].map(escapeText).join(';'));
  if (contact.nickname) add('NICKNAME', escapeText(contact.nickname));
  if (contact.organization || contact.department) add('ORG', [contact.organization, contact.department].filter((x, i) => i === 0 || x).map(escapeText).join(';'));
  if (contact.title) add('TITLE', escapeText(contact.title));
  for (const email of contact.emails) if (email.value.trim()) add('EMAIL', escapeText(email.value.trim()), typed(email, v4 ? [] : ['INTERNET']));
  for (const phone of contact.phones) if (phone.value.trim()) add('TEL', escapeText(phone.value.trim()), typed(phone));
  for (const a of contact.addresses) {
    if (!(a.street || a.city || a.region || a.postalCode || a.country)) continue;
    add('ADR', ['', '', a.street, a.city, a.region, a.postalCode, a.country].map(escapeText).join(';'), typed(a));
  }
  for (const url of contact.urls) if (url.value.trim()) add('URL', v4 ? url.value.trim() : escapeText(url.value.trim()).replace(/\\,/g, ','), typed(url));
  if (contact.birthday) add('BDAY', v4 ? contact.birthday.replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$1$2$3').replace(/^--(\d{2})-(\d{2})$/, '--$1$2') : contact.birthday);
  if (contact.anniversary) add(v4 ? 'ANNIVERSARY' : 'X-ANNIVERSARY', v4 ? contact.anniversary.replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$1$2$3').replace(/^--(\d{2})-(\d{2})$/, '--$1$2') : contact.anniversary);
  if (contact.notes) add('NOTE', escapeText(contact.notes));
  if (contact.categories.length) add('CATEGORIES', contact.categories.map(escapeText).join(','));
  add('REV', new Date().toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/[-:]/g, ''));
  card.push(...kept);
  return card;
}

const PHOTO_TYPES: Record<string, string> = { jpeg: 'image/jpeg', jpg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp' };

/** The embedded picture of a card. Pictures that are only linked are never fetched. */
export function photoFromVCard(card: VCard): { mimeType: string; content: Buffer } | null {
  const photo = first(card, 'PHOTO');
  if (!photo) return null;
  const value = photo.value.trim();
  const dataUri = /^data:(image\/[a-z0-9.+-]+);base64[,;](.+)$/i.exec(value.replace(/\\,/g, ',').replace(/\s+/g, ''));
  if (dataUri) {
    const content = Buffer.from(dataUri[2], 'base64');
    return content.length ? { mimeType: dataUri[1].toLowerCase(), content } : null;
  }
  const encoded = (photo.params.ENCODING ?? []).some((e) => ['b', 'base64'].includes(e.toLowerCase()));
  if (!encoded) return null;
  const kind = (photo.params.TYPE?.[0] ?? 'jpeg').toLowerCase().replace(/^image\//, '');
  const content = Buffer.from(value.replace(/\s+/g, ''), 'base64');
  return content.length ? { mimeType: PHOTO_TYPES[kind] ?? 'image/jpeg', content } : null;
}

export function setPhoto(card: VCard, photo: { mimeType: string; content: Buffer } | null): VCard {
  const without = card.filter((p) => p.name !== 'PHOTO');
  if (!photo) return without;
  const version = card.find((p) => p.name === 'VERSION')?.value ?? '3.0';
  const base64 = photo.content.toString('base64');
  if (version.startsWith('4')) return [...without, { group: '', name: 'PHOTO', params: {}, value: `data:${photo.mimeType};base64,${base64}` }];
  return [...without, { group: '', name: 'PHOTO', params: { ENCODING: ['b'], TYPE: [photo.mimeType.replace(/^image\//, '').toUpperCase()] }, value: base64 }];
}
