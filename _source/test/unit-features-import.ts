/*
 * Mailfish – offline tests of the Thunderbird import. Every profile here is written by the
 * test itself into a temporary folder; the profile of whoever runs the tests is never looked at.
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { assert, deepEqual, equal, excludes, group, includes, rejects, test, waitFor } from './harness';
import { findPlaintext, lazy, listFiles, tempDir, unlockedEngine } from './unit-helpers';
import type { FilterCondition, FilterGroup, FilterNode } from '../src/shared/types';
import { findThunderbirdProfiles, readThunderbirdProfile, thunderbirdRoots } from '../src/main/import/thunderbird';
import { decodeFolderName, parseFilterFile, parseFolderUri, parsePrefs, parseProfilesIni, parseTerms, translateFilter } from '../src/main/import/thunderbird-files';

/* ------------------------------------------------------------------ */
/* An invented profile                                                  */
/* ------------------------------------------------------------------ */

const pref = (name: string, value: string | number | boolean): string => `user_pref(${JSON.stringify(name)}, ${JSON.stringify(value)});`;

const FILTERS = `version="9"
logging="no"
name="Invoices"
enabled="yes"
type="17"
action="Move to folder"
actionValue="imap://anna%40example.org@imap.example.org/INBOX/Rechnungen &- Entw&APw-rfe"
action="Mark read"
condition="OR (from,ends with,@billing.example) OR (subject,contains,\\"Invoice (paid)\\")"
name="Work list"
enabled="no"
type="17"
action="AddTag"
actionValue="projekt"
condition="AND (\\"List-Id\\",contains,dev.example.org) AND (size,is less than,500)"
name="By hand"
enabled="yes"
type="16"
action="Delete"
condition="AND (age in days,is greater than,90)"
name="Forwarded"
enabled="yes"
type="17"
action="Mark flagged"
action="Forward"
actionValue="somebody@example.net"
condition="AND (from,is in ab,moz-abmdbdirectory://abook.mab)"
name="Everything"
enabled="yes"
type="17"
action="Mark read"
condition="ALL"
name="Local"
enabled="yes"
type="17"
action="Move to folder"
actionValue="mailbox://nobody@Local%20Folders/Old"
condition="AND (subject,is,old)"
name="Status"
enabled="yes"
type="17"
action="Mark read"
condition="AND (status,is,replied)"
`;

async function makeBook(file: string, build: (db: import('node:sqlite').DatabaseSync) => void): Promise<void> {
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE cards (uid TEXT PRIMARY KEY, localId INTEGER); CREATE TABLE properties (card TEXT, name TEXT, value TEXT); CREATE TABLE lists (uid TEXT PRIMARY KEY, localId INTEGER, name TEXT, nickName TEXT, description TEXT); CREATE TABLE list_cards (list TEXT, card TEXT, PRIMARY KEY(list, card));');
  build(db);
  db.close();
}

