/*
 * Mailfish – the address books. Contacts are kept in the encrypted store, one file per book,
 * together with the original vCard so that nothing another program wrote into it is lost.
 * Books of the kind "carddav" are synchronised with a server (Nextcloud Contacts and others).
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import type { AddressBook, Contact, ContactInput, ContactSuggestion, MailAddress, SyncReport } from '../../shared/types';
import type { TraceLog } from '../dev/trace';
import type { TlsPolicy } from '../mail/tls';
import type { Store } from '../store/store';
import { AppError, errorMessage } from '../util';
import { DavClient } from './carddav';
import { contactFromVCard, contactToVCard, parseVCards, photoFromVCard, serializeVCard, setPhoto, type VCard } from './vcard';

const AREA = 'contacts';

interface StoredContact {
  contact: Contact;
  /** The card as text; the source of truth for everything Mailfish does not show. */
  vcard: string;
  /** Address on the server ('' for local books and for cards not uploaded yet). */
  href: string;
  etag: string;
}

export interface ContactsHost {
  store: Store;
  policy: TlsPolicy;
  trace: TraceLog;
  books(): AddressBook[];
  noteSync(bookId: string, patch: Partial<Pick<AddressBook, 'syncToken' | 'ctag' | 'lastSyncAt' | 'lastSyncError'>>): Promise<void>;
  changed(): void;
  allowHttp?: boolean;
}

function fold(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();
}

function sortKey(c: Contact): string {
  return fold(c.lastName || c.firstName ? `${c.lastName} ${c.firstName}` : c.fullName || c.organization || c.emails[0]?.value || '');
}

export class ContactsService {
  private readonly books = new Map<string, Map<string, StoredContact>>();
  private readonly byId = new Map<string, StoredContact>();
  private known = new Set<string>();
  private knownDirty = true;
  private loaded = false;
  private readonly saveTimers = new Map<string, NodeJS.Timeout>();
  private readonly syncing = new Map<string, Promise<SyncReport>>();
  /** Books for which a synchronisation was asked for while one was running. */
  private readonly syncAgain = new Set<string>();
  private syncTimer: NodeJS.Timeout | null = null;

  constructor(private readonly host: ContactsHost) {}

  /** Plain HTTP is only ever allowed for the test servers on this computer. */
  get allowHttp(): boolean {
    return Boolean(this.host.allowHttp);
  }

  async load(): Promise<void> {
    this.books.clear();
    this.byId.clear();
    for (const book of this.host.books()) {
      const stored = await this.host.store.readJson<StoredContact[]>(AREA, `book|${book.id}`);
      const map = new Map<string, StoredContact>();
      for (const entry of Array.isArray(stored) ? stored : []) {
        if (!entry?.contact?.id) continue;
        entry.contact.bookId = book.id;
        map.set(entry.contact.id, entry);
        this.byId.set(entry.contact.id, entry);
      }
      this.books.set(book.id, map);
    }
    this.knownDirty = true;
    this.loaded = true;
    this.scheduleSync();
  }

  unload(): void {
    for (const timer of this.saveTimers.values()) clearTimeout(timer);
    this.saveTimers.clear();
    if (this.syncTimer) clearInterval(this.syncTimer);
    this.syncTimer = null;
    this.books.clear();
    this.byId.clear();
    this.known.clear();
    this.loaded = false;
  }

  /** Books were added or removed in the vault. */
  async booksChanged(): Promise<void> {
    if (!this.loaded) return;
    const current = new Set(this.host.books().map((b) => b.id));
    for (const id of [...this.books.keys()]) {
      if (current.has(id)) continue;
      for (const entry of this.books.get(id)!.values()) this.byId.delete(entry.contact.id);
      this.books.delete(id);
      await this.host.store.remove(AREA, `book|${id}`);
    }
    for (const id of current) if (!this.books.has(id)) this.books.set(id, new Map());
    this.knownDirty = true;
    this.host.changed();
  }

  count(bookId: string): number {
    let n = 0;
    for (const entry of this.books.get(bookId)?.values() ?? []) if (entry.contact.pending !== 'delete') n++;
    return n;
  }

