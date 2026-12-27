/*
 * Mailfish – offline tests of the contacts: reading and writing vCards, the address books of
 * the program and the synchronisation with a CardDAV server. The server is a mock on 127.0.0.1.
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { assert, deepEqual, equal, excludes, group, includes, rejects, test, viewBytes, waitFor, type Engine } from './harness';
import { DavMock, MASTER, PNG, closeEngine, findPlaintext, httpMock, lazy, secretForms, tempDir, tempEngine, testPolicy, unlockedEngine } from './unit-helpers';
import type { AddressBookInput, Contact, ContactInput, ContactSuggestion, ContactValue, PublicAddressBook, SyncReport } from '../src/shared/types';
import { DavClient, parseXml, xmlAll, xmlFind } from '../src/main/contacts/carddav';
import { contactFromVCard, contactToVCard, escapeText, parseVCards, photoFromVCard, serializeVCard, setPhoto, splitValue, unescapeText, type VCard } from '../src/main/contacts/vcard';

/* ------------------------------------------------------------------ */
/* Helpers                                                              */
/* ------------------------------------------------------------------ */

/** The same value with its keys in alphabetical order, so that comparisons do not depend on how an object was put together. */
function canon(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canon);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, canon(v)]),
    );
  }
  return value;
}

function same(actual: unknown, expected: unknown, message: string): void {
  deepEqual(canon(actual), canon(expected), message);
}

/** A copy that does not change when the engine changes its own object. */
function snap<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

const SHOWN = ['fullName', 'prefix', 'firstName', 'middleName', 'lastName', 'suffix', 'nickname', 'organization', 'department', 'title', 'emails', 'phones', 'addresses', 'urls', 'birthday', 'anniversary', 'notes', 'categories'] as const;
type Shown = Pick<Contact, (typeof SHOWN)[number]>;

/** Everything of a contact the user sees and edits. */
function shown(contact: Shown): Shown {
  return Object.fromEntries(SHOWN.map((key) => [key, contact[key]])) as unknown as Shown;
}

const mail = (value: string, type = 'other', pref = false): ContactValue => ({ value, type, pref });

function person(bookId: string, patch: Partial<ContactInput> = {}): ContactInput {
  return {
    bookId,
    fullName: '',
    prefix: '',
    firstName: '',
    middleName: '',
    lastName: '',
    suffix: '',
    nickname: '',
    organization: '',
    department: '',
    title: '',
    emails: [],
    phones: [],
    addresses: [],
    urls: [],
    birthday: '',
    anniversary: '',
    notes: '',
    categories: [],
    favorite: false,
    ...patch,
  };
}

/** The lines of a card as they were before folding. */
function logicalLines(text: string): string[] {
  return text.replace(/\r\n[ \t]/g, '').split('\r\n');
}

function property(card: VCard, name: string): string {
  return card.find((p) => p.name === name)?.value ?? '';
}

const PNG64 = PNG.toString('base64');

/* ------------------------------------------------------------------ */
/* vCards                                                               */
/* ------------------------------------------------------------------ */

group('Contacts – vCards');

const V3 = [
  'BEGIN:VCARD',
  'VERSION:3.0',
  'PRODID:-//Another Program//EN',
  'UID:urn:uuid:11111111-2222-3333-4444-555555555555',
  'FN:Dr. Jane Q. Doe\\, PhD',
  'N:Doe;Jane;Quinn;Dr.;PhD',
  'NICKNAME:Janie',
  'ORG:Acme\\, Inc.;Research \\; Development',
  'TITLE:Head of Research',
  'EMAIL;TYPE=INTERNET,WORK,PREF:jane@acme.example',
  'EMAIL;TYPE=INTERNET,HOME:jane@home.example',
  'EMAIL;TYPE=INTERNET:jane@other.example',
  'TEL;TYPE=CELL,VOICE,PREF:+49 170 1234567',
  'TEL;TYPE=WORK,VOICE:+49 30 7654321',
  'TEL;TYPE=FAX:+49 30 7654322',
  'TEL:+49 30 111',
  'ADR;TYPE=WORK:PO Box 7;Suite 5;Main Street 1;Springfield;IL;62701;USA',
  'ADR;TYPE=HOME:;;Elm Road 9\\nBack house;Shelbyville;;62565;USA',
  'ADR;TYPE=HOME:;;;;;;',
  'URL;TYPE=WORK:https://acme.example/people/jane?x=1,2',
  'BDAY:1980-01-02',
  'X-ANNIVERSARY:2010-06-15',
  'NOTE:Met at the fair\\; likes tea\\, not coffee.\\nSecond line with a \\\\ backslash.',
  'CATEGORIES:Friends,Work\\, Colleagues',
  'CATEGORIES:VIP,Friends',
  'X-SOCIALPROFILE;TYPE=mastodon:https://social.example/@jane',
  'IMPP;X-SERVICE-TYPE=Matrix:matrix:u/jane:example.org',
  'item1.X-ABLABEL:Assistant',
  'X-PLACE;X-LABEL="Main Street 1, Springfield";X-KIND="a;b:c":kept as it is',
  'REV:20240102T030405Z',
  'END:VCARD',
  '',
].join('\r\n');

const JANE: Shown = {
  fullName: 'Dr. Jane Q. Doe, PhD',
  prefix: 'Dr.',
  firstName: 'Jane',
  middleName: 'Quinn',
  lastName: 'Doe',
  suffix: 'PhD',
  nickname: 'Janie',
  organization: 'Acme, Inc.',
  department: 'Research ; Development',
  title: 'Head of Research',
  emails: [mail('jane@acme.example', 'work', true), mail('jane@home.example', 'home'), mail('jane@other.example')],
  phones: [mail('+49 170 1234567', 'cell', true), mail('+49 30 7654321', 'work'), mail('+49 30 7654322', 'fax'), mail('+49 30 111')],
  addresses: [
    { type: 'work', street: 'Main Street 1\nSuite 5\nPO Box 7', city: 'Springfield', region: 'IL', postalCode: '62701', country: 'USA' },
    { type: 'home', street: 'Elm Road 9\nBack house', city: 'Shelbyville', region: '', postalCode: '62565', country: 'USA' },
  ],
  urls: [mail('https://acme.example/people/jane?x=1,2', 'work')],
  birthday: '1980-01-02',
  anniversary: '2010-06-15',
  notes: 'Met at the fair; likes tea, not coffee.\nSecond line with a \\ backslash.',
  categories: ['Friends', 'Work, Colleagues', 'VIP'],
};

const V4 = [
  'BEGIN:VCARD',
  'VERSION:4.0',
  'UID:urn:uuid:44444444-0000-4000-8000-444444444444',
  'KIND:individual',
  'FN:Zoë Müller',
  'N:Müller;Zoë;;;',
  'EMAIL;TYPE=work;PREF=1:zoe@firma.example',
  'EMAIL;TYPE=home:zoe@privat.example',
  'TEL;VALUE=uri;TYPE="voice,cell";PREF=1:tel:+49-170-555',
  'TEL;TYPE=work:+49 30 555',
  'ADR;TYPE=home:;;Lindenstraße 5;Köln;NW;50667;Deutschland',
  'URL:https://zoe.example/',
  'BDAY:19900315',
  'ANNIVERSARY:20150620',
  'NOTE:Spricht Deutsch\\, Français und 日本語 😀',
  'CATEGORIES:Familie',
  `PHOTO:data:image/png;base64,${PNG64}`,
  'X-CUSTOM-FIELD;X-PARAM=7:stays',
  'END:VCARD',
  '',
].join('\r\n');

/** The same card as Mailfish writes it: a list of types needs no quotes. */
const V4_WRITTEN = V4.replace('TYPE="voice,cell"', 'TYPE=voice,cell');

const ZOE: Shown = {
  fullName: 'Zoë Müller',
  prefix: '',
  firstName: 'Zoë',
  middleName: '',
  lastName: 'Müller',
  suffix: '',
  nickname: '',
  organization: '',
  department: '',
  title: '',
  emails: [mail('zoe@firma.example', 'work', true), mail('zoe@privat.example', 'home')],
  phones: [mail('+49-170-555', 'cell', true), mail('+49 30 555', 'work')],
  addresses: [{ type: 'home', street: 'Lindenstraße 5', city: 'Köln', region: 'NW', postalCode: '50667', country: 'Deutschland' }],
  urls: [mail('https://zoe.example/')],
  birthday: '1990-03-15',
  anniversary: '2015-06-20',
  notes: 'Spricht Deutsch, Français und 日本語 😀',
  categories: ['Familie'],
};

/** An old telephone wrote this: version 2.1, quoted-printable, bare types, a folded picture. */
const V21 = [
  'BEGIN:VCARD',
  'VERSION:2.1',
  'UID:old-phone-0001',
  'N;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:M=C3=BCller;J=C3=BCrgen',
  'FN;CHARSET=ISO-8859-1;ENCODING=QUOTED-PRINTABLE:J=FCrgen M=FCller',
  'TEL;WORK;VOICE:+49 30 1234',
  'TEL;CELL;PREF:+49 170 9',
  'EMAIL;INTERNET;PREF:juergen@example.org',
  'ADR;HOME;ENCODING=QUOTED-PRINTABLE:;;Stra=C3=9Fe 1;K=C3=B6ln;;50667;Deutschland',
  'NOTE;ENCODING=QUOTED-PRINTABLE:First line=0D=0ASecond line is long =',
  'and goes on over a soft break =',
  'and over another one, ending in an equals sign: =3D',
  `PHOTO;ENCODING=BASE64;TYPE=PNG:${PNG64.slice(0, 40)}`,
  ` ${PNG64.slice(40)}`,
  '',
  'END:VCARD',
  '',
].join('\r\n');

const JUERGEN: Shown = {
  fullName: 'Jürgen Müller',
  prefix: '',
  firstName: 'Jürgen',
  middleName: '',
  lastName: 'Müller',
  suffix: '',
  nickname: '',
  organization: '',
  department: '',
  title: '',
  emails: [mail('juergen@example.org', 'other', true)],
  phones: [mail('+49 30 1234', 'work'), mail('+49 170 9', 'cell', true)],
  addresses: [{ type: 'home', street: 'Straße 1', city: 'Köln', region: '', postalCode: '50667', country: 'Deutschland' }],
  urls: [],
  birthday: '',
  anniversary: '',
  notes: 'First line\nSecond line is long and goes on over a soft break and over another one, ending in an equals sign: =',
  categories: [],
};

test('text is escaped and structured values are split where the separator is not escaped', () => {
  equal(escapeText('a,b;c\\d\r\ne\nf'), 'a\\,b\\;c\\\\d\\ne\\nf', 'escaping');
  equal(unescapeText('a\\,b\\;c\\\\d\\ne\\Nf'), 'a,b;c\\d\ne\nf', 'and back');
  for (const text of ['plain', 'semi;colon, comma', 'back\\slash \\n is not a line break', 'two\nlines', 'trailing\\', '']) equal(unescapeText(escapeText(text)), text, `round trip of ${JSON.stringify(text)}`);
  deepEqual(splitValue('a\\;b;c;;d\\\\;e', ';'), ['a;b', 'c', '', 'd\\', 'e'], 'semicolons');
  deepEqual(splitValue('one\\,two,three', ','), ['one,two', 'three'], 'commas');
  deepEqual(splitValue('', ';'), [''], 'nothing');
});

test('a vCard 3.0 is read: names, several addresses of each kind, dates, notes and categories', () => {
  const cards = parseVCards(V3);
  equal(cards.length, 1, 'one card');
  const contact = contactFromVCard(cards[0]);
  same(shown(contact), JANE, 'what the user sees');
  equal(contact.uid, 'urn:uuid:11111111-2222-3333-4444-555555555555', 'UID');
  equal(contact.updatedAt, '20240102T030405Z', 'REV');
  equal(contact.hasPhoto, false, 'no picture');
  const social = cards[0].find((p) => p.name === 'X-SOCIALPROFILE')!;
  same(social, { group: '', name: 'X-SOCIALPROFILE', params: { TYPE: ['mastodon'] }, value: 'https://social.example/@jane' }, 'a property Mailfish does not know');
  equal(cards[0].find((p) => p.name === 'X-ABLABEL')!.group, 'item1', 'the group of a property');
});

test('a vCard 4.0 is read: PREF=1, quoted type lists, tel: addresses, compact dates, a picture as data URI', () => {
  const card = parseVCards(V4)[0];
  const contact = contactFromVCard(card);
  same(shown(contact), ZOE, 'what the user sees');
  equal(contact.hasPhoto, true, 'has a picture');
  const photo = photoFromVCard(card)!;
  equal(photo.mimeType, 'image/png', 'type of the picture');
  assert(photo.content.equals(PNG), 'the bytes of the picture');
});

test('a card that is written and read again is the same card, whatever it contains', () => {
  for (const [label, text, expected] of [
    ['3.0', V3, V3],
    ['4.0', V4, V4_WRITTEN],
  ] as const) {
    const card = parseVCards(text)[0];
    const written = serializeVCard(card);
    same(parseVCards(written)[0], card, `${label}: every property, parameter and group survives`);
    equal(serializeVCard(parseVCards(written)[0]), written, `${label}: and writing it again gives the same text`);
    equal(logicalLines(written).join('\r\n'), expected, `${label}: the text itself is unchanged apart from folding`);
  }
  const quoted = parseVCards(V3)[0].find((p) => p.name === 'X-PLACE')!;
  same(quoted.params, { 'X-LABEL': ['Main Street 1, Springfield'], 'X-KIND': ['a;b:c'] }, 'a quoted parameter is one value, with its comma, semicolon and colon');
  equal(quoted.value, 'kept as it is', 'and the value starts after the colon outside the quotes');
});

