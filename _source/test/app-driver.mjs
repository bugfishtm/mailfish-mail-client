// Mailfish – what the end-to-end test and the screenshot script share: starting the real
// application window with Playwright, unlocking it and talking to it.
//
// The packaged program cannot be driven this way – it refuses debugging switches by design.
//
// Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
import { mkdir, writeFile } from 'node:fs/promises';
import { _electron as electron } from 'playwright-core';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function until(fn, message, timeout = 20000, step = 120) {
  const started = Date.now();
  let last;
  while (Date.now() - started < timeout) {
    try {
      last = await fn();
      if (last) return last;
    } catch (err) {
      last = err;
    }
    await sleep(step);
  }
  throw new Error(`timed out: ${message}${last instanceof Error ? ` (${last.message})` : ''}`);
}

/** The two test mailboxes of test/.accounts.json, or null when the file is not there. */
export function loadAccounts() {
  const file = path.join(root, 'test', '.accounts.json');
  if (!existsSync(file)) return null;
  const config = JSON.parse(readFileSync(file, 'utf8'));
  if (!config.host || !Array.isArray(config.accounts) || !config.accounts.length) return null;
  return config;
}

/** The form the IMAP helpers of demo-mail.mjs expect. */
export function imapLogin(config, index) {
  const entry = config.accounts[index];
  return { host: config.host, port: config.imapPort, user: entry.username ?? entry.email, password: entry.password };
}

/** What "accounts.save" needs for one of the test mailboxes. `shown` replaces name and address in the interface. */
export function accountInput(config, index, shown = {}) {
  const entry = config.accounts[index];
  const email = shown.email ?? entry.email;
  const name = shown.name ?? `Test ${index + 1}`;
  return {
    name: shown.account ?? name,
    email,
    color: shown.color ?? ['#2dd4bf', '#f59e0b'][index % 2],
    enabled: true,
    imap: { host: config.host, port: config.imapPort ?? 993, security: 'tls', username: entry.username ?? entry.email, password: entry.password },
    smtp: { host: config.host, port: config.smtpPort ?? 465, security: 'tls', username: '', sameAsImap: true, noAuth: false },
    identities: [{ id: '', name, email, replyTo: '', organization: shown.organization ?? '', signatureId: null, autoBcc: '' }],
    defaultIdentityId: '',
    special: {},
    sync: { push: true, intervalMinutes: 10, offlineDays: 30, offlineMaxKb: 2048, subscribedOnly: false },
    saveSent: true,
    deleteMode: 'trash',
  };
}

/**
 * Starts Mailfish from the source tree (whatever "npm run build" left in dist/).
 * Options: dataDir (required), size [w, h], netLog (file for Chromium's network log), args,
 * appData (where the program looks for other mail programs; an empty place by default, so that a
 * test never sees the Thunderbird profile of whoever runs it).
 */
export async function launchApp(options) {
  const args = [root, `--data-dir=${options.dataDir}`, ...(options.args ?? [])];
  if (options.netLog) args.push(`--log-net-log=${options.netLog}`, '--net-log-capture-mode=IncludeSensitive');
  const app = await electron.launch({ executablePath: require('electron'), args, env: { ...process.env, MAILFISH_DATA_DIR: '', APPDATA: options.appData ?? path.join(options.dataDir, '..', 'no-app-data'), LOCALAPPDATA: path.join(options.dataDir, '..', 'no-app-data') }, timeout: 40000 });
  const page = await app.firstWindow();
  const errors = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(`[console] ${m.text().slice(0, 400)}${m.location()?.url ? ` (${m.location().url.slice(0, 120)})` : ''}`));
  page.on('pageerror', (e) => errors.push(`[page] ${String(e.stack || e).slice(0, 900)}`));
  const size = options.size ?? [1400, 880];
  // The real window size, not an emulated viewport: what is photographed is what a user sees.
  await app.evaluate(({ BrowserWindow }, [w, h]) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.setContentSize(w, h);
    win.center();
  }, size);
  // The bridge answers { ok, value } or { ok: false, error }; this unwraps it like the interface does.
  const rpc = async (method, ...params) => {
    const result = await page.evaluate(([m, a]) => window.mailfish.rpc(m, ...a), [method, params]);
    if (result && result.ok) return result.value;
    const error = new Error(result?.error?.message ?? 'the request failed');
    error.code = result?.error?.code;
    throw error;
  };
  return { app, page, rpc, errors, close: () => app.close().catch(() => undefined) };
}