  private bookMap(bookId: string): Map<string, StoredContact> {
    let map = this.books.get(bookId);
    if (!map) this.books.set(bookId, (map = new Map()));
    return map;
  }

  private touch(bookId: string): void {
    this.knownDirty = true;
    if (!this.saveTimers.has(bookId)) {
      this.saveTimers.set(
        bookId,
        setTimeout(() => {
          this.saveTimers.delete(bookId);
          void this.persist(bookId);
        }, 600),
      );
    }
    this.host.changed();
  }

  private async persist(bookId: string): Promise<void> {
    const map = this.books.get(bookId);
    if (!map || !this.host.store.isOpen) return;
    await this.host.store.writeJson(AREA, `book|${bookId}`, [...map.values()]).catch(() => undefined);
  }

  /** Writes everything now (before locking, and after the store got a new key). */
  async persistAll(): Promise<void> {
    for (const timer of this.saveTimers.values()) clearTimeout(timer);
    this.saveTimers.clear();
    await Promise.all([...this.books.keys()].map((id) => this.persist(id)));
  }

  /* ---- reading ---- */

  list(bookId: string | null, search: string): Contact[] {
    const needle = fold(search.trim());
    const out: Contact[] = [];
    const maps = bookId ? [this.books.get(bookId)] : [...this.books.values()];
    for (const map of maps) {
      for (const { contact } of map?.values() ?? []) {
        if (contact.pending === 'delete') continue;
        if (needle) {
          const hay = fold([contact.fullName, contact.nickname, contact.organization, contact.title, contact.notes, ...contact.emails.map((e) => e.value), ...contact.phones.map((p) => p.value), ...contact.categories].join(' '));
          if (!needle.split(/\s+/).every((word) => hay.includes(word))) continue;
        }
        out.push(contact);
      }
    }
    return out.sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
  }

  get(id: string): Contact | null {
    const entry = this.byId.get(id);
    return entry && entry.contact.pending !== 'delete' ? entry.contact : null;
  }

  vcardOf(id: string): string | null {
    return this.byId.get(id)?.vcard ?? null;
  }

  photo(id: string): { mimeType: string; content: Buffer } | null {
    const entry = this.byId.get(id);
    if (!entry) return null;
    const card = parseVCards(entry.vcard)[0];
    return card ? photoFromVCard(card) : null;
  }

  private rebuildKnown(): void {
    this.known = new Set();
    for (const entry of this.byId.values()) {
      if (entry.contact.pending === 'delete') continue;
      for (const email of entry.contact.emails) this.known.add(email.value.trim().toLowerCase());
    }
    this.knownDirty = false;
  }

  /** The address belongs to somebody in an address book. */
  isKnown(address: string): boolean {
    if (this.knownDirty) this.rebuildKnown();
    return this.known.has(address.trim().toLowerCase());
  }

  lookup(addresses: string[]): Record<string, { id: string; name: string } | null> {
    const wanted = new Set(addresses.map((a) => a.trim().toLowerCase()));
    const out: Record<string, { id: string; name: string } | null> = {};
    for (const address of wanted) out[address] = null;
    for (const { contact } of this.byId.values()) {
      if (contact.pending === 'delete') continue;
      for (const email of contact.emails) {
        const key = email.value.trim().toLowerCase();
        if (wanted.has(key) && !out[key]) out[key] = { id: contact.id, name: contact.fullName };
      }
    }
    return out;
  }

