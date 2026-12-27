/*
 * Mailfish – the filter engine: decides what happens to a message and explains why.
 *
 * Rules are checked from top to bottom. A rule whose conditions match runs its actions. Actions
 * can move, tag or delete a message – or simply hand out spam points. When the points of all
 * matching rules reach the threshold the message is junk. Every decision is recorded, so the
 * interface can show exactly which rule and which condition led to it.
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { FILTER_FIELDS, OP_LABELS, actionLabel } from '../../shared/defaults';
import type { AddressList, FilterAction, FilterCondition, FilterGroup, FilterNode, FilterRule, FilterSettings, FilterTrace, FilterTraceCondition, FilterTraceRule, HeaderLine, LinkInfo, MailAddress, MessageMeta } from '../../shared/types';
import { baseDomain, domainOf, headerValues, isNameSpoof } from '../mail/mime';

/** What is known about the message when the rules look at it. */
export interface FilterInput {
  accountId: string;
  meta: MessageMeta;
  /** Present when the complete message was downloaded. */
  content?: {
    headers: HeaderLine[];
    text: string;
    links: LinkInfo[];
    remoteImages: number;
    attachments: { filename: string; mimeType: string }[];
  };
  senderKnown: boolean;
  /** Junk probability of the learning filter in percent, -1 when it has not learned enough. */
  learned: number;
  now: number;
}

export interface FilterContext {
  lists: AddressList[];
  settings: FilterSettings;
  tagName?: (keyword: string) => string;
}

export interface FilterOutcome {
  trace: FilterTrace;
  /** What to do with the message, in order, without the bookkeeping actions. */
  actions: FilterAction[];
  score: number;
  junk: boolean;
  silent: boolean;
  matchedRuleIds: string[];
}

const NEGATIVE = new Set(['notContains', 'isNot', 'notMatches', 'notInList', 'notExists', 'isFalse']);

/** True when any rule looks at something that is only known once the message is downloaded. */
export function rulesNeedContent(rules: FilterRule[]): boolean {
  const walk = (node: FilterNode): boolean => (node.kind === 'group' ? node.children.some(walk) : Boolean(FILTER_FIELDS[node.field]?.needsBody) || node.field === 'header' || node.field === 'rawHeaders');
  return rules.some((rule) => rule.enabled && walk(rule.root));
}

/** "a@b.org", "@b.org" and wildcards such as "*@*.b.org". */
export function matchesListEntry(address: string, entry: string): boolean {
  const a = address.trim().toLowerCase();
  const e = entry.trim().toLowerCase();
  if (!a || !e) return false;
  if (e.includes('*') || e.includes('?')) {
    const pattern = e.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
    return new RegExp(`^${pattern}$`).test(a);
  }
  if (e.startsWith('@')) return a.endsWith(e);
  if (!e.includes('@')) return domainOf(a) === e;
  return a === e;
}

export function matchesList(address: string, list: AddressList | undefined): boolean {
  return Boolean(list) && list!.entries.some((entry) => matchesListEntry(address, entry));
}

function addressTexts(list: MailAddress[]): { addresses: string[]; texts: string[] } {
  return { addresses: list.map((a) => a.address), texts: list.map((a) => (a.name ? `${a.name} <${a.address}>` : a.address)) };
}

function regexTest(pattern: string, text: string, caseSensitive: boolean): boolean {
  try {
    // Text written by strangers meets a pattern written by the user: the text is capped so a clumsy pattern cannot stall the program for long.
    return new RegExp(pattern, caseSensitive ? 'u' : 'iu').test(text.length > 20000 ? text.slice(0, 20000) : text);
  } catch {
    try {
      return new RegExp(pattern, caseSensitive ? '' : 'i').test(text.length > 20000 ? text.slice(0, 20000) : text);
    } catch {
      return false;
    }
  }
}

function textOp(op: string, text: string, value: string, caseSensitive: boolean): boolean {
  const a = caseSensitive ? text : text.toLowerCase();
  const b = caseSensitive ? value : value.toLowerCase();
  switch (op) {
    case 'contains':
    case 'notContains':
      return b !== '' && a.includes(b);
    case 'is':
    case 'isNot':
      return a.trim() === b.trim();
    case 'startsWith':
      return b !== '' && a.trimStart().startsWith(b);
    case 'endsWith':
      return b !== '' && a.trimEnd().endsWith(b);
    case 'matches':
    case 'notMatches':
      return value !== '' && regexTest(value, text, caseSensitive);
    default:
      return false;
  }
}

function short(text: string, max = 140): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

