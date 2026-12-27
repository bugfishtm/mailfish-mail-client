/*
 * Mailfish – shared data model and IPC contract.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */

/* ------------------------------------------------------------------ */
/* Vault data model (stored only inside the encrypted vault)           */
/* ------------------------------------------------------------------ */

/** undefined keeps the stored secret, null or '' removes it, a string replaces it. */
export type SecretInput = string | null | undefined;

/** tls = encrypted from the first byte, starttls = upgraded before login, none = unencrypted (advanced mode only). */
export type ConnectionSecurity = 'tls' | 'starttls' | 'none';

export interface ServerEndpoint {
  host: string;
  port: number;
  security: ConnectionSecurity;
  username: string;
  password?: string;
}

export interface SmtpEndpoint extends ServerEndpoint {
  /** Log in with the user name and password of the IMAP server. */
  sameAsImap: boolean;
  /** Send without logging in (local relays and test servers; advanced mode only). */
  noAuth: boolean;
}

export interface Identity {
  id: string;
  /** The name recipients see. */
  name: string;
  email: string;
  replyTo: string;
  organization: string;
  signatureId: string | null;
  /** Addresses that always receive a blind copy of what this identity sends. */
  autoBcc: string;
}

export type SpecialRole = 'inbox' | 'sent' | 'drafts' | 'trash' | 'junk' | 'archive';

export interface AccountSync {
  /** Push new mail with IMAP IDLE while the server supports it. */
  push: boolean;
  /** Minutes between checks of the folders that are not pushed; 0 checks only on demand. */
  intervalMinutes: number;
  /** Message bodies of the last N days are downloaded for offline reading; 0 downloads on demand, -1 everything. */
  offlineDays: number;
  /** Bodies above this size are only downloaded when the message is opened. */
  offlineMaxKb: number;
  /** Show only folders that are subscribed on the server. */
  subscribedOnly: boolean;
}

export interface Account {
  id: string;
  /** Label in the sidebar, e.g. "Work". */
  name: string;
  email: string;
  color: string;
  enabled: boolean;
  imap: ServerEndpoint;
  smtp: SmtpEndpoint;
  identities: Identity[];
  defaultIdentityId: string;
  /** Folder paths chosen by hand; a missing role is detected from the server (SPECIAL-USE) or by name. */
  special: Partial<Record<Exclude<SpecialRole, 'inbox'>, string>>;
  sync: AccountSync;
  /** Keep a copy of sent messages in the Sent folder. */
  saveSent: boolean;
  /** What "delete" does: move to the trash folder, or remove at once. */
  deleteMode: 'trash' | 'permanent';
  position: number;
  createdAt: string;
  updatedAt: string;
}

export interface Signature {
  id: string;
  name: string;
  /** Sanitised HTML. */
  html: string;
}

/** A reusable piece of text ("text snippet"). */
export interface Snippet {
  id: string;
  name: string;
  /** Typed in the editor to insert the snippet, e.g. ";thanks". Optional. */
  shortcut: string;
  /** When set, inserting the snippet into an empty subject line fills it in. */
  subject: string;
  /** Sanitised HTML; may contain placeholders such as {{first_name}}. */
  html: string;
  category: string;
}

/** A certificate the user decided to trust although it does not validate. */
export interface CertPin {
  id: string;
  host: string;
  port: number;
  /** SHA-256 fingerprint, colon separated upper-case hex. */
  fingerprint256: string;
  subject: string;
  issuer: string;
  validTo: string;
  /** The validation error that was accepted. */
  reason: string;
  addedAt: string;
}

/** Per-sender decision about remote pictures. */
export interface ImageRule {
  /** An address ("a@b.org") or a domain ("@b.org"). */
  sender: string;
  allow: boolean;
}

export interface AddressList {
  id: string;
  name: string;
  kind: 'block' | 'allow' | 'custom';
  /** Addresses, "@domain" entries and wildcards ("*@*.example.org"). */
  entries: string[];
}

export interface Tag {
  /** The IMAP keyword stored on the server, e.g. "$label1" or "Project". */
  keyword: string;
  name: string;
  color: string;
}

export interface SavedSearch {
  id: string;
  name: string;
  query: string;
  scope: SearchScope;
}

/* ---- filters ---- */

export type FilterField =
  | 'from'
  | 'to'
  | 'cc'
  | 'recipients'
  | 'replyTo'
  | 'subject'
  | 'body'
  | 'header'
  | 'rawHeaders'
  | 'size'
  | 'ageDays'
  | 'attachmentCount'
  | 'attachmentName'
  | 'attachmentType'
  | 'listId'
  | 'serverSpamScore'
  | 'serverSpamFlag'
  | 'spf'
  | 'dkim'
  | 'dmarc'
  | 'senderKnown'
  | 'nameSpoof'
  | 'replyToDiffers'
  | 'linkCount'
  | 'linkMismatch'
  | 'remoteImages'
  | 'learned'
  | 'keyword'
  | 'priority';

export type FilterOp = 'contains' | 'notContains' | 'is' | 'isNot' | 'startsWith' | 'endsWith' | 'matches' | 'notMatches' | 'inList' | 'notInList' | 'gt' | 'lt' | 'exists' | 'notExists' | 'isTrue' | 'isFalse';

export interface FilterCondition {
  kind: 'condition';
  id: string;
  field: FilterField;
  /** Header name for the field "header". */
  header?: string;
  op: FilterOp;
  /** Text, number, regular expression or the id of an address list. */
  value: string;
  caseSensitive?: boolean;
}

export interface FilterGroup {
  kind: 'group';
  id: string;
  /** all = every condition, any = at least one, none = not a single one. */
  match: 'all' | 'any' | 'none';
  children: FilterNode[];
}

export type FilterNode = FilterCondition | FilterGroup;

export type FilterAction =
  | { type: 'move'; folder: string }
  | { type: 'copy'; folder: string }
  | { type: 'archive' }
  | { type: 'markRead' }
  | { type: 'flag' }
  | { type: 'tag'; keyword: string }
  | { type: 'junk' }
  | { type: 'notJunk' }
  | { type: 'trash' }
  | { type: 'delete' }
  | { type: 'score'; points: number }
  | { type: 'silent' }
  | { type: 'stop' };