/** Creates the vault on first start, unlocks it otherwise; resolves when the program is open. */
export async function openVault(page, master) {
  await page.locator('.lock-card').waitFor({ timeout: 30000 });
  const fields = page.locator('.lock-card input[type=password]');
  await until(async () => (await fields.count()) > 0, 'the password field');
  if ((await fields.count()) > 1) {
    await fields.nth(0).fill(master);
    await fields.nth(1).fill(master);
    await page.locator('.lock-card button', { hasText: 'Create vault' }).click();
  } else {
    await fields.nth(0).fill(master);
    await fields.nth(0).press('Enter');
  }
  // After unlocking, the program is where it was left – not necessarily in the mail view.
  await page.locator('.activity-bar').waitFor({ timeout: 40000 });
}

/** Switches to one of the sections of the bar on the left: Mail, Contacts, Filters, How Mailfish protects you, Developer, Settings. */
export async function section(page, name) {
  await page.locator(`.activity-item[aria-label*="${name}"], .activity-item[title*="${name}"]`).first().click();
  await sleep(350);
}

export const activeTab = (page) => page.locator('.tab-content.is-active');
export const row = (page, text) => page.locator('.msg-row', { hasText: text }).first();
export const modal = (page) => page.locator('.modal').last();

/** Every host Chromium's network stack was asked to reach, read from a --log-net-log file. */
export function netLogTargets(file) {
  if (!existsSync(file)) return null;
  const text = readFileSync(file, 'utf8');
  const targets = new Map();
  for (const m of text.matchAll(/"(?:url|host|host_resolver_host|group_id|dns_query_name)":"([^"]{1,300})"/g)) {
    const value = m[1];
    if (/^(mailfish(-view)?|devtools|chrome|chrome-extension|data|blob|about|file):/i.test(value)) continue;
    targets.set(value, (targets.get(value) ?? 0) + 1);
  }
  return targets;
}

/** The invented Thunderbird profile of an invented person. */
export async function makeThunderbirdProfile(rootDir, email = 'anna@example.org') {
  const dir = path.join(rootDir, 'Profiles', 'x1y2z3.default-release');
  await mkdir(path.join(dir, 'ImapMail', 'imap.example.org'), { recursive: true });
  await writeFile(path.join(rootDir, 'profiles.ini'), '[Profile0]\nName=default-release\nIsRelative=1\nPath=Profiles/x1y2z3.default-release\nDefault=1\n');
  const prefs = {
    'mail.accountmanager.accounts': 'account1', 'mail.account.account1.server': 'server1', 'mail.account.account1.identities': 'id1',
    'mail.server.server1.type': 'imap', 'mail.server.server1.hostname': 'imap.example.org', 'mail.server.server1.userName': email, 'mail.server.server1.name': 'Anna at home', 'mail.server.server1.port': 993, 'mail.server.server1.socketType': 3,
    'mail.identity.id1.fullName': 'Anna Lindqvist', 'mail.identity.id1.useremail': email, 'mail.identity.id1.smtpServer': 'smtp1',
    'mail.smtpservers': 'smtp1', 'mail.smtpserver.smtp1.hostname': 'smtp.example.org', 'mail.smtpserver.smtp1.port': 465, 'mail.smtpserver.smtp1.try_ssl': 3, 'mail.smtpserver.smtp1.username': email,
    'mailnews.tags.club.tag': 'Club', 'mailnews.tags.club.color': '#0088cc', 'ldap_2.servers.Club.description': 'Hiking club', 'ldap_2.servers.Club.filename': 'abook-1.sqlite',
  };
  await writeFile(path.join(dir, 'prefs.js'), Object.entries(prefs).map(([name, value]) => `user_pref("${name}", ${JSON.stringify(value)});\n`).join(''));
  await writeFile(path.join(dir, 'ImapMail', 'imap.example.org', 'msgFilterRules.dat'), `version="9"\nlogging="no"\nname="Newsletters"\nenabled="yes"\ntype="17"\naction="Move to folder"\nactionValue="imap://${encodeURIComponent(email)}@imap.example.org/News"\ncondition="OR (from,contains,newsletter@)"\n`);
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path.join(dir, 'abook-1.sqlite'));
  db.exec("CREATE TABLE properties (card TEXT, name TEXT, value TEXT); CREATE TABLE lists (uid TEXT, name TEXT); CREATE TABLE list_cards (list TEXT, card TEXT); INSERT INTO properties VALUES ('1', 'DisplayName', 'Ingrid Solberg'), ('1', 'PrimaryEmail', 'ingrid@hiking.example')");
  db.close();
}
