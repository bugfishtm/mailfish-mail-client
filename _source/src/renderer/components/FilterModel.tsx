/*
 * Mailfish – filter rules as the interface handles them: building, checking and describing them.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { AtSign, Ban, FileWarning, Fingerprint, Image as ImageIcon, Link2Off, ListFilter, Newspaper, Scale, ServerCrash, ShieldCheck, Sparkles, Tag, TextSearch, UserRoundX, Weight } from 'lucide-react';
import type { ReactNode } from 'react';
import { FILTER_FIELDS, OPS_BY_KIND, OP_LABELS, RISKY_EXTENSION_PATTERN, VERDICTS, actionLabel } from '../../shared/defaults';
import type { AddressList, FilterAction, FilterCondition, FilterField, FilterGroup, FilterNode, FilterOp, FilterRule, Tag as MailTag } from '../../shared/types';
import { newId } from '../util';

/** What `filters.save` takes: a rule without the bookkeeping the vault adds. */
export type RuleDraft = Omit<FilterRule, 'id' | 'matchCount' | 'lastMatchedAt' | 'createdAt' | 'updatedAt'> & { id?: string };

export const BLOCK_LIST_ID = 'list-block';
export const ALLOW_LIST_ID = 'list-allow';

/** The engine gives up below this depth, so the editor does not let anybody build deeper. */
export const MAX_DEPTH = 10;

/* ------------------------------------------------------------------ */
/* Building                                                             */
/* ------------------------------------------------------------------ */

export function cond(field: FilterField, op: FilterOp, value = '', extra: Partial<FilterCondition> = {}): FilterCondition {
  return { kind: 'condition', id: newId(), field, op, value, ...extra };
}

export function grp(match: FilterGroup['match'], children: FilterNode[]): FilterGroup {
  return { kind: 'group', id: newId(), match, children };
}

export function emptyRule(): RuleDraft {
  return { name: '', enabled: true, accountIds: [], root: grp('all', [cond('from', 'contains')]), actions: [], notes: '' };
}

/** A copy that can be edited freely; every node gets an id of its own. */
function cloneNode<T extends FilterNode>(node: T, seen: Set<string>, fresh: boolean): T {
  const id = fresh || !node.id || seen.has(node.id) ? newId() : node.id;
  seen.add(id);
  if (node.kind === 'group') return { ...node, id, children: node.children.map((child) => cloneNode(child, seen, fresh)) };
  return { ...node, id };
}

export function draftOf(rule: FilterRule | RuleDraft, asCopy = false): RuleDraft {
  const root = cloneNode(rule.root, new Set(), asCopy);
  return {
    id: asCopy ? undefined : rule.id,
    name: rule.name,
    enabled: rule.enabled,
    accountIds: [...rule.accountIds],
    root,
    actions: rule.actions.map((a) => ({ ...a })),
    builtin: asCopy ? undefined : rule.builtin,
    notes: rule.notes ?? '',
  };
}

/** A complete rule for "test this rule against a message". */
export function toRule(draft: RuleDraft): FilterRule {
  const now = new Date().toISOString();
  return { ...draft, id: draft.id ?? 'draft', name: draft.name.trim() || 'New rule', enabled: true, matchCount: 0, createdAt: now, updatedAt: now };
}

export function countConditions(node: FilterNode): number {
  return node.kind === 'condition' ? 1 : node.children.reduce((n, child) => n + countConditions(child), 0);
}

export function walkConditions(node: FilterNode, visit: (c: FilterCondition) => void): void {
  if (node.kind === 'condition') visit(node);
  else for (const child of node.children) walkConditions(child, visit);
}

/** Changing the field keeps what still makes sense and resets the rest. */
export function withField(c: FilterCondition, field: FilterField): FilterCondition {
  const before = FILTER_FIELDS[c.field].kind;
  const kind = FILTER_FIELDS[field].kind;
  const ops = OPS_BY_KIND[kind];
  const op = ops.includes(c.op) ? c.op : ops[0];
  const textual = (k: string) => k === 'text' || k === 'address';
  let value = c.value;
  if (kind === 'flag') value = '';
  else if (kind === 'verdict') value = VERDICTS.includes(c.value) ? c.value : 'fail';
  else if (kind === 'number') value = before === 'number' ? c.value : '';
  else if (!textual(before) || op === 'inList' || op === 'notInList' || c.op === 'inList' || c.op === 'notInList') value = '';
  return { ...c, field, op, value, header: field === 'header' ? (c.header ?? '') : undefined, caseSensitive: textual(kind) ? c.caseSensitive : undefined };
}