export interface FilterRule {
  id: string;
  name: string;
  enabled: boolean;
  /** Empty = every account. */
  accountIds: string[];
  root: FilterGroup;
  actions: FilterAction[];
  /** Built-in recommendation that came with Mailfish (can be edited or removed like any other). */
  builtin?: boolean;
  notes: string;
  matchCount: number;
  lastMatchedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface FilterSettings {
  /** Run the rules on new mail. */
  enabled: boolean;
  /** A message whose spam points reach this value is treated as junk. */
  spamThreshold: number;
  spamAction: 'junk' | 'tag' | 'none';
  /** The learning filter that is trained by "mark as junk / not junk". */
  learning: boolean;
  /** Senders from the address books are never treated as junk. */
  trustContacts: boolean;
}

/* ---- contacts ---- */

export interface AddressBook {
  id: string;
  name: string;
  color: string;
  kind: 'local' | 'carddav';
  /** CardDAV collection URL. */
  url: string;
  username: string;
  password?: string;
  /** Offer the addresses of this book when typing recipients. */
  autocomplete: boolean;
  /** Addresses you write to are collected here automatically. */
  collected?: boolean;
  readOnly: boolean;
  syncToken: string;
  ctag: string;
  lastSyncAt?: string;
  lastSyncError?: string;
  /** Minutes between automatic synchronisations; 0 = only by hand. */
  syncMinutes: number;
  createdAt: string;
}

export interface VaultData {
  version: 1;
  /** Random 256-bit key (base64) that encrypts the message cache and the contacts. */
  storeKey: string;
  accounts: Account[];
  signatures: Signature[];
  snippets: Snippet[];
  filters: FilterRule[];
  filterSettings: FilterSettings;
  lists: AddressList[];
  tags: Tag[];
  certPins: CertPin[];
  imageRules: ImageRule[];
  savedSearches: SavedSearch[];
  addressBooks: AddressBook[];
}

/* ---- what the user interface gets to see: everything except the secrets ---- */

export interface PublicEndpoint extends Omit<ServerEndpoint, 'password'> {
  hasPassword: boolean;
}

export interface PublicSmtpEndpoint extends Omit<SmtpEndpoint, 'password'> {
  hasPassword: boolean;
}

export interface PublicAccount extends Omit<Account, 'imap' | 'smtp'> {
  imap: PublicEndpoint;
  smtp: PublicSmtpEndpoint;
}

export interface PublicAddressBook extends Omit<AddressBook, 'password'> {
  hasPassword: boolean;
  contactCount: number;
}

export interface PublicVaultData {
  accounts: PublicAccount[];
  signatures: Signature[];
  snippets: Snippet[];
  filters: FilterRule[];
  filterSettings: FilterSettings;
  lists: AddressList[];
  tags: Tag[];
  certPins: CertPin[];
  imageRules: ImageRule[];
  savedSearches: SavedSearch[];
  addressBooks: PublicAddressBook[];
}

export interface AccountInput extends Omit<Account, 'id' | 'imap' | 'smtp' | 'createdAt' | 'updatedAt' | 'position'> {
  id?: string;
  imap: Omit<ServerEndpoint, 'password'> & { password?: SecretInput };
  smtp: Omit<SmtpEndpoint, 'password'> & { password?: SecretInput };
}

export interface AddressBookInput {
  id?: string;
  name: string;
  color: string;
  kind: 'local' | 'carddav';
  url: string;
  username: string;
  password?: SecretInput;
  autocomplete: boolean;
  readOnly: boolean;
  syncMinutes: number;
}

/* ------------------------------------------------------------------ */
/* Mail                                                                 */
/* ------------------------------------------------------------------ */

export interface MailAddress {
  name: string;
  address: string;
}

export interface MessageRef {
  accountId: string;
  folder: string;
  uid: number;
}

export type AuthVerdict = 'pass' | 'fail' | 'softfail' | 'neutral' | 'none' | 'temperror' | 'permerror' | 'policy' | '';

export interface AuthResults {
  spf: AuthVerdict;
  dkim: AuthVerdict;
  dmarc: AuthVerdict;
  /** The server that made the statement (authserv-id). */
  server: string;
}

/** One cached message as the index keeps it. */
export interface MessageMeta {
  uid: number;
  messageId: string;
  inReplyTo: string;
  references: string[];
  subject: string;
  from: MailAddress[];
  to: MailAddress[];
  cc: MailAddress[];
  bcc: MailAddress[];
  replyTo: MailAddress[];
  /** Date header, milliseconds since the epoch. */
  date: number;
  /** When the server received it (INTERNALDATE). */
  received: number;
  size: number;
  flags: string[];
  attachments: number;
  preview: string;
  listId: string;
  /** Points given by the filter rules; undefined until the rules have looked at the message. */
  spamScore?: number;
  spamReasons?: string[];
  auth?: AuthResults;
  /** 1 = highest … 5 = lowest, 0 = not set. */
  priority: number;
  /** The complete source is in the local cache. */
  cached: boolean;
  /** The sender asked for a read receipt. */
  receipt?: boolean;
  /** The message offers a List-Unsubscribe address. */
  unsubscribe?: boolean;
  /** What the spam filter of the mail server said. */
  serverSpam?: { flag: boolean; score: number | null };
}

/* ---- importing a Thunderbird profile ---- */

export interface ThunderbirdProfile {
  dir: string;
  name: string;
  isDefault: boolean;
  changedAt: number;
}

export interface ThunderbirdPreview {
  dir: string;
  accounts: { key: string; name: string; email: string; server: string; identities: number; signatures: number; state: 'new' | 'exists' | 'unsupported'; notes: string[] }[];
  books: { key: string; name: string; kind: 'local' | 'collected' | 'carddav' | 'unsupported'; contacts: number; lists: number; note: string }[];
  tags: Tag[];
  /** `partly`: something of the filter has no equivalent, so it arrives switched off. */
  rules: { key: string; account: string; name: string; state: 'ready' | 'partly' | 'unsupported'; enabled: boolean; note: string }[];
  notes: string[];
}

export interface ThunderbirdChoice {
  accounts: string[];
  books: string[];
  rules: string[];
  tags: boolean;
  /** Switch the accounts on at once; Mailfish then asks for the password of each. */
  connect: boolean;
}

export interface ThunderbirdResult {
  accounts: number;
  signatures: number;
  books: number;
  contacts: number;
  /** Contacts that were there already. */
  known: number;
  tags: number;
  rules: number;
  notes: string[];
}

/** The test message of the protection page, after it went through the sandbox. */
export interface ProtectionDemo {
  url: string;
  token: string;
  /** What was sent, and what the sanitiser made of it. */
  source: string;
  shown: string;
  removed: MessageView['removed'];
  remoteImages: number;
  trackersBlocked: number;
  links: LinkInfo[];
}

/** What the filter assistant goes by. */
export interface MessageFacts {
  accountId: string;
  folder: string;
  role: SpecialRole | null;
  from: string;
  name: string;
  /** All recipients (To and Cc). */
  to: string[];
  subject: string;
  listId: string;
}

/** A line of the message list. */
export interface MessageRow {
  /** accountId \x1f folder \x1f uid */
  id: string;
  ref: MessageRef;
  subject: string;
  /** Sender – or the recipients in Sent and Drafts. */
  who: string;
  whoAddress: string;
  date: number;
  size: number;
  preview: string;
  seen: boolean;
  flagged: boolean;
  answered: boolean;
  forwarded: boolean;
  draft: boolean;
  junk: boolean;
  attachments: number;
  keywords: string[];
  /** Number of messages of the conversation (1 without threading). */
  threadSize: number;
  threadUnread: number;
  threadId: string;
  /** Ids of all messages of the conversation in this view, newest first. */
  threadIds?: string[];
  spamScore?: number;
  priority: number;
  /** The sender is in one of the address books. */
  known: boolean;
  role: SpecialRole | null;
}

export type SearchScope = 'folder' | 'account' | 'all';

export type ViewKind =
  | { kind: 'folder'; accountId: string; folder: string }
  /** All folders with the same role across every account. */
  | { kind: 'unified'; role: 'inbox' | 'unread' | 'flagged' | 'drafts' | 'sent' | 'junk' | 'trash' | 'archive' }
  | { kind: 'tag'; keyword: string };

export type UnifiedRow = Extract<ViewKind, { kind: 'unified' }>['role'];

export type SortKey = 'date' | 'from' | 'subject' | 'size';

/** What the interface remembers between sessions. It lives in the encrypted store, because folder names can be telling. */
export interface UiState {
  /** The folder that was shown last. */
  lastView: ViewKind | null;
  /** Folded entries of the folder list: account ids, "accountId|folder" and the names of the groups. */
  collapsed: string[];
  /** Folders the user arranged, by account: their paths in the order they are shown. */
  folderOrder: Record<string, string[]>;
}

export interface ListRequest {
  view: ViewKind;
  /** Search expression, see shared/query.ts. */
  query: string;
  scope: SearchScope;
  sort: SortKey;
  ascending: boolean;
  conversations: boolean;
  offset: number;
  limit: number;
}

export interface ListResult {
  /** Changes whenever the result set does; lets the list drop stale pages. */
  version: number;
  total: number;
  unread: number;
  rows: MessageRow[];
  offset: number;
  /** Parts of the query that could not be understood. */
  queryErrors: string[];
}

export interface FolderInfo {
  accountId: string;
  path: string;
  name: string;
  delimiter: string;
  parent: string;
  role: SpecialRole | null;
  flags: string[];
  subscribed: boolean;
  /** \Noselect: a container that holds no messages itself. */
  selectable: boolean;
  total: number;
  unread: number;
  /** Messages whose headers are in the local cache. */
  cached: number;
  lastSyncAt?: number;
}

export type AccountConnectionState = 'offline' | 'connecting' | 'syncing' | 'online' | 'error' | 'needs-password' | 'needs-trust';

export interface TlsDetails {
  protocol: string;
  cipher: string;
  authorized: boolean;
  /** Set when the certificate is accepted because the user pinned it. */
  pinned: boolean;
  error: string;
  subject: string;
  issuer: string;
  validFrom: string;
  validTo: string;
  fingerprint256: string;
  altNames: string;
}

export interface AccountStatus {
  accountId: string;
  state: AccountConnectionState;
  /** Human readable detail, e.g. the error or "Synchronising Archive (1200 of 5300)". */
  detail: string;
  /** 0–1 while a long synchronisation runs. */
  progress: number | null;
  capabilities: string[];
  tls: TlsDetails | null;
  serverId: Record<string, string> | null;
  lastSyncAt: number | null;
  quota: { usedKb: number; limitKb: number } | null;
}

export interface AttachmentInfo {
  /** Index inside the parsed message. */
  id: number;
  filename: string;
  mimeType: string;
  size: number;
  /** Shown inside the text (Content-ID referenced by the HTML). */
  inline: boolean;
  contentId: string;
  /** The file type can run code when opened. */
  risky: boolean;
}

export interface LinkInfo {
  url: string;
  text: string;
  /** The visible text looks like a different web address than the real target. */
  mismatch: boolean;
}

export type BodyMode = 'html' | 'text' | 'source';

export interface OpenOptions {
  mode?: BodyMode;
  /** Load remote pictures for this view regardless of the policy. */
  loadImages?: boolean;
  /** Colours of the application theme, used for plain text and the dark reader. */
  theme: { dark: boolean; bg: string; text: string; muted: string; accent: string; border: string };
  darkReader: boolean;
  textSize: number;
  collapseQuotes: boolean;
  /** Plain text in a fixed-width font (for tables and drawings made of characters). */
  monospace?: boolean;
}

/** Everything the reading pane needs. The HTML itself never reaches the interface: it is served to the sandboxed frame. */
export interface MessageView {
  ref: MessageRef;
  id: string;
  meta: MessageMeta;
  /** Address of the sandboxed document, e.g. mailfish-view://<token>/ */
  url: string;
  token: string;
  mode: BodyMode;
  hasHtml: boolean;
  hasText: boolean;
  attachments: AttachmentInfo[];
  /** Remote pictures found in the message and whether they were loaded. */
  remoteImages: number;
  imagesLoaded: boolean;
  trackersBlocked: number;
  /** Elements the sanitiser removed (scripts, forms, embedded frames …). */
  removed: { scripts: number; forms: number; embeds: number; styles: number };
  links: LinkInfo[];
  listUnsubscribe: { url: string; mailto: string; oneClick: boolean } | null;
  /** The sender is in the address books. */
  senderKnown: boolean;
  /** Display name contains an address that differs from the real one. */
  nameSpoof: boolean;
  receiptTo: string;
  role: SpecialRole | null;
  folderName: string;
  accountName: string;
}

export interface HeaderLine {
  name: string;
  value: string;
}

export interface MimeNode {
  part: string;
  type: string;
  size: number;
  encoding: string;
  disposition: string;
  filename: string;
  charset: string;
  children: MimeNode[];
}

export interface ReceivedHop {
  from: string;
  by: string;
  with: string;
  /** Milliseconds since the epoch, 0 when the hop has no readable date. */
  time: number;
  /** Seconds this hop took, relative to the previous one. */
  delay: number;
  tls: boolean;
  raw: string;
}

/** The developer view of a message. */
export interface MessageAnalysis {
  headers: HeaderLine[];
  structure: MimeNode | null;
  hops: ReceivedHop[];
  auth: { method: string; result: string; detail: string }[];
  source: string;
  sourceTruncated: boolean;
  size: number;
  filterTrace: FilterTrace | null;
}

/* ---- composing ---- */

/** edit = continue a draft; editAsNew = use any message as the starting point of a new one. */
export type ComposeMode = 'new' | 'reply' | 'replyAll' | 'forward' | 'forwardAttachment' | 'edit' | 'editAsNew';

export interface ComposeAttachment {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  /** Inline picture referenced by the HTML through cid:<contentId>. */
  inline: boolean;
  contentId: string;
}

export interface ComposeDraft {
  id: string;
  accountId: string;
  identityId: string;
  to: MailAddress[];
  cc: MailAddress[];
  bcc: MailAddress[];
  replyTo: MailAddress[];
  subject: string;
  format: 'html' | 'plain';
  html: string;
  text: string;
  attachments: ComposeAttachment[];
  /** The message this one answers or forwards. */
  related: { ref: MessageRef; mode: 'reply' | 'forward' } | null;
  inReplyTo: string;
  references: string[];
  /** The draft that is replaced on the server when this one is saved or sent. */
  draftRef: MessageRef | null;
  requestReceipt: boolean;
  priority: 'high' | 'normal' | 'low';
  /** Extra header lines (advanced mode). */
  extraHeaders: HeaderLine[];
}

export interface OutboxItem {
  id: string;
  accountId: string;
  subject: string;
  to: string;
  state: 'waiting' | 'sending' | 'failed' | 'sent';
  /** When the message leaves (undo-send window), milliseconds since the epoch. */
  sendAt: number;
  error: string;
  size: number;
}

/* ---- account set-up ---- */

export interface DiscoveredConfig {
  source: 'srv' | 'autoconfig' | 'ispdb' | 'mx' | 'guess';
  detail: string;
  imap: { host: string; port: number; security: ConnectionSecurity; username: string } | null;
  smtp: { host: string; port: number; security: ConnectionSecurity; username: string } | null;
}

export interface EndpointTest {
  ok: boolean;
  error: string;
  /** A certificate problem the user may decide to accept. */
  certificate: TlsDetails | null;
  needsTrust: boolean;
  capabilities: string[];
  greeting: string;
  tls: TlsDetails | null;
  millis: number;
}

/* ---- filters at work ---- */

export interface FilterTraceCondition {
  id: string;
  label: string;
  matched: boolean;
  /** What the condition looked at. */
  actual: string;
}

export interface FilterTraceRule {
  ruleId: string;
  name: string;
  matched: boolean;
  conditions: FilterTraceCondition[];
  actions: string[];
}

export interface FilterTrace {
  rules: FilterTraceRule[];
  score: number;
  threshold: number;
  junk: boolean;
  /** Probability from the learning filter, -1 when it has not learned enough. */
  learned: number;
  outcome: string[];
}

export interface FilterRunResult {
  examined: number;
  matched: number;
  moved: number;
  junk: number;
  errors: string[];
}

export interface LearningStats {
  spamMessages: number;
  hamMessages: number;
  tokens: number;
  ready: boolean;
}

/* ---- contacts ---- */

export interface ContactValue {
  value: string;
  /** home, work, cell, other or a free label. */
  type: string;
  pref: boolean;
}

export interface ContactPostal {
  type: string;
  street: string;
  city: string;
  region: string;
  postalCode: string;
  country: string;
}

export interface Contact {
  id: string;
  bookId: string;
  uid: string;
  fullName: string;
  prefix: string;
  firstName: string;
  middleName: string;
  lastName: string;
  suffix: string;
  nickname: string;
  organization: string;
  department: string;
  title: string;
  emails: ContactValue[];
  phones: ContactValue[];
  addresses: ContactPostal[];
  urls: ContactValue[];
  birthday: string;
  anniversary: string;
  notes: string;
  /** Groups. Nextcloud stores them as vCard categories. */
  categories: string[];
  hasPhoto: boolean;
  favorite: boolean;
  /** How often and when the contact was last written to (local only, for suggestions). */
  usageCount: number;
  lastUsedAt: number;
  updatedAt: string;
  /** Waiting to be sent to the server. */
  pending: 'create' | 'update' | 'delete' | null;
}

export type ContactInput = Omit<Contact, 'id' | 'uid' | 'hasPhoto' | 'usageCount' | 'lastUsedAt' | 'updatedAt' | 'pending'> & {
  id?: string;
  /** undefined keeps the photo, null removes it, a path sets the picture chosen in a file dialog. */
  photoPath?: string | null;
};

export interface ContactSuggestion {
  name: string;
  address: string;
  contactId: string | null;
  /** A group: inserting it adds every member. */
  members?: MailAddress[];
  source: 'contact' | 'group' | 'recent';
}

export interface DiscoveredBook {
  url: string;
  name: string;
  readOnly: boolean;
  description: string;
}

export interface SyncReport {
  bookId: string;
  added: number;
  updated: number;
  removed: number;
  uploaded: number;
  conflicts: number;
  error: string;
}

/* ---- developer tools ---- */

export interface TraceEntry {
  id: number;
  time: number;
  accountId: string;
  /** e.g. "imap main", "imap idle", "smtp", "carddav", "console". */
  channel: string;
  /** c = sent by Mailfish, s = sent by the server, i = note. */
  dir: 'c' | 's' | 'i';
  text: string;
}

export interface ConsoleTarget {
  /** Use the saved settings and credentials of this account … */
  accountId?: string;
  /** … or connect to any server. */
  host?: string;
  port?: number;
  security?: ConnectionSecurity;
  protocol: 'imap' | 'smtp';
  /** Log in automatically with the account's credentials after connecting. */
  login: boolean;
}

export interface CapabilityInfo {
  name: string;
  /** Present before / after login. */
  preAuth: boolean;
  postAuth: boolean;
  rfc: string;
  description: string;
  /** What Mailfish does with it. */
  use: string;
}

export interface DnsRecordSet {
  name: string;
  type: string;
  values: string[];
  error: string;
  verdict: 'good' | 'warn' | 'bad' | 'info';
  note: string;
}

export interface ServerReport {
  accountId: string;
  generatedAt: string;
  imap: {
    host: string;
    port: number;
    security: ConnectionSecurity;
    greeting: string;
    tls: TlsDetails | null;
    timings: { connect: number; tls: number; login: number; list: number; select: number };
    capabilities: CapabilityInfo[];
    unknownCapabilities: string[];
    serverId: Record<string, string> | null;
    namespaces: { kind: string; prefix: string; delimiter: string }[];
    quota: { usedKb: number; limitKb: number } | null;
    folders: number;
    authMechanisms: string[];
    error: string;
  };
  smtp: {
    host: string;
    port: number;
    security: ConnectionSecurity;
    greeting: string;
    tls: TlsDetails | null;
    timings: { connect: number; tls: number; login: number };
    extensions: { name: string; value: string; description: string }[];
    maxSizeKb: number;
    authMechanisms: string[];
    error: string;
  };
  dns: DnsRecordSet[];
  findings: { level: 'good' | 'warn' | 'bad' | 'info'; text: string }[];
}

/* ------------------------------------------------------------------ */
/* Settings (plain JSON, contains no secrets)                           */
/* ------------------------------------------------------------------ */

export interface AppTheme {
  id: string;
  name: string;
  dark: boolean;
  colors: {
    bg: string;
    bgElevated: string;
    bgSunken: string;
    border: string;
    text: string;
    textMuted: string;
    accent: string;
  };
}

export type KdfProfile = 'standard' | 'strong' | 'maximum';

export interface Settings {
  appearance: {
    themeId: string;
    /** Overrides the theme accent when set. */
    accent: string;
    uiScale: number;
    uiFont: string;
    density: 'compact' | 'comfortable';
    sidebarWidth: number;
    listWidth: number;
    listHeight: number;
    customThemes: AppTheme[];
    animations: boolean;
  };
  layout: {
    /** Where an opened message appears. */
    readingPane: 'right' | 'bottom' | 'off';
    conversations: boolean;
    avatars: boolean;
    /** Lines of message text under the subject. */
    previewLines: number;
    groupByDate: boolean;
    unifiedFolders: boolean;
    /** Which of the combined entries are shown. */
    unifiedRows: UnifiedRow[];
    showTags: boolean;
    showSavedSearches: boolean;
    folderCounts: 'unread' | 'total' | 'none';
    /** The numbers next to the name of an account. */
    accountCounts: 'read' | 'total' | 'unread' | 'none';
    sort: SortKey;
    sortAscending: boolean;
    /** Show spam points, sizes and UIDs in the list (advanced mode). */
    technicalColumns: boolean;
  };
  reading: {
    /** Seconds until an opened message counts as read; 0 = at once, -1 = never automatically. */
    markReadSeconds: number;
    /** Render light e-mails with dark colours when the application theme is dark. */
    darkReader: boolean;
    textSize: number;
    preferPlainText: boolean;
    /** Show plain text in a fixed-width font. */
    monospacePlainText: boolean;
    collapseQuotes: boolean;
    /** What happens after deleting or moving the open message. */
    afterDelete: 'next' | 'previous' | 'none';
    relativeDates: boolean;
  };
  compose: {
    format: 'html' | 'plain';
    fontFamily: string;
    fontSize: number;
    /** Where the cursor starts in a reply. */
    replyPosition: 'above' | 'below';
    quoteOriginal: boolean;
    forwardMode: 'inline' | 'attachment';
    /** Seconds a sent message waits in the outbox so that sending can be undone; 0 sends at once. */
    undoSendSeconds: number;
    autosaveSeconds: number;
    warnEmptySubject: boolean;
    warnMissingAttachment: boolean;
    spellcheck: boolean;
    collectAddresses: boolean;
    snippetTrigger: boolean;
  };
  privacy: {
    /** never = always blocked, ask = blocked until you allow them, always = loaded through the privacy proxy. */
    remoteImages: 'never' | 'ask' | 'always';
    blockTrackers: boolean;
    /** Answer requests for read receipts. */
    readReceipts: 'never' | 'ask';
    /** Ask before a link is opened in the browser. */
    confirmLinks: 'always' | 'mismatch' | 'never';
    /** Remove tracking parameters (utm_…, fbclid …) from links before they are opened. */
    cleanLinks: boolean;
    /** Write the Date header in UTC so that it does not reveal your time zone. */
    utcDates: boolean;
    /** Tell the IMAP server which client connects (ID command). */
    identifyClient: boolean;
    /** Add a User-Agent header to sent mail. */
    userAgentHeader: boolean;
  };
  security: {
    /** 0 disables the idle auto-lock. */
    autoLockMinutes: number;
    lockOnMinimize: boolean;
    lockOnSystemLock: boolean;
    /** Seconds until a copied secret is removed from the clipboard; 0 disables. */
    clipboardClearSeconds: number;
    revealRequiresPassword: boolean;
    blockScreenCapture: boolean;
    kdfProfile: KdfProfile;
    minTls: 'TLSv1.2' | 'TLSv1.3';
    /** Also trust the certificate authorities installed in Windows. */
    systemCertificates: boolean;
    warnRiskyAttachments: boolean;
  };
  notifications: {
    enabled: boolean;
    /** none = "New mail", sender = who wrote, full = sender and subject. */
    content: 'none' | 'sender' | 'full';
    onlyInbox: boolean;
    taskbarBadge: boolean;
  };
  general: {
    /** Developer tools, protocol log, raw consoles and unencrypted test connections. */
    advancedMode: boolean;
    confirmPermanentDelete: boolean;
    confirmCloseWithDrafts: boolean;
    emptyTrashOnExit: boolean;
    startView: 'unified' | 'last';
    /** An icon in the notification area of the taskbar. */
    trayIcon: boolean;
    /** Closing or minimising the window leaves the program running in the notification area. Both need the icon. */
    closeToTray: boolean;
    minimizeToTray: boolean;
    /** After a message was moved by hand: open the filter assistant, offer it in a small note, or neither. */
    filterAssistant: 'open' | 'offer' | 'off';
  };
  keybindings: Record<string, string>;
  window: {
    width: number;
    height: number;
    x?: number;
    y?: number;
    maximized: boolean;
  };
}

/** Deep-partial used for settings patches. */
export type DeepPartial<T> = T extends (infer U)[] ? U[] : T extends object ? { [K in keyof T]?: DeepPartial<T[K]> } : T;

/* ------------------------------------------------------------------ */
/* Runtime information                                                  */
/* ------------------------------------------------------------------ */

export interface AppInfo {
  name: string;
  version: string;
  electron: string;
  chrome: string;
  node: string;
  platform: string;
  arch: string;
  packaged: boolean;
  /** The regional format chosen in Windows (for example "de-DE"), used for dates. */
  locale: string;
}

export interface StorageLocation {
  dataDir: string;
  defaultDir: string;
  /** How the location was chosen. */
  source: 'default' | 'custom' | 'portable' | 'forced';
  vaultFile: string;
  settingsFile: string;
  vaultExists: boolean;
  /** False when the folder cannot be reached, e.g. a removable drive that is not plugged in. */
  available: boolean;
}

export interface DirectoryProbe {
  dir: string;
  exists: boolean;
  writable: boolean;
  vaultExists: boolean;
  settingsExists: boolean;
  error?: string;
}

export interface VaultStatus {
  exists: boolean;
  unlocked: boolean;
  file: string;
  kdf?: { algorithm: string; memoryKiB: number; iterations: number; parallelism: number };
  cipher?: string;
  updatedAt?: string;
}

export interface CacheStats {
  files: number;
  bytes: number;
  messages: number;
  bodies: number;
  folders: number;
}

/* ---- questions the main process asks the user ---- */

export type PromptRequest =
  | { kind: 'certificate'; host: string; port: number; service: string; error: string; details: TlsDetails; known: CertPin | null }
  | { kind: 'password'; accountId: string; accountName: string; service: 'imap' | 'smtp'; username: string; host: string; error: string };

export type PromptResponse =
  | { kind: 'certificate'; decision: 'trust' | 'once' | 'reject' }
  | { kind: 'password'; password: string; save: boolean }
  | null;

/* ---- file dialogs ---- */

export interface OpenDialogOptions {
  title?: string;
  defaultPath?: string;
  directory?: boolean;
  multiple?: boolean;
  filters?: { name: string; extensions: string[] }[];
}

export interface SaveDialogOptions {
  title?: string;
  defaultPath?: string;
  filters?: { name: string; extensions: string[] }[];
}

/* ------------------------------------------------------------------ */
/* IPC contract                                                         */
/* ------------------------------------------------------------------ */

/** Request/response methods (renderer → main). */
export interface RpcMethods {
  'app.info': () => AppInfo;
  'app.openExternal': (url: string) => void;
  'app.relaunch': () => void;
  'app.quit': () => void;
  'app.thirdPartyNotices': () => string;
  'app.licenseText': () => string;
  'app.setTitleBar': (colors: { color: string; symbolColor: string }) => void;
  'app.setBadge': (count: number) => void;
  /** Replaces the misspelled word under the last right click (editor only). */
  'app.replaceMisspelling': (word: string) => void;
  'app.addToDictionary': (word: string) => void;

