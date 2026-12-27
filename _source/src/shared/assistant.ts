/*
 * Mailfish – the filter assistant: what messages that were moved by hand have in common, and the rule that
 * would do the same next time. Pure functions, used by the dialog and the tests.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { condition, group } from './defaults';
import type { FilterCondition, FilterGroup, FilterNode, FilterRule, MessageFacts } from './types';

export type AssistantKind = 'sender' | 'domain' | 'list' | 'recipient' | 'subject';

export interface AssistantChoice {
  kind: AssistantKind;
  /** What is compared: addresses, "@domain" entries, a list id or a piece of the subject. */
  values: string[];
  /** The domain belongs to a mail provider: everybody can have an address there. */
  shared?: boolean;
}

/** Providers whose domain says nothing about who is writing. */
const PROVIDERS = new Set(
  (
    'gmail.com googlemail.com outlook.com outlook.de hotmail.com hotmail.de hotmail.fr hotmail.co.uk live.com live.de msn.com yahoo.com yahoo.de yahoo.fr yahoo.co.uk ymail.com rocketmail.com aol.com aol.de ' +
    'icloud.com me.com mac.com gmx.de gmx.net gmx.at gmx.ch gmx.com web.de t-online.de magenta.de freenet.de arcor.de vodafone.de posteo.de posteo.net mailbox.org proton.me protonmail.com pm.me tutanota.com tutanota.de tuta.io tuta.com ' +
    'mail.com mail.ru yandex.ru yandex.com zoho.com fastmail.com fastmail.fm hey.com orange.fr wanadoo.fr free.fr laposte.net sfr.fr libero.it virgilio.it tiscali.it bluewin.ch bluemail.ch aon.at chello.at wp.pl o2.pl onet.pl interia.pl seznam.cz qq.com 163.com 126.com ' +
    'comcast.net verizon.net att.net btinternet.com sky.com'
  ).split(/\s+/),
);

export function domainOf(address: string): string {
  const at = address.lastIndexOf('@');
  return at > 0 ? address.slice(at + 1).toLowerCase() : '';
}

/** The subject without "Re:", "Fwd:" and the like and without the "[list]" mark in front. */
export function plainSubject(subject: string): string {
  let text = subject.trim();
  for (let i = 0; i < 6; i++) {
    const next = text.replace(/^(re|fwd?|aw|wg|sv|vs|antw|tr|rv)(\[\d+\])?\s*:\s*/i, '').replace(/^\[[^\]]{1,40}\]\s*/, '');
    if (next === text) break;
    text = next;
  }
  return text.slice(0, 120).trim();
}

/** The longest run of whole words all subjects share, or '' when there is none worth using. */
export function commonWords(subjects: string[]): string {
  const lists = subjects.map((s) => plainSubject(s).split(/\s+/).filter(Boolean));
  if (!lists.length || lists.some((words) => !words.length)) return '';
  const [first, ...rest] = lists.sort((a, b) => a.length - b.length);
  const haystacks = rest.map((words) => ` ${words.join(' ').toLowerCase()} `);
  for (let size = first.length; size > 0; size--) {
    for (let from = 0; from + size <= first.length; from++) {
      const piece = first.slice(from, from + size).join(' ');
      // A lone "the" or "your" would catch everything.
      if (piece.replace(/[^\p{L}\p{N}]/gu, '').length < 5) continue;
      if (haystacks.every((h) => h.includes(` ${piece.toLowerCase()} `))) return piece;
    }
  }
  return '';
}

const unique = (values: string[]): string[] => [...new Set(values.map((v) => v.trim().toLowerCase()).filter(Boolean))];

/** What a rule could go by, most telling first. `own` are the user's addresses. */
export function assistantChoices(facts: MessageFacts[], own: string[]): AssistantChoice[] {
  if (!facts.length) return [];
  const mine = new Set(own.map((a) => a.toLowerCase()));
  const out: AssistantChoice[] = [];
  const senders = unique(facts.map((f) => f.from)).filter((a) => a.includes('@') && !mine.has(a));
  const lists = unique(facts.map((f) => f.listId));
  if (lists.length === 1 && facts.every((f) => f.listId.trim())) out.push({ kind: 'list', values: lists });
  if (senders.length && senders.length <= 10) out.push({ kind: 'sender', values: senders });
  const domains = unique(senders.map(domainOf));
  if (domains.length && domains.length <= 10) out.push({ kind: 'domain', values: domains.map((d) => `@${d}`), ...(domains.some((d) => PROVIDERS.has(d)) ? { shared: true } : {}) });
  // An address of one's own that is only used for one purpose says more than the sender ("shop@my-domain.example").
  const recipients = unique(facts[0].to).filter((address) => facts.every((f) => f.to.some((t) => t.trim().toLowerCase() === address)));
  if (recipients.length === 1 && own[0]?.toLowerCase() !== recipients[0] && !senders.includes(recipients[0])) out.push({ kind: 'recipient', values: recipients });
  const words = commonWords(facts.map((f) => f.subject));
  if (words) out.push({ kind: 'subject', values: [words] });
  return out;
}