  /** Recipients to offer while the user types: best match first, people written to often and recently before the rest. */
  suggest(text: string, limit: number): ContactSuggestion[] {
    const needle = fold(text.trim());
    if (!needle) return [];
    const allowed = new Set(this.host.books().filter((b) => b.autocomplete).map((b) => b.id));
    const scored: { score: number; suggestion: ContactSuggestion }[] = [];
    const groups = new Map<string, MailAddress[]>();
    const now = Date.now();
    for (const { contact } of this.byId.values()) {
      if (contact.pending === 'delete' || !allowed.has(contact.bookId) || !contact.emails.length) continue;
      for (const category of contact.categories) {
        const members = groups.get(category) ?? [];
        members.push({ name: contact.fullName, address: (contact.emails.find((e) => e.pref) ?? contact.emails[0]).value });
        groups.set(category, members);
      }
      const names = [contact.fullName, contact.firstName, contact.lastName, contact.nickname, contact.organization].map(fold).filter(Boolean);
      for (const email of contact.emails) {
        const address = email.value.trim();
        const local = fold(address);
        let score = 0;
        if (local.startsWith(needle)) score = 90;
        else if (names.some((n) => n.startsWith(needle))) score = 100;
        else if (names.some((n) => n.split(/[\s.,-]+/).some((word) => word.startsWith(needle)))) score = 80;
        else if (local.includes(`@${needle}`) || local.split(/[._@-]/).some((word) => word.startsWith(needle))) score = 60;
        else if (names.some((n) => n.includes(needle)) || local.includes(needle)) score = 30;
        if (!score) continue;
        const days = contact.lastUsedAt ? (now - contact.lastUsedAt) / 86400000 : 9999;
        score += Math.min(30, contact.usageCount * 3) + (days < 7 ? 15 : days < 60 ? 8 : 0) + (contact.favorite ? 20 : 0) + (email.pref ? 2 : 0);
        scored.push({ score, suggestion: { name: contact.fullName, address, contactId: contact.id, source: contact.usageCount && !contact.fullName ? 'recent' : 'contact' } });
      }
    }
    for (const [name, members] of groups) {
      if (!fold(name).startsWith(needle) || members.length < 2) continue;
      scored.push({ score: 70, suggestion: { name, address: `${members.length} contacts`, contactId: null, members, source: 'group' } });
    }
    const seen = new Set<string>();
    const out: ContactSuggestion[] = [];
    for (const { suggestion } of scored.sort((a, b) => b.score - a.score)) {
      const key = suggestion.source === 'group' ? `group:${suggestion.name}` : suggestion.address.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(suggestion);
      if (out.length >= limit) break;
    }
    return out;
  }

  /* ---- writing ---- */

  private book(bookId: string): AddressBook {
    const book = this.host.books().find((b) => b.id === bookId);
    if (!book) throw new AppError('This address book no longer exists.', 'NOT_FOUND');
    return book;
  }

  private store(bookId: string, contact: Contact, card: VCard, href = '', etag = ''): StoredContact {
    const entry: StoredContact = { contact, vcard: serializeVCard(card), href, etag };
    this.bookMap(bookId).set(contact.id, entry);
    this.byId.set(contact.id, entry);
    return entry;
  }

  async save(input: ContactInput): Promise<Contact> {
    const book = this.book(input.bookId);
    if (book.readOnly) throw new AppError(`"${book.name}" is read-only.`, 'READ_ONLY');
    const existing = input.id ? this.byId.get(input.id) : undefined;
    if (input.id && !existing) throw new AppError('This contact no longer exists.', 'NOT_FOUND');
    if (existing && existing.contact.bookId !== input.bookId) {
      // Changing the book is a move, see move().
      throw new AppError('Use "move" to put a contact into another address book.', 'BAD_REQUEST');
    }
    const emails = input.emails.map((e) => ({ ...e, value: e.value.trim() })).filter((e) => e.value);
    const fields = { ...input, emails, uid: existing?.contact.uid || randomUUID(), updatedAt: new Date().toISOString() };
    let card = contactToVCard(fields, existing ? (parseVCards(existing.vcard)[0] ?? null) : null);
    if (input.photoPath === null) card = setPhoto(card, null);
    else if (typeof input.photoPath === 'string') {
      const content = await fs.readFile(input.photoPath);
      if (content.length > 2 * 1024 * 1024) throw new AppError('The picture is larger than 2 MB. Please choose a smaller one.', 'TOO_LARGE');
      const ext = input.photoPath.toLowerCase().split('.').pop() ?? '';
      const mimeType = ext === 'png' ? 'image/png' : ext === 'gif' ? 'image/gif' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
      card = setPhoto(card, { mimeType, content });
    }
    const parsed = contactFromVCard(card);
    const contact: Contact = {
      ...parsed,
      id: existing?.contact.id ?? randomUUID(),
      bookId: input.bookId,
      favorite: input.favorite,
      usageCount: existing?.contact.usageCount ?? 0,
      lastUsedAt: existing?.contact.lastUsedAt ?? 0,
      updatedAt: fields.updatedAt,
      pending: book.kind === 'carddav' ? (existing && existing.href ? 'update' : 'create') : null,
    };
    this.store(input.bookId, contact, card, existing?.href ?? '', existing?.etag ?? '');
    this.touch(input.bookId);
    if (book.kind === 'carddav') void this.sync(book.id).catch(() => undefined);
    return contact;
  }