  'storage.location': () => StorageLocation;
  'storage.probe': (dir: string) => DirectoryProbe;
  /** move = copy the current data there, use = adopt what is there, fresh = start empty. Relaunches. */
  'storage.setLocation': (dir: string, mode: 'move' | 'use' | 'fresh', removeOld: boolean) => void;
  'storage.resetLocation': () => void;
  'storage.cacheStats': () => CacheStats;
  /** Deletes the local copies of messages (not the messages on the server). */
  'storage.clearCache': (accountId: string | null) => void;
  /** Throws the cache away and encrypts the new one with a fresh key. */
  'storage.rotateCacheKey': () => void;

  'settings.get': () => Settings;
  'settings.update': (patch: DeepPartial<Settings>) => Settings;
  'settings.reset': () => Settings;

  'vault.status': () => VaultStatus;
  'vault.create': (password: string, profile: KdfProfile) => void;
  'vault.unlock': (password: string) => { ok: boolean; error?: string };
  'vault.lock': () => void;
  'vault.verifyPassword': (password: string) => boolean;
  'vault.changePassword': (current: string, next: string, profile: KdfProfile, rotateCache: boolean) => void;
  'vault.exportBackup': () => string | null;
  'vault.data': () => PublicVaultData;
  'ui.state': () => UiState;
  'ui.saveState': (state: UiState) => void;

