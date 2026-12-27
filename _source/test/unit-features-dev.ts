/*
 * Mailfish – offline tests of the developer tools of the advanced mode: the protocol log, the
 * server report, the raw console, the DNS check and the analysis of a message. The servers
 * are mocks on 127.0.0.1; the name service of the process is replaced by a table.
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import dnsModule from 'node:dns';
import fs from 'node:fs/promises';
import path from 'node:path';
import { assert, deepEqual, equal, excludes, group, includes, rejects, test, waitFor, type Engine } from './harness';
import { DavMock, IMAP_PASSWORD, MASTER, SMTP_PASSWORD, addAccount, closeEngine, closedPort, imapMock, lazy, secretForms, seedMessage, smtpMock, tempDir, unlockedEngine } from './unit-helpers';
import type { DnsRecordSet, MimeNode, ServerReport, TraceEntry } from '../src/shared/types';
import { parseReceived } from '../src/main/mail/mime';

/* ------------------------------------------------------------------ */
/* Helpers                                                              */
/* ------------------------------------------------------------------ */

const ADVANCED_ONLY = 'Switch on advanced mode in the settings to use the developer tools.';

async function advanced<T>(engine: Engine, run: () => Promise<T>): Promise<T> {
  await engine.rpc('settings.update', { general: { advancedMode: true } });
  try {
    return await run();
  } finally {
    await engine.rpc('settings.update', { general: { advancedMode: false } });
  }
}

interface FakeDns {
  mx?: Record<string, { priority: number; exchange: string }[]>;
  txt?: Record<string, string[][]>;
  srv?: Record<string, { name: string; port: number; priority: number; weight: number }[]>;
  a?: Record<string, string[]>;
  /** Names for which the name service fails with this error code instead of "not found". */
  broken?: Record<string, string>;
}

/** Runs `run` with the name service of this process replaced by a table: nothing leaves the machine. */
async function withFakeDns<T>(fake: FakeDns, run: (asked: string[]) => Promise<T>): Promise<T> {
  const asked: string[] = [];
  const real = { mx: dnsModule.promises.resolveMx, txt: dnsModule.promises.resolveTxt, srv: dnsModule.promises.resolveSrv, any: dnsModule.promises.resolve };
  const answer =
    <R>(kind: string, table: Record<string, R> | undefined) =>
    async (name: string): Promise<R> => {
      asked.push(`${kind} ${name}`);
      const code = fake.broken?.[name];
      if (code) throw Object.assign(new Error(`query${kind} ${code} ${name}`), { code });
      const found = table?.[name];
      if (!found) throw Object.assign(new Error(`query${kind} ENOTFOUND ${name}`), { code: 'ENOTFOUND' });
      return found;
    };
  dnsModule.promises.resolveMx = answer('MX', fake.mx) as unknown as typeof dnsModule.promises.resolveMx;
  dnsModule.promises.resolveTxt = answer('TXT', fake.txt) as unknown as typeof dnsModule.promises.resolveTxt;
  dnsModule.promises.resolveSrv = answer('SRV', fake.srv) as unknown as typeof dnsModule.promises.resolveSrv;
  dnsModule.promises.resolve = answer('A', fake.a) as unknown as typeof dnsModule.promises.resolve;
  try {
    return await run(asked);
  } finally {
    dnsModule.promises.resolveMx = real.mx;
    dnsModule.promises.resolveTxt = real.txt;
    dnsModule.promises.resolveSrv = real.srv;
    dnsModule.promises.resolve = real.any;
  }
}

const brief = (record: DnsRecordSet): unknown[] => [record.type, record.name, record.values, record.verdict, record.error];

function consoleLines(engine: Engine, id: string): string[] {
  const out: string[] = [];
  for (const event of engine.events) if (event.type === 'console' && event.consoleId === id) out.push(`${event.dir}: ${event.text}`);
  return out;
}

function traceText(entries: TraceEntry[]): string {
  return entries.map((entry) => `${entry.channel} ${entry.dir}: ${entry.text}`).join('\n');
}

const IMAP_USER = 'report-user';
const SMTP_USER = 'smtp-user';
const PRE = ['IMAP4rev1', 'SASL-IR', 'AUTH=PLAIN', 'AUTH=LOGIN', 'ID', 'NAMESPACE', 'IDLE', 'X-MOCK-THING'];
const POST = ['IMAP4rev1', 'ID', 'NAMESPACE', 'IDLE', 'QUOTA', 'UIDPLUS', 'MOVE', 'X-MOCK-THING', 'APPENDLIMIT=1048576'];
const EXTENSIONS = ['PIPELINING', 'SIZE 10485760', 'AUTH PLAIN LOGIN', '8BITMIME', 'ENHANCEDSTATUSCODES', 'X-MOCK'];
const GREETING = `* OK [CAPABILITY ${PRE.join(' ')}] Mock IMAP ready`;
const LOGGED_IN = `OK [CAPABILITY ${POST.join(' ')}] Logged in`;
const IMAP_READY = 'i: Ready. Commands get a tag automatically – type for example: CAPABILITY, LIST "" "*", SELECT INBOX, UID FETCH 1:5 (FLAGS ENVELOPE).';
const SMTP_READY = 'i: Ready. Type SMTP commands, for example: EHLO example.org, NOOP, VRFY postmaster, QUIT.';

/** An engine with one account whose two servers are mocks that speak without encryption. */
const tools = lazy(async () => {
  const engine = await unlockedEngine('devtools');
  const imap = await imapMock({ capabilities: PRE, postCapabilities: POST, users: { [IMAP_USER]: IMAP_PASSWORD } });
  const smtp = await smtpMock({ users: { [SMTP_USER]: SMTP_PASSWORD }, extensions: EXTENSIONS });
  const account = await addAccount(engine, {
    name: 'Report account',
    email: 'tester@report.example',
    imap: { host: '127.0.0.1', port: imap.port, security: 'none', username: IMAP_USER, password: IMAP_PASSWORD },
    smtp: { host: '127.0.0.1', port: smtp.port, security: 'none', username: SMTP_USER, password: SMTP_PASSWORD, sameAsImap: false, noAuth: false },
  });
  return { engine, imap, smtp, account };
});

const REPORT_DNS: FakeDns = {
  mx: {
    'report.example': [
      { priority: 20, exchange: 'mx2.report.example' },
      { priority: 10, exchange: 'mx1.report.example' },
    ],
  },
  txt: { 'report.example': [['google-site-verification=abc'], ['v=spf1 mx ', '~all']], '_dmarc.report.example': [['v=DMARC1; p=none; rua=mailto:dmarc@report.example']] },
  srv: { '_imaps._tcp.report.example': [{ name: 'imap.report.example', port: 993, priority: 0, weight: 1 }] },
  a: { 'autoconfig.report.example': ['192.0.2.10'] },
};

/* ------------------------------------------------------------------ */
/* The protocol log                                                     */
/* ------------------------------------------------------------------ */

group('Developer tools – the protocol log');