test('editing a 3.0 card replaces what Mailfish shows and keeps everything else', () => {
  const original = parseVCards(V3)[0];
  const contact = contactFromVCard(original);
  const edited = { ...contact, title: 'Director', nickname: 'JJ', emails: [...contact.emails.slice(0, 2), mail('jane@new.example')], categories: ['Friends'] };
  const text = serializeVCard(contactToVCard(edited, original));
  const lines = logicalLines(text);
  deepEqual(lines.slice(0, 2), ['BEGIN:VCARD', 'VERSION:3.0'], 'starts with the version it had');
  deepEqual(lines.slice(-2), ['END:VCARD', ''], 'and ends properly');
  for (const line of [
    'UID:urn:uuid:11111111-2222-3333-4444-555555555555',
    'FN:Dr. Jane Q. Doe\\, PhD',
    'N:Doe;Jane;Quinn;Dr.;PhD',
    'NICKNAME:JJ',
    'ORG:Acme\\, Inc.;Research \\; Development',
    'TITLE:Director',
    'EMAIL;TYPE=INTERNET,WORK,PREF:jane@acme.example',
    'EMAIL;TYPE=INTERNET,HOME:jane@home.example',
    'EMAIL;TYPE=INTERNET:jane@new.example',
    'TEL;TYPE=CELL,PREF:+49 170 1234567',
    'TEL;TYPE=WORK:+49 30 7654321',
    'TEL;TYPE=FAX:+49 30 7654322',
    'TEL:+49 30 111',
    'ADR;TYPE=WORK:;;Main Street 1\\nSuite 5\\nPO Box 7;Springfield;IL;62701;USA',
    'ADR;TYPE=HOME:;;Elm Road 9\\nBack house;Shelbyville;;62565;USA',
    'URL;TYPE=WORK:https://acme.example/people/jane?x=1,2',
    'BDAY:1980-01-02',
    'X-ANNIVERSARY:2010-06-15',
    'NOTE:Met at the fair\\; likes tea\\, not coffee.\\nSecond line with a \\\\ backslash.',
    'CATEGORIES:Friends',
    // what Mailfish does not know stays exactly as it was
    'X-SOCIALPROFILE;TYPE=mastodon:https://social.example/@jane',
    'IMPP;X-SERVICE-TYPE=Matrix:matrix:u/jane:example.org',
    'item1.X-ABLABEL:Assistant',
    'X-PLACE;X-LABEL="Main Street 1, Springfield";X-KIND="a;b:c":kept as it is',
  ]) {
    equal(lines.filter((l) => l === line).length, 1, `the card has the line ${line}`);
  }
  equal(lines.filter((l) => l.startsWith('EMAIL')).length, 3, 'the e-mail address that was removed is gone');
  equal(lines.filter((l) => l.startsWith('ADR')).length, 2, 'an empty address is not written');
  equal(lines.filter((l) => l.startsWith('CATEGORIES')).length, 1, 'one line of categories');
  equal(lines.filter((l) => l.startsWith('PRODID')).length, 0, 'the card no longer claims to come from the other program');
  const rev = lines.filter((l) => l.startsWith('REV:'));
  equal(rev.length, 1, 'one REV');
  assert(/^REV:\d{8}T\d{6}Z$/.test(rev[0]) && rev[0] !== 'REV:20240102T030405Z', `REV is the time of the change: ${rev[0]}`);
  for (const line of text.split('\r\n')) assert(Buffer.byteLength(line, 'utf8') <= 75, `no line is longer than 75 bytes: ${line}`);
  same(shown(contactFromVCard(parseVCards(text)[0])), shown(edited), 'reading it back shows the edited contact');
});

test('a telephone number keeps both its place and its kind: "Work mobile", "Fax home"', () => {
  // The combinations Nextcloud offers. Reading one of the two types alone would lose the other on the next save.
  const v3 = ['BEGIN:VCARD', 'VERSION:3.0', 'UID:phones-3', 'FN:Phone Types', 'N:Types;Phone;;;', 'TEL;TYPE=WORK,CELL:+49 170 1', 'TEL;TYPE=FAX,HOME:+49 30 2', 'TEL;TYPE=CELL,VOICE,PREF:+49 170 3', 'TEL;TYPE=WORK,VOICE:+49 30 4', 'TEL;TYPE=PAGER,WORK:+49 30 5', 'TEL;TYPE=HOME:+49 30 6', 'TEL:+49 30 7', 'END:VCARD'].join('\r\n');
  const original = parseVCards(v3)[0];
  const contact = contactFromVCard(original);
  deepEqual(contact.phones.map((ph) => ph.type), ['work,cell', 'home,fax', 'cell', 'work', 'work,pager', 'home', 'other'], 'both parts are read, in a fixed order');
  equal(contact.phones[2].pref, true, 'and the preferred number stays the preferred one');
  // Changing something else and saving writes every number with both of its types.
  const lines = logicalLines(serializeVCard(contactToVCard({ ...contact, title: 'changed' }, original)));
  for (const line of ['TEL;TYPE=WORK,CELL:+49 170 1', 'TEL;TYPE=HOME,FAX:+49 30 2', 'TEL;TYPE=CELL,PREF:+49 170 3', 'TEL;TYPE=WORK:+49 30 4', 'TEL;TYPE=WORK,PAGER:+49 30 5', 'TEL;TYPE=HOME:+49 30 6', 'TEL:+49 30 7']) equal(lines.filter((l) => l === line).length, 1, `the card has the line ${line}`);
  // The same in a 4.0 card, where the list is quoted and in lower case.
  const v4 = ['BEGIN:VCARD', 'VERSION:4.0', 'UID:phones-4', 'FN:Phone Types', 'TEL;VALUE=uri;TYPE="work,cell":tel:+49-170-1', 'TEL;TYPE=fax;TYPE=work:+49 30 2', 'END:VCARD'].join('\r\n');
  const card4 = parseVCards(v4)[0];
  const contact4 = contactFromVCard(card4);
  deepEqual(contact4.phones.map((ph) => [ph.type, ph.value]), [['work,cell', '+49-170-1'], ['work,fax', '+49 30 2']], 'a 4.0 card is read the same way');
  const back = contactFromVCard(parseVCards(serializeVCard(contactToVCard({ ...contact4, title: 'changed' }, card4)))[0]);
  deepEqual(back.phones.map((ph) => ph.type), ['work,cell', 'work,fax'], 'and comes back unchanged after a save');
  // A type that is no type is never written into a card.
  const odd = contactToVCard({ ...contact, phones: [{ value: '+1', type: 'work,ce;ll:x,\r\nEVIL', pref: false }] }, original);
  deepEqual(logicalLines(serializeVCard(odd)).filter((l) => l.startsWith('TEL')), ['TEL;TYPE=WORK,EVIL:+1'], 'only the parts that are plain words are used – nothing that could start a new line or property');
});

test('editing a 4.0 card keeps it a 4.0 card: PREF=1, lower-case types, compact dates, the picture', () => {
  const original = parseVCards(V4)[0];
  const contact = contactFromVCard(original);
  const edited = { ...contact, title: 'Ärztin', urls: [mail('https://zoe.example/a;b?x=1,2', 'home')], emails: [...contact.emails, mail('zoe@sonst.example')] };
  const card = contactToVCard(edited, original);
  const text = serializeVCard(card);
  const lines = logicalLines(text);
  equal(lines[1], 'VERSION:4.0', 'version');
  for (const line of [
    'UID:urn:uuid:44444444-0000-4000-8000-444444444444',
    'FN:Zoë Müller',
    'N:Müller;Zoë;;;',
    'TITLE:Ärztin',
    'EMAIL;PREF=1;TYPE=work:zoe@firma.example',
    'EMAIL;TYPE=home:zoe@privat.example',
    'EMAIL:zoe@sonst.example',
    'TEL;PREF=1;TYPE=cell:+49-170-555',
    'TEL;TYPE=work:+49 30 555',
    'ADR;TYPE=home:;;Lindenstraße 5;Köln;NW;50667;Deutschland',
    'URL;TYPE=home:https://zoe.example/a;b?x=1,2',
    'BDAY:19900315',
    'ANNIVERSARY:20150620',
    'NOTE:Spricht Deutsch\\, Français und 日本語 😀',
    'CATEGORIES:Familie',
    'KIND:individual',
    `PHOTO:data:image/png;base64,${PNG64}`,
    'X-CUSTOM-FIELD;X-PARAM=7:stays',
  ]) {
    equal(lines.filter((l) => l === line).length, 1, `the card has the line ${line}`);
  }
  const back = parseVCards(text)[0];
  same(shown(contactFromVCard(back)), shown(edited), 'reading it back shows the edited contact');
  assert(photoFromVCard(back)!.content.equals(PNG), 'the picture is still there');
});

test('a contact written without an existing card becomes a 3.0 card with a UID of its own', () => {
  const fields = { ...JANE, uid: '', updatedAt: '' };
  const card = contactToVCard(fields, null);
  equal(property(card, 'VERSION'), '3.0', 'version');
  assert(/^[0-9a-f-]{36}$/.test(property(card, 'UID')), `a new UID: ${property(card, 'UID')}`);
  same(shown(contactFromVCard(parseVCards(serializeVCard(card))[0])), JANE, 'all fields survive');
  // The name that is shown is never empty.
  const blank = { ...JANE, fullName: '', firstName: '', lastName: '', middleName: '', prefix: '', suffix: '', organization: '', department: '', emails: [], uid: 'u', updatedAt: '' };
  equal(unescapeText(property(contactToVCard({ ...blank, firstName: 'Ann', lastName: 'Lee' }, null), 'FN')), 'Ann Lee', 'from first and last name');
  equal(unescapeText(property(contactToVCard({ ...blank, organization: 'Acme, Inc.' }, null), 'FN')), 'Acme, Inc.', 'from the organisation');
  equal(unescapeText(property(contactToVCard({ ...blank, emails: [mail('x@example.org')] }, null), 'FN')), 'x@example.org', 'from the address');
  equal(unescapeText(property(contactToVCard(blank, null), 'FN')), 'Unnamed', 'or says that there is none');
});

test('a card without FN gets its name from N, the organisation or the address', () => {
  const read = (lines: string[]): string => contactFromVCard(parseVCards(['BEGIN:VCARD', 'VERSION:3.0', ...lines, 'END:VCARD', ''].join('\r\n'))[0]).fullName;
  equal(read(['N:Doe;Jane;Quinn;Dr.;PhD']), 'Dr. Jane Quinn Doe PhD', 'from the parts of the name');
  equal(read(['N:;;;;', 'ORG:Acme\\, Inc.;Sales']), 'Acme, Inc.', 'from the organisation');
  equal(read(['EMAIL:only@example.org']), 'only@example.org', 'from the address');
  equal(read(['TEL:+1 555']), '', 'nothing to go by');
});

test('dates are understood in every usual spelling and written the way the version wants them', () => {
  const read = (value: string): string => contactFromVCard(parseVCards(`BEGIN:VCARD\r\nVERSION:4.0\r\nFN:x\r\nBDAY:${value}\r\nANNIVERSARY:${value}\r\nEND:VCARD\r\n`)[0]).birthday;
  equal(read('1980-01-02'), '1980-01-02', 'with dashes');
  equal(read('19800102'), '1980-01-02', 'compact');
  equal(read('1980-01-02T10:00:00Z'), '1980-01-02', 'with a time');
  equal(read('19800102T100000Z'), '1980-01-02', 'compact with a time');
  equal(read('--0102'), '--01-02', 'without a year');
  equal(read('--01-02'), '--01-02', 'without a year, with a dash');
  equal(read('next spring'), '', 'not a date');
  const write = (version: string, birthday: string): string[] => {
    const existing = parseVCards(`BEGIN:VCARD\r\nVERSION:${version}\r\nFN:x\r\nEND:VCARD\r\n`)[0];
    const card = contactToVCard({ ...JANE, uid: 'u', updatedAt: '', birthday, anniversary: birthday }, existing);
    return card.filter((p) => ['BDAY', 'ANNIVERSARY', 'X-ANNIVERSARY'].includes(p.name)).map((p) => `${p.name}:${p.value}`);
  };
  deepEqual(write('3.0', '1980-01-02'), ['BDAY:1980-01-02', 'X-ANNIVERSARY:1980-01-02'], '3.0');
  deepEqual(write('4.0', '1980-01-02'), ['BDAY:19800102', 'ANNIVERSARY:19800102'], '4.0 writes dates without dashes');
  deepEqual(write('4.0', '--01-02'), ['BDAY:--0102', 'ANNIVERSARY:--0102'], '4.0 without a year: --MMDD, as RFC 6350 writes it');
  deepEqual(write('4.0', ''), [], 'no date, no property');
});

test('long lines are folded at 75 bytes, never inside a character, and read back unchanged', () => {
  for (let pad = 0; pad < 9; pad++) {
    const note = `Grüße aus Köln – ${'x'.repeat(40 + pad)}${'😀'.repeat(45)}${'ü'.repeat(60)} Ende; mit, Zeichen \\ und\nzweiter Zeile`;
    const card: VCard = [
      { group: '', name: 'VERSION', params: {}, value: '3.0' },
      { group: '', name: 'NOTE', params: {}, value: escapeText(note) },
    ];
    const text = serializeVCard(card);
    const physical = text.split('\r\n');
    assert(physical.length > 7, `the note takes several lines (${physical.length})`);
    deepEqual([physical[0], physical[1], physical[physical.length - 2], physical[physical.length - 1]], ['BEGIN:VCARD', 'VERSION:3.0', 'END:VCARD', ''], 'the frame of the card');
    physical.slice(2, -2).forEach((line, index) => {
      assert(Buffer.byteLength(line, 'utf8') <= 75, `line ${index} has at most 75 bytes: ${Buffer.byteLength(line, 'utf8')}`);
      equal(index === 0 ? line.startsWith('NOTE:') : line.startsWith(' '), true, `line ${index} ${index === 0 ? 'begins the property' : 'continues with a space'}`);
      assert(!/[\ud800-\udbff]$/.test(line) && !/^ ?[\udc00-\udfff]/.test(line), `line ${index} does not cut a character in two`);
      assert(index === physical.length - 5 || Buffer.byteLength(line, 'utf8') >= 71, `line ${index} is filled (${Buffer.byteLength(line, 'utf8')} bytes)`);
    });
    equal(unescapeText(property(parseVCards(text)[0], 'NOTE')), note, `the note is the same after reading (padding ${pad})`);
  }
  // Other programs fold with a tab and end their lines with LF only.
  const foreign = parseVCards('BEGIN:VCARD\nVERSION:3.0\nFN:Folded\n\t Name\nNOTE:one\n  two\nEND:VCARD\n')[0];
  equal(property(foreign, 'FN'), 'Folded Name', 'a tab continues a line');
  equal(property(foreign, 'NOTE'), 'one two', 'only the first blank belongs to the folding');
});

