/*
 * Mailfish – offline tests of the filters: every condition and action of the rule engine,
 * the built-in rules, the requests of the user interface, the check of a rule before it is
 * stored, the learning filter and the Sieve export.
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { assert, deepEqual, equal, excludes, group, includes, rejects, test } from './harness';
import { MASTER, addAccount, closeEngine, findPlaintext, lazy, seedMessage, unlockedEngine } from './unit-helpers';
import type { AddressList, FilterAction, FilterCondition, FilterField, FilterGroup, FilterNode, FilterOp, FilterRule, FilterSettings, MessageMeta } from '../src/shared/types';
import { DEFAULT_FILTER_SETTINGS, FILTER_FIELDS, OPS_BY_KIND, actionLabel, builtinRules, condition, group as nodes } from '../src/shared/defaults';
import { RuleError, checkRule } from '../src/shared/rules';
import { evaluateRules, matchesList, matchesListEntry, rulesNeedContent, spamReasons, testCondition, type FilterContext, type FilterInput } from '../src/main/filters/engine';
import { tokenize } from '../src/main/filters/bayes';
import { rulesToSieve } from '../src/main/filters/sieve';

const DAY = 86400000;
const NOW = Date.UTC(2026, 5, 15, 12, 0, 0);

const LISTS: AddressList[] = [
  { id: 'list-block', name: 'Block list', kind: 'block', entries: ['spammer@bad.example', '@shop.example'] },
  { id: 'list-allow', name: 'Allow list', kind: 'allow', entries: ['friend@good.example'] },
  { id: 'list-team', name: 'Colleagues', kind: 'custom', entries: ['*@corp.example', 'me@example.org', 'other.example'] },
  { id: 'list-empty', name: 'Nobody', kind: 'custom', entries: [] },
];

function settings(patch: Partial<FilterSettings> = {}): FilterSettings {
  return { ...DEFAULT_FILTER_SETTINGS, ...patch };
}

function context(patch: Partial<FilterSettings> = {}): FilterContext {
  return { lists: LISTS, settings: settings(patch) };
}

function richMeta(patch: Partial<MessageMeta> = {}): MessageMeta {
  return {
    uid: 7,
    messageId: 'id-7@shop.example',
    inReplyTo: '',
    references: [],
    subject: 'Your Invoice 4711 is ready',
    from: [{ name: 'Billing Team', address: 'billing@shop.example' }],
    to: [{ name: 'Me Myself', address: 'me@example.org' }],
    cc: [{ name: 'The Boss', address: 'boss@corp.example' }],
    bcc: [],
    replyTo: [{ name: 'Answer Desk', address: 'answers@other.example' }],
    date: NOW - 3 * DAY,
    received: NOW - 3 * DAY,
    size: 20992,
    flags: ['\\Seen', '$Important', 'project-x'],
    attachments: 2,
    preview: 'Dear customer',
    listId: 'news.lists.shop.example',
    auth: { spf: 'pass', dkim: 'fail', dmarc: '', server: 'mx.example.org' },
    priority: 1,
    cached: true,
    serverSpam: { flag: true, score: 7.5 },
    ...patch,
  };
}

const RICH_TEXT = 'Dear customer,\nplease pay the invoice until Friday.\nKind regards';

function rich(patch: Partial<FilterInput> = {}, metaPatch: Partial<MessageMeta> = {}): FilterInput {
  return {
    accountId: 'acc-1',
    meta: richMeta(metaPatch),
    content: {
      headers: [
        { name: 'X-Mailer', value: 'BulkSender 2.0' },
        { name: 'List-Id', value: '<news.lists.shop.example>' },
        { name: 'Subject', value: 'Your Invoice 4711 is ready' },
        { name: 'Received', value: 'from a by b' },
      ],
      text: RICH_TEXT,
      links: [
        { url: 'https://evil.example/login', text: 'https://shop.example', mismatch: true },
        { url: 'https://shop.example/a', text: 'our shop', mismatch: false },
      ],
      remoteImages: 3,
      attachments: [
        { filename: 'invoice.pdf', mimeType: 'application/pdf' },
        { filename: 'Setup.EXE', mimeType: 'application/x-msdownload' },
      ],
    },
    senderKnown: true,
    learned: 97,
    now: NOW,
    ...patch,
  };
}

/** A message about which nothing can be said: every text is empty, nothing is attached. */
function bare(): FilterInput {
  return {
    accountId: 'acc-1',
    meta: richMeta({ subject: '', from: [], to: [], cc: [], replyTo: [], flags: ['\\Seen'], listId: '', attachments: 0, auth: undefined, priority: 0, serverSpam: undefined, size: 0 }),
    content: { headers: [], text: '', links: [], remoteImages: 0, attachments: [] },
    senderKnown: false,
    learned: -1,
    now: NOW,
  };
}

type Case = [field: FilterField, op: FilterOp, value: string, expected: boolean, input?: 'rich' | 'bare' | 'spoof', extra?: Partial<FilterCondition>];

/** The rich message with a sender whose display name shows another address. */
function spoofed(): FilterInput {
  return rich({}, { from: [{ name: 'service@paypal.com', address: 'billing@evil.example' }] });
}

function addressCases(field: FilterField, name: string, address: string, inList: string, notInList: string): Case[] {
  const domain = address.slice(address.indexOf('@'));
  return [
    [field, 'contains', name.toUpperCase(), true],
    [field, 'contains', 'zzz-not-there', false],
    [field, 'notContains', 'zzz-not-there', true],
    [field, 'notContains', domain, false],
    [field, 'is', address.toUpperCase(), true],
    [field, 'is', address.slice(0, 4), false],
    [field, 'isNot', 'somebody@else.example', true],
    [field, 'isNot', address, false],
    [field, 'endsWith', domain.toUpperCase(), true],
    [field, 'endsWith', '@elsewhere.example', false],
    [field, 'matches', `<.+${domain.replace(/\./g, '\\.')}>$`, true],
    [field, 'matches', '^\\d+$', false],
    [field, 'notMatches', '^\\d+$', true],
    [field, 'notMatches', domain.slice(1), false],
    [field, 'inList', inList, true],
    [field, 'inList', notInList, false],
    [field, 'notInList', notInList, true],
    [field, 'notInList', inList, false],
  ];
}

function textCases(field: FilterField, s: { contains: string; is: string; starts: string; ends: string; regex: string }, extra?: Partial<FilterCondition>): Case[] {
  const missing = extra?.header ? { header: 'X-Not-There' } : extra;
  return [
    [field, 'contains', s.contains.toUpperCase(), true, 'rich', extra],
    [field, 'contains', 'zzz-not-there', false, 'rich', extra],
    [field, 'notContains', 'zzz-not-there', true, 'rich', extra],
    [field, 'notContains', s.contains, false, 'rich', extra],
    [field, 'is', s.is.toUpperCase(), true, 'rich', extra],
    [field, 'is', `${s.is} and more`, false, 'rich', extra],
    [field, 'isNot', `${s.is} and more`, true, 'rich', extra],
    [field, 'isNot', s.is, false, 'rich', extra],
    [field, 'startsWith', s.starts.toUpperCase(), true, 'rich', extra],
    [field, 'startsWith', 'zzz', false, 'rich', extra],
    [field, 'endsWith', s.ends.toUpperCase(), true, 'rich', extra],
    [field, 'endsWith', 'zzz', false, 'rich', extra],
    [field, 'matches', s.regex, true, 'rich', extra],
    [field, 'matches', '^zzz\\d{9}$', false, 'rich', extra],
    [field, 'notMatches', '^zzz\\d{9}$', true, 'rich', extra],
    [field, 'notMatches', s.regex, false, 'rich', extra],
    [field, 'exists', '', true, 'rich', extra],
    [field, 'exists', '', false, 'bare', missing],
    [field, 'notExists', '', true, 'bare', missing],
    [field, 'notExists', '', false, 'rich', extra],
  ];
}

function numberCases(field: FilterField, below: string, exact: string, above: string): Case[] {
  return [
    [field, 'gt', below, true],
    [field, 'gt', exact, false],
    [field, 'lt', above, true],
    [field, 'lt', exact, false],
    [field, 'is', exact, true],
    [field, 'is', below, false],
  ];
}

const RAW_HEADERS = 'X-Mailer: BulkSender 2.0\nList-Id: <news.lists.shop.example>\nSubject: Your Invoice 4711 is ready\nReceived: from a by b';

const CASES: Case[] = [
  ...addressCases('from', 'Billing Team', 'billing@shop.example', 'list-block', 'list-allow'),
  ...addressCases('to', 'Me Myself', 'me@example.org', 'list-team', 'list-block'),
  ...addressCases('cc', 'The Boss', 'boss@corp.example', 'list-team', 'list-allow'),
  ...addressCases('recipients', 'The Boss', 'boss@corp.example', 'list-team', 'list-empty'),
  ...addressCases('replyTo', 'Answer Desk', 'answers@other.example', 'list-team', 'list-block'),
  ...textCases('subject', { contains: 'invoice 4711', is: 'your invoice 4711 is ready', starts: 'your inv', ends: 'is ready', regex: 'invoice \\d{4}' }),
  ...textCases('body', { contains: 'please pay', is: RICH_TEXT, starts: 'dear customer', ends: 'kind regards', regex: 'pay the \\w+ until' }),
  ...textCases('header', { contains: 'bulksender', is: 'bulksender 2.0', starts: 'bulk', ends: '2.0', regex: '^bulk\\w+ \\d' }, { header: 'x-mailer' }),
  ...textCases('rawHeaders', { contains: 'list-id: <news', is: RAW_HEADERS, starts: 'x-mailer:', ends: 'from a by b', regex: 'list-id: <news\\.lists' }),
  ...textCases('attachmentName', { contains: '.pdf', is: 'setup.exe', starts: 'inv', ends: '.exe', regex: '\\.exe$' }),
  ...textCases('attachmentType', { contains: 'pdf', is: 'application/pdf', starts: 'application/', ends: 'msdownload', regex: '^application/x-' }),
  ...textCases('listId', { contains: 'lists.shop', is: 'news.lists.shop.example', starts: 'news', ends: 'shop.example', regex: '^news\\.' }),
  ...textCases('keyword', { contains: 'project', is: '$important', starts: 'proj', ends: '-x', regex: '^\\$imp' }),
  ...numberCases('size', '20', '20,5', '21'),
  ...numberCases('ageDays', '2', '3', '4'),
  ...numberCases('attachmentCount', '1', '2', '3'),
  ...numberCases('linkCount', '1', '2', '3'),
  ...numberCases('remoteImages', '2', '3', '4'),
  ...numberCases('serverSpamScore', '7', '7.5', '8'),
  ...numberCases('learned', '92', '97', '98'),
  ...numberCases('priority', '0', '1', '2'),
  ['senderKnown', 'isTrue', '', true],
  ['senderKnown', 'isFalse', '', false],
  ['senderKnown', 'isTrue', '', false, 'bare'],
  ['senderKnown', 'isFalse', '', true, 'bare'],
  ['nameSpoof', 'isTrue', '', false],
  ['nameSpoof', 'isFalse', '', true],
  ['nameSpoof', 'isTrue', '', true, 'spoof'],
  ['nameSpoof', 'isFalse', '', false, 'spoof'],
  ['serverSpamFlag', 'isTrue', '', true],
  ['serverSpamFlag', 'isFalse', '', false],
  ['serverSpamFlag', 'isTrue', '', false, 'bare'],
  ['serverSpamFlag', 'isFalse', '', true, 'bare'],
  ['replyToDiffers', 'isTrue', '', true],
  ['replyToDiffers', 'isFalse', '', false],
  ['replyToDiffers', 'isTrue', '', false, 'bare'],
  ['replyToDiffers', 'isFalse', '', true, 'bare'],
  ['linkMismatch', 'isTrue', '', true],
  ['linkMismatch', 'isFalse', '', false],
  ['linkMismatch', 'isTrue', '', false, 'bare'],
  ['linkMismatch', 'isFalse', '', true, 'bare'],
  ['spf', 'is', 'PASS', true],
  ['spf', 'is', 'fail', false],
  ['spf', 'isNot', 'fail', true],
  ['spf', 'isNot', 'pass', false],
  ['dkim', 'is', 'fail', true],
  ['dkim', 'is', 'pass', false],
  ['dkim', 'isNot', 'pass', true],
  ['dkim', 'isNot', 'fail', false],
  // No verdict in the message counts as "none".
  ['dmarc', 'is', 'none', true],
  ['dmarc', 'is', 'fail', false],
  ['dmarc', 'isNot', 'fail', true],
  ['dmarc', 'isNot', 'none', false],
];

function rule(id: string, root: FilterGroup, actions: FilterAction[], patch: Partial<FilterRule> = {}): FilterRule {
  return { id, name: `Rule ${id}`, enabled: true, accountIds: [], root, actions, notes: '', matchCount: 0, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', ...patch };
}

const always = (): FilterGroup => nodes('all', [condition('subject', 'exists')]);
const never = (): FilterGroup => nodes('all', [condition('subject', 'contains', 'zzz-not-there')]);

/** JSON with sorted keys: two values are the same when this text is. */
function canon(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) : v));
}

/* ------------------------------------------------------------------ */

group('Filters – conditions');

test('every field has a case for every operator of its kind, matching and not matching', () => {
  const missing: string[] = [];
  for (const [field, info] of Object.entries(FILTER_FIELDS) as [FilterField, (typeof FILTER_FIELDS)[FilterField]][]) {
    for (const op of OPS_BY_KIND[info.kind]) {
      for (const expected of [true, false]) {
        if (!CASES.some((c) => c[0] === field && c[1] === op && c[3] === expected)) missing.push(`${field} ${op} → ${expected}`);
      }
    }
  }
  deepEqual(missing, [], 'combinations without a test case');
  assert(Object.keys(FILTER_FIELDS).length >= 29, 'the vocabulary lists all fields');
});

test('every field with every operator gives the expected answer', () => {
  const wrong: string[] = [];
  const ctx = context();
  for (const [field, op, value, expected, which, extra] of CASES) {
    const result = testCondition(condition(field, op, value, extra ?? {}), which === 'bare' ? bare() : which === 'spoof' ? spoofed() : rich(), ctx);
    if (result.matched !== expected) wrong.push(`${field}${extra?.header ? `[${extra.header}]` : ''} ${op} ${JSON.stringify(value)} on the ${which ?? 'rich'} message: expected ${expected}, got ${result.matched} (looked at ${JSON.stringify(result.actual)})`);
    if (typeof result.actual !== 'string') wrong.push(`${field} ${op}: no text about what was looked at`);
  }
  deepEqual(wrong, [], 'conditions with the wrong answer');
});

test('an operator that does not belong to the kind of a field never matches by accident', () => {
  const ctx = context();
  equal(testCondition(condition('size', 'contains', '20'), rich(), ctx).matched, false, 'text operator on a number');
  equal(testCondition(condition('subject', 'gt', '1'), rich(), ctx).matched, false, 'number operator on a text');
  equal(testCondition(condition('subject', 'inList', 'list-block'), rich(), ctx).matched, false, 'list operator on a text');
  equal(testCondition({ kind: 'condition', id: 'x', field: 'nonsense' as FilterField, op: 'contains', value: 'a' }, rich(), ctx).matched, false, 'unknown field');
  equal(testCondition({ kind: 'condition', id: 'x', field: 'nonsense' as FilterField, op: 'contains', value: 'a' }, rich(), ctx).actual, 'unknown field', 'unknown field says so');
});