test('nothing is recorded unless advanced mode is on; the log lives in memory and is erased when the vault locks', async () => {
  const engine = await unlockedEngine('trace');
  const dav = await new DavMock('tester', 'trace-Pa55w0rd-ELAND-3310').start();
  dav.addBook('contacts', 'Contacts');
  const discover = (): Promise<unknown> => engine.rpc('books.discover', `${dav.origin}/dav/`, 'tester', 'trace-Pa55w0rd-ELAND-3310');

  await discover();
  engine.core.trace.add('', 'by hand', 'c', 'a line while the mode is off');
  deepEqual(await engine.rpc('dev.trace', 0), [], 'advanced mode is off: nothing is recorded');
  equal(engine.core.trace.active, false, 'the log says so itself');

  await engine.rpc('settings.update', { general: { advancedMode: true } });
  equal(engine.core.trace.active, true, 'advanced mode switches the log on');
  const before = Date.now();
  await discover();
  const first = await engine.rpc('dev.trace', 0);
  deepEqual(
    first.map((entry) => `${entry.channel} ${entry.dir}: ${entry.text.replace(/\(\d+ characters\)/, '(n characters)')}`),
    [
      'carddav discover c: PROPFIND /dav/ (Depth 0)',
      'carddav discover s: 207 Multi-Status (n characters)',
      'carddav discover c: PROPFIND /dav/principals/users/tester/ (Depth 0)',
      'carddav discover s: 207 Multi-Status (n characters)',
      'carddav discover c: PROPFIND /dav/addressbooks/users/tester/ (Depth 1)',
      'carddav discover s: 207 Multi-Status (n characters)',
    ],
    'the dialogue with the server, line by line',
  );
  deepEqual(first.map((entry) => entry.id), [1, 2, 3, 4, 5, 6], 'entries are numbered');
  assert(first.every((entry) => entry.accountId === '' && entry.time >= before && entry.time <= Date.now()), 'and carry the time and the account they belong to');
  deepEqual(await engine.rpc('dev.trace', 6), [], 'nothing new since the last entry');
  deepEqual((await engine.rpc('dev.trace', 4)).map((entry) => entry.id), [5, 6], 'only what came after a given entry');
  const publishedIds = (): number[] => engine.events.flatMap((event) => (event.type === 'trace' ? event.entries.map((entry) => entry.id) : []));
  await waitFor(() => publishedIds().length >= 6, 'the log is published to the interface', 5000, 20);
  deepEqual(publishedIds(), [1, 2, 3, 4, 5, 6], 'the interface gets the same entries');

  const dir = await tempDir('trace');
  const file = path.join(dir, 'protocol.log');
  engine.dialog.save = file;
  equal(await engine.rpc('dev.saveTrace'), file, 'the log can be saved');
  const saved = (await fs.readFile(file, 'utf8')).split('\r\n');
  equal(saved.length, 6, 'one line per entry');
  assert(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z \[carddav discover\] C: PROPFIND \/dav\/ \(Depth 0\)$/.test(saved[0]), `a line of the client: ${saved[0]}`);
  assert(/Z \[carddav discover\] S: 207 Multi-Status \(\d+ characters\)$/.test(saved[1]), `a line of the server: ${saved[1]}`);
  engine.dialog.save = null;
  equal(await engine.rpc('dev.saveTrace'), null, 'closing the dialog saves nothing');

  await engine.rpc('dev.clearTrace');
  deepEqual(await engine.rpc('dev.trace', 0), [], 'the log can be emptied');
  await discover();
  deepEqual((await engine.rpc('dev.trace', 0)).map((entry) => entry.id), [7, 8, 9, 10, 11, 12], 'numbering goes on, so the interface never mistakes new entries for old ones');

  // Switching the mode off stops the recording; what is there stays until it is cleared or the vault locks.
  await engine.rpc('settings.update', { general: { advancedMode: false } });
  await discover();
  equal((await engine.rpc('dev.trace', 0)).length, 6, 'nothing more is recorded once the mode is off');
  await engine.rpc('settings.update', { general: { advancedMode: true } });
  const imap = await imapMock({ users: {} });
  await engine.rpc('dev.console.open', 'stays-open', { host: '127.0.0.1', port: imap.port, security: 'none', protocol: 'imap', login: false });
  await engine.rpc('vault.lock');
  deepEqual(engine.core.trace.since(0), [], 'locking erases the log');
  await rejects(engine.rpc('dev.trace', 0), 'LOCKED', 'and it cannot be read while locked');
  await rejects(engine.rpc('dev.console.send', 'stays-open', 'NOOP'), 'LOCKED', 'nor can a console be used');
  includes(consoleLines(engine, 'stays-open').join('\n'), 'closed: Connection closed.', 'an open console is closed by locking');
  await engine.rpc('vault.unlock', MASTER);
  deepEqual(await engine.rpc('dev.trace', 0), [], 'after unlocking the log starts empty');
  await rejects(engine.rpc('dev.console.send', 'stays-open', 'NOOP'), 'OFFLINE', 'and the console stays closed');
  await closeEngine(engine);
});

test('the log splits text into lines, shortens endless ones and forgets the oldest entries', async () => {
  const engine = await unlockedEngine('trace-limits');
  await engine.rpc('settings.update', { general: { advancedMode: true } });
  const log = engine.core.trace;
  log.add('account-1', 'imap', 'c', 'first\r\nsecond\n\nthird');
  log.add('account-1', 'imap', 'i', 'note\n\nafter an empty line');
  log.channel('account-2', 'smtp')('s', `250 ${'x'.repeat(2500)}`);
  const entries = await engine.rpc('dev.trace', 0);
  deepEqual(
    entries.map((entry) => [entry.accountId, entry.channel, entry.dir, entry.text.replace(/x{20,}/, 'x…x')]),
    [
      ['account-1', 'imap', 'c', 'first'],
      ['account-1', 'imap', 'c', 'second'],
      ['account-1', 'imap', 'c', 'third'],
      ['account-1', 'imap', 'i', 'note'],
      ['account-1', 'imap', 'i', ''],
      ['account-1', 'imap', 'i', 'after an empty line'],
      ['account-2', 'smtp', 's', '250 x…x … (504 more characters)'],
    ],
    'one entry per line; empty lines only in notes; a long line is cut',
  );
  equal(entries[6].text.length, 2000 + ' … (504 more characters)'.length, 'at 2000 characters');
  const text = log.text().split('\r\n');
  assert(/ \[imap\] C: first$/.test(text[0]) && / \[imap\] -- note$/.test(text[3]) && / \[smtp\] S: 250 x+ … \(504 more characters\)$/.test(text[6]), 'the saved form marks client, server and notes');

  for (let i = 0; i < 6100; i++) log.add('', 'flood', 's', `line ${i}`);
  const all = log.text().split('\r\n');
  equal(all.length, 6000, 'the log keeps the last 6000 entries');
  assert(all[0].endsWith('line 100') && all[5999].endsWith('line 6099'), `the oldest are dropped: ${all[0]}`);
  const shown = await engine.rpc('dev.trace', 0);
  equal(shown.length, 2500, 'the interface asks for everything and gets the last 2500');
  equal(shown[2499].text, 'line 6099', 'ending with the newest');
  const last = shown[2499].id;
  equal(last, 7 + 6100, 'ids keep counting');
  deepEqual((await engine.rpc('dev.trace', last - 2)).map((entry) => entry.text), ['line 6098', 'line 6099'], 'and later only what is new');
  const kept = await engine.rpc('dev.trace', 5);
  deepEqual([kept.length, kept[0].text, kept[5999].text], [6000, 'line 100', 'line 6099'], 'asking from an entry that was dropped gives everything that is still kept');
  await closeEngine(engine);
});

/* ------------------------------------------------------------------ */
/* The server report                                                    */
/* ------------------------------------------------------------------ */

group('Developer tools – the server report');