test('a vCard 2.1 is read: quoted-printable over several lines, character sets, bare types, a folded picture', () => {
  const cards = parseVCards(V21);
  equal(cards.length, 1, 'one card');
  const contact = contactFromVCard(cards[0]);
  same(shown({ ...contact, notes: contact.notes.replace(/\r\n/g, '\n') }), JUERGEN, 'what the user sees');
  equal(contact.uid, 'old-phone-0001', 'UID');
  const photo = photoFromVCard(cards[0])!;
  equal(photo.mimeType, 'image/png', 'type of the picture');
  assert(photo.content.equals(PNG), 'the picture was put together from its lines');
  same(cards[0].find((p) => p.name === 'N')!.params, {}, 'the encoding is not a property of the text any more');
  // A soft line break only belongs to quoted-printable: an "=" at the end of another line is just that.
  const mixed = parseVCards(['BEGIN:VCARD', 'VERSION:2.1', 'FN:Equal=', 'X-KEY:abc=', 'NOTE;ENCODING=QUOTED-PRINTABLE:a=', 'b', 'END:VCARD', ''].join('\r\n'))[0];
  deepEqual(mixed.map((p) => `${p.name}:${p.value}`), ['VERSION:2.1', 'FN:Equal=', 'X-KEY:abc=', 'NOTE:ab'], 'other lines keep their equals sign');
});

test('pictures: embedded ones are read and written, linked ones are never fetched', () => {
  const v3 = parseVCards('BEGIN:VCARD\r\nVERSION:3.0\r\nFN:x\r\nEND:VCARD\r\n')[0];
  const v4 = parseVCards('BEGIN:VCARD\r\nVERSION:4.0\r\nFN:x\r\nEND:VCARD\r\n')[0];
  const with3 = setPhoto(v3, { mimeType: 'image/png', content: PNG });
  same(with3.find((p) => p.name === 'PHOTO'), { group: '', name: 'PHOTO', params: { ENCODING: ['b'], TYPE: ['PNG'] }, value: PNG64 }, '3.0: base64 with its type');
  const with4 = setPhoto(v4, { mimeType: 'image/png', content: PNG });
  same(with4.find((p) => p.name === 'PHOTO'), { group: '', name: 'PHOTO', params: {}, value: `data:image/png;base64,${PNG64}` }, '4.0: a data URI');
  for (const card of [with3, with4]) {
    const back = parseVCards(serializeVCard(card))[0];
    equal(contactFromVCard(back).hasPhoto, true, 'the contact has a picture');
    same({ type: photoFromVCard(back)!.mimeType, same: photoFromVCard(back)!.content.equals(PNG) }, { type: 'image/png', same: true }, 'and it is the same after writing and reading');
  }
  equal(setPhoto(setPhoto(with3, { mimeType: 'image/jpeg', content: Buffer.from([0xff, 0xd8, 0xff, 0xe0]) }), null).some((p) => p.name === 'PHOTO'), false, 'a picture is replaced, not added, and can be removed');
  equal(setPhoto(with3, { mimeType: 'image/jpeg', content: Buffer.from([0xff, 0xd8, 0xff, 0xe0]) }).filter((p) => p.name === 'PHOTO').length, 1, 'only one picture');
  const read = (line: string): { mimeType: string; content: Buffer } | null => photoFromVCard(parseVCards(`BEGIN:VCARD\r\nVERSION:3.0\r\nFN:x\r\n${line}\r\nEND:VCARD\r\n`)[0]);
  equal(read('PHOTO;ENCODING=b;TYPE=JPEG:/9j/4A==')!.mimeType, 'image/jpeg', 'JPEG');
  equal(read('PHOTO;ENCODING=BASE64;TYPE=image/gif:R0lGODlh')!.mimeType, 'image/gif', 'a type written as media type');
  equal(read('PHOTO;ENCODING=b:/9j/4A==')!.mimeType, 'image/jpeg', 'no type: JPEG, as the old versions assume');
  equal(read('PHOTO;VALUE=uri:https://tracker.example/picture.jpg'), null, 'a link is not a picture Mailfish has');
  equal(read('PHOTO:https://tracker.example/picture.jpg'), null, 'neither without VALUE');
  equal(read('PHOTO;ENCODING=b;TYPE=PNG:'), null, 'an empty picture');
  equal(contactFromVCard(parseVCards('BEGIN:VCARD\r\nVERSION:4.0\r\nFN:x\r\nPHOTO:https://tracker.example/p.jpg\r\nEND:VCARD\r\n')[0]).hasPhoto, false, 'a linked picture does not count');
});

test('a file with several cards is read card by card; broken lines are skipped, not fatal', () => {
  const text = [
    'This line is not part of any card',
    'begin:vcard',
    'version:3.0',
    'fn:Lower Case',
    'a line without a colon',
    'BAD NAME:value',
    ':no name',
    '',
    'AGENT:',
    'BEGIN:VCARD',
    'FN:The Agent',
    'END:VCARD',
    'EMAIL:lower@example.org',
    'end:vcard',
    'BEGIN:VCARD',
    'VERSION:4.0',
    'FN:Second Card',
    'END:VCARD',
    'BEGIN:VCARD',
    'VERSION:3.0',
    'FN:Never Finished',
  ].join('\n');
  const cards = parseVCards(text);
  deepEqual(cards.map((card) => card.map((p) => `${p.name}:${p.value}`)), [['VERSION:3.0', 'FN:Lower Case', 'AGENT:', 'EMAIL:lower@example.org'], ['VERSION:4.0', 'FN:Second Card']], 'two complete cards, without the card inside a card');
  deepEqual(parseVCards(''), [], 'an empty file');
  deepEqual(parseVCards('no cards here'), [], 'a file that is not a vCard');
  equal(parseVCards(`${V3}${V4}${V21}`).length, 3, 'cards of different versions in one file');
});

/* ------------------------------------------------------------------ */
/* Address books                                                        */
/* ------------------------------------------------------------------ */

group('Contacts – address books');

const local = lazy(async () => {
  const engine = await unlockedEngine('contacts');
  const initial = snap((await engine.rpc('vault.data')).addressBooks);
  return { engine, initial, personal: initial.find((b) => !b.collected)!, collected: initial.find((b) => b.collected)! };
});

function bookInput(name: string, patch: Partial<AddressBookInput> = {}): AddressBookInput {
  return { name, color: '', kind: 'local', url: '', username: '', autocomplete: true, readOnly: false, syncMinutes: 0, ...patch };
}

async function newBook(engine: Engine, name: string, patch: Partial<AddressBookInput> = {}): Promise<PublicAddressBook> {
  return snap(await engine.rpc('books.save', bookInput(name, patch)));
}

async function bookOf(engine: Engine, id: string): Promise<PublicAddressBook | undefined> {
  return snap((await engine.rpc('vault.data')).addressBooks.find((b) => b.id === id));
}

/** Lets the engine accept a file, the way choosing it in a dialog does. */
async function choose(engine: Engine, file: string): Promise<void> {
  engine.dialog.open = [file];
  await engine.rpc('dialog.open', { title: 'Choose a file' });
  engine.dialog.open = null;
}

test('a new vault has a personal address book and one for collected addresses', async () => {
  const { initial } = await local();
  deepEqual(
    initial.map((b) => [b.name, b.kind, Boolean(b.collected), b.autocomplete, b.readOnly, b.hasPassword, b.contactCount]),
    [
      ['Personal', 'local', false, true, false, false, 0],
      ['Collected addresses', 'local', true, true, false, false, 0],
    ],
    'the two books',
  );
  assert(initial.every((b) => !('password' in b)), 'the interface never gets a password');
});

test('address books are added, renamed and deleted with their contacts; the last one stays', async () => {
  const engine = await unlockedEngine('books');
  const added = await newBook(engine, '  Club  ', { color: '#123456', syncMinutes: 5000 });
  same({ name: added.name, kind: added.kind, color: added.color, url: added.url, syncMinutes: added.syncMinutes, contactCount: added.contactCount }, { name: 'Club', kind: 'local', color: '#123456', url: '', syncMinutes: 1440, contactCount: 0 }, 'the new book, tidied');
  const renamed = await newBook(engine, 'Sports club', { id: added.id, autocomplete: false, syncMinutes: -5 });
  same({ id: renamed.id, name: renamed.name, autocomplete: renamed.autocomplete, syncMinutes: renamed.syncMinutes, createdAt: renamed.createdAt }, { id: added.id, name: 'Sports club', autocomplete: false, syncMinutes: 0, createdAt: added.createdAt }, 'the same book under another name');
  equal((await engine.rpc('vault.data')).addressBooks.length, 3, 'three books now');
  const member = await engine.rpc('contacts.save', person(added.id, { fullName: 'Club Member', emails: [mail('member@club.example')] }));
  equal((await bookOf(engine, added.id))!.contactCount, 1, 'the book counts its contacts');
  equal(engine.core.contacts.isKnown('member@club.example'), true, 'the address is known');

  for (const [input, words] of [
    [bookInput('   '), 'Please enter a name.'],
    [bookInput('Server', { kind: 'carddav', url: 'not an address' }), 'starting with https://'],
    [bookInput('Server', { kind: 'carddav', url: 'http://cloud.example/remote.php/dav/' }), 'only synchronised over an encrypted connection (https)'],
    [bookInput('Server', { kind: 'carddav', url: 'ftp://cloud.example/dav/' }), 'only synchronised over an encrypted connection (https)'],
    [bookInput('Server', { kind: 'carddav', url: 'https://someone:hidden@cloud.example/dav/' }), 'in their own fields, not in the address'],
  ] as const) {
    const error = await rejects(engine.rpc('books.save', input), 'INVALID', `refused: ${input.url || 'no name'}`);
    includes(error.message, words, 'the reason');
  }
  equal((await engine.rpc('vault.data')).addressBooks.length, 3, 'nothing was added by the refused requests');

  await engine.rpc('books.delete', added.id);
  equal(await bookOf(engine, added.id), undefined, 'the book is gone');
  equal(await engine.rpc('contacts.get', member.id), null, 'and so are its contacts');
  equal(engine.core.contacts.isKnown('member@club.example'), false, 'the address is no longer known');
  await rejects(engine.rpc('contacts.save', person(added.id, { fullName: 'Late' })), 'NOT_FOUND', 'nothing can be saved into a deleted book');
  const [first, second] = (await engine.rpc('vault.data')).addressBooks;
  await engine.rpc('books.delete', second.id);
  const error = await rejects(engine.rpc('books.delete', first.id), 'INVALID', 'the last book');
  equal(error.message, 'The last address book cannot be deleted.', 'the reason');
  equal((await engine.rpc('vault.data')).addressBooks.length, 1, 'one book is left');
  await closeEngine(engine);
});

