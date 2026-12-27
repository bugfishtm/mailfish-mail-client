/*
 * Mailfish – the protocol log of the advanced mode: what Mailfish sent and what servers answered.
 * It lives in memory only, is recorded only while advanced mode is on, and is erased when the
 * vault locks. Passwords never reach it: the protocol clients replace them before logging.
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import type { TraceEntry } from '../../shared/types';

const MAX_ENTRIES = 6000;
const MAX_LINE = 2000;

export class TraceLog {
  private entries: TraceEntry[] = [];
  private nextId = 1;
  private queue: TraceEntry[] = [];
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly enabled: () => boolean,
    private readonly publish: (entries: TraceEntry[]) => void,
  ) {}

  get active(): boolean {
    return this.enabled();
  }

  add(accountId: string, channel: string, dir: TraceEntry['dir'], text: string): void {
    if (!this.enabled()) return;
    for (const line of text.split(/\r?\n/)) {
      if (!line && dir !== 'i') continue;
      const entry: TraceEntry = {
        id: this.nextId++,
        time: Date.now(),
        accountId,
        channel,
        dir,
        text: line.length > MAX_LINE ? `${line.slice(0, MAX_LINE)} … (${line.length - MAX_LINE} more characters)` : line,
      };
      this.entries.push(entry);
      this.queue.push(entry);
    }
    if (this.entries.length > MAX_ENTRIES) this.entries.splice(0, this.entries.length - MAX_ENTRIES);
    if (!this.timer) {
      this.timer = setTimeout(() => {
        this.timer = null;
        const batch = this.queue;
        this.queue = [];
        if (batch.length) this.publish(batch.slice(-1500));
      }, 120);
    }
  }

  /** A logger bound to one connection. */
  channel(accountId: string, channel: string): (dir: TraceEntry['dir'], text: string) => void {
    return (dir, text) => this.add(accountId, channel, dir, text);
  }

  since(id: number): TraceEntry[] {
    if (id <= 0) return this.entries.slice(-2500);
    const index = this.entries.findIndex((e) => e.id > id);
    return index < 0 ? [] : this.entries.slice(index);
  }

  clear(): void {
    this.entries = [];
    this.queue = [];
  }

  text(): string {
    return this.entries
      .map((e) => `${new Date(e.time).toISOString()} [${e.channel}] ${e.dir === 'c' ? 'C:' : e.dir === 's' ? 'S:' : '--'} ${e.text}`)
      .join('\r\n');
  }
}