const profile = lazy(async () => {
  const root = await tempDir('thunderbird');
  const dir = path.join(root, 'Profiles', 'a1b2c3.default-release');
  await fs.mkdir(path.join(dir, 'ImapMail', 'imap.example.org'), { recursive: true });
  await fs.mkdir(path.join(dir, 'Mail', 'Local Folders'), { recursive: true });
  const signature = path.join(root, 'work-signature.html');
  await fs.writeFile(signature, '<p>Anna Lindqvist<br><b>Northwind</b></p><script>alert(1)</script>');
  await fs.writeFile(path.join(root, 'profiles.ini'), '[Install308046B0AF4A39CB]\r\nDefault=Profiles/a1b2c3.default-release\r\nLocked=1\r\n\r\n[Profile1]\r\nName=default\r\nIsRelative=1\r\nPath=Profiles/gone.default\r\nDefault=1\r\n\r\n[Profile0]\r\nName=default-release\r\nIsRelative=1\r\nPath=Profiles/a1b2c3.default-release\r\n');
  await fs.writeFile(
    path.join(dir, 'prefs.js'),
    [
      '// Mozilla User Preferences',
      pref('mail.accountmanager.accounts', 'account1,account2,account3,account4,account5'),
      pref('mail.account.account1.server', 'server1'),
      pref('mail.account.account1.identities', 'id1,id2'),
      pref('mail.server.server1.type', 'imap'),
      pref('mail.server.server1.hostname', 'imap.example.org'),
      pref('mail.server.server1.userName', 'anna@example.org'),
      pref('mail.server.server1.name', 'Privat – Anna'),
      pref('mail.server.server1.port', 993),
      pref('mail.server.server1.socketType', 3),
      pref('mail.server.server1.check_time', 5),
      pref('mail.server.server1.directory-rel', '[ProfD]ImapMail/imap.example.org'),
      pref('mail.identity.id1.fullName', 'Anna "Anni" Lindqvist'),
      pref('mail.identity.id1.useremail', 'anna@example.org'),
      pref('mail.identity.id1.organization', 'Zuhause'),
      pref('mail.identity.id1.smtpServer', 'smtp1'),
      pref('mail.identity.id1.htmlSigText', 'Viele Grüße\nAnna <3'),
      pref('mail.identity.id2.fullName', 'Anna (Shop)'),
      pref('mail.identity.id2.useremail', 'shop@example.org'),
      pref('mail.identity.id2.attach_signature', true),
      pref('mail.identity.id2.sig_file', signature),
      pref('mail.identity.id2.doBcc', true),
      pref('mail.identity.id2.doBccList', 'archive@example.org'),
      pref('mail.smtpservers', 'smtp1,smtp2'),
      pref('mail.smtp.defaultserver', 'smtp1'),
      pref('mail.smtpserver.smtp1.hostname', 'smtp.example.org'),
      pref('mail.smtpserver.smtp1.port', 587),
      pref('mail.smtpserver.smtp1.try_ssl', 2),
      pref('mail.smtpserver.smtp1.username', 'anna@example.org'),
      // An account without any encryption.
      pref('mail.account.account2.server', 'server2'),
      pref('mail.account.account2.identities', 'id3'),
      pref('mail.server.server2.type', 'imap'),
      pref('mail.server.server2.hostname', 'old.example.net'),
      pref('mail.server.server2.userName', 'anna'),
      pref('mail.server.server2.authMethod', 10),
      pref('mail.identity.id3.useremail', 'anna@example.net'),
      pref('mail.identity.id3.smtpServer', 'smtp2'),
      pref('mail.identity.id3.fcc', false),
      pref('mail.identity.id3.attach_signature', true),
      pref('mail.identity.id3.sig_file', '\\\\server.example\\share\\signature.html'),
      pref('mail.smtpserver.smtp2.hostname', 'old.example.net'),
      pref('mail.smtpserver.smtp2.username', 'other-login'),
      // Accounts Mailfish cannot use, and the folders on this computer.
      pref('mail.account.account3.server', 'server3'),
      pref('mail.account.account3.identities', 'id4'),
      pref('mail.server.server3.type', 'pop3'),
      pref('mail.server.server3.name', 'Alt'),
      pref('mail.identity.id4.useremail', 'alt@example.com'),
      pref('mail.account.account4.server', 'server4'),
      pref('mail.server.server4.type', 'none'),
      pref('mail.server.server4.name', 'Local Folders'),
      pref('mail.account.account5.server', 'server5'),
      pref('mailnews.tags.$label1.tag', 'Wichtig'),
      pref('mailnews.tags.$label1.color', '#FF0000'),
      pref('mailnews.tags.$label2.tag', 'Work'),
      pref('mailnews.tags.projekt.tag', 'Projekt'),
      pref('mailnews.tags.projekt.color', '#00AA88'),
      pref('mailnews.tags.version', 2),
      pref('ldap_2.servers.pab.description', 'chrome://messenger/locale/addressbook/addressBook.properties'),
      pref('ldap_2.servers.Verein.description', 'Verein'),
      pref('ldap_2.servers.Verein.filename', 'abook-1.sqlite'),
      pref('ldap_2.servers.Cloud.description', 'Nextcloud'),
      pref('ldap_2.servers.Cloud.carddav.url', 'https://cloud.example.org/remote.php/dav/addressbooks/users/anna/contacts/'),
      pref('ldap_2.servers.Cloud.carddav.username', 'anna'),
      pref('ldap_2.servers.Firma.description', 'Firma'),
      pref('ldap_2.servers.Firma.uri', 'ldap://ldap.example.org/dc=example'),
      pref('ldap_2.servers.Trick.description', 'Trick'),
      pref('ldap_2.servers.Trick.filename', '../../outside.sqlite'),
      'user_pref("broken line',
      '',
    ].join('\n'),
  );
  await fs.writeFile(path.join(dir, 'ImapMail', 'imap.example.org', 'msgFilterRules.dat'), FILTERS);
  await fs.writeFile(path.join(dir, 'Mail', 'Local Folders', 'Old'), 'From - Mon\nSubject: x\n\nx\n');
  await fs.writeFile(path.join(dir, 'Mail', 'Local Folders', 'Trash'), 'From - Mon\nSubject: x\n\nx\n');
  await makeBook(path.join(dir, 'abook.sqlite'), (db) => {
    const add = db.prepare('INSERT INTO properties VALUES (?, ?, ?)');
    db.exec("INSERT INTO cards VALUES ('card-1', 1), ('card-2', 2), ('card-3', 3)");
    add.run('card-1', '_vCard', 'BEGIN:VCARD\r\nVERSION:4.0\r\nFN:Mira Okafor\r\nN:Okafor;Mira;;;\r\nEMAIL;PREF=1:mira@okafor-design.example\r\nTEL;TYPE=cell;VALUE=TEXT:+49 30 1234\r\nCATEGORIES:Design\r\nUID:urn-mira\r\nEND:VCARD\r\n');
    add.run('card-1', 'DisplayName', 'Mira Okafor');
    for (const [name, value] of Object.entries({ DisplayName: 'Jonas Weber', FirstName: 'Jonas', LastName: 'Weber', PrimaryEmail: 'jonas.weber@example.com', SecondEmail: 'jonas@home.example', CellularNumber: '+49 171 555', HomeAddress: 'Lindenstraße 4', HomeCity: 'Köln', HomeZipCode: '50667', Company: 'Weber, Söhne; Co', Department: 'Bau', BirthYear: '1984', BirthMonth: '3', BirthDay: '7', Notes: 'Zeile 1\nZeile 2' })) add.run('card-2', name, value);
    add.run('card-3', 'PopularityIndex', '4');
    db.exec("INSERT INTO lists VALUES ('list-1', 1, 'Wandergruppe', '', '')");
    db.exec("INSERT INTO list_cards VALUES ('list-1', 'card-1'), ('list-1', 'card-2')");
  });
  await makeBook(path.join(dir, 'history.sqlite'), (db) => db.exec("INSERT INTO properties VALUES ('h1', 'PrimaryEmail', 'collected@example.net')"));
  await makeBook(path.join(dir, 'abook-1.sqlite'), (db) => db.exec("INSERT INTO properties VALUES ('v1', 'DisplayName', 'Vorstand'), ('v1', 'PrimaryEmail', 'vorstand@verein.example')"));
  return { root, dir };
});