test('a contact is saved, found, changed and deleted', async () => {
  const { engine } = await local();
  const book = await newBook(engine, 'People');
  const saved = snap(await engine.rpc('contacts.save', person(book.id, { ...JANE, emails: [mail('  jane@acme.example ', 'work', true), mail('   ', 'home'), mail('jane@home.example', 'home')] })));
  same(shown(saved), { ...JANE, emails: [mail('jane@acme.example', 'work', true), mail('jane@home.example', 'home')] }, 'the contact as it was saved, without the empty address');
  assert(/^[0-9a-f-]{36}$/.test(saved.id) && /^[0-9a-f-]{36}$/.test(saved.uid) && saved.id !== saved.uid, 'it has an id and a UID of its own');
  same({ bookId: saved.bookId, pending: saved.pending, favorite: saved.favorite, hasPhoto: saved.hasPhoto, usageCount: saved.usageCount, lastUsedAt: saved.lastUsedAt }, { bookId: book.id, pending: null, favorite: false, hasPhoto: false, usageCount: 0, lastUsedAt: 0 }, 'nothing waits for a server in a local book');
  same(await engine.rpc('contacts.get', saved.id), saved, 'reading it gives the same contact');

  const zoe = await engine.rpc('contacts.save', person(book.id, { firstName: 'Zoë', lastName: 'Adams', organization: 'Blue Lagoon', phones: [mail('+49 30 987654', 'work')], categories: ['Sailing'] }));
  equal(zoe.fullName, 'Zoë Adams', 'the name that is shown is put together from first and last name');
  const company = await engine.rpc('contacts.save', person(book.id, { organization: 'Cyan Ltd', notes: 'Delivers the paint' }));
  equal(company.fullName, 'Cyan Ltd', 'or is the organisation');
  const bare = await engine.rpc('contacts.save', person(book.id, { emails: [mail('dora@example.org')] }));
  equal(bare.fullName, 'dora@example.org', 'or the address');
  const names = async (search: string): Promise<string[]> => (await engine.rpc('contacts.list', book.id, search)).map((c) => c.fullName);
  deepEqual(await names(''), ['Zoë Adams', 'Cyan Ltd', 'Dr. Jane Q. Doe, PhD', 'dora@example.org'], 'sorted by last name, else by what is shown');
  deepEqual(await names('zoe'), ['Zoë Adams'], 'accents do not matter');
  deepEqual(await names('ADAMS zoë'), ['Zoë Adams'], 'every word has to be found, in any order');
  deepEqual(await names('zoe jane'), [], 'in the same contact');
  deepEqual(await names('acme.example'), ['Dr. Jane Q. Doe, PhD'], 'by e-mail address');
  deepEqual(await names('987654'), ['Zoë Adams'], 'by telephone number');
  deepEqual(await names('sailing'), ['Zoë Adams'], 'by category');
  deepEqual(await names('lagoon'), ['Zoë Adams'], 'by organisation');
  deepEqual(await names('paint'), ['Cyan Ltd'], 'by note');
  deepEqual(await names('head of research'), ['Dr. Jane Q. Doe, PhD'], 'by title');
  assert((await engine.rpc('contacts.list', null, '')).length >= 4, 'all books together');
  same(await engine.rpc('contacts.lookup', ['JANE@acme.example', 'nobody@example.org']), { 'jane@acme.example': { id: saved.id, name: 'Dr. Jane Q. Doe, PhD' }, 'nobody@example.org': null }, 'who an address belongs to');

  const changed = snap(await engine.rpc('contacts.save', { ...person(book.id, JANE), id: saved.id, title: 'Director', emails: [mail('jane@acme.example', 'work', true)] }));
  same({ id: changed.id, uid: changed.uid, title: changed.title, emails: changed.emails }, { id: saved.id, uid: saved.uid, title: 'Director', emails: [mail('jane@acme.example', 'work', true)] }, 'the same contact with the new values');
  assert(changed.updatedAt >= saved.updatedAt, 'the time of the change');
  equal(engine.core.contacts.isKnown('jane@home.example'), false, 'the removed address is not known any more');
  equal((await engine.rpc('contacts.list', book.id, '')).length, 4, 'no second contact appeared');

  const missing = await rejects(engine.rpc('contacts.save', { ...person(book.id, JANE), id: 'no-such-contact' }), 'NOT_FOUND', 'changing a contact that is gone');
  equal(missing.message, 'This contact no longer exists.', 'the reason');
  const { personal } = await local();
  const moved = await rejects(engine.rpc('contacts.save', { ...person(personal.id, JANE), id: saved.id }), 'BAD_REQUEST', 'saving into another book');
  equal(moved.message, 'Use "move" to put a contact into another address book.', 'the reason');
  await rejects(engine.rpc('contacts.save', person('no-such-book', JANE)), 'NOT_FOUND', 'a book that does not exist');

  await engine.rpc('contacts.delete', [saved.id, 'no-such-contact', bare.id]);
  deepEqual(await names(''), ['Zoë Adams', 'Cyan Ltd'], 'the deleted contacts are gone, an unknown id is no error');
  equal(await engine.rpc('contacts.get', saved.id), null, 'it cannot be read any more');
  same(await engine.rpc('contacts.lookup', ['jane@acme.example']), { 'jane@acme.example': null }, 'nor found by its address');
  await rejects(engine.rpc('contacts.delete', 'not-a-list' as never), 'INVALID', 'a request that is not a list');
});

test('a picture is taken from a file the user chose, stored in the card and shown through the viewer', async () => {
  const { engine } = await local();
  const book = await newBook(engine, 'Pictures');
  const dir = await tempDir('photo');
  const file = path.join(dir, 'portrait.png');
  await fs.writeFile(file, PNG);
  const denied = await rejects(engine.rpc('contacts.save', person(book.id, { fullName: 'Pia Picture', photoPath: file })), 'DENIED', 'a file the user did not choose');
  equal(denied.message, 'This file was not chosen in a file dialog.', 'the reason');
  equal((await engine.rpc('contacts.list', book.id, '')).length, 0, 'nothing was saved');
  await choose(engine, file);
  const pia = snap(await engine.rpc('contacts.save', person(book.id, { fullName: 'Pia Picture', photoPath: file })));
  equal(pia.hasPhoto, true, 'the contact has a picture');
  const url = (await engine.rpc('contacts.photoUrl', pia.id))!;
  assert(url.startsWith(`mailfish-view://contact/${pia.id}?v=`), `the address of the picture: ${url}`);
  const shownPicture = await viewBytes(engine, url);
  same({ status: shownPicture.status, type: shownPicture.type, same: shownPicture.bytes.equals(PNG) }, { status: 200, type: 'image/png', same: true }, 'the viewer hands out the picture');
  includes(engine.core.contacts.vcardOf(pia.id)!.replace(/\r\n /g, ''), `PHOTO;ENCODING=b;TYPE=PNG:${PNG64}`, 'it is part of the card');

  const renamed = snap(await engine.rpc('contacts.save', { ...person(book.id, { fullName: 'Pia Portrait' }), id: pia.id }));
  equal(renamed.hasPhoto, true, 'changing the contact keeps the picture');
  assert((await viewBytes(engine, (await engine.rpc('contacts.photoUrl', pia.id))!)).bytes.equals(PNG), 'the same picture');
  const without = await engine.rpc('contacts.save', { ...person(book.id, { fullName: 'Pia Portrait' }), id: pia.id, photoPath: null });
  equal(without.hasPhoto, false, 'the picture can be removed');
  equal(await engine.rpc('contacts.photoUrl', pia.id), null, 'no address without a picture');
  equal((await viewBytes(engine, url)).status, 404, 'and the viewer has nothing to show');
  excludes(engine.core.contacts.vcardOf(pia.id)!, 'PHOTO', 'the card has no picture any more');

  const large = path.join(dir, 'large.jpg');
  await fs.writeFile(large, Buffer.alloc(2 * 1024 * 1024 + 1, 7));
  await choose(engine, large);
  const tooLarge = await rejects(engine.rpc('contacts.save', { ...person(book.id, { fullName: 'Pia Portrait' }), id: pia.id, photoPath: large }), 'TOO_LARGE', 'a huge picture');
  equal(tooLarge.message, 'The picture is larger than 2 MB. Please choose a smaller one.', 'the reason');
  equal((await viewBytes(engine, 'mailfish-view://contact/no-such-contact')).status, 404, 'a contact that does not exist has no picture');
});

test('the favourite mark is only a mark: the card and the time of the last change stay as they are', async () => {
  const { engine } = await local();
  const book = await newBook(engine, 'Favourites');
  const before = snap(await engine.rpc('contacts.save', person(book.id, { fullName: 'Fay Favourite', emails: [mail('fay@example.org')] })));
  const card = engine.core.contacts.vcardOf(before.id);
  await engine.rpc('contacts.setFavorite', before.id, true);
  same(await engine.rpc('contacts.get', before.id), { ...before, favorite: true }, 'only the mark changed');
  equal(engine.core.contacts.vcardOf(before.id), card, 'the card is untouched');
  await engine.rpc('contacts.setFavorite', before.id, true);
  await engine.rpc('contacts.setFavorite', before.id, false);
  same(await engine.rpc('contacts.get', before.id), before, 'and it can be taken back');
  const error = await rejects(engine.rpc('contacts.setFavorite', 'no-such-contact', true), 'NOT_FOUND', 'a contact that is gone');
  equal(error.message, 'This contact no longer exists.', 'the reason');
  await rejects(engine.rpc('contacts.setFavorite', 7 as never, true), 'INVALID', 'an id that is no text');
});

test('contacts are moved and copied between address books', async () => {
  const { engine } = await local();
  const from = await newBook(engine, 'From');
  const to = await newBook(engine, 'To');
  const original = snap(await engine.rpc('contacts.save', person(from.id, { ...JANE, favorite: true })));
  const stay = snap(await engine.rpc('contacts.save', person(from.id, { fullName: 'Stays Here' })));
  engine.core.contacts.noteRecipients([{ name: '', address: 'jane@acme.example' }], false);

  await engine.rpc('contacts.move', [original.id, 'no-such-contact'], to.id, true);
  const copies = snap(await engine.rpc('contacts.list', to.id, ''));
  equal(copies.length, 1, 'one copy');
  same(shown(copies[0]), JANE, 'with every field');
  assert(copies[0].id !== original.id && copies[0].uid !== original.uid, 'the copy is a contact of its own, with its own UID');
  same({ favorite: copies[0].favorite, usageCount: copies[0].usageCount, pending: copies[0].pending }, { favorite: true, usageCount: 1, pending: null }, 'what Mailfish knows about the person goes with it');
  includes(engine.core.contacts.vcardOf(copies[0].id)!, `UID:${copies[0].uid}`, 'the card carries the new UID');
  deepEqual((await engine.rpc('contacts.list', from.id, '')).map((c) => c.id).sort(), [original.id, stay.id].sort(), 'the original stays where it was');

  await engine.rpc('contacts.move', [stay.id], to.id, false);
  deepEqual((await engine.rpc('contacts.list', from.id, '')).map((c) => c.fullName), ['Dr. Jane Q. Doe, PhD'], 'a moved contact leaves its book');
  deepEqual((await engine.rpc('contacts.list', to.id, '')).map((c) => c.fullName), ['Dr. Jane Q. Doe, PhD', 'Stays Here'], 'and arrives in the other');
  equal(await engine.rpc('contacts.get', stay.id), null, 'under a new id');
  await engine.rpc('contacts.move', [original.id], from.id, false);
  equal((await engine.rpc('contacts.list', from.id, '')).length, 1, 'moving a contact into its own book changes nothing');
  equal((await engine.rpc('contacts.get', original.id))?.id, original.id, 'it is still the same contact');
  const error = await rejects(engine.rpc('contacts.move', [original.id], 'no-such-book', false), 'NOT_FOUND', 'a book that does not exist');
  equal(error.message, 'This address book no longer exists.', 'the reason');
  equal((await engine.rpc('contacts.get', original.id))?.id, original.id, 'the contact was not lost on the way');
});

test('duplicates are found by address or by name and merged without losing anything', async () => {
  const { engine } = await local();
  const book = await newBook(engine, 'Duplicates');
  const first = snap(
    await engine.rpc(
      'contacts.save',
      person(book.id, { fullName: 'Alice Ames', firstName: 'Alice', lastName: 'Ames', emails: [mail('alice@example.org', 'home', true)], phones: [mail('+49 30 1234', 'home')], notes: 'Met in Kiel', categories: ['Friends'], addresses: [{ type: 'home', street: 'Quay 1', city: 'Kiel', region: '', postalCode: '', country: '' }] }),
    ),
  );
  const second = snap(
    await engine.rpc(
      'contacts.save',
      person(book.id, {
        fullName: 'A. Ames',
        nickname: 'Ali',
        title: 'Captain',
        birthday: '1975-05-05',
        organization: 'Harbour',
        emails: [mail('ALICE@example.org', 'work', true), mail('alice@harbour.example', 'work')],
        phones: [mail('+49 (30) 12-34', 'work'), mail('+49 170 5', 'cell', true)],
        urls: [mail('https://harbour.example/')],
        notes: 'Sails a ketch',
        categories: ['Friends', 'Sailing'],
        addresses: [
          { type: 'home', street: 'Quay 1', city: 'Kiel', region: 'SH', postalCode: '24103', country: 'Germany' },
          { type: 'work', street: 'Pier 9', city: 'Kiel', region: '', postalCode: '', country: '' },
        ],
        favorite: true,
      }),
    ),
  );
  const bob1 = await engine.rpc('contacts.save', person(book.id, { fullName: 'Bob Stone', phones: [mail('+1 555 1')] }));
  const bob2 = await engine.rpc('contacts.save', person(book.id, { fullName: 'BOB STÖNE' }));
  await engine.rpc('contacts.save', person(book.id, { fullName: 'Bob Stone', emails: [mail('another.bob@example.org')] }));
  await engine.rpc('contacts.save', person(book.id, { fullName: 'Carol Single', emails: [mail('carol@example.org')] }));
  const groups = (await engine.rpc('contacts.duplicates', book.id)).map((ids) => ids.join('|')).sort();
  deepEqual(groups, [[first.id, second.id].sort().join('|'), [bob1.id, bob2.id].sort().join('|')].sort(), 'the same address in any case, or the same name when there is no address');
  assert((await engine.rpc('contacts.duplicates', null)).length >= 2, 'across all books too');

  engine.core.contacts.noteRecipients([{ name: '', address: 'alice@harbour.example' }, { name: '', address: 'alice@harbour.example' }], false);
  const merged = snap(await engine.rpc('contacts.merge', [first.id, second.id]));
  same(
    shown(merged),
    {
      ...shown(first),
      nickname: 'Ali',
      title: 'Captain',
      birthday: '1975-05-05',
      organization: 'Harbour',
      emails: [mail('alice@example.org', 'home', true), mail('alice@harbour.example', 'work')],
      phones: [mail('+49 30 1234', 'home'), mail('+49 170 5', 'cell')],
      urls: [mail('https://harbour.example/')],
      notes: 'Met in Kiel\n\nSails a ketch',
      categories: ['Friends', 'Sailing'],
      addresses: [
        { type: 'home', street: 'Quay 1', city: 'Kiel', region: 'SH', postalCode: '24103', country: 'Germany' },
        { type: 'work', street: 'Pier 9', city: 'Kiel', region: '', postalCode: '', country: '' },
      ],
    },
    'the first contact, filled up with what only the other had – also the missing parts of an address both have; nothing appears twice and there is one preferred address',
  );
  same({ id: merged.id, uid: merged.uid, favorite: merged.favorite }, { id: first.id, uid: first.uid, favorite: true }, 'it stays the first contact and is a favourite because one of them was');
  equal((await engine.rpc('contacts.get', merged.id))!.usageCount, 2, 'how often they were written to is added up');
  equal(await engine.rpc('contacts.get', second.id), null, 'the other one is gone');
  deepEqual(await engine.rpc('contacts.duplicates', book.id), [[bob1.id, bob2.id].sort()], 'no longer a duplicate');
  const error = await rejects(engine.rpc('contacts.merge', [bob1.id, 'no-such-contact']), 'BAD_REQUEST', 'merging one contact');
  equal(error.message, 'Choose at least two contacts to merge.', 'the reason');
  assert((await engine.rpc('contacts.get', bob1.id)) !== null, 'which is left alone');
});

