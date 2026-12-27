/*
 * Mailfish – offline tests of the folder list, moving messages between accounts, the filter
 * assistant and the protection page.
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { assert, deepEqual, equal, excludes, group, includes, rejects, test, viewDocument, type Engine } from './harness';
import { addAccount, seedMessage, unlockedEngine } from './unit-helpers';
import type { FilterRule, FolderInfo, MessageFacts, MessageRef, SpecialRole } from '../src/shared/types';
import { assistantChoices, commonWords, conditionsOf, nameOf, plainSubject, preferredChoice, ruleForFolder, ruleThatCovers, withAlternatives } from '../src/shared/assistant';
import { condition, group as ruleGroup } from '../src/shared/defaults';
import { accountCounts, buildFolderTree, canMoveInto, findFolderPath, flattenTree, placeFolder, renamedPath, siblingsOf } from '../src/shared/foldertree';

const folder = (path: string, patch: Partial<FolderInfo> = {}): FolderInfo => {
  const delimiter = patch.delimiter ?? '/';
  const at = path.lastIndexOf(delimiter);
  return { accountId: 'a', path, name: at < 0 ? path : path.slice(at + delimiter.length), delimiter, parent: at < 0 ? '' : path.slice(0, at), role: null, flags: [], subscribed: true, selectable: true, total: 0, unread: 0, cached: 0, ...patch } as FolderInfo;
};
const special = (path: string, role: SpecialRole, patch: Partial<FolderInfo> = {}): FolderInfo => folder(path, { role, ...patch });
const shown = (folders: FolderInfo[], order?: string[]): string[] => flattenTree(buildFolderTree(folders, order)).map((n) => `${'>'.repeat(n.depth)}${n.folder.path}`);

/* ------------------------------------------------------------------ */
group('Folder list');

const FOLDERS = [folder('Work'), folder('Work/Bills'), folder('Work/Archive 10'), folder('Work/Archive 9'), special('INBOX', 'inbox'), special('INBOX/Sent', 'sent'), folder('INBOX/News'), special('Trash', 'trash'), folder('Alpha')];

test('special folders come first, the rest by name, each below its parent', () => {
  deepEqual(shown(FOLDERS), ['INBOX', '>INBOX/News', 'INBOX/Sent', 'Trash', 'Alpha', 'Work', '>Work/Archive 9', '>Work/Archive 10', '>Work/Bills'], 'the usual order');
  deepEqual(shown([folder('Lost/Child')]), ['Lost/Child'], 'a folder whose parent is missing is still shown');
});

test('an order of one\'s own counts among neighbours and survives folders that come and go', () => {
  const tree = buildFolderTree(FOLDERS);
  const top = siblingsOf(tree, 'Work').map((n) => n.folder.path);
  const order = placeFolder([], top, 'Work', 'INBOX');
  deepEqual(shown(FOLDERS, order).slice(0, 2), ['Work', '>Work/Archive 9'], 'to the top, together with what is in it');
  const both = placeFolder(order, siblingsOf(buildFolderTree(FOLDERS, order), 'Work/Bills').map((n) => n.folder.path), 'Work/Bills', 'Work/Archive 9');
  deepEqual(shown(FOLDERS, both).slice(0, 4), ['Work', '>Work/Bills', '>Work/Archive 9', '>Work/Archive 10'], 'levels do not disturb each other');
  deepEqual(shown([...FOLDERS.filter((f) => f.path !== 'Alpha'), folder('New')], both).slice(-1), ['New'], 'a new folder goes to the end, a deleted one leaves no gap');
  deepEqual(placeFolder(['a', 'b', 'c'], ['a', 'b', 'c'], 'a', null), ['b', 'c', 'a'], 'to the end');
});