const snapshot = async (dir: string): Promise<string[]> => Promise.all((await listFiles(dir)).sort().map(async (file) => `${path.relative(dir, file)} ${(await fs.stat(file)).size} ${(await fs.stat(file)).mtimeMs}`));

/* ------------------------------------------------------------------ */
group('Thunderbird: the files');

test('preferences are read as text, never run', () => {
  const prefs = parsePrefs('user_pref("a.b", "one \\"two\\" \\\\ three\\nfour \\u00fc");\nuser_pref("n", -12);\r\nuser_pref("t", true);\nuser_pref("x", alert(1));\nalert(2);\n  user_pref( "spaced" , "yes" ) ;');
  equal(prefs.get('a.b'), 'one "two" \\ three\nfour ü', 'escapes');
  equal(prefs.get('n'), -12, 'numbers');
  equal(prefs.get('t'), true, 'flags');
  equal(prefs.get('spaced'), 'yes', 'spaces do not matter');
  equal(prefs.size, 4, 'anything that is not a plain value is ignored');
});

test('the list of profiles says which one is in use', () => {
  const list = parseProfilesIni('[Profile0]\nName=one\nIsRelative=1\nPath=Profiles/one\nDefault=1\n[General]\nVersion=2\n[Profile1]\nName=two\nIsRelative=0\nPath=D:\\Mail\\two\n');
  deepEqual(list.map((p) => [p.name, p.relative, p.isDefault]), [['one', true, true], ['two', false, false]], 'without an installation the old mark counts');
  equal(parseProfilesIni('[InstallX]\nDefault=Profiles/two\n[Profile0]\nPath=Profiles/one\nDefault=1\n[Profile1]\nPath=Profiles/two\n').find((p) => p.isDefault)?.path, 'Profiles/two', 'the installation knows better');
});