  /* accounts */
  'accounts.discover': (email: string, useProviderDatabase: boolean) => DiscoveredConfig[];
  'accounts.test': (service: 'imap' | 'smtp', endpoint: ServerEndpoint & { accountId?: string; noAuth?: boolean }) => EndpointTest;
  'accounts.save': (input: AccountInput) => PublicAccount;
  'accounts.delete': (id: string) => void;
  'thunderbird.profiles': () => ThunderbirdProfile[];
  'thunderbird.preview': (dir: string) => ThunderbirdPreview;
  'thunderbird.import': (dir: string, choice: ThunderbirdChoice) => ThunderbirdResult;
  'accounts.reorder': (ids: string[]) => void;
  'accounts.revealPassword': (id: string, service: 'imap' | 'smtp', masterPassword?: string) => string;
  'accounts.status': () => AccountStatus[];
  'accounts.connect': (id: string) => void;
  'accounts.disconnect': (id: string) => void;
  'accounts.trustCertificate': (pin: Omit<CertPin, 'id' | 'addedAt'>) => void;
  'certPins.delete': (id: string) => void;

  /* folders */
  'folders.list': (accountId: string) => FolderInfo[];
  'folders.all': () => FolderInfo[];
  'folders.create': (accountId: string, path: string) => void;
  /** Renames a folder or moves it into another one; filter rules follow. Returns the path the server gave it. */
  'folders.rename': (accountId: string, path: string, newPath: string) => string;
  'folders.delete': (accountId: string, path: string) => void;
  'folders.subscribe': (accountId: string, path: string, subscribed: boolean) => void;
  'folders.empty': (accountId: string, path: string) => number;
  'folders.markAllRead': (accountId: string, path: string) => void;
  'folders.sync': (accountId: string, path: string | null) => void;