test('the report needs advanced mode and an account', async () => {
  const { engine, account, imap, smtp } = await tools();
  const connections = smtp.connections;
  const refused = await rejects(engine.rpc('dev.report', account.id), 'REFUSED', 'without advanced mode');
  equal(refused.message, ADVANCED_ONLY, 'the reason');
  equal(imap.commands.length + (smtp.connections - connections), 0, 'no server was contacted');
  await advanced(engine, async () => {
    await rejects(engine.rpc('dev.report', 'no-such-account'), 'NOT_FOUND', 'an account that does not exist');
    await rejects(engine.rpc('dev.report', 7 as never), 'INVALID', 'an id that is no text');
  });
});

test('the report shows what both servers can do, how the domain is set up and what should be improved', async () => {
  const { engine, account, imap, smtp } = await tools();
  await advanced(engine, async () => {
    await engine.rpc('dev.clearTrace');
    imap.commands.length = 0;
    imap.logins.length = 0;
    smtp.logins.length = 0;
    const started = Date.now();
    const { report, asked } = await withFakeDns(REPORT_DNS, async (seen) => ({ report: await engine.rpc('dev.report', account.id), asked: [...seen] }));
    equal(report.accountId, account.id, 'the account');
    assert(Date.parse(report.generatedAt) >= started - 1000 && Date.parse(report.generatedAt) <= Date.now(), 'when it was made');

    // IMAP
    const { capabilities, timings, ...rest } = report.imap;
    deepEqual(
      rest,
      {
        host: '127.0.0.1',
        port: imap.port,
        security: 'none',
        greeting: GREETING,
        tls: null,
        unknownCapabilities: ['X-MOCK-THING'],
        serverId: { name: 'MockIMAP', version: '1.0' },
        namespaces: [
          { kind: 'personal', prefix: '', delimiter: '/' },
          { kind: 'shared', prefix: 'Shared/', delimiter: '/' },
        ],
        quota: { usedKb: 512, limitKb: 1048576 },
        folders: 3,
        authMechanisms: ['PLAIN', 'LOGIN'],
        error: '',
      } satisfies Omit<ServerReport['imap'], 'capabilities' | 'timings'>,
      'the IMAP server',
    );
    deepEqual(
      capabilities.map((c) => [c.name, c.preAuth, c.postAuth, c.rfc]),
      [
        ['APPENDLIMIT=1048576', false, true, 'RFC 7889'],
        ['AUTH=LOGIN', true, false, 'draft'],
        ['AUTH=PLAIN', true, false, 'RFC 4616'],
        ['ID', true, true, 'RFC 2971'],
        ['IDLE', true, true, 'RFC 2177'],
        ['IMAP4REV1', true, true, 'RFC 3501'],
        ['MOVE', false, true, 'RFC 6851'],
        ['NAMESPACE', true, true, 'RFC 2342'],
        ['QUOTA', false, true, 'RFC 9208'],
        ['SASL-IR', true, false, 'RFC 4959'],
        ['UIDPLUS', false, true, 'RFC 4315'],
      ],
      'every capability, with whether it is offered before or after the login and where it is specified',
    );
    assert(capabilities.every((c) => c.description.length > 10 && c.use.length > 3), 'each with what it is and what Mailfish does with it');
    equal(capabilities.find((c) => c.name === 'IDLE')!.use, 'New mail appears instantly (push).', 'for example');
    assert(Object.values(timings).every((ms) => Number.isFinite(ms) && ms >= 0 && ms < 20000), `the steps are timed: ${JSON.stringify(timings)}`);
    deepEqual(imap.commands, ['AUTHENTICATE PLAIN', 'ID NIL', 'NAMESPACE', 'LIST "" "*"', 'EXAMINE INBOX', 'GETQUOTAROOT INBOX', 'LOGOUT'], 'what the report asked the server – it opens the inbox read-only and changes nothing');
    deepEqual(imap.logins, [{ mechanism: 'PLAIN', username: IMAP_USER, password: IMAP_PASSWORD, ok: true }], 'one login');

    // SMTP
    const { timings: smtpTimings, ...smtpRest } = report.smtp;
    deepEqual(
      smtpRest,
      {
        host: '127.0.0.1',
        port: smtp.port,
        security: 'none',
        greeting: 'mock.test ESMTP ready',
        tls: null,
        extensions: [
          { name: '8BITMIME', value: '', description: 'Message text may contain 8-bit characters.' },
          { name: 'AUTH', value: 'PLAIN LOGIN', description: 'Login methods the server offers.' },
          { name: 'ENHANCEDSTATUSCODES', value: '', description: 'Detailed status codes such as 5.7.1.' },
          { name: 'PIPELINING', value: '', description: 'Several commands may be sent without waiting for each answer.' },
          { name: 'SIZE', value: '10485760', description: 'The largest message the server accepts.' },
          { name: 'X-MOCK', value: '', description: '' },
        ],
        maxSizeKb: 10240,
        authMechanisms: ['PLAIN', 'LOGIN'],
        error: '',
      } satisfies Omit<ServerReport['smtp'], 'timings'>,
      'the SMTP server',
    );
    assert(Object.values(smtpTimings).every((ms) => Number.isFinite(ms) && ms >= 0 && ms < 20000), 'timed as well');
    deepEqual(smtp.logins.map((l) => [l.mechanism, l.username, l.ok]), [['PLAIN', SMTP_USER, true]], 'one login there too');
    equal(smtp.messages.length, 0, 'and no message was sent');

    // DNS
    deepEqual(
      report.dns.map(brief),
      [
        ['MX', 'report.example', ['10 mx1.report.example', '20 mx2.report.example'], 'good', ''],
        ['SPF', 'report.example', ['v=spf1 mx ~all'], 'good', ''],
        ['DMARC', '_dmarc.report.example', ['v=DMARC1; p=none; rua=mailto:dmarc@report.example'], 'warn', ''],
        ['MTA-STS', '_mta-sts.report.example', [], 'info', 'no record'],
        ['TLS-RPT', '_smtp._tls.report.example', [], 'info', 'no record'],
        ['SRV', '_imaps._tcp.report.example', ['imap.report.example:993'], 'info', ''],
        ['SRV', '_submissions._tcp.report.example', [], 'info', 'no record'],
        ['SRV', '_submission._tcp.report.example', [], 'info', 'no record'],
        ['A', 'autoconfig.report.example', ['192.0.2.10'], 'info', ''],
      ],
      'the records of the mail domain',
    );
    assert(asked.length === 9 && asked.every((name) => name.endsWith('report.example')), `only the domain of the account was looked up: ${asked.join(', ')}`);

    // What it all means
    deepEqual(
      report.findings,
      [
        { level: 'bad', text: 'IMAP: the connection is not encrypted. Passwords and mail can be read on the way.' },
        { level: 'bad', text: 'SMTP: the connection is not encrypted. Passwords and mail can be read on the way.' },
        { level: 'warn', text: 'DMARC of report.example: Forgeries are only reported, not stopped (p=none).' },
        { level: 'good', text: 'Push: new mail arrives instantly (IDLE).' },
        { level: 'info', text: 'No CONDSTORE: the flags of every message are compared at each synchronisation.' },
        { level: 'info', text: 'No SPECIAL-USE: Sent, Drafts, Trash and Junk are recognised by their names; set them by hand if that fails.' },
        { level: 'info', text: 'Mailbox space: 0 % of 1.0 GB used.' },
        { level: 'info', text: 'Largest message the outgoing server accepts: 10 MB (attachments grow by a third when sent).' },
        { level: 'info', text: 'SMTP: no SMTPUTF8 – addresses with international characters cannot be used.' },
      ],
      'the findings, the worst first',
    );

    // The dialogue is in the protocol log – without the credentials.
    const trace = await engine.rpc('dev.trace', 0);
    assert(trace.length > 0 && trace.every((entry) => entry.accountId === account.id && ['report imap', 'report smtp'].includes(entry.channel)), 'the log holds the two dialogues of the report');
    const text = traceText(trace);
    for (const line of [`report imap s: ${GREETING}`, 'report imap c: r1 AUTHENTICATE PLAIN (credentials hidden)', `report imap s: r1 ${LOGGED_IN}`, 'report imap c: r2 ID NIL', 'report imap s: * ID ("name" "MockIMAP" "version" "1.0")', 'report imap c: r6 GETQUOTAROOT INBOX', 'report smtp s: 220 mock.test ESMTP ready', 'report smtp s: 235 2.7.0 Authentication successful']) {
      includes(`\n${text}\n`, `\n${line}\n`, 'a line of the dialogue');
    }
    for (const secret of [...secretForms(IMAP_USER, IMAP_PASSWORD), ...secretForms(SMTP_USER, SMTP_PASSWORD)]) excludes(text, secret, 'no credentials in the log, in no encoding');
  });
});