test('folder addresses become folder names', () => {
  equal(decodeFolderName('Entw&APw-rfe &- mehr'), 'Entwürfe & mehr', 'modified UTF-7');
  deepEqual(parseFolderUri('imap://Anna%40example.org@IMAP.example.org/INBOX/A%20B/Entw&APw-rfe'), { user: 'anna@example.org', host: 'imap.example.org', path: 'INBOX/A B/Entwürfe' }, 'an IMAP folder');
  equal(parseFolderUri('mailbox://nobody@Local%20Folders/Old'), null, 'a folder on the computer');
  equal(parseFolderUri('imap://anna@host/%E0%A4%A')?.path, '%E0%A4%A', 'broken escapes are left as they are');
});

test('conditions are split correctly, also with commas, quotes and brackets', () => {
  deepEqual(parseTerms('AND (from,contains,anna) AND (subject,is,"a, (b) \\"c\\"")')?.map((t) => [t.attribute, t.op, t.value]), [['from', 'contains', 'anna'], ['subject', 'is', 'a, (b) "c"']], 'two terms');
  equal(parseTerms('OR ("X-Spam",contains,YES)')?.[0].custom, true, 'a header of its own');
  for (const bad of ['', 'AND', 'AND (from,contains', 'AND (from)', 'nonsense', 'AND (subject,is,"open)']) equal(parseTerms(bad), null, `not understood: ${bad}`);
});

test('filters keep their quotes', () => {
  const filters = parseFilterFile('name="Say \\"hi\\""\nenabled="yes"\ntype="1"\naction="Mark read"\ncondition="AND (subject,contains,\\"a \\\\\\"b\\\\\\" (c)\\")"\n');
  equal(filters.length, 1, 'one filter');
  equal(filters[0].name, 'Say "hi"', 'the name');
  equal(parseTerms(filters[0].condition)?.[0].value, 'a "b" (c)', 'a value with quotes and brackets');
});

const flat = (node: FilterNode): string => (node.kind === 'group' ? `${node.match}[${node.children.map(flat).join(' ')}]` : `${node.field}${node.header ? `(${node.header})` : ''}:${node.op}:${node.value}`);
const translate = (condition: string, actions = [{ name: 'Mark read', value: '' }], type = 17): ReturnType<typeof translateFilter> => translateFilter({ name: 'x', enabled: true, type, actions, condition }, (a) => a.host === 'imap.example.org');

