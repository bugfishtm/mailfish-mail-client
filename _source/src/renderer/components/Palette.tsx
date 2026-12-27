/*
 * Mailfish – the command palette: jump to a folder, run a command, start a search or write to a
 * contact, all from the keyboard.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { Bookmark, Folder, PenLine, Search, Settings, Tag, User, Zap } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { ContactSuggestion } from '../../shared/types';
import { buildFolderTree, flattenTree } from '../../shared/foldertree';
import { COMMANDS, commandAvailable, commandLabel, compose, runCommand } from '../actions';
import { rpc } from '../api';
import { app, folderLabel, mail, useApp } from '../store';
import { cx, fuzzyScore } from '../util';
import { Kbd, TextInput } from './ui';

interface PaletteItem {
  id: string;
  label: string;
  detail?: string;
  icon: ReactNode;
  shortcut?: string;
  run: () => void;
}

const SETTINGS_PAGES: [string, string][] = [
  ['accounts', 'Accounts'],
  ['appearance', 'Appearance'],
  ['reading', 'Reading'],
  ['compose', 'Writing'],
  ['signatures', 'Signatures'],
  ['snippets', 'Text snippets'],
  ['tags', 'Tags'],
  ['privacy', 'Privacy'],
  ['security', 'Security'],
  ['notifications', 'Notifications'],
  ['storage', 'Storage and backup'],
  ['keyboard', 'Keyboard'],
  ['general', 'General'],
  ['about', 'About Mailfish'],
];

function showMail(): void {
  app().set({ activeTabId: null, section: 'mail' });
}

export function Palette() {
  const open = useApp((s) => s.paletteOpen);
  const accounts = useApp((s) => s.data.accounts);
  const folders = useApp((s) => s.folders);
  const order = useApp((s) => s.ui.folderOrder);
  const tags = useApp((s) => s.data.tags);
  const saved = useApp((s) => s.data.savedSearches);
  const bindings = useApp((s) => s.settings.keybindings);
  const advanced = useApp((s) => s.settings.general.advancedMode);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const [people, setPeople] = useState<ContactSuggestion[]>([]);
  const list = useRef<HTMLDivElement>(null);
  const close = () => app().set({ paletteOpen: false });

  useEffect(() => {
    if (open) {
      setQuery('');
      setIndex(0);
      setPeople([]);
    }
  }, [open]);

  // People from the address books, to write to them directly.
  useEffect(() => {
    const q = query.trim();
    if (!open || q.length < 2) {
      setPeople([]);
      return undefined;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      rpc('contacts.suggest', q, 5)
        .then((found) => !cancelled && setPeople(found.filter((p) => !p.members)))
        .catch(() => undefined);
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, open]);

  const items = useMemo(() => {
    if (!open) return [];
    const all: PaletteItem[] = [];
    // The commands that make sense where the user is right now come first.
    for (const id of Object.keys(COMMANDS)) {
      if (id === 'palette.open' || !commandAvailable(id)) continue;
      if (id === 'view.developer' && !advanced) continue;
      all.push({ id, label: commandLabel(id), icon: <Zap size={15} />, shortcut: bindings[id], run: () => runCommand(id) });
    }
    for (const account of accounts) {
      for (const { folder } of flattenTree(buildFolderTree(folders[account.id] ?? [], order[account.id])).filter((node) => node.folder.selectable)) {
        all.push({
          id: `folder:${account.id}:${folder.path}`,
          label: `Go to ${folderLabel(folder)}`,
          detail: accounts.length > 1 ? `${account.name} · ${folder.path}` : folder.path,
          icon: <Folder size={15} />,
          run: () => {
            showMail();
            mail().setView({ kind: 'folder', accountId: account.id, folder: folder.path });
          },
        });
      }
    }
    for (const tag of tags) {
      all.push({
        id: `tag:${tag.keyword}`,
        label: `Show tag: ${tag.name}`,
        icon: <Tag size={15} style={{ color: tag.color }} />,
        run: () => {
          showMail();
          mail().setView({ kind: 'tag', keyword: tag.keyword });
        },
      });
    }
    for (const search of saved) {
      all.push({
        id: `search:${search.id}`,
        label: `Saved search: ${search.name}`,
        detail: search.query,
        icon: <Bookmark size={15} />,
        run: () => {
          showMail();
          mail().setQuery(search.query, search.scope);
        },
      });
    }
    for (const [page, name] of SETTINGS_PAGES) {
      all.push({ id: `settings:${page}`, label: `Settings: ${name}`, icon: <Settings size={15} />, run: () => app().openSection('settings', page) });
    }
    const q = query.trim();
    if (!q) return all.filter((item) => !item.id.startsWith('settings:')).slice(0, 60);
    const scored = all
      .map((item) => ({ item, score: Math.max(fuzzyScore(q, item.label), item.detail ? fuzzyScore(q, item.detail) - 5 : -1) }))
      .filter((x) => x.score >= 0)
      .sort((a, b) => b.score - a.score)
      .map((x) => x.item)
      .slice(0, 40);
    for (const person of people) {
      scored.push({
        id: `person:${person.address}`,
        label: `Write to ${person.name || person.address}`,
        detail: person.address,
        icon: <User size={15} />,
        run: () => void compose('new', null, { to: person.name ? `${person.name} <${person.address}>` : person.address }),
      });
    }
    scored.push({
      id: 'do-search',
      label: `Search all mail for “${q}”`,
      icon: <Search size={15} />,
      run: () => {
        showMail();
        mail().setQuery(q, 'all');
      },
    });
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(q)) scored.unshift({ id: 'write', label: `Write to ${q}`, icon: <PenLine size={15} />, run: () => void compose('new', null, { to: q }) });
    return scored;
  }, [open, accounts, folders, order, tags, saved, bindings, advanced, query, people]);

  useEffect(() => {
    list.current?.querySelector('.is-focused')?.scrollIntoView({ block: 'nearest' });
  }, [index]);

  if (!open) return null;
  const run = (item: PaletteItem | undefined) => {
    if (!item) return;
    close();
    item.run();
  };
  return (
    <div className="palette-overlay" onMouseDown={(event) => event.target === event.currentTarget && close()}>
      <div
        className="palette"
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === 'Escape') close();
          else if (event.key === 'ArrowDown') {
            event.preventDefault();
            setIndex((i) => Math.min(items.length - 1, i + 1));
          } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            setIndex((i) => Math.max(0, i - 1));
          } else if (event.key === 'Enter') {
            event.preventDefault();
            run(items[Math.min(index, items.length - 1)]);
          }
        }}
      >
        <TextInput
          autoFocus
          className="palette-input"
          leading={<Search size={16} />}
          placeholder="Type a command, a folder, a name or words to search for"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setIndex(0);
          }}
        />
        <div ref={list} className="palette-list">
          {items.map((item, i) => (
            <button key={item.id} type="button" className={cx('palette-item', i === index && 'is-focused')} onMouseMove={() => setIndex(i)} onClick={() => run(item)}>
              <span className="palette-icon">{item.icon}</span>
              <span className="palette-label">{item.label}</span>
              {item.detail && <span className="palette-detail">{item.detail}</span>}
              {item.shortcut && <Kbd>{item.shortcut}</Kbd>}
            </button>
          ))}
          {!items.length && <div className="palette-empty">Nothing found.</div>}
        </div>
      </div>
    </div>
  );
}
