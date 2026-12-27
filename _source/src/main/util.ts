/*
 * Mailfish – small helpers shared by the main-process modules.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

export function newId(): string {
  return randomUUID();
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  return String(err);
}

/** An error whose message is safe and meaningful to show to the user. */
export class AppError extends Error {
  constructor(
    message: string,
    public code: string = 'ERROR',
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Recursively merges `patch` into a copy of `base`. Arrays and scalars are replaced. */
export function deepMerge<T>(base: T, patch: unknown): T {
  if (!isPlainObject(base) || !isPlainObject(patch)) {
    return (patch === undefined ? base : patch) as T;
  }
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    if (value === undefined) continue;
    out[key] = isPlainObject(value) && isPlainObject(out[key]) ? deepMerge(out[key], value) : value;
  }
  return out as T;
}

/**
 * Like deepMerge, but the shape of `defaults` wins: unknown keys are dropped and
 * values of the wrong type fall back to the default. Used when loading settings.
 */
export function mergeWithDefaults<T>(defaults: T, loaded: unknown, openKeys: string[] = [], pathPrefix = ''): T {
  if (Array.isArray(defaults)) {
    return (Array.isArray(loaded) ? loaded : defaults) as T;
  }
  if (isPlainObject(defaults)) {
    if (!isPlainObject(loaded)) return defaults;
    const out: Record<string, unknown> = {};
    const open = openKeys.includes(pathPrefix);
    const keys = open ? new Set([...Object.keys(defaults), ...Object.keys(loaded)]) : new Set(Object.keys(defaults));
    for (const key of keys) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      const def = (defaults as Record<string, unknown>)[key];
      const val = loaded[key];
      const childPath = pathPrefix ? `${pathPrefix}.${key}` : key;
      if (def === undefined) {
        if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') out[key] = val;
        continue;
      }
      out[key] = mergeWithDefaults(def, val, openKeys, childPath);
    }
    return out as T;
  }
  if (loaded === undefined || loaded === null) {
    return defaults;
  }
  return (typeof loaded === typeof defaults ? loaded : defaults) as T;
}

/** Writes a file atomically: temp file in the same directory, fsync, then rename. */
export async function atomicWrite(file: string, data: string | Buffer): Promise<void> {
  const dir = path.dirname(file);
  await fs.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(file)}.${randomBytes(6).toString('hex')}.tmp`);
  const handle = await fs.open(tmp, 'w', 0o600);
  try {
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
  let lastError: unknown;
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      await fs.rename(tmp, file);
      return;
    } catch (err) {
      // Virus scanners and sync tools briefly lock files on Windows.
      lastError = err;
      await delay(40 * (attempt + 1));
    }
  }
  await fs.rm(tmp, { force: true });
  throw lastError;
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

/** Runs `fn` over `items` with at most `limit` running at once. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await fn(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

/** A promise with its resolve/reject handles. */
export function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (reason: unknown) => void } {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Serialises asynchronous jobs so that they run strictly one after another. */
export class SerialQueue {
  private tail: Promise<unknown> = Promise.resolve();

  run<T>(job: () => Promise<T>): Promise<T> {
    const result = this.tail.then(job, job);
    this.tail = result.catch(() => undefined);
    return result;
  }
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
