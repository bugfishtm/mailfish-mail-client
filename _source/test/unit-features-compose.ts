/*
 * Mailfish – offline tests of writing and sending: the message that is built, replies and
 * forwards, the outbox, the own SMTP client, the guard on TLS certificates and the search
 * for server settings. Every server is a mock on 127.0.0.1.
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import dnsModule from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import { assert, deepEqual, equal, excludes, includes, group, rejects, test, waitFor, type Engine } from './harness';
import {
  MASTER,
  PNG,
  SMTP_PASSWORD,
  addAccount,
  closedPort,
  findPlaintext,
  httpMock,
  lazy,
  onCleanup,
  secretForms,
  seedMessage,
  selfSignedCertificate,
  smtpMock,
  tempEngine,
  testPolicy,
  tlsMock,
  unlockedEngine,
  type SmtpMock,
} from './unit-helpers';
import type { ComposeDraft, Identity, MailAddress, MimeNode, OutboxItem, PromptRequest, PublicAccount } from '../src/shared/types';
import { parseMailto } from '../src/main/mail/compose';
import { buildMessage, formatDate, headerValue, headerValues, mimeTree, newMessageId, parseHeaderBlock, parseMessage, type OutgoingMessage } from '../src/main/mail/mime';
import { plainAllowed } from '../src/main/mail/session';
import { SmtpClient, SmtpError, submitMessage, type SmtpOptions } from '../src/main/mail/smtp';
import { CertificateError, openSocket } from '../src/main/mail/tls';
import { discoverConfig, parseAutoconfig, portOpen } from '../src/main/mail/autoconfig';

const SMTP_USER = 'smtp-user';

function outgoing(patch: Partial<OutgoingMessage> = {}): OutgoingMessage {
  return {
    from: { name: 'Jane Doe', address: 'jane@example.org' },
    to: [{ name: 'Bob', address: 'bob@example.net' }],
    cc: [],
    bcc: [],
    replyTo: [],
    subject: 'Hello',
    html: '',
    text: 'Hi Bob',
    attachments: [],
    inReplyTo: '',
    references: [],
    date: new Date(Date.UTC(2026, 0, 5, 7, 8, 9)),
    utcDate: true,
    organization: '',
    priority: 'normal',
    requestReceipt: false,
    userAgent: '',
    extraHeaders: [],
    ...patch,
  };
}

/** The header block of a message, as text. */
function headOf(raw: Buffer | string): string {
  const text = typeof raw === 'string' ? raw : raw.toString('latin1');
  const end = text.indexOf('\r\n\r\n');
  return end < 0 ? text : text.slice(0, end);
}

function headersOf(raw: Buffer | string) {
  return parseHeaderBlock(headOf(raw));
}

function leaves(node: MimeNode | null): MimeNode[] {
  if (!node) return [];
  return node.children.length ? node.children.flatMap(leaves) : [node];
}

function shape(node: MimeNode | null): string {
  if (!node) return '';
  return node.children.length ? `${node.type}(${node.children.map(shape).join(', ')})` : node.type;
}

const addresses = (list: MailAddress[]): string[] => list.map((a) => a.address);

/* ------------------------------------------------------------------ */

group('Mail – the message that is built');

test('the headers every message has, and nothing about this computer', async () => {
  const built = await buildMessage(outgoing());
  const head = headOf(built.raw);
  const headers = headersOf(built.raw);
  equal(headerValue(headers, 'from'), 'Jane Doe <jane@example.org>', 'From');
  equal(headerValue(headers, 'to'), 'Bob <bob@example.net>', 'To');
  equal(headerValue(headers, 'subject'), 'Hello', 'Subject');
  equal(headerValue(headers, 'date'), 'Mon, 05 Jan 2026 07:08:09 +0000', 'Date');
  equal(headerValue(headers, 'mime-version'), '1.0', 'MIME-Version');
  const id = headerValue(headers, 'message-id');
  assert(/^<[A-Za-z0-9_-]{24}@example\.org>$/.test(id), `the Message-ID is random and ends with the sender's domain (${id})`);
  equal(built.messageId, id.slice(1, -1), 'the id is returned without brackets');
  for (const name of ['x-mailer', 'user-agent', 'received', 'x-originating-ip', 'organization', 'x-priority', 'importance', 'disposition-notification-to', 'bcc', 'cc', 'reply-to', 'in-reply-to', 'references', 'sender']) {
    equal(headerValues(headers, name).length, 0, `no ${name} header`);
  }
  for (const name of ['from', 'to', 'subject', 'date', 'message-id', 'mime-version']) equal(headerValues(headers, name).length, 1, `exactly one ${name} header`);
  const host = os.hostname();
  if (host.length >= 5) excludes(built.raw.toString('latin1').toLowerCase(), host.toLowerCase(), 'the name of this computer is not in the message');
  excludes(built.raw.toString('latin1').toLowerCase(), os.userInfo().username.length >= 5 ? os.userInfo().username.toLowerCase() : '\u0000never', 'nor the name of the user');
  excludes(head, /mailfish|nodemailer/i, 'the program does not name itself');
  assert(built.raw === built.rawWithBcc, 'without blind copies there is one version of the message');
  deepEqual(built.envelope, { from: 'jane@example.org', to: ['bob@example.net'] }, 'envelope');
  const second = await buildMessage(outgoing());
  assert(second.messageId !== built.messageId, 'every message gets its own id');
  assert(/^<[A-Za-z0-9_-]{24}@mail\.invalid>$/.test(newMessageId('no-domain')), 'a sender without a domain gets a neutral one');
  equal(headerValue(headersOf((await buildMessage(outgoing({ messageId: '<kept-1@example.org>' }))).raw), 'message-id'), '<kept-1@example.org>', 'a given id is kept (drafts keep theirs)');
});

test('the date is written in UTC when asked, otherwise in local time', () => {
  const date = new Date(Date.UTC(2026, 10, 30, 23, 59, 58));
  equal(formatDate(date, true), 'Mon, 30 Nov 2026 23:59:58 +0000', 'UTC');
  const local = formatDate(date, false);
  assert(/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} [+-]\d{4}$/.test(local), `local time has the shape of RFC 5322 (${local})`);
  equal(new Date(local).getTime(), date.getTime(), 'and names the same moment');
  equal(formatDate(new Date(Date.UTC(2026, 1, 1, 0, 0, 0)), true), 'Sun, 01 Feb 2026 00:00:00 +0000', 'single digits are padded');
});

test('names, subjects and text outside ASCII are encoded and come back unchanged', async () => {
  const built = await buildMessage(
    outgoing({
      from: { name: 'Jürgen Müller', address: 'juergen@example.org' },
      to: [{ name: 'Zoë Ångström', address: 'zoe@example.net' }],
      subject: 'Grüße aus Köln – 你好 ✓',
      text: 'Schöne Grüße,\nJürgen – “quoted” € 5',
    }),
  );
  const head = headOf(built.raw);
  assert(/^[\x00-\x7f]*$/.test(built.raw.toString('latin1')), 'the whole message is 7-bit');
  assert(/^Subject: =\?UTF-8\?[BQ]\?/m.test(head), 'the subject is an encoded word');
  assert(/^From: =\?UTF-8\?[BQ]\?.*<juergen@example\.org>$/m.test(head), 'the name of the sender is an encoded word, the address is not');
  const parsed = await parseMessage(built.raw);
  equal(parsed.subject, 'Grüße aus Köln – 你好 ✓', 'subject');
  deepEqual(parsed.from, [{ name: 'Jürgen Müller', address: 'juergen@example.org' }], 'sender');
  deepEqual(parsed.to, [{ name: 'Zoë Ångström', address: 'zoe@example.net' }], 'recipient');
  equal(parsed.text.trim(), 'Schöne Grüße,\nJürgen – “quoted” € 5', 'text');
});

test('blind copies are in the envelope and in the kept copy, not in what is sent', async () => {
  const built = await buildMessage(
    outgoing({
      cc: [{ name: 'Carol', address: 'carol@example.net' }],
      bcc: [
        { name: 'Hidden One', address: 'hidden@secret.example' },
        { name: '', address: 'bob@example.net' },
      ],
    }),
  );
  const sent = built.raw.toString('latin1');
  excludes(sent, 'secret.example', 'the address of the blind copy is not transmitted');
  excludes(sent, 'Hidden One', 'nor its name');
  excludes(sent, /^bcc:/im, 'there is no Bcc line at all');
  const kept = headersOf(built.rawWithBcc);
  equal(headerValue(kept, 'bcc'), 'Hidden One <hidden@secret.example>, bob@example.net', 'the copy for the Sent folder remembers them');
  deepEqual(built.envelope, { from: 'jane@example.org', to: ['bob@example.net', 'carol@example.net', 'hidden@secret.example'] }, 'everybody is in the envelope, once');
  equal(headerValue(headersOf(built.raw), 'message-id'), headerValue(kept, 'message-id'), 'both versions are the same message');
  equal(headerValue(headersOf(built.raw), 'cc'), 'Carol <carol@example.net>', 'ordinary copies are visible');
});

test('a formatted message carries a plain version too', async () => {
  const built = await buildMessage(outgoing({ html: '<p>Hello <b>Bob</b>, see <a href="https://example.org/x?a=1&amp;b=2">this</a>.</p>', text: 'Hello Bob, see this.' }));
  equal(shape(mimeTree(built.raw)), 'multipart/alternative(text/plain, text/html)', 'structure');
  const parsed = await parseMessage(built.raw);
  equal(parsed.text.trim(), 'Hello Bob, see this.', 'plain version');
  includes(parsed.html, '<b>Bob</b>', 'formatted version');
  includes(parsed.html, 'href="https://example.org/x?a=1&amp;b=2"', 'links survive the transfer encoding');
  equal(shape(mimeTree((await buildMessage(outgoing())).raw)), 'text/plain', 'a plain message is a single part');
  // Lines that would be too long for a mail server, and lines that begin with a dot.
  const long = await buildMessage(outgoing({ text: `${'x'.repeat(3000)}\n.hidden\n..two\nFrom here\n` }));
  assert(long.raw.toString('latin1').split('\r\n').every((line) => line.length <= 998), 'no line is longer than a server accepts');
  equal((await parseMessage(long.raw)).text.trimEnd(), `${'x'.repeat(3000)}\n.hidden\n..two\nFrom here`, 'and the text comes back unchanged');
});

test('attachments and pictures in the text', async () => {
  const pdf = Buffer.from('%PDF-1.4 not really a document \u0000\u0001\u0002\u00ff', 'latin1');
  const built = await buildMessage(
    outgoing({
      html: '<p>Our logo: <img src="cid:logo-1@mailfish" alt="logo"></p>',
      text: 'Our logo:',
      attachments: [
        { filename: 'Überweisung März.pdf', mimeType: 'application/pdf', content: pdf, inline: false, contentId: '' },
        { filename: 'logo.png', mimeType: 'image/png', content: PNG, inline: true, contentId: 'logo-1@mailfish' },
      ],
    }),
  );
  const tree = mimeTree(built.raw);
  equal(shape(tree), 'multipart/mixed(multipart/alternative(text/plain, multipart/related(text/html, image/png)), application/pdf)', 'structure');
  const parts = leaves(tree);
  const picture = parts.find((p) => p.type === 'image/png')!;
  const file = parts.find((p) => p.type === 'application/pdf')!;
  deepEqual([picture.disposition, picture.filename], ['inline', 'logo.png'], 'the picture is shown in the text');
  deepEqual([file.disposition, file.filename], ['attachment', 'Überweisung März.pdf'], 'the file is attached, its name intact');
  const parsed = await parseMessage(built.raw);
  const gotPicture = parsed.attachments.find((a) => a.mimeType === 'image/png')!;
  const gotFile = parsed.attachments.find((a) => a.mimeType === 'application/pdf')!;
  assert(gotFile.content.equals(pdf), 'the file arrives byte for byte');
  assert(gotPicture.content.equals(PNG), 'so does the picture');
  equal(gotPicture.contentId.replace(/^<|>$/g, ''), 'logo-1@mailfish', 'the picture keeps the id the text refers to');
  includes(parsed.html, 'src="cid:logo-1@mailfish"', 'and the text still refers to it');
  equal(shape(mimeTree((await buildMessage(outgoing({ attachments: [{ filename: 'a.txt', mimeType: '', content: Buffer.from('a'), inline: false, contentId: '' }] }))).raw)), 'multipart/mixed(text/plain, application/octet-stream)', 'a file without a type is sent as plain bytes');
});

test('priority, read receipt, organisation and reply address', async () => {
  const headers = async (patch: Partial<OutgoingMessage>) => headersOf((await buildMessage(outgoing(patch))).raw);
  const high = await headers({ priority: 'high' });
  deepEqual([headerValue(high, 'x-priority'), headerValue(high, 'importance')], ['1 (Highest)', 'High'], 'high priority');
  const low = await headers({ priority: 'low' });
  deepEqual([headerValue(low, 'x-priority'), headerValue(low, 'importance')], ['5 (Lowest)', 'Low'], 'low priority');
  equal(headerValue(await headers({ requestReceipt: true }), 'disposition-notification-to'), 'Jane Doe <jane@example.org>', 'a read receipt goes to the sender');
  equal(headerValue(await headers({ organization: 'Example Ltd' }), 'organization'), 'Example Ltd', 'organisation');
  equal(headerValue(await headers({ replyTo: [{ name: 'Answers', address: 'answers@example.org' }] }), 'reply-to'), 'Answers <answers@example.org>', 'reply address');
  equal(headerValue(await headers({ userAgent: 'Mailfish/1.2.3' }), 'user-agent'), 'Mailfish/1.2.3', 'the program names itself only when asked to');
  const threaded = await headers({ inReplyTo: 'orig-1@example.net', references: ['root-0@example.net', 'orig-1@example.net'] });
  equal(headerValue(threaded, 'in-reply-to'), '<orig-1@example.net>', 'In-Reply-To');
  equal(headerValue(threaded, 'references'), '<root-0@example.net> <orig-1@example.net>', 'References');
});

test('extra headers are added when harmless and are never a way to inject', async () => {
  const built = await buildMessage(
    outgoing({
      extraHeaders: [
        { name: 'X-Campaign', value: 'spring' },
        { name: ' X-Trimmed ', value: '  value  ' },
        { name: 'X-Evil', value: 'a\r\nBcc: thief@evil.example\r\n\r\nNew body' },
        { name: 'X-Inject\r\nBcc', value: 'thief2@evil.example' },
        { name: 'X Bad Name', value: 'x' },
        { name: 'X-Colon:', value: 'x' },
        { name: '', value: 'x' },
        { name: 'Bcc', value: 'thief3@evil.example' },
        { name: 'From', value: 'ceo@corp.example' },
        { name: 'SUBJECT', value: 'Another subject' },
        { name: 'To', value: 'thief4@evil.example' },
        { name: 'Cc', value: 'thief5@evil.example' },
        { name: 'Date', value: 'yesterday' },
        { name: 'Message-ID', value: '<forged@evil.example>' },
        { name: 'Content-Type', value: 'text/html' },
        { name: 'Content-Transfer-Encoding', value: 'base64' },
        { name: 'MIME-Version', value: '2.0' },
        { name: 'Received', value: 'from nowhere' },
        { name: 'Return-Path', value: '<x@evil.example>' },
        { name: 'Sender', value: 'x@evil.example' },
      ],
    }),
  );
  const headers = headersOf(built.raw);
  equal(headerValue(headers, 'x-campaign'), 'spring', 'a harmless header');
  equal(headerValue(headers, 'x-trimmed'), 'value', 'name and value are trimmed');
  equal(headerValue(headers, 'x-evil'), 'a Bcc: thief@evil.example New body', 'line breaks in a value become spaces: one header, not three lines');
  for (const name of ['bcc', 'cc', 'received', 'return-path', 'sender', 'x-inject', 'x-colon', 'x bad name']) equal(headerValues(headers, name).length, 0, `no ${name} header`);
  for (const name of ['from', 'to', 'subject', 'date', 'message-id', 'mime-version', 'content-type']) equal(headerValues(headers, name).length, 1, `still exactly one ${name} header`);
  equal(headerValue(headers, 'from'), 'Jane Doe <jane@example.org>', 'the sender is not replaced');
  equal(headerValue(headers, 'subject'), 'Hello', 'nor the subject');
  deepEqual(built.envelope.to, ['bob@example.net'], 'nobody was added to the recipients');
  equal((await parseMessage(built.raw)).text.trim(), 'Hi Bob', 'the text is the one that was written');
  for (const thief of ['thief2', 'thief3', 'thief4', 'thief5', 'forged@', 'ceo@corp']) excludes(built.raw.toString('latin1'), thief, `${thief} is nowhere in the message`);
});