  /* messages */
  'mail.list': (request: ListRequest) => ListResult;
  /** The list lines of single messages, e.g. of every message of a conversation. */
  'mail.rows': (refs: MessageRef[]) => MessageRow[];
  'mail.facts': (refs: MessageRef[]) => MessageFacts[];
  'mail.open': (ref: MessageRef, options: OpenOptions) => MessageView;
  'mail.closeView': (token: string) => void;
  /** Shows a message full of tricks in the sandbox (protection page). */
  'protection.demo': (theme: OpenOptions['theme']) => ProtectionDemo;
  'mail.analyse': (ref: MessageRef) => MessageAnalysis;
  'mail.setFlags': (refs: MessageRef[], change: { seen?: boolean; flagged?: boolean; answered?: boolean; junk?: boolean; addKeywords?: string[]; removeKeywords?: string[] }) => void;
  /** Without `accountId` the folder is one of the account the messages are in. */
  'mail.move': (refs: MessageRef[], target: { folder: string; accountId?: string } | { role: SpecialRole }, opId?: string) => void;
  'mail.copy': (refs: MessageRef[], folder: string, accountId?: string, opId?: string) => void;
  'mail.delete': (refs: MessageRef[], permanent: boolean) => void;
  /** Marks as junk or not junk, trains the learning filter and moves the messages. */
  'mail.junk': (refs: MessageRef[], junk: boolean) => void;
  'mail.searchServer': (request: ListRequest) => { found: number; error: string };
  'mail.saveAttachment': (ref: MessageRef, attachmentId: number) => string | null;
  'mail.saveAllAttachments': (ref: MessageRef) => number;
  'mail.openAttachment': (ref: MessageRef, attachmentId: number) => void;
  'mail.saveSource': (ref: MessageRef) => string | null;
  'mail.print': (ref: MessageRef, options: OpenOptions) => void;
  'mail.sendReceipt': (ref: MessageRef) => void;
  'mail.unsubscribe': (ref: MessageRef) => { done: boolean; openUrl: string };
  'mail.allowImages': (sender: string, allow: boolean) => void;
  'imageRules.delete': (sender: string) => void;

