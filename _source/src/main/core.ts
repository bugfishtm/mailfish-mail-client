/*
 * Mailfish – the engine without a window: vault, encrypted store, mail, contacts, filters and
 * developer tools wired together. The desktop shell (main.ts) and the tests both drive it.
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Account, KdfProfile, MainEvent } from '../shared/types';
import { ContactsService } from './contacts/service';
import { ConsoleManager } from './dev/console';
import { TraceLog } from './dev/trace';
import { LearningFilter } from './filters/bayes';
import { Composer } from './mail/compose';
import { MailManager, type Shell } from './mail/manager';
import type { CertificateError, TlsPolicy } from './mail/tls';
import { Viewer } from './mail/viewer';
import { SETTINGS_FILE, STORE_FOLDER, VAULT_FILE } from './paths';
import { PromptBroker } from './prompts';
import { SettingsStore } from './settings';
import { Store } from './store/store';
import { AppError } from './util';
import { Vault } from './vault/vault';

export type LockReason = 'manual' | 'idle' | 'system' | 'minimize';

export interface CoreOptions {
  dataDir: string;
  appVersion: string;
  /** Regional format of the system, e.g. "de-DE"; asked for when it is needed. */
  locale(): string;
  emit(event: MainEvent): void;
  /** File dialogs, printing, opening files – whatever needs a desktop. */
  shell: Omit<Shell, 'tempDir'>;
  /** Tests talk to servers on this computer: plain HTTP for CardDAV and pictures from local addresses. */
  testMode?: boolean;
}

export class Core {
  readonly settings: SettingsStore;
  readonly vault: Vault;
  readonly store: Store;
  readonly trace: TraceLog;
  readonly policy: TlsPolicy;
  readonly viewer: Viewer;
  readonly prompts: PromptBroker;
  readonly contacts: ContactsService;
  readonly learning: LearningFilter;
  readonly mail: MailManager;
  readonly composer: Composer;
  readonly consoles: ConsoleManager;

  private ready = false;
  private transition: Promise<void> = Promise.resolve();
  private tempDir: string | null = null;

  constructor(private readonly options: CoreOptions) {
    const emit = (event: MainEvent): void => options.emit(event);
    this.settings = new SettingsStore(path.join(options.dataDir, SETTINGS_FILE));
    this.vault = new Vault(path.join(options.dataDir, VAULT_FILE));
    this.store = new Store(path.join(options.dataDir, STORE_FOLDER));
    this.trace = new TraceLog(
      () => this.settings.get().general.advancedMode,
      (entries) => emit({ type: 'trace', entries }),
    );
    const settings = this.settings;
    const vault = this.vault;
    this.policy = {
      get minVersion() {
        return settings.get().security.minTls;
      },
      get systemCertificates() {
        return settings.get().security.systemCertificates;
      },
      findPin: (host, port) => (vault.unlocked ? vault.findPin(host, port) : undefined),
      sessionTrust: new Set<string>(),
    };
    this.viewer = new Viewer({ allowPrivate: Boolean(options.testMode) });
    this.prompts = new PromptBroker(emit);
    this.learning = new LearningFilter(this.store);
    this.contacts = new ContactsService({
      store: this.store,
      policy: this.policy,
      trace: this.trace,
      books: () => (vault.unlocked ? vault.data.addressBooks : []),
      noteSync: (bookId, patch) => vault.noteBookSync(bookId, patch),
      changed: () => {
        this.mail.contactsChanged();
        emit({ type: 'contacts-changed' });
      },
      allowHttp: Boolean(options.testMode),
    });
    vault.contactCounter = (bookId) => this.contacts.count(bookId);

    const askPassword = async (account: Account, service: 'imap' | 'smtp', error: string): Promise<string | null> => {
      const own = service === 'smtp' && !account.smtp.sameAsImap ? 'smtp' : 'imap';
      const response = await this.prompts.ask({ kind: 'password', accountId: account.id, accountName: account.name, service, username: account[own].username, host: account[service].host, error });
      if (!response || response.kind !== 'password') return null;
      if (response.save && vault.unlocked) await vault.setAccountPassword(account.id, own, response.password).catch(() => undefined);
      return response.password;
    };
    const askTrust = async (error: CertificateError, service: string): Promise<boolean> => {
      const known = vault.unlocked ? (vault.findPin(error.host, error.port) ?? null) : null;
      const response = await this.prompts.ask({ kind: 'certificate', host: error.host, port: error.port, service, error: error.message, details: error.details, known });
      if (!response || response.kind !== 'certificate' || response.decision === 'reject') return false;
      if (response.decision === 'once') this.policy.sessionTrust.add(`${error.host}:${error.port}:${error.details.fingerprint256}`);
      else if (vault.unlocked) await vault.savePin({ host: error.host, port: error.port, fingerprint256: error.details.fingerprint256, subject: error.details.subject, issuer: error.details.issuer, validTo: error.details.validTo, reason: error.message });
      return true;
    };

    this.mail = new MailManager({
      store: this.store,
      vault,
      settings: () => settings.get(),
      trace: this.trace,
      policy: this.policy,
      viewer: this.viewer,
      contacts: this.contacts,
      learning: this.learning,
      shell: { ...options.shell, tempDir: () => this.ensureTempDir() },
      appVersion: options.appVersion,
      emit,
      askPassword,
      askTrust,
    });
    this.composer = new Composer({
      store: this.store,
      vault,
      settings: () => settings.get(),
      trace: this.trace,
      policy: this.policy,
      mail: this.mail,
      contacts: this.contacts,
      viewer: this.viewer,
      appVersion: options.appVersion,
      locale: options.locale,
      emit,
      askPassword,
      askTrust,
    });
    this.consoles = new ConsoleManager({
      policy: this.policy,
      emit,
      account: (id) => (vault.unlocked ? vault.findAccount(id) : undefined),
      allowPlain: () => settings.get().general.advancedMode,
    });
    this.viewer.setContactPhotos(async (contactId) => (this.ready ? this.contacts.photo(contactId) : null));

    vault.on('changed', () => {
      if (!this.ready) return;
      void this.mail.accountsChanged();
      void this.contacts.booksChanged();
      emit({ type: 'vault-changed' });
    });
  }