export function withOp(c: FilterCondition, op: FilterOp): FilterCondition {
  const wasList = c.op === 'inList' || c.op === 'notInList';
  const isList = op === 'inList' || op === 'notInList';
  let value = c.value;
  if (isList && !wasList) value = BLOCK_LIST_ID;
  else if (!isList && wasList) value = '';
  else if (op === 'exists' || op === 'notExists') value = '';
  return { ...c, op, value };
}

/* ------------------------------------------------------------------ */
/* Checking                                                             */
/* ------------------------------------------------------------------ */

export function regexProblem(pattern: string): string | null {
  try {
    new RegExp(pattern, 'iu');
    return null;
  } catch (first) {
    try {
      new RegExp(pattern, 'i');
      return null;
    } catch {
      return first instanceof Error ? first.message.replace(/^Invalid regular expression: /, '') : 'not a valid regular expression';
    }
  }
}

/** Why a condition can never work as it stands, or null when it is fine. */
export function conditionProblem(c: FilterCondition, lists: AddressList[]): string | null {
  const info = FILTER_FIELDS[c.field];
  if (!info) return 'Unknown field.';
  if (c.field === 'header' && !(c.header ?? '').trim()) return 'Enter the name of the header, for example X-Mailer.';
  if (info.kind === 'flag' || c.op === 'exists' || c.op === 'notExists') return null;
  if (c.op === 'inList' || c.op === 'notInList') return lists.some((l) => l.id === c.value) ? null : 'Choose a list.';
  if (info.kind === 'verdict') return VERDICTS.includes(c.value) ? null : 'Choose a result.';
  if (info.kind === 'number') return Number.isNaN(Number.parseFloat(c.value.replace(',', '.'))) ? 'Enter a number.' : null;
  if (c.op === 'matches' || c.op === 'notMatches') {
    if (!c.value) return 'Enter a regular expression.';
    const problem = regexProblem(c.value);
    return problem ? `Not a valid regular expression: ${problem}` : null;
  }
  if (!c.value.trim() && (info.kind === 'address' || (c.op !== 'is' && c.op !== 'isNot'))) return info.kind === 'address' ? 'Enter an address or a part of it.' : 'Enter the text to look for.';
  return null;
}

export function actionProblem(action: FilterAction, tags: MailTag[]): string | null {
  if ((action.type === 'move' || action.type === 'copy') && !action.folder.trim()) return 'Choose the folder.';
  if (action.type === 'tag') {
    if (!action.keyword) return 'Choose a tag.';
    if (!/^[\\$]?[A-Za-z0-9_.$-]+$/.test(action.keyword)) return 'This tag has a keyword mail servers do not accept.';
    if (!tags.some((t) => t.keyword === action.keyword)) return 'This tag does not exist any more – choose another one.';
  }
  if (action.type === 'score' && !Number.isFinite(Number(action.points))) return 'Enter the number of points.';
  return null;
}

export function ruleProblems(draft: RuleDraft, lists: AddressList[], tags: MailTag[]): string[] {
  const problems: string[] = [];
  if (!draft.name.trim()) problems.push('Give the rule a name.');
  if (!countConditions(draft.root)) problems.push('Add at least one condition – a rule without conditions never applies.');
  let broken = 0;
  walkConditions(draft.root, (c) => {
    if (conditionProblem(c, lists)) broken++;
  });
  if (broken) problems.push(broken === 1 ? 'One condition is incomplete.' : `${broken} conditions are incomplete.`);
  if (!draft.actions.length) problems.push('Add at least one action.');
  for (const action of draft.actions) {
    const problem = actionProblem(action, tags);
    if (problem) problems.push(`${actionLabel(action)}: ${problem}`);
  }
  return problems;
}

