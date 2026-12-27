/*
 * Mailfish – the search language of the search field.
 *
 *   invoice                    words are looked for in subject, sender, recipients and the preview text
 *   "annual report"            a phrase
 *   from:alice to:bob cc:carol subject:hello body:text
 *   has:attachment  is:unread|read|flagged|answered|forwarded|draft|junk|known
 *   tag:work   list:announce   in:Archive   account:work
 *   after:2026-01-01  before:2026-02-01  on:2026-01-15  newer:7d  older:6m
 *   larger:5M  smaller:200K
 *   -from:newsletter           a minus in front excludes
 *   from:alice OR from:bob     alternatives
 *
 * The same parsed query filters the local cache and is translated into an IMAP SEARCH
 * for "search on the server".
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */

export type TermField = 'any' | 'from' | 'to' | 'cc' | 'subject' | 'body' | 'has' | 'is' | 'tag' | 'list' | 'in' | 'account' | 'after' | 'before' | 'on' | 'larger' | 'smaller' | 'header';

export interface Term {
  field: TermField;
  value: string;
  negate: boolean;
  /** Parsed number for dates (milliseconds) and sizes (bytes). */
  number?: number;
  /** Header name for header:Name:value. */
  header?: string;
}

export interface ParsedQuery {
  /** Every group must match; inside a group one term is enough. */
  groups: Term[][];
  errors: string[];
  empty: boolean;
}

/** What the local matcher needs to know about a message. */
export interface Searchable {
  subject: string;
  from: { name: string; address: string }[];
  to: { name: string; address: string }[];
  cc: { name: string; address: string }[];
  preview: string;
  date: number;
  size: number;
  flags: string[];
  attachments: number;
  listId: string;
  known?: boolean;
  folder?: string;
  accountName?: string;
  /** Lower-case names of the tags the flags stand for. */
  tagNames?: string[];
}

const ALIASES: Record<string, TermField> = {
  from: 'from',
  f: 'from',
  sender: 'from',
  to: 'to',
  t: 'to',
  cc: 'cc',
  subject: 'subject',
  s: 'subject',
  body: 'body',
  text: 'body',
  has: 'has',
  is: 'is',
  tag: 'tag',
  label: 'tag',
  keyword: 'tag',
  list: 'list',
  in: 'in',
  folder: 'in',
  account: 'account',
  after: 'after',
  since: 'after',
  before: 'before',
  until: 'before',
  on: 'on',
  date: 'on',
  newer: 'after',
  older: 'before',
  larger: 'larger',
  bigger: 'larger',
  smaller: 'smaller',
  header: 'header',
};

const IS_VALUES = ['unread', 'read', 'seen', 'unseen', 'flagged', 'starred', 'unflagged', 'answered', 'replied', 'unanswered', 'forwarded', 'draft', 'junk', 'spam', 'known', 'unknown', 'deleted'];
const HAS_VALUES = ['attachment', 'attachments', 'file', 'files', 'tag', 'tags'];

function tokenize(text: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quoted = false;
  for (const ch of text) {
    if (ch === '"') {
      quoted = !quoted;
      current += ch;
    } else if (!quoted && /\s/.test(ch)) {
      if (current) tokens.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  if (current) tokens.push(current);
  return tokens;
}

function unquote(value: string): string {
  return value.replace(/^"|"$/g, '').replace(/"/g, '');
}

/** "2026-01-31", "31.01.2026", "2026-01", "today", "yesterday" → start of that day (local time). */
export function parseDate(value: string, now = Date.now()): number | null {
  const v = value.trim().toLowerCase();
  const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  if (v === 'today') return startOfDay(new Date(now));
  if (v === 'yesterday') return startOfDay(new Date(now)) - 86400000;
  let m = /^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?$/.exec(v);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3] ?? 1)).getTime();
  m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(v);
  if (m) return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1])).getTime();
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(v);
  if (m) return new Date(Number(m[3]), Number(m[1]) - 1, Number(m[2])).getTime();
  m = /^(\d{4})$/.exec(v);
  if (m) return new Date(Number(m[1]), 0, 1).getTime();
  return null;
}

