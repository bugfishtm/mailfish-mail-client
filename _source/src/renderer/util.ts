/*
 * Mailfish – small helpers for the user interface.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */

export function newId(): string {
  return crypto.randomUUID();
}

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}

export function formatBytes(bytes: number, digits = 1): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '–';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB', 'PB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(digits)} ${units[unit]}`;
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  if (seconds < 60) return `${Math.ceil(seconds)} s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ${Math.floor(seconds % 60)} s`;
  return `${Math.floor(seconds / 3600)} h ${Math.floor((seconds % 3600) / 60)} min`;
}

const DATE_PARTS = { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' } as const;
let dateFormat = new Intl.DateTimeFormat(undefined, DATE_PARTS);
let dateFormatSeconds = new Intl.DateTimeFormat(undefined, { ...DATE_PARTS, second: '2-digit' });

function safeFormat(locale: string | undefined, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  try {
    return new Intl.DateTimeFormat(locale, options);
  } catch {
    return new Intl.DateTimeFormat(undefined, options);
  }
}

let timeOnly = safeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
let dayMonth = safeFormat(undefined, { day: '2-digit', month: 'short' });
let weekday = safeFormat(undefined, { weekday: 'long' });
let longDate = safeFormat(undefined, { weekday: 'short', year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' });
let monthYear = safeFormat(undefined, { month: 'long', year: 'numeric' });

/** Dates follow the regional format set in Windows, not the language of the interface. */
export function setDateLocale(locale: string): void {
  try {
    dateFormat = new Intl.DateTimeFormat(locale, DATE_PARTS);
    dateFormatSeconds = new Intl.DateTimeFormat(locale, { ...DATE_PARTS, second: '2-digit' });
  } catch {
    /* an unknown locale tag – keep the default */
  }
  timeOnly = safeFormat(locale, { hour: '2-digit', minute: '2-digit' });
  dayMonth = safeFormat(locale, { day: '2-digit', month: 'short' });
  weekday = safeFormat(locale, { weekday: 'long' });
  longDate = safeFormat(locale, { weekday: 'short', year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  monthYear = safeFormat(locale, { month: 'long', year: 'numeric' });
}

/** Formats a time given in seconds since the epoch. */
export function formatTime(seconds: number, withSeconds = false): string {
  if (!seconds) return '–';
  return (withSeconds ? dateFormatSeconds : dateFormat).format(new Date(seconds * 1000));
}

export function formatIso(iso?: string): string {
  if (!iso) return '–';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '–' : dateFormat.format(date);
}

export function relativeTime(iso?: string): string {
  if (!iso) return 'never';
  const diff = (Date.now() - new Date(iso).getTime()) / 1000;
  if (!Number.isFinite(diff)) return 'never';
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)} min ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} h ago`;
  if (diff < 86400 * 30) return `${Math.floor(diff / 86400)} d ago`;
  return formatIso(iso);
}

function startOfDay(time: number): number {
  const d = new Date(time);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** The date column of the message list: the time for today, the weekday for this week, else the date. */
export function messageDate(ms: number, relative = true): string {
  if (!ms) return '';
  if (!relative) return dateFormat.format(new Date(ms));
  const today = startOfDay(Date.now());
  if (ms >= today) return timeOnly.format(new Date(ms));
  if (ms >= today - 86400000) return 'Yesterday';
  if (ms >= today - 6 * 86400000) return weekday.format(new Date(ms));
  if (new Date(ms).getFullYear() === new Date().getFullYear()) return dayMonth.format(new Date(ms));
  return dateFormat.format(new Date(ms)).split(/,?\s/)[0];
}

export function fullDate(ms: number): string {
  return ms ? longDate.format(new Date(ms)) : '';
}

/** The heading under which a message is listed when the list is grouped by date. */
export function dateGroup(ms: number): string {
  const today = startOfDay(Date.now());
  if (ms >= today + 86400000) return 'Later';
  if (ms >= today) return 'Today';
  if (ms >= today - 86400000) return 'Yesterday';
  if (ms >= today - 6 * 86400000) return 'Earlier this week';
  if (ms >= today - 13 * 86400000) return 'Last week';
  const now = new Date();
  const date = new Date(ms);
  if (date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth()) return 'Earlier this month';
  return monthYear.format(date);
}

export function relativeMs(ms: number | null | undefined): string {
  return ms ? relativeTime(new Date(ms).toISOString()) : 'never';
}

/* ---- names and addresses ---- */

export function initials(name: string): string {
  const clean = name.replace(/["'()<>\[\]]/g, ' ').replace(/@.*$/, '').trim();
  const parts = clean.split(/[\s._-]+/).filter(Boolean);
  if (!parts.length) return '?';
  const first = [...parts[0]][0] ?? '';
  const last = parts.length > 1 ? ([...parts[parts.length - 1]][0] ?? '') : '';
  return (first + last).toUpperCase();
}

export function addressLabel(address: { name: string; address: string }): string {
  return address.name.trim() || address.address;
}

export function formatAddress(address: { name: string; address: string }): string {
  const name = address.name.trim();
  if (!name || name === address.address) return address.address;
  return `${/[,;<>"@]/.test(name) ? `"${name.replace(/["\\]/g, '')}"` : name} <${address.address}>`;
}