test('contacts are imported from a file the user chose and exported again, with everything in the cards', async () => {
  const { engine } = await local();
  const book = await newBook(engine, 'Imported');
  const dir = await tempDir('vcf');
  const file = path.join(dir, 'people.vcf');
  const nameless = 'BEGIN:VCARD\r\nVERSION:3.0\r\nUID:nobody\r\nTEL:+1 555\r\nEND:VCARD\r\n';
  await fs.writeFile(file, `${V3}${V4}${nameless}${V21}${V3}`, 'utf8');
  const denied = await rejects(engine.rpc('contacts.import', book.id, file), 'DENIED', 'a file the user did not choose');
  equal(denied.message, 'This file was not chosen in a file dialog.', 'the reason');
  await choose(engine, file);
  same(await engine.rpc('contacts.import', book.id, file), { imported: 3, skipped: 2 }, 'three people; the card without a name and the repeated one are skipped');
  const imported = snap(await engine.rpc('contacts.list', book.id, ''));
  deepEqual(imported.map((c) => c.fullName), ['Dr. Jane Q. Doe, PhD', 'Jürgen Müller', 'Zoë Müller'], 'the three contacts');
  same(shown(imported[0]), JANE, 'the 3.0 card');
  same(shown({ ...imported[1], notes: imported[1].notes.replace(/\r\n/g, '\n') }), JUERGEN, 'the 2.1 card');
  same(shown(imported[2]), ZOE, 'the 4.0 card');
  deepEqual(imported.map((c) => [c.uid, c.hasPhoto, c.pending, c.favorite]), [['urn:uuid:11111111-2222-3333-4444-555555555555', false, null, false], ['old-phone-0001', true, null, false], ['urn:uuid:44444444-0000-4000-8000-444444444444', true, null, false]], 'UIDs are kept, pictures too');
  same(await engine.rpc('contacts.import', book.id, file), { imported: 0, skipped: 5 }, 'importing the file again adds nobody twice');
  const old = engine.core.contacts.vcardOf(imported[1].id)!;
  includes(old, 'VERSION:3.0\r\n', 'a 2.1 card is kept as 3.0');
  excludes(old, /QUOTED-PRINTABLE|CHARSET/i, 'in plain UTF-8');
  includes(old, 'N:Müller;Jürgen\r\n', 'with its umlauts');

  const target = path.join(dir, 'export.vcf');
  engine.dialog.save = target;
  equal(await engine.rpc('contacts.export', book.id, null), target, 'the export says where it wrote');
  const exported = await fs.readFile(target, 'utf8');
  const cards = parseVCards(exported);
  deepEqual(cards.map((card) => unescapeText(property(card, 'FN'))), ['Dr. Jane Q. Doe, PhD', 'Jürgen Müller', 'Zoë Müller'], 'every contact of the book');
  for (const line of ['X-SOCIALPROFILE;TYPE=mastodon:https://social.example/@jane', 'item1.X-ABLABEL:Assistant', 'KIND:individual', 'X-CUSTOM-FIELD;X-PARAM=7:stays']) includes(logicalLines(exported).join('\r\n'), `\r\n${line}\r\n`, `what Mailfish does not show is exported too: ${line}`);
  equal(await engine.rpc('contacts.export', book.id, [imported[2].id]), target, 'a selection');
  deepEqual(parseVCards(await fs.readFile(target, 'utf8')).map((card) => property(card, 'FN')), ['Zoë Müller'], 'only the chosen contact');

  const again = await newBook(engine, 'Imported again');
  await fs.writeFile(target, exported, 'utf8');
  await rejects(engine.rpc('contacts.import', again.id, target), 'DENIED', 'a file is not chosen for reading because something was written to it');
  await choose(engine, target);
  same(await engine.rpc('contacts.import', again.id, target), { imported: 3, skipped: 0 }, 'the exported file can be imported elsewhere');
  const tidy = (c: Contact): Shown => shown({ ...c, notes: c.notes.replace(/\r\n/g, '\n') });
  same((await engine.rpc('contacts.list', again.id, '')).map(tidy), imported.map(tidy), 'and gives the same contacts');

  const empty = await newBook(engine, 'Empty');
  const nothing = await rejects(engine.rpc('contacts.export', empty.id, null), 'EMPTY', 'an empty book');
  equal(nothing.message, 'There is nothing to export.', 'the reason');
  await rejects(engine.rpc('contacts.export', book.id, []), 'EMPTY', 'an empty selection');
  engine.dialog.save = null;
  await fs.rm(target);
  equal(await engine.rpc('contacts.export', book.id, null), null, 'the user closed the dialog');
  equal(await fs.stat(target).then(() => true, () => false), false, 'then nothing is written');
  const junk = path.join(dir, 'notes.txt');
  await fs.writeFile(junk, 'just some text', 'utf8');
  await choose(engine, junk);
  same(await engine.rpc('contacts.import', book.id, junk), { imported: 0, skipped: 0 }, 'a file without cards imports nothing');
});

test('suggestions while typing: people written to often and recently come first', async () => {
  const { engine } = await local();
  const book = await newBook(engine, 'Suggestions');
  const hidden = await newBook(engine, 'Not for suggestions', { autocomplete: false });
  const save = (bookId: string, patch: Partial<ContactInput>): Promise<Contact> => engine.rpc('contacts.save', person(bookId, patch));
  const alpha = await save(book.id, { fullName: 'Zed Alpha', firstName: 'Zed', lastName: 'Alpha', emails: [mail('zed.alpha@example.org')], categories: ['Zedteam'] });
  const beta = await save(book.id, { fullName: 'Zed Beta', firstName: 'Zed', lastName: 'Beta', emails: [mail('zed.beta@example.org')], categories: ['Zedteam', 'Zedsolo'] });
  const gamma = await save(book.id, { fullName: 'Zed Gamma', firstName: 'Zed', lastName: 'Gamma', emails: [mail('zed.gamma@example.org'), mail('zed.g@work.example', 'work', true)], categories: ['Zedteam'], favorite: true });
  await save(book.id, { fullName: 'Zed Silent', phones: [mail('+1 555 2')], categories: ['Zedteam'] });
  await save(book.id, { fullName: 'Zed Twin', emails: [mail('ZED.ALPHA@example.org')] });
  await save(hidden.id, { fullName: 'Zed Hidden', emails: [mail('zed.hidden@example.org')] });
  await save(book.id, { fullName: 'Zoë Brontë', emails: [mail('author@example.org')] });
  for (let i = 0; i < 3; i++) engine.core.contacts.noteRecipients([{ name: '', address: 'ZED.BETA@example.org' }], false);

  const label = (s: ContactSuggestion): string => (s.source === 'group' ? `group:${s.name}` : s.address);
  const all = await engine.rpc('contacts.suggest', 'zed', 20);
  deepEqual(all.map(label), ['zed.beta@example.org', 'zed.g@work.example', 'zed.gamma@example.org', 'zed.alpha@example.org', 'group:Zedteam'], 'written to three times, then the favourite with the preferred address first, then the rest; each address once; nobody from a book that is left out');
  same(all[0], { name: 'Zed Beta', address: 'zed.beta@example.org', contactId: beta.id, source: 'contact' }, 'a person');
  same(all[4], { name: 'Zedteam', address: '3 contacts', contactId: null, source: 'group', members: [{ name: 'Zed Alpha', address: 'zed.alpha@example.org' }, { name: 'Zed Beta', address: 'zed.beta@example.org' }, { name: 'Zed Gamma', address: 'zed.g@work.example' }] }, 'a category with several members is offered as a group, with the preferred address of each');
  deepEqual((await engine.rpc('contacts.suggest', 'zed', 2)).map(label), ['zed.beta@example.org', 'zed.g@work.example'], 'no more than asked for');
  deepEqual((await engine.rpc('contacts.suggest', 'zeds', 20)).map(label), [], 'a category with one member is no group');
  deepEqual((await engine.rpc('contacts.suggest', 'alph', 20)).map(label), ['zed.alpha@example.org'], 'by the beginning of the last name');
  deepEqual((await engine.rpc('contacts.suggest', 'work.ex', 20)).map(label), ['zed.g@work.example'], 'by the domain');
  deepEqual((await engine.rpc('contacts.suggest', 'amma', 20)).map(label), ['zed.g@work.example', 'zed.gamma@example.org'], 'by any part of the name');
  deepEqual((await engine.rpc('contacts.suggest', '  ZOE bro ', 20)).map(label), ['author@example.org'], 'accents, capitals and blanks around do not matter');
  deepEqual(await engine.rpc('contacts.suggest', '   ', 20), [], 'nothing typed, nothing offered');
  deepEqual(await engine.rpc('contacts.suggest', 'qqqq', 20), [], 'nobody matches');
  await rejects(engine.rpc('contacts.suggest', 5 as never, 20), 'INVALID', 'a request that is no text');
  equal((await engine.rpc('contacts.get', beta.id))!.usageCount, 3, 'the count of the person');
  assert((await engine.rpc('contacts.get', beta.id))!.lastUsedAt > Date.now() - 60000, 'and when they were last written to');
  equal((await engine.rpc('contacts.get', alpha.id))!.usageCount + (await engine.rpc('contacts.get', gamma.id))!.usageCount, 0, 'the others were not counted');
});

test('addresses that were written to are collected – when the user wants that', async () => {
  const { engine, collected } = await local();
  const service = engine.core.contacts;
  const mine = async (): Promise<Contact[]> => snap(await engine.rpc('contacts.list', collected.id, 'collect.example'));
  service.noteRecipients([{ name: 'Nia Newcomer', address: 'Nia.Newcomer@Collect.Example' }, { name: '', address: 'nameless@collect.example' }, { name: '', address: '  ' }], true);
  const first = await mine();
  deepEqual(first.map((c) => [c.fullName, c.emails, c.usageCount, c.pending, c.favorite]), [['nameless@collect.example', [mail('nameless@collect.example', 'other', true)], 1, null, false], ['Nia Newcomer', [mail('nia.newcomer@collect.example', 'other', true)], 1, null, false]], 'two new contacts in the book for collected addresses');
  assert(first.every((c) => c.lastUsedAt > Date.now() - 60000 && /^[0-9a-f-]{36}$/.test(c.uid)), 'with the time and a UID');
  equal(service.isKnown('NIA.NEWCOMER@collect.example'), true, 'the address is known from now on');
  equal((await engine.rpc('contacts.suggest', 'nia', 5))[0]?.address, 'nia.newcomer@collect.example', 'and suggested');

  service.noteRecipients([{ name: 'Nia', address: 'nia.newcomer@collect.example' }, { name: 'Not Wanted', address: 'unwanted@collect.example' }], false);
  const second = await mine();
  deepEqual(second.map((c) => [c.fullName, c.usageCount]), [['nameless@collect.example', 1], ['Nia Newcomer', 2]], 'without collecting, known people are still counted and nobody is added');
  equal(service.isKnown('unwanted@collect.example'), false, 'the other address stays unknown');
  service.noteRecipients([{ name: 'Nia', address: 'nia.newcomer@collect.example' }], true);
  equal((await mine()).length, 2, 'a known address is not collected twice');
});

test('contacts are stored encrypted, are gone from memory while locked and come back after a restart', async () => {
  const engine = await unlockedEngine('contacts-locked');
  const { addressBooks } = await engine.rpc('vault.data');
  const saved = snap(await engine.rpc('contacts.save', person(addressBooks[0].id, { fullName: 'Quentin Quarantine', emails: [mail('quentin@hidden.example')], notes: 'Loves-Marzipan-7781', phones: [mail('+49 30 99887766')] })));
  await engine.rpc('contacts.setFavorite', saved.id, true);
  engine.core.contacts.noteRecipients([{ name: '', address: 'quentin@hidden.example' }], false);
  const expected = snap(await engine.rpc('contacts.get', saved.id))!;
  same({ favorite: expected.favorite, usageCount: expected.usageCount }, { favorite: true, usageCount: 1 }, 'before locking');

  await engine.rpc('vault.lock');
  await rejects(engine.rpc('contacts.list', null, ''), 'LOCKED', 'the list while locked');
  await rejects(engine.rpc('contacts.suggest', 'quen', 5), 'LOCKED', 'suggestions while locked');
  deepEqual(engine.core.contacts.list(null, ''), [], 'nothing is kept in memory');
  equal(engine.core.contacts.isKnown('quentin@hidden.example'), false, 'not even who is known');
  deepEqual(await findPlaintext(engine.dir, ['Quentin Quarantine', 'quentin@hidden.example', 'Loves-Marzipan-7781', '+49 30 99887766']), [], 'nothing of the contact is readable in the data folder');
  await engine.rpc('vault.unlock', MASTER);
  same(await engine.rpc('contacts.get', saved.id), expected, 'after unlocking the contact is back, with the mark and the count');

  const dir = engine.dir;
  await closeEngine(engine);
  const restarted = await tempEngine('contacts-locked', dir);
  await restarted.rpc('vault.unlock', MASTER);
  same(await restarted.rpc('contacts.get', saved.id), expected, 'and after the program was closed and started again');
  equal((await restarted.rpc('vault.data')).addressBooks[0].contactCount, 1, 'the book counts it');
  await closeEngine(restarted);
});

/* ------------------------------------------------------------------ */
/* CardDAV                                                              */
/* ------------------------------------------------------------------ */

group('Contacts – synchronising with a CardDAV server');