test('a folder can only be moved where the server allows it', () => {
  const work = folder('Work');
  assert(canMoveInto(work, folder('Alpha')), 'into another folder');
  assert(!canMoveInto(work, work) && !canMoveInto(work, folder('Work/Bills')), 'not into itself or below itself');
  assert(canMoveInto(folder('Workshop'), work), 'a similar name is not "below"');
  assert(!canMoveInto(work, null) && canMoveInto(folder('Work/Bills'), null), 'to the top only when it is not there yet');
  assert(!canMoveInto(folder('Work/Bills'), work), 'not where it is already');
  assert(!canMoveInto(special('Sent', 'sent'), work), 'special folders stay');
  assert(!canMoveInto(work, folder('Flat', { flags: ['\\NoInferiors'] })), 'not into a folder that takes none');
  assert(!canMoveInto(work, folder('Alpha', { accountId: 'b' })), 'not into another account');
  equal(renamedPath('Work/Bills/2026', 'Work', 'Old/Work', '/'), 'Old/Work/Bills/2026', 'what is below follows');
  equal(renamedPath('Workshop', 'Work', 'Old', '/'), 'Workshop', 'neighbours do not');
});

test('the numbers of an account leave out junk, trash and the doubles of "All mail"', () => {
  deepEqual(accountCounts([special('INBOX', 'inbox', { total: 10, unread: 4 }), folder('Work', { total: 5, unread: 1 }), special('Junk', 'junk', { total: 90, unread: 90 }), special('Trash', 'trash', { total: 7, unread: 7 }), folder('All', { total: 15, unread: 5, flags: ['\\All'] })]), { unread: 5, read: 10, total: 15 }, 'counted once');
});

test('rules find their folder on servers that write it differently', () => {
  const dotted = [folder('INBOX', { delimiter: '.' }), folder('INBOX.Work.Bills', { delimiter: '.' }), folder('Notes', { delimiter: '.' })];
  equal(findFolderPath(dotted, 'Work/Bills'), 'INBOX.Work.Bills', 'another separator below the inbox');
  equal(findFolderPath(dotted, 'notes'), 'Notes', 'another case');
  equal(findFolderPath(dotted, 'Bills'), null, 'no guessing');
  equal(findFolderPath([folder('A/x'), folder('a/X')], 'a/x'), null, 'two candidates are no answer');
  equal(findFolderPath([folder('A/x'), folder('a/x')], 'a/x'), 'a/x', 'unless one is spelled exactly so');
});

test('the order of the folders and what the list shows are checked and kept', async () => {
  const engine = await unlockedEngine('list-state');
  const account = await addAccount(engine);
  await engine.rpc('ui.saveState', { lastView: null, collapsed: [], folderOrder: { [account.id]: ['B', 'A', 'B', 7, ''], '../evil': ['x'], other: 'no list' } as never });
  deepEqual((await engine.rpc('ui.state')).folderOrder, { [account.id]: ['B', 'A'] }, 'only usable entries');
  const settings = await engine.rpc('settings.update', { layout: { unifiedRows: ['sent', 'nonsense', 'inbox'] as never, accountCounts: 'loud' as never }, general: { filterAssistant: 'maybe' as never } });
  deepEqual(settings.layout.unifiedRows, ['inbox', 'sent'], 'known entries in their order');
  deepEqual([settings.layout.accountCounts, settings.general.filterAssistant], ['read', 'offer'], 'anything else becomes the default');
});

test('rules and special folders follow a renamed folder', async () => {
  const engine = await unlockedEngine('list-rename');
  const [one, two] = [await addAccount(engine), await addAccount(engine, { email: 'two@example.org' })];
  const save = (name: string, accountIds: string[], target: string) => engine.rpc('filters.save', { name, enabled: true, accountIds, root: ruleGroup('all', [condition('subject', 'contains', 'x')]), actions: [{ type: 'move', folder: target }], notes: '' });
  await save('own', [one.id], 'Work/Bills');
  await save('other account', [two.id], 'Work/Bills');
  await save('everywhere', [], 'Work');
  await save('neighbour', [one.id], 'Workshop');
  const target = (name: string): string => {
    const action = engine.core.vault.data.filters.find((f) => f.name === name)?.actions[0];
    return action?.type === 'move' ? action.folder : '';
  };
  await engine.core.vault.folderRenamed(one.id, [two.id], (p) => renamedPath(p, 'Work', 'Old/Work', '/'));
  deepEqual(['own', 'other account', 'everywhere', 'neighbour'].map(target), ['Old/Work/Bills', 'Work/Bills', 'Work', 'Workshop'], 'a rule that another account still needs stays');
  await engine.core.vault.folderRenamed(one.id, [], (p) => renamedPath(p, 'Work', 'Old/Work', '/'));
  equal(target('everywhere'), 'Old/Work', 'otherwise it follows');
});

