/*
 * Mailfish – reading the files of a Thunderbird profile: the preferences, the message filters and
 * the names of folders. Nothing here touches the disk; everything takes text and returns data.
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import type { FilterAction, FilterCondition, FilterGroup, FilterNode, FilterOp } from '../../shared/types';

/* ------------------------------------------------------------------ */
/* prefs.js                                                             */
/* ------------------------------------------------------------------ */

export type Prefs = Map<string, string | number | boolean>;

/** Reads the lines `user_pref("name", value);`. The file is never run as the script it looks like. */
export function parsePrefs(text: string): Prefs {
  const prefs: Prefs = new Map();
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*user_pref\(\s*"((?:[^"\\]|\\.)*)"\s*,\s*(.+?)\s*\)\s*;\s*$/.exec(line);
    if (!m) continue;
    const name = unquote(m[1]);
    const raw = m[2];
    if (raw === 'true' || raw === 'false') prefs.set(name, raw === 'true');
    else if (/^-?\d+$/.test(raw)) prefs.set(name, Number(raw));
    else if (/^"(?:[^"\\]|\\.)*"$/.test(raw)) prefs.set(name, unquote(raw.slice(1, -1)));
  }
  return prefs;
}

function unquote(text: string): string {
  return text.replace(/\\(?:x([0-9a-f]{2})|u([0-9a-f]{4})|(.))/gi, (_all, hex: string, unicode: string, char: string) => {
    if (hex || unicode) return String.fromCharCode(Number.parseInt(hex || unicode, 16));
    return char === 'n' ? '\n' : char === 'r' ? '\r' : char === 't' ? '\t' : char;
  });
}

export const prefText = (prefs: Prefs, name: string): string => {
  const value = prefs.get(name);
  return value === undefined ? '' : String(value).trim();
};
export const prefNumber = (prefs: Prefs, name: string, fallback: number): number => {
  const value = Number(prefs.get(name) ?? fallback);
  return Number.isFinite(value) ? value : fallback;
};
export const prefFlag = (prefs: Prefs, name: string, fallback: boolean): boolean => {
  const value = prefs.get(name);
  return typeof value === 'boolean' ? value : fallback;
};
export const prefList = (prefs: Prefs, name: string): string[] => [...new Set(prefText(prefs, name).split(',').map((part) => part.trim()).filter(Boolean))];

/* ------------------------------------------------------------------ */
/* profiles.ini                                                         */
/* ------------------------------------------------------------------ */

export interface ProfileEntry {
  name: string;
  path: string;
  relative: boolean;
  isDefault: boolean;
}

export function parseProfilesIni(text: string): ProfileEntry[] {
  const sections: { title: string; values: Record<string, string> }[] = [];
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const head = /^\s*\[([^\]]+)\]\s*$/.exec(line);
    if (head) sections.push({ title: head[1], values: {} });
    const pair = /^\s*([^=;#[\s]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (pair && sections.length) sections[sections.length - 1].values[pair[1].toLowerCase()] = pair[2];
  }
  // Newer versions note the profile of every installation in an [Install…] section; it counts more than "Default=1".
  const installed = new Set(sections.filter((s) => /^Install/i.test(s.title)).map((s) => s.values.default).filter(Boolean));
  return sections
    .filter((s) => /^Profile\d+$/i.test(s.title) && s.values.path)
    .map((s) => ({ name: s.values.name || s.values.path, path: s.values.path, relative: s.values.isrelative !== '0', isDefault: installed.size ? installed.has(s.values.path) : s.values.default === '1' }));
}

/* ------------------------------------------------------------------ */
/* Folder addresses                                                     */
/* ------------------------------------------------------------------ */

/** IMAP writes folder names in a modified UTF-7 (RFC 3501, 5.1.3): "Entw&APw-rfe". */
export function decodeFolderName(name: string): string {
  return name.replace(/&([A-Za-z0-9+,]*)-/g, (_all, code: string) => {
    if (!code) return '&';
    const bytes = Buffer.from(code.replace(/,/g, '/'), 'base64');
    let out = '';
    for (let i = 0; i + 1 < bytes.length; i += 2) out += String.fromCharCode(bytes.readUInt16BE(i));
    return out;
  });
}