test('every condition is either translated exactly or the filter is refused', () => {
  const root = (condition: string): string => {
    const result = translate(condition);
    return 'reason' in result ? `refused` : flat(result.root);
  };
  equal(root('AND (from,is,anna@example.org) AND (to or cc,contains,list)'), 'all[from:is:anna@example.org recipients:contains:list]', 'all');
  equal(root('OR (subject,begins with,Re) OR (body,ends with,x)'), 'any[subject:startsWith:Re body:endsWith:x]', 'any');
  equal(root("AND (subject,isn't,a) AND (cc,is empty,)"), 'all[subject:isNot:a cc:notMatches:.]', 'negations');
  equal(root("AND (all addresses,doesn't contain,x)"), 'all[all[from:notContains:x recipients:notContains:x]]', 'nobody has it');
  equal(root('AND (all addresses,contains,x)'), 'all[any[from:contains:x recipients:contains:x]]', 'anybody has it');
  equal(root('AND (priority,is higher than,Normal)'), 'all[priority:lt:3]', 'a higher priority is a smaller number');
  equal(root("AND (from,isn't in ab,moz-abmdbdirectory://abook.mab)"), 'all[senderKnown:isFalse:]', 'unknown senders');
  equal(root('AND (has attachment status,is,true)'), 'all[attachmentCount:gt:0]', 'attachments');
  equal(root('AND (tag,contains,$label1)'), 'all[keyword:is:$label1]', 'tags');
  equal(root('ALL'), 'all[size:gt:-1]', 'every message');
  for (const unknown of ['AND (date,is before,01-Jan-2020)', 'AND (junk percent,is greater than,50)', 'AND (subject,contains,a) AND (status,is,replied)', 'AND (to,is in ab,x)', 'AND (size,is greater than,abc)']) equal(root(unknown), 'refused', unknown);
});

test('actions without an equivalent switch the rule off', () => {
  const partly = translate('ALL', [{ name: 'Move to folder', value: 'imap://a@imap.example.org/Work/Bills' }, { name: 'Reply', value: 'x' }]);
  assert(!('reason' in partly), 'taken over');
  deepEqual(partly.actions, [{ type: 'move', folder: 'Work/Bills' }], 'what is possible');
  equal(partly.enabled, false, 'but switched off');
  includes(partly.missing.join(), 'Reply', 'and it says why');
  assert('reason' in translate('ALL', [{ name: 'Move to folder', value: 'imap://a@other.example/Work' }]), 'a folder of another account');
  assert('reason' in translate('ALL', []), 'no action at all');
  const manual = translate('ALL', undefined, 16);
  assert(!('reason' in manual) && !manual.enabled, 'a filter that only runs by hand does not suddenly run on its own');
});

/* ------------------------------------------------------------------ */
group('Thunderbird: a whole profile');

test('profiles are found, also of the version from the Microsoft Store', async () => {
  const { root, dir } = await profile();
  const found = await findThunderbirdProfiles([root, path.join(root, 'missing')]);
  equal(found.length, 1, 'a profile without files is not offered');
  equal(found[0].dir, dir, 'the folder');
  equal(found[0].isDefault, true, 'in use');
  const local = await tempDir('store');
  const store = path.join(local, 'Packages', 'MozillaThunderbird.MZLA_abc', 'LocalCache', 'Roaming', 'Thunderbird');
  await fs.mkdir(store, { recursive: true });
  deepEqual(await thunderbirdRoots({ APPDATA: 'C:\\A', LOCALAPPDATA: local }), [path.join('C:\\A', 'Thunderbird'), store], 'both places');
  await rejects(readThunderbirdProfile(root), 'NOT_FOUND', 'a folder that is no profile');
});