/** "7d", "2w", "6m", "1y", "12h" → milliseconds. */
export function parseAge(value: string): number | null {
  const m = /^(\d+(?:\.\d+)?)\s*(h|d|w|m|y)$/i.exec(value.trim());
  if (!m) return null;
  const unit = { h: 3600000, d: 86400000, w: 7 * 86400000, m: 30 * 86400000, y: 365 * 86400000 }[m[2].toLowerCase() as 'h'];
  return Number(m[1]) * unit;
}

/** "5M", "200K", "1.5G", "900" (bytes) → bytes. */
export function parseSize(value: string): number | null {
  const m = /^(\d+(?:[.,]\d+)?)\s*(b|k|kb|m|mb|g|gb)?$/i.exec(value.trim());
  if (!m) return null;
  const factor = { b: 1, k: 1024, kb: 1024, m: 1048576, mb: 1048576, g: 1073741824, gb: 1073741824 }[(m[2] ?? 'b').toLowerCase() as 'b'];
  return Math.round(Number(m[1].replace(',', '.')) * factor);
}

export function parseQuery(text: string, now = Date.now()): ParsedQuery {
  const groups: Term[][] = [];
  const errors: string[] = [];
  const tokens = tokenize(text ?? '');
  let joinNext = false;
  for (const raw of tokens) {
    if (raw === 'OR' || raw === '|') {
      if (groups.length) joinNext = true;
      continue;
    }
    if (raw === 'AND') continue;
    let token = raw;
    let negate = false;
    if (token.length > 1 && (token.startsWith('-') || token.startsWith('!'))) {
      negate = true;
      token = token.slice(1);
    }
    let term: Term | null = null;
    const colon = token.indexOf(':');
    const key = colon > 0 && !token.startsWith('"') ? token.slice(0, colon).toLowerCase() : '';
    const field = key ? ALIASES[key] : undefined;
    if (field && colon < token.length - 1) {
      const value = unquote(token.slice(colon + 1));
      term = { field, value, negate };
      if (field === 'after' || field === 'before' || field === 'on') {
        const age = key === 'newer' || key === 'older' ? parseAge(value) : null;
        const date = age !== null ? now - age : parseDate(value, now);
        if (date === null) {
          errors.push(`"${raw}": use a date such as 2026-01-31, or an age such as 7d with newer: and older:.`);
          term = null;
        } else {
          term.number = date;
        }
      } else if (field === 'larger' || field === 'smaller') {
        const size = parseSize(value);
        if (size === null) {
          errors.push(`"${raw}": use a size such as 500K or 5M.`);
          term = null;
        } else {
          term.number = size;
        }
      } else if (field === 'is') {
        if (!IS_VALUES.includes(value.toLowerCase())) {
          errors.push(`"${raw}": is: knows unread, read, flagged, answered, forwarded, draft, junk and known.`);
          term = null;
        } else {
          term.value = value.toLowerCase();
        }
      } else if (field === 'has') {
        if (!HAS_VALUES.includes(value.toLowerCase())) {
          errors.push(`"${raw}": has: knows attachment and tag.`);
          term = null;
        } else {
          term.value = value.toLowerCase();
        }
      } else if (field === 'header') {
        const split = value.indexOf(':');
        if (split <= 0) {
          errors.push(`"${raw}": write header:Name:text.`);
          term = null;
        } else {
          term.header = value.slice(0, split);
          term.value = value.slice(split + 1);
        }
      }
    } else {
      const value = unquote(token);
      if (value) term = { field: 'any', value, negate };
    }
    if (!term) {
      joinNext = false;
      continue;
    }
    if (joinNext && groups.length) groups[groups.length - 1].push(term);
    else groups.push([term]);
    joinNext = false;
  }
  return { groups, errors, empty: groups.length === 0 };
}

const fold = (s: string) => s.toLowerCase();