test('a line break in a subject or a name cannot start a new header', async () => {
  const built = await buildMessage(
    outgoing({
      subject: 'Hello\r\nBcc: thief@evil.example',
      from: { name: 'Jane\r\nBcc: thief2@evil.example', address: 'jane@example.org' },
      to: [{ name: 'Bob\nX-Injected: yes', address: 'bob@example.net' }],
    }),
  );
  const headers = headersOf(built.raw);
  equal(headerValues(headers, 'bcc').length, 0, 'no Bcc header appeared');
  equal(headerValues(headers, 'x-injected').length, 0, 'no injected header appeared');
  deepEqual(built.envelope, { from: 'jane@example.org', to: ['bob@example.net'] }, 'envelope');
  equal(headerValues(headers, 'subject').length, 1, 'one subject');
});

/* ------------------------------------------------------------------ */

group('Mail – mailto links');

test('addresses, subject and text are read from a link', () => {
  deepEqual(parseMailto('mailto:bob@example.net'), { to: 'bob@example.net', cc: '', bcc: '', subject: '', body: '' }, 'an address');
  deepEqual(
    parseMailto('MAILTO:bob@example.net,%20amy@example.net?cc=carol@example.net&BCC=dan@example.net&Subject=Hello%20there%20%26%20welcome&body=Line%201%0D%0ALine%202&to=eve@example.net&unknown=x&body'),
    { to: 'bob@example.net, amy@example.net, eve@example.net', cc: 'carol@example.net', bcc: 'dan@example.net', subject: 'Hello there & welcome', body: '' },
    'everything a link can carry; a later empty field replaces the earlier one',
  );
  deepEqual(parseMailto('mailto:?subject=Only%20a%20subject'), { to: '', cc: '', bcc: '', subject: 'Only a subject', body: '' }, 'no address');
  deepEqual(parseMailto('mailto:?to=late@example.net'), { to: 'late@example.net', cc: '', bcc: '', subject: '', body: '' }, 'the address as a field');
  deepEqual(parseMailto('mailto:J%C3%BCrgen%20%3Cj@example.net%3E?subject=Gr%C3%BC%C3%9Fe'), { to: 'Jürgen <j@example.net>', cc: '', bcc: '', subject: 'Grüße', body: '' }, 'percent-encoded UTF-8');
  deepEqual(parseMailto('mailto:a@example.net?subject=100%'), { to: 'a@example.net', cc: '', bcc: '', subject: '100%', body: '' }, 'a broken escape is kept as it is');
  equal(parseMailto('https://example.org/?mailto:x'), null, 'not a mailto link');
  equal(parseMailto('bob@example.net'), null, 'a bare address is no link');
  equal(parseMailto(''), null, 'nothing');
});

/* ------------------------------------------------------------------ */

group('Mail – writing: new, reply, forward');