const DAV_USER = 'tester';
/** Invented for the mock server; not a password of anything real. */
const DAV_PASSWORD = 'dav-Pa55w0rd-IBEX-4408';
const DAV_OUTDATED = 'dav-Pa55w0rd-GNU-0001';

function serverCard(uid: string, name: string, extra: string[] = [], version = '3.0'): string {
  const [given, ...family] = name.split(' ');
  return ['BEGIN:VCARD', `VERSION:${version}`, `UID:${uid}`, `FN:${name}`, `N:${family.join(' ')};${given};;;`, `EMAIL${version === '3.0' ? ';TYPE=INTERNET' : ''}:${uid}@server.example`, ...extra, 'END:VCARD', ''].join('\r\n');
}

const syncing = lazy(() => unlockedEngine('carddav'));
let serverBooks = 0;

interface Synced {
  engine: Engine;
  dav: DavMock;
  book: PublicAddressBook;
  /** What the first synchronisation, started by adding the book, reported. */
  first: SyncReport;
  input: AddressBookInput;
}

/** A server with one address book, that book added to Mailfish and synchronised once. */
async function synced(cards: Record<string, string> = {}, patch: Partial<AddressBookInput> = {}, prepare?: (dav: DavMock) => void): Promise<Synced> {
  const engine = await syncing();
  const dav = await new DavMock(DAV_USER, DAV_PASSWORD).start();
  dav.addBook('contacts', 'Contacts');
  for (const [file, data] of Object.entries(cards)) dav.put('contacts', file, data);
  prepare?.(dav);
  const input = bookInput(`Server ${++serverBooks}`, { kind: 'carddav', url: dav.bookUrl('contacts'), username: DAV_USER, password: DAV_PASSWORD, ...patch });
  const book = snap(await engine.rpc('books.save', input));
  // Adding the book starts a synchronisation; asking for one while it runs gives its result.
  const [first] = await engine.rpc('books.sync', book.id);
  return { engine, dav, book, first, input: { ...input, id: book.id } };
}

async function sync(s: Synced): Promise<SyncReport> {
  return (await s.engine.rpc('books.sync', s.book.id))[0];
}

async function people(s: Synced): Promise<Contact[]> {
  return snap(await s.engine.rpc('contacts.list', s.book.id, ''));
}

function report(s: Synced, patch: Partial<SyncReport> = {}): SyncReport {
  return { bookId: s.book.id, added: 0, updated: 0, removed: 0, uploaded: 0, conflicts: 0, error: '', ...patch };
}

const basic = (password: string): string => `Basic ${Buffer.from(`${DAV_USER}:${password}`, 'utf8').toString('base64')}`;
const AUTH_WORDS = 'The server did not accept the user name or password.';

test('the address books of a server are found from its address alone', async () => {
  const engine = await syncing();
  const dav = await new DavMock(DAV_USER, DAV_PASSWORD).start();
  dav.addBook('contacts', 'Contacts');
  dav.addBook('shared', 'Team (shared)', true);
  const expected = [
    { url: dav.bookUrl('contacts'), name: 'Contacts', readOnly: false, description: 'Contacts of the test server' },
    { url: dav.bookUrl('shared'), name: 'Team (shared)', readOnly: true, description: 'Team (shared) of the test server' },
  ];
  same(await engine.rpc('books.discover', dav.origin, DAV_USER, DAV_PASSWORD), expected, 'from the bare address of the server');
  deepEqual(dav.requests.map((r) => `${r.method} ${r.url}`), ['PROPFIND /', 'PROPFIND /.well-known/carddav', 'PROPFIND /dav/', 'PROPFIND /dav/principals/users/tester/', 'PROPFIND /dav/addressbooks/users/tester/'], 'the address itself, the well-known address and its redirect, the user, the home of the address books');
  assert(dav.requests.filter((r) => r.url !== '/.well-known/carddav').every((r) => r.headers.authorization === basic(DAV_PASSWORD)), 'the server gets the credentials on every request it asks them for');
  equal(dav.requests[4].headers.depth, '1', 'the books are listed one level deep');
  same(await engine.rpc('books.discover', `  ${dav.origin}/dav/ `, DAV_USER, DAV_PASSWORD), expected, 'from the DAV address');
  same(await engine.rpc('books.discover', `${dav.origin}/dav/principals/users/tester/`, DAV_USER, DAV_PASSWORD), expected, 'from the address of the user');
  same(await engine.rpc('books.discover', dav.bookUrl('shared'), DAV_USER, DAV_PASSWORD), [expected[1]], 'from the address of one book');

  const wrong = await rejects(engine.rpc('books.discover', dav.origin, DAV_USER, DAV_OUTDATED), 'AUTH', 'a wrong password');
  includes(wrong.message, AUTH_WORDS, 'says what is wrong');
  includes(wrong.message, 'Nextcloud needs an app password', 'and what usually helps');
  excludes(wrong.message, DAV_OUTDATED, 'without repeating the password');
  const nothing = await rejects(engine.rpc('books.discover', `${dav.origin}/elsewhere/`, DAV_USER, DAV_PASSWORD), 'NOT_FOUND', 'an address without address books');
  equal(nothing.message, 'No address books were found at this address.', 'the reason');
  await rejects(engine.rpc('books.discover', dav.origin, DAV_USER, 5 as never), 'INVALID', 'a password that is no text');
  await rejects(engine.rpc('books.discover', 5 as never, DAV_USER, DAV_PASSWORD), '', 'an address that is no text');
});

test('the first synchronisation fetches every card; later ones only what changed', async () => {
  const s = await synced({
    'anna.vcf': serverCard('anna', 'Anna Server', ['X-SOCIALPROFILE;TYPE=mastodon:https://social.example/@anna']),
    'ben.vcf': serverCard('ben', 'Ben Server', ['KIND:individual', `PHOTO:data:image/png;base64,${PNG64}`], '4.0'),
    'cleo with space.vcf': serverCard('cleo', 'Cleo Server'),
  });
  same(s.first, report(s, { added: 3 }), 'the first run');
  const first = await people(s);
  deepEqual(first.map((c) => [c.fullName, c.uid, c.emails[0].value, c.hasPhoto, c.pending, c.favorite]), [['Anna Server', 'anna', 'anna@server.example', false, null, false], ['Ben Server', 'ben', 'ben@server.example', true, null, false], ['Cleo Server', 'cleo', 'cleo@server.example', false, null, false]], 'the three contacts of the server');
  equal(s.engine.core.contacts.vcardOf(first[0].id), s.dav.card('contacts', 'anna.vcf'), 'the card is kept exactly as the server has it');
  const stored = (await bookOf(s.engine, s.book.id))!;
  same({ syncToken: stored.syncToken, ctag: stored.ctag, lastSyncError: stored.lastSyncError, contactCount: stored.contactCount, hasPassword: stored.hasPassword }, { syncToken: 'http://mock.test/sync/3', ctag: 'ctag-3', lastSyncError: '', contactCount: 3, hasPassword: true }, 'the book remembers where it stands');
  assert(Date.now() - Date.parse(stored.lastSyncAt ?? '') < 60000, 'and when it was synchronised');
  equal(s.dav.seen('REPORT').filter((r) => r.body.includes('addressbook-multiget')).length, 1, 'the cards came in one request');
  assert(s.dav.requests.every((r) => r.headers['user-agent'] === 'Mailfish'), 'the program does not tell its version or the system it runs on');

  const before = s.dav.requests.length;
  same(await sync(s), report(s), 'nothing changed: nothing to do');
  deepEqual(s.dav.requests.slice(before).map((r) => r.method), ['PROPFIND', 'REPORT'], 'one look at the book, one question for the changes');
  includes(s.dav.requests[s.dav.requests.length - 1].body, '<d:sync-token>http://mock.test/sync/3</d:sync-token>', 'asked with the token of the last time');

  s.dav.put('contacts', 'anna.vcf', serverCard('anna', 'Anna Renamed'));
  s.dav.put('contacts', 'dora.vcf', serverCard('dora', 'Dora Server'));
  s.dav.remove('contacts', 'cleo with space.vcf');
  await s.engine.rpc('contacts.setFavorite', first[0].id, true);
  s.engine.core.contacts.noteRecipients([{ name: '', address: 'anna@server.example' }], false);
  same(await sync(s), report(s, { added: 1, updated: 1, removed: 1 }), 'changed, added and deleted on the server');
  const second = await people(s);
  deepEqual(second.map((c) => [c.fullName, c.id === first[0].id, c.favorite, c.usageCount]), [['Anna Renamed', true, true, 1], ['Ben Server', false, false, 0], ['Dora Server', false, false, 0]], 'the same contact under its new name, with its mark and count; the new one; not the deleted one');
  equal((await bookOf(s.engine, s.book.id))!.syncToken, 'http://mock.test/sync/6', 'the book moved on');
  equal(s.dav.seen('PUT').length + s.dav.seen('DELETE').length, 0, 'nothing was written to the server in all of this');
});

test('what is added, changed and deleted in Mailfish is uploaded – only if the server still has the version Mailfish knows', async () => {
  const s = await synced({ 'anna.vcf': serverCard('anna', 'Anna Server', ['X-SOCIALPROFILE;TYPE=mastodon:https://social.example/@anna']) });
  // a new contact
  const created = await s.engine.rpc('contacts.save', person(s.book.id, { fullName: 'Nora New', emails: [mail('nora@example.org', 'home', true)], notes: 'Added in Mailfish' }));
  equal(created.pending, 'create', 'a new contact waits to be uploaded');
  same(await sync(s), report(s, { uploaded: 1 }), 'the upload');
  const file = `${created.uid}.vcf`;
  const put = s.dav.seen('PUT')[0];
  same({ url: put.url, ifNoneMatch: put.headers['if-none-match'], ifMatch: put.headers['if-match'], type: put.headers['content-type'] }, { url: `${s.dav.home}contacts/${file}`, ifNoneMatch: '*', type: 'text/vcard; charset=utf-8' }, 'a new card is stored under its UID, and only if nothing is there');
  equal(s.dav.card('contacts', file), s.engine.core.contacts.vcardOf(created.id), 'the server has the card');
  includes(s.dav.card('contacts', file)!, `UID:${created.uid}\r\nFN:Nora New\r\n`, 'with UID and name');
  equal((await s.engine.rpc('contacts.get', created.id))!.pending, null, 'nothing waits any more');
  equal(s.dav.seen('REPORT').filter((r) => r.body.includes('addressbook-multiget')).length, 1, 'the card that was just uploaded is not downloaded again');

  // a changed contact
  const etag = s.dav.books.get('contacts')!.cards.get(file)!.etag;
  const changed = await s.engine.rpc('contacts.save', { ...person(s.book.id, { fullName: 'Nora Newer', emails: [mail('nora@example.org', 'home', true)] }), id: created.id });
  equal(changed.pending, 'update', 'a changed contact waits too');
  same(await sync(s), report(s, { uploaded: 1 }), 'the upload of the change');
  const update = s.dav.seen('PUT')[1];
  same({ url: update.url, ifNoneMatch: update.headers['if-none-match'], ifMatch: update.headers['if-match'] }, { url: `${s.dav.home}contacts/${file}`, ifMatch: etag }, 'a change only replaces the version Mailfish knows');
  includes(s.dav.card('contacts', file)!, 'FN:Nora Newer\r\n', 'the server has the change');
  excludes(s.dav.card('contacts', file)!, 'Added in Mailfish', 'and no longer the note that was removed');

  // a contact of the server, changed here: what Mailfish does not show must survive
  const anna = (await people(s)).find((c) => c.uid === 'anna')!;
  await s.engine.rpc('contacts.save', { ...anna, title: 'Engineer' });
  same(await sync(s), report(s, { uploaded: 1 }), 'the upload of a card that came from the server');
  const uploaded = s.dav.card('contacts', 'anna.vcf')!;
  for (const line of ['UID:anna', 'FN:Anna Server', 'TITLE:Engineer', 'EMAIL;TYPE=INTERNET:anna@server.example', 'X-SOCIALPROFILE;TYPE=mastodon:https://social.example/@anna']) includes(uploaded, `\r\n${line}\r\n`, `the uploaded card has ${line}`);
  equal(s.dav.files('contacts').length, 2, 'it replaced its file instead of adding one');

  // a deleted contact
  const etagAnna = s.dav.books.get('contacts')!.cards.get('anna.vcf')!.etag;
  await s.engine.rpc('contacts.delete', [anna.id]);
  equal(await s.engine.rpc('contacts.get', anna.id), null, 'a deleted contact disappears at once');
  deepEqual((await people(s)).map((c) => c.fullName), ['Nora Newer'], 'from the list too');
  same(await sync(s), report(s, { uploaded: 1 }), 'the deletion is passed on');
  const removal = s.dav.seen('DELETE')[0];
  same({ url: removal.url, ifMatch: removal.headers['if-match'] }, { url: `${s.dav.home}contacts/anna.vcf`, ifMatch: etagAnna }, 'only the version Mailfish knows is deleted');
  deepEqual(s.dav.files('contacts'), [file], 'the server no longer has the card');
  same(await sync(s), report(s), 'and the server reporting our own changes back changes nothing');
  deepEqual((await people(s)).map((c) => [c.fullName, c.pending]), [['Nora Newer', null]], 'one contact, in step with the server');
});