test('a server without SASL-IR is logged in with LOGIN, properly quoted, and the password stays out of the log', async () => {
  const { engine, smtp } = await tools();
  const awkward = 'pass "word" \\ with-Pa55-KUDU';
  const imap = await imapMock({ capabilities: ['IMAP4rev1', 'AUTH=PLAIN'], users: { 'quoted "user"': awkward } });
  const account = await addAccount(engine, {
    name: 'Old server',
    email: 'old@localhost',
    imap: { host: '127.0.0.1', port: imap.port, security: 'none', username: 'quoted "user"', password: awkward },
    smtp: { host: '127.0.0.1', port: smtp.port, security: 'none', username: '', password: '', sameAsImap: false, noAuth: true },
  });
  await advanced(engine, async () => {
    await engine.rpc('dev.clearTrace');
    const logins = smtp.logins.length;
    const { report, asked } = await withFakeDns({}, async (seen) => ({ report: await engine.rpc('dev.report', account.id), asked: [...seen] }));
    deepEqual(asked, [], 'an address without a public domain is not looked up');
    deepEqual(report.dns, [], 'so there are no records');
    equal(report.imap.error, '', 'the login worked');
    deepEqual(imap.logins, [{ mechanism: 'LOGIN', username: 'quoted "user"', password: awkward, ok: true }], 'user name and password arrived unharmed');
    deepEqual(report.imap.capabilities.map((c) => c.name), ['AUTH=PLAIN', 'IMAP4REV1'], 'a modest server');
    deepEqual([report.imap.serverId, report.imap.namespaces, report.imap.quota, report.imap.folders], [null, [], null, 3], 'what it does not offer is not asked');
    deepEqual(imap.commands, ['LOGIN', 'LIST "" "*"', 'EXAMINE INBOX', 'LOGOUT'], 'the commands');
    equal(report.smtp.error, '', 'sending without a login works too');
    equal(smtp.logins.length, logins, 'no login was tried there');
    deepEqual(
      report.findings.map((f) => `${f.level}: ${f.text}`),
      [
        'bad: IMAP: the connection is not encrypted. Passwords and mail can be read on the way.',
        'bad: SMTP: the connection is not encrypted. Passwords and mail can be read on the way.',
        'warn: No IDLE: new mail is only noticed at the next check.',
        'info: No CONDSTORE: the flags of every message are compared at each synchronisation.',
        'info: No MOVE: messages are copied and then deleted.',
        'info: No UIDPLUS: moved messages are downloaded again in their new folder.',
        'info: No SPECIAL-USE: Sent, Drafts, Trash and Junk are recognised by their names; set them by hand if that fails.',
        'info: Largest message the outgoing server accepts: 10 MB (attachments grow by a third when sent).',
        'info: SMTP: no SMTPUTF8 – addresses with international characters cannot be used.',
      ],
      'the findings',
    );
    const text = traceText(await engine.rpc('dev.trace', 0));
    includes(text, 'report imap c: r1 LOGIN "quoted \\"user\\"" (password hidden)', 'the log shows who logged in');
    for (const secret of [awkward, 'with-Pa55-KUDU', ...secretForms('quoted "user"', awkward).slice(1, 4)]) excludes(text, secret, 'but never the password');
  });
});

test('a server that refuses the login or cannot be reached is part of the report, not an error', async () => {
  const { engine } = await tools();
  const imap = await imapMock({ users: { [IMAP_USER]: 'another password' } });
  const smtp = await smtpMock({ users: { [SMTP_USER]: 'another password' } });
  const refusedAccount = await addAccount(engine, {
    name: 'Wrong passwords',
    email: 'wrong@localhost',
    imap: { host: '127.0.0.1', port: imap.port, security: 'none', username: IMAP_USER, password: IMAP_PASSWORD },
    smtp: { host: '127.0.0.1', port: smtp.port, security: 'none', username: SMTP_USER, password: SMTP_PASSWORD, sameAsImap: false, noAuth: false },
  });
  const nowhere = await closedPort();
  const goneAccount = await addAccount(engine, {
    name: 'Nobody home',
    email: 'gone@localhost',
    imap: { host: '127.0.0.1', port: nowhere, security: 'none', username: IMAP_USER, password: IMAP_PASSWORD },
    smtp: { host: '127.0.0.1', port: nowhere, security: 'none', username: SMTP_USER, password: SMTP_PASSWORD, sameAsImap: false, noAuth: false },
  });
  await advanced(engine, async () => {
    await engine.rpc('dev.clearTrace');
    const refused = await engine.rpc('dev.report', refusedAccount.id);
    equal(refused.imap.error, 'Login failed: NO [AUTHENTICATIONFAILED] Authentication failed.', 'the answer of the IMAP server');
    deepEqual([refused.imap.greeting, refused.imap.authMechanisms, refused.imap.folders], ['* OK [CAPABILITY IMAP4rev1 SASL-IR AUTH=PLAIN ID NAMESPACE IDLE] Mock IMAP ready', ['PLAIN'], 0], 'what was learned before the login is kept');
    deepEqual(imap.commands, ['AUTHENTICATE PLAIN'], 'nothing more was tried after the refusal');
    equal(refused.smtp.error, 'Login failed: the server answered 535 5.7.8 Authentication credentials invalid', 'the answer of the SMTP server');
    assert(refused.smtp.extensions.length > 0 && refused.smtp.greeting === 'mock.test ESMTP ready', 'what it announced is kept');
    deepEqual(refused.findings.slice(0, 2), [{ level: 'bad', text: `IMAP: ${refused.imap.error}` }, { level: 'bad', text: `SMTP: ${refused.smtp.error}` }], 'both problems lead the findings');
    assert(!refused.findings.some((f) => /IDLE|CONDSTORE|Largest message/.test(f.text)), 'and nothing is claimed about servers that could not be examined');
    const text = traceText(await engine.rpc('dev.trace', 0));
    for (const secret of [...secretForms(IMAP_USER, IMAP_PASSWORD), ...secretForms(SMTP_USER, SMTP_PASSWORD)]) excludes(text, secret, 'a refused password is not logged either');
    excludes(`${refused.imap.error} ${refused.smtp.error}`, IMAP_PASSWORD, 'nor repeated in the error');

    const gone = await engine.rpc('dev.report', goneAccount.id);
    deepEqual([gone.imap.error, gone.smtp.error], [`127.0.0.1 refused the connection on port ${nowhere}.`, `127.0.0.1 refused the connection on port ${nowhere}.`], 'both servers are reported as unreachable');
    deepEqual(gone.findings.map((f) => f.level), ['bad', 'bad', 'bad', 'bad'], 'the two failures and the two unencrypted connections');
  });
});

