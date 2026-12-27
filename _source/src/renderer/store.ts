/*
 * Mailfish – application state of the user interface.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import type { ReactNode } from 'react';
import { create } from 'zustand';
import { DEFAULT_FILTER_SETTINGS, DEFAULT_SETTINGS } from '../shared/defaults';
import { folderLabel } from '../shared/foldertree';
import type {
  AccountStatus,
  AppInfo,
  ComposeDraft,
  DeepPartial,
  FolderInfo,
  KdfProfile,
  ListResult,
  MessageRef,
  MessageRow,
  OutboxItem,
  PromptRequest,
  PublicAccount,
  PublicVaultData,
  SearchScope,
  Settings,
  SpecialRole,
  StorageLocation,
  UiState,
  VaultStatus,
  ViewKind,
} from '../shared/types';
import { errorText, onEvent, rpc } from './api';
import { applyTheme } from './theme';
import { newId, setDateLocale } from './util';

export type Section = 'mail' | 'contacts' | 'filters' | 'protection' | 'developer' | 'settings';
export type Phase = 'loading' | 'unavailable' | 'setup' | 'locked' | 'ready';

export interface ComposeTab {
  id: string;
  kind: 'compose';
  title: string;
  /** The draft the tab starts with; the composer keeps the live state itself. */
  draft: ComposeDraft;
  /** Set once something was typed, so that closing asks what to do. */
  dirty: boolean;
}

export interface MessageTab {
  id: string;
  kind: 'message';
  title: string;
  ref: MessageRef;
}

export type Tab = ComposeTab | MessageTab;

export interface Toast {
  id: string;
  kind: 'info' | 'success' | 'warn' | 'error';
  message: string;
  action?: { label: string; run: () => void };
}

export interface MenuItem {
  label?: string;
  icon?: ReactNode;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  checked?: boolean;
  separator?: boolean;
  onClick?: () => void;
}

export interface MenuState {
  x: number;
  y: number;
  items: MenuItem[];
}

export interface ModalEntry {
  id: string;
  render: (close: () => void) => ReactNode;
  /** Survives locking (hidden behind the lock screen). */
  keepOnLock?: boolean;
}

export interface PendingPrompt {
  promptId: string;
  request: PromptRequest;
}

const EMPTY_UI: UiState = { lastView: null, collapsed: [], folderOrder: {} };

const EMPTY_DATA: PublicVaultData = {
  accounts: [],
  signatures: [],
  snippets: [],
  filters: [],
  filterSettings: DEFAULT_FILTER_SETTINGS,
  lists: [],
  tags: [],
  certPins: [],
  imageRules: [],
  savedSearches: [],
  addressBooks: [],
};

interface AppState {
  phase: Phase;
  fatal: string | null;
  info: AppInfo | null;
  location: StorageLocation | null;
  settings: Settings;
  vaultStatus: VaultStatus | null;
  lockReason: string | null;
  data: PublicVaultData;

  section: Section;
  /** Which page of the settings is shown (other parts of the program link into them). */
  settingsPage: string;
  tabs: Tab[];
  /** null = the main view of the chosen section. */
  activeTabId: string | null;
  sidebarVisible: boolean;
  paletteOpen: boolean;

  statuses: Record<string, AccountStatus>;
  folders: Record<string, FolderInfo[]>;
  outbox: OutboxItem[];
  /** Counts up whenever the contacts change; views that show contacts reload. */
  contactsVersion: number;
  /** Remembered between sessions, inside the encrypted store. */
  ui: UiState;

  prompts: PendingPrompt[];
  toasts: Toast[];
  modals: ModalEntry[];
  menu: MenuState | null;

  init(): Promise<void>;
  reloadStatus(): Promise<void>;
  refreshData(): Promise<void>;
  unlock(password: string): Promise<string | null>;
  createVault(password: string, profile: KdfProfile): Promise<void>;
  lock(): void;
  updateSettings(patch: DeepPartial<Settings>): void;

  openSection(section: Section, settingsPage?: string): void;
  openCompose(draft: ComposeDraft): string;
  openMessageTab(ref: MessageRef, title: string): void;
  closeTab(id: string): void;
  activateTab(id: string | null): void;
  cycleTab(delta: number): void;
  updateTab(id: string, patch: Partial<ComposeTab> | Partial<MessageTab>): void;