function mail(headers: string[], body: string): string {
  return [...headers, 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', '', body, ''].join('\n');
}

const ORIGINAL = mail(
  [
    'From: Carl Customer <carl@customer.example>',
    'To: Sales Team <sales@example.org>, Dana <dana@partner.example>',
    'Cc: Erin <erin@partner.example>, carl@customer.example',
    'Subject: Offer request',
    'Message-ID: <orig-1@customer.example>',
    'References: <root-0@customer.example>',
    'Date: Wed, 03 Jun 2026 08:30:00 +0000',
  ],
  'Hello,\nplease send an offer.\n> an earlier line\nThanks',
);

const ANSWERED = mail(
  [
    'From: Carl Customer <carl@customer.example>',
    'Reply-To: Carl Private <carl.private@customer.example>',
    'To: Jane Doe <ME@example.org>',
    'Subject: RE: Offer request',
    'Message-ID: <orig-2@customer.example>',
    'In-Reply-To: <orig-1@customer.example>',
    'References: <root-0@customer.example> <orig-1@customer.example>',
    'Date: Thu, 04 Jun 2026 08:30:00 +0000',
  ],
  'Any news?',
);

const OWN = mail(['From: Jane Doe <me@example.org>', 'To: Carl Customer <carl@customer.example>', 'Cc: Dana <dana@partner.example>', 'Subject: Fwd: Price list', 'Message-ID: <own-1@example.org>', 'Date: Fri, 05 Jun 2026 08:30:00 +0000'], 'Here it is.');

const WITH_FILES = [
  'From: Carl Customer <carl@customer.example>',
  'To: plain@example.org',
  'Subject: WG: Pictures',
  'Message-ID: <files-1@customer.example>',
  'Date: Sat, 06 Jun 2026 08:30:00 +0000',
  'MIME-Version: 1.0',
  'Content-Type: multipart/mixed; boundary="mix"',
  '',
  '--mix',
  'Content-Type: multipart/related; boundary="rel"',
  '',
  '--rel',
  'Content-Type: text/html; charset=utf-8',
  '',
  '<p>Look: <img src="cid:pic-1@customer.example"> <script>alert(1)</script><b onclick="evil()">bold</b></p>',
  '--rel',
  'Content-Type: image/png; name="pic.png"',
  'Content-Disposition: inline; filename="pic.png"',
  'Content-ID: <pic-1@customer.example>',
  'Content-Transfer-Encoding: base64',
  '',
  PNG.toString('base64'),
  '--rel--',
  '--mix',
  'Content-Type: application/pdf; name="price list.pdf"',
  'Content-Disposition: attachment; filename="price list.pdf"',
  'Content-Transfer-Encoding: base64',
  '',
  Buffer.from('%PDF-1.4 prices').toString('base64'),
  '--mix--',
  '',
].join('\n');

function identity(name: string, email: string, patch: Partial<Identity> = {}): Identity {
  return { id: '', name, email, replyTo: '', organization: '', signatureId: null, autoBcc: '', ...patch };
}

const writing = lazy(async () => {
  const engine = await unlockedEngine('compose');
  const formal = await engine.rpc('signatures.save', { name: 'Formal', html: '<p>Kind regards<br><b>Jane Doe</b></p>' });
  const casual = await engine.rpc('signatures.save', { name: 'Casual', html: '<p>Cheers, the sales team</p>' });
  const account = await addAccount(engine, {
    identities: [identity('Jane Doe', 'me@example.org', { signatureId: formal.id }), identity('Jane (Sales)', 'Sales@example.org', { signatureId: casual.id, organization: 'Example Ltd' }), identity('Plain Jane', 'plain@example.org')],
  });
  const other = await addAccount(engine, { name: 'Second', email: 'second@example.org' });
  const [me, sales, plain] = account.identities;
  const original = await seedMessage(engine, account.id, 'INBOX', 1, ORIGINAL);
  const answered = await seedMessage(engine, account.id, 'INBOX', 2, ANSWERED);
  const own = await seedMessage(engine, account.id, 'Sent', 3, OWN);
  const files = await seedMessage(engine, account.id, 'INBOX', 4, WITH_FILES);
  return { engine, account, other, me, sales, plain, original, answered, own, files };
});

test('a new message starts with the default sender and its signature', async () => {
  const { engine, account, other, me } = await writing();
  const draft = await engine.rpc('compose.create', 'new', null, { accountId: account.id, to: 'Bob <bob@example.net>, amy@example.net', subject: 'Hi', body: 'First line\nSecond <line>' });
  deepEqual([draft.accountId, draft.identityId], [account.id, me.id], 'account and sender');
  deepEqual(draft.to, [{ name: 'Bob', address: 'bob@example.net' }, { name: '', address: 'amy@example.net' }], 'recipients');
  deepEqual([draft.cc, draft.bcc, draft.replyTo, draft.attachments, draft.references], [[], [], [], [], []], 'nothing else is filled in');
  deepEqual([draft.subject, draft.format, draft.inReplyTo, draft.related, draft.draftRef, draft.priority, draft.requestReceipt], ['Hi', 'html', '', null, null, 'normal', false], 'the rest of the draft');
  equal(draft.html, '<div>First line</div><div>Second &lt;line&gt;</div><div><br></div><div class="mf-signature"><p>Kind regards<br><b>Jane Doe</b></p></div>', 'text and signature, formatted');
  equal(draft.text, 'First line\nSecond <line>\n\n-- \nKind regards\nJane Doe', 'text and signature, plain');
  const empty = await engine.rpc('compose.create', 'new', null, { accountId: other.id, format: 'plain' });
  deepEqual([empty.accountId, empty.identityId, empty.format], [other.id, other.defaultIdentityId, 'plain'], 'the other account, as plain text');
  deepEqual([empty.html, empty.text], ['<div><br></div>', ''], 'an identity without a signature starts empty');
  await rejects(engine.rpc('compose.create', 'nonsense' as 'new', null, {}), 'INVALID', 'an unknown kind of message');
  for (const d of [draft, empty]) await engine.rpc('compose.discard', d.id, false);
});

test('a mailto link fills the new message', async () => {
  const { engine, account } = await writing();
  const draft = await engine.rpc('compose.create', 'new', null, { accountId: account.id, to: '  mailto:bob@example.net?cc=Carol%20%3Ccarol@example.net%3E&bcc=dan@example.net&subject=From%20a%20link&body=Line%201%0ALine%202' });
  deepEqual([addresses(draft.to), draft.cc, addresses(draft.bcc)], [['bob@example.net'], [{ name: 'Carol', address: 'carol@example.net' }], ['dan@example.net']], 'recipients from the link');
  equal(draft.subject, 'From a link', 'subject from the link');
  assert(draft.text.startsWith('Line 1\nLine 2\n\n-- \n'), 'text from the link, then the signature');
  assert(draft.html.startsWith('<div>Line 1</div><div>Line 2</div>'), 'formatted text from the link');
  await engine.rpc('compose.discard', draft.id, false);
});

test('a reply goes to the sender, from the address the message was sent to', async () => {
  const { engine, account, sales, original } = await writing();
  const draft = await engine.rpc('compose.create', 'reply', original, {});
  deepEqual(draft.to, [{ name: 'Carl Customer', address: 'carl@customer.example' }], 'to the sender');
  deepEqual(draft.cc, [], 'nobody in copy');
  equal(draft.identityId, sales.id, 'sent from the identity the original was addressed to (whatever the case of the address)');
  equal(draft.accountId, account.id, 'in the account of the original');
  equal(draft.subject, 'Re: Offer request', 'subject');
  equal(draft.inReplyTo, 'orig-1@customer.example', 'In-Reply-To');
  deepEqual(draft.references, ['root-0@customer.example', 'orig-1@customer.example'], 'References continue the conversation');
  deepEqual(draft.related, { ref: original, mode: 'reply' }, 'the original is remembered, to be marked as answered');
  includes(draft.html, '<div class="mf-signature"><p>Cheers, the sales team</p></div>', 'the signature of that identity');
  excludes(draft.html, 'Kind regards', 'not the signature of the default identity');
  const lines = draft.text.split('\n');
  const intro = lines.findIndex((line) => /^On .*2026.*, Carl Customer <carl@customer\.example> wrote:$/.test(line));
  assert(intro > 0, `the quote is introduced with date and sender (${draft.text})`);
  deepEqual(lines.slice(intro + 1), ['> Hello,', '> please send an offer.', '>> an earlier line', '> Thanks'], 'the original is quoted, older quotes one level deeper');
  assert(draft.text.indexOf('-- \nCheers, the sales team') < draft.text.indexOf('wrote:'), 'the signature stands above the quote');
  assert(/<blockquote style="[^"]+"><div>Hello,<\/div>/.test(draft.html), 'the formatted quote');
  await engine.rpc('compose.discard', draft.id, false);
});

test('reply to all keeps everybody but yourself, and nobody twice', async () => {
  const { engine, me, original, answered, own } = await writing();
  const all = await engine.rpc('compose.create', 'replyAll', original, {});
  deepEqual(addresses(all.to), ['carl@customer.example'], 'to the sender');
  deepEqual(all.cc, [{ name: 'Dana', address: 'dana@partner.example' }, { name: 'Erin', address: 'erin@partner.example' }], 'the others in copy: without the own address, without the sender a second time');

  const second = await engine.rpc('compose.create', 'replyAll', answered, {});
  deepEqual(second.to, [{ name: 'Carl Private', address: 'carl.private@customer.example' }], 'Reply-To is respected');
  deepEqual(second.cc, [], 'the only other recipient was the own address');
  equal(second.identityId, me.id, 'the identity it was sent to');
  equal(second.subject, 'RE: Offer request', 'the prefix is not doubled');
  deepEqual(second.references, ['root-0@customer.example', 'orig-1@customer.example', 'orig-2@customer.example'], 'References grow by one');
  includes(second.html, 'Kind regards', 'the signature of that identity');

  // Answering a message of your own continues with its recipients.
  const mine = await engine.rpc('compose.create', 'reply', own, {});
  deepEqual(addresses(mine.to), ['carl@customer.example'], 'a reply to an own message goes to its recipient');
  const mineAll = await engine.rpc('compose.create', 'replyAll', own, {});
  deepEqual([addresses(mineAll.to), addresses(mineAll.cc)], [['carl@customer.example'], ['dana@partner.example']], 'reply to all keeps its copies');
  equal(mineAll.subject, 'Re: Fwd: Price list', 'the reply prefix goes in front of other prefixes');
  for (const d of [all, second, mine, mineAll]) await engine.rpc('compose.discard', d.id, false);
});

test('where the quote goes, and whether there is one, follows the settings', async () => {
  const { engine, original } = await writing();
  await engine.rpc('settings.update', { compose: { replyPosition: 'below' } });
  const below = await engine.rpc('compose.create', 'reply', original, {});
  assert(below.text.indexOf('wrote:') < below.text.indexOf('-- \nCheers'), 'the reply is written below the quote');
  assert(below.html.indexOf('<blockquote') < below.html.indexOf('mf-signature'), 'in the formatted version too');
  await engine.rpc('settings.update', { compose: { replyPosition: 'above', quoteOriginal: false } });
  const none = await engine.rpc('compose.create', 'reply', original, {});
  excludes(none.text, 'wrote:', 'no quote in the text');
  excludes(none.html, 'blockquote', 'no quote in the formatted text');
  equal(none.text, '\n\n-- \nCheers, the sales team', 'just the signature');
  equal(none.inReplyTo, 'orig-1@customer.example', 'it is a reply all the same');
  await engine.rpc('settings.update', { compose: { quoteOriginal: true } });
  for (const d of [below, none]) await engine.rpc('compose.discard', d.id, false);
});

test('forwarding takes the text, the pictures and the files along', async () => {
  const { engine, original, own, files, sales, plain } = await writing();
  const draft = await engine.rpc('compose.create', 'forward', original, {});
  deepEqual([draft.to, draft.cc, draft.inReplyTo], [[], [], ''], 'no recipients, no reply');
  equal(draft.subject, 'Fwd: Offer request', 'subject');
  equal(draft.identityId, sales.id, 'from the identity it was sent to');
  deepEqual(draft.references, ['root-0@customer.example', 'orig-1@customer.example'], 'the conversation is kept');
  deepEqual(draft.related, { ref: original, mode: 'forward' }, 'the original is remembered, to be marked as forwarded');
  const text = draft.text.split('\n');
  const start = text.indexOf('---------- Forwarded message ----------');
  assert(start > 0, 'the forwarded part is marked');
  deepEqual([text[start + 1], text[start + 3], text[start + 4], text[start + 5]], ['From: Carl Customer <carl@customer.example>', 'Subject: Offer request', 'To: Sales Team <sales@example.org>, Dana <dana@partner.example>', 'Cc: Erin <erin@partner.example>, carl@customer.example'], 'with its sender, subject and recipients');
  assert(/^Date: .*2026/.test(text[start + 2]), 'and its date');
  equal(text.slice(start + 7).join('\n').trimEnd(), 'Hello,\nplease send an offer.\n> an earlier line\nThanks', 'the text is not quoted with ">"');
  assert(draft.text.indexOf('-- \nCheers') < draft.text.indexOf('Forwarded message'), 'the signature stands above the forwarded part');

  equal((await engine.rpc('compose.create', 'forward', own, {})).subject, 'Fwd: Price list', '"Fwd:" is not doubled');
  const withFiles = await engine.rpc('compose.create', 'forward', files, {});
  equal(withFiles.subject, 'WG: Pictures', 'nor is a prefix of another mail program');
  equal(withFiles.identityId, plain.id, 'the third identity');
  deepEqual(withFiles.attachments.map((a) => [a.filename, a.mimeType, a.inline, a.size]), [['pic.png', 'image/png', true, PNG.length], ['price list.pdf', 'application/pdf', false, 15]], 'picture and file are carried along');
  const picture = withFiles.attachments[0];
  equal(picture.contentId, 'pic-1@customer.example', 'the picture keeps its id');
  includes(withFiles.html, `src="mailfish-view://draft/${withFiles.id}/${picture.id}"`, 'the editor shows the picture from the draft');
  excludes(withFiles.html, 'cid:', 'no reference that only the original could resolve');
  excludes(withFiles.html, /<script|onclick|alert\(1\)/, 'active content of the original is not adopted');
  includes(withFiles.html, '<b>bold</b>', 'its formatting is');
  excludes(withFiles.html, 'mf-signature', 'an identity without a signature adds none');
});

test('forwarding as an attachment sends the original untouched', async () => {
  const { engine, original } = await writing();
  const draft = await engine.rpc('compose.create', 'forwardAttachment', original, {});
  equal(draft.subject, 'Fwd: Offer request', 'subject');
  deepEqual(draft.attachments.map((a) => [a.filename, a.mimeType, a.inline, a.size]), [['Offer request.eml', 'message/rfc822', false, Buffer.byteLength(ORIGINAL.replace(/\n/g, '\r\n'))]], 'the whole message as one file');
  excludes(draft.text, 'please send an offer', 'its text is not repeated');
  deepEqual([draft.to, draft.inReplyTo, draft.references], [[], '', []], 'a message of its own');
  deepEqual(draft.related, { ref: original, mode: 'forward' }, 'the original is remembered');
  await engine.rpc('compose.discard', draft.id, false);
});

test('"edit as new" starts a fresh message from an old one', async () => {
  const { engine, account, original, files } = await writing();
  const draft = await engine.rpc('compose.create', 'editAsNew', original, {});
  deepEqual(addresses(draft.to), ['sales@example.org', 'dana@partner.example'], 'the recipients of the original');
  deepEqual(addresses(draft.cc), ['erin@partner.example', 'carl@customer.example'], 'and its copies');
  deepEqual([draft.subject, draft.format, draft.text.trimEnd()], ['Offer request', 'plain', 'Hello,\nplease send an offer.\n> an earlier line\nThanks'], 'subject and text as they were');
  deepEqual([draft.inReplyTo, draft.references, draft.related, draft.draftRef, draft.replyTo], ['', [], null, null, []], 'but it belongs to no conversation and replaces nothing');
  equal(draft.identityId, account.defaultIdentityId, 'sent from the default identity');
  excludes(draft.text, '-- \n', 'no signature is added to a text that is already complete');
  const rich = await engine.rpc('compose.create', 'editAsNew', files, {});
  equal(rich.format, 'html', 'a formatted original stays formatted');
  deepEqual(rich.attachments.map((a) => [a.filename, a.inline]), [['pic.png', true], ['price list.pdf', false]], 'with its picture and its file');
  excludes(rich.html, /<script|onclick/, 'and without its active content');
  for (const d of [draft, rich]) await engine.rpc('compose.discard', d.id, false);
});

test('switching the signature: the identity decides, a deleted signature is gone', async () => {
  const { engine, account, original } = await writing();
  const data = await engine.rpc('vault.data');
  const casual = data.signatures.find((s) => s.name === 'Casual')!;
  await engine.rpc('signatures.save', { ...casual, html: '<p>See you,<br>Sales <script>alert(1)</script><img src="https://tracker.example/p.gif" onerror="x()"></p>' });
  const changed = await engine.rpc('compose.create', 'reply', original, {});
  includes(changed.html, '<div class="mf-signature"><p>See you,<br>Sales ', 'a changed signature is used at once');
  excludes(changed.html, /<script|onerror|alert\(1\)/, 'a signature cannot carry active content');
  includes(changed.text, '-- \nSee you,\nSales', 'the plain version follows');
  // Giving the identity another signature changes what the next message starts with.
  const formal = data.signatures.find((s) => s.name === 'Formal')!;
  const stored = (await engine.rpc('vault.data')).accounts.find((a) => a.id === account.id)!;
  await engine.rpc('accounts.save', { ...stored, imap: { ...stored.imap, password: undefined }, smtp: { ...stored.smtp, password: undefined }, identities: stored.identities.map((i) => (i.email.toLowerCase() === 'sales@example.org' ? { ...i, signatureId: formal.id } : i)) });
  const switched = await engine.rpc('compose.create', 'reply', original, {});
  includes(switched.html, 'Kind regards', 'the identity now signs formally');
  excludes(switched.html, 'See you', 'and no longer casually');
  await engine.rpc('signatures.delete', formal.id);
  const none = await engine.rpc('compose.create', 'reply', original, {});
  excludes(none.html, 'mf-signature', 'a deleted signature is not inserted');
  excludes(none.text, '-- \n', 'in neither version');
  for (const d of [changed, switched, none]) await engine.rpc('compose.discard', d.id, false);
});

/* ------------------------------------------------------------------ */

group('Mail – sending, the outbox and drafts that survive');

const WRONG_PASSWORD = 'outdated-Pa55w0rd-OKAPI-0001';

function smtpEndpoint(mock: SmtpMock, password = SMTP_PASSWORD) {
  return { host: '127.0.0.1', port: mock.port, security: 'none' as const, username: SMTP_USER, password, sameAsImap: false, noAuth: false };
}

const sendingSetup = lazy(async () => {
  const engine = await unlockedEngine('send');
  const smtp = await smtpMock({ users: { [SMTP_USER]: SMTP_PASSWORD } });
  await engine.rpc('settings.update', { compose: { undoSendSeconds: 0 } });
  const account = await addAccount(engine, { smtp: smtpEndpoint(smtp), identities: [identity('Jane Doe', 'me@example.org'), identity('Archive Jane', 'archived@example.org', { autoBcc: 'Archive <archive@example.org>', replyTo: 'answers@example.org', organization: 'Example Ltd' })] });
  const original = await seedMessage(engine, account.id, 'INBOX', 1, ORIGINAL);
  return { engine, smtp, account, original };
});

/** The shared engine, put back to where every test expects it, whatever an earlier test left behind. */
async function sending() {
  const shared = await sendingSetup();
  const { engine, smtp } = shared;
  engine.respond = () => null;
  delete smtp.options.dataReply;
  delete smtp.options.rejectRecipients;
  await engine.rpc('settings.update', { compose: { undoSendSeconds: 0 }, general: { advancedMode: false }, privacy: { userAgentHeader: false, utcDates: false } });
  for (const item of await engine.rpc('outbox.list')) await engine.rpc('outbox.cancel', item.id);
  for (const draft of await engine.rpc('compose.recover')) await engine.rpc('compose.discard', draft.id, false);
  return shared;
}

async function outboxItem(engine: Engine, id: string): Promise<OutboxItem | undefined> {
  return (await engine.rpc('outbox.list')).find((item) => item.id === id);
}

/** Sends a draft and waits until the outbox has dealt with it. Returns what arrived at the server since. */
async function deliver(engine: Engine, smtp: SmtpMock, draft: ComposeDraft): Promise<SmtpMock['messages'][number]> {
  const before = smtp.messages.length;
  const item = await engine.rpc('compose.send', draft);
  await waitFor(async () => smtp.messages.length > before && !(await outboxItem(engine, item.id)), `"${draft.subject}" to leave the outbox`, 15000, 10);
  return smtp.messages[smtp.messages.length - 1];
}

test('a message leaves as it was written; blind copies only in the envelope', async () => {
  const { engine, smtp, account } = await sending();
  const draft = await engine.rpc('compose.create', 'new', null, { accountId: account.id, to: 'Bob <bob@example.net>', subject: 'Grüße an alle' });
  draft.cc = [{ name: 'Carol', address: 'carol@example.net' }];
  draft.bcc = [{ name: 'Hidden One', address: 'hidden@secret.example' }];
  draft.html = '<p>Hello <b>Bob</b> <script>alert(1)</script></p>';
  draft.priority = 'high';
  draft.requestReceipt = true;
  draft.extraHeaders = [{ name: 'X-Test', value: 'only in advanced mode' }];
  const eventsBefore = engine.events.length;
  const loginsBefore = smtp.logins.length;
  const item = await engine.rpc('compose.send', draft);
  deepEqual([item.state, item.accountId, item.subject, item.to, item.error], ['waiting', account.id, 'Grüße an alle', 'Bob, Carol, Hidden One', ''], 'the outbox entry');
  assert(item.size > 300, 'with the size of the message');
  await waitFor(async () => smtp.messages.length === 1 && !(await outboxItem(engine, item.id)), 'the message to leave', 15000, 10);
  const sent = smtp.messages[0];
  deepEqual([sent.from, sent.to], ['me@example.org', ['bob@example.net', 'carol@example.net', 'hidden@secret.example']], 'envelope');
  excludes(sent.data, 'secret.example', 'the blind copy is not in the transmitted message');
  excludes(sent.data, /^bcc:/im, 'there is no Bcc line');
  const login = smtp.logins[loginsBefore];
  deepEqual([login.mechanism, login.username, login.ok, login.password === SMTP_PASSWORD], ['PLAIN', SMTP_USER, true, true], 'logged in with the password of the outgoing server');
  const parsed = await parseMessage(Buffer.from(sent.data, 'latin1'));
  equal(parsed.subject, 'Grüße an alle', 'subject');
  deepEqual([parsed.from, addresses(parsed.to), addresses(parsed.cc)], [[{ name: 'Jane Doe', address: 'me@example.org' }], ['bob@example.net'], ['carol@example.net']], 'sender and visible recipients');
  includes(parsed.html, 'Hello <b>Bob</b>', 'the formatted text');
  excludes(parsed.html, /script|alert/, 'without anything active');
  equal(parsed.text.trim(), 'Hello Bob', 'and a plain version made from it');
  assert(/^[A-Za-z0-9_-]{24}@example\.org$/.test(parsed.messageId), `the Message-ID ends with the sender's domain (${parsed.messageId})`);
  deepEqual([headerValue(parsed.headers, 'x-priority'), headerValue(parsed.headers, 'disposition-notification-to')], ['1 (Highest)', 'Jane Doe <me@example.org>'], 'priority and read receipt');
  for (const name of ['x-test', 'user-agent', 'x-mailer', 'bcc']) equal(headerValues(parsed.headers, name).length, 0, `no ${name} header`);
  const states = engine.events.slice(eventsBefore).flatMap((e) => (e.type === 'outbox' ? [e.items.map((i) => i.state).join(',')] : []));
  deepEqual(states, ['waiting', 'sending', ''], 'the user interface saw it waiting, leaving and gone');
  deepEqual(await engine.rpc('compose.recover'), [], 'a sent draft is forgotten');
  // The recipients are remembered for the address suggestions.
  deepEqual((await engine.rpc('contacts.suggest', 'bob', 5)).map((s) => s.address), ['bob@example.net'], 'the recipient is suggested next time');
});

test('a reply is sent with its thread headers; the identity adds reply address, organisation and its own blind copy', async () => {
  const { engine, smtp, account, original } = await sending();
  const draft = await engine.rpc('compose.create', 'reply', original, {});
  draft.identityId = account.identities[1].id;
  draft.format = 'plain';
  draft.text = 'Offer attached.\n.this line starts with a dot';
  const sent = await deliver(engine, smtp, draft);
  deepEqual([sent.from, sent.to], ['archived@example.org', ['carl@customer.example', 'archive@example.org']], 'the identity is the sender and adds its blind copy');
  excludes(sent.data, 'archive@example.org', 'which stays blind');
  const parsed = await parseMessage(Buffer.from(sent.data, 'latin1'));
  deepEqual([parsed.inReplyTo, parsed.references], ['orig-1@customer.example', ['root-0@customer.example', 'orig-1@customer.example']], 'thread headers');
  deepEqual([parsed.subject, parsed.replyTo, headerValue(parsed.headers, 'organization')], ['Re: Offer request', [{ name: '', address: 'answers@example.org' }], 'Example Ltd'], 'subject, reply address, organisation');
  equal(parsed.text.trimEnd(), 'Offer attached.\n.this line starts with a dot', 'the text arrives unchanged, dots included');
  equal(parsed.html, '', 'a plain message has no formatted version');
  const index = await engine.core.mail.session(account.id).index('INBOX');
  await waitFor(() => index.get(1)?.flags.includes('\\Answered'), 'the original to be marked as answered', 15000, 10);
});

test('attachments travel with the message; a picture removed from the text does not', async () => {
  const { engine, smtp, account } = await sending();
  const draft = await engine.rpc('compose.create', 'new', null, { accountId: account.id, to: 'bob@example.net', subject: 'Files' });
  const file = await engine.rpc('compose.attachData', draft.id, 'notes ä.txt', 'text/plain', Buffer.from('some notes').toString('base64'), false);
  const shown = await engine.rpc('compose.attachData', draft.id, 'shown.png', 'image/png', PNG.toString('base64'), true);
  const removed = await engine.rpc('compose.attachData', draft.id, 'removed.png', 'image/png', PNG.toString('base64'), true);
  const dropped = await engine.rpc('compose.attachData', draft.id, 'dropped.txt', 'text/plain', Buffer.from('x').toString('base64'), false);
  deepEqual([file.inline, shown.inline, file.size, shown.contentId.endsWith('@mailfish'), file.contentId], [false, true, 10, true, ''], 'what the editor is told about them');
  await rejects(engine.rpc('compose.attachData', draft.id, 'bad.bin', 'application/octet-stream', 'not base64 !!', false), 'BAD_REQUEST', 'data that is not base64');
  await engine.rpc('compose.removeAttachment', draft.id, dropped.id);
  draft.attachments = [file, shown, removed];
  draft.html = `<p>Here: <img src="mailfish-view://draft/${draft.id}/${shown.id}"> and a foreign one <img src="mailfish-view://draft/other-draft/${shown.id}"> <img src="https://tracker.example/p.gif"></p>`;
  const sent = await deliver(engine, smtp, draft);
  const raw = Buffer.from(sent.data, 'latin1');
  const parsed = await parseMessage(raw);
  deepEqual(parsed.attachments.map((a) => a.filename).sort(), ['notes ä.txt', 'shown.png'], 'the file and the picture that is in the text');
  assert(parsed.attachments.find((a) => a.filename === 'notes ä.txt')!.content.equals(Buffer.from('some notes')), 'the file arrives unchanged');
  includes(parsed.html, `src="cid:${shown.contentId}"`, 'the text refers to the picture inside the message');
  excludes(parsed.html, 'mailfish-view:', 'no address that only Mailfish understands leaves the program');
  excludes(parsed.html, 'other-draft', 'a picture of another draft cannot be pulled in');
  excludes(sent.data, 'removed.png', 'the picture that is not in the text stays here');
});

test('developer options: extra headers and the program name only when switched on', async () => {
  const { engine, smtp, account } = await sending();
  await engine.rpc('settings.update', { general: { advancedMode: true }, privacy: { userAgentHeader: true, utcDates: true } });
  const draft = await engine.rpc('compose.create', 'new', null, { accountId: account.id, to: 'bob@example.net', subject: 'Advanced' });
  draft.extraHeaders = [{ name: 'X-Test', value: 'yes\r\nBcc: thief@evil.example' }, { name: 'Bcc', value: 'thief2@evil.example' }];
  const traceBefore = (await engine.rpc('dev.trace', 0)).length;
  const sent = await deliver(engine, smtp, draft);
  const headers = headersOf(sent.data);
  equal(headerValue(headers, 'x-test'), 'yes Bcc: thief@evil.example', 'the extra header, on one line');
  equal(headerValue(headers, 'user-agent'), 'Mailfish/0.0.0-test', 'the program names itself');
  assert(headerValue(headers, 'date').endsWith(' +0000'), 'the date is in UTC');
  deepEqual(sent.to, ['bob@example.net'], 'nobody was added through a header');
  const trace = (await engine.rpc('dev.trace', 0)).slice(traceBefore);
  const text = trace.map((line) => `${line.dir}: ${line.text}`).join('\n');
  includes(text, 'c: AUTH PLAIN (credentials hidden)', 'the login is in the protocol log, without its content');
  includes(text, 'c: MAIL FROM:<me@example.org>', 'the commands are');
  includes(text, 'i: This connection is NOT encrypted.', 'an unencrypted connection is pointed out');
  for (const secret of secretForms(SMTP_USER, SMTP_PASSWORD)) excludes(text, secret, 'no form of the login is in the log');
  excludes(text, 'Subject: Advanced', 'nor the message itself');
  assert(trace.every((line) => line.accountId === account.id && line.channel === 'smtp'), 'the lines belong to the account');
  await engine.rpc('settings.update', { general: { advancedMode: false }, privacy: { userAgentHeader: false, utcDates: false } });
});

test('what cannot be sent is refused before it reaches the outbox', async () => {
  const { engine, smtp, account } = await sending();
  const before = smtp.connections;
  const draft = await engine.rpc('compose.create', 'new', null, { accountId: account.id, subject: 'Nobody' });
  equal(((await rejects(engine.rpc('compose.send', draft), 'NO_RECIPIENTS', 'no recipient')) as Error).message, 'Add at least one recipient.', 'the reason');
  draft.to = [{ name: 'Broken', address: 'not an address' }];
  equal(((await rejects(engine.rpc('compose.send', draft), 'INVALID', 'a broken address')) as Error).message, '"not an address" is not a valid e-mail address.', 'the reason names the address');
  draft.to = [{ name: '', address: 'bob@example.net' }];
  draft.attachments = [{ id: 'gone', filename: 'lost.pdf', mimeType: 'application/pdf', size: 1, inline: false, contentId: '' }];
  equal(((await rejects(engine.rpc('compose.send', draft), 'NOT_FOUND', 'an attachment the engine no longer holds')) as Error).message, 'The attachment "lost.pdf" is no longer available. Remove it and attach the file again.', 'a missing attachment is reported instead of silently left out');
  deepEqual(await engine.rpc('outbox.list'), [], 'none of the refused attempts is in the outbox');
  equal(smtp.connections, before, 'and none of them contacted the server');
  draft.attachments = [];
  const sent = await deliver(engine, smtp, draft);
  equal(sent.to.join(), 'bob@example.net', 'once corrected, the message leaves');
  deepEqual(await engine.rpc('outbox.list'), [], 'nothing is left in the outbox');
  equal(smtp.connections, before + 1, 'exactly one connection was made');
  await rejects(engine.rpc('compose.send', { ...draft, id: 'another', accountId: 'no-such-account' }), 'NOT_FOUND', 'an account that does not exist');
});

test('undo: a message waits before it leaves and can be taken back', async () => {
  const { engine, smtp, account } = await sending();
  await engine.rpc('settings.update', { compose: { undoSendSeconds: 60 } });
  const before = smtp.connections;
  const draft = await engine.rpc('compose.create', 'new', null, { accountId: account.id, to: 'bob@example.net', subject: 'Wait a moment' });
  draft.text = 'not yet';
  const started = Date.now();
  const item = await engine.rpc('compose.send', draft);
  equal(item.state, 'waiting', 'it waits');
  assert(item.sendAt >= started + 59000 && item.sendAt <= Date.now() + 60000, 'for the time that is set');
  deepEqual((await engine.rpc('outbox.list')).map((i) => [i.id, i.state]), [[item.id, 'waiting']], 'the outbox shows it');
  deepEqual(await engine.rpc('compose.recover'), [], 'a message that is on its way is not offered as an unfinished draft');
  const back = await engine.rpc('outbox.cancel', item.id);
  deepEqual([back?.id, back?.subject, back?.text, addresses(back?.to ?? [])], [draft.id, 'Wait a moment', 'not yet', ['bob@example.net']], 'undo gives the draft back to the editor');
  deepEqual(await engine.rpc('outbox.list'), [], 'the outbox is empty');
  deepEqual((await engine.rpc('compose.recover')).map((d) => d.id), [draft.id], 'the draft is open again');
  equal(await engine.rpc('outbox.cancel', item.id), null, 'undoing twice does nothing');
  equal(await engine.rpc('outbox.cancel', 'no-such-id'), null, 'nor does undoing something unknown');
  equal(smtp.connections, before, 'the server never heard of it');

  await engine.rpc('settings.update', { compose: { undoSendSeconds: 100000 } });
  const long = await engine.rpc('compose.send', draft);
  assert(long.sendAt <= Date.now() + 120000, 'the delay is never longer than two minutes');
  await engine.rpc('outbox.cancel', long.id);
  await engine.rpc('settings.update', { compose: { undoSendSeconds: 0 } });
  await engine.rpc('compose.discard', draft.id, false);
  deepEqual(await engine.rpc('compose.recover'), [], 'a discarded draft is gone');
  equal(smtp.connections, before, 'still nothing was sent');
});

test('a message the server refuses stays in the outbox with the reason and can be sent again', async () => {
  const { engine, smtp, account } = await sending();
  const draft = await engine.rpc('compose.create', 'new', null, { accountId: account.id, to: 'bob@example.net', subject: 'Second try' });
  smtp.options.dataReply = '554 5.7.1 Message rejected as spam';
  const delivered = smtp.messages.length;
  const item = await engine.rpc('compose.send', draft);
  const failed = await waitFor(async () => {
    const now = await outboxItem(engine, item.id);
    return now?.state === 'failed' ? now : null;
  }, 'the refusal', 15000, 10);
  equal(failed.error, 'The server did not accept the message: the server answered 554 5.7.1 Message rejected as spam', 'the reason, in words and with the answer of the server');
  deepEqual(await engine.rpc('compose.recover'), [], 'it is still an outbox entry, not a lost draft');
  delete smtp.options.dataReply;
  const eventsBefore = engine.events.length;
  await engine.rpc('outbox.retry', item.id);
  await waitFor(async () => !(await outboxItem(engine, item.id)), 'the second attempt to succeed', 15000, 10);
  equal(smtp.messages.length, delivered + 2, 'the server got it again');
  equal((await parseMessage(Buffer.from(smtp.messages[smtp.messages.length - 1].data, 'latin1'))).subject, 'Second try', 'the same message');
  equal(headerValue(headersOf(smtp.messages[smtp.messages.length - 1].data), 'message-id'), headerValue(headersOf(smtp.messages[smtp.messages.length - 2].data), 'message-id'), 'with the same Message-ID, so a server can recognise the repetition');
  const states = engine.events.slice(eventsBefore).flatMap((e) => (e.type === 'outbox' ? [e.items.map((i) => `${i.state}${i.error ? '!' : ''}`).join(',')] : []));
  deepEqual(states, ['waiting', 'sending', ''], 'the error is cleared when it is tried again');
  await engine.rpc('outbox.retry', 'no-such-id');
});

test('one refused recipient: nobody gets the message, and it can be corrected', async () => {
  const { engine, smtp, account } = await sending();
  smtp.options.rejectRecipients = { 'nobody@example.net': '550 5.1.1 No such user here' };
  const draft = await engine.rpc('compose.create', 'new', null, { accountId: account.id, to: 'bob@example.net, nobody@example.net, amy@example.net', subject: 'Partly wrong' });
  const delivered = smtp.messages.length;
  const item = await engine.rpc('compose.send', draft);
  const failed = await waitFor(async () => {
    const now = await outboxItem(engine, item.id);
    return now?.state === 'failed' ? now : null;
  }, 'the refusal', 15000, 10);
  equal(failed.error, 'The server refused a recipient: nobody@example.net (550 5.1.1 No such user here)', 'the reason names the address');
  equal(smtp.messages.length, delivered, 'nothing was delivered to the others either (a deliberate choice: no half-sent messages)');
  const back = await engine.rpc('outbox.cancel', item.id);
  equal(back?.id, draft.id, 'a failed message can be taken back into the editor');
  back!.to = back!.to.filter((a) => a.address !== 'nobody@example.net');
  const sent = await deliver(engine, smtp, back!);
  deepEqual(sent.to, ['bob@example.net', 'amy@example.net'], 'and sent to the others');
  delete smtp.options.rejectRecipients;
});

test('a wrong password is asked for once, used, and stored only when the user says so', async () => {
  const { engine, smtp } = await sending();
  const account = await addAccount(engine, { name: 'Old password', email: 'old@example.org', smtp: smtpEndpoint(smtp, WRONG_PASSWORD) });
  const send = async (subject: string): Promise<OutboxItem> => {
    const draft = await engine.rpc('compose.create', 'new', null, { accountId: account.id, to: 'bob@example.net', subject });
    return engine.rpc('compose.send', draft);
  };
  const settled = (item: OutboxItem) =>
    waitFor(async () => {
      const now = await outboxItem(engine, item.id);
      return !now ? 'sent' : now.state === 'failed' ? now.error : null;
    }, 'the outbox to settle', 15000, 10);
  const stored = async (): Promise<string> => engine.rpc('accounts.revealPassword', account.id, 'smtp', MASTER);

  // The user closes the question.
  const promptsBefore = engine.prompts.length;
  equal(await settled(await send('Dismissed')), 'Login failed: the server answered 535 5.7.8 Authentication credentials invalid', 'without a new password the message stays, with the reason');
  const asked = engine.prompts.slice(promptsBefore);
  equal(asked.length, 1, 'asked once');
  const prompt = asked[0] as Extract<PromptRequest, { kind: 'password' }>;
  deepEqual([prompt.kind, prompt.accountId, prompt.accountName, prompt.service, prompt.username, prompt.host], ['password', account.id, 'Old password', 'smtp', SMTP_USER, '127.0.0.1'], 'the question says which login is meant');
  excludes(JSON.stringify(prompt), WRONG_PASSWORD, 'and does not show the old password');
  includes(prompt.error, '535', 'but the answer of the server');

  // The user types the right one, for this time only.
  engine.respond = (request) => (request.kind === 'password' ? { kind: 'password', password: SMTP_PASSWORD, save: false } : null);
  equal(await settled(await send('Once')), 'sent', 'sent with the typed password');
  assert((await stored()) === WRONG_PASSWORD, 'which was not stored');
  // And now to keep.
  engine.respond = (request) => (request.kind === 'password' ? { kind: 'password', password: SMTP_PASSWORD, save: true } : null);
  equal(await settled(await send('Keep')), 'sent', 'sent again');
  assert((await stored()) === SMTP_PASSWORD, 'this time it was stored');
  engine.respond = () => null;
  const promptsAfter = engine.prompts.length;
  equal(await settled(await send('Silent')), 'sent', 'the next message needs no question');
  equal(engine.prompts.length, promptsAfter, 'none was asked');
  // A typed password that is wrong too does not lead to a loop of questions.
  await engine.rpc('accounts.save', { ...(await engine.rpc('vault.data')).accounts.find((a) => a.id === account.id)!, smtp: smtpEndpoint(smtp, WRONG_PASSWORD), imap: { host: '127.0.0.1', port: 1, security: 'tls', username: 'old@example.org' } });
  engine.respond = (request) => (request.kind === 'password' ? { kind: 'password', password: `${WRONG_PASSWORD}-again`, save: true } : null);
  const loop = engine.prompts.length;
  includes(await settled(await send('Twice wrong')), '535', 'a second wrong password ends in the outbox');
  equal(engine.prompts.length, loop + 1, 'after one question');
  engine.respond = () => null;
  for (const item of await engine.rpc('outbox.list')) await engine.rpc('outbox.cancel', item.id);
  for (const draft of await engine.rpc('compose.recover')) await engine.rpc('compose.discard', draft.id, false);
});

test('an unfinished draft survives a crash, encrypted, attachments included', async () => {
  const smtp = await smtpMock({ users: { [SMTP_USER]: SMTP_PASSWORD } });
  const first = await unlockedEngine('crash');
  const account = await addAccount(first, { smtp: smtpEndpoint(smtp) });
  await first.rpc('settings.update', { compose: { undoSendSeconds: 0 } });
  const draft = await first.rpc('compose.create', 'new', null, { accountId: account.id, to: 'bob@example.net', subject: 'Unfinished thought mfcrashmarker' });
  const notes = await first.rpc('compose.attachData', draft.id, 'notes.txt', 'text/plain', Buffer.from('attached mfcrashmarker notes').toString('base64'), false);
  draft.attachments = [notes];
  draft.html = '<p>Half a sentence about mfcrashmarker</p>';
  draft.cc = [{ name: 'Carol', address: 'carol@example.net' }];
  await first.rpc('compose.journal', draft);
  const waiting = await first.rpc('compose.create', 'new', null, { accountId: account.id, to: 'amy@example.net', subject: 'Was about to leave' });
  await first.rpc('settings.update', { compose: { undoSendSeconds: 120 } });
  const item = await first.rpc('compose.send', waiting);
  type Stored = { drafts: { draft: ComposeDraft }[]; outbox: { item: OutboxItem }[] };
  await waitFor(
    async () => {
      const state = await first.core.store.readJson<Stored>('outbox', 'state');
      return state?.drafts.some((d) => d.draft.id === draft.id && d.draft.cc.length === 1 && d.draft.attachments.length === 1) && state.outbox.some((o) => o.item.id === item.id);
    },
    'the journal to be written',
    10000,
    20,
  );
  deepEqual(await findPlaintext(first.dir, ['mfcrashmarker', 'Unfinished thought', 'carol@example.net', 'Was about to leave']), [], 'nothing of the draft is readable on disk');

  // The program dies here: no shutdown, no lock. A new one starts on the same folder.
  const second = await tempEngine('crash-restart', first.dir);
  deepEqual(await rejects(second.rpc('compose.recover'), 'LOCKED', 'drafts are not available before unlocking').then(() => 'refused'), 'refused', 'locked means locked');
  await second.rpc('vault.unlock', MASTER);
  await second.rpc('settings.update', { compose: { undoSendSeconds: 0 } });
  const recovered = await second.rpc('compose.recover');
  deepEqual(recovered.map((d) => d.id), [draft.id], 'the open draft is offered again, the waiting message is not');
  const again = recovered[0];
  deepEqual([again.subject, again.html, again.cc, addresses(again.to)], ['Unfinished thought mfcrashmarker', '<p>Half a sentence about mfcrashmarker</p>', [{ name: 'Carol', address: 'carol@example.net' }], ['bob@example.net']], 'with everything that was written');
  deepEqual(again.attachments, [notes], 'and its attachment');
  const outbox = await second.rpc('outbox.list');
  deepEqual(outbox.map((i) => [i.id, i.subject, i.state]), [[item.id, 'Was about to leave', 'waiting']], 'the message that was waiting still waits');
  equal(smtp.messages.length, 0, 'and was not sent behind the back of the user');
  const back = await second.rpc('outbox.cancel', item.id);
  equal(back?.subject, 'Was about to leave', 'it can still be taken back');
  const sent = await deliver(second, smtp, again);
  const parsed = await parseMessage(Buffer.from(sent.data, 'latin1'));
  equal(parsed.subject, 'Unfinished thought mfcrashmarker', 'the recovered draft can be sent');
  equal(parsed.attachments[0]?.content.toString(), 'attached mfcrashmarker notes', 'with the content of its attachment');
});

/* ------------------------------------------------------------------ */

group('Mail – the SMTP client');

const USERS = { [SMTP_USER]: SMTP_PASSWORD };
const ENVELOPE = { from: 'me@example.org', to: ['bob@example.net'] };
const SMALL = Buffer.from('Subject: Test\r\n\r\nHi Bob, this is the confidential body.\r\n');

function smtpOptions(mock: { port: number }, patch: Partial<SmtpOptions> = {}, trace?: string[]): SmtpOptions {
  return { host: '127.0.0.1', port: mock.port, security: 'none', username: SMTP_USER, password: SMTP_PASSWORD, noAuth: false, policy: testPolicy(), trace: trace ? (dir, text) => void trace.push(`${dir}: ${text}`) : undefined, timeoutMs: 8000, ...patch };
}

function noSecrets(trace: string[], what: string): void {
  const text = trace.join('\n');
  for (const secret of secretForms(SMTP_USER, SMTP_PASSWORD)) excludes(text, secret, `${what}: no form of the login is in the trace`);
}

test('greets, logs in with PLAIN, hands over the message and says goodbye', async () => {
  const mock = await smtpMock({ users: USERS });
  const trace: string[] = [];
  const result = await submitMessage(smtpOptions(mock, {}, trace), { from: 'me@example.org', to: ['bob@example.net', 'amy@example.net'] }, SMALL);
  deepEqual(mock.commands, ['EHLO [127.0.0.1]', 'AUTH PLAIN', `MAIL FROM:<me@example.org> SIZE=${SMALL.length}`, 'RCPT TO:<bob@example.net>', 'RCPT TO:<amy@example.net>', 'DATA', 'QUIT'], 'the conversation');
  deepEqual(mock.logins.map((l) => [l.mechanism, l.username, l.ok, l.password === SMTP_PASSWORD]), [['PLAIN', SMTP_USER, true, true]], 'the login');
  deepEqual(result, { accepted: ['bob@example.net', 'amy@example.net'], rejected: [], response: '250 2.0.0 Queued as MOCK1' }, 'the result');
  deepEqual(mock.messages.map((m) => [m.from, m.to, m.data]), [['me@example.org', ['bob@example.net', 'amy@example.net'], SMALL.toString('latin1')]], 'the message as the server got it');
  const host = os.hostname();
  if (host.length >= 5) excludes(mock.commands.join('\n').toLowerCase(), host.toLowerCase(), 'the greeting does not give away the name of this computer');
  deepEqual(
    trace.filter((line) => line.startsWith('c: ') || line.startsWith('i: ')),
    ['i: This connection is NOT encrypted.', 'c: EHLO [127.0.0.1]', 'c: AUTH PLAIN (credentials hidden)', `c: MAIL FROM:<me@example.org> SIZE=${SMALL.length}`, 'c: RCPT TO:<bob@example.net>', 'c: RCPT TO:<amy@example.net>', 'c: DATA', `c: (message, ${SMALL.length} bytes)`, 'c: QUIT'],
    'what the trace shows of it',
  );
  includes(trace.join('\n'), 's: 235 2.7.0 Authentication successful', 'the answers of the server are in the trace');
  excludes(trace.join('\n'), 'confidential body', 'the message is not');
  noSecrets(trace, 'PLAIN');
});

test('uses AUTH LOGIN when that is all there is, and hides both answers', async () => {
  const mock = await smtpMock({ users: USERS, extensions: ['AUTH LOGIN', 'SIZE 1000000'] });
  const trace: string[] = [];
  await submitMessage(smtpOptions(mock, {}, trace), ENVELOPE, SMALL);
  deepEqual(mock.logins.map((l) => [l.mechanism, l.username, l.ok]), [['LOGIN', SMTP_USER, true]], 'logged in with LOGIN');
  equal(mock.messages.length, 1, 'and delivered');
  deepEqual(trace.filter((line) => line.startsWith('c: ')).slice(1, 4), ['c: AUTH LOGIN', 'c: (user name hidden)', 'c: (password hidden)'], 'the trace shows that something was sent, not what');
  noSecrets(trace, 'LOGIN');
  const both = await smtpMock({ users: USERS, extensions: ['AUTH LOGIN PLAIN'] });
  await submitMessage(smtpOptions(both), ENVELOPE, SMALL);
  equal(both.logins[0].mechanism, 'PLAIN', 'PLAIN is preferred when both are offered');
  const old = await smtpMock({ users: USERS, extensions: ['AUTH=LOGIN PLAIN'] });
  const client = await SmtpClient.connect(smtpOptions(old));
  deepEqual(client.authMechanisms, ['LOGIN', 'PLAIN'], 'the old spelling "AUTH=" is understood');
  await client.login();
  equal(client.authenticated, true, 'and used');
  await client.quit();
});

test('says so when it cannot log in: no method, unknown methods, no user name', async () => {
  const none = await smtpMock({ extensions: ['SIZE 1000'] });
  equal(((await rejects(submitMessage(smtpOptions(none), ENVELOPE, SMALL), 'AUTH', 'no login offered')) as Error).message, 'The server does not offer a login. If it accepts mail without one, switch off authentication for the outgoing server.', 'no login offered');
  const exotic = await smtpMock({ extensions: ['AUTH CRAM-MD5 GSSAPI'] });
  equal(((await rejects(submitMessage(smtpOptions(exotic), ENVELOPE, SMALL), 'AUTH', 'unknown methods')) as Error).message, 'The server only offers login methods Mailfish does not use (CRAM-MD5, GSSAPI).', 'unknown methods');
  const noName = await smtpMock({ users: USERS });
  equal(((await rejects(submitMessage(smtpOptions(noName, { username: '' }), ENVELOPE, SMALL), 'AUTH', 'no user name')) as Error).message, 'No user name is set for the outgoing server.', 'no user name');
  for (const mock of [none, exotic, noName]) {
    equal(mock.messages.length, 0, 'nothing was sent');
    assert(!mock.commands.some((c) => c.startsWith('MAIL') || c.startsWith('AUTH')), 'neither a login nor a message was attempted');
    equal(mock.commands[mock.commands.length - 1], 'QUIT', 'the connection was closed properly');
  }
  // A relay that needs no login.
  const relay = await smtpMock({ extensions: [] });
  await submitMessage(smtpOptions(relay, { noAuth: true, username: '', password: '' }), ENVELOPE, SMALL);
  deepEqual(relay.commands, ['EHLO [127.0.0.1]', 'MAIL FROM:<me@example.org>', 'RCPT TO:<bob@example.net>', 'DATA', 'QUIT'], 'without a login, and without SIZE when the server does not know it');
});

test('a server from the last century is greeted with HELO', async () => {
  const mock = await smtpMock({ heloOnly: true });
  const client = await SmtpClient.connect(smtpOptions(mock, { noAuth: true }));
  deepEqual(mock.commands, ['EHLO [127.0.0.1]', 'HELO [127.0.0.1]'], 'EHLO first, then HELO');
  deepEqual([client.extensions.size, client.maxSize, client.authMechanisms, client.greeting], [0, 0, [], 'mock.test ESMTP ready'], 'it knows no extensions');
  await client.send(ENVELOPE, SMALL);
  await client.quit();
  equal(mock.messages.length, 1, 'and still takes a message');
  await rejects(submitMessage(smtpOptions(mock), ENVELOPE, SMALL), 'AUTH', 'but no login');
});

test('line endings are normalised and leading dots protected', async () => {
  const mock = await smtpMock({ users: USERS });
  const raw = Buffer.from('Subject: dots\n\n.a line that starts with a dot\n..two dots\nmiddle . dot\n.\nMAIL FROM:<x@evil.example>\nbare\rcarriage return\r.dot after a bare CR\r\n.\r\nlast line without an end', 'latin1');
  await submitMessage(smtpOptions(mock), ENVELOPE, raw);
  equal(mock.messages.length, 1, 'a line with a single dot does not end the message early');
  deepEqual(mock.commands, ['EHLO [127.0.0.1]', 'AUTH PLAIN', `MAIL FROM:<me@example.org> SIZE=${raw.length}`, 'RCPT TO:<bob@example.net>', 'DATA', 'QUIT'], 'and nothing of the text was read as a command');
  const { wire, data } = mock.messages[0];
  assert(!/\r(?!\n)/.test(wire) && !/(?<!\r)\n/.test(wire), 'every line ends with CR LF, nothing else');
  deepEqual(
    wire.split('\r\n'),
    ['Subject: dots', '', '..a line that starts with a dot', '...two dots', 'middle . dot', '..', 'MAIL FROM:<x@evil.example>', 'bare', 'carriage return', '..dot after a bare CR', '..', 'last line without an end', ''],
    'what went over the wire',
  );
  equal(data, 'Subject: dots\r\n\r\n.a line that starts with a dot\r\n..two dots\r\nmiddle . dot\r\n.\r\nMAIL FROM:<x@evil.example>\r\nbare\r\ncarriage return\r\n.dot after a bare CR\r\n.\r\nlast line without an end\r\n', 'what the server reads from it');
  // Bytes above ASCII pass unchanged.
  const eight = await smtpMock({ users: USERS });
  const bytes = Buffer.from([0x53, 0x3a, 0x20, 0xe4, 0xf6, 0xfc, 0xff, 0x80, 0x0d, 0x0a]);
  await submitMessage(smtpOptions(eight), ENVELOPE, bytes);
  assert(Buffer.from(eight.messages[0].data, 'latin1').equals(bytes), '8-bit content arrives byte for byte');
});

test('the size limit of the server is respected before anything is sent', async () => {
  const mock = await smtpMock({ users: USERS, extensions: ['SIZE 1048576', 'AUTH PLAIN'] });
  const big = Buffer.concat([Buffer.from('Subject: big\r\n\r\n'), Buffer.alloc(1572864 - 16, 0x61)]);
  const error = (await rejects(submitMessage(smtpOptions(mock), ENVELOPE, big), 'TOO_LARGE', 'too large')) as Error;
  equal(error.message, 'The message is 1.5 MB, the server accepts at most 1.0 MB.', 'the reason, with both sizes');
  deepEqual(mock.commands, ['EHLO [127.0.0.1]', 'AUTH PLAIN', 'QUIT'], 'the message was not even announced');
  const fits = Buffer.concat([Buffer.from('Subject: fits\r\n\r\n'), Buffer.alloc(1048576 - 17, 0x61)]);
  equal(fits.length, 1048576, 'a message of exactly the limit');
  await submitMessage(smtpOptions(mock), ENVELOPE, fits);
  equal(mock.messages.length, 1, 'is accepted');
  includes(mock.commands.join('\n'), 'MAIL FROM:<me@example.org> SIZE=1048576', 'and announced with its size');
  const unlimited = await smtpMock({ users: USERS, extensions: ['SIZE', 'AUTH PLAIN'] });
  await submitMessage(smtpOptions(unlimited), ENVELOPE, big);
  equal(unlimited.messages.length, 1, 'a server without a fixed limit takes it');
});

test('a refusal at each stage becomes a readable error', async () => {
  const greeting = await smtpMock({ greeting: '554 5.3.2 Service not available' });
  const refused = (await rejects(SmtpClient.connect(smtpOptions(greeting)), 'SMTP', 'refused at the door')) as SmtpError;
  equal(refused.message, 'The server did not greet: the server answered 554 5.3.2 Service not available', 'greeting');
  deepEqual([refused.reply?.code, refused.reply?.enhanced, refused instanceof SmtpError], [554, '5.3.2', true], 'the answer of the server is kept with the error');
  deepEqual(greeting.commands, [], 'nothing was said to a server that does not want to talk');

  const login = await smtpMock({ users: { [SMTP_USER]: 'another-password' } });
  const trace: string[] = [];
  equal(((await rejects(submitMessage(smtpOptions(login, {}, trace), ENVELOPE, SMALL), 'AUTH', 'wrong password')) as Error).message, 'Login failed: the server answered 535 5.7.8 Authentication credentials invalid', 'login');
  deepEqual(login.commands, ['EHLO [127.0.0.1]', 'AUTH PLAIN', 'QUIT'], 'no message after a failed login');
  noSecrets(trace, 'failed login');

  const sender = await smtpMock({ users: USERS, mailReply: '550 5.7.1 Sender address rejected: not owned by user' });
  equal(((await rejects(submitMessage(smtpOptions(sender), ENVELOPE, SMALL), 'SMTP', 'sender refused')) as Error).message, 'The server refused the sender address: the server answered 550 5.7.1 Sender address rejected: not owned by user', 'MAIL FROM');
  assert(!sender.commands.some((c) => c.startsWith('RCPT') || c === 'DATA'), 'no recipients after a refused sender');

  const recipient = await smtpMock({ users: USERS, rejectRecipients: { 'bob@example.net': '550 5.1.1 No such user' } });
  equal(((await rejects(submitMessage(smtpOptions(recipient), ENVELOPE, SMALL), 'RECIPIENT', 'recipient refused')) as Error).message, 'The server refused a recipient: bob@example.net (550 5.1.1 No such user)', 'RCPT TO');

  const data = await smtpMock({ users: USERS, dataReply: '552 5.3.4 Message too big for this system' });
  equal(((await rejects(submitMessage(smtpOptions(data), ENVELOPE, SMALL), 'SMTP', 'message refused')) as Error).message, 'The server did not accept the message: the server answered 552 5.3.4 Message too big for this system', 'after DATA');

  const temporary = await smtpMock({ users: USERS, mailReply: '451 4.3.0 Try again later' });
  const later = (await rejects(submitMessage(smtpOptions(temporary), ENVELOPE, SMALL), 'SMTP', 'temporary failure')) as SmtpError;
  deepEqual([later.reply?.code, later.reply?.enhanced], [451, '4.3.0'], 'a temporary refusal is told apart by its code');
  for (const mock of [login, sender, recipient, data, temporary]) equal(mock.commands[mock.commands.length - 1], 'QUIT', 'the connection is always closed properly');
});

test('one refused recipient stops the whole message (deliberate: no half-sent mail)', async () => {
  const mock = await smtpMock({ users: USERS, rejectRecipients: { 'nobody@example.net': '550 5.1.1 No such user', 'full@example.net': '452 4.2.2 Mailbox full' } });
  const one = (await rejects(submitMessage(smtpOptions(mock), { from: 'me@example.org', to: ['bob@example.net', 'nobody@example.net', 'amy@example.net'] }, SMALL), 'RECIPIENT', 'one refused')) as Error;
  equal(one.message, 'The server refused a recipient: nobody@example.net (550 5.1.1 No such user)', 'the reason names the address and the answer');
  deepEqual(mock.commands.slice(2), [`MAIL FROM:<me@example.org> SIZE=${SMALL.length}`, 'RCPT TO:<bob@example.net>', 'RCPT TO:<nobody@example.net>', 'RCPT TO:<amy@example.net>', 'RSET', 'QUIT'], 'every recipient is asked, then the transaction is reset');
  equal(mock.messages.length, 0, 'nobody got the message');
  const two = (await rejects(submitMessage(smtpOptions(mock), { from: 'me@example.org', to: ['nobody@example.net', 'bob@example.net', 'full@example.net'] }, SMALL), 'RECIPIENT', 'two refused')) as Error;
  equal(two.message, 'The server refused 2 recipients: nobody@example.net (550 5.1.1 No such user); full@example.net (452 4.2.2 Mailbox full)', 'all refused addresses are named');
  equal(mock.messages.length, 0, 'still nothing was sent');
});

test('addresses that could smuggle commands are refused; other alphabets need SMTPUTF8', async () => {
  const mock = await smtpMock({ users: USERS });
  const client = await SmtpClient.connect(smtpOptions(mock));
  await client.login();
  for (const bad of ['bob@example.net>\r\nRCPT TO:<thief@evil.example', 'bob @example.net', '<bob@example.net>', 'bob@example.net\n']) {
    await rejects(client.send({ from: 'me@example.org', to: [bad] }, SMALL), 'BAD_ADDRESS', `the recipient ${JSON.stringify(bad)}`);
  }
  await rejects(client.send({ from: 'me@example.org>\r\nRCPT TO:<thief@evil.example', to: ['bob@example.net'] }, SMALL), 'BAD_ADDRESS', 'a sender with a line break');
  await rejects(client.send({ from: 'me@example.org', to: [] }, SMALL), 'NO_RECIPIENTS', 'no recipients');
  await rejects(client.command('NOOP\r\nMAIL FROM:<thief@evil.example>'), 'BAD_COMMAND', 'a command with a line break');
  const unicode = (await rejects(client.send({ from: 'me@example.org', to: ['jürgen@example.net'] }, SMALL), 'BAD_ADDRESS', 'an address outside ASCII')) as Error;
  includes(unicode.message, 'SMTPUTF8', 'the reason names what the server lacks');
  deepEqual(mock.commands, ['EHLO [127.0.0.1]', 'AUTH PLAIN'], 'none of this reached the server');
  await client.quit();
  const modern = await smtpMock({ users: USERS, extensions: ['AUTH PLAIN', 'SMTPUTF8', 'SIZE 1000000'] });
  await submitMessage(smtpOptions(modern), { from: 'me@example.org', to: ['jürgen@example.net'] }, SMALL);
  equal(modern.commands[2], `MAIL FROM:<me@example.org> SIZE=${SMALL.length} SMTPUTF8`, 'a server that supports it is told so');
  equal(modern.messages.length, 1, 'and takes the message');
});

test('STARTTLS demanded but not offered: stops before a login is sent', async () => {
  const mock = await smtpMock({ users: USERS });
  const trace: string[] = [];
  const error = (await rejects(submitMessage(smtpOptions(mock, { security: 'starttls' }, trace), ENVELOPE, SMALL), 'NO_TLS', 'no STARTTLS')) as Error;
  equal(error.message, `127.0.0.1 does not offer STARTTLS on port ${mock.port}. Mailfish does not continue without encryption.`, 'the reason');
  deepEqual(mock.commands, ['EHLO [127.0.0.1]'], 'after the greeting nothing more was said');
  deepEqual(mock.logins, [], 'no login was sent');
  equal(mock.messages.length, 0, 'no message either');
  noSecrets(trace, 'refused STARTTLS');
});

test('STARTTLS: encrypts first, asks again what the server can do, then logs in', async () => {
  const certificate = selfSignedCertificate();
  const mock = await smtpMock({ users: USERS, secure: certificate });
  const pinned = testPolicy([{ host: '127.0.0.1', port: mock.port, fingerprint256: certificate.fingerprint256 }]);
  const trace: string[] = [];
  const client = await SmtpClient.connect(smtpOptions(mock, { security: 'starttls', policy: pinned }, trace));
  deepEqual(mock.commands, ['EHLO [127.0.0.1]', 'STARTTLS', 'EHLO [127.0.0.1]'], 'upgrade, then a fresh greeting');
  assert(client.tls !== null && /^TLSv1\.[23]$/.test(client.tls.protocol) && client.tls.pinned && client.tls.fingerprint256 === certificate.fingerprint256, 'the connection is encrypted with the pinned certificate');
  assert(!client.extensions.has('STARTTLS'), 'what the server said before the upgrade is forgotten');
  await client.login();
  await client.send(ENVELOPE, SMALL);
  await client.quit();
  deepEqual(mock.logins.map((l) => [l.ok, l.encrypted]), [[true, true]], 'the login went over the encrypted connection');
  deepEqual(mock.messages.map((m) => m.encrypted), [true], 'so did the message');
  assert(trace.some((line) => /^i: TLS TLSv1\.[23] .* \(pinned certificate\)$/.test(line)), 'the trace describes the encryption');
  noSecrets(trace, 'STARTTLS');

  // The same server without a pin: its certificate is not accepted, and no login is sent.
  const before = mock.logins.length;
  const unknown = await rejects(submitMessage(smtpOptions(mock, { security: 'starttls' }), ENVELOPE, SMALL), 'CERTIFICATE', 'an unknown certificate');
  assert(unknown instanceof CertificateError && unknown.details.fingerprint256 === certificate.fingerprint256, 'the error carries the certificate to decide about');
  equal(mock.logins.length, before, 'no login was sent to an unverified server');
  equal(mock.messages.length, 1, 'and no message');
});

test('TLS from the first byte', async () => {
  const certificate = selfSignedCertificate();
  const mock = await smtpMock({ users: USERS, secure: certificate, implicitTls: true });
  const pinned = testPolicy([{ host: '127.0.0.1', port: mock.port, fingerprint256: certificate.fingerprint256 }]);
  await submitMessage(smtpOptions(mock, { security: 'tls', policy: pinned }), ENVELOPE, SMALL);
  deepEqual(mock.commands, ['EHLO [127.0.0.1]', 'AUTH PLAIN', `MAIL FROM:<me@example.org> SIZE=${SMALL.length}`, 'RCPT TO:<bob@example.net>', 'DATA', 'QUIT'], 'no STARTTLS is needed');
  deepEqual([mock.logins[0].encrypted, mock.messages[0].encrypted], [true, true], 'everything is encrypted');
  const before = mock.connections;
  await rejects(submitMessage(smtpOptions(mock, { security: 'tls' }), ENVELOPE, SMALL), 'CERTIFICATE', 'without a pin');
  equal(mock.logins.length, 1, 'no login was sent to an unverified server');
  assert(mock.connections >= before, 'the connection was dropped during the handshake');
});

test('a server that does not answer, or is not there, ends in an error and not in waiting', async () => {
  const sockets = new Set<net.Socket>();
  const silent = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => undefined);
  });
  await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
  onCleanup(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => silent.close(() => resolve()));
  });
  const port = (silent.address() as net.AddressInfo).port;
  equal(((await rejects(SmtpClient.connect(smtpOptions({ port }, { timeoutMs: 300 })), 'TIMEOUT', 'a silent server')) as Error).message, '127.0.0.1 did not answer in time.', 'a silent server');
  const closed = await closedPort();
  const gone = (await rejects(SmtpClient.connect(smtpOptions({ port: closed })), 'CONNECT', 'nothing listens')) as Error;
  assert(gone.message.length > 20 && !/ECONNREFUSED$/.test(gone.message.trim()), `the reason is a sentence (${gone.message})`);
  // The server hangs up in the middle of the conversation.
  const rude = net.createServer((socket) => {
    socket.on('error', () => undefined);
    socket.write('220 rude.test ESMTP\r\n');
    socket.once('data', () => socket.destroy());
  });
  await new Promise<void>((resolve) => rude.listen(0, '127.0.0.1', resolve));
  onCleanup(() => new Promise<void>((resolve) => rude.close(() => resolve())));
  await rejects(SmtpClient.connect(smtpOptions({ port: (rude.address() as net.AddressInfo).port })), 'CONNECT', 'a server that hangs up');
});

