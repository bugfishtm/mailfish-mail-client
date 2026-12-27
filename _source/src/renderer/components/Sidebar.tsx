/*
 * Mailfish – the activity bar and the folder list of the mail view.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import {
  Archive,
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Filter,
  FilePen,
  FlaskConical,
  Folder,
  FolderInput,
  FolderPlus,
  Inbox,
  KeyRound,
  Lock,
  Mail,
  MailCheck,
  MailWarning,
  PenLine,
  Plug,
  PlugZap,
  Plus,
  RefreshCw,
  Search,
  Send,
  Settings,
  Settings2,
  ShieldCheck,
  ShieldQuestion,
  Star,
  Tag,
  Trash2,
  Unplug,
  Users,
  WifiOff,
} from 'lucide-react';
import { useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { accountCounts, buildFolderTree, canMoveInto, flattenTree, isWithin, siblingsOf, type FolderNode } from '../../shared/foldertree';
import type { FolderInfo, PublicAccount, Settings as AppSettings, SpecialRole, UnifiedRow, ViewKind } from '../../shared/types';
import { rpc } from '../api';
import { compose, copyMessages, isArranged, moveFolderInto, moveFolderWithPicker, moveMessages, parseId, placeFolderBefore, renameFolder, resetFolderOrder, shiftFolder, syncAll, targetsOfRows } from '../actions';
import { askText, confirmDialog, reportError, runOperation } from '../dialogs';
import { app, folderInfo, folderLabel, inboxUnread, mail, useApp, useMail, type MenuItem, type Section } from '../store';
import { clamp, cx, plural } from '../util';
import { openAccountEditor } from './AccountEditor';
import { Button, IconButton, Spinner, showMenu, showMenuAt } from './ui';

/* ------------------------------------------------------------------ */
/* Activity bar                                                         */
/* ------------------------------------------------------------------ */

export function ActivityBar() {
  const section = useApp((s) => s.section);
  const onMain = useApp((s) => s.activeTabId === null);
  const advanced = useApp((s) => s.settings.general.advancedMode);
  const unread = useApp((s) => inboxUnread(s.folders));
  const bindings = useApp((s) => s.settings.keybindings);
  const item = (id: Section, icon: ReactNode, label: string, binding: string, badge?: number) => (
    <button
      key={id}
      type="button"
      className={cx('activity-item', section === id && onMain && 'is-active')}
      title={`${label}${bindings[binding] ? ` (${bindings[binding]})` : ''}`}
      aria-label={label}
      onClick={() => app().openSection(id)}
    >
      {icon}
      {!!badge && <span className="activity-badge">{badge > 999 ? '999+' : badge}</span>}
    </button>
  );
  return (
    <nav className="activity-bar">
      {item('mail', <Mail size={19} />, 'Mail', 'view.mail', unread)}
      {item('contacts', <Users size={19} />, 'Contacts', 'view.contacts')}
      {item('filters', <Filter size={19} />, 'Filters and spam protection', 'view.filters')}
      {item('protection', <ShieldCheck size={19} />, 'How Mailfish protects you', 'view.protection')}
      {advanced && item('developer', <FlaskConical size={19} />, 'Developer tools', 'view.developer')}
      <span className="activity-spacer" />
      {item('settings', <Settings size={19} />, 'Settings', 'view.settings')}
      <button type="button" className="activity-item" title={`Lock the vault${bindings['vault.lock'] ? ` (${bindings['vault.lock']})` : ''}`} aria-label="Lock the vault" onClick={() => app().lock()}>
        <Lock size={18} />
      </button>
    </nav>
  );
}

/* ------------------------------------------------------------------ */
/* Folder tree                                                          */
/* ------------------------------------------------------------------ */

const ROLE_ICONS: Record<SpecialRole, ReactNode> = {
  inbox: <Inbox size={15} />,
  drafts: <FilePen size={15} />,
  sent: <Send size={15} />,
  archive: <Archive size={15} />,
  junk: <MailWarning size={15} />,
  trash: <Trash2 size={15} />,
};

export function folderIcon(folder: Pick<FolderInfo, 'role'>): ReactNode {
  return folder.role ? ROLE_ICONS[folder.role] : <Folder size={15} />;
}

