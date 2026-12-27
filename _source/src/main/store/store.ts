/*
 * Mailfish – the encrypted store on disk.
 *
 * Everything Mailfish keeps besides the vault and the preferences goes through this class:
 * message lists, message sources, contacts, the learning filter, the outbox. Each entry is one
 * file in <data folder>/store:
 *
 *   store/<area>/<aa>/<name>
 *
 * <area> and <name> are keyed hashes (HMAC-SHA-256) of the logical names, the content is
 * AES-256-GCM with the logical name as authenticated data. Without the store key, which lives
 * inside the vault, the folder is a pile of random-looking files with random-looking names.
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { CacheStats } from '../../shared/types';
import { AppError, atomicWrite } from '../util';
import { deriveStoreKeys, sealBytes, storeFileName, unsealBytes, type StoreKeys } from '../vault/crypto';

export const STORE_DIR = 'store';

export class Store {
  private keys: StoreKeys | null = null;
  private readonly areaNames = new Map<string, string>();
  /** Writes per file run one after another; different files in parallel. */
  private readonly chains = new Map<string, Promise<unknown>>();

  constructor(public readonly dir: string) {}

  get isOpen(): boolean {
    return this.keys !== null;
  }

  open(storeKey: string): void {
    this.close();
    this.keys = deriveStoreKeys(storeKey);
  }

  /** Forgets the keys. Pending writes are awaited by the caller through `idle()`. */
  close(): void {
    if (this.keys) {
      this.keys.content.fill(0);
      this.keys.names.fill(0);
    }
    this.keys = null;
    this.areaNames.clear();
  }

  /** Resolves when every write that was started has reached the disk. */
  async idle(): Promise<void> {
    while (this.chains.size) await Promise.allSettled([...this.chains.values()]);
  }

  private need(): StoreKeys {
    if (!this.keys) throw new AppError('The vault is locked.', 'LOCKED');
    return this.keys;
  }

  /** The folder that holds one area (its name does not reveal which). */
  areaDir(area: string): string {
    let name = this.areaNames.get(area);
    if (!name) {
      name = storeFileName(this.need(), `area|${area}`).slice(0, 24);
      this.areaNames.set(area, name);
    }
    return path.join(this.dir, name);
  }

  private fileOf(area: string, name: string): string {
    const hashed = storeFileName(this.need(), `${area}|${name}`);
    return path.join(this.areaDir(area), hashed.slice(0, 2), hashed.slice(2));
  }

  private chain<T>(file: string, job: () => Promise<T>): Promise<T> {
    const previous = this.chains.get(file) ?? Promise.resolve();
    const next = previous.then(job, job);
    const tracked = next.catch(() => undefined).finally(() => {
      if (this.chains.get(file) === tracked) this.chains.delete(file);
    });
    this.chains.set(file, tracked);
    return next;
  }

  async read(area: string, name: string): Promise<Buffer | null> {
    const keys = this.need();
    const file = this.fileOf(area, name);
    // A read waits for a write of the same file that is still under way.
    await this.chains.get(file);
    let box: Buffer;
    try {
      box = await fs.readFile(file);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
    return unsealBytes(keys, `${area}|${name}`, box);
  }

  write(area: string, name: string, data: Buffer, compress = true): Promise<void> {
    const keys = this.need();
    const file = this.fileOf(area, name);
    const box = sealBytes(keys, `${area}|${name}`, data, compress);
    return this.chain(file, () => atomicWrite(file, box));
  }

  async has(area: string, name: string): Promise<boolean> {
    try {
      await fs.access(this.fileOf(area, name));
      return true;
    } catch {
      return false;
    }
  }

  remove(area: string, name: string): Promise<void> {
    const file = this.fileOf(area, name);
    return this.chain(file, () => fs.rm(file, { force: true }));
  }

  async removeArea(area: string): Promise<void> {
    const dir = this.areaDir(area);
    await this.idle();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 60 });
  }

  /** A damaged or foreign file reads as "not there": the cache is rebuilt from the server. */
  async readJson<T>(area: string, name: string): Promise<T | null> {
    try {
      const data = await this.read(area, name);
      return data ? (JSON.parse(data.toString('utf8')) as T) : null;
    } catch (err) {
      if (err instanceof AppError && err.code === 'LOCKED') throw err;
      return null;
    }
  }

  writeJson(area: string, name: string, value: unknown): Promise<void> {
    return this.write(area, name, Buffer.from(JSON.stringify(value), 'utf8'));
  }

  /** Deletes everything (used when the key is replaced; the caller writes the data back). */
  async wipe(): Promise<void> {
    await this.idle();
    await fs.rm(this.dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 60 });
    this.areaNames.clear();
  }

  /** Files and bytes on disk, of one area or of everything. */
  async stats(area?: string): Promise<Pick<CacheStats, 'files' | 'bytes'>> {
    let files = 0;
    let bytes = 0;
    const walk = async (dir: string): Promise<void> => {
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else if (entry.isFile()) {
          try {
            bytes += (await fs.stat(full)).size;
            files++;
          } catch {
            /* removed in the meantime */
          }
        }
      }
    };
    await walk(area ? this.areaDir(area) : this.dir);
    return { files, bytes };
  }
}
