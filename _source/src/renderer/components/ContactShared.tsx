/*
 * Mailfish – helpers shared by the contacts page and its dialogs.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { Contact, ContactInput, ContactPostal, PublicAddressBook, SyncReport } from '../../shared/types';
import { errorText, rpc } from '../api';
import { app } from '../store';
import { Avatar } from './ui';

/* ------------------------------------------------------------------ */
/* Names and text                                                       */
/* ------------------------------------------------------------------ */

/** Lower case without accents, for searching and sorting. */
export function fold(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export function composedName(parts: Pick<Contact, 'prefix' | 'firstName' | 'middleName' | 'lastName' | 'suffix'>): string {
  return [parts.prefix, parts.firstName, parts.middleName, parts.lastName, parts.suffix]
    .map((p) => p.trim())
    .filter(Boolean)
    .join(' ');
}

export function displayName(contact: Pick<Contact, 'fullName' | 'firstName' | 'lastName' | 'organization' | 'emails'>): string {
  return contact.fullName.trim() || [contact.firstName, contact.lastName].filter(Boolean).join(' ').trim() || contact.organization.trim() || contact.emails[0]?.value || 'Unnamed';
}

export function primaryEmail(contact: Pick<Contact, 'emails'>): string {
  return (contact.emails.find((e) => e.pref) ?? contact.emails[0])?.value ?? '';
}

/** "Name <address>" for the recipient line of a new message. */
export function recipientOf(contact: Contact, address = primaryEmail(contact)): string {
  const name = displayName(contact).replace(/["\\<>,;]/g, ' ').trim();
  return name && name !== address ? `${name} <${address}>` : address;
}

/** What contacts.save expects, made from a contact as the list returns it. */
export function toInput(contact: Contact, patch: Partial<ContactInput> = {}): ContactInput {
  return {
    id: contact.id,
    bookId: contact.bookId,
    fullName: contact.fullName,
    prefix: contact.prefix,
    firstName: contact.firstName,
    middleName: contact.middleName,
    lastName: contact.lastName,
    suffix: contact.suffix,
    nickname: contact.nickname,
    organization: contact.organization,
    department: contact.department,
    title: contact.title,
    emails: contact.emails.map((e) => ({ ...e })),
    phones: contact.phones.map((p) => ({ ...p })),
    addresses: contact.addresses.map((a) => ({ ...a })),
    urls: contact.urls.map((u) => ({ ...u })),
    birthday: contact.birthday,
    anniversary: contact.anniversary,
    notes: contact.notes,
    categories: [...contact.categories],
    favorite: contact.favorite,
    ...patch,
  };
}

const TYPE_LABELS: Record<string, string> = { home: 'Home', work: 'Work', cell: 'Mobile', fax: 'Fax', pager: 'Pager', other: 'Other', 'work,cell': 'Work mobile', 'home,cell': 'Home mobile', 'work,fax': 'Work fax', 'home,fax': 'Home fax', 'work,pager': 'Work pager', 'home,pager': 'Home pager' };

/** The kinds of telephone number the editor offers – the combinations Nextcloud knows as well. */
export const PHONE_TYPES = ['cell', 'home', 'work', 'work,cell', 'home,cell', 'work,fax', 'home,fax', 'fax', 'pager', 'other'];

export function typeLabel(type: string): string {
  const key = type.trim().toLowerCase();
  if (!key) return 'Other';
  return TYPE_LABELS[key] ?? key.split(',').map((part) => TYPE_LABELS[part] ?? part.charAt(0).toUpperCase() + part.slice(1)).join(' · ');
}

export function postalLines(address: ContactPostal): string[] {
  const cityLine = [address.postalCode, address.city].filter((x) => x.trim()).join(' ');
  return [...address.street.split(/\r?\n/), cityLine, address.region, address.country].map((line) => line.trim()).filter(Boolean);
}

/* ------------------------------------------------------------------ */
/* Dates (YYYY-MM-DD, or --MM-DD when the year is not known)            */
/* ------------------------------------------------------------------ */

export interface DateParts {
  day: string;
  month: string;
  year: string;
}

export function splitDate(value: string): DateParts {
  const full = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (full) return { year: full[1], month: String(Number(full[2])), day: String(Number(full[3])) };
  const yearless = /^--(\d{2})-(\d{2})$/.exec(value);
  if (yearless) return { year: '', month: String(Number(yearless[1])), day: String(Number(yearless[2])) };
  return { day: '', month: '', year: '' };
}

/** Empty when nothing is filled in, null when what is filled in is not a date. */
export function joinDate(parts: DateParts): string | null {
  const day = parts.day.trim();
  const month = parts.month.trim();
  const year = parts.year.trim();
  if (!day && !month && !year) return '';
  const d = Number(day);
  const m = Number(month);
  if (!Number.isInteger(d) || !Number.isInteger(m) || m < 1 || m > 12 || d < 1) return null;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (!year) return d <= new Date(2000, m, 0).getDate() ? `--${pad(m)}-${pad(d)}` : null;
  const y = Number(year);
  if (!Number.isInteger(y) || y < 1000 || y > 9999 || d > new Date(y, m, 0).getDate()) return null;
  return `${String(y).padStart(4, '0')}-${pad(m)}-${pad(d)}`;
}

export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "17 May 1990" plus what is worth knowing about it ("turns 37 in 12 days"). */
export function describeDate(value: string, kind: 'birthday' | 'anniversary'): { text: string; note: string } | null {
  const parts = splitDate(value);
  if (!parts.day || !parts.month) return null;
  const day = Number(parts.day);
  const month = Number(parts.month);
  const year = parts.year ? Number(parts.year) : 0;
  const locale = app().info?.locale || undefined;
  let text: string;
  try {
    text = new Intl.DateTimeFormat(locale, year ? { day: 'numeric', month: 'long', year: 'numeric' } : { day: 'numeric', month: 'long' }).format(new Date(year || 2000, month - 1, day));
  } catch {
    text = `${day} ${MONTHS[month - 1]}${year ? ` ${year}` : ''}`;
  }
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  let next = new Date(now.getFullYear(), month - 1, day);
  if (next.getTime() < today) next = new Date(now.getFullYear() + 1, month - 1, day);
  const days = Math.round((next.getTime() - today) / 86400000);
  const count = year ? next.getFullYear() - year : 0;
  const what = kind === 'birthday' ? (count > 0 ? `turns ${count}` : 'birthday') : count > 0 ? `${count} years` : 'anniversary';
  let note = '';
  if (days === 0) note = `${what} today`;
  else if (days === 1) note = `${what} tomorrow`;
  else if (days <= 30) note = `${what} in ${days} days`;
  else if (year && kind === 'birthday') note = `${now.getFullYear() - year - (new Date(now.getFullYear(), month - 1, day).getTime() > today ? 1 : 0)} years old`;
  return { text, note };
}

/* ------------------------------------------------------------------ */
/* Address books                                                        */
/* ------------------------------------------------------------------ */

export function bookOf(id: string): PublicAddressBook | undefined {
  return app().data.addressBooks.find((b) => b.id === id);
}

export function writableBooks(books: PublicAddressBook[] = app().data.addressBooks): PublicAddressBook[] {
  return books.filter((b) => !b.readOnly);
}

/* ---- which address books are being synchronised right now ---- */

const syncing = new Set<string>();
const syncListeners = new Set<() => void>();
let syncSnapshot: ReadonlySet<string> = new Set();

function publishSyncing(): void {
  syncSnapshot = new Set(syncing);
  for (const listener of [...syncListeners]) listener();
}

function subscribeSyncing(listener: () => void): () => void {
  syncListeners.add(listener);
  return () => {
    syncListeners.delete(listener);
  };
}

export function useSyncing(): ReadonlySet<string> {
  return useSyncExternalStore(subscribeSyncing, () => syncSnapshot);
}

export function describeReport(report: SyncReport): string {
  const parts: string[] = [];
  if (report.added) parts.push(`${report.added} new`);
  if (report.updated) parts.push(`${report.updated} changed`);
  if (report.removed) parts.push(`${report.removed} removed`);
  if (report.uploaded) parts.push(`${report.uploaded} sent to the server`);
  if (report.conflicts) parts.push(`${report.conflicts} changed on both sides – the version of the server was kept`);
  return parts.join(', ');
}

/** Synchronises one address book (or all of them) with its server and says what happened. */
export async function syncBooks(bookId: string | null, quiet = false): Promise<SyncReport[]> {
  const state = app();
  const targets = state.data.addressBooks.filter((b) => b.kind === 'carddav' && (!bookId || b.id === bookId));
  if (!targets.length) {
    if (!quiet) state.toast('info', bookId ? 'This address book is kept on this computer only – there is nothing to synchronise.' : 'No address book is connected to a server yet.');
    return [];
  }
  for (const book of targets) syncing.add(book.id);
  publishSyncing();
  let reports: SyncReport[] = [];
  try {
    reports = await rpc('books.sync', bookId);
  } catch (err) {
    app().toast('error', errorText(err));
  } finally {
    for (const book of targets) syncing.delete(book.id);
    publishSyncing();
    // The address books carry the time and the result of their last synchronisation.
    void app().refreshData();
  }
  const nameOf = (id: string) => targets.find((b) => b.id === id)?.name ?? 'Address book';
  const failed = reports.filter((r) => r.error);
  for (const report of failed) app().toast('error', `${nameOf(report.bookId)} could not be synchronised: ${report.error}`);
  if (!quiet) {
    const fine = reports.filter((r) => !r.error);
    const changes = fine.map((r) => ({ name: nameOf(r.bookId), text: describeReport(r) })).filter((r) => r.text);
    if (changes.length) app().toast('success', changes.map((c) => (fine.length > 1 ? `${c.name}: ${c.text}` : `Contacts synchronised: ${c.text}`)).join(' · '));
    else if (fine.length) app().toast('success', fine.length === 1 ? `${nameOf(fine[0].bookId)} is up to date.` : 'All address books are up to date.');
  }
  return reports;
}

/* ------------------------------------------------------------------ */
/* Photos                                                               */
/* ------------------------------------------------------------------ */

const photoCache = new Map<string, string | null>();
const photoPending = new Map<string, Promise<string | null>>();

/** The address of a contact's picture (served by the main process), or null. */
export function usePhoto(contact: Pick<Contact, 'id' | 'hasPhoto' | 'updatedAt'> | null | undefined): string | null {
  const id = contact?.id ?? '';
  const key = contact && contact.hasPhoto ? `${contact.id}|${contact.updatedAt}` : '';
  const [loaded, setLoaded] = useState<{ key: string; url: string | null }>({ key: '', url: null });
  useEffect(() => {
    if (!key) return undefined;
    const cached = photoCache.get(key);
    if (cached !== undefined) {
      setLoaded({ key, url: cached });
      return undefined;
    }
    let alive = true;
    let pending = photoPending.get(key);
    if (!pending) {
      pending = rpc('contacts.photoUrl', id)
        .catch(() => null)
        .then((url) => {
          if (photoCache.size > 4000) photoCache.clear();
          photoCache.set(key, url);
          photoPending.delete(key);
          return url;
        });
      photoPending.set(key, pending);
    }
    void pending.then((url) => alive && setLoaded({ key, url }));
    return () => {
      alive = false;
    };
  }, [key, id]);
  if (!key) return null;
  return loaded.key === key ? loaded.url : (photoCache.get(key) ?? null);
}

export function ContactAvatar({ contact, size = 36 }: { contact: Contact; size?: number }) {
  const photo = usePhoto(contact);
  return <Avatar name={displayName(contact)} address={primaryEmail(contact) || contact.id} size={size} photo={photo} />;
}

/** Puts text on the clipboard and says so. */
export function copyText(text: string, what = 'Copied'): void {
  rpc('clipboard.write', text, false)
    .then(() => app().toast('success', `${what}.`))
    .catch((err) => app().toast('error', errorText(err)));
}
