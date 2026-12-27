/*
 * Mailfish – the encrypted vault: accounts with their passwords, identities, signatures,
 * text snippets, filter rules, address lists, trusted certificates and the key of the cache.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { EventEmitter } from 'node:events';
import { existsSync, promises as fs } from 'node:fs';
import { ACCOUNT_COLORS, builtinRules, DEFAULT_FILTER_SETTINGS, DEFAULT_TAGS, newAccountInput } from '../../shared/defaults';
import { checkRule, RuleError } from '../../shared/rules';
import type {
  ServerEndpoint,
  SmtpEndpoint,
  Account,
  AccountInput,
  AddressBook,
  AddressBookInput,
  AddressList,
  CertPin,
  FilterRule,
  FilterSettings,
  Identity,
  ImageRule,
  KdfProfile,
  PublicAccount,
  PublicAddressBook,
  PublicVaultData,
  SavedSearch,
  SecretInput,
  Signature,
  Snippet,
  Tag,
  VaultData,
  VaultStatus,
} from '../../shared/types';
import { AppError, SerialQueue, atomicWrite, newId } from '../util';
import { VaultCryptoError, VaultEnvelope, createEnvelope, newStoreKey, openEnvelope, parseEnvelope, resealPayload, unwrapKey } from './crypto';

export const MIN_PASSWORD_LENGTH = 8;
export const BLOCK_LIST_ID = 'list-block';
export const ALLOW_LIST_ID = 'list-allow';

function emptyData(): VaultData {
  const now = new Date().toISOString();
  const book = (name: string, color: string, collected: boolean): AddressBook => ({
    id: newId(),
    name,
    color,
    kind: 'local',
    url: '',
    username: '',
    autocomplete: true,
    collected,
    readOnly: false,
    syncToken: '',
    ctag: '',
    syncMinutes: 0,
    createdAt: now,
  });
  return {
    version: 1,
    storeKey: newStoreKey(),
    accounts: [],
    signatures: [],
    snippets: [],
    filters: builtinRules().map((rule) => ({ ...rule, createdAt: now, updatedAt: now })),
    filterSettings: { ...DEFAULT_FILTER_SETTINGS },
    lists: [
      { id: BLOCK_LIST_ID, name: 'Block list', kind: 'block', entries: [] },
      { id: ALLOW_LIST_ID, name: 'Allow list', kind: 'allow', entries: [] },
    ],
    tags: DEFAULT_TAGS.map((tag) => ({ ...tag })),
    certPins: [],
    imageRules: [],
    savedSearches: [],
    addressBooks: [book('Personal', ACCOUNT_COLORS[0], false), book('Collected addresses', ACCOUNT_COLORS[5], true)],
  };
}

function normalizeAccount(raw: Partial<Account> & { id: string }): Account {
  const base = newAccountInput();
  const now = new Date().toISOString();
  const identities = (Array.isArray(raw.identities) ? raw.identities : []).filter((i) => i && typeof i.id === 'string').map((i) => normalizeIdentity(i));
  return {
    id: raw.id,
    name: raw.name ?? '',
    email: raw.email ?? '',
    color: raw.color || base.color,
    enabled: raw.enabled !== false,
    imap: { ...(base.imap as ServerEndpoint), ...(raw.imap ?? {}) },
    smtp: { ...(base.smtp as SmtpEndpoint), ...(raw.smtp ?? {}) },
    identities,
    defaultIdentityId: identities.some((i) => i.id === raw.defaultIdentityId) ? (raw.defaultIdentityId as string) : (identities[0]?.id ?? ''),
    special: { ...(raw.special ?? {}) },
    sync: { ...base.sync, ...(raw.sync ?? {}) },
    saveSent: raw.saveSent !== false,
    deleteMode: raw.deleteMode === 'permanent' ? 'permanent' : 'trash',
    position: Number(raw.position) || 0,
    createdAt: raw.createdAt ?? now,
    updatedAt: raw.updatedAt ?? now,
  };
}

function normalizeIdentity(raw: Partial<Identity> & { id: string }): Identity {
  return {
    id: raw.id,
    name: raw.name ?? '',
    email: (raw.email ?? '').trim(),
    replyTo: (raw.replyTo ?? '').trim(),
    organization: raw.organization ?? '',
    signatureId: raw.signatureId ?? null,
    autoBcc: (raw.autoBcc ?? '').trim(),
  };
}

function normalizeData(raw: unknown): VaultData {
  const src = (raw ?? {}) as Partial<VaultData>;
  const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
  const withId = <T extends { id: string }>(v: unknown): T[] => arr<T>(v).filter((x) => x && typeof x.id === 'string');
  const fresh = emptyData();
  const lists = withId<AddressList>(src.lists).map((l) => ({ ...l, entries: arr<string>(l.entries).filter((e) => typeof e === 'string') }));
  for (const required of fresh.lists) if (!lists.some((l) => l.id === required.id)) lists.push(required);
  return {
    version: 1,
    storeKey: typeof src.storeKey === 'string' && src.storeKey ? src.storeKey : fresh.storeKey,
    accounts: withId<Account>(src.accounts).map((a) => normalizeAccount(a)),
    signatures: withId<Signature>(src.signatures),
    snippets: withId<Snippet>(src.snippets).map((s) => ({ id: s.id, name: s.name ?? '', shortcut: s.shortcut ?? '', subject: s.subject ?? '', html: s.html ?? '', category: s.category ?? '' })),
    filters: withId<FilterRule>(src.filters).filter((f) => f.root && Array.isArray(f.actions)),
    filterSettings: { ...DEFAULT_FILTER_SETTINGS, ...(src.filterSettings ?? {}) },
    lists,
    tags: arr<Tag>(src.tags).filter((t) => t && typeof t.keyword === 'string'),
    certPins: withId<CertPin>(src.certPins),
    imageRules: arr<ImageRule>(src.imageRules).filter((r) => r && typeof r.sender === 'string'),
    savedSearches: withId<SavedSearch>(src.savedSearches),
    addressBooks: withId<AddressBook>(src.addressBooks),
  };
}

function applySecret(input: SecretInput, existing: string | undefined): string | undefined {
  if (input === undefined) return existing;
  if (input === null || input === '') return undefined;
  return input;
}

export function toPublicAccount(a: Account): PublicAccount {
  const { password: imapPassword, ...imap } = a.imap;
  const { password: smtpPassword, ...smtp } = a.smtp;
  return { ...a, imap: { ...imap, hasPassword: !!imapPassword }, smtp: { ...smtp, hasPassword: !!smtpPassword } };
}

export function toPublicBook(b: AddressBook, contactCount = 0): PublicAddressBook {
  const { password, ...rest } = b;
  return { ...rest, hasPassword: !!password, contactCount };
}

function checkEndpoint(label: string, endpoint: { host: string; port: number }): void {
  if (!endpoint.host.trim()) throw new AppError(`Please enter the ${label} server.`, 'INVALID');
  if (/[\s/@]/.test(endpoint.host.trim())) throw new AppError(`"${endpoint.host}" is not a valid server name.`, 'INVALID');
  const port = Number(endpoint.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new AppError(`The ${label} port must be between 1 and 65535.`, 'INVALID');
}

export const EMAIL_PATTERN = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>".]+$|^[^\s@<>"]+@localhost$|^[^\s@<>"]+@\[[0-9a-f.:]+\]$/i;

export class Vault extends EventEmitter {
  private envelope: VaultEnvelope | null = null;
  private dek: Buffer | null = null;
  private contents: VaultData | null = null;
  private readonly queue = new SerialQueue();
  private backedUp = false;
  /** Supplies the number of contacts per address book for the public view. */
  contactCounter: (bookId: string) => number = () => 0;

  constructor(public readonly file: string) {
    super();
  }

  exists(): boolean {
    return existsSync(this.file);
  }

  get unlocked(): boolean {
    return this.contents !== null;
  }

  /** The decrypted contents. Throws while the vault is locked. */
  get data(): VaultData {
    if (!this.contents) throw new AppError('The vault is locked.', 'LOCKED');
    return this.contents;
  }

  private async readEnvelope(): Promise<VaultEnvelope> {
    let text: string;
    try {
      text = await fs.readFile(this.file, 'utf8');
    } catch {
      throw new AppError('The vault file could not be read.', 'NO_VAULT');
    }
    return parseEnvelope(text);
  }

  async status(): Promise<VaultStatus> {
    const status: VaultStatus = { exists: this.exists(), unlocked: this.unlocked, file: this.file };
    if (!status.exists) return status;
    try {
      const env = this.envelope ?? (await this.readEnvelope());
      status.kdf = { algorithm: env.kdf.algorithm, memoryKiB: env.kdf.memoryKiB, iterations: env.kdf.iterations, parallelism: env.kdf.parallelism };
      status.cipher = env.cipher;
      status.updatedAt = env.updatedAt;
    } catch {
      /* reported when unlocking */
    }
    return status;
  }

  async create(password: string, profile: KdfProfile): Promise<void> {
    if (this.exists()) throw new AppError('A vault already exists at this location.', 'VAULT_EXISTS');
    if (password.length < MIN_PASSWORD_LENGTH) {
      throw new AppError(`The master password must have at least ${MIN_PASSWORD_LENGTH} characters.`, 'WEAK_PASSWORD');
    }
    const data = emptyData();
    const { envelope, dek } = await createEnvelope(password, profile, Buffer.from(JSON.stringify(data), 'utf8'));
    await atomicWrite(this.file, JSON.stringify(envelope, null, 2));
    this.envelope = envelope;
    this.dek = dek;
    this.contents = data;
    this.backedUp = true;
    this.emit('unlocked');
  }

  /** Throws an AppError with code BAD_PASSWORD, CORRUPT or UNSUPPORTED on failure. */
  async unlock(password: string): Promise<void> {
    const envelope = await this.readEnvelope();
    let opened;
    try {
      opened = await openEnvelope(envelope, password);
    } catch (err) {
      if (err instanceof VaultCryptoError) throw new AppError(err.message, err.code);
      throw err;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(opened.plaintext.toString('utf8'));
    } catch {
      opened.dek.fill(0);
      throw new AppError('The vault contents are damaged.', 'CORRUPT');
    } finally {
      opened.plaintext.fill(0);
    }
    this.lockInternal();
    this.envelope = envelope;
    this.dek = opened.dek;
    this.contents = normalizeData(parsed);
    this.backedUp = false;
    this.emit('unlocked');
  }

  private lockInternal(): void {
    if (this.dek) this.dek.fill(0);
    this.dek = null;
    this.envelope = null;
    this.contents = null;
  }

  /** Forgets the data key and the decrypted contents. */
  lock(): void {
    if (!this.unlocked) return;
    this.emit('locking');
    this.lockInternal();
    this.emit('locked');
  }

  async verifyPassword(password: string): Promise<boolean> {
    try {
      const envelope = this.envelope ?? (await this.readEnvelope());
      const key = await unwrapKey(envelope, password);
      key.fill(0);
      return true;
    } catch {
      return false;
    }
  }

  async changePassword(current: string, next: string, profile: KdfProfile): Promise<void> {
    if (!this.unlocked) throw new AppError('Unlock the vault first.', 'LOCKED');
    if (next.length < MIN_PASSWORD_LENGTH) {
      throw new AppError(`The master password must have at least ${MIN_PASSWORD_LENGTH} characters.`, 'WEAK_PASSWORD');
    }
    if (!(await this.verifyPassword(current))) throw new AppError('The current master password is wrong.', 'BAD_PASSWORD');
    await this.queue.run(async () => {
      const plaintext = Buffer.from(JSON.stringify(this.data), 'utf8');
      try {
        const { envelope, dek } = await createEnvelope(next, profile, plaintext);
        envelope.createdAt = this.envelope?.createdAt ?? envelope.createdAt;
        await atomicWrite(this.file, JSON.stringify(envelope, null, 2));
        // The backup copy must not stay readable with the password that was just replaced.
        await fs.copyFile(this.file, `${this.file}.bak`).catch(() => fs.rm(`${this.file}.bak`, { force: true }).catch(() => undefined));
        this.backedUp = true;
        if (this.dek) this.dek.fill(0);
        this.dek = dek;
        this.envelope = envelope;
      } finally {
        plaintext.fill(0);
      }
    });
  }

  /** Keeps the previous vault file as vault.mailfish.bak once per unlocked session. */
  private async backupOnce(force = false): Promise<void> {
    if (this.backedUp && !force) return;
    this.backedUp = true;
    try {
      if (this.exists()) await fs.copyFile(this.file, `${this.file}.bak`);
    } catch {
      /* a failed backup must not block saving */
    }
  }

  private save(): Promise<void> {
    return this.queue.run(async () => {
      if (!this.contents || !this.dek || !this.envelope) throw new AppError('The vault is locked.', 'LOCKED');
      const plaintext = Buffer.from(JSON.stringify(this.contents), 'utf8');
      try {
        const envelope = resealPayload(this.envelope, this.dek, plaintext);
        await this.backupOnce();
        await atomicWrite(this.file, JSON.stringify(envelope, null, 2));
        this.envelope = envelope;
      } finally {
        plaintext.fill(0);
      }
    });
  }

  /** Applies a change to the contents and writes the vault. */
  async update<T>(mutator: (data: VaultData) => T, options: { silent?: boolean } = {}): Promise<T> {
    const result = mutator(this.data);
    await this.save();
    if (!options.silent) this.emit('changed');
    return result;
  }

  publicData(): PublicVaultData {
    const d = this.data;
    return {
      accounts: [...d.accounts].sort((a, b) => a.position - b.position).map(toPublicAccount),
      signatures: d.signatures,
      snippets: d.snippets,
      filters: d.filters,
      filterSettings: d.filterSettings,
      lists: d.lists,
      tags: d.tags,
      certPins: d.certPins,
      imageRules: d.imageRules,
      savedSearches: d.savedSearches,
      addressBooks: d.addressBooks.map((b) => toPublicBook(b, this.contactCounter(b.id))),
    };
  }

  /** Replaces the key of the cache; the caller wipes the cache files that the old key encrypted. */
  async rotateStoreKey(): Promise<void> {
    await this.update(
      (data) => {
        data.storeKey = newStoreKey();
      },
      { silent: true },
    );
  }

  /* ---- accounts ---- */

  getAccount(id: string): Account {
    const account = this.data.accounts.find((a) => a.id === id);
    if (!account) throw new AppError('This account no longer exists.', 'NOT_FOUND');
    return account;
  }

  findAccount(id: string): Account | undefined {
    return this.contents?.accounts.find((a) => a.id === id);
  }

  async saveAccount(input: AccountInput): Promise<PublicAccount> {
    const email = (input.email ?? '').trim();
    if (!EMAIL_PATTERN.test(email)) throw new AppError('Please enter a valid e-mail address.', 'INVALID');
    checkEndpoint('incoming mail (IMAP)', input.imap);
    checkEndpoint('outgoing mail (SMTP)', input.smtp);
    if (!input.imap.username.trim()) throw new AppError('Please enter the user name for the incoming mail server.', 'INVALID');
    const account = await this.update((data) => {
      const existing = input.id ? data.accounts.find((a) => a.id === input.id) : undefined;
      const now = new Date().toISOString();
      let identities = (input.identities ?? []).map((i) => normalizeIdentity({ ...i, id: i.id || newId() })).filter((i) => i.email);
      for (const identity of identities) {
        if (!EMAIL_PATTERN.test(identity.email)) throw new AppError(`"${identity.email}" is not a valid e-mail address.`, 'INVALID');
        if (identity.signatureId && !data.signatures.some((s) => s.id === identity.signatureId)) identity.signatureId = null;
      }
      if (!identities.length) identities = [normalizeIdentity({ id: newId(), name: '', email })];
      const next = normalizeAccount({
        ...(existing ?? {}),
        ...input,
        id: existing?.id ?? newId(),
        name: (input.name ?? '').trim() || email,
        email,
        imap: { ...input.imap, host: input.imap.host.trim(), port: Number(input.imap.port), username: input.imap.username.trim(), password: applySecret(input.imap.password, existing?.imap.password) },
        smtp: {
          ...input.smtp,
          host: input.smtp.host.trim(),
          port: Number(input.smtp.port),
          username: input.smtp.username.trim(),
          password: applySecret(input.smtp.password, existing?.smtp.password),
        },
        identities,
        position: existing?.position ?? data.accounts.reduce((max, a) => Math.max(max, a.position), -1) + 1,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      });
      if (existing) data.accounts[data.accounts.indexOf(existing)] = next;
      else data.accounts.push(next);
      return next;
    });
    return toPublicAccount(account);
  }

  async deleteAccount(id: string): Promise<void> {
    await this.update((data) => {
      data.accounts = data.accounts.filter((a) => a.id !== id);
      for (const rule of data.filters) rule.accountIds = rule.accountIds.filter((a) => a !== id);
    });
  }

  async reorderAccounts(ids: string[]): Promise<void> {
    await this.update((data) => {
      const order = new Map(ids.map((id, index) => [id, index]));
      for (const account of data.accounts) account.position = order.get(account.id) ?? ids.length + account.position;
    });
  }

  /** Stores a password typed at a prompt. */
  async setAccountPassword(id: string, service: 'imap' | 'smtp', password: string): Promise<void> {
    await this.update(
      () => {
        this.getAccount(id)[service].password = password;
      },
      { silent: true },
    );
  }

  /* ---- signatures and snippets ---- */

  async saveSignature(input: Omit<Signature, 'id'> & { id?: string }): Promise<Signature> {
    const name = input.name.trim();
    if (!name) throw new AppError('Please enter a name.', 'INVALID');
    return this.update((data) => {
      const existing = input.id ? data.signatures.find((s) => s.id === input.id) : undefined;
      if (existing) {
        existing.name = name;
        existing.html = input.html;
        return existing;
      }
      const signature: Signature = { id: newId(), name, html: input.html };
      data.signatures.push(signature);
      return signature;
    });
  }

  async deleteSignature(id: string): Promise<void> {
    await this.update((data) => {
      data.signatures = data.signatures.filter((s) => s.id !== id);
      for (const account of data.accounts) for (const identity of account.identities) if (identity.signatureId === id) identity.signatureId = null;
    });
  }

  async saveSnippet(input: Omit<Snippet, 'id'> & { id?: string }): Promise<Snippet> {
    const name = input.name.trim();
    if (!name) throw new AppError('Please enter a name.', 'INVALID');
    const shortcut = (input.shortcut ?? '').trim();
    if (shortcut && /\s/.test(shortcut)) throw new AppError('The shortcut must not contain spaces.', 'INVALID');
    return this.update((data) => {
      const clash = shortcut ? data.snippets.find((s) => s.shortcut === shortcut && s.id !== input.id) : undefined;
      if (clash) throw new AppError(`The shortcut "${shortcut}" is already used by "${clash.name}".`, 'DUPLICATE');
      const existing = input.id ? data.snippets.find((s) => s.id === input.id) : undefined;
      const next: Snippet = { id: existing?.id ?? newId(), name, shortcut, subject: input.subject ?? '', html: input.html, category: (input.category ?? '').trim() };
      if (existing) data.snippets[data.snippets.indexOf(existing)] = next;
      else data.snippets.push(next);
      return next;
    });
  }

  async deleteSnippet(id: string): Promise<void> {
    await this.update((data) => {
      data.snippets = data.snippets.filter((s) => s.id !== id);
    });
  }

  /* ---- tags and saved searches ---- */

  async saveTag(tag: Tag): Promise<void> {
    const keyword = tag.keyword.trim();
    // IMAP keywords are atoms: no spaces, brackets, quotes or control characters.
    if (!keyword || /[\s(){%*"\\\]]/.test(keyword) || /[^\x21-\x7e]/.test(keyword)) throw new AppError('A keyword may only contain letters, digits and - _ $ . (no spaces).', 'INVALID');
    if (!tag.name.trim()) throw new AppError('Please enter a name.', 'INVALID');
    await this.update((data) => {
      const existing = data.tags.find((t) => t.keyword.toLowerCase() === keyword.toLowerCase());
      if (existing) Object.assign(existing, { name: tag.name.trim(), color: tag.color });
      else data.tags.push({ keyword, name: tag.name.trim(), color: tag.color });
    });
  }

  async deleteTag(keyword: string): Promise<void> {
    await this.update((data) => {
      data.tags = data.tags.filter((t) => t.keyword !== keyword);
    });
  }

  async saveSearch(input: Omit<SavedSearch, 'id'> & { id?: string }): Promise<SavedSearch> {
    const name = input.name.trim();
    if (!name) throw new AppError('Please enter a name.', 'INVALID');
    return this.update((data) => {
      const existing = input.id ? data.savedSearches.find((s) => s.id === input.id) : undefined;
      const next: SavedSearch = { id: existing?.id ?? newId(), name, query: input.query, scope: input.scope };
      if (existing) data.savedSearches[data.savedSearches.indexOf(existing)] = next;
      else data.savedSearches.push(next);
      return next;
    });
  }

  async deleteSearch(id: string): Promise<void> {
    await this.update((data) => {
      data.savedSearches = data.savedSearches.filter((s) => s.id !== id);
    });
  }

  /* ---- filters ---- */

  async saveFilter(input: Omit<FilterRule, 'id' | 'matchCount' | 'lastMatchedAt' | 'createdAt' | 'updatedAt'> & { id?: string }): Promise<FilterRule> {
    const name = input.name.trim();
    if (!name) throw new AppError('Please give the rule a name.', 'INVALID');
    // A rule runs on every arriving message: only a checked, rebuilt copy is stored.
    let checked: ReturnType<typeof checkRule>;
    try {
      checked = checkRule(input.root, input.actions);
    } catch (err) {
      if (err instanceof RuleError) throw new AppError(err.message, 'INVALID');
      throw err;
    }
    if (name.length > 200) throw new AppError('The name of the rule is too long.', 'INVALID');
    return this.update((data) => {
      const existing = input.id ? data.filters.find((f) => f.id === input.id) : undefined;
      const now = new Date().toISOString();
      const next: FilterRule = {
        id: existing?.id ?? newId(),
        name,
        enabled: input.enabled !== false,
        accountIds: (Array.isArray(input.accountIds) ? input.accountIds : []).filter((id) => data.accounts.some((a) => a.id === id)),
        root: checked.root,
        actions: checked.actions,
        builtin: existing?.builtin,
        notes: typeof input.notes === 'string' ? input.notes.slice(0, 4000) : '',
        matchCount: existing?.matchCount ?? 0,
        lastMatchedAt: existing?.lastMatchedAt,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };
      if (existing) data.filters[data.filters.indexOf(existing)] = next;
      else data.filters.push(next);
      return next;
    });
  }

  /** A folder has a new path: rules of the account and its chosen special folders follow. */
  async folderRenamed(accountId: string, sharedWith: string[], rename: (path: string) => string): Promise<void> {
    const concerned = (rule: FilterRule): boolean => (rule.accountIds.length ? rule.accountIds.includes(accountId) && !rule.accountIds.some((id) => sharedWith.includes(id)) : !sharedWith.length);
    const target = (action: FilterRule['actions'][number]): boolean => (action.type === 'move' || action.type === 'copy') && rename(action.folder) !== action.folder;
    const special = this.data.accounts.find((a) => a.id === accountId)?.special ?? {};
    if (!this.data.filters.some((rule) => concerned(rule) && rule.actions.some(target)) && !Object.values(special).some((p) => p && rename(p) !== p)) return;
    await this.update((data) => {
      for (const rule of data.filters) if (concerned(rule)) rule.actions = rule.actions.map((action) => (action.type === 'move' || action.type === 'copy' ? { ...action, folder: rename(action.folder) } : action));
      const account = data.accounts.find((a) => a.id === accountId);
      if (account) for (const [role, p] of Object.entries(account.special) as [keyof typeof account.special, string | undefined][]) if (p) account.special[role] = rename(p);
    });
  }

  async deleteFilter(id: string): Promise<void> {
    await this.update((data) => {
      data.filters = data.filters.filter((f) => f.id !== id);
    });
  }

  async reorderFilters(ids: string[]): Promise<void> {
    await this.update((data) => {
      const order = new Map(ids.map((id, index) => [id, index]));
      data.filters.sort((a, b) => (order.get(a.id) ?? 1e9) - (order.get(b.id) ?? 1e9));
    });
  }

  /** Brings back built-in rules that were deleted; existing ones are left as they are. */
  async restoreBuiltinFilters(): Promise<number> {
    return this.update((data) => {
      const now = new Date().toISOString();
      const missing = builtinRules().filter((rule) => !data.filters.some((f) => f.id === rule.id));
      data.filters.push(...missing.map((rule) => ({ ...rule, createdAt: now, updatedAt: now })));
      return missing.length;
    });
  }

  async noteFilterMatches(counts: Map<string, number>): Promise<void> {
    if (!counts.size || !this.unlocked) return;
    await this.update(
      (data) => {
        const now = new Date().toISOString();
        for (const rule of data.filters) {
          const n = counts.get(rule.id);
          if (!n) continue;
          rule.matchCount += n;
          rule.lastMatchedAt = now;
        }
      },
      { silent: true },
    );
  }

  async saveFilterSettings(settings: FilterSettings): Promise<void> {
    await this.update((data) => {
      data.filterSettings = {
        enabled: !!settings.enabled,
        spamThreshold: Math.min(100, Math.max(0.5, Number(settings.spamThreshold) || DEFAULT_FILTER_SETTINGS.spamThreshold)),
        spamAction: ['junk', 'tag', 'none'].includes(settings.spamAction) ? settings.spamAction : 'junk',
        learning: !!settings.learning,
        trustContacts: !!settings.trustContacts,
      };
    });
  }

  /* ---- address lists ---- */

  async saveList(input: Omit<AddressList, 'id'> & { id?: string }): Promise<AddressList> {
    const name = input.name.trim();
    if (!name) throw new AppError('Please enter a name.', 'INVALID');
    const entries = [...new Set(input.entries.map((e) => e.trim().toLowerCase()).filter(Boolean))];
    return this.update((data) => {
      const existing = input.id ? data.lists.find((l) => l.id === input.id) : undefined;
      if (existing) {
        existing.name = name;
        existing.entries = entries;
        return existing;
      }
      const list: AddressList = { id: newId(), name, kind: 'custom', entries };
      data.lists.push(list);
      return list;
    });
  }

  async deleteList(id: string): Promise<void> {
    if (id === BLOCK_LIST_ID || id === ALLOW_LIST_ID) throw new AppError('The block list and the allow list cannot be deleted.', 'INVALID');
    await this.update((data) => {
      data.lists = data.lists.filter((l) => l.id !== id);
    });
  }

  /** Adds an address or "@domain" to the block or allow list and takes it off the other one. */
  async addListEntry(kind: 'block' | 'allow', entry: string): Promise<void> {
    const value = entry.trim().toLowerCase();
    if (!value) return;
    await this.update((data) => {
      const target = data.lists.find((l) => l.id === (kind === 'block' ? BLOCK_LIST_ID : ALLOW_LIST_ID));
      const other = data.lists.find((l) => l.id === (kind === 'block' ? ALLOW_LIST_ID : BLOCK_LIST_ID));
      if (target && !target.entries.includes(value)) target.entries.push(value);
      if (other) other.entries = other.entries.filter((e) => e !== value);
    });
  }

  /* ---- certificates and picture rules ---- */

  findPin(host: string, port: number): CertPin | undefined {
    const h = host.toLowerCase();
    return this.contents?.certPins.find((p) => p.host.toLowerCase() === h && p.port === port);
  }

  async savePin(pin: Omit<CertPin, 'id' | 'addedAt'>): Promise<void> {
    await this.update((data) => {
      const h = pin.host.toLowerCase();
      data.certPins = data.certPins.filter((p) => !(p.host.toLowerCase() === h && p.port === pin.port));
      data.certPins.push({ ...pin, id: newId(), addedAt: new Date().toISOString() });
    });
  }

  async deletePin(id: string): Promise<void> {
    await this.update((data) => {
      data.certPins = data.certPins.filter((p) => p.id !== id);
    });
  }

  /** undefined when there is no rule for this sender. */
  imageDecision(address: string): boolean | undefined {
    const a = address.trim().toLowerCase();
    if (!a || !this.contents) return undefined;
    const domain = `@${a.slice(a.lastIndexOf('@') + 1)}`;
    const rules = this.contents.imageRules;
    return (rules.find((r) => r.sender === a) ?? rules.find((r) => r.sender === domain))?.allow;
  }

  async setImageRule(sender: string, allow: boolean): Promise<void> {
    const value = sender.trim().toLowerCase();
    if (!value) return;
    await this.update((data) => {
      data.imageRules = data.imageRules.filter((r) => r.sender !== value);
      data.imageRules.push({ sender: value, allow });
    });
  }

  async deleteImageRule(sender: string): Promise<void> {
    await this.update((data) => {
      data.imageRules = data.imageRules.filter((r) => r.sender !== sender);
    });
  }

  /* ---- address books ---- */

  getBook(id: string): AddressBook {
    const book = this.data.addressBooks.find((b) => b.id === id);
    if (!book) throw new AppError('This address book no longer exists.', 'NOT_FOUND');
    return book;
  }

  async saveBook(input: AddressBookInput): Promise<AddressBook> {
    const name = input.name.trim();
    if (!name) throw new AppError('Please enter a name.', 'INVALID');
    let url = (input.url ?? '').trim();
    if (input.kind === 'carddav') {
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        throw new AppError('Please enter the address of the address book, starting with https://', 'INVALID');
      }
      if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname))) {
        throw new AppError('Contacts are only synchronised over an encrypted connection (https).', 'INVALID');
      }
      if (parsed.username || parsed.password) throw new AppError('Enter the user name and the password in their own fields, not in the address.', 'INVALID');
      url = parsed.toString();
    }
    return this.update((data) => {
      const existing = input.id ? data.addressBooks.find((b) => b.id === input.id) : undefined;
      const relocated = !!existing && (existing.url !== url || existing.username !== input.username.trim());
      const next: AddressBook = {
        id: existing?.id ?? newId(),
        name,
        color: input.color || ACCOUNT_COLORS[0],
        kind: existing?.kind ?? input.kind,
        url: input.kind === 'carddav' ? url : '',
        username: input.username.trim(),
        password: applySecret(input.password, existing?.password),
        autocomplete: !!input.autocomplete,
        collected: existing?.collected,
        readOnly: !!input.readOnly,
        // A different collection must be read from the beginning.
        syncToken: relocated ? '' : (existing?.syncToken ?? ''),
        ctag: relocated ? '' : (existing?.ctag ?? ''),
        lastSyncAt: existing?.lastSyncAt,
        lastSyncError: existing?.lastSyncError,
        syncMinutes: Math.min(24 * 60, Math.max(0, Math.round(Number(input.syncMinutes) || 0))),
        createdAt: existing?.createdAt ?? new Date().toISOString(),
      };
      if (existing) data.addressBooks[data.addressBooks.indexOf(existing)] = next;
      else data.addressBooks.push(next);
      return next;
    });
  }

  async deleteBook(id: string): Promise<void> {
    await this.update((data) => {
      if (data.addressBooks.length <= 1) throw new AppError('The last address book cannot be deleted.', 'INVALID');
      data.addressBooks = data.addressBooks.filter((b) => b.id !== id);
    });
  }

  async noteBookSync(id: string, patch: Partial<Pick<AddressBook, 'syncToken' | 'ctag' | 'lastSyncAt' | 'lastSyncError'>>): Promise<void> {
    if (!this.unlocked) return;
    const book = this.data.addressBooks.find((b) => b.id === id);
    if (!book) return;
    await this.update(() => Object.assign(book, patch), { silent: true });
  }
}