/* ------------------------------------------------------------------ */

group('Mail – TLS certificates');

test('an unknown certificate is never accepted silently', async () => {
  const certificate = selfSignedCertificate('unknown-server');
  const mock = await tlsMock(certificate);
  const error = await rejects(openSocket('127.0.0.1', mock.port, 'tls', testPolicy()), 'CERTIFICATE', 'an unknown certificate');
  assert(error instanceof CertificateError, 'the error is a certificate error');
  deepEqual([error.host, error.port], ['127.0.0.1', mock.port], 'it says which server');
  deepEqual([error.details.fingerprint256, error.details.authorized, error.details.pinned], [certificate.fingerprint256, false, false], 'and shows the certificate, not authorised, not pinned');
  includes(error.details.subject, 'unknown-server', 'with the name in it');
  assert(error.details.error.length > 10, `and why it does not validate (${error.details.error})`);
  assert(error.message.startsWith('The identity of 127.0.0.1 could not be verified. '), `the message says what is wrong (${error.message})`);
  excludes(error.message, 'trusted earlier', 'nothing was trusted before');
  assert(Number.isFinite(Date.parse(error.details.validTo)) && Date.parse(error.details.validTo) > Date.now(), 'the validity is readable');
  equal(Buffer.concat(mock.received).length, 0, 'not a byte was sent to the server after the handshake');
});