function sameView(a: ViewKind, b: ViewKind): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'folder' && b.kind === 'folder') return a.accountId === b.accountId && a.folder === b.folder;
  if (a.kind === 'unified' && b.kind === 'unified') return a.role === b.role;
  return a.kind === 'tag' && b.kind === 'tag' && a.keyword === b.keyword;
}

function openView(view: ViewKind): void {
  app().set({ activeTabId: null, section: 'mail' });
  mail().setView(view);
}

const DRAG_TYPE = 'application/x-mailfish-messages';
const FOLDER_TYPE = 'application/x-mailfish-folder';

/** The folder that is being dragged; what a drag carries cannot be read before it is dropped. */
let draggedFolder: FolderInfo | null = null;

/** Where a dragged folder would go: into the folder under the mouse, or between it and its neighbour. */
type Drop = 'into' | 'before' | 'after';

/** The messages that are being dragged out of the list, as targets for an action. */
function draggedTargets(event: DragEvent) {
  const raw = event.dataTransfer.getData(DRAG_TYPE);
  if (!raw) return null;
  try {
    const ids = new Set(JSON.parse(raw) as string[]);
    const rows = mail().rows.filter((r) => ids.has(r.id));
    return rows.length ? targetsOfRows(rows) : { ...targetsOfRows([]), refs: [...ids].map(parseId) };
  } catch {
    return null;
  }
}

function Count({ folder }: { folder: FolderInfo }) {
  const mode = useApp((s) => s.settings.layout.folderCounts);
  if (mode === 'none') return null;
  // Drafts are all "to do": their number is what matters.
  const value = mode === 'total' || folder.role === 'drafts' ? folder.total : folder.unread;
  if (!value) return null;
  return <span className={cx('folder-badge', mode === 'unread' && folder.role !== 'drafts' && folder.role !== 'junk' && folder.role !== 'trash' && 'is-unread')}>{value > 99999 ? '99999+' : value}</span>;
}

function folderMenu(event: React.MouseEvent, account: PublicAccount, folder: FolderInfo): void {
  const special = !!folder.role;
  const delimiter = folder.delimiter || '/';
  showMenu(event, [
    { label: 'Check for new mail', icon: <RefreshCw size={14} />, onClick: () => void rpc('folders.sync', account.id, folder.path).catch(reportError) },
    { label: 'Mark all as read', icon: <MailCheck size={14} />, disabled: !folder.unread, onClick: () => void rpc('folders.markAllRead', account.id, folder.path).catch(reportError) },
    { label: 'Search in this folder', icon: <Search size={14} />, onClick: () => openView({ kind: 'folder', accountId: account.id, folder: folder.path }) },
    { separator: true },
    {
      label: 'New subfolder…',
      icon: <FolderPlus size={14} />,
      onClick: async () => {
        const name = await askText({ title: `New folder in "${folderLabel(folder)}"`, label: 'Name', confirmLabel: 'Create', validate: (v) => (v.includes(delimiter) ? `The name must not contain "${delimiter}".` : null) });
        if (name) await rpc('folders.create', account.id, `${folder.path}${delimiter}${name.trim()}`).catch(reportError);
      },
    },
    !special && {
      label: 'Rename…',
      onClick: async () => {
        const name = await askText({ title: 'Rename folder', label: 'Name', initial: folder.name, confirmLabel: 'Rename', validate: (v) => (v.includes(delimiter) ? `The name must not contain "${delimiter}".` : null) });
        if (!name?.trim() || name.trim() === folder.name) return;
        await renameFolder(folder, folder.parent ? `${folder.parent}${delimiter}${name.trim()}` : name.trim());
      },
    },
    !special && { label: 'Move to another folder…', icon: <FolderInput size={14} />, onClick: () => void moveFolderWithPicker(folder) },
    { separator: true },
    { label: 'Move up', icon: <ArrowUp size={14} />, disabled: !shiftFolder(folder, -1, false), onClick: () => void shiftFolder(folder, -1) },
    { label: 'Move down', icon: <ArrowDown size={14} />, disabled: !shiftFolder(folder, 1, false), onClick: () => void shiftFolder(folder, 1) },
    isArranged(account.id) && { label: 'Sort all folders by name again', onClick: () => resetFolderOrder(account.id) },
    { separator: true },
    (folder.role === 'trash' || folder.role === 'junk') && {
      label: folder.role === 'trash' ? 'Empty trash…' : 'Empty junk…',
      icon: <Trash2 size={14} />,
      danger: true,
      disabled: !folder.total,
      onClick: async () => {
        const ok = await confirmDialog({ title: `Empty "${folderLabel(folder)}"?`, message: `${plural(folder.total, 'message')} will be removed from the server for good.`, confirmLabel: 'Empty folder', danger: true });
        if (ok) await rpc('folders.empty', account.id, folder.path).catch(reportError);
      },
    },
    { separator: true },
    {
      label: 'Run the filters on this folder',
      icon: <Filter size={14} />,
      onClick: async () => {
        try {
          const result = await runOperation('Running the filters', () => rpc('filters.run', account.id, folder.path, null));
          app().toast(result.errors.length ? 'warn' : 'success', `${plural(result.examined, 'message')} examined, ${result.matched} matched a rule, ${result.junk} treated as junk.${result.errors.length ? ` ${result.errors[0]}` : ''}`);
        } catch (err) {
          reportError(err);
        }
      },
    },
    { label: folder.subscribed ? 'Unsubscribe' : 'Subscribe', onClick: () => void rpc('folders.subscribe', account.id, folder.path, !folder.subscribed).catch(reportError) },
    !special && {
      label: 'Delete folder…',
      icon: <Trash2 size={14} />,
      danger: true,
      onClick: async () => {
        const ok = await confirmDialog({
          title: `Delete "${folder.name}"?`,
          message: folder.total ? `The folder and the ${plural(folder.total, 'message')} in it are removed from the server. This cannot be undone.` : 'The folder is removed from the server.',
          confirmLabel: 'Delete folder',
          danger: true,
        });
        if (!ok) return;
        const view = mail().view;
        if (view.kind === 'folder' && view.accountId === account.id && view.folder === folder.path) openView({ kind: 'unified', role: 'inbox' });
        await rpc('folders.delete', account.id, folder.path).catch(reportError);
      },
    },
  ]);
}

