/*
 * Mailfish – importing a Thunderbird profile: accounts with their identities and signatures,
 * address books, tags and message filters.
 *
 * The profile is only ever read. Passwords stay where they are: Mailfish asks for them. Messages are
 * not copied either – they are on the mail server, and Mailfish fetches them from there.
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { promises as fs, type Stats } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { DatabaseSync as Database } from 'node:sqlite';
import { ACCOUNT_COLORS, DEFAULT_TAGS, newAccountInput } from '../../shared/defaults';
import { checkRule } from '../../shared/rules';
import type { AccountInput, ConnectionSecurity, Tag, ThunderbirdChoice, ThunderbirdPreview, ThunderbirdProfile, ThunderbirdResult, VaultData } from '../../shared/types';
import type { ContactsService } from '../contacts/service';
import { contactFromVCard, escapeText, parseVCards, serializeVCard, splitValue, type VCard } from '../contacts/vcard';
import { sanitizeFragment } from '../mail/sanitize';
import { plainAllowed } from '../mail/session';
import { AppError, errorMessage, newId } from '../util';
import { EMAIL_PATTERN, type Vault } from '../vault/vault';
import { parseFilterFile, parsePrefs, parseProfilesIni, prefFlag, prefList, prefNumber, prefText, translateFilter, type Prefs, type TranslatedFilter } from './thunderbird-files';

const MAX_TEXT = 32 * 1024 * 1024;
const MAX_SIGNATURE = 200 * 1024;
const DEFAULT_BOOKS: Record<string, { file: string; name: string }> = {
  pab: { file: 'abook.sqlite', name: 'Personal Address Book' },
  history: { file: 'history.sqlite', name: 'Collected Addresses' },
};

/* ------------------------------------------------------------------ */
/* Finding profiles                                                     */
/* ------------------------------------------------------------------ */

async function statOf(file: string): Promise<Stats | null> {
  // lstat: a link inside the profile is not followed to somewhere else.
  return fs.lstat(file).catch(() => null);
}

async function readText(file: string, max: number): Promise<string | null> {
  const stat = await statOf(file);
  if (!stat?.isFile() || stat.size > max) return null;
  return fs.readFile(file, 'utf8').catch(() => null);
}

/** The folders in which Thunderbird keeps its profiles for this Windows user: the normal installation and the one from the Microsoft Store. */
export async function thunderbirdRoots(env: NodeJS.ProcessEnv = process.env): Promise<string[]> {
  const roots: string[] = [];
  if (env.APPDATA) roots.push(path.join(env.APPDATA, 'Thunderbird'));
  if (env.LOCALAPPDATA) {
    const packages = path.join(env.LOCALAPPDATA, 'Packages');
    for (const name of await fs.readdir(packages).catch(() => [] as string[])) {
      if (/thunderbird/i.test(name)) roots.push(path.join(packages, name, 'LocalCache', 'Roaming', 'Thunderbird'));
    }
  }
  return roots;
}

export async function findThunderbirdProfiles(roots: string[]): Promise<ThunderbirdProfile[]> {
  const found: ThunderbirdProfile[] = [];
  for (const root of roots) {
    const ini = await readText(path.join(root, 'profiles.ini'), 1024 * 1024);
    if (!ini) continue;
    for (const entry of parseProfilesIni(ini)) {
      const dir = entry.relative ? path.resolve(root, entry.path) : path.resolve(entry.path);
      const prefs = await statOf(path.join(dir, 'prefs.js'));
      if (!prefs?.isFile() || found.some((p) => p.dir.toLowerCase() === dir.toLowerCase())) continue;
      found.push({ dir, name: entry.name, isDefault: entry.isDefault, changedAt: Math.round(prefs.mtimeMs) });
    }
  }
  return found.sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || b.changedAt - a.changedAt);
}

/* ------------------------------------------------------------------ */
/* Reading a profile                                                    */
/* ------------------------------------------------------------------ */

interface FoundSignature {
  name: string;
  html: string;
}

interface FoundAccount {
  key: string;
  name: string;
  email: string;
  /** Empty when Mailfish cannot use the account; `reason` says why. */
  input: AccountInput | null;
  reason: string;
  notes: string[];
  /** Per identity: the signature, or null. */
  signatures: (FoundSignature | null)[];
  user: string;
  host: string;
  filters: (TranslatedFilter | { name: string; reason: string })[];
}