export interface FolderAddress {
  user: string;
  host: string;
  path: string;
}

const percentDecode = (text: string): string => {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
};

/** Takes "imap://user%40example.org@imap.example.org/INBOX/Lists" apart; null for folders on the computer. */
export function parseFolderUri(uri: string): FolderAddress | null {
  const m = /^imap:\/\/([^/]*)@([^/@]+)\/(.+)$/i.exec(uri.trim());
  if (!m) return null;
  const path = m[3]
    .split('/')
    .map((part) => decodeFolderName(percentDecode(part)))
    .join('/');
  return path ? { user: percentDecode(m[1]).toLowerCase(), host: percentDecode(m[2]).toLowerCase(), path } : null;
}

/* ------------------------------------------------------------------ */
/* msgFilterRules.dat                                                   */
/* ------------------------------------------------------------------ */

export interface RawFilter {
  name: string;
  enabled: boolean;
  type: number;
  actions: { name: string; value: string }[];
  condition: string;
}

/** The text between the outer quotes of a line: `\"` stands for a quote, `\\` protects the character after it. */
function lineValue(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] !== '\\' || i + 1 >= raw.length) out += raw[i];
    else if (raw[i + 1] === '"') {
      out += '"';
      i++;
    } else if (raw[i + 1] === '\\') {
      out += '\\';
      if (raw[i + 2] === '\\' && raw[i + 3] === '"') {
        // Written by newer versions: a protected backslash followed by a protected quote.
        out += '"';
        i += 3;
      } else if (raw[i + 2] !== undefined) {
        out += raw[i + 2];
        i += 2;
      } else i++;
    } else out += raw[i];
  }
  return out;
}

export function parseFilterFile(text: string): RawFilter[] {
  const filters: RawFilter[] = [];
  let current: RawFilter | null = null;
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const m = /^\s*(\w+)="(.*)"\s*$/.exec(line);
    if (!m) continue;
    const value = lineValue(m[2]);
    if (m[1] === 'name') {
      current = { name: value, enabled: true, type: 17, actions: [], condition: '' };
      filters.push(current);
    } else if (!current) continue;
    else if (m[1] === 'enabled') current.enabled = value !== 'no';
    else if (m[1] === 'type') current.type = Number(value) || 0;
    else if (m[1] === 'action') current.actions.push({ name: value, value: '' });
    else if (m[1] === 'actionValue' && current.actions.length) current.actions[current.actions.length - 1].value = value;
    else if (m[1] === 'condition') current.condition = value;
  }
  return filters;
}

interface Term {
  joined: 'AND' | 'OR';
  attribute: string;
  custom: boolean;
  op: string;
  value: string;
}