test('comparisons ignore case unless the condition asks for it', () => {
  const ctx = context();
  const check = (op: FilterOp, value: string, caseSensitive: boolean): boolean => testCondition(condition('subject', op, value, { caseSensitive }), rich(), ctx).matched;
  equal(check('contains', 'INVOICE', false), true, 'contains, any case');
  equal(check('contains', 'INVOICE', true), false, 'contains, exact case, wrong');
  equal(check('contains', 'Invoice', true), true, 'contains, exact case, right');
  equal(check('notContains', 'INVOICE', true), true, 'notContains follows the same rule');
  equal(check('is', 'your invoice 4711 is ready', true), false, 'is, exact case, wrong');
  equal(check('is', 'Your Invoice 4711 is ready', true), true, 'is, exact case, right');
  equal(check('isNot', 'your invoice 4711 is ready', true), true, 'isNot, exact case');
  equal(check('startsWith', 'your', true), false, 'startsWith, exact case, wrong');
  equal(check('startsWith', 'Your', true), true, 'startsWith, exact case, right');
  equal(check('endsWith', 'READY', true), false, 'endsWith, exact case, wrong');
  equal(check('endsWith', 'ready', true), true, 'endsWith, exact case, right');
  equal(check('matches', '^your invoice', false), true, 'regular expression, any case');
  equal(check('matches', '^your invoice', true), false, 'regular expression, exact case, wrong');
  equal(check('matches', '^Your Invoice', true), true, 'regular expression, exact case, right');
  equal(check('notMatches', '^your invoice', true), true, 'notMatches, exact case');
  equal(testCondition(condition('header', 'contains', 'bulksender', { header: 'X-MAILER', caseSensitive: true }), rich(), ctx).matched, false, 'header value, exact case');
  equal(testCondition(condition('header', 'contains', 'BulkSender', { header: 'X-MAILER', caseSensitive: true }), rich(), ctx).matched, true, 'header names never depend on case');
});

test('empty values, broken patterns and numbers that are no numbers do not match', () => {
  const ctx = context();
  equal(testCondition(condition('subject', 'contains', ''), rich(), ctx).matched, false, 'contains nothing');
  equal(testCondition(condition('subject', 'startsWith', ''), rich(), ctx).matched, false, 'starts with nothing');
  equal(testCondition(condition('subject', 'endsWith', ''), rich(), ctx).matched, false, 'ends with nothing');
  equal(testCondition(condition('subject', 'matches', ''), rich(), ctx).matched, false, 'empty pattern');
  equal(testCondition(condition('subject', 'matches', '(unclosed'), rich(), ctx).matched, false, 'broken pattern');
  equal(testCondition(condition('body', 'matches', '[a-'), rich(), ctx).matched, false, 'broken pattern on the text');
  equal(testCondition(condition('size', 'gt', 'big'), rich(), ctx).matched, false, 'no number');
  equal(testCondition(condition('size', 'is', ''), rich(), ctx).matched, false, 'empty number');
  equal(testCondition(condition('subject', 'is', '  your invoice 4711 is ready  '), rich(), ctx).matched, true, '"is" ignores surrounding spaces');
  equal(testCondition(condition('from', 'is', '  billing@shop.example '), rich(), ctx).matched, true, 'address "is" ignores surrounding spaces');
});

test('a regular expression only looks at the first 20000 characters of a text', () => {
  const ctx = context();
  const input = rich();
  input.content!.text = `${'filler '.repeat(3000)}NEEDLE-AT-THE-END`;
  assert(input.content!.text.indexOf('NEEDLE') > 20000, 'the needle lies behind the limit');
  equal(testCondition(condition('body', 'contains', 'needle-at-the-end'), input, ctx).matched, true, 'plain search reads everything');
  equal(testCondition(condition('body', 'matches', 'NEEDLE-AT'), input, ctx).matched, false, 'the pattern does not');
  equal(testCondition(condition('body', 'matches', '^filler filler'), input, ctx).matched, true, 'the beginning is searched');
});

test('what is not downloaded is not guessed', () => {
  const ctx = context();
  const input = rich({ content: undefined });
  const look = (field: FilterField, op: FilterOp, value = '', extra: Partial<FilterCondition> = {}) => testCondition(condition(field, op, value, extra), input, ctx);
  deepEqual(look('body', 'contains', 'pay'), { matched: false, actual: 'message text not downloaded' }, 'body');
  deepEqual(look('body', 'notContains', 'pay'), { matched: false, actual: 'message text not downloaded' }, 'body, negative');
  deepEqual(look('rawHeaders', 'contains', 'x-mailer'), { matched: false, actual: 'headers not downloaded' }, 'all headers');
  deepEqual(look('header', 'exists', '', { header: 'X-Mailer' }), { matched: false, actual: 'headers not downloaded' }, 'a header');
  deepEqual(look('header', 'contains', 'x', { header: '  ' }), { matched: false, actual: 'no header name given' }, 'a header without a name');
  equal(look('header', 'contains', 'lists.shop', { header: 'List-ID' }).matched, true, 'List-Id is known from the list');
  equal(look('header', 'startsWith', 'your invoice', { header: 'Subject' }).matched, true, 'Subject is known from the list');
  deepEqual(look('linkCount', 'gt', '0'), { matched: false, actual: 'message text not downloaded' }, 'links');
  deepEqual(look('remoteImages', 'lt', '5'), { matched: false, actual: 'message text not downloaded' }, 'pictures');
  deepEqual(look('linkMismatch', 'isTrue'), { matched: false, actual: 'message text not downloaded' }, 'link mismatch');
  equal(look('linkMismatch', 'isFalse').matched, true, 'no known mismatch');
  equal(look('attachmentName', 'contains', 'pdf').matched, false, 'attachment name');
  equal(look('attachmentName', 'notContains', 'pdf').matched, true, 'attachment name, negative');
  equal(look('attachmentType', 'matches', 'pdf').matched, false, 'attachment type');
  equal(look('attachmentType', 'notMatches', 'pdf').matched, true, 'attachment type, negative');
  // The number of attachments is known from the structure the server reports.
  equal(look('attachmentCount', 'is', '2').matched, true, 'attachment count from the list');
});

test('missing signals: no server score, nothing learned, no priority, no date', () => {
  const ctx = context();
  deepEqual(testCondition(condition('serverSpamScore', 'lt', '100'), bare(), ctx), { matched: false, actual: 'not available' }, 'no score of the server');
  deepEqual(testCondition(condition('serverSpamScore', 'gt', '-100'), rich({}, { serverSpam: { flag: false, score: null } }), ctx), { matched: false, actual: 'not available' }, 'flag without score');
  deepEqual(testCondition(condition('learned', 'lt', '8'), bare(), ctx), { matched: false, actual: 'not enough learned yet' }, 'learning filter not ready');
  equal(testCondition(condition('learned', 'gt', '-1'), bare(), ctx).matched, false, 'not ready is not "above -1"');
  equal(testCondition(condition('learned', 'is', '0'), rich({ learned: 0 }), ctx).matched, true, 'a probability of zero is a result');
  equal(testCondition(condition('priority', 'is', '3'), bare(), ctx).matched, true, 'no priority header counts as normal');
  equal(testCondition(condition('priority', 'is', '5'), rich({}, { priority: 5 }), ctx).matched, true, 'lowest priority');
  equal(testCondition(condition('ageDays', 'is', '10'), rich({}, { date: 0, received: NOW - 10 * DAY }), ctx).matched, true, 'age from the day of arrival when there is no Date');
  equal(testCondition(condition('size', 'is', '20.5'), rich(), ctx).actual, '20.5 KB', 'size in KB');
  equal(testCondition(condition('ageDays', 'gt', '1'), rich(), ctx).actual, '3 days', 'age in days');
});

test('display-name spoofing and replies to another domain', () => {
  const ctx = context();
  const spoof = (name: string, address: string): boolean => testCondition(condition('nameSpoof', 'isTrue'), rich({}, { from: [{ name, address }] }), ctx).matched;
  equal(spoof('service@paypal.com', 'x@evil.example'), true, 'another address in the name');
  equal(spoof('PayPal <service@paypal.com>', 'x@evil.example'), true, 'another address inside the name');
  equal(spoof('service@mail.paypal.com', 'x@paypal.com'), false, 'same organisation');
  equal(spoof('Jane Doe', 'jane@evil.example'), false, 'an ordinary name');
  equal(spoof('', 'jane@evil.example'), false, 'no name');
  const differs = (from: string, reply: string | null): boolean => testCondition(condition('replyToDiffers', 'isTrue'), rich({}, { from: [{ name: '', address: from }], replyTo: reply ? [{ name: '', address: reply }] : [] }), ctx).matched;
  equal(differs('a@shop.example', 'b@other.example'), true, 'other domain');
  equal(differs('a@news.shop.example', 'b@shop.example'), false, 'sub-domain of the same domain');
  equal(differs('a@shop.co.uk', 'b@other.co.uk'), true, 'two companies under co.uk');
  equal(differs('a@mail.shop.co.uk', 'b@shop.co.uk'), false, 'same company under co.uk');
  equal(differs('a@shop.example', null), false, 'no Reply-To');
  equal(testCondition(condition('replyToDiffers', 'isTrue'), rich(), ctx).actual, 'answers@other.example / billing@shop.example', 'shows both addresses');
});

test('address lists: addresses, domains and wildcards', () => {
  equal(matchesListEntry('Friend@Good.Example', 'friend@good.example'), true, 'exact address, any case');
  equal(matchesListEntry('friend@good.example', 'other@good.example'), false, 'another address');
  equal(matchesListEntry('a@shop.example', '@shop.example'), true, '@domain');
  equal(matchesListEntry('a@mail.shop.example', '@shop.example'), false, '@domain does not include sub-domains');
  equal(matchesListEntry('a@notshop.example', '@shop.example'), false, '@domain is not a suffix of a longer name');
  equal(matchesListEntry('a@shop.example', 'shop.example'), true, 'bare domain');
  equal(matchesListEntry('a@mail.shop.example', 'shop.example'), false, 'bare domain is exact');
  equal(matchesListEntry('a@mail.shop.example', '*@*.shop.example'), true, 'wildcard for sub-domains');
  equal(matchesListEntry('a@shop.example', '*@*.shop.example'), false, 'wildcard needs the dot');
  equal(matchesListEntry('newsletter-17@shop.example', 'newsletter-*@shop.example'), true, 'wildcard in the name');
  equal(matchesListEntry('ab@shop.example', 'a?@shop.example'), true, '? stands for one character');
  equal(matchesListEntry('abc@shop.example', 'a?@shop.example'), false, '? stands for exactly one');
  equal(matchesListEntry('a+b@shop.example', 'a+b@*.example'), true, 'other characters are literal');
  equal(matchesListEntry('aab@shop.example', 'a+b@*.example'), false, '+ is no repetition');
  equal(matchesListEntry('axshop.example', '*@shop.example'), false, 'the dot is literal and the @ required');
  equal(matchesListEntry('', '@shop.example'), false, 'no address');
  equal(matchesListEntry('a@shop.example', '  '), false, 'empty entry');
  equal(matchesList('a@shop.example', undefined), false, 'a list that does not exist');
  equal(matchesList('a@shop.example', LISTS[3]), false, 'an empty list');
  equal(matchesList('x@corp.example', LISTS[2]), true, 'one entry is enough');
  equal(testCondition(condition('from', 'inList', 'list-gone'), rich(), context()).matched, false, 'a deleted list matches nobody');
  equal(testCondition(condition('from', 'notInList', 'list-gone'), rich(), context()).matched, true, 'and everybody is "not in it"');
});

test('rules say whether they need the downloaded message', () => {
  equal(rulesNeedContent([rule('a', nodes('all', [condition('subject', 'contains', 'x')]), [{ type: 'flag' }])]), false, 'subject only');
  equal(rulesNeedContent([rule('a', nodes('all', [condition('body', 'contains', 'x')]), [{ type: 'flag' }])]), true, 'message text');
  equal(rulesNeedContent([rule('a', nodes('any', [nodes('all', [condition('header', 'exists', '', { header: 'X-A' })])]), [{ type: 'flag' }])]), true, 'a header, nested');
  equal(rulesNeedContent([rule('a', nodes('all', [condition('rawHeaders', 'contains', 'x')]), [{ type: 'flag' }])]), true, 'all headers');
  equal(rulesNeedContent([rule('a', nodes('all', [condition('linkMismatch', 'isTrue')]), [{ type: 'flag' }], { enabled: false })]), false, 'disabled rules do not count');
  equal(rulesNeedContent(builtinRules()), true, 'the built-in rules look into the message');
});

/* ------------------------------------------------------------------ */

group('Filters – groups, actions and the junk decision');

function run(rules: FilterRule[], input: FilterInput = rich(), patch: Partial<FilterSettings> = {}) {
  return evaluateRules(rules, input, context(patch));
}

function matches(root: FilterGroup, input: FilterInput = rich()): boolean {
  return run([rule('g', root, [{ type: 'flag' }])], input).matchedRuleIds.length === 1;
}

test('groups: all, any, none', () => {
  const yes = (): FilterCondition => condition('subject', 'contains', 'invoice');
  const no = (): FilterCondition => condition('subject', 'contains', 'zzz-not-there');
  equal(matches(nodes('all', [yes(), yes()])), true, 'all of two that hold');
  equal(matches(nodes('all', [yes(), no()])), false, 'all with one that fails');
  equal(matches(nodes('any', [no(), yes()])), true, 'any with one that holds');
  equal(matches(nodes('any', [no(), no()])), false, 'any with none');
  equal(matches(nodes('none', [no(), no()])), true, 'none of two that fail');
  equal(matches(nodes('none', [no(), yes()])), false, 'none with one that holds');
  equal(matches(nodes('all', [])), false, 'a rule without conditions catches nothing');
  equal(matches(nodes('any', [])), false, 'empty "any"');
  equal(matches(nodes('none', [])), false, 'empty "none"');
});

test('groups can be nested', () => {
  const yes = (): FilterCondition => condition('subject', 'contains', 'invoice');
  const no = (): FilterCondition => condition('subject', 'contains', 'zzz-not-there');
  // (subject and (unknown sender or attachment is a program)) and not (on the allow list)
  const root = nodes('all', [yes(), nodes('any', [condition('senderKnown', 'isFalse'), condition('attachmentName', 'endsWith', '.exe')]), nodes('none', [condition('from', 'inList', 'list-allow')])]);
  equal(matches(root), true, 'three levels, holds');
  equal(matches(nodes('all', [yes(), nodes('any', [no(), nodes('all', [yes(), no()])])])), false, 'the inner group fails');
  equal(matches(nodes('all', [yes(), nodes('all', [])])), false, 'an empty inner group fails its parent');
  let deep: FilterGroup = nodes('all', [yes()]);
  for (let i = 0; i < 12; i++) deep = nodes('all', [deep]);
  equal(matches(deep), true, 'twelve levels are evaluated');
  equal(matches(nodes('all', [deep])), false, 'deeper nesting is refused instead of followed');
});

