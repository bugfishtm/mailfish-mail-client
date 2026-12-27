/*
 * Mailfish – settings: themes, colours, sizes and fonts.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { Copy, Download, Palette, Pencil, Plus, Trash2, Upload } from 'lucide-react';
import { useEffect, useState } from 'react';
import { BUILTIN_THEMES, DEFAULT_SETTINGS } from '../../shared/defaults';
import type { AppTheme } from '../../shared/types';
import { rpc } from '../api';
import { confirmDialog } from '../dialogs';
import { app, useApp } from '../store';
import { allThemes, isHexColor, resolveTheme } from '../theme';
import { cx, newId } from '../util';
import { guard } from './SettingsParts';
import { Button, ColorInput, Field, IconButton, Modal, NumberInput, Row, Section, Segmented, TextInput, Toggle } from './ui';

const ACCENTS = ['#2dd4bf', '#22c55e', '#84cc16', '#f59e0b', '#fb7185', '#f472b6', '#a78bfa', '#7c9cff', '#38bdf8'];
const MAX_CUSTOM_THEMES = 50;

const THEME_FIELDS: { key: keyof AppTheme['colors']; label: string }[] = [
  { key: 'bg', label: 'Background' },
  { key: 'bgElevated', label: 'Panels and dialogs' },
  { key: 'bgSunken', label: 'Title bar and sidebar' },
  { key: 'border', label: 'Borders' },
  { key: 'text', label: 'Text' },
  { key: 'textMuted', label: 'Secondary text' },
  { key: 'accent', label: 'Accent' },
];

function newThemeId(): string {
  return `custom-${newId().slice(0, 8)}`;
}

/** A text field that saves when you leave it or press Enter, not on every key. */
export function LazyText({ value, onCommit, placeholder, maxLength = 120, className }: { value: string; onCommit: (value: string) => void; placeholder?: string; maxLength?: number; className?: string }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const commit = () => {
    const next = text.trim();
    if (next !== value) onCommit(next);
    else if (next !== text) setText(next);
  };
  return (
    <TextInput
      className={className}
      value={text}
      placeholder={placeholder}
      maxLength={maxLength}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
      }}
    />
  );
}

function ThemePreview({ theme, accent, large }: { theme: AppTheme; accent?: string; large?: boolean }) {
  const c = theme.colors;
  const highlight = accent && isHexColor(accent) ? accent : c.accent;
  return (
    <div className={cx('theme-preview', large && 'is-large')} style={{ background: c.bg, borderColor: c.border }}>
      <div className="theme-preview-side" style={{ background: c.bgSunken, borderColor: c.border }}>
        <span style={{ background: highlight }} />
        <span style={{ background: c.textMuted }} />
        <span style={{ background: c.textMuted }} />
      </div>
      <div className="theme-preview-main">
        <div className="theme-preview-card" style={{ background: c.bgElevated, borderColor: c.border }}>
          <span style={{ background: c.text }} />
          <span style={{ background: c.textMuted }} />
          <i style={{ background: highlight }} />
        </div>
      </div>
    </div>
  );
}

function ThemeEditor({ initial, isNew, onClose }: { initial: AppTheme; isNew: boolean; onClose: () => void }) {
  const [theme, setTheme] = useState<AppTheme>(initial);
  const valid = theme.name.trim().length > 0 && THEME_FIELDS.every((f) => isHexColor(theme.colors[f.key]));
  const save = () => {
    if (!valid) return;
    const others = app().settings.appearance.customThemes.filter((t) => t.id !== theme.id);
    app().updateSettings({ appearance: { customThemes: [...others, { ...theme, name: theme.name.trim() }], themeId: theme.id } });
    onClose();
  };
  return (
    <Modal
      title={isNew ? 'New theme' : 'Edit theme'}
      icon={<Palette size={18} />}
      width={640}
      onClose={onClose}
      onSubmit={save}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!valid} onClick={save}>
            Save and use
          </Button>
        </>
      }
    >
      <div className="form-grid">
        <Field label="Name">
          <TextInput data-autofocus value={theme.name} maxLength={40} onChange={(e) => setTheme({ ...theme, name: e.target.value })} />
        </Field>
        <Field label="Kind" hint="Decides the look of scroll bars and form controls, and whether the dark reading mode can apply.">
          <Segmented
            value={theme.dark ? 'dark' : 'light'}
            onChange={(kind) => setTheme({ ...theme, dark: kind === 'dark' })}
            options={[
              { value: 'dark', label: 'Dark' },
              { value: 'light', label: 'Light' },
            ]}
          />
        </Field>
      </div>
      <div className="color-grid">
        {THEME_FIELDS.map((f) => (
          <Field key={f.key} label={f.label}>
            <ColorInput value={theme.colors[f.key]} onChange={(value) => setTheme({ ...theme, colors: { ...theme.colors, [f.key]: value } })} />
          </Field>
        ))}
      </div>
      <ThemePreview theme={theme} large />
      <div className="set-note">All other colours – hover and selection, soft backgrounds, input fields – are calculated from these seven.</div>
    </Modal>
  );
}