/** Things that are allowed but probably not meant. */
export function ruleWarnings(draft: RuleDraft): string[] {
  const warnings: string[] = [];
  const types = new Set(draft.actions.map((a) => a.type));
  if (types.has('junk') && types.has('notJunk')) warnings.push('"Treat as junk" and "Never treat as junk" contradict each other; "never" wins.');
  if (types.has('delete')) warnings.push('"Delete permanently" removes matching messages from the server at once. They cannot be brought back.');
  const filing = draft.actions.filter((a) => a.type === 'move' || a.type === 'archive' || a.type === 'trash' || a.type === 'delete');
  if (filing.length > 1) warnings.push('A message can only end up in one place: of several "move", "archive", "trash" and "delete" actions the last one counts.');
  const stopAt = draft.actions.findIndex((a) => a.type === 'stop');
  if (stopAt >= 0 && stopAt < draft.actions.length - 1) warnings.push('"Stop" ends the checking of further rules; the other actions of this rule still run, wherever it stands in the list.');
  return warnings;
}

/* ------------------------------------------------------------------ */
/* Describing                                                           */
/* ------------------------------------------------------------------ */

export function describeCondition(c: FilterCondition, lists: AddressList[]): string {
  const info = FILTER_FIELDS[c.field];
  const label = c.field === 'header' ? `Header "${c.header ?? ''}"` : (info?.label ?? c.field);
  if (info?.kind === 'flag') return c.op === 'isFalse' ? `not: ${label.charAt(0).toLowerCase()}${label.slice(1)}` : label;
  if (c.op === 'exists' || c.op === 'notExists') return `${label} ${OP_LABELS[c.op]}`;
  if (c.op === 'inList' || c.op === 'notInList') return `${label} ${OP_LABELS[c.op]} "${lists.find((l) => l.id === c.value)?.name ?? '?'}"`;
  const value = c.value.length > 48 ? `${c.value.slice(0, 48)}…` : c.value;
  if (c.op === 'matches' || c.op === 'notMatches') return `${label} ${c.op === 'matches' ? 'matches' : 'does not match'} /${value}/`;
  return `${label} ${OP_LABELS[c.op] ?? c.op} ${info?.kind === 'number' || info?.kind === 'verdict' ? value : `"${value}"`}`;
}

export function describeNode(node: FilterNode, lists: AddressList[], top = true): string {
  if (node.kind === 'condition') return describeCondition(node, lists);
  if (!node.children.length) return top ? 'no conditions' : '(empty group)';
  const parts = node.children.map((child) => describeNode(child, lists, false));
  if (node.match === 'none') return `none of (${parts.join(', ')})`;
  const joined = parts.join(node.match === 'all' ? ' and ' : ' or ');
  return top || parts.length === 1 ? joined : `(${joined})`;
}

export function describeActions(actions: FilterAction[], tags: MailTag[]): string {
  const tagName = (keyword: string) => tags.find((t) => t.keyword === keyword)?.name ?? keyword;
  return actions.map((a) => actionLabel(a, tagName)).join(', ');
}

/** The points a rule hands out (0 when it gives none). */
export function pointsOf(rule: Pick<FilterRule, 'actions'>): number {
  return rule.actions.reduce((sum, a) => (a.type === 'score' ? sum + (Number(a.points) || 0) : sum), 0);
}

export function formatPoints(points: number): string {
  const value = Math.round(points * 100) / 100;
  return `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value)}`;
}

export function listUsage(listId: string, rules: FilterRule[]): FilterRule[] {
  return rules.filter((rule) => {
    let used = false;
    walkConditions(rule.root, (c) => {
      if ((c.op === 'inList' || c.op === 'notInList') && c.value === listId) used = true;
    });
    return used;
  });
}

/* ------------------------------------------------------------------ */
/* Address list entries                                                 */
/* ------------------------------------------------------------------ */

