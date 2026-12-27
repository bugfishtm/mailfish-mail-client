// Mailfish – end-to-end test of the real application window.
//
// Drives Mailfish from the source tree (whatever "npm run build" or a production build left in
// dist/) with Playwright. Usage:
//   node test/e2e.mjs [--keep] [--shots=<dir>]
//
// The first part needs no mail server. The second part logs in to the two test mailboxes of
// test/.accounts.json (copy accounts.example.json; never committed) and is skipped without them.
// It fills the first mailbox with the demo messages of demo-mail.mjs – one of them hostile, with
// every address it tries to reach pointing at a listener of this test – and removes them again.
//
// The packaged program cannot be driven this way – it refuses debugging switches by design.
//
// Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { accountInput, activeTab, imapLogin, launchApp, loadAccounts, makeThunderbirdProfile, modal, netLogTargets, openVault, root, row, section, sleep, until } from './app-driver.mjs';
import { cleanup, connect, seed } from './demo-mail.mjs';

const args = process.argv.slice(2);
const keep = args.includes('--keep');
// --part=local: everything that needs no mail server; --part=server: only the rest. Both can run at the same time.
const part = args.find((a) => a.startsWith('--part='))?.slice(7) ?? 'all';
const shotsDir = path.resolve(args.find((a) => a.startsWith('--shots='))?.slice(8) ?? path.join(root, 'test', '.e2e'));
const MASTER = 'correct horse battery staple';
const RUN = randomBytes(3).toString('hex');
const SUBJECT = `[mailfish-test e2e-${RUN}] sent from the window`;

const work = await mkdtemp(path.join(os.tmpdir(), 'mailfish-e2e-'));
const dataDir = path.join(work, 'data');
const netLog = path.join(work, 'net-log.json');
await mkdir(shotsDir, { recursive: true });
const config = loadAccounts();

let failures = 0;
let passed = 0;
function check(condition, message) {
  if (condition) {
    passed++;
    console.log(`  ok   ${message}`);
  } else {
    failures++;
    console.log(`  FAIL ${message}`);
  }
}

/* A listener that stands in for "the internet": whatever a message makes Mailfish fetch arrives here. */
const hits = [];
const listener = http.createServer((req, res) => {
  hits.push({ url: req.url, headers: req.headers });
  res.writeHead(200, { 'Content-Type': 'image/gif' });
  res.end(Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'));
});
await new Promise((resolve) => listener.listen(0, '127.0.0.1', resolve));
const probe = `http://127.0.0.1:${listener.address().port}`;

async function filesBelow(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await filesBelow(full)));
    else out.push(full);
  }
  return out;
}

/** The files of the data folder that contain one of the texts – in UTF-8 or UTF-16. */
async function readableIn(dir, needles) {
  const found = [];
  for (const file of await filesBelow(dir)) {
    // While the program runs, the browser engine holds a few of its own files open; they are read after closing.
    const content = await readFile(file).catch((err) => (['EBUSY', 'EPERM', 'ENOENT'].includes(err.code) ? null : Promise.reject(err)));
    if (!content) continue;
    for (const needle of needles) if (content.includes(Buffer.from(needle, 'utf8')) || content.includes(Buffer.from(needle, 'utf16le'))) found.push(`"${needle}" in ${path.relative(dir, file)}`);
  }
  return found;
}

