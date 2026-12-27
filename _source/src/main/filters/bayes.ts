/*
 * Mailfish – the learning filter. It counts which words appear in the mail you mark as junk and
 * in the mail you keep, and estimates from that how likely a new message is junk (a naive Bayes
 * classifier in the style of Graham and Robinson). What it has learned stays on this computer,
 * in the encrypted store.
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import type { LearningStats, MessageMeta } from '../../shared/types';
import type { Store } from '../store/store';
import { domainOf } from '../mail/mime';

const AREA = 'learning';
const MIN_MESSAGES = 10;
const MAX_TOKENS = 200_000;
const MAX_REMEMBERED = 30_000;

interface Model {
  version: 1;
  spam: number;
  ham: number;
  /** token → [times seen in junk, times seen in good mail] */
  tokens: Record<string, [number, number]>;
  /** What each message was learned as, so that changing your mind corrects the counts. */
  learned: Record<string, 0 | 1>;
}

function emptyModel(): Model {
  return { version: 1, spam: 0, ham: 0, tokens: Object.create(null) as Record<string, [number, number]>, learned: Object.create(null) as Record<string, 0 | 1> };
}

/** The features of a message: words of subject and text, the sender, hosts of the links. */
export function tokenize(meta: Pick<MessageMeta, 'subject' | 'from'>, text: string, linkHosts: string[] = []): string[] {
  const tokens = new Set<string>();
  const words = (source: string, prefix: string, limit: number): void => {
    let count = 0;
    for (const match of source.toLowerCase().matchAll(/[\p{L}\p{N}][\p{L}\p{N}'$€%!-]{2,23}/gu)) {
      if (/^\d+$/.test(match[0])) continue;
      tokens.add(prefix + match[0]);
      if (++count >= limit) break;
    }
  };
  words(meta.subject, 's:', 60);
  words(text.slice(0, 60000), '', 1500);
  const sender = meta.from[0];
  if (sender) {
    if (sender.address) {
      tokens.add(`f:${sender.address}`);
      tokens.add(`d:${domainOf(sender.address)}`);
    }
    words(sender.name, 'n:', 8);
  }
  for (const host of linkHosts.slice(0, 40)) tokens.add(`u:${host.toLowerCase()}`);
  if (/[A-Z]{6,}/.test(meta.subject) && meta.subject === meta.subject.toUpperCase()) tokens.add('x:subject-all-caps');
  if (/!{2,}|\${2,}/.test(meta.subject)) tokens.add('x:subject-shouting');
  return [...tokens];
}

export class LearningFilter {
  private model: Model = emptyModel();
  private loaded = false;
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly store: Store) {}

  async load(): Promise<void> {
    const stored = await this.store.readJson<Model>(AREA, 'model');
    this.model = emptyModel();
    if (stored && stored.version === 1 && stored.tokens && typeof stored.spam === 'number') {
      this.model.spam = stored.spam;
      this.model.ham = stored.ham;
      Object.assign(this.model.tokens, stored.tokens);
      Object.assign(this.model.learned, stored.learned ?? {});
    }
    this.loaded = true;
  }

  unload(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.model = emptyModel();
    this.loaded = false;
  }

  get stats(): LearningStats {
    return { spamMessages: this.model.spam, hamMessages: this.model.ham, tokens: Object.keys(this.model.tokens).length, ready: this.ready };
  }

  get ready(): boolean {
    return this.model.spam >= MIN_MESSAGES && this.model.ham >= MIN_MESSAGES;
  }

  /** What a message was learned as: true = junk, false = good, undefined = not yet. */
  learnedAs(key: string): boolean | undefined {
    const value = this.model.learned[key];
    return value === undefined ? undefined : value === 1;
  }

  private count(tokens: string[], spam: boolean, delta: 1 | -1): void {
    const slot = spam ? 0 : 1;
    for (const token of tokens) {
      const entry = this.model.tokens[token] ?? (delta > 0 ? (this.model.tokens[token] = [0, 0]) : undefined);
      if (!entry) continue;
      entry[slot] = Math.max(0, entry[slot] + delta);
      if (entry[0] === 0 && entry[1] === 0) delete this.model.tokens[token];
    }
    if (spam) this.model.spam = Math.max(0, this.model.spam + delta);
    else this.model.ham = Math.max(0, this.model.ham + delta);
  }

  /**
   * Learns a message as junk or as good mail. `key` identifies the message (its Message-ID):
   * learning the same message twice counts once, and learning it the other way round first
   * takes back what was learned before.
   */
  train(key: string, tokens: string[], spam: boolean): void {
    if (!this.loaded || !tokens.length) return;
    const before = key ? this.model.learned[key] : undefined;
    if (before !== undefined) {
      if ((before === 1) === spam) return;
      this.count(tokens, before === 1, -1);
    }
    this.count(tokens, spam, 1);
    if (key) {
      this.model.learned[key] = spam ? 1 : 0;
      const keys = Object.keys(this.model.learned);
      if (keys.length > MAX_REMEMBERED) for (const old of keys.slice(0, keys.length - MAX_REMEMBERED)) delete this.model.learned[old];
    }
    this.prune();
    this.schedule();
  }

  private prune(): void {
    const keys = Object.keys(this.model.tokens);
    if (keys.length <= MAX_TOKENS) return;
    // Words seen a single time carry the least information and go first.
    for (const key of keys) {
      const [s, h] = this.model.tokens[key];
      if (s + h <= 1) delete this.model.tokens[key];
    }
  }

  /** Junk probability in percent (0–100), or -1 while too little has been learned. */
  probability(tokens: string[]): number {
    if (!this.ready || !tokens.length) return -1;
    const { spam, ham } = this.model;
    const scored: number[] = [];
    for (const token of tokens) {
      const entry = this.model.tokens[token];
      if (!entry) continue;
      const [s, h] = entry;
      const n = s + h;
      if (n < 2) continue;
      const spamRate = s / spam;
      const hamRate = h / ham;
      const raw = spamRate / (spamRate + hamRate);
      // Robinson: pull words with little evidence towards "no opinion".
      scored.push(Math.min(0.99, Math.max(0.01, (0.5 + n * raw) / (1 + n))));
    }
    if (scored.length < 3) return -1;
    scored.sort((a, b) => Math.abs(b - 0.5) - Math.abs(a - 0.5));
    let logSpam = 0;
    let logHam = 0;
    for (const p of scored.slice(0, 30)) {
      logSpam += Math.log(p);
      logHam += Math.log(1 - p);
    }
    const result = 1 / (1 + Math.exp(logHam - logSpam));
    return Math.round(result * 1000) / 10;
  }

  async reset(): Promise<void> {
    this.model = emptyModel();
    await this.save();
  }

  private schedule(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.save();
    }, 4000);
  }

  async save(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (!this.loaded || !this.store.isOpen) return;
    await this.store.writeJson(AREA, 'model', this.model).catch(() => undefined);
  }
}