test('accounts, books and filters are understood, and the profile stays untouched', async () => {
  const { dir } = await profile();
  const before = await snapshot(dir);
  const found = await readThunderbirdProfile(dir);
  deepEqual(await snapshot(dir), before, 'no file of the profile was changed or added');
  deepEqual(found.accounts.map((a) => [a.name, Boolean(a.input)]), [['Privat – Anna', true], ['anna@example.net', true], ['Alt', false]], 'accounts');
  const [first, second, third] = found.accounts;
  deepEqual(first.input?.imap, { host: 'imap.example.org', port: 993, security: 'tls', username: 'anna@example.org' }, 'incoming');
  deepEqual(first.input?.smtp, { host: 'smtp.example.org', port: 587, security: 'starttls', username: 'anna@example.org', sameAsImap: true, noAuth: false }, 'outgoing');
  deepEqual(first.input?.identities.map((i) => [i.name, i.email, i.autoBcc]), [['Anna "Anni" Lindqvist', 'anna@example.org', ''], ['Anna (Shop)', 'shop@example.org', 'archive@example.org']], 'identities');
  includes(first.signatures[0]?.html ?? '', 'Viele Grüße<br>Anna &lt;3', 'a text signature becomes HTML');
  includes(first.signatures[1]?.html ?? '', '<b>Northwind</b>', 'a signature from a file');
  excludes(first.signatures[1]?.html ?? '', 'script', 'cleaned like every other HTML');
  equal(second.input?.imap.security, 'none', 'no encryption is recognised');
  equal(second.input?.imap.port, 143, 'the usual port');
  equal(second.input?.saveSent, false, 'the server keeps the copy itself');
  equal(second.input?.smtp.sameAsImap, false, 'another login for sending');
  equal(second.signatures[0], null, 'a signature on a network drive is not fetched');
  includes(second.notes.join(' '), 'app password', 'OAuth is explained');
  includes(third.reason, 'POP3', 'POP3 is explained');
  deepEqual(found.books.map((b) => [b.name, b.kind, b.cards.length, b.lists]), [['Personal Address Book', 'local', 2, 1], ['Collected Addresses', 'collected', 1, 0], ['Verein', 'local', 1, 0], ['Nextcloud', 'carddav', 0, 0], ['Firma', 'unsupported', 0, 0]], 'books; nothing outside of the profile is read');
  includes(found.notes.join(' '), 'Old', 'mail that lies only on the computer is mentioned');
  excludes(found.notes.join(' '), 'Trash', 'but not the trash');
});

test('an address book Thunderbird is working on is read without disturbing it', async () => {
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const dir = await tempDir('running');
  await fs.writeFile(path.join(dir, 'prefs.js'), pref('mail.accountmanager.accounts', ''));
  const file = path.join(dir, 'abook.sqlite');
  await makeBook(file, () => undefined);
  const running = new DatabaseSync(file);
  try {
    running.exec("PRAGMA journal_mode=WAL; INSERT INTO properties VALUES ('n', 'DisplayName', 'Just added'), ('n', 'PrimaryEmail', 'new@example.org')");
    const before = await fs.readFile(file);
    const book = (await readThunderbirdProfile(dir)).books[0];
    equal(book?.cards.length, 1, 'the newest contact is there');
    assert(before.equals(await fs.readFile(file)), 'the file was not written to');
    running.exec("INSERT INTO properties VALUES ('m', 'DisplayName', 'Later')");
  } finally {
    running.close();
  }
});