/* ------------------------------------------------------------------ */
/* The console                                                          */
/* ------------------------------------------------------------------ */

group('Developer tools – the protocol console');

test('an IMAP console logs in with the saved credentials – hidden – and tags the commands that are typed', async () => {
  const { engine, account, imap } = await tools();
  await advanced(engine, async () => {
    const id = 'imap-1';
    await engine.rpc('dev.console.open', id, { accountId: account.id, protocol: 'imap', login: true });
    deepEqual(consoleLines(engine, id), [`i: Connecting to 127.0.0.1:${imap.port} (NOT ENCRYPTED)…`, `s: ${GREETING}`, 'c: mf1 AUTHENTICATE PLAIN (credentials hidden)', `s: mf1 ${LOGGED_IN}`, IMAP_READY], 'connecting and logging in');
    const answered = async (line: string): Promise<string[]> => {
      await waitFor(() => consoleLines(engine, id).includes(line), `the answer ${line}`, 8000, 10);
      return consoleLines(engine, id);
    };

    await engine.rpc('dev.console.send', id, '  capability ');
    deepEqual((await answered('s: c1 OK Capability completed')).slice(5), ['c: c1 capability', `s: * CAPABILITY ${PRE.join(' ')}`, 's: c1 OK Capability completed'], 'a command gets a tag');
    await engine.rpc('dev.console.send', id, 'x7 NOOP');
    deepEqual((await answered('s: x7 OK Noop completed')).slice(8), ['c: x7 NOOP', 's: x7 OK Noop completed'], 'a line that brings its own tag is sent as it is');
    await engine.rpc('dev.console.send', id, 'NOOP\r\nc9 LOGOUT');
    deepEqual((await answered('s: c2 OK Noop completed')).slice(10), ['c: c2 NOOP c9 LOGOUT', 's: c2 OK Noop completed'], 'a line break cannot smuggle in a second command');
    await engine.rpc('dev.console.send', id, ' \r\n ');
    await engine.rpc('dev.console.send', id, 'frobnicate now');
    deepEqual((await answered('s: frobnicate BAD Unknown command')).slice(12), ['c: frobnicate now', 's: frobnicate BAD Unknown command'], 'an empty line sends nothing; anything else goes out untouched');
    await rejects(engine.rpc('dev.console.send', id, 5 as never), 'INVALID', 'a command that is no text');

    await engine.rpc('dev.console.close', id);
    deepEqual(consoleLines(engine, id).slice(14), ['closed: Connection closed.'], 'closing is reported once');
    const offline = await rejects(engine.rpc('dev.console.send', id, 'NOOP'), 'OFFLINE', 'a closed console');
    equal(offline.message, 'This console is not connected.', 'the reason');
    await engine.rpc('dev.console.close', id);
    equal(consoleLines(engine, id).length, 15, 'closing it again does nothing');
    for (const secret of secretForms(IMAP_USER, IMAP_PASSWORD)) excludes(consoleLines(engine, id).join('\n'), secret, 'the credentials never appear in the console');

    // The server ends the conversation.
    const second = 'imap-2';
    await engine.rpc('dev.console.open', second, { host: '127.0.0.1', port: imap.port, security: 'none', protocol: 'imap', login: true });
    deepEqual(consoleLines(engine, second), [`i: Connecting to 127.0.0.1:${imap.port} (NOT ENCRYPTED)…`, `s: ${GREETING}`, IMAP_READY], 'any server can be talked to; without an account there is nothing to log in with');
    await engine.rpc('dev.console.send', second, 'logout');
    await waitFor(() => consoleLines(engine, second).includes('closed: Connection closed.'), 'the console notices that the server hung up', 8000, 10);
    deepEqual(consoleLines(engine, second).slice(3), ['c: c1 logout', 's: * BYE Logging out', 's: c1 OK Logout completed', 'closed: Connection closed.'], 'the end of the conversation');
    await rejects(engine.rpc('dev.console.send', second, 'NOOP'), 'OFFLINE', 'nothing can be sent afterwards');
  });
});

test('an SMTP console greets the server, logs in – hidden – and passes on what is typed', async () => {
  const { engine, account, smtp } = await tools();
  await advanced(engine, async () => {
    const id = 'smtp-1';
    const logins = smtp.logins.length;
    await engine.rpc('dev.console.open', id, { accountId: account.id, protocol: 'smtp', login: true });
    deepEqual(
      consoleLines(engine, id),
      [`i: Connecting to 127.0.0.1:${smtp.port} (NOT ENCRYPTED)…`, 's: 220 mock.test ESMTP ready', 'c: EHLO [127.0.0.1]', 's: 250-mock.test at your service', ...EXTENSIONS.map((e, i) => `s: 250${i === EXTENSIONS.length - 1 ? ' ' : '-'}${e}`), 'c: AUTH PLAIN (credentials hidden)', 's: 235 2.7.0 Authentication successful', SMTP_READY],
      'connecting, greeting and logging in',
    );
    deepEqual(smtp.logins.slice(logins).map((l) => [l.mechanism, l.username, l.password === SMTP_PASSWORD, l.ok]), [['PLAIN', SMTP_USER, true, true]], 'the server got the saved credentials');
    const start = consoleLines(engine, id).length;
    await engine.rpc('dev.console.send', id, 'NOOP');
    await waitFor(() => consoleLines(engine, id).includes('s: 250 2.0.0 OK'), 'the answer to NOOP', 8000, 10);
    await engine.rpc('dev.console.send', id, 'QUIT');
    await waitFor(() => consoleLines(engine, id).includes('closed: Connection closed.'), 'the server hangs up after QUIT', 8000, 10);
    deepEqual(consoleLines(engine, id).slice(start), ['c: NOOP', 's: 250 2.0.0 OK', 'c: QUIT', 's: 221 2.0.0 Bye', 'closed: Connection closed.'], 'SMTP commands are sent as typed');
    for (const secret of secretForms(SMTP_USER, SMTP_PASSWORD)) excludes(consoleLines(engine, id).join('\n'), secret, 'the credentials never appear in the console');

    const plain = 'smtp-2';
    await engine.rpc('dev.console.open', plain, { accountId: account.id, protocol: 'smtp', login: false });
    equal(consoleLines(engine, plain).filter((line) => line.startsWith('c: ')).join('|'), 'c: EHLO [127.0.0.1]', 'without the login only the greeting is sent');
    equal(consoleLines(engine, plain)[consoleLines(engine, plain).length - 1], SMTP_READY, 'and the console is ready');
    await engine.rpc('dev.console.close', plain);
  });
});