  /** The favourite mark never leaves this computer: no change of the card, nothing to synchronise. */
  setFavorite(id: string, favorite: boolean): void {
    const entry = this.byId.get(id);
    if (!entry) throw new AppError('This contact no longer exists.', 'NOT_FOUND');
    if (entry.contact.favorite === favorite) return;
    entry.contact.favorite = favorite;
    this.touch(entry.contact.bookId);
  }

  async delete(ids: string[]): Promise<void> {
    const touched = new Set<string>();
    for (const id of ids) {
      const entry = this.byId.get(id);
      if (!entry) continue;
      const book = this.host.books().find((b) => b.id === entry.contact.bookId);
      if (book?.readOnly) throw new AppError(`"${book.name}" is read-only.`, 'READ_ONLY');
      if (book?.kind === 'carddav' && entry.href) entry.contact.pending = 'delete';
      else {
        this.bookMap(entry.contact.bookId).delete(id);
        this.byId.delete(id);
      }
      touched.add(entry.contact.bookId);
    }
    for (const bookId of touched) {
      this.touch(bookId);
      if (this.host.books().find((b) => b.id === bookId)?.kind === 'carddav') void this.sync(bookId).catch(() => undefined);
    }
  }

  async move(ids: string[], bookId: string, copy: boolean): Promise<void> {
    const target = this.book(bookId);
    if (target.readOnly) throw new AppError(`"${target.name}" is read-only.`, 'READ_ONLY');
    const remove: string[] = [];
    if (!copy) {
      // Moving takes a contact out of its book: that has to be allowed before a copy is made.
      for (const id of ids) {
        const from = this.byId.get(id)?.contact.bookId;
        const source = from && from !== bookId ? this.host.books().find((b) => b.id === from) : undefined;
        if (source?.readOnly) throw new AppError(`"${source.name}" is read-only.`, 'READ_ONLY');
      }
    }
    for (const id of ids) {
      const entry = this.byId.get(id);
      if (!entry || entry.contact.bookId === bookId) continue;
      const card = (parseVCards(entry.vcard)[0] ?? []).map((p) => (p.name === 'UID' ? { ...p, value: randomUUID() } : p));
      const parsed = contactFromVCard(card);
      this.store(bookId, { ...entry.contact, ...parsed, id: randomUUID(), bookId, pending: target.kind === 'carddav' ? 'create' : null }, card);
      if (!copy) remove.push(id);
    }
    this.touch(bookId);
    if (remove.length) await this.delete(remove);
    if (target.kind === 'carddav') void this.sync(bookId).catch(() => undefined);
  }

  /** Remembers who was written to: counts the use, and adds unknown addresses to the "collected" book. */
  noteRecipients(recipients: MailAddress[], collect: boolean): void {
    if (!this.loaded) return;
    const collectedBook = this.host.books().find((b) => b.collected);
    const now = Date.now();
    const byAddress = new Map<string, StoredContact>();
    for (const entry of this.byId.values()) for (const email of entry.contact.emails) byAddress.set(email.value.trim().toLowerCase(), entry);
    for (const recipient of recipients) {
      const address = recipient.address.trim().toLowerCase();
      if (!address) continue;
      const entry = byAddress.get(address);
      if (entry) {
        entry.contact.usageCount++;
        entry.contact.lastUsedAt = now;
        this.touch(entry.contact.bookId);
      } else if (collect && collectedBook) {
        const fields = { uid: randomUUID(), fullName: recipient.name || address, prefix: '', firstName: '', middleName: '', lastName: '', suffix: '', nickname: '', organization: '', department: '', title: '', emails: [{ value: address, type: 'other', pref: true }], phones: [], addresses: [], urls: [], birthday: '', anniversary: '', notes: '', categories: [], updatedAt: new Date().toISOString() };
        const card = contactToVCard(fields, null);
        const stored = this.store(collectedBook.id, { ...contactFromVCard(card), id: randomUUID(), bookId: collectedBook.id, favorite: false, usageCount: 1, lastUsedAt: now, pending: null }, card);
        byAddress.set(address, stored);
        this.touch(collectedBook.id);
      }
    }
  }

