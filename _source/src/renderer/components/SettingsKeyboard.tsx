/*
 * Mailfish – settings: keyboard shortcuts.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { RotateCcw, Search, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { DEFAULT_KEYBINDINGS, KEYBINDING_LABELS } from '../../shared/defaults';
import { COMMANDS, keyCapture } from '../actions';
import { confirmDialog } from '../dialogs';
import { app, useApp } from '../store';
import { accelOf } from '../util';
import { Button, IconButton, Kbd, Section, TextInput } from './ui';

const GROUPS: { title: string; note: string; has: (id: string) => boolean }[] = [
  { title: 'Messages', note: 'In the message list and in an open message', has: (id) => id.startsWith('mail.') },
  { title: 'Writing', note: 'Only inside a message you are writing', has: (id) => id.startsWith('compose.') },
  { title: 'Views and tabs', note: 'Everywhere', has: (id) => id.startsWith('view.') || id.startsWith('tab.') },
  { title: 'Program', note: 'Everywhere', has: () => true },
];

/** Keys that move the focus, press buttons or scroll: on their own they cannot be shortcuts. */
const NAVIGATION_KEYS = ['tab', 'enter', 'space', 'up', 'down', 'left', 'right', 'backspace', 'home', 'end', 'pageup', 'pagedown'];
const EDITING_KEYS = ['ctrl+a', 'ctrl+c', 'ctrl+v', 'ctrl+x', 'ctrl+z', 'ctrl+y', 'ctrl+b', 'ctrl+i', 'ctrl+u', 'ctrl+shift+z'];

function contextOf(action: string): string {
  return COMMANDS[action]?.context ?? 'global';
}

/** Two commands can only get in each other's way when both can be active at the same moment. */
function overlap(a: string, b: string): boolean {
  const first = contextOf(a);
  const second = contextOf(b);
  if (first === 'global' || second === 'global' || first === second) return true;
  return first !== 'compose' && second !== 'compose';
}

/** Why a combination cannot be used for a command; empty when it can. */
function refusal(action: string, accel: string): string {
  const lower = accel.toLowerCase();
  const parts = lower.split('+');
  const key = parts[parts.length - 1];
  const strong = parts.includes('ctrl') || parts.includes('alt');
  const functionKey = /^f\d{1,2}$/.test(key);
  if (lower === 'alt+f4') return 'Alt+F4 closes the window in Windows.';
  if (parts.includes('win')) return 'Combinations with the Windows key belong to Windows.';
  if (!strong && NAVIGATION_KEYS.includes(key)) return `${accel} is needed to move around and to press buttons. Combine it with Ctrl or Alt.`;
  if (contextOf(action) === 'compose') {
    if (!strong && !functionKey) return 'Shortcuts for writing also work while you type, so they need Ctrl or Alt, or a function key.';
    if (EDITING_KEYS.includes(lower)) return `${accel} is needed for editing text.`;
  }
  return '';
}

function clashesOf(bindings: Record<string, string>, action: string, accel: string): string[] {
  if (!accel) return [];
  const wanted = accel.toLowerCase();
  return Object.keys(KEYBINDING_LABELS).filter((other) => other !== action && (bindings[other] ?? '').toLowerCase() === wanted && overlap(action, other));
}

