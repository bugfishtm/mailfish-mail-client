/*
 * Mailfish – the tiny test harness and the engine wiring the tests share.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { Core } from '../src/main/core';
import { ensureDataDir, resolveLocation } from '../src/main/paths';
import { createHandlers, dispatch, type Desktop, type Handlers } from '../src/main/rpc';
import type { AppError } from '../src/main/util';
import type { MainEvent, PromptRequest, PromptResponse, RpcMethods } from '../src/shared/types';

export const root = path.resolve(__dirname, '..', '..');
export const workRoot = path.join(root, '.test-data', `run-${Date.now()}`);

/* ------------------------------------------------------------------ */
/* Tests                                                                */
/* ------------------------------------------------------------------ */

export interface TestCase {
  group: string;
  name: string;
  fn: () => Promise<void> | void;
}

export const tests: TestCase[] = [];
let currentGroup = '';

export function group(name: string): void {
  currentGroup = name;
}

export function test(name: string, fn: () => Promise<void> | void): void {
  tests.push({ group: currentGroup, name, fn });
}

export function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`assertion failed: ${message}`);
}

export function equal<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) throw new Error(`${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

export function deepEqual(actual: unknown, expected: unknown, message: string): void {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${message}: expected ${b}, got ${a}`);
}

export function includes(haystack: string, needle: string, message: string): void {
  if (!haystack.includes(needle)) throw new Error(`${message}: ${JSON.stringify(needle)} not found in ${JSON.stringify(haystack.length > 600 ? `${haystack.slice(0, 600)}…` : haystack)}`);
}

export function excludes(haystack: string, needle: string | RegExp, message: string): void {
  const found = typeof needle === 'string' ? haystack.includes(needle) : needle.test(haystack);
  if (found) throw new Error(`${message}: ${String(needle)} found in ${JSON.stringify(haystack.length > 600 ? `${haystack.slice(0, 600)}…` : haystack)}`);
}

export async function rejects(promise: Promise<unknown> | (() => unknown), code: string, message: string): Promise<Error> {
  try {
    await (typeof promise === 'function' ? promise() : promise);
  } catch (err) {
    const actual = (err as AppError).code;
    if (code && actual !== code) throw new Error(`${message}: expected error code ${code}, got ${actual} (${(err as Error).message})`);
    return err as Error;
  }
  throw new Error(`${message}: expected a rejection`);
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export async function waitFor<T>(check: () => T | Promise<T>, what: string, timeoutMs = 30000, stepMs = 50): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  for (;;) {
    try {
      const value = await check();
      if (value) return value as NonNullable<T>;
    } catch (err) {
      last = err;
    }
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${what}${last ? ` (${(last as Error).message})` : ''}`);
    await sleep(stepMs);
  }
}

/* ------------------------------------------------------------------ */
/* An engine without a window                                           */
/* ------------------------------------------------------------------ */

export interface Engine {
  core: Core;
  dir: string;
  events: MainEvent[];
  prompts: PromptRequest[];
  /** Decides how the "user" answers a question from the engine. */
  respond: (request: PromptRequest) => PromptResponse | Promise<PromptResponse>;
  /** What the file dialogs return. */
  dialog: { save: string | null; open: string[] | null; folder: string | null };
  opened: string[];
  printed: string[];
  clipboard: string;
  handlers: Handlers;
  /** Calls a request exactly like the user interface does (arguments checked, refused while locked). */
  rpc<K extends keyof RpcMethods>(method: K, ...args: Parameters<RpcMethods[K]>): Promise<ReturnType<RpcMethods[K]>>;
  close(): Promise<void>;
}

let engineCounter = 0;

export async function makeEngine(name = 'engine', existingDir?: string): Promise<Engine> {
  const dir = existingDir ?? path.join(workRoot, `${name}-${++engineCounter}`);
  await fs.mkdir(dir, { recursive: true });
  ensureDataDir(dir);
  const events: MainEvent[] = [];
  const prompts: PromptRequest[] = [];
  const engine = {
    dir,
    events,
    prompts,
    respond: () => null,
    dialog: { save: null, open: null, folder: null },
    opened: [],
    printed: [],
    clipboard: '',
  } as unknown as Engine;
  const core = new Core({
    dataDir: dir,
    appVersion: '0.0.0-test',
    locale: () => 'en-GB',
    testMode: true,
    emit: (event) => {
      events.push(event);
      if (event.type === 'prompt') {
        prompts.push(event.request);
        void Promise.resolve(engine.respond(event.request)).then((response) => core.prompts.respond(event.promptId, response));
      }
    },
    shell: {
      saveDialog: async () => engine.dialog.save,
      pickFolder: async () => engine.dialog.folder,
      openPath: async (file) => void engine.opened.push(file),
      print: async (url) => void engine.printed.push(url),
    },
  });
  const location = resolveLocation({ appDataDir: path.join(dir, 'appdata'), exeDir: dir, argv: ['--data-dir', dir], env: {}, packaged: false });
  const desktop: Desktop = {
    info: () => ({ name: 'Mailfish', version: '0.0.0-test', electron: '', chrome: '', node: process.versions.node, platform: process.platform, arch: process.arch, packaged: false, locale: 'en-GB' }),
    location,
    resourcesDir: path.join(root, 'dist'),
    openExternal: async (url) => void engine.opened.push(url),
    relaunch: () => undefined,
    quit: () => undefined,
    setTitleBar: () => undefined,
    setBadge: () => undefined,
    replaceMisspelling: () => undefined,
    addToDictionary: () => undefined,
    openDialog: async (options) => (options.directory ? (engine.dialog.folder ? [engine.dialog.folder] : null) : engine.dialog.open),
    saveDialog: async () => engine.dialog.save,
    clipboardWrite: (text) => void (engine.clipboard = text),
    clipboardRead: () => engine.clipboard,
    clipboardClear: () => void (engine.clipboard = ''),
    lock: (reason) => core.lock(reason),
    noteActivity: () => undefined,
  };
  const { handlers } = createHandlers(core, desktop);
  engine.core = core;
  engine.handlers = handlers;
  engine.rpc = (method, ...args) => dispatch(core, handlers, method, args) as Promise<never>;
  engine.close = async () => {
    await core.shutdown();
  };
  return engine;
}

/** The text of a prepared message, exactly as the sandboxed frame receives it. */
export async function viewDocument(engine: Engine, url: string): Promise<{ status: number; type: string; csp: string; body: string }> {
  const response = await engine.core.viewer.handle({ url, method: 'GET' });
  return { status: response.status, type: response.headers.get('content-type') ?? '', csp: response.headers.get('content-security-policy') ?? '', body: await response.text() };
}

export async function viewBytes(engine: Engine, url: string): Promise<{ status: number; type: string; bytes: Buffer }> {
  const response = await engine.core.viewer.handle({ url, method: 'GET' });
  return { status: response.status, type: response.headers.get('content-type') ?? '', bytes: Buffer.from(await response.arrayBuffer()) };
}