function addressText(list: { name: string; address: string }[]): string {
  return list.map((a) => `${a.name} ${a.address}`).join(' ').toLowerCase();
}

function matchTerm(term: Term, m: Searchable): boolean {
  const v = fold(term.value);
  switch (term.field) {
    case 'any':
      return fold(m.subject).includes(v) || addressText(m.from).includes(v) || addressText(m.to).includes(v) || addressText(m.cc).includes(v) || fold(m.preview).includes(v);
    case 'from':
      return addressText(m.from).includes(v);
    case 'to':
      return addressText(m.to).includes(v) || addressText(m.cc).includes(v);
    case 'cc':
      return addressText(m.cc).includes(v);
    case 'subject':
      return fold(m.subject).includes(v);
    case 'body':
      // Locally only the preview is known; "search on the server" looks through the whole text.
      return fold(m.preview).includes(v) || fold(m.subject).includes(v);
    case 'has':
      if (v.startsWith('tag')) return (m.tagNames?.length ?? 0) > 0;
      return m.attachments > 0;
    case 'is': {
      const has = (flag: string) => m.flags.some((f) => f.toLowerCase() === flag);
      switch (v) {
        case 'unread':
        case 'unseen':
          return !has('\\seen');
        case 'read':
        case 'seen':
          return has('\\seen');
        case 'flagged':
        case 'starred':
          return has('\\flagged');
        case 'unflagged':
          return !has('\\flagged');
        case 'answered':
        case 'replied':
          return has('\\answered');
        case 'unanswered':
          return !has('\\answered');
        case 'forwarded':
          return has('$forwarded');
        case 'draft':
          return has('\\draft');
        case 'deleted':
          return has('\\deleted');
        case 'junk':
        case 'spam':
          return has('$junk') || has('junk');
        case 'known':
          return !!m.known;
        case 'unknown':
          return !m.known;
        default:
          return false;
      }
    }
    case 'tag':
      return (m.tagNames ?? []).some((t) => t.includes(v)) || m.flags.some((f) => !f.startsWith('\\') && f.toLowerCase().includes(v));
    case 'list':
      return fold(m.listId).includes(v);
    case 'in':
      return fold(m.folder ?? '').includes(v);
    case 'account':
      return fold(m.accountName ?? '').includes(v);
    case 'after':
      return m.date >= (term.number ?? 0);
    case 'before':
      return m.date < (term.number ?? 0);
    case 'on':
      return m.date >= (term.number ?? 0) && m.date < (term.number ?? 0) + 86400000;
    case 'larger':
      return m.size > (term.number ?? 0);
    case 'smaller':
      return m.size < (term.number ?? 0);
    case 'header':
      // Header lines are not kept in the local index.
      return true;
  }
}

/** True when the message fits the query (using what the local index knows). */
export function matchQuery(query: ParsedQuery, message: Searchable): boolean {
  for (const group of query.groups) {
    let hit = false;
    for (const term of group) {
      if (matchTerm(term, message) !== term.negate) {
        hit = true;
        break;
      }
    }
    if (!hit) return false;
  }
  return true;
}

/** Terms that only the server can answer completely (message text, arbitrary headers). */
export function needsServer(query: ParsedQuery): boolean {
  return query.groups.some((g) => g.some((t) => t.field === 'body' || t.field === 'header'));
}

/** Search keys in the object form that the IMAP library compiles into a SEARCH command. */
export type ImapSearch = Record<string, unknown>;