  toast(kind: Toast['kind'], message: string, action?: Toast['action']): void;
  dismissToast(id: string): void;
  openModal(render: ModalEntry['render'], options?: { keepOnLock?: boolean }): string;
  closeModal(id: string): void;
  showMenu(menu: MenuState | null): void;
  resolvePrompt(promptId: string): void;
  /** Remembers something about the interface for the next start. */
  saveUi(patch: Partial<UiState>): void;
  set(patch: Partial<AppState>): void;
}

export const useApp = create<AppState>((set, get) => ({
  phase: 'loading',
  fatal: null,
  info: null,
  location: null,
  settings: DEFAULT_SETTINGS,
  vaultStatus: null,
  lockReason: null,
  data: EMPTY_DATA,

  section: 'mail',
  settingsPage: 'accounts',
  tabs: [],
  activeTabId: null,
  sidebarVisible: true,
  paletteOpen: false,

  statuses: {},
  folders: {},
  outbox: [],
  contactsVersion: 0,
  ui: EMPTY_UI,

  prompts: [],
  toasts: [],
  modals: [],
  menu: null,

  set: (patch) => set(patch),

  async init() {
    try {
      const [info, settings] = await Promise.all([rpc('app.info'), rpc('settings.get')]);
      if (info.locale) setDateLocale(info.locale);
      applyTheme(settings);
      set({ info, settings });
      wireEvents();
      await get().reloadStatus();
    } catch (err) {
      set({ fatal: errorText(err) });
    }
  },

  async reloadStatus() {
    const [location, vaultStatus] = await Promise.all([rpc('storage.location'), rpc('vault.status')]);
    let phase: Phase;
    if (!location.available) phase = 'unavailable';
    else if (!vaultStatus.exists) phase = 'setup';
    else if (!vaultStatus.unlocked) phase = 'locked';
    else phase = 'ready';
    set({ location, vaultStatus });
    if (phase === 'ready') await afterUnlock();
    set({ phase });
  },

  async refreshData() {
    try {
      set({ data: await rpc('vault.data') });
    } catch {
      /* locked in the meantime */
    }
  },

  async unlock(password) {
    const result = await rpc('vault.unlock', password);
    if (!result.ok) return result.error ?? 'The vault could not be unlocked.';
    await afterUnlock();
    set({ phase: 'ready', lockReason: null, vaultStatus: await rpc('vault.status') });
    return null;
  },

  async createVault(password, profile) {
    await rpc('vault.create', password, profile);
    await afterUnlock();
    set({ phase: 'ready', lockReason: null, vaultStatus: await rpc('vault.status'), settings: await rpc('settings.get') });
  },

  lock() {
    void rpc('vault.lock').catch(() => undefined);
  },

  updateSettings(patch) {
    rpc('settings.update', patch)
      .then((settings) => {
        applyTheme(settings);
        set({ settings });
      })
      .catch((err) => get().toast('error', errorText(err)));
  },

  openSection(section, settingsPage) {
    set((s) => ({ section, activeTabId: null, settingsPage: settingsPage ?? s.settingsPage }));
  },

  openCompose(draft) {
    const existing = get().tabs.find((t) => t.kind === 'compose' && t.draft.id === draft.id);
    if (existing) {
      set({ activeTabId: existing.id });
      return existing.id;
    }
    const tab: ComposeTab = { id: newId(), kind: 'compose', title: draft.subject.trim() || 'New message', draft, dirty: false };
    set((s) => ({ tabs: [...s.tabs, tab], activeTabId: tab.id }));
    return tab.id;
  },

  openMessageTab(ref, title) {
    const existing = get().tabs.find((t) => t.kind === 'message' && t.ref.accountId === ref.accountId && t.ref.folder === ref.folder && t.ref.uid === ref.uid);
    if (existing) {
      set({ activeTabId: existing.id });
      return;
    }
    const tab: MessageTab = { id: newId(), kind: 'message', title: title || '(no subject)', ref };
    set((s) => ({ tabs: [...s.tabs, tab], activeTabId: tab.id }));
  },

  closeTab(id) {
    const { tabs, activeTabId } = get();
    const index = tabs.findIndex((t) => t.id === id);
    if (index < 0) return;
    const remaining = tabs.filter((t) => t.id !== id);
    const next = activeTabId === id ? ((remaining[index] ?? remaining[index - 1] ?? null)?.id ?? null) : activeTabId;
    set({ tabs: remaining, activeTabId: next });
  },

  activateTab(id) {
    set({ activeTabId: id });
  },

  cycleTab(delta) {
    const { tabs, activeTabId } = get();
    if (!tabs.length) return;
    const order: (string | null)[] = [null, ...tabs.map((t) => t.id)];
    const index = order.indexOf(activeTabId);
    set({ activeTabId: order[(index + delta + order.length) % order.length] });
  },

  updateTab(id, patch) {
    set((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? ({ ...t, ...patch } as Tab) : t)) }));
  },

  toast(kind, message, action) {
    const id = newId();
    set((s) => ({ toasts: [...s.toasts.slice(-4), { id, kind, message, action }] }));
    setTimeout(() => get().dismissToast(id), kind === 'error' ? 9000 : action ? 8000 : 4500);
  },

  dismissToast(id) {
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
  },

  openModal(render, options) {
    const id = newId();
    set((s) => ({ modals: [...s.modals, { id, render, keepOnLock: options?.keepOnLock }], menu: null }));
    return id;
  },

  closeModal(id) {
    set((s) => ({ modals: s.modals.filter((m) => m.id !== id) }));
  },

  showMenu(menu) {
    set({ menu });
  },

  resolvePrompt(promptId) {
    set((s) => ({ prompts: s.prompts.filter((p) => p.promptId !== promptId) }));
  },

  saveUi(patch) {
    if (get().phase !== 'ready') return;
    set((s) => ({ ui: { ...s.ui, ...patch } }));
    window.clearTimeout(uiTimer);
    uiTimer = window.setTimeout(() => {
      if (get().phase === 'ready') void rpc('ui.saveState', get().ui).catch(() => undefined);
    }, 1500);
  },
}));