  /* ---- files ---- */

  async importFile(bookId: string, path: string): Promise<{ imported: number; skipped: number }> {
    const book = this.book(bookId);
    if (book.readOnly) throw new AppError(`"${book.name}" is read-only.`, 'READ_ONLY');
    const stat = await fs.stat(path);
    if (stat.size > 64 * 1024 * 1024) throw new AppError('The file is larger than 64 MB.', 'TOO_LARGE');
    const text = (await fs.readFile(path)).toString('utf8');
    return this.importText(bookId, text);
  }

  importText(bookId: string, text: string): { imported: number; skipped: number } {
    const book = this.book(bookId);
    const existingUids = new Set([...this.bookMap(bookId).values()].map((e) => e.contact.uid));
    let imported = 0;
    let skipped = 0;
    for (const card of parseVCards(text)) {
      const parsed = contactFromVCard(card);
      if (!parsed.fullName && !parsed.emails.length) {
        skipped++;
        continue;
      }
      if (parsed.uid && existingUids.has(parsed.uid)) {
        skipped++;
        continue;
      }
      const uid = parsed.uid || randomUUID();
      const full = card.some((p) => p.name === 'UID') ? card : [...card, { group: '', name: 'UID', params: {}, value: uid }];
      const version = full.find((p) => p.name === 'VERSION');
      // vCard 2.1 is read but always written as 3.0.
      if (version && version.value.startsWith('2')) version.value = '3.0';
      this.store(bookId, { ...parsed, uid, id: randomUUID(), bookId, favorite: false, usageCount: 0, lastUsedAt: 0, pending: book.kind === 'carddav' ? 'create' : null }, full);
      existingUids.add(uid);
      imported++;
    }
    if (imported) {
      this.touch(bookId);
      if (book.kind === 'carddav') void this.sync(bookId).catch(() => undefined);
    }
    return { imported, skipped };
  }

  exportText(bookId: string | null, ids: string[] | null): string {
    const wanted = ids ? new Set(ids) : null;
    const out: string[] = [];
    for (const contact of this.list(bookId, '')) {
      if (wanted && !wanted.has(contact.id)) continue;
      const vcard = this.byId.get(contact.id)?.vcard;
      if (vcard) out.push(vcard);
    }
    return out.join('');
  }

  /** Groups of contacts that share an e-mail address or, without one, the same name. */
  duplicates(bookId: string | null): string[][] {
    const groups = new Map<string, Set<string>>();
    for (const contact of this.list(bookId, '')) {
      const keys = contact.emails.length ? contact.emails.map((e) => `e:${e.value.trim().toLowerCase()}`) : contact.fullName ? [`n:${fold(contact.fullName)}`] : [];
      for (const key of keys) {
        const set = groups.get(key) ?? new Set<string>();
        set.add(contact.id);
        groups.set(key, set);
      }
    }
    const seen = new Set<string>();
    const out: string[][] = [];
    for (const set of groups.values()) {
      if (set.size < 2) continue;
      const ids = [...set].sort();
      const key = ids.join('|');
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(ids);
    }
    return out;
  }