test('a card of version 4.0 keeps its version, its picture and its unknown properties when it is changed here', async () => {
  const s = await synced({ 'ben.vcf': serverCard('ben', 'Ben Server', ['KIND:individual', `PHOTO:data:image/png;base64,${PNG64}`, 'IMPP;PREF=1:xmpp:ben@chat.example', 'BDAY:19850412'], '4.0') });
  const [ben] = await people(s);
  same({ hasPhoto: ben.hasPhoto, birthday: ben.birthday }, { hasPhoto: true, birthday: '1985-04-12' }, 'as it came from the server');
  await s.engine.rpc('contacts.save', { ...ben, nickname: 'Benny', phones: [mail('+49 30 4', 'work', true)] });
  same(await sync(s), report(s, { uploaded: 1 }), 'the upload');
  const lines = logicalLines(s.dav.card('contacts', 'ben.vcf')!);
  for (const line of ['VERSION:4.0', 'UID:ben', 'FN:Ben Server', 'NICKNAME:Benny', 'EMAIL:ben@server.example', 'TEL;PREF=1;TYPE=work:+49 30 4', 'BDAY:19850412', 'KIND:individual', `PHOTO:data:image/png;base64,${PNG64}`, 'IMPP;PREF=1:xmpp:ben@chat.example']) equal(lines.filter((l) => l === line).length, 1, `the uploaded card has ${line}`);
  assert((await viewBytes(s.engine, (await s.engine.rpc('contacts.photoUrl', ben.id))!)).bytes.equals(PNG), 'the picture is still shown');
});

test('the favourite mark of a synchronised contact stays on this computer', async () => {
  const s = await synced({ 'anna.vcf': serverCard('anna', 'Anna Server') });
  const [anna] = await people(s);
  const requests = s.dav.requests.length;
  await s.engine.rpc('contacts.setFavorite', anna.id, true);
  same(await s.engine.rpc('contacts.get', anna.id), { ...anna, favorite: true }, 'marked, and not waiting for an upload');
  same(await sync(s), report(s), 'the next synchronisation has nothing to upload');
  deepEqual(s.dav.requests.slice(requests).map((r) => r.method), ['PROPFIND', 'REPORT'], 'and does not write to the server');
  equal(s.dav.card('contacts', 'anna.vcf'), serverCard('anna', 'Anna Server'), 'whose card is untouched');
  s.dav.put('contacts', 'anna.vcf', serverCard('anna', 'Anna Married'));
  same(await sync(s), report(s, { updated: 1 }), 'a change on the server arrives');
  same(await s.engine.rpc('contacts.get', anna.id), { ...anna, fullName: 'Anna Married', lastName: 'Married', favorite: true }, 'and does not take the mark away');
});

test('when both sides changed a contact, the server wins and nothing is overwritten', async () => {
  const s = await synced({ 'anna.vcf': serverCard('anna', 'Anna Server'), 'ben.vcf': serverCard('ben', 'Ben Server'), 'cleo.vcf': serverCard('cleo', 'Cleo Server') });
  const [anna, ben, cleo] = await people(s);

  // changed here and on the server
  s.dav.put('contacts', 'anna.vcf', serverCard('anna', 'Anna Changed-There'));
  await s.engine.rpc('contacts.save', { ...anna, title: 'Changed here' });
  same(await sync(s), report(s, { conflicts: 1, updated: 1 }), 'a conflict, settled with the version of the server');
  same(await s.engine.rpc('contacts.get', anna.id), { ...anna, fullName: 'Anna Changed-There', lastName: 'Changed-There' }, 'the contact shows what the server has');
  equal(s.dav.card('contacts', 'anna.vcf'), serverCard('anna', 'Anna Changed-There'), 'the server was not overwritten');
  equal(s.dav.seen('PUT').length, 1, 'one attempt, refused by the server');

  // deleted here, changed on the server
  s.dav.put('contacts', 'ben.vcf', serverCard('ben', 'Ben Changed-There'));
  await s.engine.rpc('contacts.delete', [ben.id]);
  equal(await s.engine.rpc('contacts.get', ben.id), null, 'deleted here');
  same(await sync(s), report(s, { conflicts: 1, updated: 1 }), 'the deletion is refused');
  same(await s.engine.rpc('contacts.get', ben.id), { ...ben, fullName: 'Ben Changed-There', lastName: 'Changed-There' }, 'the contact is back, as the server has it');
  assert(s.dav.card('contacts', 'ben.vcf') !== null, 'the server still has the card');

  // changed here, deleted on the server
  s.dav.remove('contacts', 'cleo.vcf');
  await s.engine.rpc('contacts.save', { ...cleo, title: 'Changed here' });
  same(await sync(s), report(s, { conflicts: 1, removed: 1 }), 'the change has nowhere to go');
  equal(await s.engine.rpc('contacts.get', cleo.id), null, 'the contact is gone here too');
  deepEqual(s.dav.files('contacts').sort(), ['anna.vcf', 'ben.vcf'], 'and was not put back on the server');

  // deleted on both sides
  s.dav.remove('contacts', 'anna.vcf');
  await s.engine.rpc('contacts.delete', [anna.id]);
  same(await sync(s), report(s, { uploaded: 1 }), 'deleted on both sides: that is no conflict');
  deepEqual((await people(s)).map((c) => [c.fullName, c.pending]), [['Ben Changed-There', null]], 'what is left is in step');
  same(await sync(s), report(s), 'and stays so');
});

test('what is changed while a synchronisation is running is uploaded right after it', async () => {
  const s = await synced();
  const first = await s.engine.rpc('contacts.save', person(s.book.id, { fullName: 'First Quick', emails: [mail('first@example.org')] }));
  // The upload of the first contact is on its way; the second is saved before it is finished.
  const second = await s.engine.rpc('contacts.save', person(s.book.id, { fullName: 'Second Quick', emails: [mail('second@example.org')] }));
  await waitFor(() => s.dav.files('contacts').length === 2, 'both contacts reach the server without anybody asking for another synchronisation', 8000);
  deepEqual(s.dav.files('contacts').sort(), [`${first.uid}.vcf`, `${second.uid}.vcf`].sort(), 'each under its UID');
  await waitFor(async () => (await people(s)).every((c) => c.pending === null), 'nothing waits any more', 8000);
  await sync(s); // whatever was still running is finished after this
  equal(s.dav.seen('PUT').length, 2, 'each card was uploaded once');
  same(await sync(s), report(s), 'and there is nothing left to do');
});

test('a new card whose name is taken on the server gets a new name and UID; the card of the server stays', async () => {
  const s = await synced();
  // Somebody else stores a card on the server; Mailfish has not seen it yet.
  s.dav.put('contacts', 'taken.vcf', serverCard('taken', 'Server Person'));
  const dir = await tempDir('taken');
  const file = path.join(dir, 'taken.vcf');
  await fs.writeFile(file, serverCard('taken', 'Local Person'), 'utf8');
  await choose(s.engine, file);
  same(await s.engine.rpc('contacts.import', s.book.id, file), { imported: 1, skipped: 0 }, 'imported into the server book');
  const firstRun = await sync(s);
  same(firstRun, report(s, { conflicts: 1, added: 1 }), 'the name is taken: nothing is uploaded, the card of the server is fetched');
  equal(s.dav.card('contacts', 'taken.vcf'), serverCard('taken', 'Server Person'), 'the card of the server is not overwritten');
  same(await sync(s), report(s, { uploaded: 1 }), 'the next run stores the new card under another name');
  const list = await people(s);
  deepEqual(list.map((c) => [c.fullName, c.pending]), [['Local Person', null], ['Server Person', null]], 'both people exist');
  const mine = list[0];
  assert(mine.uid !== 'taken' && /^[0-9a-f-]{36}$/.test(mine.uid), `the new card has a UID of its own: ${mine.uid}`);
  deepEqual(s.dav.files('contacts').sort(), ['taken.vcf', `${mine.uid}.vcf`].sort(), 'two files on the server');
  includes(s.dav.card('contacts', `${mine.uid}.vcf`)!, `\r\nUID:${mine.uid}\r\n`, 'a server refuses two cards with one UID: the uploaded card carries the new one');
  includes(s.dav.card('contacts', `${mine.uid}.vcf`)!, '\r\nFN:Local Person\r\n', 'and is the local card');
});

test('a server that does not tell the ETag after an upload is asked for the card again', async () => {
  const s = await synced({}, {}, (dav) => {
    dav.hideEtagOnPut = true;
  });
  const created = await s.engine.rpc('contacts.save', person(s.book.id, { fullName: 'Etta Tag', emails: [mail('etta@example.org')] }));
  same(await sync(s), report(s, { uploaded: 1, updated: 1 }), 'uploaded, then read back');
  const file = `${created.uid}.vcf`;
  const etag = s.dav.books.get('contacts')!.cards.get(file)!.etag;
  await s.engine.rpc('contacts.save', { ...person(s.book.id, { fullName: 'Etta Tagged', emails: [mail('etta@example.org')] }), id: created.id });
  same(await sync(s), report(s, { uploaded: 1, updated: 1 }), 'the change goes up as well');
  equal(s.dav.seen('PUT')[1].headers['if-match'], etag, 'guarded by the ETag that was read back');
  includes(s.dav.card('contacts', file)!, 'FN:Etta Tagged', 'the server has the change');
  deepEqual((await people(s)).map((c) => [c.fullName, c.id, c.pending]), [['Etta Tagged', created.id, null]], 'still one contact');
});

test('a server without change lists, or one that forgot its tokens, is compared card by card', async () => {
  const cards = { 'anna.vcf': serverCard('anna', 'Anna Server'), 'ben.vcf': serverCard('ben', 'Ben Server'), 'cleo.vcf': serverCard('cleo', 'Cleo Server') };
  const plain = await synced(cards, {}, (dav) => {
    dav.supportsSync = false;
  });
  same(plain.first, report(plain, { added: 3 }), 'the first run');
  equal(plain.dav.seen('REPORT').filter((r) => r.body.includes('sync-collection')).length, 0, 'a server that offers no change list is not asked for one');
  equal((await bookOf(plain.engine, plain.book.id))!.syncToken, '', 'there is no token to remember');
  const fetched = plain.dav.seen('REPORT').length;
  same(await sync(plain), report(plain), 'nothing changed');
  equal(plain.dav.seen('REPORT').length, fetched, 'so nothing is downloaded');
  plain.dav.put('contacts', 'anna.vcf', serverCard('anna', 'Anna Renamed'));
  plain.dav.put('contacts', 'dora.vcf', serverCard('dora', 'Dora Server'));
  plain.dav.remove('contacts', 'ben.vcf');
  const local1 = await plain.engine.rpc('contacts.save', person(plain.book.id, { fullName: 'Lena Local', emails: [mail('lena@example.org')] }));
  same(await sync(plain), report(plain, { uploaded: 1, added: 1, updated: 1, removed: 1 }), 'changes are found by comparing ETags and the list of cards');
  deepEqual((await people(plain)).map((c) => [c.fullName, c.pending]), [['Lena Local', null], ['Anna Renamed', null], ['Cleo Server', null], ['Dora Server', null]], 'the contacts afterwards');
  assert(plain.dav.card('contacts', `${local1.uid}.vcf`) !== null, 'the local contact is on the server');
  same(await sync(plain), report(plain), 'and the next run finds everything in step');

  const forgetful = await synced(cards);
  same(forgetful.first, report(forgetful, { added: 3 }), 'another server, first run');
  forgetful.dav.forgetTokens = true;
  forgetful.dav.put('contacts', 'anna.vcf', serverCard('anna', 'Anna Renamed'));
  forgetful.dav.remove('contacts', 'ben.vcf');
  same(await sync(forgetful), report(forgetful, { updated: 1, removed: 1 }), 'the token is refused: Mailfish starts over and still adds nobody twice');
  deepEqual((await people(forgetful)).map((c) => c.fullName), ['Anna Renamed', 'Cleo Server'], 'the contacts afterwards');
  const reports = forgetful.dav.seen('REPORT').filter((r) => r.body.includes('sync-collection'));
  includes(reports[reports.length - 2].body, '<d:sync-token>http://mock.test/sync/3</d:sync-token>', 'first asked with the old token');
  includes(reports[reports.length - 1].body, '<d:sync-token></d:sync-token>', 'then from the beginning');
});

test('a read-only address book refuses every change and never writes to the server', async () => {
  const s = await synced({}, {}, (dav) => {
    dav.addBook('shared', 'Team', true);
    dav.put('shared', 'tom.vcf', serverCard('tom', 'Tom Team'));
  });
  const engine = s.engine;
  const shared = snap(await engine.rpc('books.save', bookInput('Team of the server', { kind: 'carddav', url: s.dav.bookUrl('shared'), username: DAV_USER, password: DAV_PASSWORD, readOnly: true })));
  same((await engine.rpc('books.sync', shared.id))[0], { ...report(s, { added: 1 }), bookId: shared.id }, 'its contacts are fetched');
  const [tom] = snap(await engine.rpc('contacts.list', shared.id, ''));
  equal(tom.fullName, 'Tom Team', 'the contact of the team');
  const elsewhere = await newBook(engine, 'Another book');
  const outsider = await engine.rpc('contacts.save', person(elsewhere.id, { fullName: 'Olga Outside' }));
  const dir = await tempDir('readonly');
  const file = path.join(dir, 'in.vcf');
  await fs.writeFile(file, serverCard('intruder', 'Ina Intruder'), 'utf8');
  await choose(engine, file);
  for (const [what, attempt] of [
    ['adding', () => engine.rpc('contacts.save', person(shared.id, { fullName: 'New Here' }))],
    ['changing', () => engine.rpc('contacts.save', { ...tom, title: 'Changed' })],
    ['deleting', () => engine.rpc('contacts.delete', [tom.id])],
    ['moving in', () => engine.rpc('contacts.move', [outsider.id], shared.id, false)],
    ['copying in', () => engine.rpc('contacts.move', [outsider.id], shared.id, true)],
    ['moving out', () => engine.rpc('contacts.move', [tom.id], elsewhere.id, false)],
    ['importing', () => engine.rpc('contacts.import', shared.id, file)],
  ] as const) {
    const error = await rejects(attempt, 'READ_ONLY', `${what} in a read-only book`);
    equal(error.message, '"Team of the server" is read-only.', `the reason for ${what}`);
  }
  deepEqual((await engine.rpc('contacts.list', elsewhere.id, '')).map((c) => c.fullName), ['Olga Outside'], 'a refused move leaves no copy behind');
  await engine.rpc('contacts.setFavorite', tom.id, true);
  await engine.rpc('contacts.move', [tom.id], elsewhere.id, true);
  deepEqual((await engine.rpc('contacts.list', elsewhere.id, '')).map((c) => c.fullName), ['Olga Outside', 'Tom Team'], 'copying out of it is allowed');
  same((await engine.rpc('books.sync', shared.id))[0], { ...report(s), bookId: shared.id }, 'synchronising again');
  same(snap(await engine.rpc('contacts.list', shared.id, '')), [{ ...tom, favorite: true }], 'the contact is as it was, apart from the local mark');
  equal(s.dav.seen('PUT').length + s.dav.seen('DELETE').length, 0, 'the server never got a change');
  equal(s.dav.card('shared', 'tom.vcf'), serverCard('tom', 'Tom Team'), 'and has its card as before');
});