let uiTimer: number | undefined;

/** Shortcut for code outside React components. */
export const app = (): AppState => useApp.getState();

/* ------------------------------------------------------------------ */
/* The message list                                                     */
/* ------------------------------------------------------------------ */

const PAGE = 300;

interface MailState {
  view: ViewKind;
  query: string;
  scope: SearchScope;
  rows: MessageRow[];
  total: number;
  unread: number;
  /** How many rows are asked for; grows while scrolling down. */
  limit: number;
  loading: boolean;
  loaded: boolean;
  error: string;
  queryErrors: string[];
  /** Ids of the marked rows. */
  selected: string[];
  /** Where a Shift+click range starts. */
  anchor: string | null;
  /** The message shown in the reading pane. */
  openId: string | null;
  server: { state: 'idle' | 'running' | 'done'; found: number; error: string };

  setView(view: ViewKind): void;
  setQuery(query: string, scope?: SearchScope): void;
  reload(): Promise<void>;
  loadMore(): void;
  select(ids: string[], anchor?: string | null): void;
  open(id: string | null): void;
  searchServer(): Promise<void>;
  reset(): void;
}

let listTicket = 0;

function listRequest(state: Pick<MailState, 'view' | 'query' | 'scope' | 'limit'>) {
  const layout = app().settings.layout;
  return { view: state.view, query: state.query, scope: state.scope, sort: layout.sort, ascending: layout.sortAscending, conversations: layout.conversations, offset: 0, limit: state.limit };
}

