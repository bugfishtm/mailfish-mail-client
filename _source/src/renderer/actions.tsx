/*
 * Mailfish – what the user can do: commands, keyboard shortcuts and the mail actions behind them.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { AlertTriangle, Folder, Search } from 'lucide-react';
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { KEYBINDING_LABELS } from '../shared/defaults';
import { buildFolderTree, canMoveInto, flattenTree, isWithin, placeFolder, renamedPath, siblingsOf, type FolderNode } from '../shared/foldertree';
import type { ComposeMode, FolderInfo, LinkInfo, MessageRef, MessageRow, MessageView, ViewKind } from '../shared/types';
import { onEvent, rpc, send } from './api';
import { assistantFacts, offerFilter } from './components/FilterAssistant';
import { confirmDialog, reportError, runOperation } from './dialogs';
import { Button, Modal, TextInput } from './components/ui';
import { accountOf, app, folderInfo, folderLabel, mail, useApp, useMail } from './store';
import { accelOf, cx, plural } from './util';

/* ------------------------------------------------------------------ */
/* Message ids                                                          */
/* ------------------------------------------------------------------ */

const SEP = '\u001f';

export function idOf(ref: MessageRef): string {
  return `${ref.accountId}${SEP}${ref.folder}${SEP}${ref.uid}`;
}

export function parseId(id: string): MessageRef {
  const [accountId, folder, uid] = id.split(SEP);
  return { accountId, folder, uid: Number(uid) };
}

/* ------------------------------------------------------------------ */
/* A small bus: commands for the view that is in front                 */
/* ------------------------------------------------------------------ */

type Listener = (command: string, arg?: unknown) => void;
const channels = new Map<string, Set<Listener>>();

/** Channels: "list", "reader:pane", "reader:<tabId>", "compose:<tabId>". */
export function onCommand(channel: string, listener: Listener): () => void {
  let set = channels.get(channel);
  if (!set) channels.set(channel, (set = new Set()));
  set.add(listener);
  return () => {
    set.delete(listener);
  };
}

export function emitCommand(channel: string, command: string, arg?: unknown): boolean {
  const set = channels.get(channel);
  if (!set?.size) return false;
  for (const listener of [...set]) listener(command, arg);
  return true;
}

/** The message each reader shows at the moment ("pane" or a tab id). */
const views = new Map<string, MessageView>();

export function noteView(key: string, view: MessageView | null): void {
  if (view) views.set(key, view);
  else views.delete(key);
}

function readerKey(): string | null {
  const state = app();
  if (state.activeTabId) {
    const tab = state.tabs.find((t) => t.id === state.activeTabId);
    return tab?.kind === 'message' ? tab.id : null;
  }
  return state.section === 'mail' ? 'pane' : null;
}

export function currentView(): MessageView | null {
  const key = readerKey();
  return key ? (views.get(key) ?? null) : null;
}

/* ------------------------------------------------------------------ */
/* What an action applies to                                            */
/* ------------------------------------------------------------------ */

export interface Targets {
  refs: MessageRef[];
  /** Rows of the list that are affected (empty for a message in its own tab). */
  rows: MessageRow[];
  tabId: string | null;
  seen: boolean;
  flagged: boolean;
  junk: boolean;
}

function rowRefs(row: MessageRow): MessageRef[] {
  return row.threadIds && row.threadIds.length > 1 ? row.threadIds.map(parseId) : [row.ref];
}

export function targetsOfRows(rows: MessageRow[]): Targets {
  return {
    refs: rows.flatMap(rowRefs),
    rows,
    tabId: null,
    seen: rows.length > 0 && rows.every((r) => (r.threadSize > 1 ? r.threadUnread === 0 : r.seen)),
    flagged: rows.length > 0 && rows.every((r) => r.flagged),
    junk: rows.length > 0 && rows.every((r) => r.junk || r.role === 'junk'),
  };
}

export function targets(): Targets {
  const state = app();
  const tab = state.activeTabId ? state.tabs.find((t) => t.id === state.activeTabId) : undefined;
  if (tab?.kind === 'message') {
    const view = views.get(tab.id);
    const flags = view?.meta.flags ?? [];
    return { refs: [tab.ref], rows: [], tabId: tab.id, seen: flags.includes('\\Seen'), flagged: flags.includes('\\Flagged'), junk: view?.role === 'junk' || flags.includes('$Junk') };
  }
  if (tab || state.section !== 'mail') return { refs: [], rows: [], tabId: null, seen: false, flagged: false, junk: false };
  const m = mail();
  const ids = m.selected.length ? m.selected : m.openId ? [m.openId] : [];
  const wanted = new Set(ids);
  return targetsOfRows(m.rows.filter((r) => wanted.has(r.id)));
}