function termToImap(term: Term, tagKeyword: (name: string) => string): ImapSearch {
  const positive = ((): ImapSearch => {
    switch (term.field) {
      case 'any':
        return { or: [{ subject: term.value }, { from: term.value }, { to: term.value }, { body: term.value }] };
      case 'from':
        return { from: term.value };
      case 'to':
        return { or: [{ to: term.value }, { cc: term.value }] };
      case 'cc':
        return { cc: term.value };
      case 'subject':
        return { subject: term.value };
      case 'body':
        return { body: term.value };
      case 'has':
        // IMAP has no "has attachment" key; multipart/mixed is the closest portable approximation.
        return term.value.startsWith('tag') ? {} : { header: { 'content-type': 'multipart/mixed' } };
      case 'is':
        switch (term.value) {
          case 'unread':
          case 'unseen':
            return { seen: false };
          case 'read':
          case 'seen':
            return { seen: true };
          case 'flagged':
          case 'starred':
            return { flagged: true };
          case 'unflagged':
            return { flagged: false };
          case 'answered':
          case 'replied':
            return { answered: true };
          case 'unanswered':
            return { answered: false };
          case 'forwarded':
            return { keyword: '$Forwarded' };
          case 'draft':
            return { draft: true };
          case 'deleted':
            return { deleted: true };
          case 'junk':
          case 'spam':
            return { keyword: '$Junk' };
          default:
            return {};
        }
      case 'tag':
        return { keyword: tagKeyword(term.value) };
      case 'list':
        return { header: { 'list-id': term.value } };
      case 'after':
        return { since: new Date(term.number ?? 0) };
      case 'before':
        return { before: new Date(term.number ?? 0) };
      case 'on':
        return { on: new Date(term.number ?? 0) };
      case 'larger':
        return { larger: term.number ?? 0 };
      case 'smaller':
        return { smaller: term.number ?? 0 };
      case 'header':
        return { header: { [term.header ?? '']: term.value } };
      case 'in':
      case 'account':
        return {};
    }
  })();
  if (!Object.keys(positive).length) return {};
  return term.negate ? { not: positive } : positive;
}

/** Translates the query for the server. `tagKeyword` maps a tag name to its IMAP keyword. */
export function toImapSearch(query: ParsedQuery, tagKeyword: (name: string) => string = (n) => n): ImapSearch {
  const all: ImapSearch[] = [];
  for (const group of query.groups) {
    const parts = group.map((t) => termToImap(t, tagKeyword)).filter((p) => Object.keys(p).length);
    if (!parts.length) continue;
    all.push(parts.length === 1 ? parts[0] : { or: parts });
  }
  if (!all.length) return { all: true };
  // Several keys in one object mean AND; equal keys have to be kept apart.
  const merged: ImapSearch = {};
  const rest: ImapSearch[] = [];
  for (const part of all) {
    const keys = Object.keys(part);
    if (keys.length === 1 && !(keys[0] in merged) && keys[0] !== 'or' && keys[0] !== 'not') merged[keys[0]] = part[keys[0]];
    else rest.push(part);
  }
  if (!rest.length) return merged;
  // One alternative or one exclusion fits next to the plain keys as it is.
  if (rest.length === 1 && !Object.keys(rest[0]).some((key) => key in merged)) return { ...merged, ...rest[0] };
  // More of them would collide on the key, so they are joined with De Morgan's law:
  // B AND C = NOT (NOT B OR NOT C).
  return { ...merged, not: { or: rest.map((part) => ({ not: part })) } };
}

/** Puts a value into a term, quoting it when necessary: term('from', 'Jane Doe') → from:"Jane Doe". */
export function term(field: string, value: string): string {
  return /\s/.test(value) ? `${field}:"${value.replace(/"/g, '')}"` : `${field}:${value}`;
}

/** Adds, replaces or removes (value = null) a term in a query text. */
export function setTerm(queryText: string, field: string, value: string | null): string {
  const kept = tokenize(queryText).filter((t) => !t.toLowerCase().startsWith(`${field.toLowerCase()}:`));
  if (value !== null) kept.push(term(field, value));
  return kept.join(' ');
}

export function hasTerm(queryText: string, field: string, value?: string): boolean {
  const wanted = value === undefined ? `${field.toLowerCase()}:` : term(field, value).toLowerCase();
  return tokenize(queryText).some((t) => (value === undefined ? t.toLowerCase().startsWith(wanted) : t.toLowerCase() === wanted));
}