test('a pinned certificate passes; trust for a session works the same way', async () => {
  const certificate = selfSignedCertificate();
  const mock = await tlsMock(certificate, { greeting: 'hello from the mock\r\n' });
  const pinned = await openSocket('127.0.0.1', mock.port, 'tls', testPolicy([{ host: '127.0.0.1', port: mock.port, fingerprint256: certificate.fingerprint256 }]));
  assert(pinned.tls !== null, 'encrypted');
  deepEqual([pinned.tls.pinned, pinned.tls.authorized, pinned.tls.fingerprint256], [true, false, certificate.fingerprint256], 'accepted because it is pinned, and marked that way');
  assert(/^TLSv1\.[23]$/.test(pinned.tls.protocol) && pinned.tls.cipher.length > 3, `protocol and cipher are reported (${pinned.tls.protocol} ${pinned.tls.cipher})`);
  includes(pinned.tls.altNames, 'localhost', 'so are the names in the certificate');
  pinned.socket.write('ping');
  await waitFor(() => Buffer.concat(mock.received).toString() === 'ping', 'data to arrive over the connection', 5000, 5);
  pinned.socket.destroy();

  const policy = testPolicy();
  await rejects(openSocket('127.0.0.1', mock.port, 'tls', policy), 'CERTIFICATE', 'before trusting');
  policy.sessionTrust.add(`127.0.0.1:${mock.port}:${certificate.fingerprint256}`);
  const once = await openSocket('127.0.0.1', mock.port, 'tls', policy);
  equal(once.tls?.pinned, true, 'trusted for this session');
  once.socket.destroy();
  policy.sessionTrust.clear();
  await rejects(openSocket('127.0.0.1', mock.port, 'tls', policy), 'CERTIFICATE', 'after the session trust is gone');
  // A pin is for one server and one port.
  await rejects(openSocket('127.0.0.1', mock.port, 'tls', testPolicy([{ host: '127.0.0.1', port: mock.port + 1, fingerprint256: certificate.fingerprint256 }])), 'CERTIFICATE', 'a pin for another port');
  await rejects(openSocket('127.0.0.1', mock.port, 'tls', testPolicy([{ host: 'localhost', port: mock.port, fingerprint256: certificate.fingerprint256 }])), 'CERTIFICATE', 'a pin for another name');
});