async function removeTestMail(index) {
  const client = connect(imapLogin(config, index));
  await client.connect();
  try {
    for (const folder of (await client.list()).filter((f) => f.path.startsWith('mailfish-test-'))) await client.mailboxDelete(folder.path).catch(() => undefined);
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
const shot = async (name) => session && session.page.screenshot({ path: path.join(shotsDir, `${name}.png`) }).catch(() => undefined);

try {
  const appData = path.join(work, 'app-data');
  if (part !== 'server') await makeThunderbirdProfile(path.join(appData, 'Thunderbird'));
  session = await launchApp({ dataDir, netLog, appData });
  const { page, rpc, app } = session;

  /* ------------------------------------------------------------------ */
  console.log('\nFirst start');
  await page.locator('.lock-card').waitFor({ timeout: 30000 });
  check((await page.locator('.lock-card input[type=password]').count()) === 2, 'a new data folder asks for a master password twice');
  await openVault(page, MASTER);
  check(await page.locator('text=Add a mail account').first().isVisible(), 'the empty program offers to add an account');

  if (part !== 'server') {
  console.log('\nThe window is sealed');
  const sealed = await page.evaluate(async () => {
    const out = { require: typeof window.require, process: typeof window.process, bridge: Object.keys(window.mailfish ?? {}).sort().join(','), fetched: 'no answer', opened: 'no answer' };
    try {
      await fetch('https://example.org/', { mode: 'no-cors' });
      out.fetched = 'reached';
    } catch {
      out.fetched = 'blocked';
    }
    try {
      out.opened = window.open('https://example.org/') ? 'opened' : 'refused';
    } catch {
      out.opened = 'refused';
    }
    return out;
  });
  check(sealed.require === 'undefined' && sealed.process === 'undefined', 'the page has no access to Node');
  check(sealed.bridge === 'on,pathForFile,rpc,send', `the bridge offers four functions and nothing else (${sealed.bridge})`);
  check(sealed.fetched === 'blocked', 'the page cannot reach the internet');
  check(sealed.opened === 'refused', 'the page cannot open other windows');
  check((await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)) === 1, 'there is exactly one window');
  const prefs = await app.evaluate(({ BrowserWindow }) => {
    const p = BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences();
    return { sandbox: p.sandbox, contextIsolation: p.contextIsolation, nodeIntegration: p.nodeIntegration, webSecurity: p.webSecurity };
  });
  check(prefs.sandbox === true && prefs.contextIsolation === true && prefs.nodeIntegration === false && prefs.webSecurity !== false, 'sandbox and context isolation are on, Node integration is off');
  check((await rpc('vault.data')).accounts.length === 0 && JSON.stringify(await rpc('vault.data')).includes('"storeKey"') === false, 'the page never receives the keys of the vault');

  console.log('\nContacts, snippets and signatures');
  const book = (await rpc('vault.data')).addressBooks.find((b) => b.kind === 'local' && !b.collected) ?? (await rpc('vault.data')).addressBooks[0];
  await rpc('contacts.save', { bookId: book.id, fullName: 'Quentin Zebrowski', prefix: '', firstName: 'Quentin', middleName: '', lastName: 'Zebrowski', suffix: '', nickname: '', organization: 'Zebra & Sons', department: '', title: '', emails: [{ value: 'quentin.zebrowski@example.net', type: 'work', pref: true }], phones: [], addresses: [], urls: [], birthday: '', anniversary: '', notes: '', categories: [], favorite: false }).catch(async () => {
    // The shape of a contact is richer than this test needs; fall back to the form.
    await section(page, 'Contacts');
  });
  await section(page, 'Contacts');
  await until(async () => (await page.locator('.contacts-page').count()) > 0, 'the contacts page');
  const contactListed = await until(async () => (await page.locator('.contacts-page', { hasText: 'Zebrowski' }).count()) > 0, 'the contact in the list', 8000).catch(() => false);
  check(Boolean(contactListed), 'a saved contact is listed');
  await shot('contacts');
  const signature = await rpc('signatures.save', { name: 'Short', html: '<p>Kind regards<br>Quentin Tester</p>' }).catch((err) => ({ error: String(err) }));
  const snippet = await rpc('snippets.save', { name: 'Thanks', shortcut: ';ty', subject: '', html: '<p>Thank you for your message, {{first_name}}!</p>', category: '' }).catch((err) => ({ error: String(err) }));
  check(!signature.error && !snippet.error, `a signature and a text snippet can be saved${signature.error || snippet.error ? ` (${signature.error ?? snippet.error})` : ''}`);

  console.log('\nLooks');
  await section(page, 'Settings');
  await until(async () => (await page.locator('.settings-nav').count()) > 0, 'the settings');
  const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const before = await background();
  const theme = (await rpc('settings.get')).appearance.themeId;
  await rpc('settings.update', { appearance: { themeId: theme === 'paper' ? 'abyss' : 'paper' } });
  await until(async () => (await background()) !== before, 'the colours to change', 6000).catch(() => undefined);
  check((await background()) !== before, 'changing the theme repaints the window at once');
  await rpc('settings.update', { appearance: { themeId: theme } });
  for (const name of ['Appearance', 'Reading & layout', 'Writing', 'Keyboard', 'Privacy', 'Security', 'Storage', 'About Mailfish']) {
    await page.locator('.settings-nav').getByText(name, { exact: true }).first().click();
    await sleep(200);
    const text = await page.locator('.settings-body').innerText();
    if (text.trim().length < 40) check(false, `the settings page "${name}" has content`);
  }
  check(true, 'every settings page opens');

  console.log('\nLocking');
  await page.locator('button[aria-label="Lock the vault"], button[title="Lock the vault"]').first().click();
  await page.locator('.lock-card').waitFor({ timeout: 15000 });
  check((await page.locator('.lock-card input[type=password]').count()) === 1, 'the lock screen asks for the master password once');
  const locked = await rpc('vault.data').then(() => 'answered', (err) => String(err.message ?? err));
  check(/locked/i.test(locked), 'a locked vault answers no questions');
  const leak = await readableIn(dataDir, ['Zebrowski', 'quentin.zebrowski', 'Zebra & Sons', 'Quentin Tester', 'Thank you for your message']);
  check(leak.length === 0, `nothing of the contact, signature or snippet is readable on disk${leak.length ? `: ${leak.slice(0, 3).join('; ')}` : ''}`);
  await page.locator('.lock-card input[type=password]').fill('not the master password');
  await page.locator('.lock-card input[type=password]').press('Enter');
  await until(async () => /wrong|incorrect|not correct/i.test(await page.locator('.lock-card').innerText()), 'the refusal', 20000).catch(() => undefined);
  check(/wrong|incorrect|not correct/i.test(await page.locator('.lock-card').innerText()), 'a wrong master password is refused');
  await openVault(page, MASTER);
  check((await rpc('vault.data')).signatures.length === 1, 'the right one brings everything back');

  console.log('\nHow Mailfish protects you');
  await section(page, 'How Mailfish protects you');
  check(/can not do to you/.test(await page.locator('.protect-page').innerText()) && /can not do for you/.test(await page.locator('.protect-page').innerText()), 'the page says what the sandbox can and what it cannot do');
  await page.locator('button', { hasText: 'Open the test message' }).click();
  await page.locator('.protect-findings li').first().waitFor({ timeout: 15000 });
  const demo = page.locator('.protect-demo-frame');
  check((await demo.getAttribute('sandbox')) === '' && /^mailfish-view:/.test((await demo.getAttribute('src')) ?? ''), 'its test message is shown in the real sandbox');
  check((await page.locator('.protect-findings li').count()) === 7, 'and all seven tricks are reported');
  await shot('protection');

  console.log('\nNotification area');
  const state = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => ({ visible: w.isVisible(), gone: w.isDestroyed() })));
  await rpc('settings.update', { general: { trayIcon: true, closeToTray: true } });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await sleep(500);
  const hidden = await state();
  check(hidden.length === 1 && !hidden[0].visible, 'with the setting on, closing the window leaves Mailfish in the notification area');
  await app.evaluate(({ app: electronApp }) => electronApp.emit('second-instance', {}, [], ''));
  await until(async () => (await state())[0]?.visible, 'the window to come back', 8000).catch(() => undefined);
  check((await state())[0]?.visible === true, 'starting Mailfish again brings it back');
  await rpc('settings.update', { general: { closeToTray: false } });

  console.log('\nImporting a Thunderbird profile');
  await section(page, 'Settings');
  await page.locator('.settings-nav').getByText('Accounts', { exact: true }).first().click();
  await page.locator('.settings-body button', { hasText: 'From Thunderbird' }).click();
  await page.locator('.import-profile').first().waitFor({ timeout: 15000 });
  check((await page.locator('.import-profile').count()) === 1, 'the profile of this computer is found');
  await page.locator('.import-profile').first().click();
  await page.locator('.import-part').first().waitFor({ timeout: 15000 });
  const offered = await modal(page).innerText();
  check(/anna@example\.org/.test(offered) && /Hiking club/.test(offered) && /Newsletters/.test(offered), 'accounts, address books and filters are listed before anything happens');
  await shot('thunderbird');
  await modal(page).locator('label', { hasText: 'Connect at once' }).click();
  await modal(page).locator('button', { hasText: 'Import' }).click();
  await page.locator('text=Imported:').waitFor({ timeout: 15000 });
  const imported = await rpc('vault.data');
  check(imported.accounts.length === 1 && imported.accounts[0].enabled === false && imported.filters.some((f) => f.name === 'Newsletters'), 'the account and its filter arrive; the account waits switched off');
  await modal(page).locator('button', { hasText: 'Done' }).click();
  check((await rpc('contacts.list', null, '')).some((c) => c.fullName === 'Ingrid Solberg'), 'the contacts as well');
  await rpc('accounts.delete', imported.accounts[0].id);
  }

  /* ------------------------------------------------------------------ */
  if (part === 'local') {
    // The rest needs the mail server.
  } else if (!config || config.accounts.length < 2) {
    console.log('\n(test/.accounts.json is missing – the part with a mail server was skipped)');
  } else {
    console.log('\nSetting up an account');
    await removeTestMail(0).catch(() => undefined);
    await cleanup(imapLogin(config, 0)).catch(() => undefined);
    const stored = await seed(imapLogin(config, 0), { probeBase: `${probe}/hostile`, trackerBase: `${probe}/newsletter`, folders: false });
    check(stored > 10, `the first mailbox holds ${stored} demo messages`);
    await section(page, 'Mail');
    await page.locator('text=Add a mail account').first().click();
    await modal(page).waitFor();
    const inputs = modal(page).locator('input');
    await inputs.nth(0).fill('Test One');
    await inputs.nth(1).fill(config.accounts[0].email);
    await modal(page).locator('input[type=password]').fill(config.accounts[0].password);
    await modal(page).locator('button', { hasText: 'Find the settings' }).click();
    await modal(page).locator('text=Everything works').waitFor({ timeout: 90000 });
    check(true, 'the wizard finds the servers and logs in');
    await modal(page).locator('button', { hasText: 'Add account' }).click();
    await page.locator('.msg-row').first().waitFor({ timeout: 60000 });
    const accounts = (await rpc('vault.data')).accounts;
    check(accounts.length === 1 && accounts[0].imap.security !== 'none' && !JSON.stringify(accounts).includes(`"${config.accounts[0].password}"`), 'the account is saved, encrypted in transit, and its password stays in the main process');
    await until(async () => (await page.locator('.msg-row').count()) >= 8, 'the list to fill', 60000);
    check(true, 'the inbox lists the messages');
    await shot('inbox');

    console.log('\nReading');
    await row(page, 'Website relaunch').click();
    await page.locator('.reader-subject').waitFor();
    await until(async () => (await page.locator('.attachment-name').count()) >= 3, 'the attachments', 30000).catch(() => undefined);
    check((await page.locator('.attachment-name').count()) >= 3, 'a message with files shows its attachments');
    const frame = page.locator('iframe.message-frame').first();
    check((await frame.getAttribute('sandbox')) === '', 'the message is shown in a frame with every sandbox restriction');
    check(/^mailfish-view:\/\//.test((await frame.getAttribute('src')) ?? ''), 'and comes from the internal message address, not from a file or the web');

    await row(page, 'autumn trails').click();
    await until(async () => /tracker/i.test(await page.locator('.reader-shield').innerText()), 'the privacy strip', 30000).catch(() => undefined);
    const shield = await page.locator('.reader-shield').innerText();
    check(/2 trackers? blocked/i.test(shield), `tracking pixels are counted as blocked (${shield.replace(/\s+/g, ' ').slice(0, 90)})`);
    check(/picture/i.test(await page.locator('.reader-notices').innerText()), 'remote pictures are held back and offered');
    await sleep(1200);
    check(hits.length === 0, `opening the newsletter contacted nobody (${hits.length} requests)`);
    await shot('newsletter');
    await page.locator('.reader-notices button', { hasText: 'Load pictures' }).first().click();
    await sleep(2500);
    check(hits.length === 0, 'even when pictures are loaded, a message cannot make Mailfish talk to this computer or the local network');

    await row(page, 'Action required').click();
    await until(async () => /removed/i.test(await page.locator('.reader-shield').innerText()), 'the warnings', 30000).catch(() => undefined);
    const notices = await page.locator('.reader-notices').innerText();
    check(/removed/i.test(await page.locator('.reader-shield').innerText()), 'active content is reported as removed');
    check(/link/i.test(notices), 'the lying link is pointed out');
    await sleep(2000);
    check(hits.length === 0, `the hostile message reached nobody: no script, form, frame, picture or redirect got out (${hits.length} requests)`);
    const inFrame = await app.evaluate(async ({ BrowserWindow }) => {
      const frames = BrowserWindow.getAllWindows()[0].webContents.mainFrame.framesInSubtree.filter((f) => f.url.startsWith('mailfish-view://'));
      if (!frames.length) return 'no frame';
      const attempt = frames[0].executeJavaScript('1 + 1').then((v) => `ran: ${v}`, (err) => `refused: ${String(err.message ?? err).slice(0, 80)}`);
      return Promise.race([attempt, new Promise((resolve) => setTimeout(() => resolve('never ran'), 1500))]);
    });
    check(!/^ran/.test(inFrame), `script cannot run inside the message frame, even when injected from outside (${inFrame})`);
    check((await page.evaluate(() => document.title)) !== 'pwned' && (await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)) === 1, 'the window is untouched');
    await shot('hostile');

    console.log('\nSearching');
    const all = await page.locator('.msg-row').count();
    await page.locator('.list-search input').fill('has:attachment');
    await until(async () => (await page.locator('.msg-row').count()) < all, 'the list to shrink', 10000).catch(() => undefined);
    const filtered = await page.locator('.msg-row').count();
    check(filtered > 0 && filtered < all, `"has:attachment" narrows the list (${filtered} of ${all})`);
    await page.locator('.list-search input').fill('from:mira relaunch');
    await until(async () => (await page.locator('.msg-row').count()) <= 2, 'the search', 10000).catch(() => undefined);
    check((await row(page, 'Website relaunch').count()) === 1, 'words and operators combine');
    await page.locator('.list-search input').fill('');
    await until(async () => (await page.locator('.msg-row').count()) === all, 'the full list', 10000).catch(() => undefined);

    console.log('\nWriting');
    const second = await rpc('accounts.save', accountInput(config, 1));
    await until(async () => (await rpc('accounts.status')).filter((s) => s.state === 'online').length === 2, 'both accounts to be online', 60000);
    await rpc('settings.update', { compose: { undoSendSeconds: 4 } });
    if (part === 'server') await rpc('snippets.save', { name: 'Thanks', shortcut: ';ty', subject: '', html: '<p>Thank you for your message, {{first_name}}!</p>', category: '' });
    await page.locator('.sidebar-compose .btn').first().click();
    const composer = activeTab(page).locator('.composer');
    await composer.waitFor();
    check(/Kind regards/.test(await composer.locator('.editor-content').innerText()) || (await rpc('vault.data')).accounts[0].identities[0].signatureId === null, 'a new message opens (with the signature of its identity, if one is set)');
    await composer.locator('.recipient-input').first().fill(config.accounts[1].email);
    await composer.locator('.recipient-input').first().press('Enter');
    await composer.locator('.compose-subject').fill(SUBJECT);
    await composer.locator('.editor-content').click();
    await page.keyboard.type('Sent by the end-to-end test. ;ty ');
    await sleep(300);
    const typed = await composer.locator('.editor-content').innerText();
    check(/Thank you for your message/.test(typed) && !/;ty/.test(typed), 'typing the shortcut of a snippet inserts its text');
    await shot('composer');
    await composer.locator('.composer-toolbar button', { hasText: 'Send' }).first().click();
    const undo = await until(async () => (await page.locator('.toast', { hasText: 'Undo' }).count()) > 0, 'the undo offer', 5000).catch(() => false);
    check(Boolean(undo), 'sending can be undone for a few seconds');
    await until(async () => (await rpc('outbox.list')).length === 0, 'the outbox to empty', 40000);
    const arrived = await until(
      async () => {
        await rpc('folders.sync', second.id, 'INBOX').catch(() => undefined);
        return (await rpc('mail.list', { view: { kind: 'folder', accountId: second.id, folder: 'INBOX' }, query: '', scope: 'folder', sort: 'date', ascending: false, conversations: false, offset: 0, limit: 50 })).rows.find((r) => r.subject === SUBJECT);
      },
      'the message to arrive in the second mailbox',
      60000,
      1500,
    ).catch(() => null);
    check(Boolean(arrived), 'the message arrives in the second mailbox');
    await page.locator('.tab', { hasText: 'All inboxes' }).first().click().catch(() => undefined);
    await until(async () => (await row(page, SUBJECT).count()) > 0, 'the new message in the list', 30000).catch(() => undefined);
    check((await row(page, SUBJECT).count()) > 0, 'and shows up in "All inboxes"');

    console.log('\nFolders and accounts');
    const [firstId, secondId] = [(await rpc('vault.data')).accounts.find((a) => a.id !== second.id).id, second.id];
    const shelf = `mailfish-test-e2e-${RUN}`;
    await rpc('folders.create', firstId, shelf);
    await rpc('folders.create', secondId, `${shelf}-other`);
    const folderRow = (name) => page.locator(`.mail-folder[data-folder$="${name}"]`).first();
    await until(async () => (await folderRow(shelf).count()) && (await folderRow(`${shelf}-other`).count()), 'the new folders', 20000);
    check(/^\d+ \/ \d+$/.test((await page.locator('.account-counts').first().innerText()).trim()), 'an account shows its unread and read messages');
    const listed = (accountId, folder) => rpc('mail.list', { view: { kind: 'folder', accountId, folder }, query: '', scope: 'folder', sort: 'date', ascending: false, conversations: false, offset: 0, limit: 50 }).then((r) => r.rows);
    await row(page, 'Website relaunch').dragTo(folderRow(shelf));
    await page.locator('.toast button', { hasText: 'Always move' }).waitFor({ timeout: 20000 });
    check((await listed(firstId, shelf)).some((r) => /Website relaunch/.test(r.subject)), 'dropping a message on a folder moves it');
    const rulesBefore = (await rpc('vault.data')).filters.length;
    await page.locator('.toast button', { hasText: 'Always move' }).click();
    await modal(page).locator('.assistant-list').waitFor();
    await shot('assistant');
    await modal(page).locator('button', { hasText: 'Create rule' }).click();
    await until(async () => (await rpc('vault.data')).filters.length > rulesBefore, 'the rule', 10000).catch(() => undefined);
    const made = (await rpc('vault.data')).filters.at(-1);
    check(made.actions[0]?.folder === shelf && made.root.children[0]?.field === 'from', 'the filter assistant makes a rule of it');
    await until(async () => (await page.locator('.modal').count()) === 0, 'the dialog to close', 10000);
    await row(page, 'Photos from the hike').dragTo(folderRow(`${shelf}-other`));
    const crossed = await until(async () => (await listed(secondId, `${shelf}-other`)).find((r) => /Photos from the hike/.test(r.subject)), 'the message in the other account', 30000, 400).catch(() => null);
    check(Boolean(crossed) && !(await listed(firstId, 'INBOX')).some((r) => /Photos from the hike/.test(r.subject)), 'and dropping it on a folder of another account moves it there');
    const paths = () => page.locator('.mail-folder[data-folder]').evaluateAll((rows) => rows.map((r) => r.dataset.folder));
    await rpc('folders.create', firstId, `${shelf}-b`);
    await until(async () => (await folderRow(`${shelf}-b`).count()) > 0, 'the third folder', 20000);
    await folderRow(`${shelf}-b`).dragTo(folderRow(shelf), { targetPosition: { x: 60, y: 2 } });
    await until(async () => { const list = await paths(); return list.indexOf(`${shelf}-b`) < list.indexOf(shelf); }, 'the new order', 8000).catch(() => undefined);
    check((await paths()).indexOf(`${shelf}-b`) < (await paths()).indexOf(shelf), 'folders can be put in another order');
    await rpc('settings.update', { layout: { unifiedFolders: false, showTags: false } });
    await until(async () => (await page.locator('.sidebar', { hasText: 'All accounts' }).count()) === 0, 'the section to go', 8000).catch(() => undefined);
    check((await page.locator('text=All accounts').count()) === 0 && (await page.locator('.account-counts').count()) > 0, 'the general section and the tags can be hidden');
    await rpc('settings.update', { layout: { unifiedFolders: true, showTags: true } });
    await until(async () => (await page.locator('text=All inboxes').count()) > 0, 'the section to come back', 8000);
    await page.locator('.sidebar').getByText('All inboxes', { exact: true }).first().click();
    await until(async () => (await row(page, SUBJECT).count()) > 0, 'the list', 15000).catch(() => undefined);

    console.log('\nDeleting');
    if (await row(page, SUBJECT).count()) {
      await row(page, SUBJECT).click();
      await page.locator('.reader-subject', { hasText: 'sent from the window' }).waitFor({ timeout: 20000 }).catch(() => undefined);
      await row(page, SUBJECT).focus().catch(() => undefined);
      await page.keyboard.press('Delete');
      await until(async () => (await row(page, SUBJECT).count()) === 0, 'the message to leave the list', 15000).catch(() => undefined);
      check((await row(page, SUBJECT).count()) === 0, 'the Delete key moves a message to the trash');
    }

    console.log('\nDeveloper tools');
    await rpc('settings.update', { general: { advancedMode: true } });
    await section(page, 'Developer');
    await until(async () => /TLSv1\.[23]/.test(await page.locator('.dev-page').innerText()), 'the server report', 60000).catch(() => undefined);
    const report = await page.locator('.dev-page').innerText();
    check(/TLSv1\.[23]/.test(report) && /IDLE/.test(report), 'the server report shows the encryption and the capabilities of the server');
    check(!report.includes(config.accounts[0].password + '\n') || config.accounts[0].password.length < 6, 'and no password');
    await shot('developer');
  }

  /* ------------------------------------------------------------------ */
  console.log('\nAfter closing');
  const consoleErrors = [...new Set(session.errors)].filter((e) => !/ERR_BLOCKED_BY_CLIENT|net::ERR_FAILED|example\.org/.test(e) && !/Blocked script execution in 'mailfish-view:/.test(e) && !/mailfish-view:\/\/[0-9a-f]+\/img\/\d+/.test(e));
  // Expected and caused by this test itself: its attempt to run a script in the message frame, and the
  // pictures of the newsletter, which point at this computer and are therefore refused (404).
  check(consoleErrors.length === 0, `the window reported no errors${consoleErrors.length ? `:\n       ${consoleErrors.slice(0, 6).join('\n       ')}` : ''}`);
  await session.close();
  session = null;
  await sleep(800);
  const needles = ['Zebrowski', 'Quentin Tester', 'Website relaunch', 'Lunch on Friday', 'autumn trails', 'Ingrid Solberg', 'Anna at home', SUBJECT];
  if (config) needles.push(config.accounts[0].email, config.host);
  const leaks = await readableIn(dataDir, needles);
  check(leaks.length === 0, `after closing, nothing in the data folder is readable${leaks.length ? `: ${leaks.slice(0, 4).join('; ')}` : ''}`);
  const targets = netLogTargets(netLog);
  // Loopback only: the listener of this test, and the address Mailfish gives the browser engine as
  // its (never answering) source of spell-checking dictionaries. example.org is this test's own probe.
  const loopback = (t) => /^(https?:\/\/)?(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/.test(t);
  const outside = targets ? [...targets.keys()].filter((t) => !loopback(t) && !/example\.org/.test(t)) : null;
  check(outside !== null && outside.length === 0, `the browser side of the program contacted nothing${outside?.length ? `: ${outside.slice(0, 5).join(', ')}` : outside === null ? ' (no network log was written)' : ''}`);
  check(hits.length === 0, `the listener that played "the internet" was never called (${hits.length} requests)`);
} catch (err) {
  failures++;
  console.log(`  FAIL ${err.stack ?? err}`);
  await shot('failure');
} finally {
  if (session) await session.close();
  listener.close();
  if (part !== 'local' && config && config.accounts.length >= 2) {
    await cleanup(imapLogin(config, 0)).catch((err) => console.log(`  (cleanup: ${err.message})`));
    for (const index of [0, 1]) await removeTestMail(index).catch((err) => console.log(`  (cleanup: ${err.message})`));
  }
  if (!keep) await rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
  else console.log(`\nkept ${work}`);
}

console.log(`\n${passed} checks passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
