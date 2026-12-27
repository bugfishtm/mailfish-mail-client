/*
 * Mailfish – the local copy of a folder: one entry per message, kept in memory while the vault is
 * open and written to the encrypted store in segments, so that a change rewrites a small file and
 * not the whole folder.
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import type { MessageMeta } from '../../shared/types';
import type { Store } from '../store/store';

const SEGMENT = 1000;

export interface FolderState {
  uidValidity: string;
  uidNext: number;
  highestModseq: string;
  /** Number of messages on the server at the last look. */
  exists: number;
  lastSyncAt: number;
  /** Every message of the folder is in the index. */
  complete: boolean;
  segments: number[];
}

function emptyState(): FolderState {
  return { uidValidity: '', uidNext: 0, highestModseq: '', exists: 0, lastSyncAt: 0, complete: false, segments: [] };
}

export function mailArea(accountId: string): string {
  return `mail|${accountId}`;
}

export class FolderIndex {
  readonly messages = new Map<number, MessageMeta>();
  state: FolderState = emptyState();
  /** Grows with every change; list views use it to notice that they are out of date. */
  version = 1;
  private loaded = false;
  private loading: Promise<void> | null = null;
  private readonly dirty = new Set<number>();
  private stateDirty = false;
  private flushTimer: NodeJS.Timeout | null = null;
  private flushing: Promise<void> = Promise.resolve();
  private counts: { version: number; unread: number; flagged: number; cached: number } | null = null;

  constructor(
    private readonly store: Store,
    readonly accountId: string,
    readonly path: string,
  ) {}

  private get area(): string {
    return mailArea(this.accountId);
  }

  get isLoaded(): boolean {
    return this.loaded;
  }

  load(): Promise<void> {
    if (this.loaded) return Promise.resolve();
    this.loading ??= (async () => {
      const state = await this.store.readJson<FolderState>(this.area, `folder|${this.path}`);
      if (state && typeof state.uidValidity === 'string' && Array.isArray(state.segments)) {
        this.state = { ...emptyState(), ...state };
        const parts = await Promise.all(this.state.segments.map((segment) => this.store.readJson<MessageMeta[]>(this.area, `idx|${this.path}|${segment}`)));
        let missing = false;
        for (const part of parts) {
          if (!Array.isArray(part)) {
            missing = true;
            continue;
          }
          for (const meta of part) if (meta && typeof meta.uid === 'number') this.messages.set(meta.uid, meta);
        }
        // A lost segment is fetched again at the next synchronisation.
        if (missing) this.state.complete = false;
      }
      this.loaded = true;
    })();
    return this.loading;
  }

  get(uid: number): MessageMeta | undefined {
    return this.messages.get(uid);
  }

  /** Adds or replaces an entry. */
  set(meta: MessageMeta): void {
    this.messages.set(meta.uid, meta);
    this.touch(meta.uid);
  }

  /** Marks an entry as changed after it was modified in place. */
  touch(uid: number): void {
    this.dirty.add(Math.floor(uid / SEGMENT));
    this.version++;
    this.schedule();
  }

  delete(uid: number): boolean {
    if (!this.messages.delete(uid)) return false;
    this.touch(uid);
    return true;
  }

  touchState(): void {
    this.stateDirty = true;
    this.schedule();
  }

  bodyName(uid: number): string {
    return `body|${this.path}|${this.state.uidValidity}|${uid}`;
  }

  get stats(): { unread: number; flagged: number; cached: number } {
    if (!this.counts || this.counts.version !== this.version) {
      let unread = 0;
      let flagged = 0;
      let cached = 0;
      for (const meta of this.messages.values()) {
        if (!meta.flags.includes('\\Seen')) unread++;
        if (meta.flags.includes('\\Flagged')) flagged++;
        if (meta.cached) cached++;
      }
      this.counts = { version: this.version, unread, flagged, cached };
    }
    return this.counts;
  }

  private schedule(): void {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flush();
    }, 1500);
  }

  /** Writes what changed. */
  flush(): Promise<void> {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (!this.loaded || !this.store.isOpen) return this.flushing;
    const segments = [...this.dirty];
    const writeState = this.stateDirty || segments.length > 0;
    this.dirty.clear();
    this.stateDirty = false;
    if (!writeState) return this.flushing;
    const buckets = new Map<number, MessageMeta[]>(segments.map((s) => [s, []]));
    const present = new Set<number>();
    for (const meta of this.messages.values()) {
      const segment = Math.floor(meta.uid / SEGMENT);
      present.add(segment);
      buckets.get(segment)?.push(meta);
    }
    this.state.segments = [...present].sort((a, b) => a - b);
    const state = { ...this.state };
    this.flushing = this.flushing
      .then(async () => {
        if (!this.store.isOpen) return;
        await Promise.all(
          [...buckets].map(([segment, metas]) => (metas.length ? this.store.writeJson(this.area, `idx|${this.path}|${segment}`, metas) : this.store.remove(this.area, `idx|${this.path}|${segment}`))),
        );
        await this.store.writeJson(this.area, `folder|${this.path}`, state);
      })
      .catch(() => undefined);
    return this.flushing;
  }

  /** Forgets everything about the folder (it was deleted, or the server renumbered its messages). */
  async reset(): Promise<void> {
    await this.load();
    const bodies = [...this.messages.values()].filter((m) => m.cached).map((m) => this.bodyName(m.uid));
    const segments = this.state.segments;
    this.messages.clear();
    this.dirty.clear();
    this.state = emptyState();
    this.version++;
    await this.flushing;
    if (!this.store.isOpen) return;
    await Promise.all([...bodies.map((name) => this.store.remove(this.area, name)), ...segments.map((segment) => this.store.remove(this.area, `idx|${this.path}|${segment}`)), this.store.remove(this.area, `folder|${this.path}`)]);
  }
}