test('the trace lists every condition with what it looked at', () => {
  const root = nodes('all', [
    condition('subject', 'contains', 'invoice'),
    nodes('any', [condition('header', 'exists', '', { header: 'X-Mailer' }), condition('senderKnown', 'isFalse')]),
    condition('from', 'inList', 'list-block'),
    condition('size', 'gt', '5'),
    condition('dkim', 'is', 'fail'),
  ]);
  const outcome = run([rule('t', root, [{ type: 'score', points: 1 }], { name: 'Traced' })]);
  const traced = outcome.trace.rules[0];
  equal(traced.ruleId, 't', 'rule id');
  equal(traced.name, 'Traced', 'rule name');
  equal(traced.matched, true, 'matched');
  deepEqual(
    traced.conditions.map((c) => [c.label, c.matched, c.actual]),
    [
      ['Subject contains "invoice"', true, 'Your Invoice 4711 is ready'],
      ['Header "X-Mailer" exists', true, 'BulkSender 2.0'],
      ['Sender is in my contacts: no', false, 'yes'],
      ['Sender is in the list "Block list"', true, 'billing@shop.example'],
      ['Size in KB is greater than "5"', true, '20.5 KB'],
      ['DKIM result is "fail"', true, 'fail'],
    ],
    'conditions in the trace',
  );
  deepEqual(traced.actions, ['Add 1 spam point'], 'actions of a matched rule');
  const ids = (root.children.filter((c) => c.kind === 'condition') as FilterCondition[]).map((c) => c.id);
  for (const id of ids) assert(traced.conditions.some((c) => c.id === id), `condition ${id} carries its id`);
  const long = run([rule('l', nodes('all', [condition('body', 'contains', 'x')]), [{ type: 'flag' }])], rich({ content: { ...rich().content!, text: 'x'.repeat(500) } }));
  assert(long.trace.rules[0].conditions[0].actual.length <= 141, 'long texts are shortened in the trace');
});

test('disabled rules and rules of other accounts are skipped', () => {
  const rules = [
    rule('off', always(), [{ type: 'flag' }], { enabled: false }),
    rule('other', always(), [{ type: 'markRead' }], { accountIds: ['acc-2'] }),
    rule('mine', always(), [{ type: 'archive' }], { accountIds: ['acc-2', 'acc-1'] }),
    rule('everybody', always(), [{ type: 'trash' }], { accountIds: [] }),
    rule('nomatch', never(), [{ type: 'delete' }]),
  ];
  const outcome = run(rules);
  deepEqual(outcome.matchedRuleIds, ['mine', 'everybody'], 'matched rules');
  deepEqual(outcome.trace.rules.map((r) => r.ruleId), ['mine', 'everybody', 'nomatch'], 'rules in the trace');
  deepEqual(outcome.actions, [{ type: 'archive' }, { type: 'trash' }], 'actions');
  deepEqual(outcome.trace.rules[2].actions, [], 'a rule that did not match shows no actions');
  deepEqual(run(rules, rich({ accountId: 'acc-2' })).matchedRuleIds, ['other', 'mine', 'everybody'], 'seen from the other account');
});

test('every action type is carried out or accounted for', () => {
  const everything: FilterAction[] = [
    { type: 'move', folder: 'Lists/News' },
    { type: 'copy', folder: 'Copies' },
    { type: 'archive' },
    { type: 'markRead' },
    { type: 'flag' },
    { type: 'tag', keyword: '$label1' },
    { type: 'trash' },
    { type: 'delete' },
    { type: 'score', points: 1.25 },
    { type: 'silent' },
  ];
  const ctx: FilterContext = { ...context(), tagName: (keyword) => (keyword === '$label1' ? 'Important' : keyword) };
  const outcome = evaluateRules([rule('all', always(), everything)], rich(), ctx);
  deepEqual(outcome.actions, everything.slice(0, 8), 'the actions that change the message, in order');
  equal(outcome.score, 1.25, 'spam points are added up, not returned as an action');
  equal(outcome.silent, true, 'silent');
  equal(outcome.junk, false, 'not junk');
  deepEqual(outcome.trace.rules[0].actions, everything.map((a) => actionLabel(a, ctx.tagName)), 'labels in the trace');
  deepEqual(
    outcome.trace.rules[0].actions,
    ['Move to "Lists/News"', 'Copy to "Copies"', 'Archive', 'Mark as read', 'Flag', 'Tag "Important"', 'Move to trash', 'Delete permanently', 'Add 1.25 spam points', 'Do not notify'],
    'wording of the labels',
  );
  deepEqual(outcome.trace.outcome, ['Not junk: 1.25 of 5 spam points.', ...everything.slice(0, 8).map((a) => actionLabel(a, ctx.tagName))], 'what happens to the message');
  equal(actionLabel({ type: 'score', points: -2 }), 'Subtract 2 spam points', 'negative points');
  equal(actionLabel({ type: 'score', points: -1 }), 'Subtract 1 spam point', 'singular');
  equal(actionLabel({ type: 'junk' }), 'Treat as junk', 'junk');
  equal(actionLabel({ type: 'notJunk' }), 'Never treat as junk', 'not junk');
  equal(actionLabel({ type: 'stop' }), 'Stop checking further rules', 'stop');
  equal(actionLabel({ type: 'tag', keyword: 'raw' }), 'Tag "raw"', 'a tag without a name');
});

test('"stop" ends the evaluation after the rule that says it', () => {
  const rules = [rule('a', always(), [{ type: 'flag' }]), rule('b', always(), [{ type: 'stop' }, { type: 'markRead' }]), rule('c', always(), [{ type: 'trash' }])];
  const outcome = run(rules);
  deepEqual(outcome.matchedRuleIds, ['a', 'b'], 'matched');
  deepEqual(outcome.actions, [{ type: 'flag' }, { type: 'markRead' }], 'the other actions of the stopping rule still apply');
  deepEqual(outcome.trace.rules.map((r) => r.ruleId), ['a', 'b'], 'later rules were not looked at');
  const noStop = run([rule('a', never(), [{ type: 'stop' }]), rule('c', always(), [{ type: 'trash' }])]);
  deepEqual(noStop.matchedRuleIds, ['c'], 'a stop in a rule that does not match stops nothing');
});

test('spam points add up and the threshold decides', () => {
  const points = (...values: number[]): FilterRule[] => values.map((p, i) => rule(`p${i}`, always(), [{ type: 'score', points: p }], { name: `Points ${p}` }));
  const below = run(points(2, 2.9));
  equal(below.score, 4.9, 'sum');
  equal(below.junk, false, 'below the threshold');
  deepEqual(below.trace.outcome, ['Not junk: 4.9 of 5 spam points.'], 'outcome below');
  equal(below.trace.threshold, 5, 'threshold in the trace');
  const reached = run(points(2, 3), rich({ senderKnown: false }));
  equal(reached.score, 5, 'exactly the threshold');
  equal(reached.junk, true, 'reaching it is enough');
  deepEqual(reached.trace.outcome, ['Junk: 5 spam points reach the threshold of 5.', 'Moved to the junk folder.'], 'outcome at the threshold');
  equal(run(points(1.1, 2.2), rich({ senderKnown: false })).score, 3.3, 'rounded to cents, no 3.3000000000000003');
  const mixed = run(points(6, -2), rich({ senderKnown: false }));
  equal(mixed.score, 4, 'negative points subtract');
  equal(mixed.junk, false, 'and can save a message');
  const lower = run(points(2), rich({ senderKnown: false }), { spamThreshold: 2 });
  equal(lower.junk, true, 'a lower threshold');
  equal(lower.trace.outcome[0], 'Junk: 2 spam points reach the threshold of 2.', 'outcome names the threshold');
  deepEqual(spamReasons(reached.trace), ['Points 2', 'Points 3'], 'the reasons shown in the list');
  deepEqual(spamReasons(run([rule('f', always(), [{ type: 'flag' }]), rule('j', always(), [{ type: 'junk' }], { name: 'Blocked' })]).trace), ['Blocked'], 'only rules about junk are reasons');
});

test('what happens to junk: junk folder, tag only, or nothing', () => {
  const rules = [rule('file', always(), [{ type: 'markRead' }, { type: 'move', folder: 'Shop' }, { type: 'copy', folder: 'Copies' }, { type: 'archive' }, { type: 'trash' }, { type: 'tag', keyword: 'shop' }]), rule('pts', always(), [{ type: 'score', points: 9 }])];
  const stranger = rich({ senderKnown: false });
  const toJunk = run(rules, stranger, { spamAction: 'junk' });
  equal(toJunk.junk, true, 'junk');
  deepEqual(toJunk.actions, [{ type: 'markRead' }, { type: 'tag', keyword: 'shop' }, { type: 'junk' }], 'filing elsewhere is dropped, the junk folder wins');
  equal(toJunk.silent, true, 'junk never notifies');
  deepEqual(toJunk.trace.outcome, ['Junk: 9 spam points reach the threshold of 5.', 'Moved to the junk folder.', 'Mark as read', 'Tag "shop"'], 'outcome for the junk folder');
  const tagged = run(rules, stranger, { spamAction: 'tag' });
  equal(tagged.junk, true, 'junk when tagging');
  deepEqual(tagged.actions.slice(-1), [{ type: 'tag', keyword: '$Junk' }], 'the junk keyword is added');
  equal(tagged.actions.length, 7, 'everything else stays');
  equal(tagged.silent, false, 'tagging alone does not silence');
  equal(tagged.trace.outcome[1], 'Marked as junk, left where it is.', 'outcome for tagging');
  const nothing = run(rules, stranger, { spamAction: 'none' });
  equal(nothing.junk, true, 'still recognised as junk');
  equal(nothing.actions.length, 6, 'no action added');
  equal(nothing.trace.outcome[1], 'No automatic action for junk is set.', 'outcome without an action');
});

test('a rule can force junk or protect a sender, and contacts are trusted', () => {
  const stranger = rich({ senderKnown: false });
  const forced = run([rule('j', always(), [{ type: 'junk' }])], rich({ senderKnown: true }));
  equal(forced.junk, true, 'a rule says junk, even for a contact');
  equal(forced.score, 0, 'without any points');
  deepEqual(forced.trace.outcome, ['Junk: a rule says so.', 'Moved to the junk folder.'], 'outcome of a forced decision');
  const protectedByRule = run([rule('j', always(), [{ type: 'junk' }]), rule('p', always(), [{ type: 'score', points: 50 }]), rule('n', always(), [{ type: 'notJunk' }])], stranger);
  equal(protectedByRule.junk, false, '"never junk" beats points and a junk rule');
  equal(protectedByRule.score, 50, 'the points are still shown');
  deepEqual(protectedByRule.trace.outcome, ['Never junk: a rule protects this sender.'], 'outcome when protected');
  deepEqual(protectedByRule.actions, [], 'no junk action');
  const known = run([rule('p', always(), [{ type: 'score', points: 9 }])], rich({ senderKnown: true }), { trustContacts: true });
  equal(known.junk, false, 'a contact is not junk by points');
  deepEqual(known.trace.outcome, ['9 spam points, but the sender is in your contacts.'], 'outcome for a contact');
  equal(run([rule('p', always(), [{ type: 'score', points: 9 }])], rich({ senderKnown: true }), { trustContacts: false }).junk, true, 'unless contacts are not trusted');
  equal(run([rule('p', always(), [{ type: 'score', points: 9 }])], stranger, { trustContacts: true }).junk, true, 'a stranger gets no bonus');
});

/* ------------------------------------------------------------------ */

group('Filters – built-in rules');

function phishing(): FilterInput {
  return {
    accountId: 'acc-1',
    meta: richMeta({
      subject: 'Your account is locked',
      from: [{ name: 'service@paypal.com', address: 'billing@evil.example' }],
      replyTo: [{ name: '', address: 'collect@elsewhere.example' }],
      flags: [],
      auth: { spf: 'fail', dkim: 'fail', dmarc: 'fail', server: 'mx.example.org' },
      serverSpam: { flag: true, score: 12 },
      listId: '',
      priority: 0,
    }),
    content: {
      headers: [{ name: 'X-Spam-Flag', value: 'YES' }],
      text: 'Confirm your password at https://paypal.com',
      links: [{ url: 'https://evil.example/login', text: 'https://paypal.com', mismatch: true }],
      remoteImages: 1,
      attachments: [{ filename: 'invoice.pdf.exe', mimeType: 'application/octet-stream' }],
    },
    senderKnown: false,
    learned: 99,
    now: NOW,
  };
}

function clean(): FilterInput {
  return {
    accountId: 'acc-1',
    meta: richMeta({
      subject: 'Lunch on Friday?',
      from: [{ name: 'Jane Doe', address: 'jane@friends.example' }],
      replyTo: [],
      flags: [],
      auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass', server: 'mx.example.org' },
      serverSpam: { flag: false, score: 0.1 },
      listId: '',
      priority: 0,
    }),
    content: { headers: [], text: 'Shall we have lunch on Friday? See https://cafe.example/menu', links: [{ url: 'https://cafe.example/menu', text: 'https://cafe.example/menu', mismatch: false }], remoteImages: 0, attachments: [{ filename: 'menu.pdf', mimeType: 'application/pdf' }] },
    senderKnown: false,
    learned: -1,
    now: NOW,
  };
}

const emptyLists: AddressList[] = [
  { id: 'list-block', name: 'Block list', kind: 'block', entries: [] },
  { id: 'list-allow', name: 'Allow list', kind: 'allow', entries: [] },
];

test('the set is well-formed', () => {
  const rules = builtinRules();
  const ids = rules.map((r) => r.id);
  equal(new Set(ids).size, ids.length, 'ids are unique');
  assert(ids.every((id) => id.startsWith('builtin-')), 'ids are recognisable');
  assert(rules.every((r) => r.builtin === true && r.name.trim() && r.actions.length > 0 && r.root.children.length > 0), 'each has a name, conditions and actions');
  deepEqual(ids, builtinRules().map((r) => r.id), 'the same ids every time');
  for (const id of ['builtin-allow-list', 'builtin-block-list', 'builtin-server-flag', 'builtin-dmarc', 'builtin-spf', 'builtin-dkim', 'builtin-name-spoof', 'builtin-link-mismatch', 'builtin-reply-to', 'builtin-risky-attachment', 'builtin-learned', 'builtin-learned-ham']) {
    assert(ids.includes(id), `${id} exists`);
  }
  equal(ids[0], 'builtin-allow-list', 'the allow list is asked first');
  equal(ids[1], 'builtin-block-list', 'then the block list');
  const walk = (node: FilterNode): FilterCondition[] => (node.kind === 'group' ? node.children.flatMap(walk) : [node]);
  for (const r of rules) for (const c of walk(r.root)) assert(OPS_BY_KIND[FILTER_FIELDS[c.field].kind].includes(c.op), `${r.id}: "${c.op}" is an operator of "${c.field}"`);
});

test('a phishing message collects points from every signal and becomes junk', () => {
  const outcome = evaluateRules(builtinRules(), phishing(), { lists: emptyLists, settings: settings() });
  deepEqual(
    outcome.matchedRuleIds,
    ['builtin-server-flag', 'builtin-dmarc', 'builtin-spf', 'builtin-dkim', 'builtin-name-spoof', 'builtin-link-mismatch', 'builtin-reply-to', 'builtin-risky-attachment', 'builtin-learned'],
    'rules that matched',
  );
  equal(outcome.score, 27.5, 'points');
  equal(outcome.junk, true, 'junk');
  equal(outcome.silent, true, 'no notification for junk');
  deepEqual(outcome.actions, [{ type: 'junk' }], 'goes to the junk folder');
  deepEqual(outcome.trace.outcome, ['Junk: 27.5 spam points reach the threshold of 5.', 'Moved to the junk folder.'], 'outcome');
  equal(outcome.trace.learned, 99, 'what the learning filter said');
  const spoof = outcome.trace.rules.find((r) => r.ruleId === 'builtin-name-spoof')!;
  deepEqual(spoof.conditions.map((c) => [c.matched, c.actual]), [[true, 'yes']], 'the spoofed name is shown as the reason');
  const link = outcome.trace.rules.find((r) => r.ruleId === 'builtin-link-mismatch')!;
  equal(link.conditions[0].actual, '"https://paypal.com" → https://evil.example/login', 'the misleading link is shown');
  assert(spamReasons(outcome.trace).includes('Sender address is forged (DMARC failed)'), 'reasons for the message list');
});

