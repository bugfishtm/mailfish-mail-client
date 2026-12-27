/*
 * Mailfish – checking a filter rule before it is stored. A rule runs on every arriving message,
 * so nothing malformed may get into the vault: the conditions and actions are rebuilt field by
 * field from what was sent, and anything unknown is refused with a message a person can read.
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { FILTER_FIELDS, OPS_BY_KIND } from './defaults';
import type { FilterAction, FilterCondition, FilterField, FilterGroup, FilterNode, FilterOp } from './types';

const MAX_DEPTH = 6;
const MAX_NODES = 300;
const MAX_ACTIONS = 30;
const MAX_VALUE = 4000;

/** IMAP keywords are atoms: no spaces, brackets, quotes or control characters. */
const KEYWORD = /^[\x21\x23\x24\x26-\x27\x2b-\x5b\x5e-\x7a\x7c\x7e]{1,64}$/;
const HEADER_NAME = /^[\x21-\x39\x3b-\x7e]{1,80}$/;

export class RuleError extends Error {}

const fail = (message: string): never => {
  throw new RuleError(message);
};

const text = (value: unknown, what: string, max: number): string => {
  if (typeof value !== 'string') return fail(`${what} must be text.`);
  if (value.length > max) return fail(`${what} is too long.`);
  if (/[\u0000\r\n]/.test(value)) return fail(`${what} must not contain line breaks.`);
  return value;
};

const id = (value: unknown, prefix: string, counter: { n: number }): string => (typeof value === 'string' && /^[\w-]{1,40}$/.test(value) ? value : `${prefix}${Date.now().toString(36)}${(counter.n++).toString(36)}`);

function checkCondition(node: Record<string, unknown>, counter: { n: number }): FilterCondition {
  const field = node.field as FilterField;
  const info = typeof field === 'string' && Object.prototype.hasOwnProperty.call(FILTER_FIELDS, field) ? FILTER_FIELDS[field] : fail('A condition looks at something Mailfish does not know.');
  const op = node.op as FilterOp;
  if (typeof op !== 'string' || !OPS_BY_KIND[info.kind].includes(op)) fail(`“${info.label}” cannot be compared that way.`);
  const value = node.value === undefined || node.value === null ? '' : text(node.value, 'The value of a condition', MAX_VALUE);
  const out: FilterCondition = { kind: 'condition', id: id(node.id, 'c', counter), field, op, value };
  if (field === 'header') {
    const header = text(node.header ?? '', 'The name of the header', 80).trim();
    if (!HEADER_NAME.test(header)) fail('Enter the name of the header the condition looks at, for example List-Id.');
    out.header = header;
  }
  if (info.kind === 'number' && value.trim() !== '' && !Number.isFinite(Number(value.replace(',', '.')))) fail(`“${info.label}” needs a number.`);
  if ((op === 'matches' || op === 'notMatches') && value) {
    try {
      new RegExp(value);
    } catch {
      fail(`“${value.slice(0, 60)}” is not a valid regular expression.`);
    }
  }
  if (node.caseSensitive === true) out.caseSensitive = true;
  return out;
}

function checkGroup(node: unknown, depth: number, counter: { n: number; nodes: number }): FilterGroup {
  if (!node || typeof node !== 'object') return fail('The conditions of the rule are missing.');
  const group = node as Record<string, unknown>;
  if (group.kind !== 'group' || !Array.isArray(group.children)) return fail('The conditions of the rule are damaged.');
  if (depth > MAX_DEPTH) return fail('The groups of this rule are nested too deeply.');
  const match = group.match === 'any' || group.match === 'none' ? group.match : group.match === 'all' ? 'all' : fail('A group must apply when all, at least one or none of its conditions apply.');
  const children: FilterNode[] = [];
  for (const child of group.children as unknown[]) {
    if (++counter.nodes > MAX_NODES) return fail('This rule has too many conditions.');
    if (!child || typeof child !== 'object') return fail('The conditions of the rule are damaged.');
    const kind = (child as Record<string, unknown>).kind;
    if (kind === 'group') children.push(checkGroup(child, depth + 1, counter));
    else if (kind === 'condition') children.push(checkCondition(child as Record<string, unknown>, counter));
    else return fail('The conditions of the rule are damaged.');
  }
  return { kind: 'group', id: id(group.id, 'g', counter), match, children };
}

function checkAction(raw: unknown): FilterAction {
  if (!raw || typeof raw !== 'object') return fail('An action of the rule is damaged.');
  const action = raw as Record<string, unknown>;
  switch (action.type) {
    case 'move':
    case 'copy': {
      const folder = text(action.folder, 'The folder of an action', 500);
      if (!folder.trim()) return fail('Choose the folder the message goes to.');
      return { type: action.type, folder };
    }
    case 'tag': {
      const keyword = text(action.keyword, 'The tag of an action', 64);
      if (!KEYWORD.test(keyword)) return fail('Choose the tag the rule adds.');
      return { type: 'tag', keyword };
    }
    case 'score': {
      const points = Number(action.points);
      if (!Number.isFinite(points) || Math.abs(points) > 1000) return fail('Spam points must be a number.');
      return { type: 'score', points };
    }
    case 'archive':
    case 'markRead':
    case 'flag':
    case 'junk':
    case 'notJunk':
    case 'trash':
    case 'delete':
    case 'silent':
    case 'stop':
      return { type: action.type };
    default:
      return fail('The rule contains an action Mailfish does not know.');
  }
}

/** Returns a clean copy of the conditions and actions, or throws a RuleError that says what is wrong. */
export function checkRule(root: unknown, actions: unknown): { root: FilterGroup; actions: FilterAction[] } {
  if (!Array.isArray(actions)) return fail('The actions of the rule are missing.');
  if (!actions.length) return fail('A rule needs at least one action.');
  if (actions.length > MAX_ACTIONS) return fail('This rule has too many actions.');
  const counter = { n: 0, nodes: 0 };
  return { root: checkGroup(root, 1, counter), actions: actions.map(checkAction) };
}