test('the console refuses what it should not do: no advanced mode, no target, no such account, too many at once', async () => {
  const { engine, account, imap } = await tools();
  const target = { host: '127.0.0.1', port: imap.port, security: 'none', protocol: 'imap', login: false } as const;
  const commandsBefore = imap.commands.length;
  const refused = await rejects(engine.rpc('dev.console.open', 'off', target), 'REFUSED', 'without advanced mode');
  equal(refused.message, ADVANCED_ONLY, 'the reason');
  deepEqual(consoleLines(engine, 'off'), [], 'nothing happened');
  await advanced(engine, async () => {
    for (const [bad, code, words] of [
      [{ ...target, protocol: 'pop3' }, 'INVALID', 'Invalid target.'],
      [null, 'INVALID', 'Invalid target.'],
      [{ protocol: 'imap', login: false }, 'BAD_REQUEST', 'Enter a server name.'],
      [{ ...target, host: '   ' }, 'BAD_REQUEST', 'Enter a server name.'],
      [{ ...target, host: 'bad host;rm' }, 'BAD_REQUEST', 'This is not a valid server name.'],
      [{ accountId: 'no-such-account', protocol: 'smtp', login: true }, 'NOT_FOUND', 'This account no longer exists.'],
    ] as const) {
      const error = await rejects(engine.rpc('dev.console.open', 'bad', bad as never), code, `refused: ${JSON.stringify(bad)}`);
      equal(error.message, words, 'the reason');
    }
    await rejects(engine.rpc('dev.console.open', 7 as never, target), 'INVALID', 'an id that is no text');
    const nowhere = await closedPort();
    await rejects(engine.rpc('dev.console.open', 'nowhere', { ...target, port: nowhere }), '', 'a server that is not there');
    deepEqual(consoleLines(engine, 'nowhere'), [`i: Connecting to 127.0.0.1:${nowhere} (NOT ENCRYPTED)…`], 'the attempt is shown');
    await rejects(engine.rpc('dev.console.send', 'nowhere', 'NOOP'), 'OFFLINE', 'and leaves no console behind');

    for (let i = 1; i <= 8; i++) await engine.rpc('dev.console.open', `many-${i}`, target);
    const tooMany = await rejects(engine.rpc('dev.console.open', 'many-9', target), 'LIMIT', 'a ninth console');
    equal(tooMany.message, 'Too many consoles are open. Close one first.', 'the reason');
    await engine.rpc('dev.console.open', 'many-3', { accountId: account.id, protocol: 'imap', login: false });
    deepEqual(consoleLines(engine, 'many-3').filter((line) => line.startsWith('closed') || line.startsWith('i: Connecting')), [`i: Connecting to 127.0.0.1:${imap.port} (NOT ENCRYPTED)…`, 'closed: Connection closed.', `i: Connecting to 127.0.0.1:${imap.port} (NOT ENCRYPTED)…`], 'opening a console again replaces its connection');
    for (let i = 1; i <= 8; i++) await engine.rpc('dev.console.close', `many-${i}`);
    await engine.rpc('dev.console.open', 'many-9', target);
    await engine.rpc('dev.console.close', 'many-9');
    equal(imap.commands.length, commandsBefore, 'none of this sent a command to the server');
  });
  // Unencrypted connections belong to the advanced mode alone.
  await rejects(engine.rpc('dev.console.open', 'late', target), 'REFUSED', 'after the mode was switched off again');
});

/* ------------------------------------------------------------------ */
/* DNS                                                                  */
/* ------------------------------------------------------------------ */

group('Developer tools – the DNS check');

test('only real domain names are looked up', async () => {
  const { engine } = await tools();
  await withFakeDns({}, async (asked) => {
    for (const input of ['', '   ', 'localhost', 'bad domain.example', 'exa_mple.org', 'someone@localhost', 'http://example.org/', '127.0.0.1:25', '[::1]']) deepEqual(await engine.rpc('dev.dns', input), [], `no lookup for ${JSON.stringify(input)}`);
    deepEqual(asked, [], 'the name service was not asked once');
    await rejects(engine.rpc('dev.dns', 5 as never), 'INVALID', 'a domain that is no text');
    await rejects(engine.rpc('dev.dns', null as never), 'INVALID', 'no domain at all');
    await rejects(engine.rpc('dev.dns', `${'a'.repeat(252)}.org`), 'INVALID', 'an endless name');
    deepEqual(asked, [], 'nor for those');
  });
});

test('a well kept domain: every record is found and judged', async () => {
  const { engine } = await tools();
  const fake: FakeDns = {
    mx: {
      'strict.example': [
        { priority: 20, exchange: 'backup.strict.example' },
        { priority: 5, exchange: 'mx.strict.example' },
      ],
    },
    txt: {
      'strict.example': [['some-verification=1'], ['v=spf1 ', 'ip4:192.0.2.1 -all']],
      '_dmarc.strict.example': [['v=DMARC1; p=reject; rua=mailto:d@strict.example']],
      '_mta-sts.strict.example': [['v=STSv1; id=20260101']],
      '_smtp._tls.strict.example': [['v=TLSRPTv1; rua=mailto:t@strict.example']],
    },
    srv: {
      '_imaps._tcp.strict.example': [{ name: 'imap.strict.example', port: 993, priority: 0, weight: 1 }],
      '_submissions._tcp.strict.example': [{ name: 'smtp.strict.example', port: 465, priority: 0, weight: 1 }],
      // "." says: this service is not offered.
      '_submission._tcp.strict.example': [{ name: '.', port: 0, priority: 0, weight: 0 }],
    },
    a: { 'autoconfig.strict.example': ['192.0.2.9', '192.0.2.10'] },
  };
  await withFakeDns(fake, async (asked) => {
    const records = await engine.rpc('dev.dns', '  Postmaster@Strict.Example. ');
    deepEqual(asked, ['MX strict.example', 'TXT strict.example', 'TXT _dmarc.strict.example', 'TXT _mta-sts.strict.example', 'TXT _smtp._tls.strict.example', 'SRV _imaps._tcp.strict.example', 'SRV _submissions._tcp.strict.example', 'SRV _submission._tcp.strict.example', 'A autoconfig.strict.example'], 'an address is reduced to its domain; nine questions are asked');
    deepEqual(
      records,
      [
        { name: 'strict.example', type: 'MX', values: ['5 mx.strict.example', '20 backup.strict.example'], error: '', verdict: 'good', note: 'Servers that receive mail for this domain.' },
        { name: 'strict.example', type: 'SPF', values: ['v=spf1 ip4:192.0.2.1 -all'], error: '', verdict: 'good', note: 'Strict: mail from other servers is to be rejected (-all).' },
        { name: '_dmarc.strict.example', type: 'DMARC', values: ['v=DMARC1; p=reject; rua=mailto:d@strict.example'], error: '', verdict: 'good', note: 'Forged mail is to be rejected.' },
        { name: '_mta-sts.strict.example', type: 'MTA-STS', values: ['v=STSv1; id=20260101'], error: '', verdict: 'good', note: 'Other servers must use verified TLS when delivering to this domain.' },
        { name: '_smtp._tls.strict.example', type: 'TLS-RPT', values: ['v=TLSRPTv1; rua=mailto:t@strict.example'], error: '', verdict: 'info', note: 'Reports about TLS problems are sent to the domain owner.' },
        { name: '_imaps._tcp.strict.example', type: 'SRV', values: ['imap.strict.example:993'], error: '', verdict: 'info', note: 'IMAP: mail programs find the server automatically.' },
        { name: '_submissions._tcp.strict.example', type: 'SRV', values: ['smtp.strict.example:465'], error: '', verdict: 'info', note: 'Submission (TLS): mail programs find the server automatically.' },
        { name: '_submission._tcp.strict.example', type: 'SRV', values: [], error: '', verdict: 'info', note: 'Optional: lets mail programs find the submission (starttls) server automatically.' },
        { name: 'autoconfig.strict.example', type: 'A', values: ['192.0.2.9', '192.0.2.10'], error: '', verdict: 'info', note: 'The domain publishes its mail settings for automatic set-up.' },
      ] satisfies DnsRecordSet[],
      'the records, mail servers in the order of their priority',
    );
  });
});

