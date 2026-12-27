/*
 * Mailfish – default settings, built-in themes, shortcuts and the recommended filter rules.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import type { AccountInput, AppTheme, FilterAction, FilterCondition, FilterField, FilterGroup, FilterNode, FilterOp, FilterRule, FilterSettings, Settings, Tag } from './types';

export const BUILTIN_THEMES: AppTheme[] = [
  {
    id: 'abyss',
    name: 'Abyss',
    dark: true,
    colors: { bg: '#0d1117', bgElevated: '#161b22', bgSunken: '#090c10', border: '#262d37', text: '#e6edf3', textMuted: '#8b949e', accent: '#2dd4bf' },
  },
  {
    id: 'midnight',
    name: 'Midnight',
    dark: true,
    colors: { bg: '#0b0e1a', bgElevated: '#131829', bgSunken: '#070913', border: '#222a44', text: '#e4e8f5', textMuted: '#8791b0', accent: '#7c9cff' },
  },
  {
    id: 'graphite',
    name: 'Graphite',
    dark: true,
    colors: { bg: '#18181b', bgElevated: '#212125', bgSunken: '#111113', border: '#303036', text: '#ededf0', textMuted: '#9a9aa5', accent: '#f59e0b' },
  },
  {
    id: 'carbon',
    name: 'Carbon black',
    dark: true,
    colors: { bg: '#000000', bgElevated: '#0d0d0d', bgSunken: '#000000', border: '#232323', text: '#f2f2f2', textMuted: '#8c8c8c', accent: '#22c55e' },
  },
  {
    id: 'nordic',
    name: 'Nordic',
    dark: true,
    colors: { bg: '#2e3440', bgElevated: '#3b4252', bgSunken: '#272c36', border: '#4c566a', text: '#eceff4', textMuted: '#aab3c5', accent: '#88c0d0' },
  },
  {
    id: 'dracula',
    name: 'Dracula',
    dark: true,
    colors: { bg: '#282a36', bgElevated: '#313442', bgSunken: '#21222c', border: '#44475a', text: '#f8f8f2', textMuted: '#a4a9c4', accent: '#bd93f9' },
  },
  {
    id: 'solarized-dark',
    name: 'Solarized dark',
    dark: true,
    colors: { bg: '#002b36', bgElevated: '#073642', bgSunken: '#00212b', border: '#1a4a57', text: '#eee8d5', textMuted: '#93a1a1', accent: '#2aa198' },
  },
  {
    id: 'rose',
    name: 'Rosewood',
    dark: true,
    colors: { bg: '#191418', bgElevated: '#221b21', bgSunken: '#120e11', border: '#352a33', text: '#f1e9ee', textMuted: '#a5949f', accent: '#f472b6' },
  },
  {
    id: 'paper',
    name: 'Paper (light)',
    dark: false,
    colors: { bg: '#f6f7f9', bgElevated: '#ffffff', bgSunken: '#eceef2', border: '#d5d9e0', text: '#1b1f27', textMuted: '#5d6675', accent: '#0d9488' },
  },
  {
    id: 'sand',
    name: 'Sand (light)',
    dark: false,
    colors: { bg: '#f7f3ea', bgElevated: '#fffdf8', bgSunken: '#ede7d9', border: '#d9d0bd', text: '#2a251c', textMuted: '#6f6654', accent: '#b45309' },
  },
];

/** Actions that can be bound to a key; the value is the default accelerator. */
export const DEFAULT_KEYBINDINGS: Record<string, string> = {
  'palette.open': 'Ctrl+Shift+P',
  'mail.compose': 'Ctrl+N',
  'mail.reply': 'Ctrl+R',
  'mail.replyAll': 'Ctrl+Shift+R',
  'mail.forward': 'Ctrl+L',
  'mail.delete': 'Delete',
  'mail.deletePermanent': 'Shift+Delete',
  'mail.archive': 'A',
  'mail.junk': 'J',
  'mail.toggleRead': 'M',
  'mail.toggleFlag': 'S',
  'mail.next': 'F',
  'mail.previous': 'B',
  'mail.move': 'Ctrl+Shift+M',
  'mail.loadImages': 'I',
  'mail.source': 'Ctrl+U',
  'mail.print': 'Ctrl+P',
  'mail.search': 'Ctrl+K',
  'mail.sync': 'F5',
  'mail.syncAll': 'Shift+F5',
  'mail.selectAll': 'Ctrl+A',
  'compose.send': 'Ctrl+Enter',
  'compose.saveDraft': 'Ctrl+S',
  'compose.snippet': 'Ctrl+;',
  'compose.attach': 'Ctrl+Shift+A',
  'view.mail': 'Ctrl+1',
  'view.contacts': 'Ctrl+2',
  'view.filters': 'Ctrl+3',
  'view.developer': 'Ctrl+4',
  'view.protection': 'Ctrl+5',
  'view.settings': 'Ctrl+,',
  'view.toggleSidebar': 'Ctrl+Shift+B',
  'view.toggleReadingPane': 'F8',
  'tab.close': 'Ctrl+W',
  'tab.next': 'Ctrl+Tab',
  'tab.previous': 'Ctrl+Shift+Tab',
  'vault.lock': 'Ctrl+Shift+L',
};