interface FoundBook {
  key: string;
  name: string;
  kind: 'local' | 'collected' | 'carddav' | 'unsupported';
  cards: VCard[];
  lists: number;
  url: string;
  username: string;
  syncMinutes: number;
  note: string;
}

export interface FoundProfile {
  dir: string;
  accounts: FoundAccount[];
  books: FoundBook[];
  tags: Tag[];
  notes: string[];
}

function within(dir: string, target: string): boolean {
  const relative = path.relative(dir, target);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

/** 0 = none, 1 = STARTTLS if possible, 2 = STARTTLS, 3 = TLS. */
function securityOf(type: number, port: number, tlsPort: number): ConnectionSecurity {
  if (type === 3 || (type === 0 && port === tlsPort)) return 'tls';
  return type === 0 ? 'none' : 'starttls';
}

const textToHtml = (text: string): string =>
  text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\r?\n/g, '<br>');

async function readSignature(prefs: Prefs, id: string, notes: string[]): Promise<string> {
  const base = `mail.identity.${id}`;
  const file = prefText(prefs, `${base}.sig_file`);
  if (prefFlag(prefs, `${base}.attach_signature`, false) && file) {
    // Only an ordinary text file on a drive of this computer: a network address would make Windows log in there.
    const ok = /^[a-z]:[\\/]/i.test(file) && /\.(html?|txt|sig|asc)$/i.test(file);
    const content = ok ? await readText(path.resolve(file), MAX_SIGNATURE) : null;
    if (content !== null) {
      notes.push(`The signature was read from the file ${path.basename(file)}.`);
      return /\.html?$/i.test(file) ? content : textToHtml(content);
    }
    notes.push(`The signature file ${path.basename(file)} could not be used (only text and HTML files on this computer are read).`);
  }
  const inline = prefText(prefs, `${base}.htmlSigText`);
  if (!inline) return '';
  return prefFlag(prefs, `${base}.htmlSigFormat`, false) ? inline : textToHtml(inline);
}