test('a neglected domain: what is missing or wrong is said in plain words', async () => {
  const { engine } = await tools();
  await withFakeDns({ broken: { '_dmarc.bare.example': 'ESERVFAIL' } }, async () => {
    const records = await engine.rpc('dev.dns', 'bare.example');
    deepEqual(
      records.map((r) => [r.type, r.values, r.verdict, r.error, r.note]),
      [
        ['MX', [], 'bad', 'no record', 'Without an MX record the domain cannot receive mail reliably.'],
        ['SPF', [], 'bad', 'no record', 'No SPF record: any server may claim to send mail for this domain.'],
        ['DMARC', [], 'bad', 'queryTXT ESERVFAIL _dmarc.bare.example', 'No DMARC record: receivers cannot tell forged sender addresses from real ones.'],
        ['MTA-STS', [], 'info', 'no record', 'Optional: would force other servers to deliver over verified TLS.'],
        ['TLS-RPT', [], 'info', 'no record', 'Optional: reports about failed TLS deliveries.'],
        ['SRV', [], 'info', 'no record', 'Optional: lets mail programs find the imap server automatically.'],
        ['SRV', [], 'info', 'no record', 'Optional: lets mail programs find the submission (tls) server automatically.'],
        ['SRV', [], 'info', 'no record', 'Optional: lets mail programs find the submission (starttls) server automatically.'],
        ['A', [], 'info', 'no record', 'Optional: a place to publish mail settings for automatic set-up.'],
      ],
      'nothing is published; a failing name server is told apart from a missing record',
    );
  });
  const judge = async (txt: string[][], dmarc: string[][] = [], mx = [{ priority: 10, exchange: 'mx.judge.example' }]): Promise<Record<string, [string, string, string[]]>> =>
    withFakeDns({ mx: { 'judge.example': mx }, txt: { 'judge.example': txt, '_dmarc.judge.example': dmarc } }, async () => Object.fromEntries((await engine.rpc('dev.dns', 'judge.example')).map((r) => [r.type, [r.verdict, r.note, r.values] as [string, string, string[]]])));
  deepEqual((await judge([['v=spf1 -all']])).SPF.slice(0, 2), ['good', 'No server may send mail in the name of this domain (-all with nothing allowed).'], 'a domain that sends no mail');
  deepEqual((await judge([['v=spf1 include:_spf.judge.example ~all']])).SPF.slice(0, 2), ['good', 'Mail from other servers is to be treated as suspicious (~all).'], 'soft fail');
  deepEqual((await judge([['v=spf1 +all']])).SPF.slice(0, 2), ['bad', 'Allows every server on the Internet to send for this domain (+all).'], 'everybody may send');
  deepEqual((await judge([['v=spf1 mx ?all']])).SPF.slice(0, 2), ['warn', 'Does not say what to do with mail from other servers (no -all or ~all).'], 'no decision');
  deepEqual((await judge([['v=spf1 mx -all'], ['v=spf1 a -all']])).SPF, ['bad', 'More than one SPF record: receivers treat that as an error.', ['v=spf1 mx -all', 'v=spf1 a -all']], 'two records');
  deepEqual((await judge([['V=SPF1 mx -ALL']])).SPF.slice(0, 1), ['good'], 'capitals do not matter');
  deepEqual((await judge([['v=spf10 -all'], ['not v=spf1 -all']])).SPF.slice(0, 1), ['bad'], 'something that only looks like a record');
  deepEqual((await judge([], [['v=DMARC1; p=quarantine']])).DMARC.slice(0, 2), ['good', 'Forged mail is to go to the junk folder.'], 'quarantine');
  deepEqual((await judge([], [['v=DMARC1; p=none']])).DMARC.slice(0, 2), ['warn', 'Forgeries are only reported, not stopped (p=none).'], 'reports only');
  deepEqual((await judge([], [['v=DMARC1; sp=reject']])).DMARC.slice(0, 2), ['bad', 'The DMARC record names no valid policy (p=reject, quarantine or none), so receivers treat it as if there were none.'], 'a record without a policy is called what it is');
  deepEqual((await judge([], [], [{ priority: 0, exchange: '' }])).MX, ['info', 'The domain declares that it accepts no mail at all (null MX).', ['0 .']], 'a domain that takes no mail says so with a null MX');
});

/* ------------------------------------------------------------------ */
/* Looking into a message                                               */
/* ------------------------------------------------------------------ */

group('Developer tools – the analysis of a message');

const ANALYSED = [
  'Return-Path: <alice@sender.example>',
  'Received: by localhost (internal delivery)',
  'Received: from mx.receiver.example (mx.receiver.example [198.51.100.2])',
  '\tby imap.receiver.example (Dovecot) with LMTP id xyz',
  '\tfor <me@example.org>; Mon, 5 Jan 2026 10:00:09 +0000',
  'Received: from mail.sender.example (mail.sender.example [203.0.113.7])',
  '\t(using TLSv1.3 with cipher TLS_AES_256_GCM_SHA384 (256/256 bits)',
  '\t key-exchange X25519 server-signature RSA-PSS (2048 bits) server-digest SHA256)',
  '\t(No client certificate requested)',
  '\tby mx.receiver.example (Postfix) with ESMTPS id 4ABCDEF',
  '\tfor <me@example.org>; Mon, 5 Jan 2026 10:00:05 +0000 (UTC)',
  'Received: from laptop.local (unknown [192.0.2.55])',
  '\tby mail.sender.example (Postfix) with ESMTPSA id 1234',
  '\tfor <me@example.org>; Mon, 5 Jan 2026 10:00:00 +0000',
  'Authentication-Results: mx.receiver.example;',
  '\tdkim=pass header.d=sender.example header.s=sel;',
  '\tspf=pass smtp.mailfrom=alice@sender.example;',
  '\tdmarc=fail (p=reject) header.from=sender.example',
  'Received-SPF: pass (mx.receiver.example: domain of alice@sender.example designates 203.0.113.7 as permitted sender)',
  'From: Alice <alice@sender.example>',
  'To: me@example.org',
  'Subject: =?UTF-8?Q?Gr=C3=BC=C3=9Fe?=',
  'Date: Mon, 5 Jan 2026 10:00:00 +0000',
  'Message-ID: <analyse-1@sender.example>',
  'MIME-Version: 1.0',
  'Content-Type: multipart/mixed; boundary="outer"',
  '',
  '--outer',
  'Content-Type: multipart/alternative; boundary="inner"',
  '',
  '--inner',
  'Content-Type: text/plain; charset=UTF-8',
  'Content-Transfer-Encoding: quoted-printable',
  '',
  'Hello',
  '--inner',
  'Content-Type: text/html; charset=utf-8',
  '',
  '<p>Hello</p>',
  '--inner--',
  '--outer',
  'Content-Type: application/pdf; name="report.pdf"',
  'Content-Disposition: attachment; filename="report.pdf"',
  'Content-Transfer-Encoding: BASE64',
  '',
  'JVBERi0xLjQK',
  '--outer--',
  '',
].join('\r\n');

const analysing = lazy(async () => {
  const engine = await unlockedEngine('analyse');
  const account = await addAccount(engine);
  return { engine, account };
});

function outline(node: MimeNode): unknown {
  return [node.part, node.type, node.encoding, node.charset, node.disposition, node.filename, ...node.children.map(outline)];
}