export const useMail = create<MailState>((set, get) => ({
  view: { kind: 'unified', role: 'inbox' },
  query: '',
  scope: 'folder',
  rows: [],
  total: 0,
  unread: 0,
  limit: PAGE,
  loading: false,
  loaded: false,
  error: '',
  queryErrors: [],
  selected: [],
  anchor: null,
  openId: null,
  server: { state: 'idle', found: 0, error: '' },

  setView(view) {
    app().saveUi({ lastView: view });
    set({ view, query: '', scope: 'folder', rows: [], total: 0, unread: 0, limit: PAGE, loaded: false, selected: [], anchor: null, openId: null, queryErrors: [], error: '', server: { state: 'idle', found: 0, error: '' } });
    void get().reload();
  },

  setQuery(query, scope) {
    set((s) => ({ query, scope: scope ?? s.scope, limit: PAGE, server: { state: 'idle', found: 0, error: '' } }));
    void get().reload();
  },

  async reload() {
    if (app().phase !== 'ready') return;
    const ticket = ++listTicket;
    set({ loading: true });
    let result: ListResult;
    try {
      result = await rpc('mail.list', listRequest(get()));
    } catch (err) {
      if (ticket === listTicket) set({ loading: false, loaded: true, error: errorText(err) });
      return;
    }
    if (ticket !== listTicket) return;
    const ids = new Set<string>();
    for (const row of result.rows) {
      ids.add(row.id);
      for (const id of row.threadIds ?? []) ids.add(id);
    }
    set((s) => ({
      rows: result.rows,
      total: result.total,
      unread: result.unread,
      queryErrors: result.queryErrors,
      loading: false,
      loaded: true,
      error: '',
      selected: s.selected.filter((id) => ids.has(id)),
      anchor: s.anchor && ids.has(s.anchor) ? s.anchor : null,
    }));
  },

  loadMore() {
    const s = get();
    if (s.loading || s.rows.length >= s.total) return;
    set({ limit: s.limit + PAGE });
    void get().reload();
  },

  select(ids, anchor) {
    set((s) => ({ selected: ids, anchor: anchor === undefined ? s.anchor : anchor }));
  },

  open(id) {
    set({ openId: id });
  },

  async searchServer() {
    const s = get();
    if (!s.query.trim() || s.server.state === 'running') return;
    set({ server: { state: 'running', found: 0, error: '' } });
    try {
      const result = await rpc('mail.searchServer', listRequest(s));
      set({ server: { state: 'done', found: result.found, error: result.error } });
      await get().reload();
    } catch (err) {
      set({ server: { state: 'done', found: 0, error: errorText(err) } });
    }
  },

  reset() {
    listTicket++;
    set({ view: { kind: 'unified', role: 'inbox' }, query: '', scope: 'folder', rows: [], total: 0, unread: 0, limit: PAGE, loading: false, loaded: false, selected: [], anchor: null, openId: null, error: '', queryErrors: [], server: { state: 'idle', found: 0, error: '' } });
  },
}));

export const mail = (): MailState => useMail.getState();

/* ------------------------------------------------------------------ */
/* Helpers on the state                                                 */
/* ------------------------------------------------------------------ */

export function accountOf(id: string): PublicAccount | undefined {
  return app().data.accounts.find((a) => a.id === id);
}

export function folderOf(accountId: string, role: SpecialRole): FolderInfo | undefined {
  return app().folders[accountId]?.find((f) => f.role === role);
}

export function folderInfo(accountId: string, path: string): FolderInfo | undefined {
  return app().folders[accountId]?.find((f) => f.path === path);
}

/** Unread messages in all inboxes – the number on the taskbar and the activity bar. */
export function inboxUnread(folders: Record<string, FolderInfo[]>): number {
  let count = 0;
  for (const list of Object.values(folders)) for (const folder of list) if (folder.role === 'inbox') count += folder.unread;
  return count;
}

export function viewTitle(view: ViewKind): string {
  if (view.kind === 'tag') return app().data.tags.find((t) => t.keyword === view.keyword)?.name ?? view.keyword;
  if (view.kind === 'unified') {
    return { inbox: 'All inboxes', unread: 'Unread', flagged: 'Flagged', drafts: 'All drafts', sent: 'All sent', junk: 'All junk', trash: 'All trash', archive: 'All archives' }[view.role];
  }
  const folder = folderInfo(view.accountId, view.folder);
  return folder ? folderLabel(folder) : view.folder;
}

export { folderLabel };

/* ------------------------------------------------------------------ */
/* Events from the main process                                         */
/* ------------------------------------------------------------------ */

async function afterUnlock(): Promise<void> {
  const { getState, setState } = useApp;
  await getState().refreshData();
  try {
    const [statuses, folders, outbox, ui] = await Promise.all([rpc('accounts.status'), rpc('folders.all'), rpc('outbox.list'), rpc('ui.state')]);
    const byAccount: Record<string, FolderInfo[]> = {};
    for (const folder of folders) (byAccount[folder.accountId] ??= []).push(folder);
    setState({ statuses: Object.fromEntries(statuses.map((s) => [s.accountId, s])), folders: byAccount, outbox, ui });
  } catch {
    /* locked in the meantime */
  }
  const settings = getState().settings;
  const accounts = getState().data.accounts;
  const first = [...accounts].sort((a, b) => a.position - b.position).find((a) => a.enabled) ?? accounts[0];
  let view: ViewKind = settings.layout.unifiedFolders || !first ? { kind: 'unified', role: 'inbox' } : { kind: 'folder', accountId: first.id, folder: folderOf(first.id, 'inbox')?.path ?? 'INBOX' };
  // Back to where the user was, if that place still exists.
  const last = getState().ui.lastView;
  if (settings.general.startView === 'last' && last) {
    const exists = last.kind === 'folder' ? accounts.some((a) => a.id === last.accountId) && (!getState().folders[last.accountId]?.length || !!folderInfo(last.accountId, last.folder)) : last.kind === 'tag' ? getState().data.tags.some((t) => t.keyword === last.keyword) : true;
    if (exists) view = last;
  }
  useMail.setState({ view });
  void mail().reload();
  // What was being written when the program was locked or closed comes back.
  void rpc('compose.recover')
    .then((drafts) => {
      for (const draft of drafts) {
        const id = getState().openCompose(draft);
        getState().updateTab(id, { dirty: true });
      }
      if (drafts.length) setState({ activeTabId: null });
    })
    .catch(() => undefined);
}