/** Drops a folder on a line of the list: into that folder, or as its neighbour. */
async function dropFolder(dragged: FolderInfo, node: FolderNode, drop: Drop): Promise<void> {
  const target = node.folder;
  if (drop === 'into') {
    await moveFolderInto(dragged, target);
    return;
  }
  const tree = buildFolderTree(app().folders[target.accountId] ?? [], app().ui.folderOrder[target.accountId]);
  const level = siblingsOf(tree, target.path).map((n) => n.folder.path).filter((p) => p !== dragged.path);
  const before = drop === 'before' ? target.path : (level[level.indexOf(target.path) + 1] ?? null);
  const own = flattenTree(tree).find((n) => n.folder.path === dragged.path);
  if (own?.shownIn === node.shownIn) placeFolderBefore(dragged, before);
  else await moveFolderInto(dragged, node.shownIn === null ? null : (folderInfo(target.accountId, node.shownIn) ?? null), before);
}

function dropZone(event: DragEvent<HTMLElement>, node: FolderNode): Drop | null {
  const dragged = draggedFolder;
  const target = node.folder;
  if (!dragged || dragged.accountId !== target.accountId || isWithin(target.path, dragged.path, dragged.delimiter)) return null;
  const rect = event.currentTarget.getBoundingClientRect();
  const at = (event.clientY - rect.top) / Math.max(1, rect.height);
  const into = canMoveInto(dragged, target);
  if (into && at > 0.28 && at < 0.72) return 'into';
  // Between two folders of another level the folder would get a new parent; special folders keep theirs.
  const level = flattenTree(buildFolderTree(app().folders[target.accountId] ?? [], app().ui.folderOrder[target.accountId])).find((n) => n.folder.path === dragged.path)?.shownIn ?? null;
  if (level !== node.shownIn && dragged.role) return into ? 'into' : null;
  return at < 0.5 ? 'before' : 'after';
}