test('a clean message collects nothing', () => {
  const outcome = evaluateRules(builtinRules(), clean(), { lists: emptyLists, settings: settings() });
  deepEqual(outcome.matchedRuleIds, [], 'no rule matched');
  equal(outcome.score, 0, 'no points');
  equal(outcome.junk, false, 'not junk');
  equal(outcome.silent, false, 'it is announced');
  deepEqual(outcome.actions, [], 'nothing happens to it');
  deepEqual(outcome.trace.outcome, ['Not junk: 0 of 5 spam points.'], 'outcome');
  equal(outcome.trace.rules.length, builtinRules().length, 'every rule was looked at');
  const confident = evaluateRules(builtinRules(), { ...clean(), learned: 2 }, { lists: emptyLists, settings: settings() });
  deepEqual(confident.matchedRuleIds, ['builtin-learned-ham'], 'the learning filter vouches for good mail');
  equal(confident.score, -2, 'which takes points away');
  equal(evaluateRules(builtinRules(), { ...clean(), learned: 50 }, { lists: emptyLists, settings: settings() }).matchedRuleIds.length, 0, 'an undecided learning filter says nothing');
});

test('single signals stay below the threshold, a risky attachment from a contact is tolerated', () => {
  const only = (patch: (input: FilterInput) => void): { ids: string[]; junk: boolean } => {
    const input = clean();
    patch(input);
    const outcome = evaluateRules(builtinRules(), input, { lists: emptyLists, settings: settings() });
    return { ids: outcome.matchedRuleIds, junk: outcome.junk };
  };
  deepEqual(only((i) => void (i.meta.auth = { spf: 'fail', dkim: 'pass', dmarc: 'pass', server: '' })), { ids: ['builtin-spf'], junk: false }, 'SPF alone');
  deepEqual(only((i) => void (i.meta.auth = { spf: 'softfail', dkim: 'pass', dmarc: 'pass', server: '' })), { ids: [], junk: false }, 'a soft failure is no failure');
  deepEqual(only((i) => void (i.content!.attachments = [{ filename: 'setup.EXE', mimeType: 'application/octet-stream' }])), { ids: ['builtin-risky-attachment'], junk: false }, 'a program from a stranger');
  deepEqual(
    only((i) => {
      i.content!.attachments = [{ filename: 'setup.exe', mimeType: 'application/octet-stream' }];
      i.senderKnown = true;
    }),
    { ids: [], junk: false },
    'a program from a contact',
  );
  deepEqual(only((i) => void (i.content!.attachments = [{ filename: 'exe-notes.txt', mimeType: 'text/plain' }])), { ids: [], junk: false }, 'only the extension counts');
  deepEqual(only((i) => void (i.meta.serverSpam = { flag: true, score: 9 })), { ids: ['builtin-server-flag'], junk: true }, 'the verdict of the server is enough on its own');
  deepEqual(
    only((i) => {
      i.meta.serverSpam = { flag: true, score: 9 };
      i.senderKnown = true;
    }),
    { ids: ['builtin-server-flag'], junk: false },
    'but not against a contact',
  );
});

test('allow list and block list overrule the points', () => {
  const allow: AddressList[] = [emptyLists[0], { ...emptyLists[1], entries: ['@evil.example'] }];
  const allowed = evaluateRules(builtinRules(), phishing(), { lists: allow, settings: settings() });
  equal(allowed.junk, false, 'an allowed sender is never junk');
  equal(allowed.score, 27.5, 'the points are still counted');
  equal(allowed.trace.outcome[0], 'Never junk: a rule protects this sender.', 'outcome for the allow list');
  equal(allowed.matchedRuleIds[0], 'builtin-allow-list', 'the allow list matched');
  const block: AddressList[] = [{ ...emptyLists[0], entries: ['jane@friends.example'] }, emptyLists[1]];
  const blocked = evaluateRules(builtinRules(), clean(), { lists: block, settings: settings() });
  equal(blocked.junk, true, 'a blocked sender is junk');
  deepEqual(blocked.matchedRuleIds, ['builtin-block-list'], 'the block list matched');
  deepEqual(blocked.trace.rules.map((r) => r.ruleId), ['builtin-allow-list', 'builtin-block-list'], 'and nothing else was asked');
  deepEqual(blocked.trace.outcome, ['Junk: a rule says so.', 'Moved to the junk folder.'], 'outcome for the block list');
  const both: AddressList[] = [{ ...emptyLists[0], entries: ['*@friends.example'] }, { ...emptyLists[1], entries: ['jane@friends.example'] }];
  equal(evaluateRules(builtinRules(), clean(), { lists: both, settings: settings() }).junk, false, 'on both lists: the allow list wins');
  equal(evaluateRules(builtinRules(), { ...clean(), senderKnown: true }, { lists: block, settings: settings() }).junk, true, 'being a contact does not undo a block');
});

/* ------------------------------------------------------------------ */

group('Filters – requests of the user interface');

const PHISHING_MAIL = [
  'Return-Path: <billing@evil.example>',
  'Authentication-Results: mx.example.org; spf=fail smtp.mailfrom=evil.example; dkim=fail header.d=evil.example; dmarc=fail header.from=evil.example',
  'X-Spam-Flag: YES',
  'X-Spam-Score: 12.5',
  'From: "service@paypal.com" <billing@evil.example>',
  'Reply-To: collect@elsewhere.example',
  'To: me@example.org',
  'Subject: Your account is locked',
  'Message-ID: <phish-1@evil.example>',
  'Date: Mon, 01 Jun 2026 10:00:00 +0000',
  'MIME-Version: 1.0',
  'Content-Type: multipart/mixed; boundary="b1"',
  '',
  '--b1',
  'Content-Type: text/html; charset=utf-8',
  '',
  '<p>Dear customer, confirm your password at <a href="https://evil.example/login">https://paypal.com/signin</a> now.</p>',
  '--b1',
  'Content-Type: application/octet-stream; name="invoice.pdf.exe"',
  'Content-Disposition: attachment; filename="invoice.pdf.exe"',
  'Content-Transfer-Encoding: base64',
  '',
  'TVqQAAMAAAAEAAAA',
  '--b1--',
  '',
].join('\n');

