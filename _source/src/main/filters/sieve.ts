/*
 * Mailfish – exports filter rules as a Sieve script (RFC 5228), the language mail servers use
 * for filtering. Rules that live on the server also work while Mailfish is closed. Not every
 * Mailfish condition exists in Sieve; rules that cannot be expressed are listed as comments.
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import type { AddressList, FilterAction, FilterCondition, FilterGroup, FilterRule } from '../../shared/types';

class Unsupported extends Error {}

function quote(text: string): string {
  return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function stringList(values: string[]): string {
  return values.length === 1 ? quote(values[0]) : `[${values.map(quote).join(', ')}]`;
}

export function rulesToSieve(rules: FilterRule[], lists: AddressList[], folders: { junk: string; trash: string; archive: string }): string {
  const required = new Set<string>();
  const blocks: string[] = [];
  const skipped: string[] = [];
  // Sieve compares without regard to case unless told otherwise; a condition that minds the case says so.
  const exact = (c: FilterCondition): string => (c.caseSensitive ? ':comparator "i;octet" ' : '');

  const header = (names: string[], c: FilterCondition): string => {
    const not = ['notContains', 'isNot', 'notMatches', 'notExists'].includes(c.op) ? 'not ' : '';
    switch (c.op) {
      case 'contains':
      case 'notContains':
        return `${not}header ${exact(c)}:contains ${stringList(names)} ${quote(c.value)}`;
      case 'is':
      case 'isNot':
        return `${not}header ${exact(c)}:is ${stringList(names)} ${quote(c.value)}`;
      case 'startsWith':
        return `header ${exact(c)}:matches ${stringList(names)} ${quote(`${c.value.replace(/[*?\\]/g, '\\$&')}*`)}`;
      case 'endsWith':
        return `header ${exact(c)}:matches ${stringList(names)} ${quote(`*${c.value.replace(/[*?\\]/g, '\\$&')}`)}`;
      case 'matches':
      case 'notMatches':
        required.add('regex');
        return `${not}header ${exact(c)}:regex ${stringList(names)} ${quote(c.value)}`;
      case 'exists':
      case 'notExists':
        return `${not}exists ${stringList(names)}`;
      default:
        throw new Unsupported(`"${c.op}" on a header`);
    }
  };

  const address = (names: string[], c: FilterCondition): string => {
    const not = ['notContains', 'isNot', 'notMatches', 'notInList'].includes(c.op) ? 'not ' : '';
    switch (c.op) {
      case 'contains':
      case 'notContains':
        return `${not}address ${exact(c)}:contains ${stringList(names)} ${quote(c.value)}`;
      case 'is':
      case 'isNot':
        return `${not}address :is ${stringList(names)} ${quote(c.value)}`;
      case 'endsWith':
        return `address :matches ${stringList(names)} ${quote(`*${c.value.replace(/[*?\\]/g, '\\$&')}`)}`;
      case 'matches':
      case 'notMatches':
        required.add('regex');
        return `${not}address ${exact(c)}:regex ${stringList(names)} ${quote(c.value)}`;
      case 'inList':
      case 'notInList': {
        const list = lists.find((l) => l.id === c.value);
        if (!list || !list.entries.length) throw new Unsupported('an empty address list');
        const patterns = list.entries.map((e) => (e.startsWith('@') ? `*${e}` : e.includes('@') ? e : `*@${e}`));
        return `${not}address :matches ${stringList(names)} ${stringList(patterns)}`;
      }
      default:
        throw new Unsupported(`"${c.op}" on an address`);
    }
  };

  const condition = (c: FilterCondition): string => {
    switch (c.field) {
      case 'from':
        return address(['from'], c);
      case 'to':
        return address(['to'], c);
      case 'cc':
        return address(['cc'], c);
      case 'recipients':
        return address(['to', 'cc'], c);
      case 'replyTo':
        return address(['reply-to'], c);
      case 'subject':
        return header(['subject'], c);
      case 'listId':
        return header(['list-id'], c);
      case 'header':
        if (!c.header?.trim()) throw new Unsupported('a header without a name');
        return header([c.header.trim()], c);
      case 'body': {
        required.add('body');
        const not = c.op === 'notContains' || c.op === 'notMatches' ? 'not ' : '';
        if (c.op === 'contains' || c.op === 'notContains') return `${not}body :text ${exact(c)}:contains ${quote(c.value)}`;
        if (c.op === 'matches' || c.op === 'notMatches') {
          required.add('regex');
          return `${not}body :text ${exact(c)}:regex ${quote(c.value)}`;
        }
        throw new Unsupported(`"${c.op}" on the message text`);
      }
      case 'size': {
        const kb = Math.max(0, Math.round(Number.parseFloat(c.value.replace(',', '.')) || 0));
        if (c.op === 'gt') return `size :over ${kb}K`;
        if (c.op === 'lt') return `size :under ${kb}K`;
        throw new Unsupported('an exact size');
      }
      case 'serverSpamFlag':
        return `${c.op === 'isFalse' ? 'not ' : ''}anyof (header :contains "x-spam-flag" "YES", header :matches "x-spam-status" "Yes*")`;
      case 'spf':
      case 'dkim':
      case 'dmarc':
        return `${c.op === 'isNot' ? 'not ' : ''}header :contains "authentication-results" ${quote(`${c.field}=${c.value}`)}`;
      case 'priority':
        if (c.op === 'is') return `header :contains "x-priority" ${quote(c.value)}`;
        throw new Unsupported('a priority range');
      default:
        throw new Unsupported(`the condition "${c.field}"`);
    }
  };

  const group = (g: FilterGroup): string => {
    const parts = g.children.map((child) => (child.kind === 'group' ? group(child) : condition(child)));
    if (!parts.length) throw new Unsupported('a rule without conditions');
    if (parts.length === 1) return g.match === 'none' ? `not ${parts[0]}` : parts[0];
    const joined = parts.join(',\n        ');
    if (g.match === 'all') return `allof (${joined})`;
    if (g.match === 'any') return `anyof (${joined})`;
    return `not anyof (${joined})`;
  };

  const action = (a: FilterAction): string[] => {
    switch (a.type) {
      case 'move':
        required.add('fileinto');
        return [`fileinto ${quote(a.folder)};`];
      case 'copy':
        required.add('fileinto');
        required.add('copy');
        return [`fileinto :copy ${quote(a.folder)};`];
      case 'archive':
        required.add('fileinto');
        return [`fileinto ${quote(folders.archive)};`];
      case 'junk':
        required.add('fileinto');
        return [`fileinto ${quote(folders.junk)};`];
      case 'trash':
        required.add('fileinto');
        return [`fileinto ${quote(folders.trash)};`];
      case 'markRead':
        required.add('imap4flags');
        return ['addflag "\\\\Seen";'];
      case 'flag':
        required.add('imap4flags');
        return ['addflag "\\\\Flagged";'];
      case 'tag':
        required.add('imap4flags');
        return [`addflag ${quote(a.keyword)};`];
      case 'delete':
        return ['discard;'];
      case 'stop':
        return ['stop;'];
      case 'notJunk':
        return ['keep;', 'stop;'];
      case 'silent':
        return [];
      case 'score':
        throw new Unsupported('spam points (they only exist inside Mailfish)');
    }
  };

  for (const rule of rules) {
    if (!rule.enabled) continue;
    const needed = [...required];
    try {
      const test = group(rule.root);
      // Flags must be set before the message is filed, or the filed copy does not carry them.
      const order = (a: FilterAction): number => (['markRead', 'flag', 'tag'].includes(a.type) ? 0 : a.type === 'stop' ? 2 : 1);
      const lines = [...rule.actions].sort((a, b) => order(a) - order(b)).flatMap(action);
      if (!lines.length) throw new Unsupported('a rule without actions');
      blocks.push(`# ${rule.name.replace(/[\r\n]+/g, ' ')}\nif ${test} {\n    ${lines.join('\n    ')}\n}`);
    } catch (err) {
      if (!(err instanceof Unsupported)) throw err;
      // What a rule that is left out would have needed is not required from the server.
      required.clear();
      for (const name of needed) required.add(name);
      skipped.push(`# Not exported: "${rule.name.replace(/[\r\n]+/g, ' ')}" – Sieve cannot express ${err.message}.`);
    }
  }

  const head = ['# Sieve script exported from Mailfish', `# ${blocks.length} rule${blocks.length === 1 ? '' : 's'} exported, ${skipped.length} left out.`];
  const requires = required.size ? `require [${[...required].sort().map(quote).join(', ')}];` : '';
  return [head.join('\n'), requires, ...blocks, skipped.join('\n')].filter(Boolean).join('\n\n') + '\n';
}