export function KeyboardSettings() {
  const bindings = useApp((s) => s.settings.keybindings);
  const advanced = useApp((s) => s.settings.general.advancedMode);
  const update = useApp((s) => s.updateSettings);
  const [recording, setRecording] = useState<string | null>(null);
  const [search, setSearch] = useState('');

  const assign = async (action: string, accel: string) => {
    const others = clashesOf(app().settings.keybindings, action, accel);
    if (others.length) {
      const names = others.map((id) => `“${KEYBINDING_LABELS[id]}”`).join(' and ');
      const ok = await confirmDialog({
        title: `${accel} is already in use`,
        message: `${accel} is the shortcut for ${names}. Use it for “${KEYBINDING_LABELS[action]}” instead?`,
        detail: `${names} will have no shortcut until you give ${others.length === 1 ? 'it' : 'them'} a new one.`,
        confirmLabel: 'Use it here',
      });
      if (!ok) return;
    }
    const patch: Record<string, string> = { [action]: accel };
    for (const other of others) patch[other] = '';
    update({ keybindings: patch });
  };

  useEffect(() => {
    if (!recording) return;
    keyCapture.active = true;
    const onKey = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') {
        setRecording(null);
        return;
      }
      const accel = accelOf(event);
      if (!accel) return; // only Ctrl, Shift or Alt so far
      const problem = refusal(recording, accel);
      if (problem) {
        app().toast('warn', problem);
        return;
      }
      setRecording(null);
      void assign(recording, accel);
    };
    const onMouse = (event: MouseEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest('[data-key-recording]')) setRecording(null);
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('mousedown', onMouse, true);
    return () => {
      keyCapture.active = false;
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('mousedown', onMouse, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recording]);

  const groups = useMemo(() => {
    const q = search.trim().toLowerCase();
    const left = Object.keys(KEYBINDING_LABELS).filter((id) => !q || KEYBINDING_LABELS[id].toLowerCase().includes(q) || (bindings[id] ?? '').toLowerCase().includes(q));
    return GROUPS.map((group) => {
      const actions = left.filter((id) => group.has(id));
      for (const id of actions) left.splice(left.indexOf(id), 1);
      return { ...group, actions };
    }).filter((group) => group.actions.length > 0);
  }, [search, bindings]);

  const changed = Object.keys(DEFAULT_KEYBINDINGS).some((id) => (bindings[id] ?? '') !== DEFAULT_KEYBINDINGS[id]);

  const resetAll = async () => {
    const ok = await confirmDialog({ title: 'Reset all shortcuts?', message: 'Every command gets its standard shortcut back. Your own shortcuts are lost.', confirmLabel: 'Reset all', danger: true });
    if (ok) update({ keybindings: { ...DEFAULT_KEYBINDINGS } });
  };

  return (
    <>
      <Section
        title="Keyboard shortcuts"
        description="Choose “Change” and press the keys you want. Esc cancels."
        actions={
          <>
            <TextInput className="set-search" leading={<Search size={14} />} placeholder="Find a command or key" value={search} onChange={(e) => setSearch(e.target.value)} />
            <Button size="sm" icon={<RotateCcw size={14} />} disabled={!changed} onClick={() => void resetAll()}>
              Reset all
            </Button>
          </>
        }
      >
        {groups.length ? (
          <div className="table">
            {groups.map((group) => (
              <div key={group.title}>
                <div className="table-row set-grid-keys set-key-group">
                  <span>{group.title}</span>
                  <span>{group.note}</span>
                  <span />
                </div>
                {group.actions.map((action) => {
                  const accel = bindings[action] ?? '';
                  const standard = DEFAULT_KEYBINDINGS[action] ?? '';
                  const clashes = clashesOf(bindings, action, accel);
                  const active = recording === action;
                  return (
                    <div key={action} className="table-row set-grid-keys" data-key-recording={active ? '' : undefined}>
                      <span title={KEYBINDING_LABELS[action]}>
                        {KEYBINDING_LABELS[action]}
                        {action === 'view.developer' && !advanced && <span className="set-key-note">Needs the advanced mode (see “General”)</span>}
                        {clashes.length > 0 && <span className="set-key-note text-warn">Same keys as “{KEYBINDING_LABELS[clashes[0]]}” – only one of the two can work</span>}
                      </span>
                      <span>{active ? <span className="key-recording">Press the keys …</span> : accel ? <Kbd>{accel}</Kbd> : <span className="row-note">none</span>}</span>
                      <span className="keys-actions">
                        <Button size="sm" variant={active ? 'primary' : 'default'} onClick={() => setRecording(active ? null : action)}>
                          {active ? 'Cancel' : 'Change'}
                        </Button>
                        <IconButton size="sm" icon={<X size={13} />} label="Remove the shortcut" disabled={!accel || active} onClick={() => update({ keybindings: { [action]: '' } })} />
                        <IconButton
                          size="sm"
                          icon={<RotateCcw size={13} />}
                          label={standard ? `Back to the standard (${standard})` : 'Back to the standard (none)'}
                          disabled={accel === standard || active}
                          onClick={() => void assign(action, standard)}
                        />
                      </span>
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        ) : (
          <div className="set-note">No command matches “{search}”.</div>
        )}
      </Section>
      <Section title="How shortcuts behave">
        <ul className="set-bullets">
          <li>Single keys such as A, F or Delete only act while you are not typing. Inside a text field they are ordinary letters.</li>
          <li>While a dialog is open, shortcuts are paused – except the one that locks the vault.</li>
          <li>The same keys can be used once for messages and once for writing, because the two are never active together.</li>
          <li>Shortcuts are part of the settings file, not of the vault. They contain nothing private.</li>
        </ul>
      </Section>
    </>
  );
}