async function readAccount(dir: string, prefs: Prefs, key: string, color: string): Promise<FoundAccount | null> {
  const server = prefText(prefs, `mail.account.${key}.server`);
  const base = `mail.server.${server}`;
  const type = prefText(prefs, `${base}.type`).toLowerCase();
  if (!server || type === 'none' || type === '') return null;

  const host = prefText(prefs, `${base}.hostname`) || prefText(prefs, `${base}.realhostname`);
  const user = prefText(prefs, `${base}.userName`) || prefText(prefs, `${base}.realuserName`);
  const ids = prefList(prefs, `mail.account.${key}.identities`).filter((id) => EMAIL_PATTERN.test(prefText(prefs, `mail.identity.${id}.useremail`)));
  const email = ids.length ? prefText(prefs, `mail.identity.${ids[0]}.useremail`) : '';
  const found: FoundAccount = { key, name: prefText(prefs, `${base}.name`) || email || host, email, input: null, reason: '', notes: [], signatures: [], user: user.toLowerCase(), host: host.toLowerCase(), filters: [] };

  if (type !== 'imap') {
    found.reason = type === 'pop3' ? 'Uses POP3. Mailfish works with IMAP – most providers offer both, so you can add this account by hand.' : type === 'nntp' ? 'Newsgroups are not supported.' : type === 'rss' ? 'News feeds are not supported.' : `The account type “${type}” is not supported.`;
    return found;
  }
  if (!email) {
    found.reason = 'No e-mail address is set for this account.';
    return found;
  }

  const imapType = prefs.has(`${base}.socketType`) ? prefNumber(prefs, `${base}.socketType`, 0) : prefFlag(prefs, `${base}.isSecure`, false) ? 3 : 0;
  const imapPort = prefNumber(prefs, `${base}.port`, imapType === 3 ? 993 : 143);
  const smtpId = prefText(prefs, `mail.identity.${ids[0]}.smtpServer`) || prefText(prefs, 'mail.smtp.defaultserver') || prefList(prefs, 'mail.smtpservers')[0] || '';
  const smtpBase = `mail.smtpserver.${smtpId}`;
  const smtpHost = smtpId ? prefText(prefs, `${smtpBase}.hostname`) : '';
  if (!smtpHost) {
    found.reason = 'No outgoing server (SMTP) is set for this account.';
    return found;
  }
  const smtpType = prefNumber(prefs, `${smtpBase}.try_ssl`, 0);
  const smtpPort = prefNumber(prefs, `${smtpBase}.port`, smtpType === 3 ? 465 : 587) || 587;
  const smtpUser = prefText(prefs, `${smtpBase}.username`);
  const noAuth = !smtpUser || prefNumber(prefs, `${smtpBase}.authMethod`, 3) === 1;

  const input = newAccountInput();
  input.name = found.name.slice(0, 120);
  input.email = email;
  input.color = color;
  input.imap = { host, port: imapPort, security: securityOf(imapType, imapPort, 993), username: user };
  input.smtp = { host: smtpHost, port: smtpPort, security: securityOf(smtpType, smtpPort, 465), username: noAuth ? '' : smtpUser, sameAsImap: !noAuth && smtpUser.toLowerCase() === user.toLowerCase(), noAuth };
  input.sync.intervalMinutes = Math.min(720, Math.max(1, Math.round(prefNumber(prefs, `${base}.check_time`, 10)) || 10));
  input.saveSent = prefFlag(prefs, `mail.identity.${ids[0]}.fcc`, true);
  for (const id of ids) {
    const at = `mail.identity.${id}`;
    const address = prefText(prefs, `${at}.useremail`);
    input.identities.push({
      id: newId(),
      name: prefText(prefs, `${at}.fullName`),
      email: address,
      replyTo: prefText(prefs, `${at}.reply_to`),
      organization: prefText(prefs, `${at}.organization`),
      signatureId: null,
      autoBcc: prefFlag(prefs, `${at}.doBcc`, false) ? prefText(prefs, `${at}.doBccList`) : '',
    });
    const html = sanitizeFragment(await readSignature(prefs, id, found.notes)).trim();
    found.signatures.push(html ? { name: (prefText(prefs, `${at}.label`) || address).slice(0, 120), html } : null);
  }
  input.defaultIdentityId = input.identities[0].id;
  if (prefNumber(prefs, `${base}.authMethod`, 3) === 10) found.notes.push('Thunderbird signs in to this account through a browser window (OAuth). Mailfish needs a password for it: create an app password at your provider.');
  if (ids.some((id) => prefText(prefs, `mail.identity.${id}.smtpServer`) && prefText(prefs, `mail.identity.${id}.smtpServer`) !== smtpId)) found.notes.push('Some of its addresses use another outgoing server. In Mailfish all addresses of an account send through the same one.');
  found.input = input;

  // The filters lie in the folder of the server. Only a folder inside the profile is looked at.
  const relative = prefText(prefs, `${base}.directory-rel`);
  const folder = path.resolve(dir, relative.startsWith('[ProfD]') ? relative.slice(7) : path.join('ImapMail', host));
  if (within(dir, folder)) {
    const text = await readText(path.join(folder, 'msgFilterRules.dat'), MAX_TEXT);
    if (text) {
      const own = (address: { user: string; host: string }): boolean => address.host === found.host && address.user === found.user;
      found.filters = parseFilterFile(text).slice(0, 2000).map((raw) => translateFilter(raw, own));
    }
  }
  return found;
}

/* ---- address books ---- */

/** Opens an address book without leaving a trace in the profile. */
async function openBook(file: string): Promise<{ db: Database; stale: boolean }> {
  const sqlite = process.getBuiltinModule('node:sqlite');
  // While Thunderbird runs, its latest changes lie in a second file. SQLite reads both when its own index of them exists already;
  // otherwise it would have to create one, so the book is opened as a file that cannot change – which touches nothing.
  const [log, index] = [await statOf(`${file}-wal`), await statOf(`${file}-shm`)];
  const pending = Boolean(log?.isFile() && log.size > 0);
  if (pending && index?.isFile()) {
    let db: Database | null = null;
    try {
      db = new sqlite.DatabaseSync(file, { readOnly: true });
      db.prepare('SELECT count(*) AS n FROM sqlite_master').get();
      return { db, stale: false };
    } catch {
      // Locked by Thunderbird.
      db?.close();
    }
  }
  const url = pathToFileURL(file);
  url.search = 'immutable=1';
  return { db: new sqlite.DatabaseSync(url, { readOnly: true }), stale: pending };
}