/** The one message "reply", "print" and friends act on: the one that is being read. */
export function primaryRef(): MessageRef | null {
  return currentView()?.ref ?? targets().refs[0] ?? null;
}

/** After messages left the list, the reading pane moves on as the settings say. */
function advance(t: Targets): void {
  if (t.tabId) {
    app().closeTab(t.tabId);
    return;
  }
  if (!t.rows.length) return;
  const m = mail();
  const gone = new Set(t.rows.map((r) => r.id));
  const wasOpen = !!m.openId && gone.has(m.openId);
  const indexes = m.rows.map((r, i) => (gone.has(r.id) ? i : -1)).filter((i) => i >= 0);
  const mode = app().settings.reading.afterDelete;
  let next: MessageRow | undefined;
  if (mode !== 'none' && indexes.length) {
    const after = m.rows.slice(indexes[indexes.length - 1] + 1).find((r) => !gone.has(r.id));
    const before = m.rows
      .slice(0, indexes[0])
      .reverse()
      .find((r) => !gone.has(r.id));
    next = mode === 'next' ? (after ?? before) : (before ?? after);
  }
  // Take the rows away at once; the list is read again when the server confirms.
  mailSet({ rows: m.rows.filter((r) => !gone.has(r.id)), total: Math.max(0, m.total - gone.size) });
  if (wasOpen || m.selected.some((id) => gone.has(id))) {
    m.select(next ? [next.id] : [], next?.id ?? null);
    if (wasOpen || app().settings.layout.readingPane !== 'off') m.open(next && app().settings.layout.readingPane !== 'off' ? next.id : null);
  }
}

const mailSet = useMail.setState;

function patchRows(ids: Set<string>, patch: (row: MessageRow) => MessageRow): void {
  mailSet({ rows: mail().rows.map((r) => (ids.has(r.id) ? patch(r) : r)) });
}