function FolderRow({ account, node, collapsed, toggle }: { account: PublicAccount; node: FolderNode; collapsed: Set<string>; toggle: (key: string) => void }) {
  const view = useMail((s) => s.view);
  const [over, setOver] = useState<Drop | null>(null);
  const folder = node.folder;
  const key = `${account.id}|${folder.path}`;
  const closed = collapsed.has(key);
  const target: ViewKind = { kind: 'folder', accountId: account.id, folder: folder.path };
  const selected = sameView(view, target);
  return (
    <>
      <div
        className={cx('tree-row mail-folder', selected && 'is-selected', over === 'into' && 'is-drop', over === 'before' && 'is-drop-before', over === 'after' && 'is-drop-after', !folder.selectable && 'is-container', (folder.unread > 0 && folder.role !== 'junk' && folder.role !== 'trash') && 'has-unread')}
        style={{ paddingLeft: 8 + node.depth * 14 }}
        title={folder.path}
        data-folder={folder.path}
        draggable
        onClick={() => (folder.selectable ? openView(target) : toggle(key))}
        onContextMenu={(event) => folderMenu(event, account, folder)}
        onDragStart={(event) => {
          event.stopPropagation();
          draggedFolder = folder;
          event.dataTransfer.setData(FOLDER_TYPE, folder.path);
          event.dataTransfer.effectAllowed = 'move';
        }}
        onDragEnd={() => {
          draggedFolder = null;
          setOver(null);
        }}
        onDragOver={(event) => {
          const types = event.dataTransfer.types;
          if (types.includes(FOLDER_TYPE)) {
            const drop = dropZone(event, node);
            setOver(drop);
            if (!drop) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = 'move';
          } else if (folder.selectable && types.includes(DRAG_TYPE)) {
            event.preventDefault();
            event.dataTransfer.dropEffect = event.ctrlKey ? 'copy' : 'move';
            setOver('into');
          }
        }}
        onDragLeave={() => setOver(null)}
        onDrop={(event) => {
          setOver(null);
          const dragged = draggedFolder;
          if (dragged && event.dataTransfer.types.includes(FOLDER_TYPE)) {
            const drop = dropZone(event, node);
            draggedFolder = null;
            if (!drop) return;
            event.preventDefault();
            void dropFolder(dragged, node, drop);
            return;
          }
          const t = draggedTargets(event);
          if (!t || !folder.selectable) return;
          event.preventDefault();
          const place = { accountId: account.id, folder: folder.path };
          if (event.ctrlKey) void copyMessages(t, place);
          else void moveMessages(t, place);
        }}
      >
        {node.children.length > 0 ? (
          <button
            type="button"
            className="folder-chevron"
            aria-label={closed ? 'Expand' : 'Collapse'}
            onClick={(event) => {
              event.stopPropagation();
              toggle(key);
            }}
          >
            {closed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
          </button>
        ) : (
          <span className="folder-chevron" />
        )}
        <span className="folder-icon">{folderIcon(folder)}</span>
        <span className="folder-name">{folderLabel(folder)}</span>
        <Count folder={folder} />
      </div>
      {!closed && node.children.map((child) => <FolderRow key={child.folder.path} account={account} node={child} collapsed={collapsed} toggle={toggle} />)}
    </>
  );
}

function StatusIcon({ account }: { account: PublicAccount }) {
  const status = useApp((s) => s.statuses[account.id]);
  if (!account.enabled) return <span className="account-state" title="This account is switched off"><Unplug size={13} /></span>;
  if (!status) return null;
  if (status.state === 'syncing' || status.state === 'connecting') {
    return (
      <span className="account-state" title={status.detail}>
        <Spinner size={12} />
      </span>
    );
  }
  if (status.state === 'needs-password') return <span className="account-state text-warn" title={status.detail}><KeyRound size={13} /></span>;
  if (status.state === 'needs-trust') return <span className="account-state text-warn" title={status.detail}><ShieldQuestion size={13} /></span>;
  if (status.state === 'error') return <span className="account-state text-danger" title={status.detail}><CircleAlert size={13} /></span>;
  if (status.state === 'offline') return <span className="account-state" title={status.detail || 'Not connected'}><WifiOff size={13} /></span>;
  return null;
}

const COUNT_TEXT = { read: 'unread / read', total: 'unread / all' } as const;

/** The numbers next to the name of an account. */
function AccountCounts({ folders }: { folders: FolderInfo[] | undefined }) {
  const mode = useApp((s) => s.settings.layout.accountCounts);
  const counts = useMemo(() => accountCounts(folders ?? []), [folders]);
  if (mode === 'none' || !counts.total) return null;
  const title = `${counts.unread} unread, ${counts.read} read – ${plural(counts.total, 'message')} in all folders without junk and trash`;
  if (mode === 'unread') return counts.unread ? <span className="account-counts" title={title}><b>{short(counts.unread)}</b></span> : null;
  return (
    <span className="account-counts" title={`${COUNT_TEXT[mode]}: ${title}`}>
      <b className={cx(!counts.unread && 'is-zero')}>{short(counts.unread)}</b> / {short(mode === 'read' ? counts.read : counts.total)}
    </span>
  );
}

function short(value: number): string {
  return value > 99999 ? `${Math.floor(value / 1000)}k` : String(value);
}

/** Puts an account above or below another one. */
async function moveAccount(account: PublicAccount, delta: -1 | 1): Promise<void> {
  const ids = [...app().data.accounts].sort((a, b) => a.position - b.position).map((a) => a.id);
  const at = ids.indexOf(account.id);
  const to = at + delta;
  if (at < 0 || to < 0 || to >= ids.length) return;
  [ids[at], ids[to]] = [ids[to], ids[at]];
  await rpc('accounts.reorder', ids).catch(reportError);
}

/** What the folder list shows; opened from the button at the top and by a right click on a heading. */
function listMenuItems(): (MenuItem | false)[] {
  const { layout } = app().settings;
  const update = (patch: Partial<AppSettings['layout']>) => app().updateSettings({ layout: patch });
  return [
    { label: 'Show “All accounts”', checked: layout.unifiedFolders, onClick: () => update({ unifiedFolders: !layout.unifiedFolders }) },
    { label: 'Show tags', checked: layout.showTags, onClick: () => update({ showTags: !layout.showTags }) },
    { label: 'Show saved searches', checked: layout.showSavedSearches, onClick: () => update({ showSavedSearches: !layout.showSavedSearches }) },
    { separator: true },
    { label: 'Fold all accounts', onClick: () => app().saveUi({ collapsed: [...new Set([...app().ui.collapsed, ...app().data.accounts.map((a) => a.id)])] }) },
    { label: 'Unfold all accounts', onClick: () => app().saveUi({ collapsed: app().ui.collapsed.filter((key) => !app().data.accounts.some((a) => a.id === key)) }) },
    { separator: true },
    { label: 'More settings for this list…', icon: <Settings2 size={14} />, onClick: () => app().openSection('settings', 'reading') },
  ];
}

/** A group of the list that is not an account: it folds, and a right click offers to hide it. */
function Group({ id, label, collapsed, toggle, children }: { id: string; label: string; collapsed: Set<string>; toggle: (key: string) => void; children: ReactNode }) {
  const closed = collapsed.has(id);
  return (
    <div className="account-block" data-group={id}>
      <div className="tree-row account-row" onClick={() => toggle(id)} onContextMenu={(event) => showMenu(event, listMenuItems())}>
        <span className="folder-chevron">{closed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}</span>
        <span className="folder-name">{label}</span>
      </div>
      {!closed && children}
    </div>
  );
}

function AccountBlock({ account, collapsed, toggle }: { account: PublicAccount; collapsed: Set<string>; toggle: (key: string) => void }) {
  const folders = useApp((s) => s.folders[account.id]);
  const state = useApp((s) => s.statuses[account.id]?.state);
  const order = useApp((s) => s.ui.folderOrder[account.id]);
  const tree = useMemo(() => buildFolderTree((folders ?? []).filter((f) => !account.sync.subscribedOnly || f.subscribed || f.role), order), [folders, order, account.sync.subscribedOnly]);
  const closed = collapsed.has(account.id);
  const menu = (event: React.MouseEvent) => {
    const sorted = [...app().data.accounts].sort((a, b) => a.position - b.position);
    const online = state === 'online' || state === 'syncing' || state === 'connecting';
    showMenu(event, [
      { label: 'Check for new mail', icon: <RefreshCw size={14} />, disabled: !account.enabled, onClick: () => void rpc('folders.sync', account.id, null).catch(reportError) },
      { label: 'New message from this account', icon: <PenLine size={14} />, onClick: () => void compose('new', null, { accountId: account.id }) },
      {
        label: 'New folder…',
        icon: <FolderPlus size={14} />,
        onClick: async () => {
          const name = await askText({ title: `New folder in ${account.name}`, label: 'Name', confirmLabel: 'Create' });
          if (name) await rpc('folders.create', account.id, name.trim()).catch(reportError);
        },
      },
      { separator: true },
      online ? { label: 'Disconnect', icon: <Unplug size={14} />, onClick: () => void rpc('accounts.disconnect', account.id).catch(reportError) } : { label: 'Connect', icon: <PlugZap size={14} />, disabled: !account.enabled, onClick: () => void rpc('accounts.connect', account.id).catch(reportError) },
      { separator: true },
      sorted.length > 1 && { label: 'Move account up', icon: <ArrowUp size={14} />, disabled: sorted[0].id === account.id, onClick: () => void moveAccount(account, -1) },
      sorted.length > 1 && { label: 'Move account down', icon: <ArrowDown size={14} />, disabled: sorted[sorted.length - 1].id === account.id, onClick: () => void moveAccount(account, 1) },
      isArranged(account.id) && { label: 'Sort all folders by name again', onClick: () => resetFolderOrder(account.id) },
      { separator: true },
      { label: 'Account settings…', icon: <Settings size={14} />, onClick: () => openAccountEditor(account.id) },
      app().settings.general.advancedMode && { label: 'Server report', icon: <FlaskConical size={14} />, onClick: () => app().openSection('developer') },
    ]);
  };
  return (
    <div className="account-block">
      <div className="tree-row account-row" onClick={() => toggle(account.id)} onContextMenu={menu} title={account.email}>
        <span className="folder-chevron">{closed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}</span>
        <span className="account-dot" style={{ background: account.color }} />
        <span className="folder-name">{account.name || account.email}</span>
        <StatusIcon account={account} />
        <AccountCounts folders={folders} />
      </div>
      {!closed && tree.map((node) => <FolderRow key={node.folder.path} account={account} node={node} collapsed={collapsed} toggle={toggle} />)}
      {!closed && !tree.length && <div className="sidebar-note">{state === 'connecting' || state === 'syncing' ? 'Reading the folders…' : 'No folders yet.'}</div>}
    </div>
  );
}

function SmartRow({ view, icon, label, count, strong }: { view: ViewKind; icon: ReactNode; label: string; count?: number; strong?: boolean }) {
  const current = useMail((s) => s.view);
  return (
    <div className={cx('tree-row mail-folder', sameView(current, view) && 'is-selected', strong && !!count && 'has-unread')} style={{ paddingLeft: 8 }} onClick={() => openView(view)}>
      <span className="folder-chevron" />
      <span className="folder-icon">{icon}</span>
      <span className="folder-name">{label}</span>
      {!!count && <span className={cx('folder-badge', strong && 'is-unread')}>{count}</span>}
    </div>
  );
}

/** The combined entries at the top of the list. */
export const UNIFIED: Record<UnifiedRow, { label: string; icon: ReactNode; count?: [SpecialRole, 'unread' | 'total'] }> = {
  inbox: { label: 'All inboxes', icon: <Inbox size={15} />, count: ['inbox', 'unread'] },
  unread: { label: 'Unread', icon: <Mail size={15} /> },
  flagged: { label: 'Flagged', icon: <Star size={15} /> },
  drafts: { label: 'Drafts', icon: <FilePen size={15} />, count: ['drafts', 'total'] },
  sent: { label: 'Sent', icon: <Send size={15} /> },
  archive: { label: 'Archive', icon: <Archive size={15} /> },
  junk: { label: 'Junk', icon: <MailWarning size={15} /> },
  trash: { label: 'Trash', icon: <Trash2 size={15} /> },
};

export function MailSidebar() {
  const accounts = useApp((s) => s.data.accounts);
  const tags = useApp((s) => s.data.tags);
  const searches = useApp((s) => s.data.savedSearches);
  const folders = useApp((s) => s.folders);
  const layout = useApp((s) => s.settings.layout);
  const remembered = useApp((s) => s.ui.collapsed);
  const collapsed = useMemo(() => new Set(remembered), [remembered]);
  const resizing = useRef(false);

  const toggle = (key: string) => {
    const next = new Set(collapsed);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    app().saveUi({ collapsed: [...next] });
  };

  const sorted = useMemo(() => [...accounts].sort((a, b) => a.position - b.position), [accounts]);
  const sum = (role: SpecialRole, field: 'unread' | 'total') => Object.values(folders).reduce((n, list) => n + list.filter((f) => f.role === role).reduce((m, f) => m + f[field], 0), 0);

  const startResize = (event: React.MouseEvent) => {
    event.preventDefault();
    resizing.current = true;
    let width = app().settings.appearance.sidebarWidth;
    const onMove = (e: MouseEvent) => {
      width = clamp(e.clientX - 46, 180, 520);
      document.documentElement.style.setProperty('--sidebar-width', `${width}px`);
    };
    const onUp = () => {
      resizing.current = false;
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      document.body.classList.remove('is-resizing');
      app().updateSettings({ appearance: { sidebarWidth: Math.round(width) } });
    };
    document.body.classList.add('is-resizing');
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  return (
    <aside className="sidebar mail-sidebar">
      <div className="sidebar-compose">
        <Button variant="primary" icon={<PenLine size={15} />} onClick={() => void compose('new', null)} disabled={!accounts.length}>
          New message
        </Button>
        <IconButton icon={<RefreshCw size={15} />} label="Check all accounts for new mail" onClick={syncAll} disabled={!accounts.length} />
        <IconButton icon={<Settings2 size={15} />} label="What this list shows" onClick={(event) => showMenuAt(event.currentTarget, listMenuItems())} disabled={!accounts.length} />
      </div>
      <div className="sidebar-tree" onContextMenu={(event) => accounts.length > 0 && event.target === event.currentTarget && showMenu(event, listMenuItems())}>
        {!accounts.length && (
          <div className="sidebar-empty">
            <Plug size={22} />
            <p>No mail account yet.</p>
            <Button size="sm" icon={<Plus size={14} />} onClick={() => openAccountEditor()}>
              Add account
            </Button>
          </div>
        )}
        {accounts.length > 0 && layout.unifiedFolders && layout.unifiedRows.length > 0 && (
          <Group id="#all" label="All accounts" collapsed={collapsed} toggle={toggle}>
            {layout.unifiedRows.map((role) => {
              const row = UNIFIED[role];
              return <SmartRow key={role} view={{ kind: 'unified', role }} icon={row.icon} label={row.label} count={row.count ? sum(row.count[0], row.count[1]) : undefined} strong={role === 'inbox'} />;
            })}
          </Group>
        )}
        {sorted.map((account) => (
          <AccountBlock key={account.id} account={account} collapsed={collapsed} toggle={toggle} />
        ))}
        {tags.length > 0 && accounts.length > 0 && layout.showTags && (
          <Group id="#tags" label="Tags" collapsed={collapsed} toggle={toggle}>
            {tags.map((tag) => (
              <TagRow key={tag.keyword} keyword={tag.keyword} name={tag.name} color={tag.color} />
            ))}
          </Group>
        )}
        {searches.length > 0 && accounts.length > 0 && layout.showSavedSearches && (
          <Group id="#searches" label="Saved searches" collapsed={collapsed} toggle={toggle}>
            {searches.map((search) => (
              <div
                key={search.id}
                className="tree-row mail-folder"
                style={{ paddingLeft: 8 }}
                title={search.query}
                onClick={() => {
                  app().set({ activeTabId: null, section: 'mail' });
                  if (search.scope === 'all') useMail.setState({ view: { kind: 'unified', role: 'inbox' } });
                  mail().setQuery(search.query, search.scope);
                }}
                onContextMenu={(event) =>
                  showMenu(event, [{ label: 'Delete saved search', icon: <Trash2 size={14} />, danger: true, onClick: () => void rpc('searches.delete', search.id).catch(reportError) }])
                }
              >
                <span className="folder-chevron" />
                <span className="folder-icon">
                  <Search size={15} />
                </span>
                <span className="folder-name">{search.name}</span>
              </div>
            ))}
          </Group>
        )}
      </div>
      <div className="sidebar-resizer" onMouseDown={startResize} />
    </aside>
  );
}

function TagRow({ keyword, name, color }: { keyword: string; name: string; color: string }) {
  const view = useMail((s) => s.view);
  const target: ViewKind = { kind: 'tag', keyword };
  return (
    <div className={cx('tree-row mail-folder', sameView(view, target) && 'is-selected')} style={{ paddingLeft: 8 }} onClick={() => openView(target)}>
      <span className="folder-chevron" />
      <span className="folder-icon" style={{ color }}>
        <Tag size={15} />
      </span>
      <span className="folder-name">{name}</span>
    </div>
  );
}

export { DRAG_TYPE };