  /** Unlocked and everything loaded. While this is false, nothing that touches mail may run. */
  get unlocked(): boolean {
    return this.ready && this.vault.unlocked;
  }

  private serial(job: () => Promise<void>): Promise<void> {
    const run = this.transition.catch(() => undefined).then(job);
    this.transition = run.catch(() => undefined);
    return run;
  }

  private async opened(): Promise<void> {
    this.store.open(this.vault.data.storeKey);
    await this.learning.load();
    await this.contacts.load();
    await this.composer.load();
    this.ready = true;
    await this.mail.start();
  }

  create(password: string, profile: KdfProfile): Promise<void> {
    return this.serial(async () => {
      await this.vault.create(password, profile);
      this.settings.update({ security: { kdfProfile: profile } });
      await this.opened();
    });
  }

  unlock(password: string): Promise<void> {
    return this.serial(async () => {
      if (this.unlocked) return;
      await this.vault.unlock(password);
      try {
        await this.opened();
      } catch (err) {
        await this.closeDown();
        throw err;
      }
    });
  }

  private async ensureTempDir(): Promise<string> {
    if (!this.tempDir) this.tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mailfish-'));
    return this.tempDir;
  }

  private async closeDown(): Promise<void> {
    this.ready = false;
    this.prompts.cancelAll();
    this.consoles.closeAll();
    const quiet = async (job: () => Promise<unknown> | unknown): Promise<void> => {
      try {
        await job();
      } catch {
        /* locking goes on regardless */
      }
    };
    await quiet(() => this.composer.unload());
    await quiet(() => this.mail.stop());
    await quiet(() => this.contacts.persistAll());
    this.contacts.unload();
    await quiet(() => this.learning.save());
    this.learning.unload();
    await quiet(() => this.store.idle());
    this.store.close();
    this.viewer.clear();
    this.trace.clear();
    this.policy.sessionTrust.clear();
    if (this.tempDir) {
      const dir = this.tempDir;
      this.tempDir = null;
      await quiet(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 80 }));
    }
    this.vault.lock();
  }

  /**
   * Locks: the interface is told at once and drops what it shows; connections close, pending
   * changes are written, and every key and every decrypted byte is forgotten.
   */
  lock(reason: LockReason): Promise<void> {
    if (!this.vault.unlocked) return this.transition;
    this.ready = false;
    this.options.emit({ type: 'vault-locked', reason });
    return this.serial(() => this.closeDown());
  }

  /** Before quitting: messages still inside their "undo send" delay leave, then everything locks. */
  async shutdown(): Promise<void> {
    if (this.unlocked) {
      await this.composer.flush(15000).catch(() => undefined);
      if (this.settings.get().general.emptyTrashOnExit) await this.emptyTrash().catch(() => undefined);
    }
    await this.serial(() => this.closeDown());
    await this.settings.flush().catch(() => undefined);
  }

  private async emptyTrash(): Promise<void> {
    const jobs = this.vault.data.accounts.map(async (account) => {
      const session = this.mail.session(account.id);
      const trash = session.roleFolder('trash');
      if (trash && session.status.state === 'online') await session.emptyFolder(trash);
    });
    await Promise.race([Promise.allSettled(jobs), new Promise((resolve) => setTimeout(resolve, 8000))]);
  }

  async changePassword(current: string, next: string, profile: KdfProfile, rotateStore: boolean): Promise<void> {
    if (!this.unlocked) throw new AppError('Unlock the vault first.', 'LOCKED');
    await this.vault.changePassword(current, next, profile);
    this.settings.update({ security: { kdfProfile: profile } });
    if (rotateStore) await this.rotateStoreKey();
  }

  /**
   * Gives the encrypted store a new key. Cached mail is thrown away and fetched again;
   * contacts, the learning filter, the outbox and the remembered state of the window are
   * written back under the new key.
   */
  rotateStoreKey(): Promise<void> {
    return this.serial(async () => {
      if (!this.unlocked) throw new AppError('Unlock the vault first.', 'LOCKED');
      this.ready = false;
      try {
        await this.mail.stop();
        await this.store.idle();
        const ui = await this.store.read('ui', 'state').catch(() => null);
        await this.store.wipe();
        await this.vault.rotateStoreKey();
        this.store.open(this.vault.data.storeKey);
        if (ui) await this.store.write('ui', 'state', ui);
        await this.contacts.persistAll();
        await this.learning.save();
        await this.composer.persistAll();
        await this.store.idle();
      } finally {
        this.ready = true;
      }
      await this.mail.start();
    });
  }
}