  /* composing */
  'compose.create': (mode: ComposeMode, ref: MessageRef | null, options: { accountId?: string; to?: string; subject?: string; body?: string; format?: 'html' | 'plain' }) => ComposeDraft;
  'compose.attachFiles': (draftId: string, paths: string[], inline: boolean) => ComposeAttachment[];
  'compose.attachData': (draftId: string, filename: string, mimeType: string, base64: string, inline: boolean) => ComposeAttachment;
  'compose.removeAttachment': (draftId: string, attachmentId: string) => void;
  /** Remembers the state of an open draft in the encrypted store, so that locking or a crash loses nothing. */
  'compose.journal': (draft: ComposeDraft) => void;
  /** Drafts that were open when Mailfish was locked or closed. */
  'compose.recover': () => ComposeDraft[];
  /** Stores the draft in the Drafts folder of the account. */
  'compose.saveDraft': (draft: ComposeDraft) => MessageRef | null;
  'compose.send': (draft: ComposeDraft) => OutboxItem;
  'compose.discard': (draftId: string, deleteServerCopy: boolean) => void;
  /** Shows what the recipients will get; returns the address of a sandboxed view. */
  'compose.preview': (draft: ComposeDraft, theme: OpenOptions['theme']) => string;
  'outbox.list': () => OutboxItem[];
  'outbox.cancel': (id: string) => ComposeDraft | null;
  'outbox.retry': (id: string) => void;