  /** Combines several contacts into the first one; nothing that is filled in gets lost. */
  async merge(ids: string[]): Promise<Contact> {
    const entries = ids.map((id) => this.byId.get(id)).filter((e): e is StoredContact => Boolean(e));
    if (entries.length < 2) throw new AppError('Choose at least two contacts to merge.', 'BAD_REQUEST');
    const [main, ...others] = entries.map((e) => e.contact);
    const merged: ContactInput = { ...main, emails: [...main.emails], phones: [...main.phones], addresses: [...main.addresses], urls: [...main.urls], categories: [...main.categories] };
    const textFields = ['fullName', 'prefix', 'firstName', 'middleName', 'lastName', 'suffix', 'nickname', 'organization', 'department', 'title', 'birthday', 'anniversary'] as const;
    for (const other of others) {
      for (const field of textFields) if (!merged[field] && other[field]) merged[field] = other[field];
      for (const email of other.emails) if (!merged.emails.some((e) => e.value.toLowerCase() === email.value.toLowerCase())) merged.emails.push({ ...email, pref: false });
      for (const phone of other.phones) if (!merged.phones.some((p) => p.value.replace(/\D/g, '') === phone.value.replace(/\D/g, ''))) merged.phones.push({ ...phone, pref: false });
      for (const url of other.urls) if (!merged.urls.some((u) => u.value === url.value)) merged.urls.push(url);
      for (const address of other.addresses) {
        const index = merged.addresses.findIndex((a) => a.street === address.street && a.city === address.city);
        if (index < 0) merged.addresses.push(address);
        else {
          // The same address in both: what one of them leaves empty is taken from the other.
          const known = merged.addresses[index];
          merged.addresses[index] = { ...known, region: known.region || address.region, postalCode: known.postalCode || address.postalCode, country: known.country || address.country };
        }
      }
      for (const category of other.categories) if (!merged.categories.includes(category)) merged.categories.push(category);
      if (other.notes && !merged.notes.includes(other.notes)) merged.notes = [merged.notes, other.notes].filter(Boolean).join('\n\n');
      merged.favorite ||= other.favorite;
    }
    const saved = await this.save(merged);
    const stored = this.byId.get(saved.id);
    if (stored) {
      stored.contact.usageCount = entries.reduce((sum, e) => sum + e.contact.usageCount, 0);
      stored.contact.lastUsedAt = Math.max(...entries.map((e) => e.contact.lastUsedAt));
    }
    await this.delete(others.map((o) => o.id));
    return saved;
  }

  /* ---- synchronisation ---- */

  private scheduleSync(): void {
    if (this.syncTimer) clearInterval(this.syncTimer);
    // Looks every minute which books are due; each book has its own interval.
    this.syncTimer = setInterval(() => {
      const now = Date.now();
      for (const book of this.host.books()) {
        if (book.kind !== 'carddav' || book.syncMinutes <= 0) continue;
        const last = book.lastSyncAt ? Date.parse(book.lastSyncAt) : 0;
        if (now - last >= book.syncMinutes * 60000) void this.sync(book.id).catch(() => undefined);
      }
    }, 60000);
  }

  async syncAll(bookId: string | null): Promise<SyncReport[]> {
    const books = this.host.books().filter((b) => b.kind === 'carddav' && (!bookId || b.id === bookId));
    return Promise.all(books.map((b) => this.sync(b.id)));
  }

  /** Uploads what changed here, then takes over what changed on the server. */
  sync(bookId: string): Promise<SyncReport> {
    const running = this.syncing.get(bookId);
    if (running) {
      this.syncAgain.add(bookId);
      return running;
    }
    const run = this.runSync(bookId).finally(() => {
      this.syncing.delete(bookId);
      // What was changed after the run had looked at it is still waiting: it gets a run of its own.
      if (this.syncAgain.delete(bookId) && [...(this.books.get(bookId)?.values() ?? [])].some((entry) => entry.contact.pending)) void this.sync(bookId).catch(() => undefined);
    });
    this.syncing.set(bookId, run);
    return run;
  }