const text = (value: unknown): string => (typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '');

/** A contact written before Thunderbird 102 is a set of single values. */
function legacyCard(p: Map<string, string>): VCard {
  const card: VCard = [];
  const get = (name: string): string => (p.get(name) ?? '').trim();
  const add = (name: string, value: string, type = ''): void => {
    if (value.replace(/[;\s]/g, '')) card.push({ group: '', name, params: type ? { TYPE: type.split(',') } : {}, value });
  };
  const joined = (...names: string[]): string => names.map((name) => escapeText(name ? get(name) : '')).join(';');
  card.push({ group: '', name: 'VERSION', params: {}, value: '3.0' });
  add('FN', escapeText(get('DisplayName') || [get('FirstName'), get('LastName')].filter(Boolean).join(' ') || get('Company') || get('PrimaryEmail')));
  add('N', joined('LastName', 'FirstName', '', '', ''));
  add('NICKNAME', escapeText(get('NickName')));
  add('EMAIL', escapeText(get('PrimaryEmail')), 'PREF');
  add('EMAIL', escapeText(get('SecondEmail')));
  add('TEL', escapeText(get('CellularNumber')), 'CELL');
  add('TEL', escapeText(get('HomePhone')), 'HOME');
  add('TEL', escapeText(get('WorkPhone')), 'WORK');
  add('TEL', escapeText(get('FaxNumber')), 'FAX');
  add('TEL', escapeText(get('PagerNumber')), 'PAGER');
  add('ADR', joined('', 'HomeAddress2', 'HomeAddress', 'HomeCity', 'HomeState', 'HomeZipCode', 'HomeCountry'), 'HOME');
  add('ADR', joined('', 'WorkAddress2', 'WorkAddress', 'WorkCity', 'WorkState', 'WorkZipCode', 'WorkCountry'), 'WORK');
  add('ORG', joined('Company', 'Department').replace(/;$/, ''));
  add('TITLE', escapeText(get('JobTitle')));
  add('URL', escapeText(get('WebPage1')), 'WORK');
  add('URL', escapeText(get('WebPage2')), 'HOME');
  const [year, month, day] = ['BirthYear', 'BirthMonth', 'BirthDay'].map((name) => Number(get(name)));
  if (year > 1000 && month >= 1 && month <= 12 && day >= 1 && day <= 31) add('BDAY', `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`);
  add('NOTE', escapeText([get('Notes'), get('Custom1'), get('Custom2'), get('Custom3'), get('Custom4')].filter(Boolean).join('\n')));
  return card;
}

async function readCards(file: string): Promise<{ cards: VCard[]; lists: number; stale: boolean }> {
  const { db, stale } = await openBook(file);
  try {
    const people = new Map<string, Map<string, string>>();
    for (const row of db.prepare('SELECT card, name, value FROM properties').iterate()) {
      const id = text(row.card);
      if (!id) continue;
      const values = people.get(id) ?? new Map<string, string>();
      values.set(text(row.name), text(row.value));
      people.set(id, values);
    }
    // A mailing list becomes a category of its members: that is how Mailfish addresses a group.
    const groups = new Map<string, string[]>();
    const names = new Map<string, string>();
    for (const row of db.prepare('SELECT uid, name FROM lists').all()) names.set(text(row.uid), text(row.name).trim());
    for (const row of db.prepare('SELECT list, card FROM list_cards').all()) {
      const name = names.get(text(row.list));
      if (name) groups.set(text(row.card), [...(groups.get(text(row.card)) ?? []), name]);
    }
    const cards: VCard[] = [];
    for (const [id, values] of people) {
      if (names.has(id)) continue;
      const card = (values.get('_vCard') ? parseVCards(values.get('_vCard') ?? '')[0] : undefined) ?? legacyCard(values);
      if (!card.some((p) => p.name === 'UID')) card.push({ group: '', name: 'UID', params: {}, value: id });
      const lists = groups.get(id);
      if (lists) {
        const own = card.find((p) => p.name === 'CATEGORIES');
        const all = [...new Set([...(own ? splitValue(own.value, ',').map((v) => v.trim()) : []), ...lists])].filter(Boolean);
        const value = all.map(escapeText).join(',');
        if (own) own.value = value;
        else card.push({ group: '', name: 'CATEGORIES', params: {}, value });
      }
      const { fullName, emails } = contactFromVCard(card);
      if (fullName || emails.length) cards.push(card);
    }
    return { cards, lists: names.size, stale };
  } finally {
    db.close();
  }
}