test('a server that refuses a change says so in words the user can read', async () => {
  // The book is not marked read-only here, but the server does not let this user write.
  const s = await synced({}, {}, (dav) => {
    dav.addBook('shared', 'Team', true);
  });
  const shared = snap(await s.engine.rpc('books.save', bookInput('Team, writable by mistake', { kind: 'carddav', url: s.dav.bookUrl('shared'), username: DAV_USER, password: DAV_PASSWORD })));
  await s.engine.rpc('books.sync', shared.id);
  const added = await s.engine.rpc('contacts.save', person(shared.id, { fullName: 'Not Allowed' }));
  const [failed] = await s.engine.rpc('books.sync', shared.id);
  same(failed, { ...report(s, { error: 'Saving the contact on the server: the server does not allow it (403).' }), bookId: shared.id }, 'the report of the run');
  equal((await bookOf(s.engine, shared.id))!.lastSyncError, 'Saving the contact on the server: the server does not allow it (403).', 'the book remembers the reason');
  equal((await s.engine.rpc('contacts.get', added.id))!.pending, 'create', 'the contact is kept and still waits');
  deepEqual(s.dav.files('shared'), [], 'nothing reached the server');
});

test('a wrong password is reported in plain words and never appears in the protocol log or on disk', async () => {
  const engine = await syncing();
  await engine.rpc('settings.update', { general: { advancedMode: true } });
  try {
    await engine.rpc('dev.clearTrace');
    const s = await synced({ 'anna.vcf': serverCard('anna', 'Anna Server') }, { password: DAV_OUTDATED });
    assert(s.first.error.startsWith(AUTH_WORDS), `the first run says what is wrong: ${s.first.error}`);
    same({ ...s.first, error: '' }, report(s), 'and did nothing else');
    const failed = (await bookOf(engine, s.book.id))!;
    same({ lastSyncError: failed.lastSyncError, syncToken: failed.syncToken, contactCount: failed.contactCount, hasPassword: failed.hasPassword }, { lastSyncError: s.first.error, syncToken: '', contactCount: 0, hasPassword: true }, 'the book remembers the error');
    assert(s.dav.requests.length > 0 && s.dav.requests.every((r) => r.headers.authorization === basic(DAV_OUTDATED)), 'the server was asked with the outdated password');

    const fixed = snap(await engine.rpc('books.save', { ...s.input, password: DAV_PASSWORD }));
    same((await engine.rpc('books.sync', fixed.id))[0], report(s, { added: 1 }), 'with the right password it works');
    equal((await bookOf(engine, s.book.id))!.lastSyncError, '', 'and the error is forgotten');
    await engine.rpc('books.save', { ...s.input, name: 'Renamed server book', password: undefined });
    same(await sync(s), report(s), 'saving the book without typing the password again keeps it');
    const created = await engine.rpc('contacts.save', person(s.book.id, { fullName: 'After Rename' }));
    same(await sync(s), report(s, { uploaded: 1 }), 'also for uploads');
    assert(s.dav.card('contacts', `${created.uid}.vcf`) !== null, 'the upload arrived');
    await engine.rpc('books.discover', s.dav.origin, DAV_USER, DAV_PASSWORD);

    const trace = (await engine.rpc('dev.trace', 0)).filter((entry) => entry.channel.startsWith('carddav'));
    const text = trace.map((entry) => `${entry.channel} ${entry.dir}: ${entry.text}`).join('\n');
    includes(text, `carddav ${s.input.name} c: PROPFIND /dav/addressbooks/users/tester/contacts/ (Depth 0)`, 'the log shows the requests');
    includes(text, `carddav ${s.input.name} s: 401 Unauthorized (0 characters)`, 'the refusal');
    includes(text, 'carddav Renamed server book c: PUT /dav/addressbooks/users/tester/contacts/', 'the upload');
    includes(text, 'carddav discover c: PROPFIND /.well-known/carddav (Depth 0)', 'and the search for address books');
    assert(/ s: 207 Multi-Status \(\d+ characters\)/.test(text), 'answers are noted with their size, not their content');
    for (const secret of [...secretForms(DAV_USER, DAV_PASSWORD), ...secretForms(DAV_USER, DAV_OUTDATED)]) excludes(text, secret, 'no password in the log, in no encoding');
    excludes(text, 'Basic ', 'no Authorization header at all');
    excludes(text, 'Anna Server', 'and no contacts');
    await engine.rpc('vault.data');
    deepEqual(await findPlaintext(engine.dir, [DAV_PASSWORD, DAV_OUTDATED]), [], 'the passwords are not readable in the data folder');
  } finally {
    await engine.rpc('settings.update', { general: { advancedMode: false } });
  }
});

test('contacts move between a server book and a local one, and an imported file is uploaded', async () => {
  const s = await synced({ 'anna.vcf': serverCard('anna', 'Anna Server') });
  const engine = s.engine;
  const here = await newBook(engine, 'On this computer');
  const lars = await engine.rpc('contacts.save', person(here.id, { fullName: 'Lars Local', emails: [mail('lars@example.org')] }));
  await engine.rpc('contacts.move', [lars.id], s.book.id, false);
  same(await sync(s), report(s, { uploaded: 1 }), 'a contact moved into the server book is uploaded');
  const moved = (await people(s)).find((c) => c.fullName === 'Lars Local')!;
  includes(s.dav.card('contacts', `${moved.uid}.vcf`)!, 'FN:Lars Local', 'the server has it');
  deepEqual(await engine.rpc('contacts.list', here.id, ''), [], 'and the local book no longer');

  const anna = (await people(s)).find((c) => c.uid === 'anna')!;
  await engine.rpc('contacts.move', [anna.id], here.id, false);
  same(await sync(s), report(s, { uploaded: 1 }), 'a contact moved out of the server book is deleted there');
  deepEqual(s.dav.files('contacts'), [`${moved.uid}.vcf`], 'the server only has the other one');
  deepEqual((await engine.rpc('contacts.list', here.id, '')).map((c) => [c.fullName, c.pending]), [['Anna Server', null]], 'the local book has it now');

  const dir = await tempDir('upload');
  const file = path.join(dir, 'two.vcf');
  await fs.writeFile(file, `${V4}${serverCard('imported-one', 'Ines Imported')}`, 'utf8');
  await choose(engine, file);
  same(await engine.rpc('contacts.import', s.book.id, file), { imported: 2, skipped: 0 }, 'an import into the server book');
  same(await sync(s), report(s, { uploaded: 2 }), 'is uploaded card by card');
  deepEqual(s.dav.files('contacts').sort(), [`${moved.uid}.vcf`, 'imported-one.vcf', 'urn:uuid:44444444-0000-4000-8000-444444444444.vcf'].sort(), 'each under its UID');
  equal(logicalLines(s.dav.card('contacts', 'urn:uuid:44444444-0000-4000-8000-444444444444.vcf')!).join('\r\n'), V4_WRITTEN, 'an imported card is uploaded as it was in the file');
});

test('removing a server book from Mailfish deletes nothing on the server', async () => {
  const s = await synced({ 'anna.vcf': serverCard('anna', 'Anna Server'), 'ben.vcf': serverCard('ben', 'Ben Server') });
  const [anna] = await people(s);
  const requests = s.dav.requests.length;
  await s.engine.rpc('books.delete', s.book.id);
  equal(await bookOf(s.engine, s.book.id), undefined, 'the book is gone here');
  equal(await s.engine.rpc('contacts.get', anna.id), null, 'with its contacts');
  same(await s.engine.rpc('books.sync', s.book.id), [], 'there is nothing left to synchronise');
  equal(s.dav.requests.length, requests, 'the server was not contacted');
  deepEqual(s.dav.files('contacts').sort(), ['anna.vcf', 'ben.vcf'], 'and keeps its cards');
});

test('the password only goes to the server it was entered for, and only over a connection that is allowed', async () => {
  const body = '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>';
  const elsewhere = await httpMock((_request, response) => {
    response.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' });
    response.end('<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"/>');
  });
  const entry = await httpMock((request, response) => {
    response.writeHead(301, { Location: `${elsewhere.origin}${request.url}` });
    response.end();
  });
  const trace: string[] = [];
  const client = new DavClient({ username: DAV_USER, password: DAV_PASSWORD, policy: testPolicy(), allowHttp: true, timeoutMs: 8000, trace: (dir, text) => void trace.push(`${dir}: ${text}`) });
  const answer = await client.request('PROPFIND', `${entry.origin}/dav/?x=1`, { Depth: '0' }, body);
  same({ status: answer.status, url: answer.url }, { status: 207, url: `${elsewhere.origin}/dav/?x=1` }, 'the redirect to another server is followed');
  equal(entry.requests[0].headers.authorization, basic(DAV_PASSWORD), 'the server the user named gets the credentials');
  same({ count: elsewhere.requests.length, method: elsewhere.requests[0].method, body: elsewhere.requests[0].body, authorization: elsewhere.requests[0].headers.authorization }, { count: 1, method: 'PROPFIND', body }, 'the other server gets the request without them');
  deepEqual(trace, ['c: PROPFIND /dav/?x=1 (Depth 0)', 's: 301 Moved Permanently (0 characters)', 'c: PROPFIND /dav/?x=1 (Depth 0)', 's: 207 Multi-Status (52 characters)'], 'the log of the two requests');

  const circle = await httpMock((request, response) => {
    response.writeHead(302, { Location: request.url ?? '/' });
    response.end();
  });
  const lost = await rejects(client.discover(`${circle.origin}/dav/`), 'NOT_FOUND', 'a server that redirects in circles');
  equal(lost.message, 'No address books were found at this address.', 'is given up on');
  equal(circle.requests.length, 6, 'after five redirects');

  const strict = new DavClient({ username: DAV_USER, password: DAV_PASSWORD, policy: testPolicy(), timeoutMs: 8000 });
  const before = entry.requests.length;
  for (const attempt of [() => strict.discover(`${entry.origin}/dav/`), () => strict.request('PROPFIND', `${entry.origin}/dav/`), () => strict.put(`${entry.origin}/dav/x.vcf`, V3, null), () => strict.delete(`${entry.origin}/dav/x.vcf`, '')]) {
    const refused = await rejects(attempt, 'NO_TLS', 'an unencrypted address outside the tests');
    equal(refused.message, 'Address books are only synchronised over HTTPS.', 'the reason');
  }
  equal(entry.requests.length, before, 'nothing was sent, least of all the password');
});

test('answers of other servers are understood: other prefixes, a default namespace, CDATA and entities', () => {
  const root = parseXml(
    [
      '<?xml version="1.0" encoding="utf-8"?>',
      '<!DOCTYPE multistatus [<!ENTITY secret SYSTEM "file:///etc/passwd">]>',
      '<multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:carddav">',
      '  <!-- a comment with <tags> inside -->',
      "  <response><href>/dav/a%20b.vcf</href><propstat><prop><getetag>&quot;e&#49;&#x32;&quot;</getetag><C:address-data content-type='text/vcard'><![CDATA[BEGIN:VCARD <&> END:VCARD]]></C:address-data></prop><status>HTTP/1.1 200 OK</status></propstat></response>",
      '  <response><href>/dav/x&amp;y.vcf</href><note>&secret;</note><empty/></response>',
      '</multistatus>',
    ].join('\n'),
  )!;
  same({ name: root.name, ns: root.ns }, { name: 'multistatus', ns: 'DAV:' }, 'the root with the default namespace');
  const responses = xmlAll(root, 'DAV:', 'response');
  equal(responses.length, 2, 'two responses');
  const prop = xmlFind(xmlFind(responses[0], 'DAV:', 'propstat'), 'DAV:', 'prop');
  equal(xmlFind(responses[0], 'DAV:', 'href')!.text, '/dav/a%20b.vcf', 'the address');
  equal(xmlFind(prop, 'DAV:', 'getetag')!.text, '"e12"', 'entities and character references in text');
  const data = xmlFind(prop, 'urn:ietf:params:xml:ns:carddav', 'address-data')!;
  same({ text: data.text, attrs: data.attrs }, { text: 'BEGIN:VCARD <&> END:VCARD', attrs: { 'content-type': 'text/vcard' } }, 'CDATA is taken literally, attributes may use single quotes');
  equal(xmlFind(responses[1], 'DAV:', 'href')!.text, '/dav/x&y.vcf', 'an ampersand in an address');
  equal(xmlFind(responses[1], 'DAV:', 'note')!.text, '&secret;', 'an entity of the document is never resolved – no file is read');
  equal(xmlFind(responses[1], 'DAV:', 'empty')!.children.length, 0, 'an empty element');
  equal(xmlFind(root, 'urn:ietf:params:xml:ns:carddav', 'response'), undefined, 'a name in another namespace is another name');
  equal(parseXml(''), null, 'nothing');
  equal(parseXml('not xml at all'), null, 'no XML');
  equal(parseXml('<a>'.repeat(300)), null, 'absurdly deep nesting is refused');
});