/** Evaluates one condition; returns whether it holds and what it looked at. */
export function testCondition(c: FilterCondition, input: FilterInput, ctx: FilterContext): { matched: boolean; actual: string } {
  const info = FILTER_FIELDS[c.field];
  const meta = input.meta;
  const negative = NEGATIVE.has(c.op);
  const finish = (positive: boolean, actual: string): { matched: boolean; actual: string } => ({ matched: negative ? !positive : positive, actual: short(actual) });
  if (!info) return { matched: false, actual: 'unknown field' };

  const textual = (values: string[], actual?: string): { matched: boolean; actual: string } => {
    if (c.op === 'exists' || c.op === 'notExists') return finish(values.some((v) => v.trim() !== ''), actual ?? values.join(', '));
    return finish(values.some((v) => textOp(c.op, v, c.value, Boolean(c.caseSensitive))), actual ?? values.join(', '));
  };
  const numeric = (value: number | null, unit = ''): { matched: boolean; actual: string } => {
    if (value === null || Number.isNaN(value)) return { matched: false, actual: 'not available' };
    const wanted = Number.parseFloat(c.value.replace(',', '.'));
    if (Number.isNaN(wanted)) return { matched: false, actual: `${value}${unit}` };
    const positive = c.op === 'gt' ? value > wanted : c.op === 'lt' ? value < wanted : Math.abs(value - wanted) < 1e-9;
    return { matched: positive, actual: `${Math.round(value * 100) / 100}${unit}` };
  };
  const flag = (value: boolean): { matched: boolean; actual: string } => ({ matched: c.op === 'isFalse' ? !value : value, actual: value ? 'yes' : 'no' });
  const addresses = (list: MailAddress[]): { matched: boolean; actual: string } => {
    const { addresses: plain, texts } = addressTexts(list);
    if (c.op === 'inList' || c.op === 'notInList') {
      const target = ctx.lists.find((l) => l.id === c.value);
      return finish(plain.some((a) => matchesList(a, target)), plain.join(', '));
    }
    if (c.op === 'is' || c.op === 'isNot') return finish(plain.some((a) => a === c.value.trim().toLowerCase()), plain.join(', '));
    if (c.op === 'endsWith') return finish(plain.some((a) => a.endsWith(c.value.trim().toLowerCase())), plain.join(', '));
    return textual(texts);
  };
  const content = input.content;

  switch (c.field) {
    case 'from':
      return addresses(meta.from);
    case 'to':
      return addresses(meta.to);
    case 'cc':
      return addresses(meta.cc);
    case 'recipients':
      return addresses([...meta.to, ...meta.cc]);
    case 'replyTo':
      return addresses(meta.replyTo);
    case 'subject':
      return textual([meta.subject]);
    case 'body':
      return content ? textual([content.text], short(content.text, 80)) : { matched: false, actual: 'message text not downloaded' };
    case 'header': {
      const name = (c.header ?? '').trim();
      if (!name) return { matched: false, actual: 'no header name given' };
      if (!content) {
        // A few headers are known without downloading the message.
        if (name.toLowerCase() === 'list-id') return textual([meta.listId].filter(Boolean));
        if (name.toLowerCase() === 'subject') return textual([meta.subject]);
        return { matched: false, actual: 'headers not downloaded' };
      }
      return textual(headerValues(content.headers, name));
    }
    case 'rawHeaders':
      return content ? textual([content.headers.map((h) => `${h.name}: ${h.value}`).join('\n')], `${content.headers.length} header lines`) : { matched: false, actual: 'headers not downloaded' };
    case 'size':
      return numeric(meta.size / 1024, ' KB');
    case 'ageDays':
      return numeric((input.now - (meta.date || meta.received)) / 86400000, ' days');
    case 'attachmentCount':
      return numeric(content ? content.attachments.length : meta.attachments);
    case 'attachmentName':
      return content ? textual(content.attachments.map((a) => a.filename)) : { matched: negative, actual: 'attachments not downloaded' };
    case 'attachmentType':
      return content ? textual(content.attachments.map((a) => a.mimeType)) : { matched: negative, actual: 'attachments not downloaded' };
    case 'listId':
      return textual([meta.listId].filter(Boolean));
    case 'serverSpamScore':
      return numeric(meta.serverSpam?.score ?? null);
    case 'serverSpamFlag':
      return flag(Boolean(meta.serverSpam?.flag));
    case 'spf':
    case 'dkim':
    case 'dmarc': {
      const value = meta.auth?.[c.field] || 'none';
      return finish(value === c.value.trim().toLowerCase(), value);
    }
    case 'senderKnown':
      return flag(input.senderKnown);
    case 'nameSpoof':
      return flag(isNameSpoof(meta.from[0]));
    case 'replyToDiffers': {
      const from = meta.from[0]?.address ?? '';
      const reply = meta.replyTo[0]?.address ?? '';
      const differs = Boolean(from && reply) && baseDomain(domainOf(from)) !== baseDomain(domainOf(reply));
      return { matched: c.op === 'isFalse' ? !differs : differs, actual: reply ? `${reply} / ${from}` : 'no Reply-To' };
    }
    case 'linkCount':
      return content ? numeric(content.links.length) : { matched: false, actual: 'message text not downloaded' };
    case 'linkMismatch': {
      if (!content) return { matched: c.op === 'isFalse', actual: 'message text not downloaded' };
      const bad = content.links.find((l) => l.mismatch);
      return { matched: c.op === 'isFalse' ? !bad : Boolean(bad), actual: bad ? `"${short(bad.text, 40)}" → ${short(bad.url, 60)}` : 'no' };
    }
    case 'remoteImages':
      return content ? numeric(content.remoteImages) : { matched: false, actual: 'message text not downloaded' };
    case 'learned':
      return input.learned < 0 ? { matched: false, actual: 'not enough learned yet' } : numeric(input.learned, ' %');
    case 'keyword':
      return textual(meta.flags.filter((f) => !f.startsWith('\\')));
    case 'priority':
      return numeric(meta.priority || 3);
  }
}