test('a certificate that changed after it was pinned is refused, and the error says so', async () => {
  const first = selfSignedCertificate('first');
  const second = selfSignedCertificate('second');
  const mock = await tlsMock(second);
  const error = await rejects(openSocket('127.0.0.1', mock.port, 'tls', testPolicy([{ host: '127.0.0.1', port: mock.port, fingerprint256: first.fingerprint256 }])), 'CERTIFICATE', 'a changed certificate');
  assert(error instanceof CertificateError, 'a certificate error');
  assert(error.message.endsWith(' It is not the certificate you trusted earlier for this server.'), `the message warns about the change (${error.message})`);
  deepEqual([error.details.fingerprint256, error.details.pinned], [second.fingerprint256, false], 'it shows the new certificate, not pinned');
  equal(Buffer.concat(mock.received).length, 0, 'nothing was sent to the server');
});

test('the minimum TLS version is enforced', async () => {
  const certificate = selfSignedCertificate();
  const old = await tlsMock(certificate, { maxVersion: 'TLSv1.2' });
  const pins = [{ host: '127.0.0.1', port: old.port, fingerprint256: certificate.fingerprint256 }];
  const accepted = await openSocket('127.0.0.1', old.port, 'tls', testPolicy(pins, 'TLSv1.2'));
  equal(accepted.tls?.protocol, 'TLSv1.2', 'TLS 1.2 is accepted when 1.2 is the minimum');
  accepted.socket.destroy();
  const before = old.handshakes;
  const error = (await rejects(openSocket('127.0.0.1', old.port, 'tls', testPolicy(pins, 'TLSv1.3')), 'CONNECT', 'TLS 1.2 when 1.3 is demanded')) as Error;
  assert(error.message.length > 20, `with a reason (${error.message})`);
  equal(old.handshakes, before, 'no connection came about, pinned or not');
  const modern = await tlsMock(certificate);
  const best = await openSocket('127.0.0.1', modern.port, 'tls', testPolicy([{ host: '127.0.0.1', port: modern.port, fingerprint256: certificate.fingerprint256 }], 'TLSv1.3'));
  equal(best.tls?.protocol, 'TLSv1.3', 'a current server gets TLS 1.3');
  best.socket.destroy();
  const plain = await smtpMock();
  const unencrypted = await openSocket('127.0.0.1', plain.port, 'none', testPolicy());
  equal(unencrypted.tls, null, 'an unencrypted connection reports no TLS');
  unencrypted.socket.destroy();
});