function plainMail(id: string, from: string, subject: string, body: string, extra: string[] = []): string {
  return [`From: ${from}`, 'To: me@example.org', `Subject: ${subject}`, `Message-ID: <${id}>`, 'Date: Tue, 02 Jun 2026 09:00:00 +0000', 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', ...extra, '', body, ''].join('\n');
}

const filterEngine = lazy(async () => {
  const engine = await unlockedEngine('filters');
  const account = await addAccount(engine);
  const other = await addAccount(engine, { name: 'Second', email: 'second@example.org' });
  const phish = await seedMessage(engine, account.id, 'INBOX', 1, PHISHING_MAIL);
  const lunch = await seedMessage(engine, account.id, 'INBOX', 2, plainMail('lunch-1@friends.example', 'Jane Doe <jane@friends.example>', 'Lunch on Friday?', 'Shall we have lunch on Friday?'));
  const news = await seedMessage(engine, account.id, 'INBOX', 3, plainMail('news-1@shop.example', 'Shop News <news@shop.example>', '[News] Summer sale', 'Everything must go.', ['List-Id: <news.shop.example>']));
  return { engine, account, other, phish, lunch, news };
});

test('a new vault starts with the built-in rules, both lists and the default settings', async () => {
  const { engine } = await filterEngine();
  const data = await engine.rpc('vault.data');
  deepEqual(data.filters.map((r) => r.id), builtinRules().map((r) => r.id), 'rules');
  deepEqual(data.lists.map((l) => [l.id, l.kind, l.entries.length]), [['list-block', 'block', 0], ['list-allow', 'allow', 0]], 'lists');
  equal(canon(data.filterSettings), canon(DEFAULT_FILTER_SETTINGS), 'settings');
});

test('filters.test explains what the rules make of a message', async () => {
  const { engine, phish, lunch } = await filterEngine();
  const trace = await engine.rpc('filters.test', phish, null);
  equal(trace.junk, true, 'junk');
  equal(trace.threshold, 5, 'threshold');
  equal(trace.learned, -1, 'the learning filter has not learned yet');
  assert(trace.score >= 20, `many points (${trace.score})`);
  equal(trace.outcome[0], `Junk: ${trace.score} spam points reach the threshold of 5.`, 'first line of the outcome');
  equal(trace.outcome[1], 'Moved to the junk folder.', 'second line of the outcome');
  const matched = trace.rules.filter((r) => r.matched).map((r) => r.ruleId);
  deepEqual(matched, ['builtin-server-flag', 'builtin-dmarc', 'builtin-spf', 'builtin-dkim', 'builtin-name-spoof', 'builtin-link-mismatch', 'builtin-reply-to', 'builtin-risky-attachment'], 'matched rules');
  const dmarc = trace.rules.find((r) => r.ruleId === 'builtin-dmarc')!;
  deepEqual(dmarc.conditions.map((c) => [c.label, c.matched, c.actual]), [['DMARC result is "fail"', true, 'fail']], 'matched condition with its reason');
  deepEqual(dmarc.actions, ['Add 4 spam points'], 'what the rule does');
  const attachment = trace.rules.find((r) => r.ruleId === 'builtin-risky-attachment')!;
  equal(attachment.conditions[0].actual, 'invoice.pdf.exe', 'the attachment was read from the message');
  equal(attachment.conditions[1].label, 'Sender is in my contacts: no', 'second condition');
  const learned = trace.rules.find((r) => r.ruleId === 'builtin-learned')!;
  deepEqual([learned.matched, learned.conditions[0].actual], [false, 'not enough learned yet'], 'a rule that could not decide says why');
  const allow = trace.rules.find((r) => r.ruleId === 'builtin-allow-list')!;
  deepEqual([allow.conditions[0].label, allow.conditions[0].matched, allow.conditions[0].actual], ['Sender is in the list "Allow list"', false, 'billing@evil.example'], 'list condition names the list');

  const good = await engine.rpc('filters.test', lunch, null);
  equal(good.junk, false, 'the clean message is not junk');
  equal(good.score, 0, 'and has no points');
  deepEqual(good.outcome, ['Not junk: 0 of 5 spam points.'], 'outcome of the clean message');
  assert(good.rules.every((r) => !r.matched && r.actions.length === 0), 'no rule matched it');
  // Nothing was changed by asking.
  const index = await engine.core.mail.session(phish.accountId).index('INBOX');
  equal(index.get(1)?.spamScore, undefined, 'testing does not store a score');
});

test('filters.test with a rule tries that rule alone, even when it is switched off', async () => {
  const { engine, news, lunch } = await filterEngine();
  const draft: FilterRule = rule('draft-rule', nodes('all', [condition('listId', 'contains', 'news.shop'), condition('subject', 'startsWith', '[news]')]), [{ type: 'move', folder: 'Lists/Shop' }, { type: 'markRead' }], { name: 'Shop news', enabled: false });
  const trace = await engine.rpc('filters.test', news, draft);
  equal(trace.rules.length, 1, 'only the given rule');
  equal(trace.rules[0].matched, true, 'it matches');
  deepEqual(trace.rules[0].actions, ['Move to "Lists/Shop"', 'Mark as read'], 'its actions');
  deepEqual(trace.outcome, ['Not junk: 0 of 5 spam points.', 'Move to "Lists/Shop"', 'Mark as read'], 'what would happen');
  const miss = await engine.rpc('filters.test', lunch, draft);
  deepEqual(miss.rules[0].conditions.map((c) => c.matched), [false, false], 'both conditions fail on another message');
  deepEqual(miss.rules[0].actions, [], 'so nothing would happen');
  equal((await engine.rpc('vault.data')).filters.some((r) => r.id === 'draft-rule'), false, 'the tried rule was not saved');
  await rejects(engine.rpc('filters.test', { accountId: news.accountId, folder: 'INBOX', uid: 999 }, null), '', 'a message that does not exist');
});

test('filters.save checks the rule and keeps what belongs to it', async () => {
  const { engine, account } = await filterEngine();
  const base = { enabled: true, accountIds: [account.id, 'no-such-account'], root: nodes('all', [condition('subject', 'contains', 'sale')]), actions: [{ type: 'flag' }] as FilterAction[], notes: 'n' };
  await rejects(engine.rpc('filters.save', { ...base, name: '   ' }), 'INVALID', 'a rule without a name');
  await rejects(engine.rpc('filters.save', { ...base, name: 'No actions', actions: [] }), 'INVALID', 'a rule without actions');
  const saved = await engine.rpc('filters.save', { ...base, name: '  Sale  ' });
  equal(saved.name, 'Sale', 'the name is trimmed');
  deepEqual(saved.accountIds, [account.id], 'accounts that do not exist are dropped');
  equal(saved.matchCount, 0, 'starts without matches');
  assert(saved.id && saved.createdAt === saved.updatedAt, 'gets an id and its dates');
  const changed = await engine.rpc('filters.save', { ...saved, name: 'Sale 2', enabled: false });
  equal(changed.id, saved.id, 'same rule');
  equal(changed.createdAt, saved.createdAt, 'creation date kept');
  equal(changed.enabled, false, 'switched off');
  const data = await engine.rpc('vault.data');
  equal(data.filters.filter((r) => r.id === saved.id).length, 1, 'no duplicate');
  equal(data.filters[data.filters.length - 1].id, saved.id, 'new rules go to the end');
  await engine.rpc('filters.delete', saved.id);
  equal((await engine.rpc('vault.data')).filters.some((r) => r.id === saved.id), false, 'deleted');
});

test('filters.reorder sets the order in which rules are asked', async () => {
  const { engine } = await filterEngine();
  const before = (await engine.rpc('vault.data')).filters.map((r) => r.id);
  const reversed = [...before].reverse();
  await engine.rpc('filters.reorder', reversed);
  deepEqual((await engine.rpc('vault.data')).filters.map((r) => r.id), reversed, 'the new order');
  // Rules the list does not name keep their relative order behind the named ones.
  await engine.rpc('filters.reorder', [before[3], before[1]]);
  const partial = (await engine.rpc('vault.data')).filters.map((r) => r.id);
  deepEqual(partial.slice(0, 2), [before[3], before[1]], 'named rules come first');
  deepEqual(partial.slice(2), reversed.filter((id) => id !== before[3] && id !== before[1]), 'the others follow in their order');
  await engine.rpc('filters.reorder', before);
  deepEqual((await engine.rpc('vault.data')).filters.map((r) => r.id), before, 'restored');
  await rejects(engine.rpc('filters.reorder', 'nonsense' as unknown as string[]), 'INVALID', 'not a list');
});

test('filters.restoreBuiltin brings back deleted rules and leaves the others alone', async () => {
  const { engine } = await filterEngine();
  equal(await engine.rpc('filters.restoreBuiltin'), 0, 'nothing is missing');
  const data = await engine.rpc('vault.data');
  const spf = data.filters.find((r) => r.id === 'builtin-spf')!;
  await engine.rpc('filters.save', { ...spf, enabled: false, name: 'My SPF rule' });
  await engine.rpc('filters.delete', 'builtin-dkim');
  await engine.rpc('filters.delete', 'builtin-reply-to');
  equal(await engine.rpc('filters.restoreBuiltin'), 2, 'two rules restored');
  const after = (await engine.rpc('vault.data')).filters;
  assert(after.some((r) => r.id === 'builtin-dkim') && after.some((r) => r.id === 'builtin-reply-to'), 'they are back');
  const kept = after.find((r) => r.id === 'builtin-spf')!;
  deepEqual([kept.name, kept.enabled, kept.builtin], ['My SPF rule', false, true], 'an edited rule keeps its changes');
  equal(after.length, builtinRules().length, 'no duplicates');
  equal(await engine.rpc('filters.restoreBuiltin'), 0, 'a second time restores nothing');
  await engine.rpc('filters.save', { ...kept, enabled: true, name: spf.name });
  await engine.rpc('filters.reorder', builtinRules().map((r) => r.id));
});

test('lists: entries are normalised, the two lists exclude each other', async () => {
  const { engine, phish } = await filterEngine();
  await engine.rpc('lists.addEntry', 'block', '  Billing@Evil.Example ');
  await engine.rpc('lists.addEntry', 'block', 'billing@evil.example');
  let lists = (await engine.rpc('vault.data')).lists;
  deepEqual(lists.find((l) => l.id === 'list-block')!.entries, ['billing@evil.example'], 'lower case, once');
  let trace = await engine.rpc('filters.test', phish, null);
  deepEqual(trace.outcome, ['Junk: a rule says so.', 'Moved to the junk folder.'], 'the block list decides');
  deepEqual(trace.rules.map((r) => r.ruleId), ['builtin-allow-list', 'builtin-block-list'], 'and ends the evaluation');
  await engine.rpc('lists.addEntry', 'allow', 'billing@evil.example');
  lists = (await engine.rpc('vault.data')).lists;
  deepEqual([lists.find((l) => l.id === 'list-block')!.entries, lists.find((l) => l.id === 'list-allow')!.entries], [[], ['billing@evil.example']], 'allowing takes the sender off the block list');
  trace = await engine.rpc('filters.test', phish, null);
  equal(trace.junk, false, 'an allowed sender is not junk');
  equal(trace.outcome[0], 'Never junk: a rule protects this sender.', 'the allow list decides');
  await engine.rpc('lists.addEntry', 'block', '@evil.example');
  trace = await engine.rpc('filters.test', phish, null);
  equal(trace.junk, false, 'the allow list still wins over a blocked domain');
  await engine.rpc('lists.addEntry', 'block', 'billing@evil.example');
  lists = (await engine.rpc('vault.data')).lists;
  deepEqual(lists.find((l) => l.id === 'list-allow')!.entries, [], 'blocking takes the sender off the allow list');
  await rejects(engine.rpc('lists.addEntry', 'custom' as 'block', 'a@b.example'), 'INVALID', 'only the two fixed lists take entries this way');
  await engine.rpc('lists.addEntry', 'block', '   ');
  deepEqual((await engine.rpc('vault.data')).lists.find((l) => l.id === 'list-block')!.entries, ['@evil.example', 'billing@evil.example'], 'an empty entry is ignored');

  const custom = await engine.rpc('lists.save', { name: ' Partners ', kind: 'custom', entries: ['A@Partner.Example', 'a@partner.example', ' ', '*@corp.example'] });
  deepEqual([custom.name, custom.kind, custom.entries], ['Partners', 'custom', ['a@partner.example', '*@corp.example']], "a list of one's own");
  await rejects(engine.rpc('lists.save', { name: '', kind: 'custom', entries: [] }), 'INVALID', 'a list without a name');
  await rejects(engine.rpc('lists.delete', 'list-block'), 'INVALID', 'the block list cannot be deleted');
  await rejects(engine.rpc('lists.delete', 'list-allow'), 'INVALID', 'the allow list cannot be deleted');
  await engine.rpc('lists.delete', custom.id);
  equal((await engine.rpc('vault.data')).lists.length, 2, 'the own list is gone');
  const block = (await engine.rpc('vault.data')).lists.find((l) => l.id === 'list-block')!;
  await engine.rpc('lists.save', { ...block, entries: [] });
});

test('contacts are trusted when the setting says so', async () => {
  const { engine, phish } = await filterEngine();
  const book = (await engine.rpc('vault.data')).addressBooks.find((b) => b.kind === 'local')!;
  const contact = await engine.rpc('contacts.save', {
    bookId: book.id,
    fullName: 'Known Sender',
    prefix: '',
    firstName: '',
    middleName: '',
    lastName: '',
    suffix: '',
    nickname: '',
    organization: '',
    department: '',
    title: '',
    emails: [{ value: 'Billing@Evil.Example', type: 'work', pref: true }],
    phones: [],
    addresses: [],
    urls: [],
    birthday: '',
    anniversary: '',
    notes: '',
    categories: [],
    favorite: false,
  });
  let trace = await engine.rpc('filters.test', phish, null);
  equal(trace.junk, false, 'not junk by points');
  equal(trace.outcome[0], `${trace.score} spam points, but the sender is in your contacts.`, 'the outcome says why');
  const known = trace.rules.find((r) => r.ruleId === 'builtin-risky-attachment')!.conditions[1];
  deepEqual([known.label, known.matched, known.actual], ['Sender is in my contacts: no', false, 'yes'], 'the sender is recognised whatever the case of the address');
  await engine.rpc('filters.settings', { ...DEFAULT_FILTER_SETTINGS, trustContacts: false });
  trace = await engine.rpc('filters.test', phish, null);
  equal(trace.junk, true, 'without trust the points count');
  await engine.rpc('filters.settings', DEFAULT_FILTER_SETTINGS);
  await engine.rpc('contacts.delete', [contact.id]);
  equal((await engine.rpc('filters.test', phish, null)).junk, true, 'after deleting the contact the message is junk again');
});

test('filters.settings keeps values within sensible limits', async () => {
  const { engine } = await filterEngine();
  await engine.rpc('filters.settings', { enabled: false, spamThreshold: 0.1, spamAction: 'tag', learning: false, trustContacts: false });
  equal(canon((await engine.rpc('vault.data')).filterSettings), canon({ enabled: false, spamThreshold: 0.5, spamAction: 'tag', learning: false, trustContacts: false }), 'lowest threshold');
  await engine.rpc('filters.settings', { enabled: true, spamThreshold: 5000, spamAction: 'explode' as 'junk', learning: true, trustContacts: true });
  equal(canon((await engine.rpc('vault.data')).filterSettings), canon({ enabled: true, spamThreshold: 100, spamAction: 'junk', learning: true, trustContacts: true }), 'highest threshold, unknown action');
  await engine.rpc('filters.settings', { ...DEFAULT_FILTER_SETTINGS, spamThreshold: Number.NaN });
  equal((await engine.rpc('vault.data')).filterSettings.spamThreshold, 5, 'no number falls back to the default');
  await engine.rpc('filters.settings', DEFAULT_FILTER_SETTINGS);
});

test('filters.run judges a whole folder and remembers the result', async () => {
  const { engine, account, other } = await filterEngine();
  // Recognise junk, but leave it where it is: the test account has no server to move anything on.
  await engine.rpc('filters.settings', { ...DEFAULT_FILTER_SETTINGS, spamAction: 'none' });
  const mine = await engine.rpc('filters.save', { name: 'Shop points', enabled: true, accountIds: [account.id], root: nodes('all', [condition('listId', 'contains', 'shop.example')]), actions: [{ type: 'score', points: 1.5 }], notes: '' });
  const foreign = await engine.rpc('filters.save', { name: 'Other account', enabled: true, accountIds: [other.id], root: nodes('all', [condition('subject', 'exists')]), actions: [{ type: 'score', points: 50 }], notes: '' });
  const off = await engine.rpc('filters.save', { name: 'Switched off', enabled: false, accountIds: [], root: nodes('all', [condition('subject', 'exists')]), actions: [{ type: 'score', points: 50 }], notes: '' });
  const eventsBefore = engine.events.length;
  const result = await engine.rpc('filters.run', account.id, 'INBOX', null, 'op-run-1');
  equal(canon(result), canon({ examined: 3, matched: 2, moved: 0, junk: 1, errors: [] }), 'summary');
  const index = await engine.core.mail.session(account.id).index('INBOX');
  const phish = index.get(1)!;
  assert((phish.spamScore ?? 0) >= 20, `the phishing message has its points (${phish.spamScore})`);
  assert(phish.spamReasons!.includes('Sender address is forged (DMARC failed)') && phish.spamReasons!.includes('Unknown sender with a program or script attached'), 'and its reasons');
  deepEqual([index.get(2)!.spamScore, index.get(2)!.spamReasons], [0, []], 'the clean message has none');
  deepEqual([index.get(3)!.spamScore, index.get(3)!.spamReasons], [1.5, ['Shop points']], 'the newsletter has the points of the own rule');
  const reports = engine.events.slice(eventsBefore).flatMap((e) => (e.type === 'operation' && e.opId === 'op-run-1' ? [e] : []));
  assert(reports.length >= 1, 'progress is reported');
  const last = reports[reports.length - 1];
  deepEqual([last.finished, last.done, last.total], [true, 3, 3], 'the last report says finished');
  const rules = (await engine.rpc('vault.data')).filters;
  equal(rules.find((r) => r.id === mine.id)!.matchCount, 1, 'the own rule counted its match');
  assert(Boolean(rules.find((r) => r.id === mine.id)!.lastMatchedAt), 'and when it matched');
  equal(rules.find((r) => r.id === 'builtin-dmarc')!.matchCount, 1, 'a built-in rule counted too');
  equal(rules.find((r) => r.id === foreign.id)!.matchCount, 0, 'the rule of the other account was not asked');
  equal(rules.find((r) => r.id === off.id)!.matchCount, 0, 'nor the one that is switched off');

  // A run with chosen rules does not touch the stored scores.
  index.get(3)!.spamScore = 99;
  const partial = await engine.rpc('filters.run', account.id, 'INBOX', [mine.id]);
  equal(canon(partial), canon({ examined: 3, matched: 1, moved: 0, junk: 0, errors: [] }), 'summary of the partial run');
  equal(index.get(3)!.spamScore, 99, 'scores are only stored by a complete run');
  equal((await engine.rpc('vault.data')).filters.find((r) => r.id === mine.id)!.matchCount, 2, 'the match is counted again');
  equal(canon(await engine.rpc('filters.run', account.id, 'INBOX', [off.id])), canon({ examined: 0, matched: 0, moved: 0, junk: 0, errors: [] }), 'a rule that is switched off does not run');
  equal(canon(await engine.rpc('filters.run', other.id, 'INBOX', null)), canon({ examined: 0, matched: 0, moved: 0, junk: 0, errors: [] }), 'an empty folder');
  await rejects(engine.rpc('filters.run', 'no-such-account', 'INBOX', null), '', 'an account that does not exist');
  for (const id of [mine.id, foreign.id, off.id]) await engine.rpc('filters.delete', id);
  await engine.rpc('filters.settings', DEFAULT_FILTER_SETTINGS);
});

test('rules of a deleted account lose that account', async () => {
  const engine = await unlockedEngine('filters-account');
  const first = await addAccount(engine);
  const second = await addAccount(engine, { name: 'Second', email: 'second@example.org' });
  const saved = await engine.rpc('filters.save', { name: 'Scoped', enabled: true, accountIds: [first.id, second.id], root: nodes('all', [condition('subject', 'exists')]), actions: [{ type: 'flag' }], notes: '' });
  await engine.rpc('accounts.delete', second.id);
  deepEqual((await engine.rpc('vault.data')).filters.find((r) => r.id === saved.id)!.accountIds, [first.id], 'the deleted account is removed from the rule');
  await closeEngine(engine);
});

/* ------------------------------------------------------------------ */

group('Filters – a rule is checked before it is stored');

const EVERY_ACTION: FilterAction[] = [
  { type: 'move', folder: 'Lists/News' },
  { type: 'copy', folder: 'Copies' },
  { type: 'archive' },
  { type: 'markRead' },
  { type: 'flag' },
  { type: 'tag', keyword: '$label1' },
  { type: 'junk' },
  { type: 'notJunk' },
  { type: 'trash' },
  { type: 'delete' },
  { type: 'score', points: -2.5 },
  { type: 'silent' },
  { type: 'stop' },
];

function validRoot(): FilterGroup {
  return nodes('all', [
    condition('subject', 'matches', '^\\[(news|ad)\\]', { caseSensitive: true }),
    nodes('any', [condition('header', 'exists', '', { header: 'List-Id' }), condition('from', 'inList', 'list-block'), nodes('none', [condition('size', 'gt', '2.5'), condition('senderKnown', 'isTrue')])]),
    condition('dkim', 'isNot', 'pass'),
    condition('body', 'notContains', 'ünïcödé "quoted" text'),
  ]);
}

test('every built-in rule passes unchanged', () => {
  for (const r of builtinRules()) equal(canon(checkRule(r.root, r.actions)), canon({ root: r.root, actions: r.actions }), r.id);
});

test('a valid rule comes back from filters.save exactly as it was sent', async () => {
  const { engine } = await filterEngine();
  const root = validRoot();
  const saved = await engine.rpc('filters.save', { name: 'Everything', enabled: true, accountIds: [], root, actions: EVERY_ACTION, notes: 'all of it' });
  equal(canon(saved.root), canon(root), 'conditions, ids included');
  equal(canon(saved.actions), canon(EVERY_ACTION), 'actions, in order');
  equal(saved.notes, 'all of it', 'notes');
  const stored = (await engine.rpc('vault.data')).filters.find((r) => r.id === saved.id)!;
  equal(canon(stored.root), canon(root), 'stored conditions');
  equal(canon(stored.actions), canon(EVERY_ACTION), 'stored actions');
  const again = await engine.rpc('filters.save', stored);
  equal(canon(again.root), canon(root), 'saving it again changes nothing');
  await engine.rpc('filters.delete', saved.id);
});

test('what does not belong to a rule is not stored', () => {
  const dirty = {
    kind: 'group',
    id: 'has spaces and <tags>',
    match: 'all',
    extra: 'ignored',
    children: [
      { kind: 'condition', id: 'c-ok_1', field: 'subject', op: 'contains', value: 'x', header: 'X-Ignored', caseSensitive: 'yes', __proto__: { polluted: true }, script: '<img>' },
      { kind: 'condition', id: 42, field: 'size', op: 'gt', value: null },
      { kind: 'condition', id: 'c-h', field: 'header', op: 'exists', header: '  List-Id  ', value: undefined },
    ],
  };
  const checked = checkRule(dirty, [{ type: 'flag', folder: 'Sneaky', evil: true }, { type: 'score', points: '2.5' }, { type: 'move', folder: 'A', keyword: 'k' }]);
  equal(canon(checked.actions), canon([{ type: 'flag' }, { type: 'score', points: 2.5 }, { type: 'move', folder: 'A' }]), 'actions keep only their own fields');
  const [first, second, third] = checked.root.children as FilterCondition[];
  equal(canon(first), canon({ kind: 'condition', id: 'c-ok_1', field: 'subject', op: 'contains', value: 'x' }), 'a condition keeps only its own fields');
  equal(canon({ ...second, id: '' }), canon({ kind: 'condition', id: '', field: 'size', op: 'gt', value: '' }), 'a missing value becomes empty');
  assert(/^c[a-z0-9]+$/.test(second.id), `a malformed id is replaced (${second.id})`);
  equal(third.header, 'List-Id', 'the header name is trimmed');
  assert(/^g[a-z0-9]+$/.test(checked.root.id), `the id of the group is replaced (${checked.root.id})`);
  deepEqual(Object.keys(checked.root).sort(), ['children', 'id', 'kind', 'match'], 'a group keeps only its own fields');
  assert(!('polluted' in first), 'nothing is inherited from what was sent');
});

test('numbers may be written with a decimal comma, as the rules read them', () => {
  const checked = checkRule(nodes('all', [condition('size', 'gt', '2,5'), condition('serverSpamScore', 'lt', ' 7 '), condition('learned', 'gt', '-1'), condition('priority', 'is', '')]), [{ type: 'flag' }]);
  deepEqual((checked.root.children as FilterCondition[]).map((c) => c.value), ['2,5', ' 7 ', '-1', ''], 'accepted as written');
  equal(testCondition(checked.root.children[0] as FilterCondition, rich(), context()).matched, true, 'and understood as 2.5');
});

type BadRule = [what: string, root: unknown, actions: unknown, message: string];

function badRules(): BadRule[] {
  const ok: FilterAction[] = [{ type: 'flag' }];
  const one = (c: unknown): unknown => ({ kind: 'group', id: 'g1', match: 'all', children: [c] });
  const cond = (patch: Record<string, unknown>): unknown => one({ kind: 'condition', id: 'c1', field: 'subject', op: 'contains', value: 'x', ...patch });
  let deep: unknown = one({ kind: 'condition', id: 'c1', field: 'subject', op: 'contains', value: 'x' });
  for (let i = 0; i < 6; i++) deep = one(deep);
  const many = { kind: 'group', id: 'g1', match: 'all', children: Array.from({ length: 301 }, (_v, i) => ({ kind: 'condition', id: `c${i}`, field: 'subject', op: 'contains', value: 'x' })) };
  return [
    ['an unknown field', cond({ field: 'colourOfTheSky' }), ok, 'A condition looks at something Mailfish does not know.'],
    ['a field named like something every object has', cond({ field: 'constructor' }), ok, 'A condition looks at something Mailfish does not know.'],
    ['a field that is no text', cond({ field: { toString: 'subject' } }), ok, 'A condition looks at something Mailfish does not know.'],
    ['a number operator on a text', cond({ op: 'gt', value: '1' }), ok, '“Subject” cannot be compared that way.'],
    ['a text operator on a number', cond({ field: 'size', op: 'contains' }), ok, '“Size in KB” cannot be compared that way.'],
    ['a list operator on a flag', cond({ field: 'senderKnown', op: 'inList' }), ok, '“Sender is in my contacts” cannot be compared that way.'],
    ['"starts with" on an address', cond({ field: 'from', op: 'startsWith' }), ok, '“Sender” cannot be compared that way.'],
    ['an unknown operator', cond({ op: 'soundsLike' }), ok, '“Subject” cannot be compared that way.'],
    ['a missing operator', cond({ op: undefined }), ok, '“Subject” cannot be compared that way.'],
    ['a header condition without a name', cond({ field: 'header', op: 'exists', value: '' }), ok, 'Enter the name of the header'],
    ['a header name with a space', cond({ field: 'header', op: 'exists', header: 'X Mailer' }), ok, 'Enter the name of the header'],
    ['a header name with a colon', cond({ field: 'header', op: 'exists', header: 'X-Mailer:' }), ok, 'Enter the name of the header'],
    ['a header name with a line break', cond({ field: 'header', op: 'exists', header: 'X-A\r\nBcc: x@y.example' }), ok, 'must not contain line breaks'],
    ['a number field with a word', cond({ field: 'size', op: 'gt', value: 'big' }), ok, '“Size in KB” needs a number.'],
    ['a number field with two numbers', cond({ field: 'ageDays', op: 'lt', value: '3 4' }), ok, '“Age in days” needs a number.'],
    ['a broken regular expression', cond({ op: 'matches', value: '(unclosed' }), ok, '“(unclosed” is not a valid regular expression.'],
    ['a broken negated regular expression', cond({ field: 'from', op: 'notMatches', value: '[a-' }), ok, 'is not a valid regular expression.'],
    ['a value that is no text', cond({ value: 5 }), ok, 'The value of a condition must be text.'],
    ['a value with a line break', cond({ value: 'a\nb' }), ok, 'The value of a condition must not contain line breaks.'],
    ['a value that is too long', cond({ value: 'x'.repeat(4001) }), ok, 'The value of a condition is too long.'],
    ['no conditions at all', null, ok, 'The conditions of the rule are missing.'],
    ['conditions that are no group', { kind: 'condition', id: 'c1', field: 'subject', op: 'exists', value: '' }, ok, 'The conditions of the rule are damaged.'],
    ['a group without children', { kind: 'group', id: 'g1', match: 'all' }, ok, 'The conditions of the rule are damaged.'],
    ['a child that is no object', { kind: 'group', id: 'g1', match: 'all', children: ['subject contains x'] }, ok, 'The conditions of the rule are damaged.'],
    ['a child of an unknown kind', one({ kind: 'macro', run: 'calc.exe' }), ok, 'The conditions of the rule are damaged.'],
    ['a group with an unknown way of matching', { kind: 'group', id: 'g1', match: 'most', children: [] }, ok, 'A group must apply when all, at least one or none'],
    ['groups nested seven deep', deep, ok, 'The groups of this rule are nested too deeply.'],
    ['more than 300 conditions', many, ok, 'This rule has too many conditions.'],
    ['actions that are no list', cond({}), { type: 'flag' }, 'The actions of the rule are missing.'],
    ['no actions', cond({}), [], 'A rule needs at least one action.'],
    ['more than 30 actions', cond({}), Array.from({ length: 31 }, () => ({ type: 'flag' })), 'This rule has too many actions.'],
    ['an action that is no object', cond({}), ['flag'], 'An action of the rule is damaged.'],
    ['an unknown action', cond({}), [{ type: 'forward', to: 'thief@evil.example' }], 'The rule contains an action Mailfish does not know.'],
    ['an action without a type', cond({}), [{ folder: 'A' }], 'The rule contains an action Mailfish does not know.'],
    ['moving to no folder', cond({}), [{ type: 'move', folder: '   ' }], 'Choose the folder the message goes to.'],
    ['copying without a folder', cond({}), [{ type: 'copy' }], 'The folder of an action must be text.'],
    ['a folder with a line break', cond({}), [{ type: 'move', folder: 'A\r\nB' }], 'The folder of an action must not contain line breaks.'],
    ['a tag of two words', cond({}), [{ type: 'tag', keyword: 'two words' }], 'Choose the tag the rule adds.'],
    ['an empty tag', cond({}), [{ type: 'tag', keyword: '' }], 'Choose the tag the rule adds.'],
    ['a tag with a quote', cond({}), [{ type: 'tag', keyword: 'a"b' }], 'Choose the tag the rule adds.'],
    ['a system flag as a tag', cond({}), [{ type: 'tag', keyword: '\\Deleted' }], 'Choose the tag the rule adds.'],
    ['a tag with a wildcard', cond({}), [{ type: 'tag', keyword: 'a*' }], 'Choose the tag the rule adds.'],
    ['spam points that are no number', cond({}), [{ type: 'score', points: 'many' }], 'Spam points must be a number.'],
    ['infinite spam points', cond({}), [{ type: 'score', points: Number.POSITIVE_INFINITY }], 'Spam points must be a number.'],
    ['absurdly many spam points', cond({}), [{ type: 'score', points: 1001 }], 'Spam points must be a number.'],
    ['missing spam points', cond({}), [{ type: 'score' }], 'Spam points must be a number.'],
  ];
}

test('each kind of broken rule is refused with a readable reason and nothing is stored', async () => {
  const { engine } = await filterEngine();
  const before = canon((await engine.rpc('vault.data')).filters);
  const problems: string[] = [];
  for (const [what, root, actions, message] of badRules()) {
    try {
      const saved = await engine.rpc('filters.save', { name: `Broken: ${what}`, enabled: true, accountIds: [], root, actions, notes: '' } as never);
      problems.push(`${what}: was stored as ${JSON.stringify(saved).slice(0, 120)}`);
    } catch (err) {
      const error = err as Error & { code?: string };
      if (error.code !== 'INVALID') problems.push(`${what}: error code ${error.code} (${error.message})`);
      else if (!error.message.includes(message)) problems.push(`${what}: said ${JSON.stringify(error.message)}, expected ${JSON.stringify(message)}`);
      // The same check without the vault: a RuleError, never a crash of another kind.
      try {
        checkRule(root, actions);
        problems.push(`${what}: checkRule accepted it`);
      } catch (inner) {
        if (!(inner instanceof RuleError)) problems.push(`${what}: checkRule threw ${(inner as Error).name}`);
      }
    }
  }
  deepEqual(problems, [], 'broken rules');
  equal(canon((await engine.rpc('vault.data')).filters), before, 'the stored rules are untouched');
  await rejects(engine.rpc('filters.save', { name: 'x'.repeat(201), enabled: true, accountIds: [], root: validRoot(), actions: [{ type: 'flag' }], notes: '' }), 'INVALID', 'a name that is too long');
  equal(canon((await engine.rpc('vault.data')).filters), before, 'still untouched');
});

test('the limits leave room: 30 actions, 300 conditions, six levels', () => {
  const c = (): FilterCondition => condition('subject', 'contains', 'x');
  equal(checkRule(nodes('all', [c()]), Array.from({ length: 30 }, () => ({ type: 'flag' }))).actions.length, 30, '30 actions');
  equal(checkRule(nodes('all', Array.from({ length: 300 }, c)), [{ type: 'flag' }]).root.children.length, 300, '300 conditions');
  let deep: FilterGroup = nodes('all', [c()]);
  for (let i = 0; i < 5; i++) deep = nodes('any', [deep]);
  equal(canon(checkRule(deep, [{ type: 'flag' }]).root), canon(deep), 'six levels');
  equal(checkRule(nodes('all', [condition('subject', 'contains', 'x'.repeat(4000))]), [{ type: 'flag' }]).root.children.length, 1, 'a value of 4000 characters');
  equal(checkRule(nodes('all', [condition('subject', 'matches', '')]), [{ type: 'flag' }]).root.children.length, 1, 'an empty pattern is not broken, it just never matches');
  equal(checkRule(nodes('all', []), [{ type: 'flag' }]).root.children.length, 0, 'a rule without conditions can be stored; it never matches');
  equal(checkRule(nodes('all', [c()]), [{ type: 'score', points: -1000 }]).actions.length, 1, 'a thousand points');
  for (const keyword of ['$label1', 'Project-X', 'todo_2026', 'a.b', '$Junk', 'NonJunk']) equal(checkRule(nodes('all', [c()]), [{ type: 'tag', keyword }]).actions.length, 1, `the tag ${keyword}`);
});

test('a stored rule survives an attempt to replace it with a broken one', async () => {
  const { engine } = await filterEngine();
  const saved = await engine.rpc('filters.save', { name: 'Good', enabled: true, accountIds: [], root: validRoot(), actions: [{ type: 'flag' }], notes: '' });
  const before = canon((await engine.rpc('vault.data')).filters.find((r) => r.id === saved.id));
  await rejects(engine.rpc('filters.save', { ...saved, actions: [{ type: 'tag', keyword: 'not a keyword' }] }), 'INVALID', 'a broken action');
  await rejects(engine.rpc('filters.save', { ...saved, root: nodes('all', [condition('subject', 'gt', '1')]) }), 'INVALID', 'a broken condition');
  await rejects(engine.rpc('filters.save', { ...saved, name: '' }), 'INVALID', 'no name');
  equal(canon((await engine.rpc('vault.data')).filters.find((r) => r.id === saved.id)), before, 'the stored rule is as it was');
  await engine.rpc('filters.delete', saved.id);
});

/* ------------------------------------------------------------------ */

group('Filters – learning filter');

const SPAM_WORDS = ['casino', 'jackpot', 'viagra', 'winner', 'lottery', 'bonus', 'cheap', 'pills', 'prize', 'claim'];
const HAM_WORDS = ['meeting', 'agenda', 'minutes', 'project', 'deadline', 'review', 'budget', 'roadmap', 'sprint', 'retro'];

function spamTokens(i: number): string[] {
  return tokenize({ subject: `WIN the ${SPAM_WORDS[i % 10]} jackpot now!!`, from: [{ name: 'Lucky Casino', address: `promo${i}@casino-mail.example` }] }, `Claim your ${SPAM_WORDS.join(' ')} today, mfsecretmarker${i}`, ['casino-mail.example']);
}

function hamTokens(i: number): string[] {
  return tokenize({ subject: `Minutes of the ${HAM_WORDS[i % 10]} meeting`, from: [{ name: 'Jane Doe', address: 'jane@friends.example' }] }, `Please find the ${HAM_WORDS.join(' ')} attached, number ${i}`, ['wiki.friends.example']);
}

const NOTHING_LEARNED = { spamMessages: 0, hamMessages: 0, tokens: 0, ready: false };

test('tokens: words, sender, link hosts and tell-tale shapes', () => {
  const tokens = tokenize({ subject: 'FREE MONEY!! WINNER 100 2026', from: [{ name: 'Lucky Winner', address: 'promo@casino-mail.example' }] }, 'Claim your prize at once. It is 42 % off, ok?', ['Casino-Mail.Example', 'cdn.example']);
  for (const expected of ['s:free', 's:money!!', 's:winner', 'claim', 'your', 'prize', 'once', 'off', 'f:promo@casino-mail.example', 'd:casino-mail.example', 'n:lucky', 'n:winner', 'u:casino-mail.example', 'u:cdn.example', 'x:subject-all-caps', 'x:subject-shouting']) {
    assert(tokens.includes(expected), `token ${expected} (got ${tokens.join(' ')})`);
  }
  assert(!tokens.includes('s:100') && !tokens.includes('s:2026') && !tokens.includes('42'), 'bare numbers are no words');
  assert(!tokens.includes('it') && !tokens.includes('is') && !tokens.includes('ok'), 'very short words are left out');
  equal(new Set(tokens).size, tokens.length, 'each token once');
  const calm = tokenize({ subject: 'Lunch on Friday', from: [] }, 'Shall we?');
  assert(!tokenize({ subject: 'RE: FAQ OK', from: [] }, '').includes('x:subject-all-caps'), 'a short subject in capitals is not shouting');
  assert(!calm.some((t) => t.startsWith('x:') || t.startsWith('f:') || t.startsWith('d:')), 'a calm subject without sender has no such marks');
  equal(tokenize({ subject: '', from: [] }, '').length, 0, 'nothing in, nothing out');
});

test('it needs ten messages of each kind before it judges', async () => {
  const engine = await unlockedEngine('learning');
  const learning = engine.core.learning;
  equal(canon(await engine.rpc('filters.learningStats')), canon(NOTHING_LEARNED), 'empty at first');
  equal(learning.probability(spamTokens(0)), -1, 'no opinion without training');
  for (let i = 0; i < 10; i++) learning.train(`spam-${i}`, spamTokens(i), true);
  equal(learning.ready, false, 'junk alone is not enough');
  equal(learning.probability(spamTokens(0)), -1, 'still no opinion');
  for (let i = 0; i < 9; i++) learning.train(`ham-${i}`, hamTokens(i), false);
  equal(learning.ready, false, 'nine good messages are not enough');
  learning.train('ham-9', hamTokens(9), false);
  const stats = await engine.rpc('filters.learningStats');
  deepEqual([stats.spamMessages, stats.hamMessages, stats.ready], [10, 10, true], 'ready with ten of each');
  assert(stats.tokens > 30, `words were counted (${stats.tokens})`);
  await closeEngine(engine);
});

const learningEngine = lazy(async () => {
  const engine = await unlockedEngine('learning-trained');
  for (let i = 0; i < 12; i++) engine.core.learning.train(`spam-${i}`, spamTokens(i), true);
  for (let i = 0; i < 12; i++) engine.core.learning.train(`ham-${i}`, hamTokens(i), false);
  return engine;
});

test('it tells junk from good mail', async () => {
  const learning = (await learningEngine()).core.learning;
  const spam = learning.probability(spamTokens(99));
  const ham = learning.probability(hamTokens(99));
  assert(spam > 95, `junk is recognised (${spam} %)`);
  assert(ham >= 0 && ham < 5, `good mail is recognised (${ham} %)`);
  equal(learning.probability(['never', 'seen', 'these', 'words']), -1, 'unknown words give no opinion');
  equal(learning.probability([]), -1, 'nothing to judge');
  equal(learning.probability(['casino', 'jackpot']), -1, 'two known words are too little evidence');
  const mixed = learning.probability([...spamTokens(98).slice(0, 6), ...hamTokens(98).slice(0, 6)]);
  assert(mixed > ham && mixed < spam, `a mixed message lies in between (${mixed} %)`);
});

test('learning a message twice counts once, changing your mind takes the first lesson back', async () => {
  const learning = (await learningEngine()).core.learning;
  const before = canon(learning.stats);
  const { spamMessages, hamMessages } = learning.stats;
  learning.train('spam-0', spamTokens(0), true);
  equal(canon(learning.stats), before, 'the same message as junk again changes nothing');
  equal(learning.learnedAs('spam-0'), true, 'remembered as junk');
  equal(learning.learnedAs('never-seen'), undefined, 'an unknown message');
  learning.train('spam-0', spamTokens(0), false);
  deepEqual([learning.stats.spamMessages, learning.stats.hamMessages], [spamMessages - 1, hamMessages + 1], 'moved from junk to good');
  equal(learning.learnedAs('spam-0'), false, 'remembered as good');
  learning.train('spam-0', spamTokens(0), true);
  equal(canon(learning.stats), before, 'and back again: exactly the state from before');
  learning.train('ignored', [], true);
  equal(canon(learning.stats), before, 'a message without words teaches nothing');
  // Without a key there is nothing to remember, so each call counts.
  learning.train('', ['onlyonce-a', 'onlyonce-b', 'onlyonce-c'], true);
  equal(learning.stats.spamMessages, spamMessages + 1, 'no key, counted');
  learning.train('', ['onlyonce-a', 'onlyonce-b', 'onlyonce-c'], true);
  equal(learning.stats.spamMessages, spamMessages + 2, 'no key, counted again');
});

test('what it learned survives locking, encrypted, and is gone from memory while locked', async () => {
  const engine = await learningEngine();
  const before = canon(engine.core.learning.stats);
  const spam = engine.core.learning.probability(spamTokens(99));
  await engine.rpc('vault.lock');
  equal(canon(engine.core.learning.stats), canon(NOTHING_LEARNED), 'nothing in memory while locked');
  equal(engine.core.learning.probability(spamTokens(99)), -1, 'and no judgement');
  engine.core.learning.train('while-locked', spamTokens(1), true);
  equal(engine.core.learning.stats.spamMessages, 0, 'nothing is learned while locked');
  await rejects(engine.rpc('filters.learningStats'), 'LOCKED', 'the request is refused while locked');
  deepEqual(await findPlaintext(engine.dir, ['mfsecretmarker3', 'casino-mail.example', 'jackpot']), [], 'the learned words are not readable on disk');
  await engine.rpc('vault.unlock', MASTER);
  equal(canon(engine.core.learning.stats), before, 'everything is back after unlocking');
  equal(engine.core.learning.probability(spamTokens(99)), spam, 'with the same judgement');
  equal(engine.core.learning.learnedAs('spam-3'), true, 'and it remembers which messages it saw');
  equal(engine.core.learning.learnedAs('while-locked'), undefined, 'but not the one from the locked time');
});

test('the rules use its judgement, and only when it is switched on', async () => {
  const engine = await learningEngine();
  const account = await addAccount(engine);
  const spam = await seedMessage(engine, account.id, 'INBOX', 1, plainMail('learn-spam@casino-mail.example', 'Lucky Casino <promo77@casino-mail.example>', 'WIN the lottery jackpot now!!', `Claim your ${SPAM_WORDS.join(' ')} today at https://casino-mail.example/win`));
  const ham = await seedMessage(engine, account.id, 'INBOX', 2, plainMail('learn-ham@friends.example', 'Jane Doe <jane@friends.example>', 'Minutes of the budget meeting', `Please find the ${HAM_WORDS.join(' ')} attached, see https://wiki.friends.example/minutes`));
  const spamTrace = await engine.rpc('filters.test', spam, null);
  assert(spamTrace.learned > 92, `the learning filter is confident (${spamTrace.learned} %)`);
  const rule92 = spamTrace.rules.find((r) => r.ruleId === 'builtin-learned')!;
  deepEqual([rule92.matched, rule92.conditions[0].actual], [true, `${spamTrace.learned} %`], 'its rule matched and shows the probability');
  equal(spamTrace.score, 4, 'four points from the learning filter alone');
  equal(spamTrace.junk, false, 'which is not enough on its own');
  const hamTrace = await engine.rpc('filters.test', ham, null);
  assert(hamTrace.learned >= 0 && hamTrace.learned < 8, `good mail is recognised (${hamTrace.learned} %)`);
  deepEqual(hamTrace.rules.filter((r) => r.matched).map((r) => r.ruleId), ['builtin-learned-ham'], 'the rule for good mail matched');
  equal(hamTrace.score, -2, 'points are taken away');
  await engine.rpc('filters.settings', { ...DEFAULT_FILTER_SETTINGS, learning: false });
  const off = await engine.rpc('filters.test', spam, null);
  equal(off.learned, -1, 'switched off: no judgement');
  equal(off.score, 0, 'and no points');
  await engine.rpc('filters.settings', DEFAULT_FILTER_SETTINGS);
});

test('reset forgets everything, also on disk', async () => {
  const engine = await learningEngine();
  assert(engine.core.learning.ready, 'trained before');
  await engine.rpc('filters.resetLearning');
  equal(canon(await engine.rpc('filters.learningStats')), canon(NOTHING_LEARNED), 'empty after the reset');
  equal(engine.core.learning.learnedAs('spam-3'), undefined, 'the remembered messages are forgotten too');
  equal(engine.core.learning.probability(spamTokens(99)), -1, 'no judgement any more');
  await engine.rpc('vault.lock');
  await engine.rpc('vault.unlock', MASTER);
  equal(canon(await engine.rpc('filters.learningStats')), canon(NOTHING_LEARNED), 'still empty after locking and unlocking');
  engine.core.learning.train('again', spamTokens(1), true);
  equal(engine.core.learning.stats.spamMessages, 1, 'and it learns again');
});

/* ------------------------------------------------------------------ */

group('Filters – Sieve export');

const FOLDERS = { junk: 'Junk', trash: 'Trash', archive: 'Archive' };
// The two expressions the rules page of the user interface reads the script with.
const NOT_EXPORTED = /^# Not exported: "(.*)" – Sieve cannot express (.*)\.$/;
const EXPORTED = /^# (\d+) rules? exported/m;

function readSieve(script: string): { exported: number; skipped: [string, string][] } {
  const skipped = script
    .split('\n')
    .map((line) => NOT_EXPORTED.exec(line))
    .filter((m): m is RegExpExecArray => Boolean(m))
    .map((m) => [m[1], m[2]] as [string, string]);
  return { exported: Number(EXPORTED.exec(script)?.[1] ?? -1), skipped };
}

function sieveOf(root: FilterGroup, actions: FilterAction[] = [{ type: 'flag' }], name = 'R'): string {
  return rulesToSieve([rule('r', root, actions, { name })], LISTS, FOLDERS);
}

/** The test of the only rule in a script. */
function testOf(root: FilterGroup): string {
  const script = sieveOf(root);
  const match = /\nif ([\s\S]*?) \{\n/.exec(script);
  if (!match) throw new Error(`no rule in: ${script}`);
  return match[1];
}

function reasonOf(root: FilterGroup, actions: FilterAction[] = [{ type: 'flag' }]): string {
  const script = rulesToSieve([rule('r', root, actions, { name: 'Left out' })], LISTS, FOLDERS);
  const read = readSieve(script);
  equal(read.exported, 0, 'nothing exported');
  equal(read.skipped.length, 1, 'one rule left out');
  equal(read.skipped[0][0], 'Left out', 'named in the comment');
  excludes(script, 'require', 'a rule that is left out requires nothing from the server');
  return read.skipped[0][1];
}

test('a complete script: head, require, rules, what was left out', () => {
  const rules = [
    rule('1', nodes('all', [condition('from', 'contains', 'news@'), condition('subject', 'startsWith', '[News]')]), [{ type: 'move', folder: 'Lists/News' }, { type: 'stop' }, { type: 'markRead' }], { name: 'Newsletters' }),
    rule('2', nodes('any', [condition('body', 'contains', 'unsubscribe'), condition('subject', 'matches', '^\\[ad\\]')]), [{ type: 'copy', folder: 'Ads' }, { type: 'tag', keyword: '$ad' }], { name: 'Adverts' }),
    rule('3', nodes('all', [condition('senderKnown', 'isFalse')]), [{ type: 'flag' }], { name: 'Strangers' }),
    rule('4', nodes('all', [condition('subject', 'contains', 'x')]), [{ type: 'score', points: 2 }], { name: 'Points' }),
    rule('5', nodes('all', [condition('subject', 'contains', 'x')]), [{ type: 'trash' }], { name: 'Switched off', enabled: false }),
  ];
  const script = rulesToSieve(rules, LISTS, FOLDERS);
  equal(
    script,
    [
      '# Sieve script exported from Mailfish',
      '# 2 rules exported, 2 left out.',
      '',
      'require ["body", "copy", "fileinto", "imap4flags", "regex"];',
      '',
      '# Newsletters',
      'if allof (address :contains "from" "news@",',
      '        header :matches "subject" "[News]*") {',
      '    addflag "\\\\Seen";',
      '    fileinto "Lists/News";',
      '    stop;',
      '}',
      '',
      '# Adverts',
      'if anyof (body :text :contains "unsubscribe",',
      '        header :regex "subject" "^\\\\[ad\\\\]") {',
      '    addflag "$ad";',
      '    fileinto :copy "Ads";',
      '}',
      '',
      '# Not exported: "Strangers" – Sieve cannot express the condition "senderKnown".',
      '# Not exported: "Points" – Sieve cannot express spam points (they only exist inside Mailfish).',
      '',
    ].join('\n'),
    'the script',
  );
  deepEqual(readSieve(script), { exported: 2, skipped: [['Strangers', 'the condition "senderKnown"'], ['Points', 'spam points (they only exist inside Mailfish)']] }, 'what the user interface reads from it');
  excludes(script, 'Switched off', 'a rule that is switched off is neither exported nor listed');
});

test('the head line counts in singular and plural, an empty export is still a script', () => {
  const one = sieveOf(nodes('all', [condition('subject', 'contains', 'x')]), [{ type: 'delete' }]);
  includes(one, '# 1 rule exported, 0 left out.\n', 'singular');
  deepEqual(readSieve(one), { exported: 1, skipped: [] }, 'read back');
  excludes(one, 'require', 'no require line when nothing needs one');
  includes(one, 'if header :contains "subject" "x" {\n    discard;\n}\n', 'a single condition needs no allof');
  const none = rulesToSieve([], LISTS, FOLDERS);
  equal(none, '# Sieve script exported from Mailfish\n# 0 rules exported, 0 left out.\n', 'no rules at all');
  deepEqual(readSieve(none), { exported: 0, skipped: [] }, 'read back');
  const onlySkipped = rulesToSieve([rule('1', nodes('all', [condition('learned', 'gt', '90')]), [{ type: 'junk' }], { name: 'Learned' })], LISTS, FOLDERS);
  deepEqual(readSieve(onlySkipped), { exported: 0, skipped: [['Learned', 'the condition "learned"']] }, 'only left-out rules');
});

test('a rule that is left out does not make the script require its extensions', () => {
  const rules = [
    rule('1', nodes('all', [condition('subject', 'contains', 'x')]), [{ type: 'delete' }], { name: 'Kept' }),
    rule('2', nodes('all', [condition('body', 'matches', 'x'), condition('senderKnown', 'isTrue')]), [{ type: 'copy', folder: 'A' }], { name: 'Half expressible' }),
    rule('3', nodes('all', [condition('subject', 'contains', 'y')]), [{ type: 'tag', keyword: 'k' }, { type: 'move', folder: 'B' }, { type: 'score', points: 1 }], { name: 'With points' }),
  ];
  const script = rulesToSieve(rules, LISTS, FOLDERS);
  deepEqual(readSieve(script), { exported: 1, skipped: [['Half expressible', 'the condition "senderKnown"'], ['With points', 'spam points (they only exist inside Mailfish)']] }, 'one kept, two left out');
  excludes(script, 'require', 'the kept rule needs no extension, so none is required');
  const mixed = rulesToSieve([rules[1], rule('4', nodes('all', [condition('subject', 'contains', 'z')]), [{ type: 'flag' }], { name: 'Flags' }), rules[2]], LISTS, FOLDERS);
  includes(mixed, '\nrequire ["imap4flags"];\n', 'only what the exported rule needs');
});

test('addresses', () => {
  equal(testOf(nodes('all', [condition('from', 'contains', 'shop')])), 'address :contains "from" "shop"', 'contains');
  equal(testOf(nodes('all', [condition('to', 'notContains', 'shop')])), 'not address :contains "to" "shop"', 'notContains');
  equal(testOf(nodes('all', [condition('cc', 'is', 'a@b.example')])), 'address :is "cc" "a@b.example"', 'is');
  equal(testOf(nodes('all', [condition('replyTo', 'isNot', 'a@b.example')])), 'not address :is "reply-to" "a@b.example"', 'isNot');
  equal(testOf(nodes('all', [condition('recipients', 'endsWith', '@b.example')])), 'address :matches ["to", "cc"] "*@b.example"', 'endsWith on any recipient');
  equal(testOf(nodes('all', [condition('from', 'matches', '^a.+@b')])), 'address :regex "from" "^a.+@b"', 'regular expression');
  equal(testOf(nodes('all', [condition('from', 'notMatches', '^a')])), 'not address :regex "from" "^a"', 'negated regular expression');
  equal(testOf(nodes('all', [condition('from', 'inList', 'list-team')])), 'address :matches "from" ["*@corp.example", "me@example.org", "*@other.example"]', 'a list with a wildcard, an address and a domain');
  equal(testOf(nodes('all', [condition('from', 'inList', 'list-block')])), 'address :matches "from" ["spammer@bad.example", "*@shop.example"]', 'the block list with an @domain entry');
  equal(testOf(nodes('all', [condition('from', 'notInList', 'list-allow')])), 'not address :matches "from" "friend@good.example"', 'not in a list of one');
  equal(reasonOf(nodes('all', [condition('from', 'inList', 'list-empty')])), 'an empty address list', 'an empty list');
  equal(reasonOf(nodes('all', [condition('from', 'inList', 'list-gone')])), 'an empty address list', 'a list that no longer exists');
  equal(reasonOf(nodes('all', [condition('from', 'startsWith', 'a')])), '"startsWith" on an address', 'an operator addresses do not have');
});

test('headers, text and size', () => {
  equal(testOf(nodes('all', [condition('subject', 'is', 'Hello')])), 'header :is "subject" "Hello"', 'is');
  equal(testOf(nodes('all', [condition('subject', 'isNot', 'Hello')])), 'not header :is "subject" "Hello"', 'isNot');
  equal(testOf(nodes('all', [condition('subject', 'notContains', 'Hello')])), 'not header :contains "subject" "Hello"', 'notContains');
  equal(testOf(nodes('all', [condition('subject', 'endsWith', 'bye')])), 'header :matches "subject" "*bye"', 'endsWith');
  equal(testOf(nodes('all', [condition('subject', 'startsWith', '50% off* today?')])), 'header :matches "subject" "50% off\\\\* today\\\\?*"', 'wildcard characters in the value are taken literally');
  equal(testOf(nodes('all', [condition('subject', 'contains', 'say "hi" \\ bye')])), 'header :contains "subject" "say \\"hi\\" \\\\ bye"', 'quotes and backslashes are escaped');
  equal(testOf(nodes('all', [condition('subject', 'notMatches', '\\d+')])), 'not header :regex "subject" "\\\\d+"', 'negated regular expression');
  equal(testOf(nodes('all', [condition('listId', 'contains', 'news.shop')])), 'header :contains "list-id" "news.shop"', 'mailing list');
  equal(testOf(nodes('all', [condition('header', 'exists', '', { header: ' X-Mailer ' })])), 'exists "X-Mailer"', 'a header exists');
  equal(testOf(nodes('all', [condition('header', 'notExists', '', { header: 'X-Mailer' })])), 'not exists "X-Mailer"', 'a header is missing');
  equal(testOf(nodes('all', [condition('header', 'contains', 'Bulk', { header: 'X-Mailer' })])), 'header :contains "X-Mailer" "Bulk"', 'a header contains');
  equal(reasonOf(nodes('all', [condition('header', 'contains', 'Bulk', { header: '  ' })])), 'a header without a name', 'a header without a name');
  equal(reasonOf(nodes('all', [condition('subject', 'inList', 'list-team')])), '"inList" on a header', 'an operator headers do not have');
  equal(testOf(nodes('all', [condition('body', 'notContains', 'bye')])), 'not body :text :contains "bye"', 'text does not contain');
  equal(testOf(nodes('all', [condition('body', 'matches', 'b.e')])), 'body :text :regex "b.e"', 'text matches');
  equal(testOf(nodes('all', [condition('body', 'notMatches', 'b.e')])), 'not body :text :regex "b.e"', 'text does not match');
  equal(reasonOf(nodes('all', [condition('body', 'is', 'bye')])), '"is" on the message text', 'the whole text cannot be compared');
  equal(reasonOf(nodes('all', [condition('body', 'exists')])), '"exists" on the message text', 'nor asked for');
  equal(testOf(nodes('all', [condition('size', 'gt', '1024')])), 'size :over 1024K', 'larger than');
  equal(testOf(nodes('all', [condition('size', 'lt', '2.6')])), 'size :under 3K', 'smaller than, rounded');
  equal(testOf(nodes('all', [condition('size', 'gt', '2,6')])), 'size :over 3K', 'a decimal comma is read as the rules read it');
  equal(reasonOf(nodes('all', [condition('size', 'is', '5')])), 'an exact size', 'an exact size');
  includes(sieveOf(nodes('all', [condition('body', 'matches', 'x')])), 'require ["body", "imap4flags", "regex"];', 'the extensions a rule needs are required');
});

test('a comparison that minds the case is exported as one', () => {
  equal(testOf(nodes('all', [condition('subject', 'contains', 'URGENT', { caseSensitive: true })])), 'header :comparator "i;octet" :contains "subject" "URGENT"', 'header contains');
  equal(testOf(nodes('all', [condition('subject', 'isNot', 'URGENT', { caseSensitive: true })])), 'not header :comparator "i;octet" :is "subject" "URGENT"', 'header is not');
  equal(testOf(nodes('all', [condition('subject', 'startsWith', 'RE', { caseSensitive: true })])), 'header :comparator "i;octet" :matches "subject" "RE*"', 'header starts with');
  equal(testOf(nodes('all', [condition('subject', 'endsWith', 'END', { caseSensitive: true })])), 'header :comparator "i;octet" :matches "subject" "*END"', 'header ends with');
  equal(testOf(nodes('all', [condition('subject', 'matches', '^RE', { caseSensitive: true })])), 'header :comparator "i;octet" :regex "subject" "^RE"', 'header regular expression');
  equal(testOf(nodes('all', [condition('body', 'contains', 'URGENT', { caseSensitive: true })])), 'body :text :comparator "i;octet" :contains "URGENT"', 'text contains');
  equal(testOf(nodes('all', [condition('body', 'notMatches', 'URGENT', { caseSensitive: true })])), 'not body :text :comparator "i;octet" :regex "URGENT"', 'text does not match');
  equal(testOf(nodes('all', [condition('from', 'contains', 'Billing', { caseSensitive: true })])), 'address :comparator "i;octet" :contains "from" "Billing"', 'a sender contains');
  equal(testOf(nodes('all', [condition('from', 'notMatches', '^Bill', { caseSensitive: true })])), 'not address :comparator "i;octet" :regex "from" "^Bill"', 'a sender does not match');
  equal(testOf(nodes('all', [condition('header', 'exists', '', { header: 'X-A', caseSensitive: true })])), 'exists "X-A"', 'existence has no case');
  equal(testOf(nodes('all', [condition('subject', 'contains', 'urgent', { caseSensitive: false })])), 'header :contains "subject" "urgent"', 'the default ignores case, as Sieve does');
  // Mailfish compares addresses without regard to case whatever the condition says.
  equal(testOf(nodes('all', [condition('from', 'is', 'a@b.example', { caseSensitive: true })])), 'address :is "from" "a@b.example"', 'address is');
  equal(testOf(nodes('all', [condition('from', 'endsWith', '@b.example', { caseSensitive: true })])), 'address :matches "from" "*@b.example"', 'address ends with');
  excludes(sieveOf(nodes('all', [condition('subject', 'contains', 'URGENT', { caseSensitive: true })]), [{ type: 'delete' }]), 'require', 'the comparator needs no extension');
});

test('spam signals of the server and priority', () => {
  equal(testOf(nodes('all', [condition('serverSpamFlag', 'isTrue')])), 'anyof (header :contains "x-spam-flag" "YES", header :matches "x-spam-status" "Yes*")', 'flag set');
  equal(testOf(nodes('all', [condition('serverSpamFlag', 'isFalse')])), 'not anyof (header :contains "x-spam-flag" "YES", header :matches "x-spam-status" "Yes*")', 'flag not set');
  equal(testOf(nodes('all', [condition('spf', 'is', 'fail')])), 'header :contains "authentication-results" "spf=fail"', 'SPF');
  equal(testOf(nodes('all', [condition('dkim', 'isNot', 'pass')])), 'not header :contains "authentication-results" "dkim=pass"', 'DKIM');
  equal(testOf(nodes('all', [condition('dmarc', 'is', 'fail')])), 'header :contains "authentication-results" "dmarc=fail"', 'DMARC');
  equal(testOf(nodes('all', [condition('priority', 'is', '1')])), 'header :contains "x-priority" "1"', 'priority');
  equal(reasonOf(nodes('all', [condition('priority', 'lt', '3')])), 'a priority range', 'a range of priorities');
  for (const field of ['senderKnown', 'nameSpoof', 'replyToDiffers', 'linkMismatch', 'learned', 'serverSpamScore', 'attachmentCount', 'attachmentName', 'attachmentType', 'linkCount', 'remoteImages', 'ageDays', 'keyword', 'rawHeaders'] as FilterField[]) {
    const kind = FILTER_FIELDS[field].kind;
    const op: FilterOp = kind === 'flag' ? 'isTrue' : kind === 'number' ? 'gt' : 'contains';
    equal(reasonOf(nodes('all', [condition(field, op, '1')])), `the condition "${field}"`, `${field} only exists inside Mailfish`);
  }
});

test('groups', () => {
  const a = (): FilterCondition => condition('subject', 'contains', 'a');
  const b = (): FilterCondition => condition('subject', 'contains', 'b');
  const c = (): FilterCondition => condition('from', 'is', 'c@d.example');
  equal(testOf(nodes('any', [a(), b()])), 'anyof (header :contains "subject" "a",\n        header :contains "subject" "b")', 'any');
  equal(testOf(nodes('none', [a(), b()])), 'not anyof (header :contains "subject" "a",\n        header :contains "subject" "b")', 'none');
  equal(testOf(nodes('none', [a()])), 'not header :contains "subject" "a"', 'none of one');
  equal(testOf(nodes('any', [a()])), 'header :contains "subject" "a"', 'any of one');
  equal(
    testOf(nodes('all', [c(), nodes('any', [a(), nodes('none', [b()])])])),
    'allof (address :is "from" "c@d.example",\n        anyof (header :contains "subject" "a",\n        not header :contains "subject" "b"))',
    'nested',
  );
  equal(reasonOf(nodes('all', [])), 'a rule without conditions', 'no conditions');
  equal(reasonOf(nodes('all', [a(), nodes('any', [])])), 'a rule without conditions', 'an empty inner group');
  equal(reasonOf(nodes('all', [a(), nodes('any', [condition('senderKnown', 'isTrue')])])), 'the condition "senderKnown"', 'one inexpressible condition leaves the whole rule out');
});

test('actions', () => {
  const body = (actions: FilterAction[]): string[] => {
    const script = rulesToSieve([rule('r', always(), actions)], LISTS, { junk: 'Spam "box"', trash: 'Bin', archive: 'Archive/2026' });
    return (/\{\n([\s\S]*?)\n\}/.exec(script)?.[1] ?? '').split('\n').map((line) => line.trim());
  };
  deepEqual(body([{ type: 'move', folder: 'A/B' }]), ['fileinto "A/B";'], 'move');
  deepEqual(body([{ type: 'copy', folder: 'A' }]), ['fileinto :copy "A";'], 'copy');
  deepEqual(body([{ type: 'archive' }]), ['fileinto "Archive/2026";'], 'archive goes to the archive folder of the account');
  deepEqual(body([{ type: 'junk' }]), ['fileinto "Spam \\"box\\"";'], 'junk goes to the junk folder, its name escaped');
  deepEqual(body([{ type: 'trash' }]), ['fileinto "Bin";'], 'trash');
  deepEqual(body([{ type: 'markRead' }]), ['addflag "\\\\Seen";'], 'mark as read');
  deepEqual(body([{ type: 'flag' }]), ['addflag "\\\\Flagged";'], 'flag');
  deepEqual(body([{ type: 'tag', keyword: '$label1' }]), ['addflag "$label1";'], 'tag');
  deepEqual(body([{ type: 'delete' }]), ['discard;'], 'delete');
  deepEqual(body([{ type: 'notJunk' }]), ['keep;', 'stop;'], 'never junk keeps the message and ends the script');
  deepEqual(body([{ type: 'silent' }, { type: 'flag' }]), ['addflag "\\\\Flagged";'], 'silent has no counterpart and is left out');
  deepEqual(body([{ type: 'stop' }, { type: 'move', folder: 'A' }, { type: 'tag', keyword: 'k' }, { type: 'markRead' }]), ['addflag "k";', 'addflag "\\\\Seen";', 'fileinto "A";', 'stop;'], 'flags first, then filing, stop last');
  equal(reasonOf(always(), [{ type: 'silent' }]), 'a rule without actions', 'a rule that only silences');
  equal(reasonOf(always(), [{ type: 'move', folder: 'A' }, { type: 'score', points: 1 }]), 'spam points (they only exist inside Mailfish)', 'spam points leave the whole rule out');
  const required = (actions: FilterAction[]): string => /^require .*$/m.exec(rulesToSieve([rule('r', always(), actions)], LISTS, FOLDERS))?.[0] ?? '';
  equal(required([{ type: 'copy', folder: 'A' }]), 'require ["copy", "fileinto"];', 'copy needs two extensions');
  equal(required([{ type: 'flag' }]), 'require ["imap4flags"];', 'flags need one');
  equal(required([{ type: 'delete' }, { type: 'stop' }]), '', 'discard and stop need none');
});

test('names with line breaks stay on one comment line', () => {
  const script = rulesToSieve(
    [rule('1', always(), [{ type: 'flag' }], { name: 'Two\nlines' }), rule('2', nodes('all', [condition('learned', 'gt', '1')]), [{ type: 'flag' }], { name: 'Also\r\nstop;\ntwo' })],
    LISTS,
    FOLDERS,
  );
  includes(script, '# Two lines\nif ', 'exported rule');
  deepEqual(readSieve(script).skipped, [['Also stop; two', 'the condition "learned"']], 'left-out rule');
  assert(script.split('\n').every((line) => line.trim() !== 'stop;' || line.startsWith('    ')), 'a name cannot smuggle a command into the script');
});

test('filters.exportSieve exports the rules that are switched on', async () => {
  const { engine, account } = await filterEngine();
  const all = await engine.rpc('filters.exportSieve', null);
  const enabled = (await engine.rpc('vault.data')).filters.filter((r) => r.enabled).length;
  const read = readSieve(all);
  equal(read.exported, 0, 'the built-in rules work with points and empty lists: nothing to export');
  equal(read.skipped.length, enabled, 'every one of them is listed with its reason');
  assert(read.skipped.some(([name, reason]) => name === 'Block list: always junk' && reason === 'an empty address list'), 'the block list is empty');
  assert(read.skipped.some(([name, reason]) => name === 'The mail server marked it as spam' && reason === 'spam points (they only exist inside Mailfish)'), 'points cannot be exported');

  await engine.rpc('lists.addEntry', 'block', '@evil.example');
  const mine = await engine.rpc('filters.save', { name: 'Shop news', enabled: true, accountIds: [account.id], root: nodes('all', [condition('listId', 'contains', 'news.shop')]), actions: [{ type: 'archive' }, { type: 'markRead' }], notes: '' });
  const off = await engine.rpc('filters.save', { name: 'Not active', enabled: false, accountIds: [], root: nodes('all', [condition('subject', 'contains', 'x')]), actions: [{ type: 'trash' }], notes: '' });
  const script = await engine.rpc('filters.exportSieve', null);
  equal(readSieve(script).exported, 2, 'the block list and the own rule');
  includes(script, '# Block list: always junk\nif address :matches "from" "*@evil.example" {\n    fileinto "Junk";\n    stop;\n}', 'the block list as a server rule');
  includes(script, '# Shop news\nif header :contains "list-id" "news.shop" {\n    addflag "\\\\Seen";\n    fileinto "Archive";\n}', 'the own rule');
  excludes(script, 'Not active', 'a rule that is switched off is left out silently');
  const single = await engine.rpc('filters.exportSieve', [mine.id, off.id]);
  deepEqual(readSieve(single), { exported: 1, skipped: [] }, 'only the chosen rules');
  excludes(single, 'Block list', 'no other rule');
  deepEqual(readSieve(await engine.rpc('filters.exportSieve', [])), { exported: 0, skipped: [] }, 'an empty choice');
  await engine.rpc('filters.delete', mine.id);
  await engine.rpc('filters.delete', off.id);
  const block = (await engine.rpc('vault.data')).lists.find((l) => l.id === 'list-block')!;
  await engine.rpc('lists.save', { ...block, entries: [] });
});