export function describeCondition(c: FilterCondition, ctx: FilterContext): string {
  const info = FILTER_FIELDS[c.field];
  const label = c.field === 'header' ? `Header "${c.header ?? ''}"` : (info?.label ?? c.field);
  if (info?.kind === 'flag') return `${label}: ${c.op === 'isFalse' ? 'no' : 'yes'}`;
  if (c.op === 'exists' || c.op === 'notExists') return `${label} ${OP_LABELS[c.op]}`;
  const value = c.op === 'inList' || c.op === 'notInList' ? `"${ctx.lists.find((l) => l.id === c.value)?.name ?? c.value}"` : `"${c.value}"`;
  return `${label} ${OP_LABELS[c.op] ?? c.op} ${value}`;
}

function testGroup(group: FilterGroup, input: FilterInput, ctx: FilterContext, trace: FilterTraceCondition[], depth = 0): boolean {
  if (depth > 12) return false;
  const results = group.children.map((child) => {
    if (child.kind === 'group') return testGroup(child, input, ctx, trace, depth + 1);
    const result = testCondition(child, input, ctx);
    trace.push({ id: child.id, label: describeCondition(child, ctx), matched: result.matched, actual: result.actual });
    return result.matched;
  });
  // An empty group says nothing and never matches: a rule without conditions must not catch every message by accident.
  if (!results.length) return false;
  if (group.match === 'all') return results.every(Boolean);
  if (group.match === 'any') return results.some(Boolean);
  return !results.some(Boolean);
}

export function evaluateRules(rules: FilterRule[], input: FilterInput, ctx: FilterContext): FilterOutcome {
  const traceRules: FilterTraceRule[] = [];
  const actions: FilterAction[] = [];
  const matchedRuleIds: string[] = [];
  let score = 0;
  let forceJunk = false;
  let neverJunk = false;
  let silent = false;

  for (const rule of rules) {
    if (!rule.enabled) continue;
    if (rule.accountIds.length && !rule.accountIds.includes(input.accountId)) continue;
    const conditions: FilterTraceCondition[] = [];
    const matched = testGroup(rule.root, input, ctx, conditions);
    traceRules.push({ ruleId: rule.id, name: rule.name, matched, conditions, actions: matched ? rule.actions.map((a) => actionLabel(a, ctx.tagName)) : [] });
    if (!matched) continue;
    matchedRuleIds.push(rule.id);
    let stop = false;
    for (const action of rule.actions) {
      switch (action.type) {
        case 'score':
          score += Number(action.points) || 0;
          break;
        case 'junk':
          forceJunk = true;
          break;
        case 'notJunk':
          neverJunk = true;
          break;
        case 'silent':
          silent = true;
          break;
        case 'stop':
          stop = true;
          break;
        default:
          actions.push(action);
      }
    }
    if (stop) break;
  }

  score = Math.round(score * 100) / 100;
  const threshold = ctx.settings.spamThreshold;
  const byScore = score >= threshold && !(ctx.settings.trustContacts && input.senderKnown);
  const junk = !neverJunk && (forceJunk || byScore);
  const outcome: string[] = [];
  let effective = actions;
  if (junk) {
    outcome.push(forceJunk ? 'Junk: a rule says so.' : `Junk: ${score} spam points reach the threshold of ${threshold}.`);
    if (ctx.settings.spamAction === 'junk') {
      // Junk goes to the junk folder; rules that would file it elsewhere do not apply.
      effective = [...actions.filter((a) => !['move', 'archive', 'trash', 'copy'].includes(a.type)), { type: 'junk' }];
      outcome.push('Moved to the junk folder.');
      silent = true;
    } else if (ctx.settings.spamAction === 'tag') {
      effective = [...actions, { type: 'tag', keyword: '$Junk' }];
      outcome.push('Marked as junk, left where it is.');
    } else outcome.push('No automatic action for junk is set.');
  } else {
    if (neverJunk) outcome.push('Never junk: a rule protects this sender.');
    else if (score >= threshold) outcome.push(`${score} spam points, but the sender is in your contacts.`);
    else outcome.push(`Not junk: ${score} of ${threshold} spam points.`);
  }
  for (const action of effective) if (action.type !== 'junk') outcome.push(actionLabel(action, ctx.tagName));

  return {
    trace: { rules: traceRules, score, threshold, junk, learned: input.learned, outcome },
    actions: effective,
    score,
    junk,
    silent,
    matchedRuleIds,
  };
}

/** The reasons shown next to the spam score in the message list. */
export function spamReasons(trace: FilterTrace): string[] {
  return trace.rules.filter((r) => r.matched && r.actions.some((a) => /spam point|junk/i.test(a))).map((r) => r.name);
}