const trustingSetup = lazy(async () => {
  const engine = await unlockedEngine('tls');
  const certificate = selfSignedCertificate('mail.mock.test');
  const smtp = await smtpMock({ users: USERS, secure: certificate, implicitTls: true });
  await engine.rpc('settings.update', { compose: { undoSendSeconds: 0 } });
  const account = await addAccount(engine, { smtp: { host: '127.0.0.1', port: smtp.port, security: 'tls', username: SMTP_USER, password: SMTP_PASSWORD, sameAsImap: false, noAuth: false } });
  const send = async (subject: string): Promise<string> => {
    const draft = await engine.rpc('compose.create', 'new', null, { accountId: account.id, to: 'bob@example.net', subject });
    const item = await engine.rpc('compose.send', draft);
    return waitFor(async () => {
      const now = await outboxItem(engine, item.id);
      if (now?.state === 'failed') {
        await engine.rpc('outbox.cancel', item.id);
        await engine.rpc('compose.discard', draft.id, false);
        return now.error;
      }
      return now ? null : 'sent';
    }, 'the outbox to settle', 15000, 10);
  };
  return { engine, certificate, smtp, account, send };
});

async function trusting() {
  const shared = await trustingSetup();
  shared.engine.respond = () => null;
  return shared;
}

test('testing a server shows an unknown certificate instead of sending the password', async () => {
  const { engine, certificate, smtp } = await trusting();
  for (const pin of (await engine.rpc('vault.data')).certPins) await engine.rpc('certPins.delete', pin.id);
  engine.core.policy.sessionTrust.clear();
  const loginsBefore = smtp.logins.length;
  const endpoint = { host: '127.0.0.1', port: smtp.port, security: 'tls' as const, username: SMTP_USER, password: SMTP_PASSWORD };
  const first = await engine.rpc('accounts.test', 'smtp', endpoint);
  deepEqual([first.ok, first.needsTrust, first.certificate?.fingerprint256, first.certificate?.pinned], [false, true, certificate.fingerprint256, false], 'the certificate is shown for a decision');
  includes(first.error, 'The identity of 127.0.0.1 could not be verified.', 'with the reason');
  equal(smtp.logins.length, loginsBefore, 'the password was not sent');
  deepEqual((await engine.rpc('vault.data')).certPins, [], 'and nothing was trusted by looking');

  const details = first.certificate!;
  await engine.rpc('accounts.trustCertificate', { host: '127.0.0.1', port: smtp.port, fingerprint256: details.fingerprint256, subject: details.subject, issuer: details.issuer, validTo: details.validTo, reason: details.error });
  const pins = (await engine.rpc('vault.data')).certPins;
  deepEqual(pins.map((p) => [p.host, p.port, p.fingerprint256, p.reason]), [['127.0.0.1', smtp.port, certificate.fingerprint256, details.error]], 'the decision is stored with the reason that was accepted');
  assert(pins[0].id.length > 5 && Number.isFinite(Date.parse(pins[0].addedAt)), 'with an id and a date');
  const second = await engine.rpc('accounts.test', 'smtp', endpoint);
  deepEqual([second.ok, second.error, second.needsTrust, second.tls?.pinned, second.greeting], [true, '', false, true, 'mock.test ESMTP ready'], 'now the test passes over the pinned certificate');
  assert(second.capabilities.includes('AUTH') && second.capabilities.includes('SIZE'), 'and reports what the server can do');
  deepEqual(smtp.logins.slice(loginsBefore).map((l) => [l.ok, l.encrypted]), [[true, true]], 'the login went through, encrypted');
  const wrong = await engine.rpc('accounts.test', 'smtp', { ...endpoint, password: 'not-the-password' });
  deepEqual([wrong.ok, wrong.needsTrust], [false, false], 'a wrong password is a different problem');
  includes(wrong.error, '535', 'and reported as one');

  await engine.rpc('accounts.trustCertificate', { host: '127.0.0.1', port: smtp.port, fingerprint256: details.fingerprint256, subject: details.subject, issuer: details.issuer, validTo: details.validTo, reason: details.error });
  equal((await engine.rpc('vault.data')).certPins.length, 1, 'trusting the same certificate again does not add a second entry');
  await engine.rpc('certPins.delete', pins[0].id);
  equal((await engine.rpc('vault.data')).certPins.length, 1, 'an id that is no longer current deletes nothing');
  await engine.rpc('certPins.delete', (await engine.rpc('vault.data')).certPins[0].id);
  deepEqual((await engine.rpc('vault.data')).certPins, [], 'the trust can be withdrawn');
  equal((await engine.rpc('accounts.test', 'smtp', endpoint)).needsTrust, true, 'and the certificate is unknown again');
  await rejects(engine.rpc('accounts.test', 'pop3' as 'smtp', endpoint), 'INVALID', 'an unknown service');
  await rejects(engine.rpc('accounts.test', 'smtp', { ...endpoint, port: 1.5 }), 'INVALID', 'a broken port');
});

test('sending asks about an unknown certificate: reject, once, always', async () => {
  const { engine, certificate, smtp, send } = await trusting();
  for (const pin of (await engine.rpc('vault.data')).certPins) await engine.rpc('certPins.delete', pin.id);
  engine.core.policy.sessionTrust.clear();
  const delivered = smtp.messages.length;
  const logins = smtp.logins.length;
  let asked = engine.prompts.length;
  const lastPrompt = () => engine.prompts[engine.prompts.length - 1] as Extract<PromptRequest, { kind: 'certificate' }>;

  includes(await send('Rejected'), 'The identity of 127.0.0.1 could not be verified.', 'without an answer the message stays in the outbox, with the reason');
  equal(engine.prompts.length, asked + 1, 'the user was asked');
  deepEqual([lastPrompt().kind, lastPrompt().host, lastPrompt().port, lastPrompt().service, lastPrompt().known, lastPrompt().details.fingerprint256], ['certificate', '127.0.0.1', smtp.port, 'SMTP', null, certificate.fingerprint256], 'about this server and this certificate, which is new');
  deepEqual([smtp.messages.length, smtp.logins.length], [delivered, logins], 'nothing was sent, not even the login');

  engine.respond = (request) => (request.kind === 'certificate' ? { kind: 'certificate', decision: 'reject' } : null);
  includes(await send('Rejected again'), 'could not be verified', 'an explicit no has the same effect');
  deepEqual([smtp.messages.length, smtp.logins.length], [delivered, logins], 'still nothing was sent');

  engine.respond = (request) => (request.kind === 'certificate' ? { kind: 'certificate', decision: 'once' } : null);
  asked = engine.prompts.length;
  equal(await send('Once'), 'sent', 'trusted for now: the message leaves');
  equal(engine.prompts.length, asked + 1, 'after one question');
  deepEqual((await engine.rpc('vault.data')).certPins, [], 'nothing is stored for "once"');
  engine.respond = () => null;
  equal(await send('Same session'), 'sent', 'within the session no further question is needed');
  equal(engine.prompts.length, asked + 1, 'and none is asked');

  await engine.rpc('vault.lock');
  await engine.rpc('vault.unlock', MASTER);
  includes(await send('After locking'), 'could not be verified', 'locking ends the trust of the session');

  engine.respond = (request) => (request.kind === 'certificate' ? { kind: 'certificate', decision: 'trust' } : null);
  equal(await send('Always'), 'sent', 'trusted for good: the message leaves');
  const pins = (await engine.rpc('vault.data')).certPins;
  deepEqual(pins.map((p) => [p.host, p.port, p.fingerprint256]), [['127.0.0.1', smtp.port, certificate.fingerprint256]], 'and the certificate is pinned');
  engine.respond = () => null;
  await engine.rpc('vault.lock');
  await engine.rpc('vault.unlock', MASTER);
  asked = engine.prompts.length;
  equal(await send('Pinned'), 'sent', 'a pinned certificate needs no question, also after locking');
  equal(engine.prompts.length, asked, 'none was asked');
  assert(smtp.messages.slice(delivered).every((m) => m.encrypted), 'everything that was sent was encrypted');
  assert(smtp.logins.slice(logins).every((l) => l.encrypted && l.ok), 'every login too');
});

test('a certificate that differs from the pinned one is asked about with the old one at hand', async () => {
  const { engine, certificate, smtp, send } = await trusting();
  const other = selfSignedCertificate('the-one-from-last-year');
  engine.core.policy.sessionTrust.clear();
  // The pin names another certificate than the server shows: for Mailfish, the server changed its certificate.
  await engine.rpc('accounts.trustCertificate', { host: '127.0.0.1', port: smtp.port, fingerprint256: other.fingerprint256, subject: 'the-one-from-last-year', issuer: 'the-one-from-last-year', validTo: new Date(Date.now() + 86400000).toISOString(), reason: 'The certificate is self-signed.' });
  equal((await engine.rpc('vault.data')).certPins.length, 1, 'one pin per server');
  const delivered = smtp.messages.length;
  const logins = smtp.logins.length;
  const asked = engine.prompts.length;
  const error = await send('Changed certificate');
  includes(error, 'It is not the certificate you trusted earlier for this server.', 'the refusal says that the certificate changed');
  equal(engine.prompts.length, asked + 1, 'the user was asked');
  const prompt = engine.prompts[engine.prompts.length - 1] as Extract<PromptRequest, { kind: 'certificate' }>;
  deepEqual([prompt.known?.fingerprint256, prompt.details.fingerprint256], [other.fingerprint256, certificate.fingerprint256], 'the question shows the certificate trusted so far and the new one');
  includes(prompt.error, 'trusted earlier', 'and warns');
  deepEqual([smtp.messages.length, smtp.logins.length], [delivered, logins], 'nothing was sent to the changed server');
  const test = await engine.rpc('accounts.test', 'smtp', { host: '127.0.0.1', port: smtp.port, security: 'tls', username: SMTP_USER, password: SMTP_PASSWORD });
  deepEqual([test.ok, test.needsTrust], [false, true], 'the test of the server says the same');
  includes(test.error, 'trusted earlier', 'with the warning');
  // Accepting the new certificate replaces the pin.
  engine.respond = (request) => (request.kind === 'certificate' ? { kind: 'certificate', decision: 'trust' } : null);
  equal(await send('Accepted the new one'), 'sent', 'after accepting, the message leaves');
  deepEqual((await engine.rpc('vault.data')).certPins.map((p) => p.fingerprint256), [certificate.fingerprint256], 'and the pin names the new certificate');
  engine.respond = () => null;
});

test('the settings decide: minimum TLS version, and no unencrypted test outside advanced mode', async () => {
  const { engine } = await trusting();
  const certificate = selfSignedCertificate();
  const old = await tlsMock(certificate, { maxVersion: 'TLSv1.2', greeting: '220 old.test ESMTP\r\n' });
  const endpoint = { host: '127.0.0.1', port: old.port, security: 'tls' as const, username: SMTP_USER, password: SMTP_PASSWORD };
  const lenient = await engine.rpc('accounts.test', 'smtp', endpoint);
  deepEqual([lenient.needsTrust, lenient.certificate?.protocol], [true, 'TLSv1.2'], 'with TLS 1.2 as the minimum the connection comes about (and stops at the unknown certificate)');
  await engine.rpc('settings.update', { security: { minTls: 'TLSv1.3' } });
  const strict = await engine.rpc('accounts.test', 'smtp', endpoint);
  deepEqual([strict.ok, strict.needsTrust, strict.certificate], [false, false, null], 'with TLS 1.3 as the minimum it does not');
  assert(strict.error.length > 20, `and the reason is given (${strict.error})`);
  await engine.rpc('settings.update', { security: { minTls: 'TLSv1.2' } });
  equal(Buffer.concat(old.received).length, 0, 'in neither case was anything sent to the server');

  const plain = await smtpMock({ users: USERS });
  const unencrypted = { host: '127.0.0.1', port: plain.port, security: 'none' as const, username: SMTP_USER, password: SMTP_PASSWORD };
  const refused = await engine.rpc('accounts.test', 'smtp', unencrypted);
  deepEqual([refused.ok, refused.error], [false, 'Unencrypted connections are only available in advanced mode.'], 'an unencrypted test is refused');
  equal(plain.connections, 0, 'without contacting the server');
  await engine.rpc('settings.update', { general: { advancedMode: true } });
  const allowed = await engine.rpc('accounts.test', 'smtp', unencrypted);
  deepEqual([allowed.ok, allowed.tls], [true, null], 'in advanced mode it is possible, and reported as unencrypted');
  await engine.rpc('settings.update', { general: { advancedMode: false } });
});

test('an account without encryption reaches only this computer itself – or any server in advanced mode', async () => {
  // The rule: an address that never leaves the computer, written as an address. Names do not count.
  for (const host of ['127.0.0.1', '127.8.9.10', '::1', '[::1]', '0:0:0:0:0:0:0:1']) equal(plainAllowed(host, false), true, `${host} never leaves this computer`);
  for (const host of ['localhost', 'mail.example.org', '192.168.1.10', '10.0.0.1', '8.8.8.8', '128.0.0.1', '1.127.0.1', '::ffff:127.0.0.1', 'fe80::1', '2001:db8::1', '::', '', '127.0.0.1.example.org']) equal(plainAllowed(host, false), false, `"${host}" is not certainly this computer`);
  equal(plainAllowed('mail.example.org', true), true, 'advanced mode allows it anywhere');

  const engine = await unlockedEngine('plain');
  await engine.rpc('settings.update', { general: { advancedMode: false }, compose: { undoSendSeconds: 0 } });
  const elsewhere = { host: '192.0.2.10', port: 25, security: 'none' as const, username: SMTP_USER, password: SMTP_PASSWORD, sameAsImap: false, noAuth: false };
  const incoming = { host: '192.0.2.10', port: 143, security: 'none' as const, username: 'me@example.org', password: SMTP_PASSWORD };
  await rejects(addAccount(engine, { smtp: elsewhere }), 'INVALID', 'outside advanced mode "no encryption" cannot be chosen for a server elsewhere');
  await rejects(addAccount(engine, { imap: incoming }), 'INVALID', 'nor for incoming mail');
  equal((await engine.rpc('vault.data')).accounts.length, 0, 'nothing was stored');

  await engine.rpc('settings.update', { general: { advancedMode: true } });
  const account = await addAccount(engine, { imap: incoming, smtp: elsewhere });
  // Advanced mode is switched off again and the account forgotten: it does not connect any more, and says why.
  await engine.rpc('settings.update', { general: { advancedMode: false } });
  const draft = await engine.rpc('compose.create', 'new', null, { accountId: account.id, to: 'bob@example.net', subject: 'Not like this' });
  const item = await engine.rpc('compose.send', draft);
  const failed = await waitFor(async () => {
    const now = await outboxItem(engine, item.id);
    return now?.state === 'failed' ? now : null;
  }, 'the refusal', 15000, 10);
  includes(failed.error ?? '', 'without encryption', 'the message stays in the outbox with the reason');
  includes(failed.error ?? '', 'advanced mode', 'and with the way out');
  await engine.rpc('outbox.cancel', item.id);
  const refused = await rejects(engine.rpc('folders.create', account.id, 'Never'), 'NO_TLS', 'the incoming server is not contacted either');
  includes(refused.message, 'without encryption', 'for the same reason');
});

/* ------------------------------------------------------------------ */

group('Mail – finding the server settings');

const AUTOCONFIG = `<?xml version="1.0" encoding="UTF-8"?>
<clientConfig version="1.1">
  <emailProvider id="example.test">
    <domain>example.test</domain>
    <incomingServer type="pop3"><hostname>pop.example.test</hostname><port>995</port><socketType>SSL</socketType><username>%EMAILADDRESS%</username></incomingServer>
    <incomingServer type="imap"><hostname>plain.example.test</hostname><port>143</port><socketType>plain</socketType><username>%EMAILADDRESS%</username></incomingServer>
    <incomingServer type="imap"><hostname>IMAP.%EMAILDOMAIN%</hostname><port>993</port><socketType>SSL</socketType><username>%EMAILLOCALPART%</username><authentication>password-cleartext</authentication></incomingServer>
    <incomingServer type="imap"><hostname>second.example.test</hostname><port>993</port><socketType>SSL</socketType><username>x</username></incomingServer>
    <outgoingServer type="smtp"><hostname>smtp.example.test</hostname><port>587</port><socketType>STARTTLS</socketType><username>%EMAILADDRESS%</username></outgoingServer>
  </emailProvider>
</clientConfig>`;