export const KEYBINDING_LABELS: Record<string, string> = {
  'palette.open': 'Open command palette',
  'mail.compose': 'New message',
  'mail.reply': 'Reply',
  'mail.replyAll': 'Reply to all',
  'mail.forward': 'Forward',
  'mail.delete': 'Delete',
  'mail.deletePermanent': 'Delete permanently',
  'mail.archive': 'Archive',
  'mail.junk': 'Mark as junk / not junk',
  'mail.toggleRead': 'Mark as read / unread',
  'mail.toggleFlag': 'Flag / remove flag',
  'mail.next': 'Next message',
  'mail.previous': 'Previous message',
  'mail.move': 'Move to folder…',
  'mail.loadImages': 'Load remote pictures of the open message',
  'mail.source': 'Show message source',
  'mail.print': 'Print the open message',
  'mail.search': 'Search',
  'mail.sync': 'Check the current folder for new mail',
  'mail.syncAll': 'Check all accounts',
  'mail.selectAll': 'Select all messages',
  'compose.send': 'Send the message',
  'compose.saveDraft': 'Save as draft',
  'compose.snippet': 'Insert text snippet',
  'compose.attach': 'Attach files',
  'view.mail': 'Show mail',
  'view.contacts': 'Show contacts',
  'view.filters': 'Show filters',
  'view.developer': 'Show developer tools',
  'view.protection': 'How Mailfish protects you',
  'view.settings': 'Open settings',
  'view.toggleSidebar': 'Toggle sidebar',
  'view.toggleReadingPane': 'Cycle the reading pane position',
  'tab.close': 'Close tab',
  'tab.next': 'Next tab',
  'tab.previous': 'Previous tab',
  'vault.lock': 'Lock vault',
};

export const DEFAULT_SETTINGS: Settings = {
  appearance: {
    themeId: 'abyss',
    accent: '',
    uiScale: 1,
    uiFont: '',
    density: 'comfortable',
    sidebarWidth: 250,
    listWidth: 400,
    listHeight: 300,
    customThemes: [],
    animations: true,
  },
  layout: {
    readingPane: 'right',
    conversations: true,
    avatars: true,
    previewLines: 1,
    groupByDate: true,
    unifiedFolders: true,
    unifiedRows: ['inbox', 'unread', 'flagged', 'drafts', 'sent'],
    showTags: true,
    showSavedSearches: true,
    folderCounts: 'unread',
    accountCounts: 'read',
    sort: 'date',
    sortAscending: false,
    technicalColumns: false,
  },
  reading: {
    markReadSeconds: 1,
    darkReader: false,
    textSize: 14,
    preferPlainText: false,
    monospacePlainText: false,
    collapseQuotes: true,
    afterDelete: 'next',
    relativeDates: true,
  },
  compose: {
    format: 'html',
    fontFamily: '',
    fontSize: 14,
    replyPosition: 'above',
    quoteOriginal: true,
    forwardMode: 'inline',
    undoSendSeconds: 8,
    autosaveSeconds: 30,
    warnEmptySubject: true,
    warnMissingAttachment: true,
    spellcheck: true,
    collectAddresses: true,
    snippetTrigger: true,
  },
  privacy: {
    remoteImages: 'ask',
    blockTrackers: true,
    readReceipts: 'never',
    confirmLinks: 'mismatch',
    cleanLinks: true,
    utcDates: false,
    identifyClient: false,
    userAgentHeader: false,
  },
  security: {
    autoLockMinutes: 15,
    lockOnMinimize: false,
    lockOnSystemLock: true,
    clipboardClearSeconds: 30,
    revealRequiresPassword: true,
    blockScreenCapture: false,
    kdfProfile: 'standard',
    minTls: 'TLSv1.2',
    systemCertificates: true,
    warnRiskyAttachments: true,
  },
  notifications: {
    enabled: true,
    content: 'none',
    onlyInbox: true,
    taskbarBadge: true,
  },
  general: {
    advancedMode: false,
    confirmPermanentDelete: true,
    confirmCloseWithDrafts: true,
    emptyTrashOnExit: false,
    startView: 'unified',
    trayIcon: true,
    closeToTray: false,
    minimizeToTray: false,
    filterAssistant: 'offer',
  },
  keybindings: { ...DEFAULT_KEYBINDINGS },
  window: {
    width: 1360,
    height: 860,
    maximized: false,
  },
};