async function readBooks(dir: string, prefs: Prefs, notes: string[]): Promise<FoundBook[]> {
  const ids = new Set(Object.keys(DEFAULT_BOOKS));
  for (const name of prefs.keys()) {
    const m = /^ldap_2\.servers\.([^.]+)\./.exec(name);
    if (m && m[1] !== 'default') ids.add(m[1]);
  }
  const books: FoundBook[] = [];
  for (const id of ids) {
    const base = `ldap_2.servers.${id}`;
    const standard = Object.prototype.hasOwnProperty.call(DEFAULT_BOOKS, id) ? DEFAULT_BOOKS[id] : undefined;
    const given = prefText(prefs, `${base}.description`);
    // Default books carry the address of a translated text instead of a name.
    const name = (given && !given.startsWith('chrome://') ? given : standard?.name) || id;
    const book: FoundBook = { key: id, name: name.slice(0, 120), kind: id === 'history' ? 'collected' : 'local', cards: [], lists: 0, url: '', username: '', syncMinutes: 0, note: '' };
    const url = prefText(prefs, `${base}.carddav.url`);
    if (url) {
      book.kind = 'carddav';
      book.url = url;
      book.username = prefText(prefs, `${base}.carddav.username`);
      book.syncMinutes = Math.min(1440, Math.max(5, prefNumber(prefs, `${base}.carddav.syncinterval`, 30)));
      books.push(book);
      continue;
    }
    if (/^ldaps?:/i.test(prefText(prefs, `${base}.uri`))) {
      books.push({ ...book, kind: 'unsupported', note: 'Company directories (LDAP) are not supported.' });
      continue;
    }
    if (prefNumber(prefs, `${base}.position`, 1) === 0) continue; // deleted in Thunderbird
    const file = prefText(prefs, `${base}.filename`) || standard?.file || '';
    if (!file || path.basename(file) !== file) continue;
    if (/\.mab$/i.test(file)) {
      const newer = file.replace(/\.mab$/i, '.sqlite');
      if (!(await statOf(path.join(dir, newer)))?.isFile()) {
        if ((await statOf(path.join(dir, file)))?.isFile()) books.push({ ...book, kind: 'unsupported', note: 'Written by an old Thunderbird. Start a current version once – it converts the address book – then import again.' });
        continue;
      }
    }
    const location = path.join(dir, file.replace(/\.mab$/i, '.sqlite'));
    if (!(await statOf(location))?.isFile()) continue;
    try {
      const { cards, lists, stale } = await readCards(location);
      if (stale) notes.push(`Thunderbird is running: the latest changes of the address book “${name}” may be missing. Close Thunderbird and read the profile again to have them all.`);
      if (cards.length) books.push({ ...book, cards, lists });
    } catch (err) {
      books.push({ ...book, kind: 'unsupported', note: `The address book could not be read: ${errorMessage(err)}` });
    }
  }
  return books;
}

/* ---- tags ---- */

