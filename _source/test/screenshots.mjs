// Mailfish – screenshots for the README and the documentation.
//
// Drives the real application window with Playwright and photographs it:
//   node test/screenshots.mjs [--keep] [--only=<name>[,<name>…]]
//
// The pictures go to ../_screenshots and are copied to ../docs/mkdocs/docs/screenshots.
//
// What is shown is a made-up world: the demo messages of demo-mail.mjs are put into the two test
// mailboxes of test/.accounts.json and removed again afterwards, the accounts appear under
// example.org addresses, and everything that would identify the real server – host names,
// addresses, IP numbers, certificate fingerprints – is replaced on screen before a picture is
// taken. A picture in which one of them is still found is not saved.
//
// Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
import dns from 'node:dns/promises';
import { copyFile, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { accountInput, activeTab, imapLogin, launchApp, loadAccounts, makeThunderbirdProfile, modal, openVault, root, row, section, sleep, until } from './app-driver.mjs';
import { cleanup, connect, DEMO_FOLDERS, demoMessages, ME, seed } from './demo-mail.mjs';

const args = process.argv.slice(2);
const keep = args.includes('--keep');
const only = args.find((a) => a.startsWith('--only='))?.slice(7).split(',');
const repo = path.resolve(root, '..');
const outDir = path.join(repo, '_screenshots');
const docsDir = path.join(repo, 'docs', 'mkdocs', 'docs', 'screenshots');
const MASTER = 'Seven-Herons-Over-Lindholm-42';
const WORK = { name: 'Anna Lindqvist', address: 'anna.lindqvist@northwind-studio.example' };

const config = loadAccounts();
if (!config || config.accounts.length < 2) {
  console.error('test/.accounts.json with two mailboxes is needed (copy accounts.example.json).');
  process.exit(1);
}

/* ------------------------------------------------------------------ */
/* What must not appear in a picture                                    */
/* ------------------------------------------------------------------ */

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const baseDomain = (host) => host.toLowerCase().split('.').slice(-2).join('.');
const secrets = new Set();
const domains = new Set();
/** The day the certificate of the real server ends: with it, the server could be looked up in the public certificate logs. */
let certificateEnd = null;
const note = (value) => typeof value === 'string' && value.trim().length >= 4 && secrets.add(value.trim().toLowerCase());
const noteHost = (host) => {
  if (!host || !/[a-z]/i.test(host) || !host.includes('.')) return;
  note(host);
  domains.add(baseDomain(host));
};

async function collectSecrets() {
  const quiet = (promise) => promise.catch(() => []);
  const hosts = new Set([config.host]);
  for (const account of config.accounts) {
    note(account.email);
    note(account.username);
    const domain = account.email.split('@')[1];
    noteHost(domain);
    for (const prefix of ['', 'mail.', 'imap.', 'smtp.', 'autoconfig.', 'autodiscover.']) hosts.add(prefix + domain);
    for (const mx of await quiet(dns.resolveMx(domain))) hosts.add(mx.exchange);
    for (const service of ['_imaps._tcp.', '_submissions._tcp.', '_submission._tcp.', '_imap._tcp.']) for (const srv of await quiet(dns.resolveSrv(service + domain))) hosts.add(srv.name);
    for (const txt of [...(await quiet(dns.resolveTxt(domain))), ...(await quiet(dns.resolveTxt(`_dmarc.${domain}`)))]) {
      for (const token of txt.join('').split(/\s+/)) {
        const value = token.replace(/^[+~?-]?(ip4|ip6|include|a|mx|redirect|exists|rua|ruf)[:=]/i, '').replace(/^mailto:/i, '');
        if (value !== token) {
          if (/^[0-9a-f:.]+(\/\d+)?$/i.test(value)) note(value.split('/')[0]);
          else if (value.includes('@')) noteHost(value.split('@')[1]);
          else noteHost(value);
        }
      }
    }
  }
  for (const host of [...hosts]) {
    noteHost(host);
    for (const address of await quiet(dns.resolve4(host))) note(address);
    for (const address of await quiet(dns.resolve6(host))) note(address);
    for (const ptr of await quiet(dns.resolveCname(host))) noteHost(ptr);
  }
  // Every name the certificate of the server is valid for.
  await new Promise((resolve) => {
    const socket = tls.connect({ host: config.host, port: config.imapPort ?? 993, servername: config.host, rejectUnauthorized: false }, () => {
      const cert = socket.getPeerCertificate();
      for (const name of String(cert.subjectaltname ?? '').split(',')) noteHost(name.trim().replace(/^DNS:/, '').replace(/^\*\./, ''));
      noteHost(String(cert.subject?.CN ?? '').replace(/^\*\./, ''));
      if (cert.valid_to) certificateEnd = new Date(cert.valid_to);
      socket.end();
      resolve();
    });
    socket.on('error', resolve);
    socket.setTimeout(8000, () => socket.destroy() && resolve());
  });
  for (const domain of domains) note(domain);
  for (const harmless of ['example.org', 'example.com', 'example.net', 'localhost']) secrets.delete(harmless);
}

/** [pattern, flags, replacement] – applied in this order to every text on screen. */
function maskRules() {
  const rules = [];
  // Where this run keeps its data says who is logged in to this computer: a picture shows the place of a normal installation.
  const shownData = 'C:\\Users\\Anna\\AppData\\Roaming\\Mailfish\\data';
  for (const [real, shown] of [
    [dataDir, shownData],
    [work, 'C:\\Users\\Anna\\AppData\\Roaming\\Mailfish'],
    [os.tmpdir(), 'C:\\Users\\Anna\\AppData\\Local\\Temp'],
    [os.homedir(), 'C:\\Users\\Anna'],
  ]) {
    rules.push([esc(real), 'gi', shown]);
    rules.push([esc(real.replace(/\\/g, '/')), 'gi', shown.replace(/\\/g, '/')]);
  }
  rules.push(['Set on the command line or by environment variable', 'g', 'Default location in your Windows profile']);
  config.accounts.forEach((account, index) => {
    const shown = index === 0 ? ME.address : WORK.address;
    rules.push([esc(account.email), 'gi', shown]);
    if (account.username && account.username !== account.email) rules.push([esc(account.username), 'gi', shown.split('@')[0]]);
  });
  for (const domain of [...domains].sort((a, b) => b.length - a.length)) {
    rules.push([`(?:[a-z0-9_-]+\\.)+${esc(domain)}`, 'gi', 'mail.example.org']);
    rules.push([esc(domain), 'gi', 'example.org']);
  }
  for (const value of [...secrets].filter((s) => /^[0-9.]+$/.test(s))) rules.push([esc(value), 'g', '203.0.113.20']);
  for (const value of [...secrets].filter((s) => /^[0-9a-f:]+$/i.test(s) && s.includes(':'))) rules.push([esc(value), 'gi', '2001:db8::20']);
  if (certificateEnd) {
    const two = (n) => String(n).padStart(2, '0');
    for (const [y, m, d] of [
      [certificateEnd.getFullYear(), certificateEnd.getMonth() + 1, certificateEnd.getDate()],
      [certificateEnd.getUTCFullYear(), certificateEnd.getUTCMonth() + 1, certificateEnd.getUTCDate()],
    ]) {
      const forms = [[`${two(m)}/${two(d)}/${y}`, `03/31/${y}`], [`${y}-${two(m)}-${two(d)}`, `${y}-03-31`]];
      for (const [real, shown] of forms) {
        rules.push([esc(real), 'g', shown]);
        secrets.add(real);
      }
    }
    rules.push(['valid for another \\d+ days', 'g', 'valid for another 80 days']);
  }
  rules.push(['UIDVALIDITY \\d+', 'g', 'UIDVALIDITY 1700000000']);
  rules.push(['(?:[0-9A-Fa-f]{2}:){15,}[0-9A-Fa-f]{2}', 'g', '5B:1F:A0:7C:33:E2:94:0D:6A:C8:71:BE:25:F9:4E:10:D3:86:2B:7F:A4:19:C0:5E:38:92:6D:F1:0B:E7:44:AC']);
  rules.push(['\\b[0-9a-f]{64}\\b', 'gi', '5b1fa07c33e2940d6ac871be25f94e10d3862b7fa419c05e38926df10be744ac']);
  return rules;
}

/* ------------------------------------------------------------------ */
/* The made-up world                                                    */
/* ------------------------------------------------------------------ */

const now = Date.now();
const hours = (n) => new Date(now - n * 3_600_000);
const person = (name, address) => ({ name, address });

/** A second, smaller mailbox: the "Work" account. */
function workMessages() {
  const to = [WORK];
  return [
    {
      folder: 'INBOX',
      from: person('Ingrid Solheim', 'ingrid.solheim@northwind-studio.example'),
      to,
      subject: 'Sprint review moved to Thursday, 10:00',
      date: hours(1.4),
      text: 'Hi Anna,\n\nthe sprint review moves to Thursday at 10:00 – the client can only join then. Same room, same agenda.\n\nIngrid',
      auth: 'mx.northwind-studio.example; spf=pass; dkim=pass; dmarc=pass',
    },
    {
      folder: 'INBOX',
      from: person('Build server', 'ci@northwind-studio.example'),
      to,
      subject: '[ci] website-relaunch #482 passed',
      date: hours(5),
      seen: true,
      text: 'Pipeline #482 for branch main passed in 6 min 12 s.\n\n  lint      ok\n  test      ok  (1 284 tests)\n  build     ok\n  deploy    staging',
      headers: { 'List-Id': 'CI notifications <ci.northwind-studio.example>' },
      auth: 'mx.northwind-studio.example; spf=pass; dkim=pass; dmarc=pass',
    },
    {
      folder: 'INBOX',
      from: person('Pavel Novák', 'pavel.novak@northwind-studio.example'),
      to,
      subject: 'Accessibility audit – findings',
      date: hours(27),
      seen: true,
      keywords: ['$label1'],
      html: '<p>Hi Anna,</p><p>the audit is done. Three things need attention before launch:</p><ol><li>Contrast of the secondary buttons (3.8 : 1, we need 4.5 : 1)</li><li>Focus order in the booking form</li><li>Missing alternative texts in the gallery</li></ol><p>Full report attached.</p><p>Pavel</p>',
      attachments: [{ filename: 'accessibility-audit.pdf', content: Buffer.from('%PDF-1.4\n% demo\n'), contentType: 'application/pdf' }],
      auth: 'mx.northwind-studio.example; spf=pass; dkim=pass; dmarc=pass',
    },
    {
      folder: 'INBOX',
      from: person('Helpdesk', 'helpdesk@northwind-studio.example'),
      to,
      subject: 'Your new laptop is ready for pick-up',
      date: hours(52),
      seen: true,
      text: 'Hello Anna,\n\nyour new laptop is set up. Please bring the old one when you pick it up – room 2.14, any day before 16:00.\n\nHelpdesk',
      auth: 'mx.northwind-studio.example; spf=pass; dkim=pass; dmarc=pass',
    },
  ];
}

const CONTACTS = [
  ['Mira', 'Okafor', 'mira@okafor-design.example', 'Okafor Design', 'Design lead', '+49 30 5550 142', ['Projects'], true, 'Prefers calls before 10:00. Website relaunch: design and timeline.'],
  ['Jonas', 'Weber', 'jonas.weber@example.com', '', '', '+49 171 5550 118', ['Friends'], true, 'Lunch on Fridays, Café Linden.'],
  ['Lea', 'Brandt', 'lea.brandt@example.net', '', '', '+49 160 5550 177', ['Friends', 'Hiking'], false, ''],
  ['Tomás', 'Herrera', 'tomas@herrera-consulting.example', 'Herrera Consulting', 'Lawyer', '+34 91 555 01 62', ['Projects'], false, 'Maintenance agreement.'],
  ['Ingrid', 'Solheim', 'ingrid.solheim@northwind-studio.example', 'Northwind Studio', 'Project manager', '+47 22 55 50 31', ['Work'], true, ''],
  ['Pavel', 'Novák', 'pavel.novak@northwind-studio.example', 'Northwind Studio', 'Accessibility', '+420 2 5550 0193', ['Work'], false, ''],
  ['Aiko', 'Tanaka', 'aiko.tanaka@example.org', 'Tanaka Print', 'Owner', '+81 3 5550 0147', ['Suppliers'], false, 'Business cards and flyers.'],
  ['Samuel', 'Adeyemi', 'samuel.adeyemi@example.com', 'Kestrel Hosting', 'Support', '+44 20 7946 0155', ['Suppliers'], false, ''],
  ['Greta', 'Lindqvist', 'greta.lindqvist@example.net', '', '', '+46 8 5550 0126', ['Family'], true, ''],
  ['Noor', 'Haddad', 'noor.haddad@example.org', 'Stadtbibliothek', 'Librarian', '+49 30 5550 199', [], false, ''],
];

function contactInput(bookId, [firstName, lastName, email, organization, title, phone, categories, favorite, notes]) {
  return {
    bookId,
    fullName: `${firstName} ${lastName}`,
    prefix: '',
    firstName,
    middleName: '',
    lastName,
    suffix: '',
    nickname: '',
    organization,
    department: '',
    title,
    emails: [{ value: email, type: organization ? 'work' : 'home', pref: true }],
    phones: phone ? [{ value: phone, type: 'cell', pref: true }] : [],
    addresses: firstName === 'Mira' ? [{ type: 'work', street: 'Lindenallee 14', city: 'Berlin', region: '', postalCode: '10115', country: 'Germany' }] : [],
    urls: firstName === 'Mira' ? [{ value: 'https://okafor-design.example', type: 'work', pref: true }] : [],
    birthday: firstName === 'Jonas' ? '1988-03-14' : '',
    anniversary: '',
    notes,
    categories,
    favorite,
  };
}

/* ------------------------------------------------------------------ */

const work = await mkdtemp(path.join(os.tmpdir(), 'mailfish-shots-'));
const dataDir = path.join(work, 'data');
const debugDir = path.join(work, 'debug');
await mkdir(outDir, { recursive: true });
await mkdir(debugDir, { recursive: true });

async function removeTestMail(index) {
  const client = connect(imapLogin(config, index));
  await client.connect();
  try {
    for (const folder of await client.list()) {
      if (folder.flags?.has('\\Noselect')) continue;
      const lock = await client.getMailboxLock(folder.path);
      try {
        const found = await client.search({ header: { subject: '[mailfish-test ' } }, { uid: true });
        if (found && found.length) await client.messageDelete(found, { uid: true });
      } finally {
        lock.release();
      }
    }
  } finally {
    await client.logout().catch(() => undefined);
  }
}

let session = null;
const taken = [];
const problems = [];

try {
  console.log('› finding out what must not be shown');
  await collectSecrets();
  // The profile folder of whoever runs this must not be in a picture either.
  for (const dir of [os.homedir(), os.tmpdir()]) for (const form of [dir, dir.replace(/\\/g, '/')]) secrets.add(form.toLowerCase());
  const rules = maskRules();
  console.log(`  ${secrets.size} names and numbers of the real server are masked`);

  console.log('› filling the mailboxes with the demo messages');
  for (const index of [0, 1]) {
    await removeTestMail(index).catch(() => undefined);
    await cleanup(imapLogin(config, index)).catch(() => undefined);
  }
  const all = demoMessages(now);
  const hostile = all.filter((m) => m.subject.startsWith('Action required'));
  await seed(imapLogin(config, 0), { now, messages: all.filter((m) => !hostile.includes(m)) });
  await seed(imapLogin(config, 1), { now, messages: workMessages(), folders: false });

  const appData = path.join(work, 'app-data');
  await makeThunderbirdProfile(path.join(appData, 'Thunderbird'), 'anna@hiking.example');
  session = await launchApp({ dataDir, size: [1440, 900], appData });
  const { page, rpc } = session;

  let hiddenFolders = [];
  /** Replaces what must not be shown and reports what is still there. */
  const mask = () =>
    page.evaluate(
      ([maskRules, forbidden, hidden]) => {
        const apply = (text) => {
          let out = text;
          for (const [pattern, flags, replacement] of maskRules) out = out.replace(new RegExp(pattern, flags), replacement);
          return out;
        };
        const seen = [];
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          // The links of the About page name the author's own public website: that is not a secret of the test server.
          if (node.parentElement?.closest('.about-links')) continue;
          const text = apply(node.nodeValue ?? '');
          if (text !== node.nodeValue) node.nodeValue = text;
          seen.push(text);
        }
        for (const el of document.querySelectorAll('input, textarea, select')) {
          if (el.type === 'password') {
            // Not even the length of a real password is shown.
            if (el.value) el.value = 'x'.repeat(14);
            continue;
          }
          const text = apply(el.value ?? '');
          if (text !== el.value) el.value = text;
          seen.push(text);
        }
        for (const el of document.querySelectorAll('[title], [aria-label], [placeholder]')) {
          for (const name of ['title', 'aria-label', 'placeholder']) {
            const value = el.getAttribute(name);
            if (value && apply(value) !== value) el.setAttribute(name, apply(value));
          }
        }
        // Folders that only this particular server has would be noise in a picture.
        for (const el of document.querySelectorAll('.mail-folder')) if (hidden.includes((el.querySelector('.folder-name')?.textContent ?? '').trim())) el.style.display = 'none';
        const haystack = seen.join('\n').toLowerCase();
        return forbidden.filter((secret) => haystack.includes(secret));
      },
      [rules, [...secrets], hiddenFolders],
    );

  async function shot(name, options = {}) {
    if (only && !only.includes(name)) return;
    await sleep(options.wait ?? 450);
    const left = await mask();
    if (left.length) {
      // Never name the leak in the output: the output may be pasted somewhere.
      problems.push(`${name}: ${left.length} name(s) of the real server were still on screen – picture not saved`);
      await page.screenshot({ path: path.join(debugDir, `leak-${name}.png`) });
      return;
    }
    await page.screenshot({ path: path.join(outDir, `${name}.png`) });
    taken.push(name);
    console.log(`  ${name}.png`);
  }

  /** One picture (or a few that belong together); a failure is reported and the rest goes on. */
  async function step(name, fn) {
    try {
      await fn();
    } catch (err) {
      problems.push(`${name}: ${String(err.message ?? err).split('\n')[0]}`);
      await page.screenshot({ path: path.join(debugDir, `failed-${name}.png`) }).catch(() => undefined);
      // Whatever was open is closed so that the next step starts clean.
      for (let i = 0; i < 4; i++) await page.keyboard.press('Escape').catch(() => undefined);
    }
  }

  const closeModals = async () => {
    for (let i = 0; i < 4 && (await page.locator('.modal, .menu, .palette').count()); i++) {
      await page.keyboard.press('Escape');
      await sleep(200);
    }
  };
  const menuItem = (text) => page.locator('.menu .menu-item', { hasText: text }).first();
  const openMessage = async (subject) => {
    await row(page, subject).click();
    await page.locator('.reader-subject', { hasText: subject.slice(0, 24) }).first().waitFor({ timeout: 30000 });
    await sleep(1400);
  };
  const folderRole = async (accountId, role) => (await rpc('folders.list', accountId)).find((f) => f.role === role)?.path;
  const listOf = async (accountId, folder) => (await rpc('mail.list', { view: { kind: 'folder', accountId, folder }, query: '', scope: 'folder', sort: 'date', ascending: false, conversations: false, offset: 0, limit: 100 })).rows;

  /* ------------------------------------------------------------------ */
  console.log('› first start');
  await page.locator('.lock-card').waitFor({ timeout: 30000 });
  await step('master-password', async () => {
    const fields = page.locator('.lock-card input[type=password]');
    await fields.nth(0).fill(MASTER);
    await fields.nth(1).fill(MASTER);
    await shot('master-password');
  });
  await openVault(page, MASTER);

  await step('account-wizard', async () => {
    await page.locator('text=Add a mail account').first().click();
    await modal(page).waitFor();
    const inputs = modal(page).locator('input');
    await inputs.nth(0).fill(ME.name);
    await inputs.nth(1).fill(config.accounts[0].email);
    await modal(page).locator('input[type=password]').fill(config.accounts[0].password);
    await modal(page).locator('button', { hasText: 'Find the settings' }).click();
    await modal(page).locator('text=Everything works').waitFor({ timeout: 90000 });
    await shot('account-wizard');
    await modal(page).locator('button', { hasText: /^(Cancel|Close)$/ }).first().click();
    await closeModals();
  });

  console.log('› setting up the made-up world');
  const first = await rpc('accounts.save', accountInput(config, 0, { account: 'Personal', name: ME.name, email: ME.address, color: '#2dd4bf' }));
  const second = await rpc('accounts.save', accountInput(config, 1, { account: 'Work', name: WORK.name, email: WORK.address, color: '#f59e0b', organization: 'Northwind Studio' }));
  await until(async () => (await rpc('accounts.status')).filter((s) => s.state === 'online').length === 2, 'both accounts to be online', 90000);
  await until(async () => (await listOf(first.id, 'INBOX')).length >= 12 && (await listOf(second.id, 'INBOX')).length >= 4, 'the inboxes to fill', 90000, 500);

  for (const [keyword, name, color] of [['$label1', 'Important', '#ef4444'], ['$label2', 'Project', '#3b82f6'], ['$label3', 'Travel', '#22c55e'], ['$label4', 'To do', '#f59e0b'], ['$label5', 'Later', '#a855f7']]) await rpc('tags.save', { keyword, name, color }).catch(() => undefined);
  const signature = await rpc('signatures.save', { name: 'Personal', html: '<p>Kind regards<br><strong>Anna Lindqvist</strong><br>Lindholm 7 · 0150 Oslo</p>' });
  await rpc('signatures.save', { name: 'Work', html: '<p>Best wishes<br><strong>Anna Lindqvist</strong> · Northwind Studio<br>+47 22 55 50 30 · northwind-studio.example</p>' });
  for (const [name, shortcut, category, html] of [
    ['Thank you', ';ty', 'Short answers', '<p>Hi {{first_name}},</p><p>thank you for your message – I will get back to you by tomorrow.</p>'],
    ['Meeting proposal', ';meet', 'Appointments', '<p>Hi {{first_name}},</p><p>would {{cursor}} suit you for a short call? Half an hour should be enough.</p>'],
    ['Out of office', ';ooo', 'Short answers', '<p>Hello {{first_name}},</p><p>I am out of the office until Monday and will answer then.</p><p>{{my_name}}</p>'],
    ['Invoice received', ';inv', 'Bookkeeping', '<p>Dear {{name}},</p><p>thank you, the invoice has arrived and will be paid within 14 days.</p>'],
    ['Address', ';addr', 'Details', '<p>Lindholm 7<br>0150 Oslo<br>Norway</p>'],
  ])
    await rpc('snippets.save', { name, shortcut, subject: '', html, category });
  for (const [name, query] of [['Unread with files', 'is:unread has:attachment'], ['From Mira', 'from:mira'], ['Invoices this year', 'subject:invoice newer:365d']]) await rpc('searches.save', { name, query, scope: 'all' }).catch(() => undefined);

  const account = (await rpc('vault.data')).accounts.find((a) => a.id === first.id);
  await rpc('accounts.save', { ...account, identities: account.identities.map((i) => ({ ...i, signatureId: signature.id })), imap: { ...account.imap }, smtp: { ...account.smtp } }).catch(() => undefined);

  const demoNames = new Set(DEMO_FOLDERS.flatMap((name) => name.split('/')));
  hiddenFolders = [...new Set((await rpc('folders.all')).filter((f) => !f.role && !demoNames.has(f.name)).map((f) => f.name))];

  const books = (await rpc('vault.data')).addressBooks;
  const book = books.find((b) => b.kind === 'local' && !b.collected) ?? books[0];
  for (const entry of CONTACTS) await rpc('contacts.save', contactInput(book.id, entry));

  const cond = (field, op, value, extra = {}) => ({ kind: 'condition', id: `c${Math.random().toString(36).slice(2, 9)}`, field, op, value, ...extra });
  const grp = (match, children) => ({ kind: 'group', id: `g${Math.random().toString(36).slice(2, 9)}`, match, children });
  await rpc('filters.save', {
    name: 'Invoices and receipts',
    enabled: true,
    accountIds: [],
    root: grp('all', [grp('any', [cond('subject', 'contains', 'invoice'), cond('subject', 'contains', 'receipt')]), cond('attachmentCount', 'gt', '0')]),
    actions: [{ type: 'tag', keyword: '$label4' }, { type: 'move', folder: 'Receipts' }],
    notes: 'Bookkeeping: everything with an invoice attached goes to Receipts.',
  }).catch(() => null);
  await rpc('filters.save', { name: 'Ferry and train bookings', enabled: true, accountIds: [], root: grp('any', [cond('from', 'contains', 'fjordline'), cond('subject', 'contains', 'booking confirmation')]), actions: [{ type: 'tag', keyword: '$label3' }, { type: 'move', folder: 'Travel' }], notes: '' }).catch(() => undefined);
  await rpc('filters.save', { name: 'Mailing list: dev', enabled: true, accountIds: [], root: grp('all', [cond('subject', 'startsWith', '[dev]')]), actions: [{ type: 'markRead' }, { type: 'silent' }], notes: '' }).catch(() => undefined);

  // The hostile message arrives now, so that the junk rules get to see it.
  await seed(imapLogin(config, 0), { now, messages: hostile, folders: false });
  const junk = await folderRole(first.id, 'junk');
  await until(
    async () => {
      await rpc('folders.sync', first.id, null).catch(() => undefined);
      return [...(await listOf(first.id, 'INBOX')), ...(junk ? await listOf(first.id, junk) : [])].some((r) => r.subject.startsWith('Action required'));
    },
    'the hostile message',
    60000,
    1500,
  ).catch(() => undefined);
  await sleep(2500);

  /* ------------------------------------------------------------------ */
  console.log('› mail');
  await section(page, 'Mail');
  await page.locator('.msg-row').first().waitFor({ timeout: 30000 });

  await step('mail', async () => {
    await openMessage('Website relaunch');
    await shot('mail', { wait: 900 });
  });
  await step('reader-attachments', async () => {
    await page.locator('.attachment-name', { hasText: 'moodboard.png' }).first().click();
    await modal(page).waitFor({ timeout: 8000 });
    await shot('reader-attachments', { wait: 1200 });
    await closeModals();
  });
  await step('reader-privacy', async () => {
    await openMessage('autumn trails');
    await shot('reader-privacy');
  });
  await step('conversation', async () => {
    await openMessage('Lunch on Friday');
    await shot('conversation');
  });
  await step('message-menu', async () => {
    await row(page, 'Contract draft').click({ button: 'right' });
    await page.locator('.menu').waitFor();
    await shot('message-menu');
    await closeModals();
  });
  await step('search', async () => {
    await page.locator('.list-search input').click();
    await page.locator('.list-search input').fill('has:attachment newer:30d -from:hosting');
    await sleep(900);
    await shot('search');
    await page.locator('.list-search input').fill('');
    await page.keyboard.press('Escape');
  });
  await step('junk-warning', async () => {
    await page.locator('.mail-folder', { hasText: /Junk|Spam/i }).first().click();
    await sleep(1200);
    await openMessage('Action required');
    await shot('junk-warning');
  });
  await step('filter-trace', async () => {
    await row(page, 'Action required').click({ button: 'right' });
    await menuItem('Why was this message filtered?').click();
    await modal(page).waitFor();
    await shot('filter-trace', { wait: 1500 });
    await closeModals();
  });
  await step('palette', async () => {
    await page.locator('.mail-folder').first().click();
    await page.keyboard.press('Control+Shift+P');
    await page.locator('.palette').waitFor();
    await page.locator('.palette input').first().fill('mi');
    await shot('palette', { wait: 700 });
    await closeModals();
  });

  await step('folder-list', async () => {
    await page.locator('.sidebar').getByText('All accounts', { exact: true }).first().click({ button: 'right' });
    await page.locator('.menu').waitFor();
    await shot('folder-list');
    await closeModals();
  });
  await step('filter-assistant', async () => {
    await page.locator('.mail-folder[data-folder="INBOX"]').first().click();
    await sleep(800);
    await row(page, 'Contract draft').dragTo(page.locator('.mail-folder[data-folder="Projects"]').first());
    await page.locator('.toast button', { hasText: 'Always move' }).click({ timeout: 20000 });
    await modal(page).locator('.assistant-list').waitFor();
    await sleep(6000); // the note at the bottom has to be gone
    await shot('filter-assistant');
    await closeModals();
  });

  console.log('› writing');
  await step('compose', async () => {
    await page.locator('.sidebar-compose .btn').first().click();
    const composer = activeTab(page).locator('.composer');
    await composer.waitFor();
    const to = composer.locator('.recipient-input').first();
    await to.fill('mira');
    await sleep(700);
    await to.press('Enter');
    await to.fill('jonas');
    await sleep(700);
    await to.press('Enter');
    await composer.locator('.compose-subject').fill('Friday – table is booked');
    await composer.locator('.editor-content').click();
    await page.keyboard.press('Control+Home');
    await page.keyboard.type('Hi both,');
    await page.keyboard.press('Enter');
    await page.keyboard.type('the table at Café Linden is booked for 12:30. Mira, could you bring the printed designs? I would like to go through the timeline once more before the workshop.');
    await page.keyboard.press('Enter');
    await page.keyboard.type('See you there!');
    await shot('compose', { wait: 700 });
    await composer.locator('.composer-toolbar button', { hasText: 'Snippets' }).first().click();
    await page.locator('.menu').waitFor({ timeout: 5000 });
    await shot('compose-snippets');
    await closeModals();
    await composer.locator('button[aria-label="Discard this message"], button[title="Discard this message"]').first().click();
    await sleep(500);
    const confirm = modal(page).locator('button', { hasText: /Discard|Delete/ }).first();
    if (await confirm.count()) await confirm.click();
    await sleep(600);
  });

  console.log('› contacts');
  await step('contacts', async () => {
    await section(page, 'Contacts');
    await page.locator('.contacts-page').waitFor();
    await sleep(800);
    await page.locator('.contacts-page [role=option], .contacts-page .ct-row-name', { hasText: 'Mira Okafor' }).first().click();
    await shot('contacts', { wait: 700 });
  });
  await step('contact-editor', async () => {
    await page.locator('.ct-card-actions button, .ct-detail button', { hasText: 'Edit' }).first().click();
    await modal(page).waitFor();
    await shot('contact-editor', { wait: 600 });
    await closeModals();
  });
  await step('nextcloud', async () => {
    await page.locator('button[aria-label="New address book"], button[title="New address book"]').first().click();
    await menuItem('Nextcloud or CardDAV').click();
    await modal(page).waitFor();
    const fields = modal(page).locator('input:not([type=checkbox]):not([type=radio]):not([type=color])');
    const values = ['https://cloud.example.org', 'anna'];
    for (let i = 0; i < Math.min(await fields.count(), 4); i++) {
      const type = await fields.nth(i).getAttribute('type');
      if (type === 'password') await fields.nth(i).fill('app-password-from-nextcloud');
      else if (values.length) await fields.nth(i).fill(values.shift());
    }
    await shot('nextcloud', { wait: 500 });
    await closeModals();
    const discard = modal(page).locator('button', { hasText: /Discard|Close without|Don.t save/ }).first();
    if (await discard.count()) await discard.click();
    await closeModals();
  });

  console.log('› filters');
  await step('filters', async () => {
    await section(page, 'Filters');
    await page.locator('.filters-page').waitFor();
    await shot('filters', { wait: 900 });
  });
  await step('filter-editor', async () => {
    await page.locator('.filter-rule-main', { hasText: 'Invoices and receipts' }).first().click();
    await modal(page).waitFor();
    await shot('filter-editor', { wait: 700 });
    await closeModals();
    const discard = modal(page).locator('button', { hasText: /Discard|Close without|Don.t save/ }).first();
    if (await discard.count()) await discard.click();
    await closeModals();
  });
  await step('spam-protection', async () => {
    await page.locator('.filter-tabs button', { hasText: /Spam/ }).first().click();
    await shot('spam-protection', { wait: 800 });
    await page.locator('.filter-tabs button').first().click();
  });

  console.log('› protection');
  await step('protection', async () => {
    await section(page, 'How Mailfish protects you');
    await page.locator('.protect-page').waitFor();
    await shot('protection', { wait: 900 });
    await page.locator('button', { hasText: 'Open the test message' }).click();
    await page.locator('.protect-findings li').first().waitFor({ timeout: 15000 });
    await page.locator('.protect-findings').evaluate((el) => el.scrollIntoView({ block: 'end' }));
    await shot('protection-test', { wait: 1200 });
  });

  console.log('› settings');
  await section(page, 'Settings');
  await page.locator('.settings-nav').waitFor();
  const settingsPage = async (label) => {
    await page.locator('.settings-nav').getByText(label, { exact: true }).first().click();
    await sleep(500);
  };
  for (const [label, name] of [
    ['Accounts', 'settings-accounts'],
    ['Appearance', 'settings-appearance'],
    ['Reading & layout', 'settings-reading'],
    ['Privacy', 'settings-privacy'],
    ['Security', 'settings-security'],
    ['Storage', 'settings-storage'],
    ['Keyboard', 'settings-keyboard'],
    ['About Mailfish', 'settings-about'],
  ]) {
    await step(name, async () => {
      await settingsPage(label);
      await shot(name);
    });
  }
  await step('account-editor', async () => {
    await settingsPage('Accounts');
    await page.locator('.settings-body button', { hasText: 'Edit' }).first().click();
    await modal(page).waitFor();
    await modal(page).locator('.account-tab, button', { hasText: /^Servers$/ }).first().click();
    await shot('account-editor', { wait: 700 });
    await closeModals();
  });

  await step('thunderbird-import', async () => {
    await settingsPage('Accounts');
    await page.locator('.settings-body button', { hasText: 'Import from Thunderbird' }).click();
    await page.locator('.import-profile').first().click();
    await page.locator('.import-part').first().waitFor({ timeout: 15000 });
    await shot('thunderbird-import');
    await closeModals();
  });

  console.log('› developer tools');
  await rpc('settings.update', { general: { advancedMode: true } });
  await sleep(600);
  await step('message-analysis', async () => {
    await section(page, 'Mail');
    await page.locator('.mail-folder').first().click();
    await sleep(800);
    await row(page, 'autumn trails').click({ button: 'right' });
    await menuItem('Analyse').click();
    await modal(page).waitFor();
    await shot('message-analysis', { wait: 1500 });
    await closeModals();
  });
  const devTab = async (index) => {
    await page.locator('.dev-tab-label').nth(index).click();
    await sleep(600);
  };
  await step('developer-report', async () => {
    await section(page, 'Developer');
    await page.locator('.dev-page').waitFor();
    await devTab(0);
    await page.locator('.dev-page button', { hasText: 'Run report' }).first().click();
    await until(async () => /STARTTLS|PIPELINING|8BITMIME|SMTP extension/i.test(await page.locator('.dev-body').innerText()), 'the server report', 90000);
    await shot('developer-report', { wait: 1500 });
  });
  await step('developer-log', async () => {
    await devTab(1);
    await shot('developer-log', { wait: 900 });
  });
  await step('developer-console', async () => {
    await devTab(2);
    const connect_ = page.locator('.dev-page button', { hasText: /^Connect/ }).first();
    if (await connect_.count()) await connect_.click();
    await sleep(2500);
    const line = page.locator('.dev-page input[placeholder*="command" i], .dev-page .console-input input, .dev-page input.mono').last();
    if (await line.count()) {
      await line.fill('a1 CAPABILITY');
      await line.press('Enter');
      await sleep(1500);
      await line.fill('a2 NAMESPACE');
      await line.press('Enter');
      await sleep(1500);
    }
    await shot('developer-console', { wait: 600 });
  });
  await step('developer-dns', async () => {
    await devTab(3);
    const domain = page.locator('.dev-domain input, input.dev-domain').first();
    await domain.fill('example.org');
    await domain.press('Enter');
    await sleep(6000);
    await shot('developer-dns', { wait: 600 });
  });
  await rpc('settings.update', { general: { advancedMode: false } });

  console.log('› other looks');
  await step('light-theme', async () => {
    await rpc('settings.update', { appearance: { themeId: 'paper' } });
    await section(page, 'Mail');
    await page.locator('.mail-folder').first().click();
    await openMessage('Photos from the hike');
    await shot('light-theme', { wait: 900 });
    await rpc('settings.update', { appearance: { themeId: 'abyss' } });
  });
  await step('locked', async () => {
    await page.locator('button[aria-label="Lock the vault"], button[title="Lock the vault"]').first().click();
    await page.locator('.lock-card').waitFor({ timeout: 15000 });
    await shot('locked', { wait: 900 });
  });
} catch (err) {
  problems.push(`stopped: ${err.stack ?? err}`);
  if (session) await session.page.screenshot({ path: path.join(debugDir, 'stopped.png') }).catch(() => undefined);
} finally {
  if (session) await session.close();
  console.log('› removing the demo messages');
  for (const index of [0, 1]) {
    await cleanup(imapLogin(config, index)).catch((err) => console.log(`  (cleanup: ${err.message})`));
    await removeTestMail(index).catch(() => undefined);
  }
}

// Pictures of an earlier version that this run did not produce stay; everything taken now is copied to the docs.
await mkdir(docsDir, { recursive: true }).catch(() => undefined);
for (const name of taken) await copyFile(path.join(outDir, `${name}.png`), path.join(docsDir, `${name}.png`)).catch(() => undefined);
console.log(`\n${taken.length} pictures written to ../_screenshots${problems.length ? `, ${problems.length} problem(s):` : ''}`);
for (const problem of problems) console.log(`  ! ${problem}`);
if (keep || problems.length) console.log(`work folder kept: ${work}  (${(await readdir(debugDir)).length} debug pictures)`);
else await rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
process.exit(problems.length ? 1 : 0);