export const ACCOUNT_COLORS = ['#2dd4bf', '#7c9cff', '#f59e0b', '#f472b6', '#22c55e', '#a78bfa', '#fb7185', '#38bdf8', '#facc15', '#fb923c'];

export const DEFAULT_TAGS: Tag[] = [
  { keyword: '$label1', name: 'Important', color: '#f85149' },
  { keyword: '$label2', name: 'Work', color: '#f59e0b' },
  { keyword: '$label3', name: 'Personal', color: '#3fb950' },
  { keyword: '$label4', name: 'To do', color: '#58a6ff' },
  { keyword: '$label5', name: 'Later', color: '#bc8cff' },
];

export const DEFAULT_FILTER_SETTINGS: FilterSettings = {
  enabled: true,
  spamThreshold: 5,
  spamAction: 'junk',
  learning: true,
  trustContacts: true,
};

export function newAccountInput(): AccountInput {
  return {
    name: '',
    email: '',
    color: ACCOUNT_COLORS[0],
    enabled: true,
    imap: { host: '', port: 993, security: 'tls', username: '' },
    smtp: { host: '', port: 465, security: 'tls', username: '', sameAsImap: true, noAuth: false },
    identities: [],
    defaultIdentityId: '',
    special: {},
    sync: { push: true, intervalMinutes: 10, offlineDays: 30, offlineMaxKb: 2048, subscribedOnly: false },
    saveSent: true,
    deleteMode: 'trash',
  };
}

/* ------------------------------------------------------------------ */
/* Filter vocabulary (shared by the editor and the engine)              */
/* ------------------------------------------------------------------ */

export type FieldKind = 'text' | 'address' | 'number' | 'flag' | 'verdict';

export interface FieldInfo {
  label: string;
  kind: FieldKind;
  group: string;
  hint?: string;
  /** Needs the message text, which is downloaded for the check. */
  needsBody?: boolean;
}

export const FILTER_FIELDS: Record<FilterField, FieldInfo> = {
  from: { label: 'Sender', kind: 'address', group: 'Who' },
  to: { label: 'To', kind: 'address', group: 'Who' },
  cc: { label: 'Cc', kind: 'address', group: 'Who' },
  recipients: { label: 'Any recipient (To, Cc)', kind: 'address', group: 'Who' },
  replyTo: { label: 'Reply-To', kind: 'address', group: 'Who' },
  senderKnown: { label: 'Sender is in my contacts', kind: 'flag', group: 'Who' },
  subject: { label: 'Subject', kind: 'text', group: 'Content' },
  body: { label: 'Message text', kind: 'text', group: 'Content', needsBody: true },
  attachmentCount: { label: 'Number of attachments', kind: 'number', group: 'Content' },
  attachmentName: { label: 'Attachment file name', kind: 'text', group: 'Content', needsBody: true },
  attachmentType: { label: 'Attachment type (MIME)', kind: 'text', group: 'Content', needsBody: true },
  linkCount: { label: 'Number of links', kind: 'number', group: 'Content', needsBody: true },
  remoteImages: { label: 'Number of remote pictures', kind: 'number', group: 'Content', needsBody: true },
  size: { label: 'Size in KB', kind: 'number', group: 'Content' },
  header: { label: 'Header…', kind: 'text', group: 'Technical', hint: 'Any header line by name, e.g. X-Mailer' },
  rawHeaders: { label: 'All headers (as text)', kind: 'text', group: 'Technical' },
  listId: { label: 'Mailing list (List-Id)', kind: 'text', group: 'Technical' },
  priority: { label: 'Priority (1 = highest)', kind: 'number', group: 'Technical' },
  keyword: { label: 'Tag or keyword', kind: 'text', group: 'Technical' },
  ageDays: { label: 'Age in days', kind: 'number', group: 'Technical' },
  serverSpamFlag: { label: 'Server marked it as spam', kind: 'flag', group: 'Spam signals', hint: 'X-Spam-Flag, X-Spam-Status and similar headers of the mail server' },
  serverSpamScore: { label: 'Spam score of the server', kind: 'number', group: 'Spam signals', hint: 'X-Spam-Score, X-Spam-Status, X-Rspamd-Score …' },
  spf: { label: 'SPF result', kind: 'verdict', group: 'Spam signals', hint: 'Was the sending server allowed to send for this domain?' },
  dkim: { label: 'DKIM result', kind: 'verdict', group: 'Spam signals', hint: 'Is the signature of the sending domain valid?' },
  dmarc: { label: 'DMARC result', kind: 'verdict', group: 'Spam signals', hint: 'Does the message pass the policy of the sender domain?' },
  nameSpoof: { label: 'Display name pretends to be another address', kind: 'flag', group: 'Spam signals' },
  replyToDiffers: { label: 'Replies go to a different domain', kind: 'flag', group: 'Spam signals' },
  linkMismatch: { label: 'Link text shows a different website', kind: 'flag', group: 'Spam signals', needsBody: true },
  learned: { label: 'Learning filter: junk probability (%)', kind: 'number', group: 'Spam signals', needsBody: true },
};