function readTags(prefs: Prefs): Tag[] {
  const tags: Tag[] = [];
  for (const [name, value] of prefs) {
    const m = /^mailnews\.tags\.(.+)\.tag$/.exec(name);
    if (!m || typeof value !== 'string' || !value.trim()) continue;
    const color = prefText(prefs, `mailnews.tags.${m[1]}.color`);
    tags.push({ keyword: m[1], name: value.trim().slice(0, 80), color: /^#[0-9a-f]{6}$/i.test(color) ? color.toLowerCase() : '#8b949e' });
  }
  return tags.filter((tag) => /^[^\s(){%*"\\\]\x00-\x20\x7f-\uffff]+$/.test(tag.keyword));
}

/* ---- everything together ---- */

/** Mail that exists only on this computer cannot be fetched from a server. */
async function localFolders(dir: string): Promise<string[]> {
  const names: string[] = [];
  const root = path.join(dir, 'Mail', 'Local Folders');
  for (const name of await fs.readdir(root).catch(() => [] as string[])) {
    if (/\.(msf|dat|html|json|sbd|mozmsgs)$/i.test(name) || /^(Trash|Unsent Messages|filterlog)/i.test(name)) continue;
    const stat = await statOf(path.join(root, name));
    if (stat?.isFile() && stat.size > 0) names.push(name);
  }
  return names;
}

export async function readThunderbirdProfile(dir: string): Promise<FoundProfile> {
  const source = await readText(path.join(dir, 'prefs.js'), MAX_TEXT);
  if (source === null) throw new AppError('This folder is not a Thunderbird profile: it has no file “prefs.js”. In Thunderbird, Help › Troubleshooting Information shows the profile folder.', 'NOT_FOUND');
  const prefs = parsePrefs(source);
  const notes: string[] = [];
  const accounts: FoundAccount[] = [];
  for (const key of prefList(prefs, 'mail.accountmanager.accounts').slice(0, 200)) {
    const account = await readAccount(dir, prefs, key, ACCOUNT_COLORS[accounts.length % ACCOUNT_COLORS.length]);
    if (account) accounts.push(account);
  }
  const books = await readBooks(dir, prefs, notes);
  const local = await localFolders(dir);
  if (local.length) notes.push(`Folders that exist only on this computer (${local.slice(0, 5).join(', ')}${local.length > 5 ? ` and ${local.length - 5} more` : ''}) are not imported. To see them in Mailfish, copy them into a folder of an IMAP account with Thunderbird first.`);
  return { dir, accounts, books, tags: readTags(prefs), notes };
}

/* ------------------------------------------------------------------ */
/* What would happen                                                    */
/* ------------------------------------------------------------------ */

const existingAccount = (data: VaultData, found: FoundAccount): string | null => data.accounts.find((a) => a.email.toLowerCase() === found.email.toLowerCase())?.id ?? null;
/** Tags that are new, and default tags that Thunderbird knows under another name. */
const newTags = (data: VaultData, found: FoundProfile): Tag[] =>
  found.tags.filter((tag) => {
    const known = data.tags.find((t) => t.keyword.toLowerCase() === tag.keyword.toLowerCase());
    if (!known) return true;
    const standard = DEFAULT_TAGS.find((t) => t.keyword.toLowerCase() === tag.keyword.toLowerCase());
    return Boolean(standard) && known.name === standard?.name && known.name !== tag.name;
  });

export function previewOf(found: FoundProfile, data: VaultData): ThunderbirdPreview {
  return {
    dir: found.dir,
    accounts: found.accounts.map((a) => ({
      key: a.key,
      name: a.name,
      email: a.email,
      server: a.host,
      identities: a.input?.identities.length ?? 0,
      signatures: a.signatures.filter(Boolean).length,
      state: !a.input ? 'unsupported' : existingAccount(data, a) ? 'exists' : 'new',
      notes: a.reason ? [a.reason] : a.notes,
    })),
    books: found.books.map((b) => ({ key: b.key, name: b.name, kind: b.kind, contacts: b.cards.length, lists: b.lists, note: b.note })),
    tags: newTags(data, found),
    rules: found.accounts.flatMap((a) =>
      a.filters.map((f, i) => ({
        key: `${a.key}:${i}`,
        account: a.key,
        name: f.name,
        state: 'reason' in f ? ('unsupported' as const) : f.missing.length ? ('partly' as const) : ('ready' as const),
        enabled: !('reason' in f) && f.enabled,
        note: 'reason' in f ? f.reason : f.missing.length ? `without ${f.missing.join(', ')}; it is switched off so that you can look at it first` : '',
      })),
    ),
    notes: found.notes,
  };
}

/* ------------------------------------------------------------------ */
/* Doing it                                                             */
/* ------------------------------------------------------------------ */

export async function importThunderbird(found: FoundProfile, choice: ThunderbirdChoice, target: { vault: Vault; contacts: ContactsService; advancedMode: boolean }): Promise<ThunderbirdResult> {
  const { vault, contacts } = target;
  const result: ThunderbirdResult = { accounts: 0, signatures: 0, books: 0, contacts: 0, known: 0, tags: 0, rules: 0, notes: [] };
  const wanted = { accounts: new Set(choice.accounts), books: new Set(choice.books), rules: new Set(choice.rules) };

  if (choice.tags) {
    for (const tag of newTags(vault.data, found)) {
      await vault.saveTag(tag);
      result.tags++;
    }
  }

  const ids = new Map<string, string>();
  for (const account of found.accounts) {
    const known = existingAccount(vault.data, account);
    if (known) ids.set(account.key, known);
    if (known || !account.input || !wanted.accounts.has(account.key)) continue;
    const input = structuredClone(account.input);
    try {
      for (const [server, label] of [
        [input.imap, 'reading'],
        [input.smtp, 'sending'],
      ] as const) {
        if (server.security !== 'none' || plainAllowed(server.host, target.advancedMode)) continue;
        server.security = 'starttls';
        result.notes.push(`${account.name}: Thunderbird used no encryption for ${label} mail. Mailfish uses STARTTLS instead; if the server does not offer it, the connection is refused.`);
      }
      for (const [i, signature] of account.signatures.entries()) {
        if (!signature) continue;
        const same = vault.data.signatures.find((s) => s.html === signature.html);
        if (!same) result.signatures++;
        input.identities[i].signatureId = (same ?? (await vault.saveSignature(signature))).id;
      }
      input.enabled = choice.connect;
      ids.set(account.key, (await vault.saveAccount(input)).id);
      result.accounts++;
      for (const note of account.notes) result.notes.push(`${account.name}: ${note}`);
    } catch (err) {
      result.notes.push(`${account.name} was not imported: ${errorMessage(err)}`);
    }
  }

  for (const book of found.books) {
    if (book.kind === 'unsupported' || !wanted.books.has(book.key)) continue;
    try {
      if (book.kind === 'carddav') {
        if (vault.data.addressBooks.some((b) => b.url.replace(/\/$/, '') === book.url.replace(/\/$/, ''))) continue;
        await vault.saveBook({ name: book.name, color: ACCOUNT_COLORS[(vault.data.addressBooks.length + 1) % ACCOUNT_COLORS.length], kind: 'carddav', url: book.url, username: book.username, autocomplete: true, readOnly: false, syncMinutes: book.syncMinutes });
        result.books++;
        result.notes.push(`The address book “${book.name}” is kept on a server. Enter its password under Contacts (right-click the address book, then “Edit address book…”) to fetch it.`);
        continue;
      }
      const into =
        vault.data.addressBooks.find((b) => b.kind === 'local' && (book.kind === 'collected' ? b.collected : !b.collected && b.name.toLowerCase() === book.name.toLowerCase())) ??
        (await vault.saveBook({ name: book.name, color: ACCOUNT_COLORS[(vault.data.addressBooks.length + 1) % ACCOUNT_COLORS.length], kind: 'local', url: '', username: '', autocomplete: true, readOnly: false, syncMinutes: 0 }));
      const { imported, skipped } = contacts.importText(into.id, book.cards.map(serializeVCard).join(''));
      result.books++;
      result.contacts += imported;
      result.known += skipped;
    } catch (err) {
      result.notes.push(`The address book “${book.name}” was not imported: ${errorMessage(err)}`);
    }
  }

  for (const account of found.accounts) {
    const accountId = ids.get(account.key);
    if (!accountId) continue;
    for (const [i, filter] of account.filters.entries()) {
      if ('reason' in filter || !wanted.rules.has(`${account.key}:${i}`)) continue;
      if (vault.data.filters.some((r) => r.name === filter.name && r.accountIds.includes(accountId))) continue;
      try {
        checkRule(filter.root, filter.actions);
        const notes = `From Thunderbird.${filter.missing.length ? ` Not imported: ${filter.missing.join(', ')}.` : ''}`;
        await vault.saveFilter({ name: filter.name, enabled: filter.enabled, accountIds: [accountId], root: filter.root, actions: filter.actions, notes });
        result.rules++;
      } catch (err) {
        result.notes.push(`The filter “${filter.name}” was not imported: ${errorMessage(err)}`);
      }
    }
  }
  return result;
}