  /* signatures, snippets, tags, saved searches */
  'signatures.save': (signature: Omit<Signature, 'id'> & { id?: string }) => Signature;
  'signatures.delete': (id: string) => void;
  'snippets.save': (snippet: Omit<Snippet, 'id'> & { id?: string }) => Snippet;
  'snippets.delete': (id: string) => void;
  'tags.save': (tag: Tag) => void;
  'tags.delete': (keyword: string) => void;
  'searches.save': (search: Omit<SavedSearch, 'id'> & { id?: string }) => SavedSearch;
  'searches.delete': (id: string) => void;

  /* filters */
  'filters.save': (rule: Omit<FilterRule, 'id' | 'matchCount' | 'lastMatchedAt' | 'createdAt' | 'updatedAt'> & { id?: string }) => FilterRule;
  'filters.delete': (id: string) => void;
  'filters.reorder': (ids: string[]) => void;
  'filters.settings': (settings: FilterSettings) => void;
  'filters.test': (ref: MessageRef, rule: FilterRule | null) => FilterTrace;
  /** `opId` names the progress the caller wants to follow (`operation` events). */
  'filters.run': (accountId: string, folder: string, ruleIds: string[] | null, opId?: string) => FilterRunResult;
  'filters.restoreBuiltin': () => number;
  'filters.exportSieve': (ruleIds: string[] | null) => string;
  'filters.learningStats': () => LearningStats;
  'filters.resetLearning': () => void;
  'lists.save': (list: Omit<AddressList, 'id'> & { id?: string }) => AddressList;
  'lists.delete': (id: string) => void;
  'lists.addEntry': (kind: 'block' | 'allow', entry: string) => void;