export const OPS_BY_KIND: Record<FieldKind, FilterOp[]> = {
  text: ['contains', 'notContains', 'is', 'isNot', 'startsWith', 'endsWith', 'matches', 'notMatches', 'exists', 'notExists'],
  address: ['contains', 'notContains', 'is', 'isNot', 'endsWith', 'matches', 'notMatches', 'inList', 'notInList'],
  number: ['gt', 'lt', 'is'],
  flag: ['isTrue', 'isFalse'],
  verdict: ['is', 'isNot'],
};

export const OP_LABELS: Record<FilterOp, string> = {
  contains: 'contains',
  notContains: 'does not contain',
  is: 'is',
  isNot: 'is not',
  startsWith: 'starts with',
  endsWith: 'ends with',
  matches: 'matches regular expression',
  notMatches: 'does not match regular expression',
  inList: 'is in the list',
  notInList: 'is not in the list',
  gt: 'is greater than',
  lt: 'is less than',
  exists: 'exists',
  notExists: 'does not exist',
  isTrue: 'yes',
  isFalse: 'no',
};

export const VERDICTS = ['pass', 'fail', 'softfail', 'neutral', 'none', 'temperror', 'permerror'];

export function actionLabel(action: FilterAction, tagName?: (keyword: string) => string): string {
  switch (action.type) {
    case 'move':
      return `Move to "${action.folder}"`;
    case 'copy':
      return `Copy to "${action.folder}"`;
    case 'archive':
      return 'Archive';
    case 'markRead':
      return 'Mark as read';
    case 'flag':
      return 'Flag';
    case 'tag':
      return `Tag "${tagName ? tagName(action.keyword) : action.keyword}"`;
    case 'junk':
      return 'Treat as junk';
    case 'notJunk':
      return 'Never treat as junk';
    case 'trash':
      return 'Move to trash';
    case 'delete':
      return 'Delete permanently';
    case 'score':
      return `${action.points >= 0 ? 'Add' : 'Subtract'} ${Math.abs(action.points)} spam point${Math.abs(action.points) === 1 ? '' : 's'}`;
    case 'silent':
      return 'Do not notify';
    case 'stop':
      return 'Stop checking further rules';
  }
}

let seed = 0;
/** Ids for rules that are built in code (deterministic, so tests can refer to them). */
function sid(prefix: string): string {
  return `${prefix}-${(++seed).toString(36)}`;
}

export function condition(field: FilterField, op: FilterOp, value = '', extra: Partial<FilterCondition> = {}): FilterCondition {
  return { kind: 'condition', id: sid('c'), field, op, value, ...extra };
}

export function group(match: FilterGroup['match'], children: FilterNode[]): FilterGroup {
  return { kind: 'group', id: sid('g'), match, children };
}

function builtin(id: string, name: string, notes: string, root: FilterGroup, actions: FilterAction[], enabled = true): FilterRule {
  const now = new Date(0).toISOString();
  return { id, name, enabled, accountIds: [], root, actions, builtin: true, notes, matchCount: 0, createdAt: now, updatedAt: now };
}

/**
 * The rules a new vault starts with. They only hand out spam points; a message becomes junk when
 * its points reach the threshold. Every rule can be changed, switched off or deleted.
 */