/* ------------------------------------------------------------------ */
group('Moving messages');

const letter = (n: number, extra = ''): string => `From: Mira Okafor <mira@okafor.example>\nTo: me@example.org, Team <team@example.org>\nSubject: Letter ${n}\nMessage-ID: <letter-${n}@okafor.example>\nDate: Mon, 02 Feb 2026 10:0${n}:00 +0000\n${extra}\nText ${n}\n`;

interface Wire {
  engine: Engine;
  from: string;
  to: string;
  refs: MessageRef[];
  /** What the two servers were asked to do, in order. */
  log: string[];
}

/** Two accounts whose servers are replaced by a log. */
async function twoAccounts(name: string, count: number, refuse: { adoptAt?: number; remove?: boolean } = {}): Promise<Wire> {
  const engine = await unlockedEngine(name);
  const [a, b] = [await addAccount(engine), await addAccount(engine, { email: 'two@example.org', name: 'Second' })];
  const refs: MessageRef[] = [];
  for (let n = 1; n <= count; n++) refs.push(await seedMessage(engine, a.id, 'INBOX', n, letter(n), n === 1 ? ['\\Seen', '$label1'] : []));
  const log: string[] = [];
  const [source, target] = [engine.core.mail.session(a.id), engine.core.mail.session(b.id)];
  let stored = 0;
  target.adopt = async (path, raw, meta) => {
    if (++stored === refuse.adoptAt) throw Object.assign(new Error('The mailbox is full.'), { code: 'REFUSED' });
    log.push(`store ${path} ${/Subject: (.*)/.exec(raw.toString())?.[1]} ${meta.flags.join(',')}`.trim());
  };
  source.remove = async (path, uids) => {
    if (refuse.remove) throw new Error('The server is gone.');
    log.push(`remove ${path} ${uids.join(',')}`);
  };
  return { engine, from: a.id, to: b.id, refs, log };
}

test('a message goes to another account with its flags and is removed only afterwards', async () => {
  const { engine, to, refs, log } = await twoAccounts('transfer', 2);
  await engine.rpc('mail.move', [refs[1], refs[0]], { folder: 'Archive', accountId: to });
  deepEqual(log, ['store Archive Letter 1 \\Seen,$label1', 'store Archive Letter 2', 'remove INBOX 1,2'], 'stored first, oldest first, then removed');
  const steps = engine.events.filter((e) => e.type === 'operation');
  assert(steps.length >= 2 && steps.some((e) => e.type === 'operation' && e.finished && e.done === 2), 'the progress is reported');
  log.length = 0;
  await engine.rpc('mail.copy', refs, 'Archive', to);
  deepEqual(log, ['store Archive Letter 1 \\Seen,$label1', 'store Archive Letter 2'], 'copying removes nothing');
});

test('when the other server refuses, nothing that was not stored is removed', async () => {
  const { engine, to, refs, log } = await twoAccounts('transfer-full', 3, { adoptAt: 3 });
  const error = await rejects(engine.rpc('mail.move', refs, { folder: 'Archive', accountId: to }), 'PARTIAL', 'the move stops');
  includes(error.message, '2 of 3', 'how far it got');
  includes(error.message, 'full', 'and why');
  equal(log[log.length - 1], 'remove INBOX 1,2', 'the third message stays where it was');
  const single = await twoAccounts('transfer-none', 1, { adoptAt: 1 });
  await rejects(single.engine.rpc('mail.move', single.refs, { folder: 'Archive', accountId: single.to }), 'REFUSED', 'a single message');
  deepEqual(single.log, [], 'is not touched');
});