  private async runSync(bookId: string): Promise<SyncReport> {
    const report: SyncReport = { bookId, added: 0, updated: 0, removed: 0, uploaded: 0, conflicts: 0, error: '' };
    const book = this.host.books().find((b) => b.id === bookId);
    if (!book || book.kind !== 'carddav') return report;
    const map = this.bookMap(bookId);
    const client = new DavClient({ username: book.username, password: book.password ?? '', policy: this.host.policy, trace: this.host.trace.channel('', `carddav ${book.name}`), allowHttp: this.host.allowHttp });
    const base = book.url.endsWith('/') ? book.url : `${book.url}/`;
    try {
      // Without a password the server would only count a failed login.
      if (book.username && !book.password) throw new AppError('No password is saved for this address book. Enter it in the settings of the address book.', 'NO_PASSWORD');
      // 1. Our changes go up first. A card that changed on the server in the meantime is not overwritten.
      const refetch: string[] = [];
      if (!book.readOnly) {
        for (const entry of [...map.values()]) {
          const { contact } = entry;
          if (contact.pending === 'delete') {
            if (entry.href) {
              const result = await client.delete(entry.href, entry.etag);
              if (result === 'conflict') {
                report.conflicts++;
                contact.pending = null;
                refetch.push(entry.href);
                continue;
              }
            }
            map.delete(contact.id);
            this.byId.delete(contact.id);
            report.uploaded++;
          } else if (contact.pending === 'create' || contact.pending === 'update') {
            const href = entry.href || new URL(`${encodeURIComponent(contact.uid || randomUUID())}.vcf`, base).toString();
            const result = await client.put(href, entry.vcard, entry.href ? entry.etag : null);
            if (result === 'conflict') {
              report.conflicts++;
              if (entry.href) {
                // Somebody else changed it too: the version of the server wins and is fetched below.
                contact.pending = null;
                refetch.push(entry.href);
              } else {
                // The name is taken on the server: try again under a fresh one next time. The card
                // carries the new UID too – a server refuses two cards with the same one.
                contact.uid = randomUUID();
                entry.vcard = serializeVCard((parseVCards(entry.vcard)[0] ?? []).map((p) => (p.name === 'UID' ? { ...p, value: contact.uid } : p)));
              }
              continue;
            }
            entry.href = href;
            entry.etag = result.etag;
            contact.pending = null;
            report.uploaded++;
            // Servers may rewrite a card while storing it; without an ETag we look again.
            if (!result.etag) refetch.push(href);
          }
        }
      }

      // 2. What happened on the server?
      const changes = await client.changes(base, book.syncToken);
      const byHref = new Map<string, StoredContact>();
      for (const entry of map.values()) if (entry.href) byHref.set(entry.href, entry);
      const wanted = new Set(refetch);
      if (changes.incremental) {
        for (const item of changes.changed) if (byHref.get(item.href)?.etag !== item.etag || !item.etag) wanted.add(item.href);
        for (const href of changes.removed) {
          const entry = byHref.get(href);
          if (!entry || entry.contact.pending) continue;
          map.delete(entry.contact.id);
          this.byId.delete(entry.contact.id);
          report.removed++;
        }
      } else {
        const onServer = new Set(changes.changed.map((i) => i.href));
        for (const item of changes.changed) if (byHref.get(item.href)?.etag !== item.etag || !item.etag) wanted.add(item.href);
        for (const [href, entry] of byHref) {
          if (onServer.has(href) || entry.contact.pending) continue;
          map.delete(entry.contact.id);
          this.byId.delete(entry.contact.id);
          report.removed++;
        }
      }

      // 3. Download what is new or different.
      for (const fetched of await client.fetchCards(base, [...wanted])) {
        const card = parseVCards(fetched.data)[0];
        if (!card) continue;
        const existing = byHref.get(fetched.href);
        if (existing?.contact.pending) continue;
        const parsed = contactFromVCard(card);
        const contact: Contact = {
          ...parsed,
          id: existing?.contact.id ?? randomUUID(),
          bookId,
          favorite: existing?.contact.favorite ?? false,
          usageCount: existing?.contact.usageCount ?? 0,
          lastUsedAt: existing?.contact.lastUsedAt ?? 0,
          pending: null,
        };
        this.store(bookId, contact, card, fetched.href, fetched.etag);
        if (existing) report.updated++;
        else report.added++;
      }
      await this.host.noteSync(bookId, { syncToken: changes.syncToken, ctag: changes.ctag, lastSyncAt: new Date().toISOString(), lastSyncError: '' });
    } catch (err) {
      report.error = errorMessage(err);
      await this.host.noteSync(bookId, { lastSyncAt: new Date().toISOString(), lastSyncError: report.error }).catch(() => undefined);
    }
    this.touch(bookId);
    return report;
  }
}