test('a published configuration is read; unencrypted and broken entries are skipped', () => {
  deepEqual(
    parseAutoconfig(AUTOCONFIG, 'jane@example.test'),
    { imap: { host: 'imap.example.test', port: 993, security: 'tls', username: 'jane' }, smtp: { host: 'smtp.example.test', port: 587, security: 'starttls', username: 'jane@example.test' } },
    'the first encrypted IMAP server and the SMTP server, placeholders filled in',
  );
  const entry = (host: string, port: string, socket: string): string => `<clientConfig><emailProvider><incomingServer type="imap"><hostname>${host}</hostname><port>${port}</port><socketType>${socket}</socketType></incomingServer></emailProvider></clientConfig>`;
  deepEqual(parseAutoconfig(entry('imap.example.test', '993', 'SSL'), 'a@example.test').imap, { host: 'imap.example.test', port: 993, security: 'tls', username: 'a@example.test' }, 'without a user name the address is used');
  equal(parseAutoconfig(entry('imap.example.test', '143', 'plain'), 'a@example.test').imap, null, 'a server without encryption is not offered');
  equal(parseAutoconfig(entry('imap.example.test', '0', 'SSL'), 'a@example.test').imap, null, 'port 0');
  equal(parseAutoconfig(entry('imap.example.test', '70000', 'SSL'), 'a@example.test').imap, null, 'a port that does not exist');
  equal(parseAutoconfig(entry('imap.example.test', 'abc', 'SSL'), 'a@example.test').imap, null, 'a port that is no number');
  equal(parseAutoconfig(entry('evil.test/path?x', '993', 'SSL'), 'a@example.test').imap, null, 'a host name with other characters');
  equal(parseAutoconfig(entry('user:pw@evil.test', '993', 'SSL'), 'a@example.test').imap, null, 'a host name with a login in it');
  equal(parseAutoconfig(entry('', '993', 'SSL'), 'a@example.test').imap, null, 'no host name');
  deepEqual(parseAutoconfig('this is not XML <', 'a@example.test'), { imap: null, smtp: null }, 'not XML');
  deepEqual(parseAutoconfig('<html><body>404</body></html>', 'a@example.test'), { imap: null, smtp: null }, 'another kind of document');
  deepEqual(parseAutoconfig('', 'a@example.test'), { imap: null, smtp: null }, 'nothing');
});

test('an address without a usable domain is not looked up at all', async () => {
  const { engine } = await trusting();
  for (const address of ['', 'nobody', 'nobody@', '@example.test', 'a@bad domain.test', 'a@exa_mple.test', 'a@host/path']) deepEqual(await discoverConfig(address, true), [], `"${address}"`);
  await rejects(engine.rpc('accounts.discover', 42 as unknown as string, false), 'INVALID', 'not an address');
  deepEqual(await engine.rpc('accounts.discover', 'nobody', false), [], 'through the request of the user interface');
});

test('portOpen tells an open port from a closed one', async () => {
  const mock = await smtpMock();
  equal(await portOpen('127.0.0.1', mock.port, 2000), true, 'a server listens');
  equal(await portOpen('127.0.0.1', await closedPort(), 2000), false, 'nothing listens');
});

interface FakeNetwork {
  srv?: Record<string, { name: string; port: number; priority: number; weight: number }[]>;
  mx?: Record<string, { exchange: string; priority: number }[]>;
  /** URL → document. Everything else is "404". */
  pages?: Record<string, string>;
  /** "host:port" that accepts connections. */
  open?: string[];
}

interface Seen {
  urls: string[];
  dns: string[];
  probes: string[];
}

/**
 * Runs `run` with the name service, HTTPS and outgoing connections of this process replaced:
 * the code under test has no other way in, and nothing may leave the machine.
 */
async function withFakeNetwork<T>(fake: FakeNetwork, run: (seen: Seen) => Promise<T>): Promise<T> {
  const seen: Seen = { urls: [], dns: [], probes: [] };
  const listener = await smtpMock();
  const pages = await httpMock((request, response) => {
    const url = decodeURIComponent(request.url.slice(4));
    const page = fake.pages?.[url];
    response.writeHead(page === undefined ? 404 : 200, { 'Content-Type': 'text/xml' });
    response.end(page ?? 'not found');
  });
  const original = { srv: dnsModule.promises.resolveSrv, mx: dnsModule.promises.resolveMx, get: https.get, connect: net.connect };
  const notFound = (name: string): Error => Object.assign(new Error(`queryA ENOTFOUND ${name}`), { code: 'ENOTFOUND' });
  dnsModule.promises.resolveSrv = (async (name: string) => {
    seen.dns.push(`SRV ${name}`);
    const records = fake.srv?.[name];
    if (!records) throw notFound(name);
    return records;
  }) as typeof dnsModule.promises.resolveSrv;
  dnsModule.promises.resolveMx = (async (name: string) => {
    seen.dns.push(`MX ${name}`);
    const records = fake.mx?.[name];
    if (!records) throw notFound(name);
    return records;
  }) as typeof dnsModule.promises.resolveMx;
  https.get = ((url: string, options: https.RequestOptions, callback: (response: http.IncomingMessage) => void) => {
    seen.urls.push(String(url));
    return http.get(`${pages.origin}/?u=${encodeURIComponent(String(url))}`, { timeout: options.timeout, headers: options.headers, agent: false }, callback);
  }) as unknown as typeof https.get;
  net.connect = ((options: net.NetConnectOpts & { host?: string; port?: number }, ...rest: unknown[]) => {
    const host = typeof options === 'object' ? (options.host ?? '') : '';
    if (!host || host === '127.0.0.1') return (original.connect as (...args: unknown[]) => net.Socket)(options, ...rest);
    seen.probes.push(`${host}:${options.port}`);
    if (fake.open?.includes(`${host}:${options.port}`)) return original.connect({ host: '127.0.0.1', port: listener.port });
    // Nothing answers under this name: the connection fails without ever leaving the process.
    const socket = new net.Socket();
    process.nextTick(() => socket.destroy(notFound(host)));
    return socket;
  }) as typeof net.connect;
  try {
    return await run(seen);
  } finally {
    dnsModule.promises.resolveSrv = original.srv;
    dnsModule.promises.resolveMx = original.mx;
    https.get = original.get;
    net.connect = original.connect;
    await pages.close();
    await listener.close();
  }
}

const THUNDERBIRD = 'https://autoconfig.thunderbird.net/v1.1/';
const own = (domain: string): string[] => [`https://autoconfig.${domain}/mail/config-v1.1.xml`, `https://${domain}/.well-known/autoconfig/mail/config-v1.1.xml`];

test('SRV records of the mail domain are asked first', async () => {
  await withFakeNetwork(
    {
      srv: {
        '_imaps._tcp.corp.test': [
          { name: 'backup.corp.test', port: 993, priority: 20, weight: 1 },
          { name: 'Mail.Corp.Test', port: 993, priority: 10, weight: 1 },
        ],
        '_imap._tcp.corp.test': [{ name: 'plain.corp.test', port: 143, priority: 1, weight: 1 }],
        '_submission._tcp.corp.test': [{ name: 'smtp.corp.test', port: 587, priority: 1, weight: 1 }],
      },
    },
    async (seen) => {
      const found = await discoverConfig('  Jane.Doe@Corp.Test ', false);
      deepEqual(
        found,
        [{ source: 'srv', detail: 'Published in the DNS of corp.test (SRV records)', imap: { host: 'mail.corp.test', port: 993, security: 'tls', username: 'jane.doe@corp.test' }, smtp: { host: 'smtp.corp.test', port: 587, security: 'starttls', username: 'jane.doe@corp.test' } }],
        'the encrypted IMAP server with the best priority, and the submission server',
      );
      deepEqual(seen.urls.sort(), own('corp.test').sort(), 'only the domain itself was asked over HTTPS');
      assert(seen.urls.every((url) => !url.includes('jane')) && seen.dns.every((name) => !name.includes('jane')), 'the address itself was sent nowhere');
      deepEqual(seen.probes, [], 'a complete answer needs no guessing');
    },
  );
});

test('the configuration the domain publishes is used, also from its well-known address', async () => {
  await withFakeNetwork({ pages: { 'https://autoconfig.auto.test/mail/config-v1.1.xml': AUTOCONFIG } }, async (seen) => {
    const found = await discoverConfig('jane@auto.test', false);
    deepEqual(found, [{ source: 'autoconfig', detail: 'Configuration published by auto.test', imap: { host: 'imap.auto.test', port: 993, security: 'tls', username: 'jane' }, smtp: { host: 'smtp.example.test', port: 587, security: 'starttls', username: 'jane@auto.test' } }], 'from autoconfig.<domain>');
    deepEqual(seen.urls, ['https://autoconfig.auto.test/mail/config-v1.1.xml'], 'the second address is not needed');
  });
  await withFakeNetwork({ pages: { 'https://known.test/.well-known/autoconfig/mail/config-v1.1.xml': AUTOCONFIG } }, async (seen) => {
    const found = await discoverConfig('jane@known.test', false);
    deepEqual(found.map((c) => [c.source, c.imap?.host]), [['autoconfig', 'imap.known.test']], 'from the well-known address');
    deepEqual(seen.urls, own('known.test'), 'after the first address had nothing');
  });
  // The same answer from two sources is listed once.
  await withFakeNetwork(
    {
      srv: { '_imaps._tcp.both.test': [{ name: 'imap.both.test', port: 993, priority: 1, weight: 1 }], '_submission._tcp.both.test': [{ name: 'smtp.example.test', port: 587, priority: 1, weight: 1 }] },
      pages: { 'https://autoconfig.both.test/mail/config-v1.1.xml': AUTOCONFIG.replace('%EMAILLOCALPART%', '%EMAILADDRESS%') },
    },
    async () => {
      deepEqual((await discoverConfig('jane@both.test', false)).map((c) => c.source), ['srv'], 'no duplicate');
    },
  );
});

test('the public provider database is only asked when the user allows it', async () => {
  const pages = { [`${THUNDERBIRD}isp.test`]: AUTOCONFIG };
  await withFakeNetwork({ pages }, async (seen) => {
    deepEqual(await discoverConfig('jane@isp.test', false), [], 'not allowed: nothing is found');
    assert(seen.urls.every((url) => !url.includes('thunderbird')), `and the database was not contacted (${seen.urls.join(' ')})`);
    deepEqual(seen.urls.sort(), own('isp.test').sort(), 'only the domain itself');
  });
  await withFakeNetwork({ pages }, async (seen) => {
    const found = await discoverConfig('jane@isp.test', true);
    deepEqual(found.map((c) => [c.source, c.detail, c.imap?.host, c.smtp?.port]), [['ispdb', 'Thunderbird provider database', 'imap.isp.test', 587]], 'allowed: the database answers');
    deepEqual(seen.urls.filter((url) => url.includes('thunderbird')), [`${THUNDERBIRD}isp.test`], 'it is told the domain');
    assert(seen.urls.every((url) => !url.includes('jane')), 'and never the address');
  });
  // The request of the user interface passes the choice on.
  const { engine } = await trusting();
  await withFakeNetwork({ pages }, async (seen) => {
    deepEqual(await engine.rpc('accounts.discover', 'jane@isp.test', false), [], 'accounts.discover without the database');
    equal((await engine.rpc('accounts.discover', 'jane@isp.test', true)).length, 1, 'accounts.discover with the database');
    equal(seen.urls.filter((url) => url.includes('thunderbird')).length, 1, 'asked exactly once, for the second call');
  });
});

test('a domain hosted elsewhere is found through its mail exchanger', async () => {
  const hosted: FakeNetwork = {
    mx: { 'hosted.test': [{ exchange: 'mx2.bigprovider.test.', priority: 20 }, { exchange: 'MX1.bigprovider.test', priority: 10 }] },
    srv: { '_imaps._tcp.bigprovider.test': [{ name: 'imap.bigprovider.test', port: 993, priority: 1, weight: 1 }], '_submissions._tcp.bigprovider.test': [{ name: 'smtp.bigprovider.test', port: 465, priority: 1, weight: 1 }] },
    pages: { [`${THUNDERBIRD}bigprovider.test`]: AUTOCONFIG },
  };
  await withFakeNetwork(hosted, async (seen) => {
    const found = await discoverConfig('jane@hosted.test', false);
    deepEqual(found, [{ source: 'mx', detail: 'DNS of the mail provider bigprovider.test', imap: { host: 'imap.bigprovider.test', port: 993, security: 'tls', username: 'jane@hosted.test' }, smtp: { host: 'smtp.bigprovider.test', port: 465, security: 'tls', username: 'jane@hosted.test' } }], 'the provider behind the domain');
    assert(seen.urls.every((url) => !url.includes('thunderbird')), 'the provider database stays out of it');
  });
  // Without records at the provider, its mail server is tried on the usual ports.
  await withFakeNetwork({ mx: hosted.mx, open: ['mx1.bigprovider.test:143', 'mx1.bigprovider.test:465'] }, async (seen) => {
    const found = await discoverConfig('jane@hosted.test', false);
    deepEqual(found, [{ source: 'mx', detail: 'The mail server of hosted.test (mx1.bigprovider.test)', imap: { host: 'mx1.bigprovider.test', port: 143, security: 'starttls', username: 'jane@hosted.test' }, smtp: { host: 'mx1.bigprovider.test', port: 465, security: 'tls', username: 'jane@hosted.test' } }], 'the mail exchanger itself');
    deepEqual(seen.probes, ['mx1.bigprovider.test:993', 'mx1.bigprovider.test:143', 'mx1.bigprovider.test:465'], 'the encrypted ports are tried first, and the search stops when both are found');
  });
});

test('as a last resort the usual server names are tried', async () => {
  await withFakeNetwork({ open: ['mail.guess.test:993', 'smtp.guess.test:587'] }, async (seen) => {
    const found = await discoverConfig('jane@guess.test', false);
    deepEqual(found, [{ source: 'guess', detail: 'Common server names that answered', imap: { host: 'mail.guess.test', port: 993, security: 'tls', username: 'jane@guess.test' }, smtp: { host: 'smtp.guess.test', port: 587, security: 'starttls', username: 'jane@guess.test' } }], 'the names that answered');
    deepEqual(seen.probes.slice(0, 4), ['imap.guess.test:993', 'imap.guess.test:143', 'imap.guess.test:465', 'imap.guess.test:587'], 'imap.<domain> is tried first, encrypted ports first');
    assert(seen.probes.every((probe) => /:(993|143|465|587)$/.test(probe)), 'only mail ports are tried');
    assert(seen.probes.every((probe) => probe.includes('guess.test')), 'and only names of the domain itself');
    deepEqual(seen.urls.sort(), own('guess.test').sort(), 'no third party was asked');
  });
  await withFakeNetwork({}, async (seen) => {
    deepEqual(await discoverConfig('jane@silent.test', false), [], 'when nothing answers, nothing is invented');
    equal(seen.probes.length, 16, 'after four names and four ports');
  });
  await withFakeNetwork({ open: ['imap.half.test:993'] }, async () => {
    deepEqual((await discoverConfig('jane@half.test', false)).map((c) => [c.source, c.imap?.host, c.smtp]), [['guess', 'imap.half.test', null]], 'half an answer is offered as such');
  });
});