test('when the original cannot be removed, the message is said to be in both places', async () => {
  const { engine, to, refs } = await twoAccounts('transfer-both', 1, { remove: true });
  includes((await rejects(engine.rpc('mail.move', refs, { folder: 'Archive', accountId: to }), 'PARTIAL', 'the move')).message, 'both accounts', 'no message is lost silently');
});

test('a move the server refuses is an error, and the message stays in the list', async () => {
  const engine = await unlockedEngine('refused');
  const account = await addAccount(engine);
  const ref = await seedMessage(engine, account.id, 'INBOX', 1, letter(1));
  const session = engine.core.mail.session(account.id);
  const client = { getMailboxLock: async () => ({ release: () => undefined }), messageMove: async () => false, messageCopy: async () => false, messageDelete: async () => false };
  const original = Object.getPrototypeOf(session).syncFolder as unknown;
  assert(typeof original === 'function', 'the session synchronises');
  let resynced = 0;
  Object.assign(session, { enqueue: async (_priority: number, run: (c: unknown) => Promise<unknown>) => run(client), syncFolder: async () => void resynced++ });
  await rejects(engine.rpc('mail.move', [ref], { folder: 'Nowhere' }), 'REFUSED', 'moving');
  await rejects(engine.rpc('mail.copy', [ref], 'Nowhere'), 'REFUSED', 'copying');
  await rejects(engine.rpc('mail.delete', [ref], true), 'REFUSED', 'deleting');
  assert(resynced >= 2, 'and the folder is compared with the server again');
});

test('the facts for the filter assistant', async () => {
  const engine = await unlockedEngine('facts');
  const account = await addAccount(engine);
  const ref = await seedMessage(engine, account.id, 'INBOX', 1, letter(1, 'List-Id: Hiking club <hiking.example.org>\n'));
  const [facts] = await engine.rpc('mail.facts', [ref, { ...ref, uid: 99 }]);
  deepEqual([facts.from, facts.name, facts.to, facts.subject, facts.listId], ['mira@okafor.example', 'Mira Okafor', ['me@example.org', 'team@example.org'], 'Letter 1', 'hiking.example.org'], 'what a rule can go by; a message that is gone is left out');
});

/* ------------------------------------------------------------------ */
group('Filter assistant');

const fact = (from: string, patch: Partial<MessageFacts> = {}): MessageFacts => ({ accountId: 'a', folder: 'INBOX', role: 'inbox', from, name: '', to: ['me@example.org'], subject: '', listId: '', ...patch });
const kinds = (facts: MessageFacts[], own = ['me@example.org']): string[] => assistantChoices(facts, own).map((c) => `${c.kind}:${c.values.join('+')}${c.shared ? ' (shared)' : ''}`);

test('one message offers its sender, the domain and the subject', () => {
  const facts = [fact('Anna@Shop.example', { subject: 'Re: [club] Your order 4711' })];
  deepEqual(kinds(facts), ['sender:anna@shop.example', 'domain:@shop.example', 'subject:Your order 4711'], 'choices');
  equal(preferredChoice(assistantChoices(facts, [])), 'sender', 'the sender is the careful choice');
  deepEqual(kinds([fact('someone@gmail.com')]), ['sender:someone@gmail.com', 'domain:@gmail.com (shared)'], 'the domain of a provider is marked');
  deepEqual(kinds([fact('me@example.org', { subject: 'Hi' })]), [], 'one\'s own mail and a word that says nothing');
});