/** Takes what was typed or pasted apart: "Ada <a@b.org>, @spam.example; *@*.bad.example …". */
export function parseEntries(text: string): { entries: string[]; rejected: string[] } {
  const entries: string[] = [];
  const rejected: string[] = [];
  const flat = text.replace(/[^<>,;\n]*<([^<>\s]+)>/g, ' $1 ');
  for (const raw of flat.split(/[\s,;]+/)) {
    const value = raw.trim().replace(/^mailto:/i, '').replace(/^["']+|["']+$/g, '').toLowerCase();
    if (!value) continue;
    if (entryProblem(value)) rejected.push(value);
    else if (!entries.includes(value)) entries.push(value);
  }
  return { entries, rejected };
}

export function entryProblem(entry: string): string | null {
  if (entry.length > 320) return 'Too long.';
  if (/[\s<>()"',;]/.test(entry)) return 'Contains characters an address cannot have.';
  const wild = /[*?]/.test(entry);
  if (entry.startsWith('@')) return /^@[^@]+\.[^@.]+$/.test(entry) || wild ? null : 'A domain looks like @example.org.';
  if (entry.includes('@')) return /^[^@]+@[^@]+$/.test(entry) ? null : 'An address looks like name@example.org.';
  if (wild) return null;
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(entry) ? null : 'Enter an address, @domain or a pattern with *.';
}

export function entryKind(entry: string): string {
  if (/[*?]/.test(entry)) return 'pattern';
  if (entry.startsWith('@') || !entry.includes('@')) return 'whole domain';
  return 'address';
}

/* ------------------------------------------------------------------ */
/* Ready-made starting points                                           */
/* ------------------------------------------------------------------ */

export interface RuleTemplate {
  id: string;
  section: 'Spam and phishing' | 'Sorting' | 'Protecting';
  title: string;
  text: string;
  icon: ReactNode;
  build: (context: { email: string }) => RuleDraft;
}

const rule = (name: string, notes: string, root: FilterGroup, actions: FilterAction[]): RuleDraft => ({ name, enabled: true, accountIds: [], root, actions, notes });

export const RULE_TEMPLATES: RuleTemplate[] = [
  {
    id: 'block-sender',
    section: 'Spam and phishing',
    title: 'Block a sender or a whole domain',
    text: 'Mail from an address or from everybody at a domain goes straight to junk.',
    icon: <Ban size={18} />,
    build: () =>
      rule('Blocked sender', 'For a whole domain choose "ends with" and enter @example.org. More senders: "Add condition". For many senders the block list under "Address lists" is easier to keep.', grp('any', [cond('from', 'is', '')]), [{ type: 'junk' }, { type: 'stop' }]),
  },
  {
    id: 'auth-fail',
    section: 'Spam and phishing',
    title: 'Forged sender (SPF, DKIM or DMARC failed)',
    text: 'The mail server could not confirm that the message really comes from the domain it claims.',
    icon: <Fingerprint size={18} />,
    build: () => rule('Sender could not be verified', 'Gives points for every check that failed. DMARC is the strongest sign.', grp('any', [cond('dmarc', 'is', 'fail'), cond('spf', 'is', 'fail'), cond('dkim', 'is', 'fail')]), [{ type: 'score', points: 3 }]),
  },
  {
    id: 'name-spoof',
    section: 'Spam and phishing',
    title: 'Display name pretends to be someone else',
    text: 'The name shows one address while the message comes from another – a classic phishing trick.',
    icon: <UserRoundX size={18} />,
    build: () => rule('Display name pretends to be another address', '', grp('all', [cond('nameSpoof', 'isTrue')]), [{ type: 'score', points: 3 }]),
  },
  {
    id: 'link-mismatch',
    section: 'Spam and phishing',
    title: 'Link text does not match its target',
    text: 'The text says one website, the link leads to another – from a sender you do not know.',
    icon: <Link2Off size={18} />,
    build: () => rule('Misleading link from an unknown sender', '', grp('all', [cond('linkMismatch', 'isTrue'), cond('senderKnown', 'isFalse')]), [{ type: 'score', points: 2.5 }]),
  },
  {
    id: 'risky-attachment',
    section: 'Spam and phishing',
    title: 'Programs, scripts and macro documents attached',
    text: 'File types that can run code when opened, sent by somebody who is not in your contacts.',
    icon: <FileWarning size={18} />,
    build: () => rule('Dangerous attachment from an unknown sender', 'The pattern lists the file endings; add or remove endings as you like.', grp('all', [cond('attachmentName', 'matches', RISKY_EXTENSION_PATTERN), cond('senderKnown', 'isFalse')]), [{ type: 'score', points: 4 }]),
  },
  {
    id: 'subject-words',
    section: 'Spam and phishing',
    title: 'Typical junk words in the subject',
    text: 'A list of words or phrases; every message whose subject contains one of them gets spam points.',
    icon: <TextSearch size={18} />,
    build: () =>
      rule('Junk words in the subject', 'Separate the words with | inside the brackets. \\b stands for the beginning or end of a word.', grp('all', [cond('subject', 'matches', '\\b(lottery|casino|you have won|crypto giveaway|act now)\\b'), cond('senderKnown', 'isFalse')]), [
        { type: 'score', points: 2 },
      ]),
  },
  {
    id: 'unknown-images',
    section: 'Spam and phishing',
    title: 'Unknown sender with many remote pictures',
    text: 'Advertising mail usually consists of pictures loaded from the web. A gentle sign, worth one point.',
    icon: <ImageIcon size={18} />,
    build: () => rule('Unknown sender, many remote pictures', '', grp('all', [cond('senderKnown', 'isFalse'), cond('remoteImages', 'gt', '4')]), [{ type: 'score', points: 1 }]),
  },
  {
    id: 'server-score',
    section: 'Spam and phishing',
    title: 'Trust the spam score of your mail server',
    text: 'SpamAssassin, Rspamd and others write a score into every message. Use it with a limit of your own.',
    icon: <ServerCrash size={18} />,
    build: () => rule('High spam score from the mail server', 'Change the number to the score at which you consider a message junk.', grp('all', [cond('serverSpamScore', 'gt', '5')]), [{ type: 'junk' }]),
  },
  {
    id: 'not-to-me',
    section: 'Spam and phishing',
    title: 'Not addressed to me',
    text: 'Mass mail often hides the recipients. Messages that do not name your address get a point.',
    icon: <AtSign size={18} />,
    build: ({ email }) => rule('My address is not among the recipients', 'Mailing lists you subscribed to also look like this – combine it with other signs rather than using it alone.', grp('all', [cond('recipients', 'notContains', email), cond('listId', 'notExists')]), [{ type: 'score', points: 1 }]),
  },
  {
    id: 'newsletter',
    section: 'Sorting',
    title: 'Newsletters and mailing lists into a folder',
    text: 'Everything that carries a List-Id header leaves the inbox and waits in a folder of its own.',
    icon: <Newspaper size={18} />,
    build: () => rule('Newsletters', 'To sort one particular list, change the condition to "Mailing list contains …".', grp('all', [cond('listId', 'exists')]), [{ type: 'move', folder: '' }, { type: 'silent' }]),
  },
  {
    id: 'sort-sender',
    section: 'Sorting',
    title: 'File mail from a sender or domain',
    text: 'Messages from a person, shop or organisation are moved into a folder as they arrive.',
    icon: <ListFilter size={18} />,
    build: () => rule('Mail from …', '', grp('all', [cond('from', 'endsWith', '')]), [{ type: 'move', folder: '' }]),
  },
  {
    id: 'tag-subject',
    section: 'Sorting',
    title: 'Tag messages by subject',
    text: 'Mark invoices, tickets or project mail with a coloured tag so that they stand out in every folder.',
    icon: <Tag size={18} />,
    build: () => rule('Tag by subject', '', grp('any', [cond('subject', 'contains', 'invoice'), cond('subject', 'contains', 'receipt')]), [{ type: 'tag', keyword: '$label2' }]),
  },
  {
    id: 'large',
    section: 'Sorting',
    title: 'Flag very large messages',
    text: 'Messages above a size of your choice get a flag, so that mailbox space is easy to win back.',
    icon: <Weight size={18} />,
    build: () => rule('Large messages', 'The size is given in KB: 10240 KB are 10 MB.', grp('all', [cond('size', 'gt', '10240')]), [{ type: 'flag' }]),
  },
  {
    id: 'never-junk',
    section: 'Protecting',
    title: 'Never treat a sender as junk',
    text: 'Mail from an address or domain you rely on always stays out of the junk folder.',
    icon: <ShieldCheck size={18} />,
    build: () => rule('Always trusted', 'For a whole domain choose "ends with" and enter @example.org. For many senders the allow list under "Address lists" is easier to keep.', grp('any', [cond('from', 'is', '')]), [{ type: 'notJunk' }]),
  },
  {
    id: 'weigh-down',
    section: 'Protecting',
    title: 'Go easy on signed mail from known lists',
    text: 'Messages that pass DKIM and come from a mailing list lose spam points instead of gaining them.',
    icon: <Scale size={18} />,
    build: () => rule('Verified mailing list mail', 'Negative points make it harder for other rules to push the message over the limit.', grp('all', [cond('dkim', 'is', 'pass'), cond('listId', 'exists')]), [{ type: 'score', points: -1.5 }]),
  },
  {
    id: 'blank',
    section: 'Protecting',
    title: 'Empty rule',
    text: 'Start with a single condition and build exactly what you need.',
    icon: <Sparkles size={18} />,
    build: () => emptyRule(),
  },
];