  /* contacts */
  'books.save': (input: AddressBookInput) => PublicAddressBook;
  'books.delete': (id: string) => void;
  'books.discover': (url: string, username: string, password: string) => DiscoveredBook[];
  'books.sync': (id: string | null) => SyncReport[];
  'contacts.list': (bookId: string | null, search: string) => Contact[];
  'contacts.get': (id: string) => Contact | null;
  'contacts.save': (input: ContactInput) => Contact;
  'contacts.delete': (ids: string[]) => void;
  /** The favourite mark is kept on this computer only, so it also works for read-only books and needs no sync. */
  'contacts.setFavorite': (id: string, favorite: boolean) => void;
  'contacts.move': (ids: string[], bookId: string, copy: boolean) => void;
  'contacts.suggest': (text: string, limit: number) => ContactSuggestion[];
  'contacts.lookup': (addresses: string[]) => Record<string, { id: string; name: string } | null>;
  'contacts.photoUrl': (id: string) => string | null;
  'contacts.import': (bookId: string, path: string) => { imported: number; skipped: number };
  'contacts.export': (bookId: string | null, ids: string[] | null) => string | null;
  'contacts.merge': (ids: string[]) => Contact;
  'contacts.duplicates': (bookId: string | null) => string[][];

  /* developer tools */
  'dev.trace': (sinceId: number) => TraceEntry[];
  'dev.clearTrace': () => void;
  'dev.saveTrace': () => string | null;
  'dev.report': (accountId: string) => ServerReport;
  'dev.console.open': (consoleId: string, target: ConsoleTarget) => void;
  'dev.console.send': (consoleId: string, line: string) => void;
  'dev.console.close': (consoleId: string) => void;
  'dev.dns': (domain: string) => DnsRecordSet[];

  'prompt.respond': (promptId: string, response: PromptResponse) => void;

  'dialog.open': (options: OpenDialogOptions) => string[] | null;
  'dialog.save': (options: SaveDialogOptions) => string | null;
  'dialog.readTextFile': (path: string) => string;
  'dialog.writeTextFile': (path: string, content: string) => void;

  'clipboard.write': (text: string, sensitive: boolean) => void;
  'clipboard.read': () => string;
}

/** Fire-and-forget messages (renderer → main). */
export interface SendMethods {
  activity: () => void;
}

/** Events pushed from the main process to the UI. */
export type MainEvent =
  | { type: 'vault-locked'; reason: 'manual' | 'idle' | 'system' | 'minimize' }
  | { type: 'vault-changed' }
  | { type: 'settings-changed'; settings: Settings }
  | { type: 'prompt'; promptId: string; request: PromptRequest }
  | { type: 'prompt-cancelled'; promptId: string }
  | { type: 'account-status'; status: AccountStatus }
  | { type: 'folders-changed'; accountId: string }
  | { type: 'messages-changed'; accountId: string; folder: string }
  | { type: 'new-mail'; accountId: string; folder: string; count: number; from: string; subject: string }
  | { type: 'outbox'; items: OutboxItem[] }
  | { type: 'contacts-changed' }
  | { type: 'trace'; entries: TraceEntry[] }
  | { type: 'console'; consoleId: string; dir: 'c' | 's' | 'i' | 'closed'; text: string }
  /** A link was clicked inside the sandboxed message frame. */
  | { type: 'mail-link'; token: string; url: string }
  /** Right click inside the sandboxed message frame. */
  | { type: 'mail-context'; x: number; y: number; linkUrl: string; selection: string; imageUrl: string }
  /** A key pressed while the message frame had the keyboard focus. */
  | { type: 'frame-key'; key: string; code: string; ctrl: boolean; shift: boolean; alt: boolean }
  /** Right click on a misspelled word in the editor. */
  | { type: 'spell-context'; x: number; y: number; word: string; suggestions: string[] }
  | { type: 'operation'; opId: string; label: string; done: number; total: number; finished: boolean }
  | { type: 'menu'; command: string };

export type RpcResult<T> = { ok: true; value: T } | { ok: false; error: { message: string; code?: string } };

/** The object exposed to the renderer as `window.mailfish`. */
export interface Bridge {
  rpc<K extends keyof RpcMethods>(method: K, ...args: Parameters<RpcMethods[K]>): Promise<RpcResult<ReturnType<RpcMethods[K]>>>;
  send<K extends keyof SendMethods>(method: K, ...args: Parameters<SendMethods[K]>): void;
  on(listener: (event: MainEvent) => void): () => void;
  /** Absolute path of a file dropped from Explorer. */
  pathForFile(file: File): string;
}