const ADDRESS = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:".]{2,}$/;

export function isAddress(text: string): boolean {
  return ADDRESS.test(text.trim());
}

/** Splits what somebody typed or pasted into a recipient field: "Ada <a@b.org>, c@d.org; …". */
export function parseAddresses(text: string): { name: string; address: string }[] {
  const out: { name: string; address: string }[] = [];
  let current = '';
  let quoted = false;
  let angle = false;
  const flush = () => {
    const part = current.trim();
    current = '';
    if (!part) return;
    const m = /^(.*)<([^<>]+)>\s*$/.exec(part);
    if (m) out.push({ name: m[1].trim().replace(/^"(.*)"$/, '$1').trim(), address: m[2].trim() });
    else out.push({ name: '', address: part.replace(/^mailto:/i, '') });
  };
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    else if (ch === '<' && !quoted) angle = true;
    else if (ch === '>' && !quoted) angle = false;
    if ((ch === ',' || ch === ';' || ch === '\n') && !quoted && !angle) flush();
    else current += ch;
  }
  flush();
  return out;
}

export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function localBase(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '');
  return trimmed.slice(Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/')) + 1) || path;
}

/* ---- keyboard ---- */

const KEY_NAMES: Record<string, string> = {
  ' ': 'Space',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Escape: 'Esc',
  '+': '=',
};

/** Turns a key event into an accelerator such as "Ctrl+Shift+P"; empty for bare modifier presses. */
export function accelOf(event: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>): string {
  const key = event.key;
  if (['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'Dead', 'Unidentified', 'Process'].includes(key)) return '';
  const parts: string[] = [];
  if (event.ctrlKey) parts.push('Ctrl');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');
  if (event.metaKey) parts.push('Win');
  let name = KEY_NAMES[key] ?? key;
  // Use the physical key for letters and digits so that Shift does not change the name.
  if (/^Key[A-Z]$/.test(event.code)) name = event.code.slice(3);
  else if (/^Digit[0-9]$/.test(event.code)) name = event.code.slice(5);
  else if (event.code === 'Minus') name = '-';
  else if (event.code === 'Equal') name = '=';
  else if (event.code === 'Comma') name = ',';
  else if (event.code === 'Period') name = '.';
  else if (name.length === 1) name = name.toUpperCase();
  parts.push(name);
  return parts.join('+');
}

/* ---- search ---- */

/** Simple subsequence match with a score; higher is better, -1 means no match. */
export function fuzzyScore(query: string, text: string): number {
  if (!query) return 0;
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  const direct = t.indexOf(q);
  if (direct >= 0) return 1000 - direct - (t.length - q.length) * 0.01;
  let score = 0;
  let last = -1;
  for (const ch of q) {
    const index = t.indexOf(ch, last + 1);
    if (index < 0) return -1;
    score += index === last + 1 ? 6 : 1;
    last = index;
  }
  return score;
}

/* ---- passwords ---- */

export interface Strength {
  /** 0 (very weak) – 4 (excellent) */
  score: number;
  label: string;
  bits: number;
  hint: string;
}

const COMMON = ['password', 'passwort', 'qwerty', 'qwertz', '123456', 'letmein', 'welcome', 'admin', 'iloveyou', 'monkey', 'dragon', 'master', 'hallo', 'mailfish', 'abc123', '111111'];

export function passwordStrength(password: string): Strength {
  if (!password) return { score: 0, label: '', bits: 0, hint: '' };
  let pool = 0;
  if (/[a-z]/.test(password)) pool += 26;
  if (/[A-Z]/.test(password)) pool += 26;
  if (/[0-9]/.test(password)) pool += 10;
  if (/[^A-Za-z0-9]/.test(password)) pool += 33;
  if (/[^\x00-\x7f]/.test(password)) pool += 60;
  // Repeated and sequential characters carry little information.
  let effective = 0;
  for (let i = 0; i < password.length; i++) {
    const c = password.charCodeAt(i);
    const p = i > 0 ? password.charCodeAt(i - 1) : -100;
    const pp = i > 1 ? password.charCodeAt(i - 2) : -100;
    if (c === p) effective += 0.25;
    else if (Math.abs(c - p) === 1 && c - p === p - pp) effective += 0.35;
    else effective += 1;
  }
  let bits = effective * Math.log2(Math.max(pool, 2));
  const lower = password.toLowerCase();
  if (COMMON.some((word) => lower.includes(word))) bits *= 0.5;
  // Passphrases made of words: several separators suggest dictionary words.
  const words = password.trim().split(/[\s\-_.]+/).filter((w) => w.length >= 3);
  if (words.length >= 4 && /^[a-zA-Z\s\-_.]+$/.test(password)) bits = Math.min(bits, words.length * 12.9 + 10);
  const score = bits < 28 ? 0 : bits < 45 ? 1 : bits < 64 ? 2 : bits < 85 ? 3 : 4;
  const label = ['Very weak', 'Weak', 'Fair', 'Strong', 'Excellent'][score];
  const hint =
    score >= 3
      ? 'This will take a very long time to guess.'
      : password.length < 12
        ? 'Longer is stronger – a sentence of four or more random words works well.'
        : 'Add more words or mix in digits and symbols.';
  return { score, label, bits: Math.round(bits), hint };
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}