export function builtinRules(): FilterRule[] {
  return [
    builtin(
      'builtin-allow-list',
      'Allow list: never junk',
      'Senders on the allow list are never treated as junk, whatever the other rules say.',
      group('all', [condition('from', 'inList', 'list-allow')]),
      [{ type: 'notJunk' }],
    ),
    builtin('builtin-block-list', 'Block list: always junk', 'Senders on the block list go straight to the junk folder.', group('all', [condition('from', 'inList', 'list-block')]), [{ type: 'junk' }, { type: 'stop' }]),
    builtin(
      'builtin-server-flag',
      'The mail server marked it as spam',
      'Uses the verdict of the spam filter on your mail server (X-Spam-Flag, X-Spam-Status, X-Rspamd-Action …).',
      group('all', [condition('serverSpamFlag', 'isTrue')]),
      [{ type: 'score', points: 5 }],
    ),
    builtin(
      'builtin-dmarc',
      'Sender address is forged (DMARC failed)',
      'The domain in the From line says that this message does not come from it.',
      group('all', [condition('dmarc', 'is', 'fail')]),
      [{ type: 'score', points: 4 }],
    ),
    builtin('builtin-spf', 'Sent from a server that is not allowed (SPF failed)', '', group('all', [condition('spf', 'is', 'fail')]), [{ type: 'score', points: 2 }]),
    builtin('builtin-dkim', 'Broken signature (DKIM failed)', '', group('all', [condition('dkim', 'is', 'fail')]), [{ type: 'score', points: 1.5 }]),
    builtin(
      'builtin-name-spoof',
      'Display name pretends to be another address',
      'Example: "service@paypal.com" <someone@elsewhere.example>.',
      group('all', [condition('nameSpoof', 'isTrue')]),
      [{ type: 'score', points: 3 }],
    ),
    builtin(
      'builtin-link-mismatch',
      'A link shows one website but leads to another',
      'Typical for phishing: the text says "https://my-bank.example" while the link goes somewhere else.',
      group('all', [condition('linkMismatch', 'isTrue'), condition('senderKnown', 'isFalse')]),
      [{ type: 'score', points: 2.5 }],
    ),
    builtin(
      'builtin-reply-to',
      'Unknown sender whose replies go to a different domain',
      '',
      group('all', [condition('replyToDiffers', 'isTrue'), condition('senderKnown', 'isFalse')]),
      [{ type: 'score', points: 1.5 }],
    ),
    builtin(
      'builtin-risky-attachment',
      'Unknown sender with a program or script attached',
      'File types that can run code when opened.',
      group('all', [condition('attachmentName', 'matches', RISKY_EXTENSION_PATTERN), condition('senderKnown', 'isFalse')]),
      [{ type: 'score', points: 4 }],
    ),
    builtin(
      'builtin-learned',
      'The learning filter is confident that it is junk',
      'Applies once the learning filter has seen enough of your junk and of your good mail.',
      group('all', [condition('learned', 'gt', '92')]),
      [{ type: 'score', points: 4 }],
    ),
    builtin(
      'builtin-learned-ham',
      'The learning filter is confident that it is good mail',
      '',
      group('all', [condition('learned', 'lt', '8'), condition('learned', 'gt', '-1')]),
      [{ type: 'score', points: -2 }],
    ),
  ];
}

/** Extensions that Windows runs, or that carry macros or disk images. */
export const RISKY_EXTENSIONS = [
  'exe', 'scr', 'com', 'pif', 'bat', 'cmd', 'ps1', 'psm1', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh', 'hta', 'msi', 'msp', 'msix', 'appx', 'jar', 'lnk', 'url', 'reg', 'cpl', 'dll', 'sys', 'iso', 'img', 'vhd', 'vhdx',
  'docm', 'dotm', 'xlsm', 'xltm', 'xlam', 'pptm', 'potm', 'ppam', 'one', 'chm', 'scf', 'application', 'gadget', 'inf', 'settingcontent-ms', 'library-ms', 'search-ms', 'html', 'htm', 'svg', 'xhtml', 'shtml',
];

export const RISKY_EXTENSION_PATTERN = `\\.(${RISKY_EXTENSIONS.filter((e) => !['html', 'htm', 'svg', 'xhtml', 'shtml'].includes(e)).join('|')})$`;

export function isRiskyFile(filename: string): boolean {
  const dot = filename.lastIndexOf('.');
  return dot >= 0 && RISKY_EXTENSIONS.includes(filename.slice(dot + 1).toLowerCase().trim());
}