test('the preview and the import agree, and a second run adds nothing', async () => {
  const { dir } = await profile();
  const engine = await unlockedEngine('import');
  await rejects(engine.rpc('thunderbird.preview', dir), 'DENIED', 'a folder nobody chose is not read');
  engine.dialog.folder = dir;
  await engine.rpc('dialog.open', { directory: true });
  const preview = await engine.rpc('thunderbird.preview', dir);
  deepEqual(preview.accounts.map((a) => [a.name, a.state, a.signatures]), [['Privat – Anna', 'new', 2], ['anna@example.net', 'new', 0], ['Alt', 'unsupported', 0]], 'accounts');
  deepEqual(preview.tags.map((t) => t.name), ['Wichtig', 'Projekt'], 'only tags that are new or renamed');
  deepEqual(preview.rules.map((r) => [r.name, r.state, r.enabled]), [['Invoices', 'ready', true], ['Work list', 'ready', false], ['By hand', 'partly', false], ['Forwarded', 'partly', false], ['Everything', 'ready', true], ['Local', 'unsupported', false], ['Status', 'unsupported', false]], 'filters');

  const everything = { accounts: preview.accounts.map((a) => a.key), books: preview.books.map((b) => b.key), rules: preview.rules.map((r) => r.key), tags: true, connect: false };
  const result = await engine.rpc('thunderbird.import', dir, everything);
  deepEqual([result.accounts, result.signatures, result.books, result.contacts, result.tags, result.rules], [2, 2, 4, 4, 2, 5], 'what arrived');
  const data = await engine.rpc('vault.data');
  const anna = data.accounts.find((a) => a.email === 'anna@example.org');
  assert(anna, 'the account');
  equal(anna.enabled, false, 'switched off, as chosen');
  equal(anna.identities.length, 2, 'both addresses');
  assert(anna.identities.every((i) => data.signatures.some((s) => s.id === i.signatureId)), 'each with its signature');
  equal(data.accounts.find((a) => a.email === 'anna@example.net')?.imap.security, 'starttls', 'nothing goes over the line unencrypted');
  includes(result.notes.join(' '), 'STARTTLS', 'and the user is told');
  equal(data.tags.find((t) => t.keyword === '$label1')?.name, 'Wichtig', 'a default tag takes the name it had');
  const invoices = data.filters.find((f) => f.name === 'Invoices');
  deepEqual(invoices?.accountIds, [anna.id], 'the rule belongs to its account');
  deepEqual(invoices?.actions, [{ type: 'move', folder: 'INBOX/Rechnungen & Entwürfe' }, { type: 'markRead' }], 'and does the same');
  equal(((invoices?.root as FilterGroup).children[1] as FilterCondition).value, 'Invoice (paid)', 'with the same conditions');
  const contacts = await engine.rpc('contacts.list', null, '');
  const mira = contacts.find((c) => c.fullName === 'Mira Okafor');
  deepEqual(mira?.categories, ['Design', 'Wandergruppe'], 'a mailing list becomes a group');
  const jonas = contacts.find((c) => c.fullName === 'Jonas Weber');
  deepEqual([jonas?.emails.map((e) => e.value), jonas?.organization, jonas?.department, jonas?.birthday, jonas?.notes, jonas?.addresses[0]?.city], [['jonas.weber@example.com', 'jonas@home.example'], 'Weber, Söhne; Co', 'Bau', '1984-03-07', 'Zeile 1\nZeile 2', 'Köln'], 'an old contact, field by field');
  const collected = data.addressBooks.find((b) => b.collected);
  assert(contacts.some((c) => c.bookId === collected?.id && c.emails[0]?.value === 'collected@example.net'), 'collected addresses stay apart');
  equal(data.addressBooks.find((b) => b.kind === 'carddav')?.name, 'Nextcloud', 'the synchronised book is set up');

  const again = await engine.rpc('thunderbird.import', dir, everything);
  deepEqual([again.accounts, again.signatures, again.contacts, again.tags, again.rules], [0, 0, 0, 0, 0], 'nothing twice');
  equal(again.known, 4, 'known contacts are recognised');
  deepEqual(await findPlaintext(engine.dir, ['Mira Okafor', 'imap.example.org', 'Northwind', 'Wandergruppe']), [], 'and all of it is encrypted on disk');
});

test('only what was ticked is taken over', async () => {
  const { dir } = await profile();
  const engine = await unlockedEngine('import-some');
  engine.dialog.folder = dir;
  await engine.rpc('dialog.open', { directory: true });
  const result = await engine.rpc('thunderbird.import', dir, { accounts: [], books: ['Verein'], rules: ['account1:0'], tags: false, connect: true });
  deepEqual([result.accounts, result.contacts, result.tags, result.rules], [0, 1, 0, 0], 'a rule without its account is left out');
  equal((await engine.rpc('vault.data')).accounts.length, 0, 'no account');
});

test('an account without a password asks for it instead of trying the server', async () => {
  const { dir } = await profile();
  const engine = await unlockedEngine('import-connect');
  engine.dialog.folder = dir;
  await engine.rpc('dialog.open', { directory: true });
  await engine.rpc('thunderbird.import', dir, { accounts: ['account1'], books: [], rules: [], tags: false, connect: true });
  const prompt = await waitFor(() => engine.prompts.find((p) => p.kind === 'password'), 'the question for the password', 8000);
  assert(prompt.kind === 'password' && prompt.error === '' && prompt.username === 'anna@example.org', 'it says that none is saved, not that one was wrong');
  await waitFor(async () => (await engine.rpc('accounts.status'))[0]?.state === 'needs-password', 'the state', 8000);
});