async function attempt(run: () => Promise<unknown>): Promise<boolean> {
  try {
    await run();
    return true;
  } catch (err) {
    reportError(err);
    void mail().reload();
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* Mail actions                                                         */
/* ------------------------------------------------------------------ */

export async function compose(mode: ComposeMode, ref: MessageRef | null, options: { accountId?: string; to?: string; subject?: string; body?: string } = {}): Promise<void> {
  const state = app();
  if (!state.data.accounts.length) {
    state.toast('info', 'Add a mail account first.');
    state.openSection('settings', 'accounts');
    return;
  }
  const view = mail().view;
  const accountId = options.accountId ?? (view.kind === 'folder' ? view.accountId : undefined);
  try {
    const draft = await rpc('compose.create', mode, ref, { ...options, accountId });
    app().openCompose(draft);
  } catch (err) {
    reportError(err);
  }
}

export function replyTo(mode: 'reply' | 'replyAll' | 'forward', ref = primaryRef()): void {
  if (!ref) return;
  const forward = mode === 'forward' && app().settings.compose.forwardMode === 'attachment' ? 'forwardAttachment' : mode;
  void compose(forward, ref);
}

export function setRead(t: Targets, seen: boolean): void {
  if (!t.refs.length) return;
  const ids = new Set(t.rows.map((r) => r.id));
  patchRows(ids, (r) => ({ ...r, seen, threadUnread: seen ? 0 : Math.max(1, r.threadUnread) }));
  void attempt(() => rpc('mail.setFlags', t.refs, { seen }));
}

export function setFlagged(t: Targets, flagged: boolean): void {
  if (!t.refs.length) return;
  // A star belongs to one message: in a conversation it goes on the newest one.
  const refs = t.rows.length ? t.rows.map((r) => r.ref) : t.refs;
  patchRows(new Set(t.rows.map((r) => r.id)), (r) => ({ ...r, flagged }));
  void attempt(() => rpc('mail.setFlags', flagged ? refs : t.refs, { flagged }));
}

export function toggleTag(t: Targets, keyword: string): void {
  if (!t.refs.length) return;
  const has = t.rows.length ? t.rows.every((r) => r.keywords.includes(keyword)) : (currentView()?.meta.flags.includes(keyword) ?? false);
  patchRows(new Set(t.rows.map((r) => r.id)), (r) => ({ ...r, keywords: has ? r.keywords.filter((k) => k !== keyword) : [...new Set([...r.keywords, keyword])] }));
  void attempt(() => rpc('mail.setFlags', t.refs, has ? { removeKeywords: [keyword] } : { addKeywords: [keyword] }));
}

export async function deleteMessages(t: Targets, permanent = false): Promise<void> {
  if (!t.refs.length) return;
  const inTrash = t.rows.length ? t.rows.every((r) => r.role === 'trash') : currentView()?.role === 'trash';
  const modes = new Set(t.refs.map((r) => accountOf(r.accountId)?.deleteMode));
  const forever = permanent || inTrash || (modes.size === 1 && modes.has('permanent'));
  if (forever && app().settings.general.confirmPermanentDelete) {
    const ok = await confirmDialog({
      title: 'Delete for good?',
      message: `${t.refs.length === 1 ? 'This message is' : `These ${t.refs.length} messages are`} removed from the server and cannot be brought back.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
  }
  advance(t);
  await attempt(() => rpc('mail.delete', t.refs, forever));
}

export async function archiveMessages(t: Targets): Promise<void> {
  if (!t.refs.length) return;
  advance(t);
  await attempt(() => rpc('mail.move', t.refs, { role: 'archive' }));
}

export async function junkMessages(t: Targets, junk: boolean): Promise<void> {
  if (!t.refs.length) return;
  advance(t);
  if (await attempt(() => rpc('mail.junk', t.refs, junk))) {
    app().toast('success', junk ? `${plural(t.refs.length, 'message')} marked as junk. The filter learns from it.` : `${plural(t.refs.length, 'message')} marked as not junk and moved back.`);
  }
}

/** Moves messages into a folder – of their own account or of another one. */
export async function moveMessages(t: Targets, target: PickedFolder, makeRule = false): Promise<void> {
  if (!t.refs.length) return;
  const refs = t.refs.filter((r) => r.accountId !== target.accountId || r.folder !== target.folder);
  if (!refs.length) {
    app().toast('info', `${t.refs.length === 1 ? 'The message is' : 'The messages are'} in this folder already.`);
    return;
  }
  const away = refs.some((r) => r.accountId !== target.accountId);
  // What the assistant needs to know is read while the messages are still where they are.
  const facts = away ? null : await assistantFacts(refs, makeRule);
  advance(t);
  if (!away) {
    if (await attempt(() => rpc('mail.move', refs, target))) offerFilter(facts, target, makeRule);
    return;
  }
  const name = accountOf(target.accountId)?.name || accountOf(target.accountId)?.email || '';
  if (await attempt(() => runOperation(`Moving to ${name}`, (opId) => rpc('mail.move', refs, target, opId)))) app().toast('success', `${plural(refs.length, 'message')} moved to ${name}.`);
}

/** Puts copies of messages into a folder of any account. */
export async function copyMessages(t: Targets, target: PickedFolder): Promise<void> {
  if (!t.refs.length) return;
  const folder = folderInfo(target.accountId, target.folder);
  const name = accountOf(target.accountId)?.name || accountOf(target.accountId)?.email || '';
  const where = `${folder ? folderLabel(folder) : target.folder}${app().data.accounts.length > 1 ? ` (${name})` : ''}`;
  if (await attempt(() => runOperation(`Copying to ${where}`, (opId) => rpc('mail.copy', t.refs, target.folder, target.accountId, opId)))) app().toast('success', `${plural(t.refs.length, 'message')} copied to ${where}.`);
}

export async function moveWithPicker(t: Targets, copy = false, makeRule = false): Promise<void> {
  if (!t.refs.length) return;
  // The folders of the account the messages are in come first, then those of the other accounts.
  const own = [...new Set(t.refs.map((r) => r.accountId))];
  const others = [...app().data.accounts].sort((a, b) => a.position - b.position).filter((a) => a.enabled && !own.includes(a.id));
  // A rule files mail within its account, so there is nothing to choose elsewhere.
  const accountIds = makeRule && own.length === 1 ? own : [...own, ...others.map((a) => a.id)];
  const picked = await openPicker({ title: makeRule ? 'Always move to folder' : copy ? 'Copy to folder' : 'Move to folder', accountIds });
  if (!picked) return;
  if (copy) await copyMessages(t, picked);
  else await moveMessages(t, picked, makeRule);
}

export function syncView(view: ViewKind = mail().view): void {
  const state = app();
  if (view.kind === 'folder') void rpc('folders.sync', view.accountId, view.folder).catch(reportError);
  else for (const account of state.data.accounts) if (account.enabled) void rpc('folders.sync', account.id, null).catch(() => undefined);
}

export function syncAll(): void {
  for (const account of app().data.accounts) if (account.enabled) void rpc('folders.sync', account.id, null).catch(reportError);
}

/** Opens a link from a message in the browser – after asking, when the settings say so. */
export async function openLink(url: string, links: LinkInfo[] = []): Promise<void> {
  if (/^mailto:/i.test(url)) {
    void compose('new', null, { to: url });
    return;
  }
  const mode = app().settings.privacy.confirmLinks;
  const mismatch = links.find((l) => l.url === url)?.mismatch ?? false;
  if (mode === 'always' || (mode === 'mismatch' && mismatch)) {
    let host = '';
    try {
      host = new URL(url).hostname;
    } catch {
      /* shown as it is */
    }
    const ok = await confirmDialog({
      title: 'Open this link in your browser?',
      message: mismatch ? (
        <span className="link-warning">
          <AlertTriangle size={15} /> The text of this link looks like a different address than the one it leads to.
        </span>
      ) : (
        'The link leaves Mailfish and opens in your web browser.'
      ),
      detail: (
        <div className="link-preview">
          {host && <div className="link-host">{host}</div>}
          <div className="link-url mono">{url.length > 600 ? `${url.slice(0, 600)}…` : url}</div>
        </div>
      ),
      confirmLabel: 'Open link',
      danger: mismatch,
    });
    if (!ok) return;
  }
  await rpc('app.openExternal', url).catch(reportError);
}

/* ------------------------------------------------------------------ */
/* Choosing a folder                                                    */
/* ------------------------------------------------------------------ */

interface PickOptions {
  title: string;
  /** The accounts whose folders are offered, the most likely one first. */
  accountIds: string[];
  /** Also folders that only hold other folders. */
  containers?: boolean;
  /** Offers the top level of the account as well (answered with an empty path). */
  topLevel?: boolean;
  exclude?: (folder: FolderInfo) => boolean;
  hint?: ReactNode;
}

interface PickedFolder {
  accountId: string;
  folder: string;
}

function FolderPicker({ options, onPick, onClose }: { options: PickOptions; onPick: (picked: PickedFolder) => void; onClose: () => void }) {
  const folders = useApp((s) => s.folders);
  const order = useApp((s) => s.ui.folderOrder);
  const [filter, setFilter] = useState('');
  const [index, setIndex] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const several = options.accountIds.length > 1;
  const groups = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const seen = { count: 0 };
    return options.accountIds.map((accountId) => {
      const account = accountOf(accountId);
      const name = account?.name || account?.email || '';
      const entries = flattenTree(buildFolderTree(folders[accountId] ?? [], order[accountId]))
        .filter((node) => (options.containers || node.folder.selectable) && !options.exclude?.(node.folder))
        .filter((node) => !q || [node.folder.path, folderLabel(node.folder), several ? name : ''].some((text) => text.toLowerCase().includes(q)))
        .map((node) => ({ at: 0, accountId, path: node.folder.path, label: folderLabel(node.folder), depth: node.depth, hint: node.folder.parent && !node.folder.role ? node.folder.path : '' }));
      if (options.topLevel && !q) entries.unshift({ at: 0, accountId, path: '', label: 'Top level', depth: 0, hint: '' });
      for (const entry of entries) entry.at = seen.count++;
      return { accountId, name, color: account?.color ?? '', entries };
    });
  }, [folders, order, filter, options, several]);
  const flat = groups.flatMap((g) => g.entries);

  const move = (to: number) => {
    const next = Math.max(0, Math.min(flat.length - 1, to));
    setIndex(next);
    list.current?.querySelector(`[data-at="${next}"]`)?.scrollIntoView({ block: 'nearest' });
  };
  const pick = (entry: (typeof flat)[number] | undefined) => {
    if (!entry) return;
    onClose();
    onPick({ accountId: entry.accountId, folder: entry.path });
  };
  return (
    <Modal title={options.title} icon={<Folder size={17} />} width={440} onClose={onClose} onSubmit={() => pick(flat[index])} footer={<Button onClick={onClose}>Cancel</Button>}>
      <div
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          event.preventDefault();
          move(index + (event.key === 'ArrowDown' ? 1 : -1));
        }}
      >
        <TextInput
          leading={<Search size={15} />}
          placeholder={several ? 'Type to find a folder or an account' : 'Type to find a folder'}
          value={filter}
          onChange={(e) => {
            setFilter(e.target.value);
            setIndex(0);
          }}
        />
        <div className="folder-picker" ref={list}>
          {groups.map(
            (group) =>
              group.entries.length > 0 && (
                <div key={group.accountId}>
                  {several && (
                    <div className="folder-pick-account">
                      <span className="account-dot" style={{ background: group.color }} />
                      {group.name}
                    </div>
                  )}
                  {group.entries.map((entry) => (
                    <button key={entry.path} type="button" data-at={entry.at} className={cx('folder-pick', entry.at === index && 'is-focused')} style={{ paddingLeft: 10 + (filter ? 0 : entry.depth * 16) }} onMouseMove={() => setIndex(entry.at)} onClick={() => pick(entry)}>
                      <Folder size={14} />
                      <span>{entry.label}</span>
                      {filter && entry.hint && <span className="folder-pick-path">{entry.hint}</span>}
                    </button>
                  ))}
                </div>
              ),
          )}
          {!flat.length && <div className="palette-empty">No folder matches.</div>}
        </div>
        {options.hint && <div className="folder-pick-hint">{options.hint}</div>}
      </div>
    </Modal>
  );
}

function openPicker(options: PickOptions): Promise<PickedFolder | null> {
  return new Promise((resolve) => {
    let done = false;
    app().openModal((close) => (
      <FolderPicker
        options={options}
        onPick={(picked) => {
          done = true;
          resolve(picked);
        }}
        onClose={() => {
          close();
          window.setTimeout(() => !done && resolve(null), 0);
        }}
      />
    ));
  });
}

/** Asks for a folder of one account; resolves to its path. */
export async function pickFolder(accountId: string, title = 'Choose a folder'): Promise<string | null> {
  return (await openPicker({ title, accountIds: [accountId] }))?.folder ?? null;
}

/* ------------------------------------------------------------------ */
/* Arranging folders                                                    */
/* ------------------------------------------------------------------ */

const parentOf = (path: string, delimiter: string): string => (delimiter ? path.slice(0, Math.max(0, path.lastIndexOf(delimiter))) : '');

function treeOf(accountId: string): FolderNode[] {
  return buildFolderTree(app().folders[accountId] ?? [], app().ui.folderOrder[accountId]);
}

function saveOrder(accountId: string, order: string[] | null): void {
  const { [accountId]: _before, ...others } = app().ui.folderOrder;
  app().saveUi({ folderOrder: order?.length ? { ...others, [accountId]: order } : others });
}

/** Shows a folder in front of another one of the same level (null = as the last one). */
export function placeFolderBefore(folder: FolderInfo, before: string | null): void {
  const siblings = siblingsOf(treeOf(folder.accountId), folder.path).map((node) => node.folder.path);
  saveOrder(folder.accountId, placeFolder(app().ui.folderOrder[folder.accountId] ?? [], siblings, folder.path, before));
}

/** Moves a folder one place up or down among its neighbours; without `run` it only says whether that is possible. */
export function shiftFolder(folder: FolderInfo, delta: -1 | 1, run = true): boolean {
  const siblings = siblingsOf(treeOf(folder.accountId), folder.path).map((node) => node.folder.path);
  const at = siblings.indexOf(folder.path);
  if (at < 0 || at + delta < 0 || at + delta >= siblings.length) return false;
  if (run) placeFolderBefore(folder, delta < 0 ? siblings[at - 1] : (siblings[at + 2] ?? null));
  return true;
}

export function isArranged(accountId: string): boolean {
  return !!app().ui.folderOrder[accountId]?.length;
}

export function resetFolderOrder(accountId: string): void {
  saveOrder(accountId, null);
}

/** Renames a folder on the server and takes along what this computer remembers about it. */
export async function renameFolder(folder: FolderInfo, newPath: string): Promise<string | null> {
  const { accountId, path, delimiter } = folder;
  try {
    const now = await runOperation('Moving the folder', () => rpc('folders.rename', accountId, path, newPath));
    const state = app();
    const rename = (p: string) => renamedPath(p, path, now, delimiter);
    const order = state.ui.folderOrder[accountId];
    // Among new neighbours a folder has no place of its own yet; those below it keep theirs.
    const stays = parentOf(path, delimiter) === parentOf(now, delimiter);
    if (order) saveOrder(accountId, order.filter((p) => stays || p !== path).map(rename));
    const prefix = `${accountId}|`;
    app().saveUi({ collapsed: app().ui.collapsed.map((key) => (key.startsWith(prefix) ? prefix + rename(key.slice(prefix.length)) : key)) });
    const view = mail().view;
    if (view.kind === 'folder' && view.accountId === accountId && rename(view.folder) !== view.folder) mail().setView({ ...view, folder: rename(view.folder) });
    return now;
  } catch (err) {
    reportError(err);
    return null;
  }
}

/** Moves a folder into another one (null = to the top level) after asking. `before` gives it a place among its new neighbours. */
export async function moveFolderInto(folder: FolderInfo, target: FolderInfo | null, before?: string | null): Promise<void> {
  if (!canMoveInto(folder, target)) return;
  const below = (app().folders[folder.accountId] ?? []).filter((f) => f.path !== folder.path && isWithin(f.path, folder.path, folder.delimiter)).length;
  const ok = await confirmDialog({
    title: target ? `Move "${folder.name}" into "${folderLabel(target)}"?` : `Move "${folder.name}" to the top level?`,
    message: `The folder${below ? `, the ${plural(below, 'folder')} below it` : ''} and all messages in it get a new place on the mail server. Other mail programs that use this account will show it there as well.`,
    detail: 'Filter rules that file mail into it are adjusted.',
    confirmLabel: 'Move folder',
  });
  if (!ok) return;
  const now = await renameFolder(folder, target ? `${target.path}${target.delimiter || folder.delimiter}${folder.name}` : folder.name);
  if (!now) return;
  if (target) {
    const key = `${target.accountId}|${target.path}`;
    if (app().ui.collapsed.includes(key)) app().saveUi({ collapsed: app().ui.collapsed.filter((k) => k !== key) });
  }
  if (before === undefined) return;
  // The list of folders arrives a moment later; the new neighbours are known already.
  const tree = treeOf(folder.accountId);
  const siblings = (target ? (flattenTree(tree).find((node) => node.folder.path === target.path)?.children ?? []) : tree).map((node) => node.folder.path);
  saveOrder(folder.accountId, placeFolder(app().ui.folderOrder[folder.accountId] ?? [], siblings.filter((p) => p !== folder.path), now, before));
}

export async function moveFolderWithPicker(folder: FolderInfo): Promise<void> {
  const picked = await openPicker({
    title: `Move "${folder.name}" to`,
    accountIds: [folder.accountId],
    containers: true,
    topLevel: canMoveInto(folder, null),
    exclude: (target) => !canMoveInto(folder, target),
  });
  if (picked) await moveFolderInto(folder, picked.folder ? (folderInfo(picked.accountId, picked.folder) ?? null) : null);
}

/* ------------------------------------------------------------------ */
/* Commands                                                             */
/* ------------------------------------------------------------------ */

type Context = 'global' | 'mail' | 'list' | 'compose';

interface Command {
  context: Context;
  run: () => void;
}

function composeTabId(): string | null {
  const state = app();
  const tab = state.activeTabId ? state.tabs.find((t) => t.id === state.activeTabId) : undefined;
  return tab?.kind === 'compose' ? tab.id : null;
}

function toCompose(command: string): void {
  const id = composeTabId();
  if (id) emitCommand(`compose:${id}`, command);
}

function toReader(command: string): void {
  const key = readerKey();
  if (key) emitCommand(`reader:${key}`, command);
}

/** Moves the marked line of the list up or down and opens that message. */
export function step(delta: number): void {
  const state = app();
  if (state.activeTabId || state.section !== 'mail') return;
  const m = mail();
  if (!m.rows.length) return;
  const current = m.openId ?? m.selected[m.selected.length - 1] ?? null;
  const index = current ? m.rows.findIndex((r) => r.id === current) : -1;
  const next = m.rows[Math.max(0, Math.min(m.rows.length - 1, index < 0 ? 0 : index + delta))];
  if (!next) return;
  m.select([next.id], next.id);
  m.open(next.id);
  emitCommand('list', 'reveal', next.id);
  if (index + delta > m.rows.length - 20) m.loadMore();
}

export const COMMANDS: Record<string, Command> = {
  'palette.open': { context: 'global', run: () => app().set({ paletteOpen: true }) },
  'mail.compose': { context: 'global', run: () => void compose('new', null) },
  'mail.reply': { context: 'mail', run: () => replyTo('reply') },
  'mail.replyAll': { context: 'mail', run: () => replyTo('replyAll') },
  'mail.forward': { context: 'mail', run: () => replyTo('forward') },
  'mail.delete': { context: 'mail', run: () => void deleteMessages(targets()) },
  'mail.deletePermanent': { context: 'mail', run: () => void deleteMessages(targets(), true) },
  'mail.archive': { context: 'mail', run: () => void archiveMessages(targets()) },
  'mail.junk': {
    context: 'mail',
    run: () => {
      const t = targets();
      void junkMessages(t, !t.junk);
    },
  },
  'mail.toggleRead': {
    context: 'mail',
    run: () => {
      const t = targets();
      setRead(t, !t.seen);
    },
  },
  'mail.toggleFlag': {
    context: 'mail',
    run: () => {
      const t = targets();
      setFlagged(t, !t.flagged);
    },
  },
  'mail.next': { context: 'list', run: () => step(1) },
  'mail.previous': { context: 'list', run: () => step(-1) },
  'mail.move': { context: 'mail', run: () => void moveWithPicker(targets()) },
  'mail.loadImages': { context: 'mail', run: () => toReader('loadImages') },
  'mail.source': { context: 'mail', run: () => toReader('source') },
  'mail.print': { context: 'mail', run: () => toReader('print') },
  'mail.search': {
    context: 'global',
    run: () => {
      app().openSection('mail');
      window.setTimeout(() => emitCommand('list', 'search'), 0);
    },
  },
  'mail.sync': { context: 'global', run: () => syncView() },
  'mail.syncAll': { context: 'global', run: () => syncAll() },
  'mail.selectAll': { context: 'list', run: () => mail().select(mail().rows.map((r) => r.id)) },
  'compose.send': { context: 'compose', run: () => toCompose('send') },
  'compose.saveDraft': { context: 'compose', run: () => toCompose('saveDraft') },
  'compose.snippet': { context: 'compose', run: () => toCompose('snippet') },
  'compose.attach': { context: 'compose', run: () => toCompose('attach') },
  'view.mail': { context: 'global', run: () => app().openSection('mail') },
  'view.contacts': { context: 'global', run: () => app().openSection('contacts') },
  'view.filters': { context: 'global', run: () => app().openSection('filters') },
  'view.developer': {
    context: 'global',
    run: () => {
      if (app().settings.general.advancedMode) app().openSection('developer');
      else app().toast('info', 'The developer tools are part of the advanced mode. Switch it on in the settings under "General".');
    },
  },
  'view.protection': { context: 'global', run: () => app().openSection('protection') },
  'view.settings': { context: 'global', run: () => app().openSection('settings') },
  'view.toggleSidebar': { context: 'global', run: () => app().set({ sidebarVisible: !app().sidebarVisible }) },
  'view.toggleReadingPane': {
    context: 'global',
    run: () => {
      const order = ['right', 'bottom', 'off'] as const;
      const now = app().settings.layout.readingPane;
      app().updateSettings({ layout: { readingPane: order[(order.indexOf(now) + 1) % order.length] } });
    },
  },
  'tab.close': {
    context: 'global',
    run: () => {
      const id = app().activeTabId;
      if (id) requestCloseTab(id);
    },
  },
  'tab.next': { context: 'global', run: () => app().cycleTab(1) },
  'tab.previous': { context: 'global', run: () => app().cycleTab(-1) },
  'vault.lock': { context: 'global', run: () => app().lock() },
};

export function commandLabel(id: string): string {
  return KEYBINDING_LABELS[id] ?? id;
}

function contextFits(context: Context): boolean {
  const state = app();
  if (context === 'global') return true;
  const tab = state.activeTabId ? state.tabs.find((t) => t.id === state.activeTabId) : undefined;
  if (context === 'compose') return tab?.kind === 'compose';
  if (context === 'list') return !tab && state.section === 'mail';
  return tab ? tab.kind === 'message' : state.section === 'mail';
}

export function commandAvailable(id: string): boolean {
  const command = COMMANDS[id];
  return !!command && contextFits(command.context);
}

export function runCommand(id: string): void {
  const command = COMMANDS[id];
  if (command && contextFits(command.context)) command.run();
}

/** A compose tab asks before it throws away what was written; everything else just closes. */
export function requestCloseTab(id: string): void {
  const tab = app().tabs.find((t) => t.id === id);
  if (!tab) return;
  if (tab.kind === 'compose' && emitCommand(`compose:${id}`, 'close')) return;
  app().closeTab(id);
}

/* ------------------------------------------------------------------ */
/* Keyboard                                                             */
/* ------------------------------------------------------------------ */

/** Set while the settings page records a new shortcut, so that it is not executed. */
export const keyCapture = { active: false };

function isEditable(element: Element | null): boolean {
  if (!(element instanceof HTMLElement)) return false;
  if (element.isContentEditable) return true;
  if (element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) return true;
  return element instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'range', 'color'].includes(element.type);
}

/** Shortcuts that would get in the way of typing are ignored while a text field has the keyboard. */
function typingKey(accel: string): boolean {
  const lower = accel.toLowerCase();
  if (/^f\d+$/.test(lower.replace(/^shift\+/, ''))) return false;
  if (!/(ctrl|alt)\+/.test(lower)) return true;
  return ['ctrl+a', 'ctrl+c', 'ctrl+v', 'ctrl+x', 'ctrl+z', 'ctrl+y', 'ctrl+b', 'ctrl+i', 'ctrl+u'].includes(lower);
}

function dispatchKey(accel: string, inText: boolean, fromFrame: boolean): boolean {
  const state = app();
  if (state.phase !== 'ready' || keyCapture.active || !accel) return false;
  const wanted = accel.toLowerCase();
  const bindings = state.settings.keybindings;
  const ids = Object.keys(bindings).filter((action) => bindings[action].toLowerCase() === wanted && COMMANDS[action]);
  const id = ids.find((action) => contextFits(COMMANDS[action].context));
  if (!id) return false;
  // Dialogs own the keyboard; only locking is always possible.
  if ((state.modals.length > 0 || state.prompts.length > 0 || state.paletteOpen || state.menu) && id !== 'vault.lock') return false;
  if (inText && typingKey(accel) && COMMANDS[id].context !== 'compose') return false;
  // Inside a message, Ctrl+A and Ctrl+C belong to the text.
  if (fromFrame && ['ctrl+a', 'ctrl+c'].includes(wanted)) return false;
  runCommand(id);
  return true;
}

let installed = false;

export function installGlobalKeys(): void {
  if (installed) return;
  installed = true;

  window.addEventListener(
    'keydown',
    (event) => {
      if (event.isComposing) return;
      if (dispatchKey(accelOf(event), isEditable(document.activeElement), false)) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
    true,
  );

  // Keys typed while a message has the keyboard arrive through the main process.
  onEvent('frame-key', (event) => {
    const accel = accelOf({ key: event.key, code: event.code, ctrlKey: event.ctrl, altKey: event.alt, shiftKey: event.shift, metaKey: false });
    if (dispatchKey(accel, false, true)) return;
    if (!event.ctrl && !event.alt && app().modals.length === 0) {
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') return; // scrolls the message
      if (event.key === 'Escape') (document.querySelector('.message-list') as HTMLElement | null)?.focus();
    }
  });

  // Right click on a misspelled word in a text field: offer the corrections of the spell checker.
  onEvent('spell-context', (event) => {
    if (app().phase !== 'ready') return;
    const scale = app().settings.appearance.uiScale || 1;
    app().showMenu({
      x: event.x / scale,
      y: event.y / scale,
      items: [
        ...event.suggestions.map((word) => ({ label: word, onClick: () => void rpc('app.replaceMisspelling', word).catch(() => undefined) })),
        ...(event.suggestions.length ? [{ separator: true }] : [{ label: 'No suggestions', disabled: true }]),
        { label: `Add "${event.word.slice(0, 40)}" to the dictionary`, onClick: () => void rpc('app.addToDictionary', event.word).catch(() => undefined) },
      ],
    });
  });

  onEvent('menu', (event) => {
    const [command, ...args] = event.command.split(SEP);
    if (app().phase !== 'ready') {
      pendingMenu.push(event.command);
      return;
    }
    runMenu(command, args);
  });

  // Keep the auto-lock timer informed, at most once every few seconds.
  let lastPing = 0;
  const ping = () => {
    const now = Date.now();
    if (now - lastPing < 4000) return;
    lastPing = now;
    send('activity');
  };
  for (const type of ['keydown', 'mousedown', 'mousemove', 'wheel'] as const) window.addEventListener(type, ping, { capture: true, passive: true });

  // Dropping a file anywhere else must not navigate the window away.
  window.addEventListener('dragover', (event) => event.preventDefault());
  window.addEventListener('drop', (event) => event.preventDefault());

  // What arrived while the vault was locked (a mailto: link, a click on a notification) is done after unlocking.
  useApp.subscribe((state, before) => {
    if (state.phase === 'ready' && before.phase !== 'ready' && pendingMenu.length) {
      const waiting = pendingMenu.splice(0);
      window.setTimeout(() => {
        for (const entry of waiting) {
          const [command, ...args] = entry.split(SEP);
          runMenu(command, args);
        }
      }, 300);
    }
  });
}

const pendingMenu: string[] = [];

function runMenu(command: string, args: string[]): void {
  if (command === 'compose') void compose('new', null, { to: args[0] ?? '' });
  else if (command === 'open-folder' && args[0] && args[1]) {
    app().openSection('mail');
    mail().setView({ kind: 'folder', accountId: args[0], folder: args[1] });
  } else if (COMMANDS[command]) runCommand(command);
}

