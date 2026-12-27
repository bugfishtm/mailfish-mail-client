/*
 * Mailfish – preferences (settings.json). Plain JSON without secrets: how the program looks
 * and behaves. Accounts, passwords, filters, contacts and mail live in the encrypted vault and store.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { DEFAULT_KEYBINDINGS, DEFAULT_SETTINGS } from '../shared/defaults';
import type { DeepPartial, Settings, UnifiedRow } from '../shared/types';
import { atomicWrite, clamp, deepMerge, mergeWithDefaults } from './util';

const UNIFIED_ROWS: UnifiedRow[] = ['inbox', 'unread', 'flagged', 'drafts', 'sent', 'archive', 'junk', 'trash'];

function sanitize(settings: Settings): Settings {
  const s = structuredClone(settings);
  s.appearance.uiScale = clamp(Number(s.appearance.uiScale) || 1, 0.8, 1.5);
  s.appearance.sidebarWidth = clamp(Math.round(Number(s.appearance.sidebarWidth) || 250), 180, 520);
  s.appearance.listWidth = clamp(Math.round(Number(s.appearance.listWidth) || 400), 260, 1200);
  s.appearance.listHeight = clamp(Math.round(Number(s.appearance.listHeight) || 300), 140, 1200);
  s.appearance.customThemes = Array.isArray(s.appearance.customThemes) ? s.appearance.customThemes.filter((t) => t && typeof t.id === 'string' && t.colors && typeof t.colors.bg === 'string').slice(0, 50) : [];
  s.layout.previewLines = clamp(Math.round(Number(s.layout.previewLines) || 0), 0, 3);
  s.reading.markReadSeconds = clamp(Math.round(Number(s.reading.markReadSeconds)), -1, 60);
  if (!Number.isFinite(s.reading.markReadSeconds)) s.reading.markReadSeconds = 1;
  s.reading.textSize = clamp(Math.round(Number(s.reading.textSize) || 14), 9, 28);
  s.compose.fontSize = clamp(Math.round(Number(s.compose.fontSize) || 14), 9, 28);
  s.compose.undoSendSeconds = clamp(Math.round(Number(s.compose.undoSendSeconds) || 0), 0, 120);
  s.compose.autosaveSeconds = clamp(Math.round(Number(s.compose.autosaveSeconds) || 0), 0, 600);
  s.security.autoLockMinutes = clamp(Math.round(Number(s.security.autoLockMinutes) || 0), 0, 24 * 60);
  s.security.clipboardClearSeconds = clamp(Math.round(Number(s.security.clipboardClearSeconds) || 0), 0, 3600);
  if (s.security.minTls !== 'TLSv1.3') s.security.minTls = 'TLSv1.2';
  if (!['never', 'ask', 'always'].includes(s.privacy.remoteImages)) s.privacy.remoteImages = 'ask';
  if (!['right', 'bottom', 'off'].includes(s.layout.readingPane)) s.layout.readingPane = 'right';
  if (!['read', 'total', 'unread', 'none'].includes(s.layout.accountCounts)) s.layout.accountCounts = 'read';
  // Always in the same order, whatever order they were switched on in.
  s.layout.unifiedRows = UNIFIED_ROWS.filter((row) => s.layout.unifiedRows.includes(row));
  if (!['open', 'offer', 'off'].includes(s.general.filterAssistant)) s.general.filterAssistant = 'offer';
  s.window.width = clamp(Math.round(Number(s.window.width) || 1280), 760, 10000);
  s.window.height = clamp(Math.round(Number(s.window.height) || 820), 520, 10000);
  // Unknown actions are dropped, new actions get their default binding.
  const bindings: Record<string, string> = {};
  for (const [action, fallback] of Object.entries(DEFAULT_KEYBINDINGS)) {
    const value = s.keybindings?.[action];
    bindings[action] = typeof value === 'string' ? value : fallback;
  }
  s.keybindings = bindings;
  return s;
}

export class SettingsStore extends EventEmitter {
  private current: Settings;
  private pending: NodeJS.Timeout | null = null;
  private writing: Promise<void> = Promise.resolve();

  constructor(private readonly file: string) {
    super();
    this.current = this.load();
  }

  private load(): Settings {
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8'));
      return sanitize(mergeWithDefaults(DEFAULT_SETTINGS, raw, ['window']));
    } catch {
      return sanitize(DEFAULT_SETTINGS);
    }
  }

  get(): Settings {
    return this.current;
  }

  update(patch: DeepPartial<Settings>, options: { silent?: boolean } = {}): Settings {
    // The shape of the current settings wins: a patch (or a part of it) of the wrong type changes nothing.
    this.current = sanitize(mergeWithDefaults(DEFAULT_SETTINGS, mergeWithDefaults(this.current, patch, ['window']), ['window']));
    this.scheduleSave();
    if (!options.silent) this.emit('changed', this.current);
    return this.current;
  }

  reset(): Settings {
    // The window position is not a preference, and the protection level describes the vault as it is.
    const { window, security } = this.current;
    const fresh = structuredClone(DEFAULT_SETTINGS);
    this.current = sanitize({ ...fresh, window, security: { ...fresh.security, kdfProfile: security.kdfProfile } });
    this.scheduleSave();
    this.emit('changed', this.current);
    return this.current;
  }

  private scheduleSave(): void {
    if (this.pending) clearTimeout(this.pending);
    this.pending = setTimeout(() => {
      this.pending = null;
      void this.flush();
    }, 250);
  }

  /** Writes pending changes now (used before quitting). */
  flush(): Promise<void> {
    if (this.pending) {
      clearTimeout(this.pending);
      this.pending = null;
    }
    const text = JSON.stringify(this.current, null, 2);
    this.writing = this.writing.then(() => atomicWrite(this.file, text)).catch(() => undefined);
    return this.writing;
  }
}
