/*
 * Mailfish – typed access to the main process from the user interface.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import type { Bridge, MainEvent, RpcMethods, SendMethods } from '../shared/types';

declare global {
  interface Window {
    mailfish: Bridge;
  }
}

export class RpcError extends Error {
  code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.name = 'RpcError';
    this.code = code;
  }
}

export async function rpc<K extends keyof RpcMethods>(method: K, ...args: Parameters<RpcMethods[K]>): Promise<ReturnType<RpcMethods[K]>> {
  const result = await window.mailfish.rpc(method, ...args);
  if (result.ok) return result.value;
  throw new RpcError(result.error.message, result.error.code);
}

export function send<K extends keyof SendMethods>(method: K, ...args: Parameters<SendMethods[K]>): void {
  window.mailfish.send(method, ...args);
}

type EventOf<T extends MainEvent['type']> = Extract<MainEvent, { type: T }>;
const listeners = new Map<string, Set<(event: MainEvent) => void>>();
let attached = false;

function attach(): void {
  if (attached) return;
  attached = true;
  window.mailfish.on((event) => {
    const set = listeners.get(event.type);
    if (!set) return;
    for (const listener of [...set]) {
      try {
        listener(event);
      } catch (err) {
        console.error(err);
      }
    }
  });
}

/** Subscribes to one kind of event from the main process; returns the unsubscribe function. */
export function onEvent<T extends MainEvent['type']>(type: T, listener: (event: EventOf<T>) => void): () => void {
  attach();
  let set = listeners.get(type);
  if (!set) listeners.set(type, (set = new Set()));
  const wrapped = listener as (event: MainEvent) => void;
  set.add(wrapped);
  return () => {
    set.delete(wrapped);
  };
}

export function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  return typeof err === 'string' ? err : 'Something went wrong.';
}

export function errorCode(err: unknown): string | undefined {
  return err instanceof RpcError ? err.code : undefined;
}