test('the analysis shows the headers, the way the message took, what the servers checked and how it is built', async () => {
  const { engine, account } = await analysing();
  const ref = await seedMessage(engine, account.id, 'INBOX', 501, ANALYSED);
  const analysis = await engine.rpc('mail.analyse', ref);

  equal(analysis.size, Buffer.byteLength(ANALYSED), 'the size of the message');
  equal(analysis.source, ANALYSED, 'its source, byte for byte');
  equal(analysis.sourceTruncated, false, 'all of it');
  deepEqual(analysis.headers.map((h) => h.name), ['Return-Path', 'Received', 'Received', 'Received', 'Received', 'Authentication-Results', 'Received-SPF', 'From', 'To', 'Subject', 'Date', 'Message-ID', 'MIME-Version', 'Content-Type'], 'every header in its order');
  equal(analysis.headers.find((h) => h.name === 'Subject')!.value, 'Grüße', 'encoded words are shown decoded');
  equal(analysis.headers[2].value, 'from mx.receiver.example (mx.receiver.example [198.51.100.2]) by imap.receiver.example (Dovecot) with LMTP id xyz for <me@example.org>; Mon, 5 Jan 2026 10:00:09 +0000', 'folded headers are shown on one line');

  const start = Date.UTC(2026, 0, 5, 10, 0, 0);
  deepEqual(
    analysis.hops.map((hop) => [hop.from, hop.by, hop.with, hop.time, hop.delay, hop.tls]),
    [
      ['laptop.local (unknown [192.0.2.55])', 'mail.sender.example (Postfix)', 'ESMTPSA', start, 0, true],
      ['mail.sender.example (mail.sender.example [203.0.113.7]) (using TLSv1.3 with cipher TLS_AES_256_GCM_SHA384 (256/256 bits) key-exchange X25519 server-signature RSA-PSS (2048 bits) server-digest SHA256) (No client certificate requested)', 'mx.receiver.example (Postfix)', 'ESMTPS', start + 5000, 5, true],
      ['mx.receiver.example (mx.receiver.example [198.51.100.2])', 'imap.receiver.example (Dovecot)', 'LMTP', start + 9000, 4, false],
      ['', 'localhost (internal delivery)', '', 0, 0, false],
    ],
    'the hops, oldest first: who handed the message to whom, how, when, how long it took and whether the hop was encrypted',
  );
  equal(analysis.hops[1].raw, analysis.headers[3].value, 'each hop keeps its header');

  deepEqual(
    analysis.auth,
    [
      { method: 'dkim', result: 'pass', detail: 'header.d=sender.example header.s=sel' },
      { method: 'spf', result: 'pass', detail: 'smtp.mailfrom=alice@sender.example' },
      { method: 'dmarc', result: 'fail', detail: '(p=reject) header.from=sender.example' },
    ],
    'what the receiving server checked',
  );

  deepEqual(
    outline(analysis.structure!),
    ['root', 'multipart/mixed', '7bit', '', '', '', ['1', 'multipart/alternative', '7bit', '', '', '', ['1.1', 'text/plain', 'quoted-printable', 'utf-8', '', ''], ['1.2', 'text/html', '7bit', 'utf-8', '', '']], ['2', 'application/pdf', 'base64', '', 'attachment', 'report.pdf']],
    'the parts of the message with their numbers, types, encodings and names',
  );
  const leaves = [analysis.structure!.children[0].children[0], analysis.structure!.children[0].children[1], analysis.structure!.children[1]];
  deepEqual(leaves.map((leaf) => leaf.size), ['Hello'.length, '<p>Hello</p>'.length, 'JVBERi0xLjQK'.length], 'and their sizes as transferred – the line break before a boundary is not part of the part');
  equal(analysis.structure!.size, ANALYSED.length - ANALYSED.indexOf('--outer'), 'a container counts everything between its header and the end');
  assert(analysis.filterTrace !== null && Array.isArray(analysis.filterTrace.rules) && analysis.filterTrace.rules.length > 0, 'what the filters made of the message is part of it');
  const forged = analysis.filterTrace.rules.flatMap((rule) => rule.conditions).filter((condition) => /DMARC/i.test(condition.label));
  assert(forged.length > 0, 'the filters looked at the DMARC result too');
});

test('a message without an authentication header shows the SPF line of the server; a huge source is cut for display', async () => {
  const { engine, account } = await analysing();
  const plain = ['Received-SPF: SoftFail (mx.example: transitioning domain of bob@else.example does not designate 198.51.100.9 as permitted sender) client-ip=198.51.100.9', 'From: bob@else.example', 'To: me@example.org', 'Subject: plain', 'Date: Mon, 5 Jan 2026 11:00:00 +0000', 'Message-ID: <analyse-2@else.example>', '', 'Just text.', ''].join('\r\n');
  const small = await engine.rpc('mail.analyse', await seedMessage(engine, account.id, 'INBOX', 502, plain));
  deepEqual(small.auth, [{ method: 'spf', result: 'softfail', detail: '(mx.example: transitioning domain of bob@else.example does not designate 198.51.100.9 as permitted sender) client-ip=198.51.100.9' }], 'the SPF result');
  deepEqual(small.hops, [], 'no hops without Received lines');
  deepEqual(outline(small.structure!), ['root', 'text/plain', '7bit', '', '', ''], 'a single part');
  equal(small.structure!.size, 'Just text.\r\n'.length, 'with the size of the text');

  const huge = `${plain}${`${'x'.repeat(76)}\r\n`.repeat(8000)}`;
  const large = await engine.rpc('mail.analyse', await seedMessage(engine, account.id, 'INBOX', 503, huge));
  deepEqual([large.size, large.sourceTruncated, large.source.length], [Buffer.byteLength(huge), true, 512 * 1024], 'the size is the real one, the source is cut at 512 KB and says so');
  equal(large.source, huge.slice(0, 512 * 1024), 'the beginning of the message');

  await rejects(engine.rpc('mail.analyse', { accountId: account.id, folder: 'INBOX', uid: 0 }), 'INVALID', 'a message that cannot exist');
  await rejects(engine.rpc('mail.analyse', null as never), 'INVALID', 'no message at all');
});

test('Received lines of the usual mail servers are read; odd ones do no harm', () => {
  const hops = parseReceived([
    { name: 'Received', value: 'from [10.0.0.5] (helo=client.example) by smtp.example with esmtpsa (TLS1.3) tls TLS_AES_256_GCM_SHA384 (Exim 4.98) (envelope-from <a@client.example>) id 1abc-00; Tue, 06 Jan 2026 09:00:10 +0100' },
    { name: 'received', value: 'from a.example by b.example via TCP with HTTP id 9; Tue, 6 Jan 2026 07:00:00 +0000' },
    { name: 'Received', value: 'from x.example (x.example. [2001:db8::1]) by y.example with ESMTP id 77 (version=TLS1_3 cipher=TLS_AES_128_GCM_SHA256 bits=128/128); not a date' },
    { name: 'Received', value: '' },
    { name: 'X-Received', value: 'from elsewhere by nowhere; Tue, 6 Jan 2026 06:00:00 +0000' },
  ]);
  deepEqual(
    hops.map((hop) => [hop.from, hop.by, hop.with, hop.time ? new Date(hop.time).toISOString() : '', hop.delay, hop.tls]),
    [
      ['', '', '', '', 0, false],
      ['x.example (x.example. [2001:db8::1])', 'y.example', 'ESMTP', '', 0, true],
      ['a.example', 'b.example', 'HTTP', '2026-01-06T07:00:00.000Z', 0, false],
      ['[10.0.0.5] (helo=client.example)', 'smtp.example', 'esmtpsa (TLS1.3) tls TLS_AES_256_GCM_SHA384 (Exim 4.98) (envelope-from <a@client.example>)', '2026-01-06T08:00:10.000Z', 3610, true],
    ],
    'oldest first; a hop without a readable date has no time and no delay; only real Received headers count',
  );
});
