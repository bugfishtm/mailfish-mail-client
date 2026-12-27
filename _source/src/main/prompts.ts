/*
 * Mailfish – questions the main process asks the user (trust this certificate? password?).
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { randomUUID } from 'node:crypto';
import type { MainEvent, PromptRequest, PromptResponse } from '../shared/types';

interface Pending {
  resolve: (response: PromptResponse) => void;
  timer: NodeJS.Timeout;
}

export class PromptBroker {
  private readonly pending = new Map<string, Pending>();

  constructor(private readonly emit: (event: MainEvent) => void) {}

  /** Resolves with the answer, or null when the user dismissed the question or did not answer in time. */
  ask(request: PromptRequest, timeoutMs = 10 * 60 * 1000): Promise<PromptResponse> {
    return new Promise((resolve) => {
      const promptId = randomUUID();
      const timer = setTimeout(() => {
        this.pending.delete(promptId);
        this.emit({ type: 'prompt-cancelled', promptId });
        resolve(null);
      }, timeoutMs);
      this.pending.set(promptId, { resolve, timer });
      this.emit({ type: 'prompt', promptId, request });
    });
  }

  respond(promptId: string, response: PromptResponse): void {
    const entry = this.pending.get(promptId);
    if (!entry) return;
    this.pending.delete(promptId);
    clearTimeout(entry.timer);
    entry.resolve(response);
  }

  cancelAll(): void {
    for (const [promptId, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.resolve(null);
      this.emit({ type: 'prompt-cancelled', promptId });
    }
    this.pending.clear();
  }
}