/** Splits `AND (from,contains,anna) AND (subject,is,"a, (b)")`; null when the text is not understood. */
export function parseTerms(text: string): Term[] | null {
  const terms: Term[] = [];
  let at = 0;
  const quoted = (): string => {
    let out = '';
    for (at++; at < text.length && text[at] !== '"'; at++) {
      if (text[at] === '\\' && text[at + 1] === '"') at++;
      out += text[at];
    }
    at++;
    return out;
  };
  while (at < text.length) {
    const head = /^\s*(AND|OR)\s*\(/.exec(text.slice(at));
    if (!head) return text.slice(at).trim() === '' && terms.length ? terms : null;
    at += head[0].length;
    const custom = text[at] === '"';
    let attribute: string;
    if (custom) {
      attribute = quoted();
      if (text[at] !== ',') return null;
    } else {
      const comma = text.indexOf(',', at);
      if (comma < 0) return null;
      attribute = text.slice(at, comma).trim();
      at = comma;
    }
    const next = text.indexOf(',', at + 1);
    if (next < 0) return null;
    const op = text.slice(at + 1, next).trim();
    at = next + 1;
    let value: string;
    if (text[at] === '"') {
      value = quoted();
      if (text[at] !== ')') return null;
    } else {
      const end = text.indexOf(')', at);
      if (end < 0) return null;
      value = text.slice(at, end);
      at = end;
    }
    at++;
    terms.push({ joined: head[1] as 'AND' | 'OR', attribute, custom, op, value });
  }
  return terms.length ? terms : null;
}

/* ------------------------------------------------------------------ */
/* Turning a filter into a rule                                         */
/* ------------------------------------------------------------------ */

const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

const TEXT_OPS: Record<string, FilterOp> = {
  contains: 'contains',
  "doesn't contain": 'notContains',
  is: 'is',
  "isn't": 'isNot',
  'begins with': 'startsWith',
  'ends with': 'endsWith',
  'is empty': 'notExists',
  "isn't empty": 'exists',
  matches: 'matches',
  "doesn't match": 'notMatches',
};
const NEGATIVE = new Set(["doesn't contain", "isn't", "isn't in ab", 'is empty', "doesn't match"]);
const ADDRESS_FIELDS: Record<string, FilterCondition['field']> = { from: 'from', to: 'to', cc: 'cc', 'to or cc': 'recipients' };
const PRIORITIES = ['highest', 'high', 'normal', 'low', 'lowest'];

const condition = (field: FilterCondition['field'], op: FilterOp, value = '', header?: string): FilterCondition => ({ kind: 'condition', id: '', field, op, value, ...(header ? { header } : {}) });
const groupOf = (match: FilterGroup['match'], children: FilterNode[]): FilterGroup => ({ kind: 'group', id: '', match, children });

function addressCondition(field: FilterCondition['field'], op: string, value: string): FilterNode | null {
  const v = value.trim();
  switch (op) {
    case 'contains':
      return condition(field, 'contains', value);
    case "doesn't contain":
      return condition(field, 'notContains', value);
    case 'is':
    case "isn't":
      // Thunderbird compares the name or the address, Mailfish the address.
      if (v.includes('@') && !/\s/.test(v)) return condition(field, op === 'is' ? 'is' : 'isNot', v);
      return condition(field, op === 'is' ? 'matches' : 'notMatches', `^"?${escapeRegex(v)}"?( <|$)`);
    case 'begins with':
      return condition(field, 'matches', `(^|<)${escapeRegex(v)}`);
    case 'ends with':
      return condition(field, 'matches', `${escapeRegex(v)}(>$|$| <)`);
    case 'is empty':
      return condition(field, 'notMatches', '.');
    case "isn't empty":
      return condition(field, 'matches', '.');
    case 'matches':
    case "doesn't match":
      return condition(field, op === 'matches' ? 'matches' : 'notMatches', value);
    default:
      return null;
  }
}

function termToNode(term: Term): FilterNode | null {
  const { attribute, op, value } = term;
  if (term.custom) {
    const mapped = TEXT_OPS[op];
    return mapped ? condition('header', mapped, value, attribute) : null;
  }
  if (attribute === 'from in ab' || (attribute === 'from' && (op === 'is in ab' || op === "isn't in ab"))) return condition('senderKnown', op === "isn't in ab" ? 'isFalse' : 'isTrue');
  if (ADDRESS_FIELDS[attribute]) return addressCondition(ADDRESS_FIELDS[attribute], op, value);
  if (attribute === 'all addresses') {
    const from = addressCondition('from', op, value);
    const to = addressCondition('recipients', op, value);
    return from && to ? groupOf(NEGATIVE.has(op) ? 'all' : 'any', [from, to]) : null;
  }
  const number = Number(value.trim().replace(',', '.'));
  switch (attribute) {
    case 'subject':
    case 'body':
      return TEXT_OPS[op] ? condition(attribute, TEXT_OPS[op], value) : null;
    case 'tag': {
      if (op === 'is empty' || op === "isn't empty") return condition('keyword', TEXT_OPS[op]);
      if (op === 'contains' || op === 'is') return condition('keyword', 'is', value.trim());
      return op === "doesn't contain" || op === "isn't" ? condition('keyword', 'isNot', value.trim()) : null;
    }
    case 'size':
    case 'age in days': {
      const field = attribute === 'size' ? 'size' : 'ageDays';
      if (value.trim() === '' || !Number.isFinite(number)) return null;
      return op === 'is greater than' ? condition(field, 'gt', String(number)) : op === 'is less than' ? condition(field, 'lt', String(number)) : null;
    }
    case 'priority': {
      const level = PRIORITIES.indexOf(value.trim().toLowerCase()) + 1;
      if (!level) return null;
      if (op === 'is') return condition('priority', 'is', String(level));
      if (op === "isn't") return groupOf('none', [condition('priority', 'is', String(level))]);
      return op === 'is higher than' ? condition('priority', 'lt', String(level)) : op === 'is lower than' ? condition('priority', 'gt', String(level)) : null;
    }
    case 'has attachment status':
      return op === 'is' ? condition('attachmentCount', 'gt', '0') : op === "isn't" ? condition('attachmentCount', 'lt', '1') : null;
    default:
      return null;
  }
}

export interface TranslatedFilter {
  name: string;
  enabled: boolean;
  root: FilterGroup;
  actions: FilterAction[];
  /** What Mailfish cannot do; such a rule is switched off so that nobody relies on half of it. */
  missing: string[];
}

/** A Thunderbird filter as a Mailfish rule, or the reason why there is no equivalent. */
export function translateFilter(raw: RawFilter, own: (address: FolderAddress) => boolean): TranslatedFilter | { name: string; reason: string } {
  const name = (raw.name.trim() || 'Filter from Thunderbird').slice(0, 200);
  const no = (reason: string): { name: string; reason: string } => ({ name, reason });

  let root: FilterGroup;
  if (/^\s*ALL\s*$/i.test(raw.condition)) root = groupOf('all', [condition('size', 'gt', '-1')]);
  else {
    const terms = parseTerms(raw.condition);
    if (!terms) return no('its conditions could not be read');
    // Leaving one condition out would let the rule catch other messages than before, so it is all or nothing.
    const children: FilterNode[] = [];
    for (const term of terms) {
      const node = termToNode(term);
      if (!node) return no(`Mailfish has no condition like “${term.attribute} ${term.op}${term.value ? ` ${term.value}` : ''}”`.slice(0, 200));
      children.push(node);
    }
    root = groupOf(terms[terms.length - 1].joined === 'OR' ? 'any' : 'all', children);
  }

  const actions: FilterAction[] = [];
  const missing: string[] = [];
  for (const action of raw.actions) {
    switch (action.name) {
      case 'Move to folder':
      case 'Copy to folder': {
        const target = parseFolderUri(action.value);
        if (target && own(target)) actions.push({ type: action.name === 'Move to folder' ? 'move' : 'copy', folder: target.path });
        else missing.push(`${action.name === 'Move to folder' ? 'moving' : 'copying'} to a folder ${target ? 'of another account' : 'on this computer'}`);
        break;
      }
      case 'Mark read':
        actions.push({ type: 'markRead' });
        break;
      case 'Mark flagged':
        actions.push({ type: 'flag' });
        break;
      case 'Delete':
        actions.push({ type: 'trash' });
        break;
      case 'AddTag':
        actions.push({ type: 'tag', keyword: action.value.trim() });
        break;
      case 'Label':
        if (/^[1-5]$/.test(action.value.trim())) actions.push({ type: 'tag', keyword: `$label${action.value.trim()}` });
        break;
      case 'JunkScore':
        actions.push({ type: Number(action.value) >= 50 ? 'junk' : 'notJunk' });
        break;
      case 'Stop execution':
        actions.push({ type: 'stop' });
        break;
      default:
        missing.push(`“${action.name}”`);
    }
  }
  if (!actions.some((a) => a.type !== 'stop')) return no(missing.length ? `Mailfish cannot do this: ${missing.join(', ')}` : 'it does nothing');
  // 1 = new mail, 32 = new mail after the junk check, 256 = from time to time. The rest runs by hand, on sending or on archiving.
  if (!(raw.type & (1 | 32 | 256))) missing.push('running only by hand, on sending or on archiving');
  return { name, enabled: raw.enabled && !missing.length, root, actions, missing };
}