function openThemeEditor(theme: AppTheme, isNew: boolean): void {
  app().openModal((close) => <ThemeEditor initial={theme} isNew={isNew} onClose={close} />);
}

/** Reads a theme from a file somebody else wrote: everything is checked, nothing is taken over blindly. */
function parseTheme(text: string): AppTheme | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const source = raw as { name?: unknown; dark?: unknown; colors?: Record<string, unknown> };
  if (!source.colors || typeof source.colors !== 'object') return null;
  const colors = {} as AppTheme['colors'];
  for (const field of THEME_FIELDS) {
    const value = source.colors[field.key];
    if (typeof value !== 'string' || !isHexColor(value)) return null;
    colors[field.key] = value.toLowerCase();
  }
  const name = typeof source.name === 'string' ? source.name.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 40) : '';
  return { id: newThemeId(), name: name || 'Imported theme', dark: source.dark !== false, colors };
}

export function AppearanceSettings() {
  const settings = useApp((s) => s.settings);
  const update = useApp((s) => s.updateSettings);
  const appearance = settings.appearance;
  const themes = allThemes(settings);
  const active = resolveTheme(settings);
  const builtin = new Set(BUILTIN_THEMES.map((t) => t.id));
  const full = appearance.customThemes.length >= MAX_CUSTOM_THEMES;
  const accent = isHexColor(appearance.accent) ? appearance.accent.toLowerCase() : '';

  const copyOf = (theme: AppTheme): AppTheme => ({ ...theme, id: newThemeId(), name: `${theme.name} (copy)`.slice(0, 40), colors: { ...theme.colors } });

  const remove = async (theme: AppTheme) => {
    const ok = await confirmDialog({ title: `Delete the theme "${theme.name}"?`, message: 'The colours of this theme are removed from the settings.', confirmLabel: 'Delete', danger: true });
    if (!ok) return;
    update({ appearance: { customThemes: appearance.customThemes.filter((t) => t.id !== theme.id), themeId: appearance.themeId === theme.id ? DEFAULT_SETTINGS.appearance.themeId : appearance.themeId } });
  };

  const exportTheme = (theme: AppTheme) =>
    guard(async () => {
      const file = await rpc('dialog.save', { title: 'Export theme', defaultPath: `${theme.name.replace(/[^\w -]+/g, '').trim() || 'theme'}.mailfish-theme.json`, filters: [{ name: 'Mailfish theme', extensions: ['json'] }] });
      if (!file) return;
      await rpc('dialog.writeTextFile', file, `${JSON.stringify({ mailfishTheme: 1, name: theme.name, dark: theme.dark, colors: theme.colors }, null, 2)}\n`);
      app().toast('success', `“${theme.name}” was saved as a file.`);
    });

  const importTheme = () =>
    guard(async () => {
      const files = await rpc('dialog.open', { title: 'Import theme', filters: [{ name: 'Mailfish theme', extensions: ['json'] }] });
      if (!files?.length) return;
      const theme = parseTheme(await rpc('dialog.readTextFile', files[0]));
      if (!theme) {
        app().toast('error', 'This file is not a Mailfish theme: it needs a name and seven colours written as #rrggbb.');
        return;
      }
      openThemeEditor(theme, true);
    });

  return (
    <>
      <Section
        title="Theme"
        description="The colours of the whole program. Messages keep their own colours – see “Reading & layout” for the dark reading mode."
        actions={
          <>
            <Button size="sm" icon={<Upload size={14} />} disabled={full} onClick={() => void importTheme()}>
              Import…
            </Button>
            <Button size="sm" variant="primary" icon={<Plus size={14} />} disabled={full} title={full ? `No more than ${MAX_CUSTOM_THEMES} themes of your own.` : undefined} onClick={() => openThemeEditor(copyOf(active), true)}>
              New theme
            </Button>
          </>
        }
      >
        <div className="theme-grid">
          {themes.map((theme) => {
            const own = !builtin.has(theme.id);
            return (
              <div
                key={theme.id}
                className={cx('theme-card', active.id === theme.id && 'is-active')}
                role="button"
                tabIndex={0}
                title={own ? 'Your theme' : theme.dark ? 'Built-in dark theme' : 'Built-in light theme'}
                onClick={() => update({ appearance: { themeId: theme.id } })}
                onKeyDown={(event) => {
                  if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
                    event.preventDefault();
                    update({ appearance: { themeId: theme.id } });
                  }
                }}
              >
                <ThemePreview theme={theme} accent={accent} />
                <div className="theme-card-foot">
                  <span>{theme.name}</span>
                  <span className="theme-card-actions" onClick={(event) => event.stopPropagation()}>
                    {own && <IconButton size="sm" icon={<Pencil size={13} />} label="Edit" onClick={() => openThemeEditor(theme, false)} />}
                    <IconButton size="sm" icon={<Copy size={13} />} label="Make a copy to change" disabled={full} onClick={() => openThemeEditor(copyOf(theme), true)} />
                    {own && <IconButton size="sm" icon={<Download size={13} />} label="Export as a file" onClick={() => void exportTheme(theme)} />}
                    {own && <IconButton size="sm" icon={<Trash2 size={13} />} label="Delete" danger onClick={() => void remove(theme)} />}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
        <div className="set-note">Built-in themes cannot be changed, but every theme can be copied and the copy adjusted colour by colour.</div>
      </Section>

      <Section title="Accent colour" description="The colour of buttons, links, selections and the unread marker. Overrides the accent of the theme.">
        <div className="accent-row">
          <button type="button" className={cx('swatch', 'swatch-none', !accent && 'is-active')} title="Use the accent of the theme" aria-label="Use the accent of the theme" onClick={() => update({ appearance: { accent: '' } })} />
          {ACCENTS.map((color) => (
            <button key={color} type="button" className={cx('swatch', accent === color && 'is-active')} style={{ background: color }} title={color} aria-label={color} onClick={() => update({ appearance: { accent: color } })} />
          ))}
          <ColorInput value={appearance.accent} allowEmpty placeholder="theme" onChange={(value) => update({ appearance: { accent: value } })} />
        </div>
      </Section>

      <Section title="Interface">
        <Row title="Size" description="Scales text and controls of the whole window. Messages have their own text size under “Reading & layout”.">
          <Segmented
            value={String(appearance.uiScale)}
            onChange={(value) => update({ appearance: { uiScale: Number(value) } })}
            options={[0.8, 0.9, 1, 1.1, 1.25, 1.5].map((scale) => ({ value: String(scale), label: `${Math.round(scale * 100)} %` }))}
          />
        </Row>
        <Row title="Density" description="Compact shows more messages and folders in the same space.">
          <Segmented
            value={appearance.density}
            onChange={(density) => update({ appearance: { density } })}
            options={[
              { value: 'comfortable', label: 'Comfortable' },
              { value: 'compact', label: 'Compact' },
            ]}
          />
        </Row>
        <Row title="Font" description="The name of a font installed on this computer, for example Segoe UI or Verdana. Empty uses the built-in font (Inter).">
          <LazyText className="control-wide" value={appearance.uiFont} placeholder="Built-in (Inter)" maxLength={80} onCommit={(uiFont) => update({ appearance: { uiFont } })} />
        </Row>
        <Row title="Animations" description="Short transitions when dialogs open and things change. Off: everything changes at once.">
          <Toggle checked={appearance.animations} onChange={(animations) => update({ appearance: { animations } })} />
        </Row>
      </Section>

      <Section
        title="Panel sizes"
        description="You normally change these by dragging the dividers between the panels. Here you can set exact values or go back to the standard."
        actions={
          <Button
            size="sm"
            onClick={() => update({ appearance: { sidebarWidth: DEFAULT_SETTINGS.appearance.sidebarWidth, listWidth: DEFAULT_SETTINGS.appearance.listWidth, listHeight: DEFAULT_SETTINGS.appearance.listHeight } })}
          >
            Standard sizes
          </Button>
        }
      >
        <Row title="Folder list" description="Width of the sidebar with accounts and folders.">
          <NumberInput min={180} max={520} step={10} suffix="px" value={appearance.sidebarWidth} onChange={(sidebarWidth) => update({ appearance: { sidebarWidth } })} />
        </Row>
        <Row title="Message list, reading pane on the right" description="Width of the message list.">
          <NumberInput min={260} max={1200} step={10} suffix="px" value={appearance.listWidth} onChange={(listWidth) => update({ appearance: { listWidth } })} />
        </Row>
        <Row title="Message list, reading pane below" description="Height of the message list.">
          <NumberInput min={140} max={1200} step={10} suffix="px" value={appearance.listHeight} onChange={(listHeight) => update({ appearance: { listHeight } })} />
        </Row>
      </Section>
    </>
  );
}