test('several messages offer what they have in common', () => {
  const facts = [fact('a@firm.example', { subject: 'Weekly report May' }), fact('b@firm.example', { subject: 'AW: weekly report June' })];
  deepEqual(kinds(facts), ['sender:a@firm.example+b@firm.example', 'domain:@firm.example', 'subject:Weekly report'], 'choices');
  equal(preferredChoice(assistantChoices(facts, [])), 'domain', 'two people of one house');
  equal(preferredChoice(assistantChoices([fact('a@gmail.com'), fact('b@gmail.com')], [])), 'sender', 'but not of one mail provider');
  deepEqual(kinds([fact('x@l.example', { listId: 'dev.l.example' }), fact('y@m.example', { listId: 'dev.l.example' })])[0], 'list:dev.l.example', 'a mailing list');
  deepEqual(kinds([fact('x@shop.example', { to: ['shop@example.org'] })])[2], 'recipient:shop@example.org', 'an address used for one purpose');
  equal(commonWords(['Hello', 'World']), '', 'nothing in common');
  equal(plainSubject('Re: AW: Fwd[2]: [list] Topic'), 'Topic', 'marks of answers are left out');
});

const rule = (id: string, root: FilterRule['root'], target: string, patch: Partial<FilterRule> = {}): FilterRule => ({ id, name: id, enabled: true, accountIds: ['a'], root, actions: [{ type: 'move', folder: target }], notes: '', matchCount: 0, createdAt: '', updatedAt: '', ...patch });

test('a rule that exists is recognised or extended instead of doubled', () => {
  const sender = { kind: 'sender' as const, values: ['anna@shop.example'] };
  const shop = rule('shop', ruleGroup('any', [condition('from', 'is', 'Anna@shop.example'), condition('from', 'is', 'b@shop.example')]), 'Shop');
  equal(ruleThatCovers([shop], 'a', sender)?.folder, 'Shop', 'known');
  equal(ruleThatCovers([shop], 'b', sender), null, 'but not for another account');
  equal(ruleThatCovers([rule('both', ruleGroup('all', [condition('from', 'is', 'anna@shop.example'), condition('subject', 'contains', 'x')]), 'Shop')], 'a', sender), null, 'a rule that wants more does not cover it');
  equal(ruleForFolder([shop], 'a', 'Shop', true)?.id, 'shop', 'the same folder');
  equal(ruleForFolder([{ ...shop, enabled: false }], 'a', 'Shop', true), undefined, 'not one that is switched off');
  equal(ruleForFolder([{ ...shop, accountIds: [] }], 'a', 'Shop', false), undefined, 'a rule for all accounts is left alone when there are several');
  const more = conditionsOf({ kind: 'domain', values: ['@new.example'] });
  equal(withAlternatives(shop.root, more).children.length, 3, 'one alternative more');
  equal(withAlternatives(shop.root, conditionsOf(sender)), shop.root, 'nothing twice');
  const strict = ruleGroup('all', [condition('from', 'is', 'x@y.example'), condition('subject', 'contains', 'x')]);
  deepEqual([withAlternatives(strict, more).match, withAlternatives(strict, more).children[0]], ['any', strict], '"all of these" stays together');
  equal(nameOf({ kind: 'sender', values: ['a@x', 'b@x', 'c@x'] }, 'Shop'), 'Mail from a@x and 2 more → Shop', 'the name');
});

/* ------------------------------------------------------------------ */
group('Protection page');

test('the test message takes the way of every message and loses its tricks', async () => {
  const engine = await unlockedEngine('protection');
  const demo = await engine.rpc('protection.demo', { dark: false, bg: '#ffffff', text: '#111111', muted: '#666666', accent: '#0b6bcb', border: '#dddddd' });
  for (const trick of ['<script', 'onload', '<form', '<iframe', 'tracker.example', 'javascript:']) {
    includes(demo.source, trick, 'it was sent');
    excludes(demo.shown, trick, 'and is gone');
  }
  assert(demo.removed.scripts >= 1 && demo.removed.forms >= 1 && demo.removed.embeds >= 1 && demo.removed.styles >= 1, 'every kind is counted');
  equal(demo.trackersBlocked, 1, 'the tracking pixel');
  equal(demo.links.filter((l) => l.mismatch).length, 1, 'the forged link');
  const page = (await viewDocument(engine, demo.url)).body;
  includes(page, 'Your mailbox is almost full', 'the text is shown');
  excludes(page, /https?:\/\/(?!www\.w3\.org)[^"'\s]*tracker/, 'without an address that could be loaded');
  await engine.rpc('mail.closeView', demo.token);
});