/** The choice that fits best without asking: the list, one sender, or – for several people of one house – their domain. */
export function preferredChoice(choices: AssistantChoice[]): AssistantKind | null {
  const get = (kind: AssistantKind): AssistantChoice | undefined => choices.find((c) => c.kind === kind);
  if (get('list')) return 'list';
  const domain = get('domain');
  if ((get('sender')?.values.length ?? 0) > 1 && domain?.values.length === 1 && !domain.shared) return 'domain';
  return get('sender') ? 'sender' : (choices[0]?.kind ?? null);
}

export function conditionsOf(choice: AssistantChoice): FilterCondition[] {
  return choice.values
    .map((v) => v.trim())
    .filter(Boolean)
    .map((value) => {
      if (choice.kind === 'domain') return condition('from', 'endsWith', value);
      if (choice.kind === 'list') return condition('listId', 'contains', value);
      if (choice.kind === 'recipient') return condition('recipients', 'is', value);
      if (choice.kind === 'subject') return condition('subject', 'contains', value);
      return condition('from', 'is', value);
    });
}

export function nameOf(choice: AssistantChoice, folder: string): string {
  const what = choice.values.length === 1 ? choice.values[0] : `${choice.values[0]} and ${choice.values.length - 1} more`;
  const text = { sender: `Mail from ${what}`, domain: `Mail from ${what}`, list: `Mailing list ${what}`, recipient: `Mail to ${what}`, subject: `Subject "${what}"` }[choice.kind];
  return `${text} → ${folder}`.slice(0, 120);
}

const sameCondition = (a: FilterCondition, b: FilterCondition): boolean => a.field === b.field && a.op === b.op && a.value.trim().toLowerCase() === b.value.trim().toLowerCase();

/** Whether one of these conditions alone is enough for the rule to apply. */
function covers(node: FilterNode, wanted: FilterCondition): boolean {
  if (node.kind === 'condition') return sameCondition(node, wanted);
  if (node.match === 'any') return node.children.some((child) => covers(child, wanted));
  return node.match === 'all' && node.children.length === 1 && covers(node.children[0], wanted);
}

const appliesTo = (rule: FilterRule, accountId: string): boolean => !rule.accountIds.length || rule.accountIds.includes(accountId);

/** The folder a rule moves its mail into, if it does. */
function destinationOf(rule: FilterRule): string | null {
  const moves = rule.actions.filter((a) => a.type === 'move');
  const last = moves[moves.length - 1];
  return last?.type === 'move' ? last.folder : null;
}

/** A rule for this account that already files mail in this folder: new senders can simply join it. */
export function ruleForFolder(rules: FilterRule[], accountId: string, folder: string, onlyAccount: boolean): FilterRule | undefined {
  const fits = rules.filter((rule) => rule.enabled && !rule.builtin && destinationOf(rule) === folder && !rule.actions.some((a) => ['junk', 'trash', 'delete', 'archive', 'score'].includes(a.type)));
  return fits.find((rule) => rule.accountIds.length === 1 && rule.accountIds[0] === accountId) ?? (onlyAccount ? fits.find((rule) => !rule.accountIds.length) : undefined);
}

/** A rule that already acts on exactly this, and where it puts the mail. */
export function ruleThatCovers(rules: FilterRule[], accountId: string, choice: AssistantChoice): { rule: FilterRule; folder: string } | null {
  const wanted = conditionsOf(choice);
  if (!wanted.length) return null;
  for (const rule of rules) {
    const folder = destinationOf(rule);
    if (rule.enabled && folder && appliesTo(rule, accountId) && wanted.every((c) => covers(rule.root, c))) return { rule, folder };
  }
  return null;
}

/** The conditions of a rule with further ones of which each is enough by itself. */
export function withAlternatives(root: FilterGroup, extra: FilterCondition[]): FilterGroup {
  const fresh = extra.filter((c) => !covers(root, c));
  if (!fresh.length) return root;
  if (root.match === 'any') return { ...root, children: [...root.children, ...fresh] };
  if (root.match === 'all' && root.children.length <= 1) return { ...root, match: 'any', children: [...root.children, ...fresh] };
  // "All of these" and "none of these" stay together as one alternative.
  return group('any', [root, ...fresh]);
}