let wired = false;
let refreshTimer: number | undefined;
let listTimer: number | undefined;
const folderTimers = new Map<string, number>();

function scheduleListReload(delay = 140): void {
  window.clearTimeout(listTimer);
  listTimer = window.setTimeout(() => void mail().reload(), delay);
}

function wireEvents(): void {
  if (wired) return;
  wired = true;
  const { getState, setState } = useApp;

  onEvent('vault-changed', () => {
    window.clearTimeout(refreshTimer);
    refreshTimer = window.setTimeout(() => void getState().refreshData(), 30);
  });

  onEvent('vault-locked', (event) => {
    const reasons: Record<string, string> = {
      idle: 'Locked automatically after a period of inactivity.',
      system: 'Locked because the computer was locked or went to sleep.',
      minimize: 'Locked because the window was minimised or closed to the notification area.',
      manual: '',
    };
    mail().reset();
    setState((s) => ({
      phase: 'locked',
      data: EMPTY_DATA,
      statuses: {},
      folders: {},
      outbox: [],
      ui: EMPTY_UI,
      tabs: [],
      activeTabId: null,
      prompts: [],
      modals: s.modals.filter((m) => m.keepOnLock),
      menu: null,
      paletteOpen: false,
      lockReason: reasons[event.reason] ?? '',
    }));
  });

  onEvent('settings-changed', (event) => {
    const before = getState().settings.layout;
    applyTheme(event.settings);
    setState({ settings: event.settings });
    const now = event.settings.layout;
    if (before.sort !== now.sort || before.sortAscending !== now.sortAscending || before.conversations !== now.conversations) scheduleListReload(0);
  });

  onEvent('prompt', (event) => setState((s) => ({ prompts: [...s.prompts, { promptId: event.promptId, request: event.request }] })));
  onEvent('prompt-cancelled', (event) => getState().resolvePrompt(event.promptId));

  onEvent('account-status', (event) => setState((s) => ({ statuses: { ...s.statuses, [event.status.accountId]: event.status } })));

  onEvent('folders-changed', (event) => {
    window.clearTimeout(folderTimers.get(event.accountId));
    folderTimers.set(
      event.accountId,
      window.setTimeout(() => {
        rpc('folders.list', event.accountId)
          .then((list) => setState((s) => ({ folders: { ...s.folders, [event.accountId]: list } })))
          .catch(() => undefined);
      }, 60),
    );
  });

  onEvent('messages-changed', (event) => {
    const { view, query, scope } = mail();
    const sameFolder = view.kind === 'folder' && view.accountId === event.accountId && view.folder === event.folder;
    if (sameFolder || view.kind !== 'folder' || (query.trim() && scope !== 'folder')) scheduleListReload();
  });

  onEvent('outbox', (event) => setState({ outbox: event.items }));
  let booksTimer: number | undefined;
  onEvent('contacts-changed', () => {
    setState((s) => ({ contactsVersion: s.contactsVersion + 1 }));
    // The address books carry the time and result of their last synchronisation.
    window.clearTimeout(booksTimer);
    booksTimer = window.setTimeout(() => {
      if (getState().phase === 'ready') void getState().refreshData().catch(() => undefined);
    }, 800);
  });

  // The taskbar and the notification area show whether unread mail is waiting; the settings are applied over there.
  let lastBadge = -1;
  useApp.subscribe((state) => {
    const count = state.phase === 'ready' ? inboxUnread(state.folders) : 0;
    if (count === lastBadge) return;
    lastBadge = count;
    void rpc('app.setBadge', count).catch(() => undefined);
  });
}
