/*
 * Mailfish – turns the theme settings into CSS variables.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { BUILTIN_THEMES } from '../shared/defaults';
import type { AppTheme, OpenOptions, Settings } from '../shared/types';
import { rpc } from './api';

type Rgb = [number, number, number];

export function parseHex(hex: string): Rgb | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(hex.trim());
  if (!m) return null;
  let h = m[1];
  if (h.length === 3) h = h.replace(/./g, (c) => c + c);
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

export function isHexColor(value: string): boolean {
  return /^#[0-9a-f]{6}$/i.test(value);
}

function toHex([r, g, b]: Rgb): string {
  return `#${[r, g, b].map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('')}`;
}

/** Blends `amount` (0–1) of colour b into colour a. */
export function mix(a: string, b: string, amount: number): string {
  const x = parseHex(a);
  const y = parseHex(b);
  if (!x || !y) return a;
  return toHex([x[0] + (y[0] - x[0]) * amount, x[1] + (y[1] - x[1]) * amount, x[2] + (y[2] - x[2]) * amount]);
}

function luminance(hex: string): number {
  const rgb = parseHex(hex);
  if (!rgb) return 0;
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function readableOn(background: string): string {
  return luminance(background) > 0.42 ? '#0b0f14' : '#ffffff';
}

function alpha(hex: string, a: number): string {
  const rgb = parseHex(hex);
  return rgb ? `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${a})` : hex;
}

export function allThemes(settings: Settings): AppTheme[] {
  return [...BUILTIN_THEMES, ...settings.appearance.customThemes];
}

export function resolveTheme(settings: Settings): AppTheme {
  const theme = allThemes(settings).find((t) => t.id === settings.appearance.themeId) ?? BUILTIN_THEMES[0];
  const accent = isHexColor(settings.appearance.accent) ? settings.appearance.accent : theme.colors.accent;
  return { ...theme, colors: { ...theme.colors, accent } };
}

export const UI_FONT_STACK = "'Inter Variable', 'Segoe UI Variable Text', 'Segoe UI', system-ui, sans-serif";
export const MONO_FONT_STACK = "'JetBrains Mono', 'Cascadia Mono', Consolas, 'Courier New', monospace";

let lastTitleBar = '';

export function applyTheme(settings: Settings): void {
  const theme = resolveTheme(settings);
  const c = theme.colors;
  const root = document.documentElement;
  const set = (name: string, value: string) => root.style.setProperty(name, value);
  const fg = theme.dark ? '#ffffff' : '#000000';

  set('--bg', c.bg);
  set('--bg-elevated', c.bgElevated);
  set('--bg-sunken', c.bgSunken);
  set('--bg-input', theme.dark ? mix(c.bgSunken, c.bg, 0.4) : '#ffffff');
  set('--border', c.border);
  set('--border-strong', mix(c.border, c.text, 0.22));
  set('--text', c.text);
  set('--text-muted', c.textMuted);
  set('--text-faint', mix(c.textMuted, c.bg, 0.35));
  set('--accent', c.accent);
  set('--accent-hover', mix(c.accent, fg, 0.14));
  set('--accent-fg', readableOn(c.accent));
  set('--accent-soft', alpha(c.accent, theme.dark ? 0.15 : 0.13));
  set('--accent-ring', alpha(c.accent, 0.45));
  set('--hover', alpha(c.text, theme.dark ? 0.06 : 0.055));
  set('--active', alpha(c.text, theme.dark ? 0.1 : 0.09));
  set('--overlay', theme.dark ? 'rgba(0, 0, 0, 0.6)' : 'rgba(20, 24, 32, 0.38)');
  set('--shadow', theme.dark ? '0 18px 50px rgba(0, 0, 0, 0.55), 0 2px 8px rgba(0, 0, 0, 0.4)' : '0 18px 50px rgba(20, 30, 50, 0.2), 0 2px 8px rgba(20, 30, 50, 0.12)');
  set('--danger', theme.dark ? '#f85149' : '#cf222e');
  set('--danger-soft', alpha(theme.dark ? '#f85149' : '#cf222e', 0.14));
  set('--warn', theme.dark ? '#e3b341' : '#9a6700');
  set('--warn-soft', alpha(theme.dark ? '#e3b341' : '#9a6700', 0.14));
  set('--success', theme.dark ? '#3fb950' : '#1a7f37');
  set('--success-soft', alpha(theme.dark ? '#3fb950' : '#1a7f37', 0.14));
  set('--font-ui', settings.appearance.uiFont.trim() ? `'${settings.appearance.uiFont.trim().replace(/'/g, '')}', ${UI_FONT_STACK}` : UI_FONT_STACK);
  set('--font-mono', MONO_FONT_STACK);
  set('--list-width', `${settings.appearance.listWidth}px`);
  set('--list-height', `${settings.appearance.listHeight}px`);
  set('--sidebar-width', `${settings.appearance.sidebarWidth}px`);
  root.style.colorScheme = theme.dark ? 'dark' : 'light';
  root.dataset.theme = theme.dark ? 'dark' : 'light';
  root.dataset.density = settings.appearance.density;
  root.dataset.animations = settings.appearance.animations ? 'on' : 'off';

  const key = `${c.bgSunken}|${c.text}`;
  if (key !== lastTitleBar && isHexColor(c.bgSunken) && isHexColor(c.text)) {
    lastTitleBar = key;
    void rpc('app.setTitleBar', { color: c.bgSunken, symbolColor: c.text }).catch(() => undefined);
  }
}

/** The colours a message is drawn with inside its sandbox (plain text, dark reader, quotes). */
export function viewTheme(settings: Settings): OpenOptions['theme'] {
  const theme = resolveTheme(settings);
  const c = theme.colors;
  return { dark: theme.dark, bg: c.bgElevated, text: c.text, muted: c.textMuted, accent: c.accent, border: c.border };
}

export function openOptions(settings: Settings, extra: Partial<OpenOptions> = {}): OpenOptions {
  return { theme: viewTheme(settings), darkReader: settings.reading.darkReader, textSize: settings.reading.textSize, collapseQuotes: settings.reading.collapseQuotes, monospace: settings.reading.monospacePlainText, ...extra };
}

/** A stable colour for a name, used for avatars. */
export function colorFor(text: string): string {
  let hash = 0;
  for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) | 0;
  const hue = Math.abs(hash) % 360;
  return `hsl(${hue} 52% 46%)`;
}
