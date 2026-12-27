/*
 * Mailfish – offline tests of the core: the vault and its cryptography, the encrypted store,
 * where the data lives, the preferences, what the window may ask for, the defaults and the
 * search language.
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, promises as fs } from 'node:fs';
import path from 'node:path';
import { changeLocation, describeLocation, probeDirectory, resolveLocation, SETTINGS_FILE, STORE_FOLDER, VAULT_FILE, type PathEnvironment } from '../src/main/paths';
import { ALLOWED_WHILE_LOCKED, cleanLink, dispatch } from '../src/main/rpc';
import { SettingsStore } from '../src/main/settings';
import { Store } from '../src/main/store/store';
import { AppError } from '../src/main/util';
import { deriveKey, deriveStoreKeys, KDF_PROFILES, newStoreKey, parseEnvelope, sealBytes, storeFileName, unsealBytes, type VaultEnvelope } from '../src/main/vault/crypto';
import { Vault } from '../src/main/vault/vault';
import { BUILTIN_THEMES, DEFAULT_KEYBINDINGS, DEFAULT_SETTINGS, KEYBINDING_LABELS } from '../src/shared/defaults';
import { hasTerm, matchQuery, needsServer, parseAge, parseDate, parseQuery, parseSize, setTerm, term, toImapSearch, type Searchable } from '../src/shared/query';
import type { ContactInput, ListRequest, UiState } from '../src/shared/types';
import { assert, deepEqual, equal, excludes, group, includes, rejects, test, viewDocument, type Engine } from './harness';
import { addAccount, closedPort, closeEngine, findPlaintext, IMAP_PASSWORD, lazy, listFiles, MASTER, seedMessage, SMTP_PASSWORD, tempDir, tempEngine, unlockedEngine } from './unit-helpers';

const OPEN = { theme: { dark: false, bg: '#ffffff', text: '#111111', muted: '#666666', accent: '#0b6bcb', border: '#dddddd' }, darkReader: false, textSize: 14, collapseQuotes: true };

function contact(bookId: string, firstName: string, lastName: string, email: string): ContactInput {
  return {
    bookId,
    fullName: `${firstName} ${lastName}`,
    prefix: '',
    firstName,
    middleName: '',
    lastName,
    suffix: '',
    nickname: '',
    organization: '',
    department: '',
    title: '',
    emails: [{ value: email, type: 'work', pref: true }],
    phones: [],
    addresses: [],
    urls: [],
    birthday: '',
    anniversary: '',
    notes: '',
    categories: [],
    favorite: false,
  };
}

function rawMessage(subject: string, body: string, extra: string[] = []): string {
  return [`From: "Sender Person" <sender@example.net>`, 'To: <me@example.org>', `Subject: ${subject}`, 'Date: Fri, 11 Dec 2026 10:00:00 +0000', `Message-ID: <${randomBytes(6).toString('hex')}@example.net>`, 'MIME-Version: 1.0', ...extra, 'Content-Type: text/plain; charset=utf-8', '', body, ''].join('\n');
}

async function readEnvelope(file: string): Promise<VaultEnvelope> {
  return JSON.parse(await fs.readFile(file, 'utf8')) as VaultEnvelope;
}

/** Changes one byte of a base64 value. */
function flip(base64: string, at = 0): string {
  const bytes = Buffer.from(base64, 'base64');
  bytes[at % bytes.length] ^= 0x01;
  return bytes.toString('base64');
}

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return 'no error';
  } catch (err) {
    return (err as AppError).code ?? `uncoded: ${(err as Error).message}`;
  }
}

/* ====================================================================== */
group('Vault and master password');
/* ====================================================================== */

/** One vault that several tests look at; tests that change it make their own. */
const shared = lazy(() => unlockedEngine('vault'));

test('a new data folder has no vault, and a weak master password is refused', async () => {
  const engine = await tempEngine('vault-new');
  const before = await engine.rpc('vault.status');
  equal(before.exists, false, 'no vault yet');
  equal(before.unlocked, false, 'nothing is unlocked');
  await rejects(engine.rpc('vault.create', 'short12', 'standard'), 'WEAK_PASSWORD', 'seven characters are too few');
  equal(existsSync(path.join(engine.dir, VAULT_FILE)), false, 'a refused password leaves no file behind');
  await rejects(engine.rpc('vault.data'), 'LOCKED', 'without a vault nothing can be read');
  await closeEngine(engine);
});

test('creating a vault writes an envelope that holds only ciphertext', async () => {
  const engine = await shared();
  const status = await engine.rpc('vault.status');
  assert(status.exists && status.unlocked, 'the new vault is open');
  deepEqual(status.kdf, { algorithm: 'argon2id', memoryKiB: 64 * 1024, iterations: 3, parallelism: 1 }, 'the standard profile');
  equal(status.cipher, 'aes-256-gcm', 'cipher');
  equal(engine.core.settings.get().security.kdfProfile, 'standard', 'the profile is remembered in the settings');
  const text = await fs.readFile(path.join(engine.dir, VAULT_FILE), 'utf8');
  const envelope = parseEnvelope(text);
  equal(envelope.format, 'mailfish-vault', 'format');
  equal(Buffer.from(envelope.kdf.salt, 'base64').length, 16, 'a 128-bit salt');
  for (const box of [envelope.wrappedKey, envelope.payload]) {
    equal(Buffer.from(box.nonce, 'base64').length, 12, 'a 96-bit nonce');
    equal(Buffer.from(box.tag, 'base64').length, 16, 'a 128-bit authentication tag');
  }
  equal(Buffer.from(envelope.wrappedKey.ciphertext, 'base64').length, 32, 'the wrapped data key has 256 bits');
  assert(envelope.wrappedKey.nonce !== envelope.payload.nonce, 'every encryption has its own nonce');
  deepEqual(Object.keys(JSON.parse(text)).sort(), ['cipher', 'createdAt', 'format', 'kdf', 'payload', 'updatedAt', 'version', 'wrappedKey'], 'nothing else is in the file');
  for (const word of ['accounts', 'storeKey', 'filters', 'signatures', 'Block list', 'Personal', 'Collected addresses']) excludes(text, word, `"${word}" is not readable in the vault file`);
  await rejects(engine.rpc('vault.create', MASTER, 'standard'), 'VAULT_EXISTS', 'a second vault cannot be created over the first');
});

test('saving re-encrypts the contents with a fresh nonce and keeps the previous file as a backup', async () => {
  const engine = await shared();
  const file = path.join(engine.dir, VAULT_FILE);
  const before = await readEnvelope(file);
  await engine.rpc('tags.save', { keyword: 'unit_test_tag', name: 'Unit test', color: '#123456' });
  const after = await readEnvelope(file);
  assert(after.payload.nonce !== before.payload.nonce, 'a new nonce');
  assert(after.payload.ciphertext !== before.payload.ciphertext, 'new ciphertext');
  deepEqual(after.wrappedKey, before.wrappedKey, 'the wrapped key stays, only the contents change');
  deepEqual(after.kdf, before.kdf, 'the salt stays until the password changes');
  await engine.rpc('tags.delete', 'unit_test_tag');
  // The backup can only ever be opened with the same master password.
  const bak = `${file}.bak`;
  if (existsSync(bak)) equal((await readEnvelope(bak)).format, 'mailfish-vault', 'the backup is a vault file too');
});

test('a wrong master password is refused, the right one opens the vault', async () => {
  const engine = await unlockedEngine('vault-unlock');
  await engine.rpc('signatures.save', { name: 'Greeting', html: '<p>Kind regards</p>' });
  await engine.rpc('vault.lock');
  equal((await engine.rpc('vault.status')).unlocked, false, 'locked');
  const wrong = await engine.rpc('vault.unlock', 'correct horse battery stapler');
  equal(wrong.ok, false, 'one letter more is a different password');
  equal(wrong.error, 'Wrong master password.', 'the reason is told plainly');
  await rejects(engine.rpc('vault.data'), 'LOCKED', 'a refused password opens nothing');
  equal((await engine.rpc('vault.unlock', '')).ok, false, 'an empty password is refused');
  equal(await engine.core.vault.verifyPassword(MASTER.toUpperCase()), false, 'the password is case-sensitive');
  const right = await engine.rpc('vault.unlock', MASTER);
  equal(right.ok, true, 'the right password');
  equal((await engine.rpc('vault.data')).signatures[0]?.name, 'Greeting', 'the contents are back');
  // The first change after unlocking keeps the file as it was as a backup; later changes leave that backup alone.
  const file = path.join(engine.dir, VAULT_FILE);
  const asUnlocked = await fs.readFile(file);
  await engine.rpc('signatures.save', { name: 'Second', html: '<p>2</p>' });
  assert((await fs.readFile(`${file}.bak`)).equals(asUnlocked), 'the backup is the vault as it was when it was unlocked');
  assert(!(await fs.readFile(file)).equals(asUnlocked), 'the vault itself has changed');
  await engine.rpc('signatures.save', { name: 'Third', html: '<p>3</p>' });
  assert((await fs.readFile(`${file}.bak`)).equals(asUnlocked), 'one backup per session');
  const backup = new Vault(`${file}.bak`);
  await backup.unlock(MASTER);
  deepEqual(backup.data.signatures.map((s) => s.name), ['Greeting'], 'and it opens with the same master password');
  backup.lock();
  await closeEngine(engine);
});

test('the same password typed with composed or decomposed letters opens the same vault', async () => {
  const dir = await tempDir('vault-nfkc');
  const vault = new Vault(path.join(dir, VAULT_FILE));
  await vault.create('Caf\u00e9-Stra\u00dfe-2026', 'standard');
  vault.lock();
  await vault.unlock('Cafe\u0301-Stra\u00dfe-2026');
  assert(vault.unlocked, 'e + combining accent equals é');
  vault.lock();
  equal(await codeOf(vault.unlock('Cafe-Stra\u00dfe-2026')), 'BAD_PASSWORD', 'without the accent it is another password');
});

test('a vault file that was modified, cut or downgraded is refused', async () => {
  const dir = await tempDir('vault-tamper');
  const file = path.join(dir, VAULT_FILE);
  const vault = new Vault(file);
  await vault.create(MASTER, 'standard');
  await vault.saveSignature({ name: 'Marker', html: '<p>x</p>' });
  vault.lock();
  const original = await readEnvelope(file);
  const attempt = async (change: (envelope: VaultEnvelope) => unknown): Promise<string> => {
    const copy = JSON.parse(JSON.stringify(original)) as VaultEnvelope;
    const changed = change(copy) ?? copy;
    const target = path.join(dir, `case-${randomBytes(4).toString('hex')}.mailfish`);
    await fs.writeFile(target, typeof changed === 'string' ? changed : JSON.stringify(changed));
    const candidate = new Vault(target);
    const code = await codeOf(candidate.unlock(MASTER));
    equal(candidate.unlocked, code === 'no error', 'only a file that passed every check is open');
    candidate.lock();
    return code;
  };
  equal(await attempt(() => undefined), 'no error', 'the untouched copy opens');
  equal(await attempt((e) => void (e.payload.ciphertext = flip(e.payload.ciphertext, 40))), 'CORRUPT', 'one changed bit in the contents');
  equal(await attempt((e) => void (e.payload.tag = flip(e.payload.tag))), 'CORRUPT', 'a changed authentication tag');
  equal(await attempt((e) => void (e.payload.nonce = flip(e.payload.nonce))), 'CORRUPT', 'a changed nonce');
  equal(await attempt((e) => void (e.payload.ciphertext = e.payload.ciphertext.slice(0, -8))), 'CORRUPT', 'cut-off contents');
  equal(await attempt((e) => void (e.wrappedKey.ciphertext = flip(e.wrappedKey.ciphertext))), 'BAD_PASSWORD', 'a changed key cannot be told from a wrong password');
  equal(await attempt((e) => void (e.kdf.salt = flip(e.kdf.salt))), 'BAD_PASSWORD', 'a changed salt');
  // The key-derivation parameters are authenticated: making the vault cheaper to attack is noticed.
  equal(await attempt((e) => void (e.kdf.iterations = 2)), 'BAD_PASSWORD', 'fewer iterations');
  equal(await attempt((e) => void (e.kdf.memoryKiB = 32 * 1024)), 'BAD_PASSWORD', 'less memory');
  // Parameters outside what Mailfish accepts are refused before any work is done.
  equal(await attempt((e) => void (e.kdf.memoryKiB = 1024)), 'UNSUPPORTED', 'absurdly little memory');
  equal(await attempt((e) => void (e.kdf.memoryKiB = 64 * 1024 * 1024)), 'UNSUPPORTED', 'memory that would exhaust the computer');
  equal(await attempt((e) => void (e.kdf.iterations = 100000)), 'UNSUPPORTED', 'iterations that would never finish');
  equal(await attempt((e) => void ((e.kdf as { algorithm: string }).algorithm = 'pbkdf2')), 'UNSUPPORTED', 'another key-derivation function');
  equal(await attempt((e) => void (e.version = 2)), 'UNSUPPORTED', 'a newer format');
  equal(await attempt((e) => void ((e as { cipher: string }).cipher = 'aes-256-cbc')), 'UNSUPPORTED', 'another cipher');
  equal(await attempt((e) => void ((e as { format: string }).format = 'something-else')), 'CORRUPT', 'another kind of file');
  equal(await attempt((e) => void delete (e as Partial<VaultEnvelope>).payload), 'CORRUPT', 'a missing part');
  equal(await attempt((e) => JSON.stringify(e).slice(0, 200)), 'CORRUPT', 'half a file');
  equal(await attempt(() => ''), 'CORRUPT', 'an empty file');
  // Swapping the contents of two vaults that have different keys fails too.
  const otherDir = await tempDir('vault-tamper-other');
  const other = new Vault(path.join(otherDir, VAULT_FILE));
  await other.create(MASTER, 'standard');
  other.lock();
  const foreign = await readEnvelope(path.join(otherDir, VAULT_FILE));
  equal(await attempt((e) => void (e.payload = foreign.payload)), 'CORRUPT', 'contents of another vault');
  equal(await codeOf(new Vault(path.join(dir, 'missing.mailfish')).unlock(MASTER)), 'NO_VAULT', 'a file that is not there');
});

test('changing the master password locks out the old one – in the backup copy as well', async () => {
  const engine = await unlockedEngine('vault-change');
  const file = path.join(engine.dir, VAULT_FILE);
  await engine.rpc('signatures.save', { name: 'Survivor', html: '<p>still here</p>' });
  const before = await readEnvelope(file);
  const next = 'a completely new passphrase 2027';
  await rejects(engine.rpc('vault.changePassword', 'not the current one', next, 'standard', false), 'BAD_PASSWORD', 'the current password must be right');
  await rejects(engine.rpc('vault.changePassword', MASTER, 'short12', 'standard', false), 'WEAK_PASSWORD', 'the new one must be long enough');
  deepEqual((await readEnvelope(file)).wrappedKey, before.wrappedKey, 'a refused change leaves the file alone');
  await engine.rpc('vault.changePassword', MASTER, next, 'standard', false);
  const after = await readEnvelope(file);
  assert(after.kdf.salt !== before.kdf.salt, 'a new salt');
  assert(after.wrappedKey.ciphertext !== before.wrappedKey.ciphertext && after.payload.ciphertext !== before.payload.ciphertext, 'a new data key: everything is encrypted again');
  equal(after.createdAt, before.createdAt, 'the vault keeps its date of creation');
  equal((await engine.rpc('vault.data')).signatures[0]?.name, 'Survivor', 'the vault stays open and complete');
  await engine.rpc('vault.lock');
  equal((await engine.rpc('vault.unlock', MASTER)).ok, false, 'the old password no longer opens the vault');
  assert(existsSync(`${file}.bak`), 'a backup copy exists');
  const backup = new Vault(`${file}.bak`);
  equal(await codeOf(backup.unlock(MASTER)), 'BAD_PASSWORD', 'the old password does not open the backup copy either');
  assert((await fs.readFile(`${file}.bak`)).equals(await fs.readFile(file)), 'because it was replaced by the re-encrypted vault');
  await engine.core.settings.flush();
  const leftovers = (await fs.readdir(engine.dir)).filter((name) => name.endsWith('.tmp'));
  equal(leftovers.length, 0, 'no temporary file is left behind');
  equal((await engine.rpc('vault.unlock', next)).ok, true, 'the new password does');
  equal((await engine.rpc('vault.data')).signatures[0]?.name, 'Survivor', 'with the contents intact');
  await closeEngine(engine);
});

test('the protection levels differ in cost and are remembered', async () => {
  const levels = [KDF_PROFILES.standard, KDF_PROFILES.strong, KDF_PROFILES.maximum];
  for (const level of levels) assert(level.memoryKiB >= 19 * 1024 && level.iterations >= 2, 'every level is above the OWASP minimum for Argon2id');
  assert(levels[0].memoryKiB < levels[1].memoryKiB && levels[1].memoryKiB < levels[2].memoryKiB, 'each level needs more memory than the one before');
  const dir = await tempDir('vault-strong');
  const vault = new Vault(path.join(dir, VAULT_FILE));
  await vault.create(MASTER, 'strong');
  const status = await vault.status();
  deepEqual(status.kdf, { algorithm: 'argon2id', ...KDF_PROFILES.strong }, 'the vault file names the stronger parameters');
  vault.lock();
  await vault.unlock(MASTER);
  assert(vault.unlocked, 'and opens with them');
  vault.lock();
});

test('the key derivation is deterministic, salted and normalises the password', async () => {
  const salt = randomBytes(16).toString('base64');
  const cheap = { algorithm: 'argon2id' as const, memoryKiB: 8 * 1024, iterations: 1, parallelism: 1, salt };
  const a = await deriveKey('pass phrase', cheap);
  const b = await deriveKey('pass phrase', cheap);
  equal(a.length, 32, 'a 256-bit key');
  assert(a.equals(b), 'same input, same key');
  assert(!a.equals(await deriveKey('pass phrasf', cheap)), 'another password, another key');
  assert(!a.equals(await deriveKey('pass phrase', { ...cheap, salt: randomBytes(16).toString('base64') })), 'another salt, another key');
  assert(!a.equals(await deriveKey('pass phrase', { ...cheap, iterations: 2 })), 'other parameters, another key');
  // Full-width letters (as typed with an Asian input method) are the same password.
  assert(a.equals(await deriveKey('\uff50\uff41\uff53\uff53 phrase', cheap)), 'NFKC normalisation');
  equal(await codeOf(deriveKey('x', { ...cheap, salt: 'AAAA' })), 'UNSUPPORTED', 'a salt that is too short is refused');
  equal(await codeOf(deriveKey('x', { ...cheap, parallelism: 64 })), 'UNSUPPORTED', 'so is absurd parallelism');
});

test('locking forgets the keys, the contents and everything that was shown', async () => {
  const engine = await unlockedEngine('vault-lock');
  const account = await addAccount(engine);
  const ref = await seedMessage(engine, account.id, 'INBOX', 1, rawMessage('Shown before locking', 'The body that was on screen.'));
  const view = await engine.rpc('mail.open', ref, OPEN);
  equal((await viewDocument(engine, view.url)).status, 200, 'the message is shown');
  await engine.rpc('settings.update', { general: { advancedMode: true } });
  engine.core.trace.add(account.id, 'imap main', 'c', 'A1 NOOP');
  equal(engine.core.trace.since(0).length, 1, 'the protocol log has an entry');
  const internals = engine.core.vault as unknown as { dek: Buffer | null };
  const dek = internals.dek as Buffer;
  const storeKeys = (engine.core.store as unknown as { keys: { content: Buffer; names: Buffer } }).keys;
  assert(dek.some((byte) => byte !== 0) && storeKeys.content.some((byte) => byte !== 0), 'the keys are in memory while unlocked');
  const lockedEvents = engine.events.filter((e) => e.type === 'vault-locked').length;

  await engine.rpc('vault.lock');

  assert(dek.every((byte) => byte === 0), 'the data key is overwritten with zeros');
  assert(storeKeys.content.every((byte) => byte === 0) && storeKeys.names.every((byte) => byte === 0), 'so are the keys of the store');
  equal(internals.dek, null, 'and dropped');
  equal(engine.core.vault.unlocked, false, 'the vault is locked');
  equal(engine.core.store.isOpen, false, 'the store is closed');
  equal(await codeOf(Promise.resolve().then(() => engine.core.vault.data)), 'LOCKED', 'the decrypted contents are gone');
  equal(await codeOf(engine.core.store.read('contacts', 'anything')), 'LOCKED', 'the store answers nothing');
  equal((await viewDocument(engine, view.url)).status, 404, 'the prepared message is gone');
  equal(engine.core.trace.since(0).length, 0, 'the protocol log is erased');
  equal(engine.events.filter((e) => e.type === 'vault-locked').length, lockedEvents + 1, 'the window is told');
  await rejects(engine.rpc('mail.open', ref, OPEN), 'LOCKED', 'nothing can be opened');
  await rejects(engine.rpc('contacts.list', null, ''), 'LOCKED', 'no contacts');
  await rejects(engine.rpc('accounts.revealPassword', account.id, 'imap', MASTER), 'LOCKED', 'no passwords, even with the master password in hand');
  equal((await engine.rpc('vault.status')).unlocked, false, 'the status says so');
  await engine.rpc('vault.lock'); // locking twice is harmless
  await closeEngine(engine);
});

test('nothing of accounts, mail, contacts or rules is readable in the data folder', async () => {
  const engine = await unlockedEngine('plaintext');
  const account = await addAccount(engine, { name: 'Zeppelin Works Mail', email: 'ferdinand@zeppelin-works.example' });
  await seedMessage(engine, account.id, 'INBOX', 1, rawMessage('Quarterly numbers for Obsidian Lighthouse', 'The password of the safe is Marzipan-Kangaroo-91.'));
  await seedMessage(engine, account.id, 'Projects/Secret Harbour', 2, rawMessage('Second message', 'Folder names are private too.'));
  const book = (await engine.rpc('vault.data')).addressBooks[0];
  await engine.rpc('contacts.save', contact(book.id, 'Wilhelmina', 'Featherstonehaugh', 'wilhelmina@featherstone.example'));
  await engine.rpc('signatures.save', { name: 'Formal', html: '<p>Yours faithfully, Ferdinand Graf</p>' });
  await engine.rpc('snippets.save', { name: 'Thanks', shortcut: ';thx', subject: '', html: '<p>Thank you for the pineapple delivery.</p>', category: '' });
  await engine.rpc('searches.save', { name: 'Harbour mail', query: 'from:harbourmaster subject:tide', scope: 'all' } as never);
  await engine.rpc('lists.addEntry', 'block', 'pushy-seller@spamhaus.example');
  await engine.rpc('ui.saveState', { lastView: { kind: 'folder', accountId: account.id, folder: 'Projects/Secret Harbour' }, collapsed: ['Projects'], folderOrder: {} });
  engine.core.learning.train('m1', ['pineapple', 'marzipan', 'kangaroo'], true);
  const secrets = [
    IMAP_PASSWORD,
    SMTP_PASSWORD,
    'zeppelin-works',
    'Zeppelin Works Mail',
    'Obsidian Lighthouse',
    'Marzipan-Kangaroo-91',
    'Secret Harbour',
    'Featherstonehaugh',
    'featherstone.example',
    'Ferdinand Graf',
    'pineapple delivery',
    'harbourmaster',
    'spamhaus.example',
    'sender@example.net',
    'smtp-user',
  ];
  // Checked twice: while the program runs (unlocked) and after it was locked.
  await engine.core.store.idle();
  await engine.core.contacts.persistAll();
  await engine.core.learning.save();
  await engine.core.store.idle();
  deepEqual(await findPlaintext(engine.dir, secrets), [], 'while unlocked, the disk holds ciphertext only');
  await engine.rpc('vault.lock');
  await engine.core.settings.flush();
  deepEqual(await findPlaintext(engine.dir, secrets), [], 'after locking, too');
  const files = await listFiles(engine.dir);
  const storeFiles = files.filter((f) => path.relative(engine.dir, f).startsWith(STORE_FOLDER));
  assert(storeFiles.length >= 6, `the store holds the encrypted copies (${storeFiles.length} files)`);
  for (const file of storeFiles) {
    const relative = path.relative(path.join(engine.dir, STORE_FOLDER), file).split(path.sep);
    equal(relative.length, 3, 'store/<area>/<aa>/<name>');
    assert(/^[0-9a-f]{24}$/.test(relative[0]) && /^[0-9a-f]{2}$/.test(relative[1]) && /^[0-9a-f]{38}$/.test(relative[2]), `"${relative.join('/')}" is a keyed hash, not a name`);
    equal((await fs.readFile(file)).subarray(0, 4).toString('latin1'), 'MFB1', 'every file is an encrypted box');
  }
  const others = files.map((f) => path.relative(engine.dir, f)).filter((f) => !f.startsWith(STORE_FOLDER) && !f.startsWith('appdata'));
  assert(others.includes(VAULT_FILE) && others.includes(SETTINGS_FILE), 'the vault and the preferences are there');
  deepEqual(others.filter((f) => ![SETTINGS_FILE, VAULT_FILE, `${VAULT_FILE}.bak`].includes(f)), [], 'besides the store there are only the vault, its backup and the preferences');
  // The preferences are plain JSON by design – and hold nothing but preferences.
  const settings = JSON.parse(await fs.readFile(path.join(engine.dir, SETTINGS_FILE), 'utf8')) as Record<string, unknown>;
  deepEqual(Object.keys(settings).sort(), Object.keys(DEFAULT_SETTINGS).sort(), 'settings.json has the sections of the preferences and nothing else');
  // The check on the search itself: the same texts, written to disk in the ways a program could leak them, are all found.
  assert((await findPlaintext(engine.dir, ['remoteImages'])).some((hit) => hit.includes(SETTINGS_FILE)), 'the search reads the files: it finds a word of the (plain) preferences');
  const leak = await tempDir('leak');
  await fs.writeFile(path.join(leak, 'utf8.bin'), Buffer.concat([randomBytes(33), Buffer.from(`{"password":"${IMAP_PASSWORD}"}`, 'utf8'), randomBytes(7)]));
  await fs.writeFile(path.join(leak, 'utf16.bin'), Buffer.concat([randomBytes(32), Buffer.from('Featherstonehaugh', 'utf16le')]));
  for (const shift of [0, 1, 2]) await fs.writeFile(path.join(leak, `base64-${shift}.txt`), `AUTH PLAIN ${Buffer.from(`${'x'.repeat(shift)}\u0000smtp-user\u0000${SMTP_PASSWORD}`, 'utf8').toString('base64')}\r\n`);
  await fs.writeFile(path.join(leak, 'Quarterly numbers for Obsidian Lighthouse.eml'), 'x');
  const found = await findPlaintext(leak, secrets);
  for (const [secret, kind, file] of [[IMAP_PASSWORD, 'utf-8', 'utf8.bin'], ['Featherstonehaugh', 'utf-16', 'utf16.bin'], [SMTP_PASSWORD, 'base64', 'base64-0.txt'], [SMTP_PASSWORD, 'base64', 'base64-1.txt'], [SMTP_PASSWORD, 'base64', 'base64-2.txt']]) {
    assert(found.includes(`"${secret}" (${kind}) in ${file}`), `a leak as ${kind} in ${file} would be found`);
  }
  assert(found.includes('"Obsidian Lighthouse" in the file name Quarterly numbers for Obsidian Lighthouse.eml'), 'and so would a subject used as a file name');
  await closeEngine(engine);
});

/* ====================================================================== */
group('Encrypted store');
/* ====================================================================== */

async function freshStore(label: string): Promise<{ store: Store; dir: string; key: string }> {
  const dir = path.join(await tempDir(label), STORE_FOLDER);
  const store = new Store(dir);
  const key = newStoreKey();
  store.open(key);
  return { store, dir, key };
}

test('what is written can be read back: text, bytes, nothing, a lot', async () => {
  const { store } = await freshStore('store-rw');
  equal(await store.read('area', 'missing'), null, 'a name that was never written reads as nothing');
  equal(await store.has('area', 'missing'), false, 'and is not there');
  const samples: [string, Buffer][] = [
    ['empty', Buffer.alloc(0)],
    ['text', Buffer.from('Grüße aus Köln – 你好 – 🐟', 'utf8')],
    ['random', randomBytes(70_000)],
    ['repetitive', Buffer.from('all work and no play makes jack a dull boy\n'.repeat(5000), 'utf8')],
    ['binary zeros', Buffer.alloc(4096)],
  ];
  for (const [name, data] of samples) await store.write('area', name, data);
  for (const [name, data] of samples) {
    const back = await store.read('area', name);
    assert(back !== null && back.equals(data), `"${name}" comes back unchanged`);
    equal(await store.has('area', name), true, `"${name}" is there`);
  }
  await store.writeJson('area', 'json', { list: [1, 2, 3], nested: { text: 'ä' } });
  deepEqual(await store.readJson('area', 'json'), { list: [1, 2, 3], nested: { text: 'ä' } }, 'JSON round trip');
  equal(await store.readJson('area', 'missing'), null, 'missing JSON is null');
  await store.write('area', 'text', Buffer.from('second version'));
  equal((await store.read('area', 'text'))?.toString(), 'second version', 'writing again replaces');
  await store.remove('area', 'text');
  equal(await store.read('area', 'text'), null, 'removed');
  equal(await store.has('area', 'text'), false, 'really removed');
  await store.remove('area', 'text'); // removing twice is harmless
});

test('file names and contents reveal nothing, and equal data never looks equal', async () => {
  const { store, dir, key } = await freshStore('store-opaque');
  const secret = 'The quick brown fox jumps over the lazy dog. '.repeat(40);
  await store.write('mail|account-1', 'INBOX/Invoices/body-17', Buffer.from(secret));
  await store.write('mail|account-1', 'INBOX/Invoices/body-18', Buffer.from(secret));
  await store.write('contacts', 'INBOX/Invoices/body-17', Buffer.from(secret));
  const files = await listFiles(dir);
  equal(files.length, 3, 'three files');
  for (const file of files) {
    const relative = path.relative(dir, file).split(path.sep).join('/');
    assert(/^[0-9a-f]{24}\/[0-9a-f]{2}\/[0-9a-f]{38}$/.test(relative), `"${relative}" consists of hex digits only`);
  }
  deepEqual(await findPlaintext(dir, ['quick brown fox', 'INBOX', 'Invoices', 'body-17', 'account-1', 'contacts']), [], 'neither the names nor the text are readable');
  const boxes = await Promise.all(files.map((f) => fs.readFile(f)));
  assert(!boxes[0].equals(boxes[1]) && !boxes[1].equals(boxes[2]) && !boxes[0].equals(boxes[2]), 'the same text gives three different files');
  for (const box of boxes) {
    equal(box.subarray(0, 4).toString('latin1'), 'MFB1', 'the format mark');
    assert(box.length < secret.length / 2, 'compressible data is compressed before it is encrypted');
  }
  const nonces = new Set(boxes.map((box) => box.subarray(5, 17).toString('hex')));
  equal(nonces.size, 3, 'every file has its own nonce');
  // Writing the same thing again changes the bytes on disk.
  const target = files[0];
  const first = await fs.readFile(target);
  const logical = await (async () => {
    for (const [area, name] of [['mail|account-1', 'INBOX/Invoices/body-17'], ['mail|account-1', 'INBOX/Invoices/body-18'], ['contacts', 'INBOX/Invoices/body-17']] as const) {
      const keys = deriveStoreKeys(key);
      if (target.endsWith(storeFileName(keys, `${area}|${name}`).slice(2))) return [area, name] as const;
    }
    throw new Error('file not matched');
  })();
  await store.write(logical[0], logical[1], Buffer.from(secret));
  assert(!(await fs.readFile(target)).equals(first), 'a fresh nonce on every write');
  // Another key puts the same logical name somewhere else.
  const names = deriveStoreKeys(newStoreKey());
  assert(!files.some((f) => f.endsWith(storeFileName(names, `${logical[0]}|${logical[1]}`).slice(2))), 'the file name depends on the key');
  // Incompressible data grows only by the header.
  const random = randomBytes(10_000);
  await store.write('area', 'random', random);
  const randomFile = (await listFiles(dir)).find((f) => !files.includes(f)) as string;
  equal((await fs.stat(randomFile)).size, random.length + 4 + 1 + 12 + 16, 'magic + flags + nonce + tag + data');
});

test('a file that was changed, cut, renamed or swapped does not decrypt', async () => {
  const { store, dir, key } = await freshStore('store-tamper');
  const keys = deriveStoreKeys(key);
  const fileOf = (area: string, name: string): string => {
    const hashed = storeFileName(keys, `${area}|${name}`);
    return path.join(store.areaDir(area), hashed.slice(0, 2), hashed.slice(2));
  };
  const long = Buffer.from('compress me '.repeat(200));
  await store.write('mail', 'a', Buffer.from('message A'));
  await store.write('mail', 'b', Buffer.from('message B'));
  await store.write('contacts', 'a', Buffer.from('contact A'));
  await store.write('mail', 'long', long);
  const a = await fs.readFile(fileOf('mail', 'a'));

  // Swapped inside an area: "b" now holds the bytes of "a".
  await fs.writeFile(fileOf('mail', 'b'), a);
  equal(await codeOf(store.read('mail', 'b')), 'CORRUPT', 'a file under another name is refused');
  equal(await store.readJson('mail', 'b'), null, 'and reads as "not there" where a rebuild is possible');
  // Swapped across areas.
  await fs.writeFile(fileOf('contacts', 'a'), a);
  equal(await codeOf(store.read('contacts', 'a')), 'CORRUPT', 'a file moved into another area is refused');
  equal((await store.read('mail', 'a'))?.toString(), 'message A', 'the original still reads');

  for (const [what, change] of [
    ['one flipped bit in the data', (box: Buffer) => void (box[box.length - 1] ^= 0x01)],
    ['one flipped bit in the tag', (box: Buffer) => void (box[20] ^= 0x80)],
    ['one flipped bit in the nonce', (box: Buffer) => void (box[6] ^= 0x01)],
    ['a changed flag byte', (box: Buffer) => void (box[4] ^= 0x01)],
  ] as [string, (box: Buffer) => void][]) {
    const box = Buffer.from(a);
    change(box);
    await fs.writeFile(fileOf('mail', 'a'), box);
    equal(await codeOf(store.read('mail', 'a')), 'CORRUPT', what);
  }
  await fs.writeFile(fileOf('mail', 'a'), a.subarray(0, a.length - 3));
  equal(await codeOf(store.read('mail', 'a')), 'CORRUPT', 'a file that was cut');
  await fs.writeFile(fileOf('mail', 'a'), a.subarray(0, 10));
  equal(await codeOf(store.read('mail', 'a')), 'CORRUPT', 'a file that is shorter than its header');
  await fs.writeFile(fileOf('mail', 'a'), Buffer.concat([Buffer.from('XXXX'), a.subarray(4)]));
  equal(await codeOf(store.read('mail', 'a')), 'CORRUPT', 'a file of another format');
  await fs.writeFile(fileOf('mail', 'a'), Buffer.alloc(0));
  equal(await codeOf(store.read('mail', 'a')), 'CORRUPT', 'an empty file');

  // The "compressed" mark is authenticated as well.
  const packed = await fs.readFile(fileOf('mail', 'long'));
  equal(packed[4] & 1, 1, 'the long text was compressed');
  const unmarked = Buffer.from(packed);
  unmarked[4] = 0;
  await fs.writeFile(fileOf('mail', 'long'), unmarked);
  equal(await codeOf(store.read('mail', 'long')), 'CORRUPT', 'the compression mark cannot be removed');
  await fs.writeFile(fileOf('mail', 'long'), packed);
  assert((await store.read('mail', 'long'))?.equals(long), 'the untouched file still reads');

  // Without the key the box is noise.
  const other = deriveStoreKeys(newStoreKey());
  let threw = false;
  try {
    unsealBytes(other, 'mail|long', packed);
  } catch {
    threw = true;
  }
  assert(threw, 'another key does not open it');
  assert(unsealBytes(keys, 'mail|long', sealBytes(keys, 'mail|long', long)).equals(long), 'the right key and name do');
});

test('areas are counted, removed and wiped separately', async () => {
  const { store, dir } = await freshStore('store-areas');
  deepEqual(await store.stats(), { files: 0, bytes: 0 }, 'empty at first');
  for (let i = 0; i < 5; i++) await store.write('mail|one', `m${i}`, randomBytes(100));
  for (let i = 0; i < 3; i++) await store.write('mail|two', `m${i}`, randomBytes(100));
  await store.write('contacts', 'c', randomBytes(100));
  equal((await store.stats('mail|one')).files, 5, 'five in the first area');
  equal((await store.stats('mail|two')).files, 3, 'three in the second');
  const all = await store.stats();
  equal(all.files, 9, 'nine altogether');
  equal(all.bytes, 9 * (100 + 33), 'and their sizes add up');
  assert(store.areaDir('mail|one') !== store.areaDir('mail|two'), 'each area has its own folder');
  equal(path.dirname(store.areaDir('contacts')), dir, 'directly below the store');
  await store.removeArea('mail|one');
  equal((await store.stats('mail|one')).files, 0, 'the first area is gone');
  equal(await store.read('mail|one', 'm0'), null, 'its entries read as nothing');
  equal((await store.read('mail|two', 'm0'))?.length, 100, 'the second area is untouched');
  await store.removeArea('never-existed'); // harmless
  await store.wipe();
  deepEqual(await store.stats(), { files: 0, bytes: 0 }, 'wiped');
  equal(existsSync(dir), false, 'the folder itself is gone');
  await store.write('contacts', 'again', Buffer.from('x'));
  equal((await store.read('contacts', 'again'))?.toString(), 'x', 'and the store works again afterwards');
});

test('many writes to the same entry end with the last one and leave no debris', async () => {
  const { store, dir } = await freshStore('store-race');
  const writes: Promise<void>[] = [];
  for (let i = 0; i < 40; i++) writes.push(store.write('area', 'same', Buffer.from(`version ${i}`)));
  for (let i = 0; i < 20; i++) writes.push(store.write('area', `other-${i}`, Buffer.from(`other ${i}`)));
  await store.idle();
  await Promise.all(writes);
  equal((await store.read('area', 'same'))?.toString(), 'version 39', 'the last write wins');
  const files = await listFiles(dir);
  equal(files.length, 21, 'one file per entry');
  equal(files.filter((f) => f.endsWith('.tmp')).length, 0, 'no temporary files');
  // A read that starts while a write is under way sees the finished write.
  const pending = store.write('area', 'same', Buffer.from('final'));
  equal((await store.read('area', 'same'))?.toString(), 'final', 'reads wait for the write of the same entry');
  await pending;
});

test('a closed store answers nothing and forgets its keys', async () => {
  const { store } = await freshStore('store-closed');
  await store.write('area', 'x', Buffer.from('data'));
  const keys = (store as unknown as { keys: { content: Buffer; names: Buffer } }).keys;
  store.close();
  assert(keys.content.every((b) => b === 0) && keys.names.every((b) => b === 0), 'the keys are overwritten');
  equal(store.isOpen, false, 'closed');
  equal(await codeOf(store.read('area', 'x')), 'LOCKED', 'no reading');
  equal(await codeOf(Promise.resolve().then(() => store.write('area', 'x', Buffer.from('y')))), 'LOCKED', 'no writing');
  equal(await codeOf(Promise.resolve().then(() => store.areaDir('area'))), 'LOCKED', 'not even the name of a folder');
  let threw = false;
  try {
    deriveStoreKeys(Buffer.alloc(16).toString('base64'));
  } catch (err) {
    threw = (err as AppError).code === 'CORRUPT';
  }
  assert(threw, 'a store key of the wrong length is refused');
  const one = deriveStoreKeys(newStoreKey());
  assert(!one.content.equals(one.names), 'the key for contents and the key for names are different keys');
});

/* ====================================================================== */
group('Replacing the key of the store');
/* ====================================================================== */

test('a new key keeps contacts, the learning filter, the outbox and the window state – and rewrites every byte', async () => {
  const engine = await unlockedEngine('rotate');
  const account = await addAccount(engine);
  await engine.rpc('settings.update', { compose: { undoSendSeconds: 120 } });
  const book = (await engine.rpc('vault.data')).addressBooks[0];
  const saved = await engine.rpc('contacts.save', contact(book.id, 'Ottilie', 'Nightingale', 'ottilie@example.net'));
  for (let i = 0; i < 6; i++) engine.core.learning.train(`spam-${i}`, ['lottery', 'winner', `token${i}`], true);
  for (let i = 0; i < 4; i++) engine.core.learning.train(`ham-${i}`, ['meeting', 'agenda', `word${i}`], false);
  const learned = await engine.rpc('filters.learningStats');
  const ui: UiState = { lastView: { kind: 'folder', accountId: account.id, folder: 'Archive/2026' }, collapsed: [account.id, 'Favourites'], folderOrder: {} };
  await engine.rpc('ui.saveState', ui);
  const ref = await seedMessage(engine, account.id, 'INBOX', 7, rawMessage('Cached message', 'This copy is thrown away with the old key.'));
  const draft = await engine.rpc('compose.create', 'new', null, { accountId: account.id, to: 'recipient@example.net', subject: 'Waiting in the outbox', format: 'plain' });
  draft.text = 'Not sent yet.';
  const queued = await engine.rpc('compose.send', draft);
  equal(queued.state, 'waiting', 'the message waits for its undo time');
  await engine.core.contacts.persistAll();
  await engine.core.learning.save();
  await engine.core.store.idle();

  const storeDir = path.join(engine.dir, STORE_FOLDER);
  const before = new Map<string, Buffer>();
  for (const file of await listFiles(storeDir)) before.set(path.relative(storeDir, file), await fs.readFile(file));
  const oldKey = engine.core.vault.data.storeKey;
  assert(before.size >= 5, 'there is something to re-encrypt');

  await engine.rpc('storage.rotateCacheKey');

  const newKey = engine.core.vault.data.storeKey;
  assert(newKey !== oldKey && Buffer.from(newKey, 'base64').length === 32, 'the vault holds a new 256-bit key');
  const after = await listFiles(storeDir);
  assert(after.length >= 4, 'the store was written again');
  for (const file of after) {
    const relative = path.relative(storeDir, file);
    assert(!before.has(relative), `"${relative}" has a new name under the new key`);
    const box = await fs.readFile(file);
    let opened = false;
    for (const name of ['state', 'index', 'data', 'ui|state']) {
      try {
        unsealBytes(deriveStoreKeys(oldKey), name, box);
        opened = true;
      } catch {
        /* expected */
      }
    }
    assert(!opened, 'the old key opens nothing');
  }
  const contacts = await engine.rpc('contacts.list', null, 'Nightingale');
  equal(contacts.length, 1, 'the contact is still there');
  equal(contacts[0].id, saved.id, 'the same contact');
  deepEqual(await engine.rpc('filters.learningStats'), learned, 'the learning filter knows what it knew');
  deepEqual((await engine.rpc('outbox.list')).map((item) => [item.id, item.subject, item.state]), [[queued.id, 'Waiting in the outbox', 'waiting']], 'the outbox still holds the message');
  deepEqual(await engine.rpc('ui.state'), ui, 'the remembered state of the window survived');
  equal((await engine.rpc('storage.cacheStats')).bodies, 0, 'cached mail was thrown away with the old key');
  await rejects(engine.rpc('mail.open', ref, OPEN), '', 'so the cached message has to be fetched again');

  // What was written back is really on disk under the new key: lock, unlock, look again.
  await engine.rpc('vault.lock');
  equal((await engine.rpc('vault.unlock', MASTER)).ok, true, 'unlocks again');
  equal((await engine.rpc('contacts.list', null, 'Nightingale')).length, 1, 'contact after unlocking');
  deepEqual(await engine.rpc('filters.learningStats'), learned, 'learning filter after unlocking');
  equal((await engine.rpc('outbox.list')).length, 1, 'outbox after unlocking');
  deepEqual(await engine.rpc('ui.state'), ui, 'window state after unlocking');
  const back = await engine.rpc('outbox.cancel', queued.id);
  equal(back?.subject, 'Waiting in the outbox', 'the waiting message can still be taken back for editing');
  equal(back?.text, 'Not sent yet.', 'with its text');
  if (back) await engine.rpc('compose.discard', back.id, false);
  equal((await engine.rpc('outbox.list')).length, 0, 'and the outbox is empty');
  await closeEngine(engine);
});

/* ====================================================================== */
group('Where the data lives');
/* ====================================================================== */

async function pathEnv(label: string, patch: Partial<PathEnvironment> = {}): Promise<PathEnvironment> {
  const base = await tempDir(label);
  return { appDataDir: path.join(base, 'AppData', 'Mailfish'), exeDir: path.join(base, 'Program'), argv: ['mailfish.exe'], env: {}, packaged: true, ...patch };
}

test('the command line beats the environment, portable mode beats the remembered folder, and the default comes last', async () => {
  const env = await pathEnv('paths');
  const defaults = resolveLocation(env);
  equal(defaults.source, 'default', 'nothing set: the default');
  equal(defaults.dataDir, path.join(env.appDataDir, 'data'), '%APPDATA%\\Mailfish\\data');
  equal(defaults.pointerFile, path.join(env.appDataDir, 'location.json'), 'where a chosen folder is remembered');

  const custom = path.join(path.dirname(env.exeDir), 'Chosen Folder');
  await fs.mkdir(env.appDataDir, { recursive: true });
  await fs.writeFile(defaults.pointerFile, JSON.stringify({ dataDir: custom }));
  equal(resolveLocation(env).source, 'custom', 'a remembered folder');
  equal(resolveLocation(env).dataDir, custom, 'is used');

  await fs.mkdir(env.exeDir, { recursive: true });
  await fs.writeFile(path.join(env.exeDir, 'portable.txt'), '');
  const portable = resolveLocation(env);
  equal(portable.source, 'portable', 'a marker next to the program switches to portable mode');
  equal(portable.dataDir, path.join(env.exeDir, 'mailfish-data'), 'the data lies next to the program');
  equal(resolveLocation({ ...env, packaged: false }).source, 'custom', 'a development build is never portable');
  await fs.rm(path.join(env.exeDir, 'portable.txt'));
  await fs.mkdir(path.join(env.exeDir, 'mailfish-data'));
  equal(resolveLocation(env).source, 'portable', 'the data folder itself is a marker too');

  const fromEnv = resolveLocation({ ...env, env: { MAILFISH_DATA_DIR: path.join(env.exeDir, 'from-env') } });
  equal(fromEnv.source, 'forced', 'the environment variable forces a folder');
  equal(fromEnv.dataDir, path.join(env.exeDir, 'from-env'), 'that folder');
  const fromArg = resolveLocation({ ...env, argv: ['mailfish.exe', `--data-dir=${path.join(env.exeDir, 'from-arg')}`], env: { MAILFISH_DATA_DIR: path.join(env.exeDir, 'from-env') } });
  equal(fromArg.dataDir, path.join(env.exeDir, 'from-arg'), 'the command line wins over the environment');
  equal(resolveLocation({ ...env, argv: ['mailfish.exe', '--data-dir', path.join(env.exeDir, 'spaced')] }).dataDir, path.join(env.exeDir, 'spaced'), 'both spellings of the switch work');
  equal(resolveLocation({ ...env, argv: ['mailfish.exe', '--data-dir=   '] }).source, 'portable', 'an empty switch is ignored');
  equal(resolveLocation({ ...env, argv: ['mailfish.exe', '--data-dir', '--other'] }).source, 'portable', 'a switch without a value is ignored');
  assert(path.isAbsolute(resolveLocation({ ...env, argv: ['mailfish.exe', '--data-dir=relative/folder'] }).dataDir), 'a relative folder is made absolute');
});

test('a damaged or misleading note about the chosen folder falls back to the default', async () => {
  const env = await pathEnv('paths-pointer', { packaged: false });
  const pointer = path.join(env.appDataDir, 'location.json');
  await fs.mkdir(env.appDataDir, { recursive: true });
  for (const [what, content] of [
    ['not JSON', '{ nope'],
    ['a relative path', JSON.stringify({ dataDir: 'somewhere/else' })],
    ['a number', JSON.stringify({ dataDir: 42 })],
    ['an empty text', JSON.stringify({ dataDir: '   ' })],
    ['no entry at all', JSON.stringify({})],
    ['the default folder itself', JSON.stringify({ dataDir: path.join(env.appDataDir, 'data').toUpperCase() })],
  ] as const) {
    await fs.writeFile(pointer, content);
    const resolved = resolveLocation(env);
    equal(resolved.source, 'default', what);
    equal(resolved.dataDir, path.join(env.appDataDir, 'data'), `${what}: the default folder`);
  }
});

test('a folder is checked before it is used', async () => {
  const base = await tempDir('paths-probe');
  const empty = await probeDirectory(base);
  deepEqual([empty.exists, empty.writable, empty.vaultExists, empty.settingsExists, empty.error], [true, true, false, false, undefined], 'an empty folder is fine');
  const missing = await probeDirectory(path.join(base, 'not', 'yet', 'there'));
  deepEqual([missing.exists, missing.writable, missing.error], [false, true, undefined], 'a folder that can be created is fine too');
  equal((await fs.readdir(base)).length, 0, 'probing leaves nothing behind');
  const file = path.join(base, 'a-file.txt');
  await fs.writeFile(file, 'x');
  equal((await probeDirectory(file)).error, 'This path is a file, not a folder.', 'a file is not a folder');
  equal((await probeDirectory('relative/path')).error, 'Please choose an absolute path.', 'relative paths are refused');
  await fs.writeFile(path.join(base, VAULT_FILE), '{}');
  await fs.writeFile(path.join(base, SETTINGS_FILE), '{}');
  const used = await probeDirectory(base);
  deepEqual([used.vaultExists, used.settingsExists], [true, true], 'an existing vault and settings file are noticed');
  const described = describeLocation({ dataDir: base, defaultDir: path.join(base, 'default'), source: 'custom', pointerFile: path.join(base, 'location.json') });
  deepEqual([described.vaultFile, described.settingsFile, described.vaultExists, described.available, described.source], [path.join(base, VAULT_FILE), path.join(base, SETTINGS_FILE), true, true, 'custom'], 'the description of a location');
});

test('moving the data copies vault, preferences and store, verifies them and remembers the new folder', async () => {
  const env = await pathEnv('paths-move', { packaged: false });
  const current = resolveLocation(env);
  await fs.mkdir(path.join(current.dataDir, STORE_FOLDER, 'aa', 'bb'), { recursive: true });
  await fs.writeFile(path.join(current.dataDir, VAULT_FILE), 'vault-bytes');
  await fs.writeFile(path.join(current.dataDir, `${VAULT_FILE}.bak`), 'backup-bytes');
  await fs.writeFile(path.join(current.dataDir, SETTINGS_FILE), '{"a":1}');
  await fs.writeFile(path.join(current.dataDir, STORE_FOLDER, 'aa', 'bb', 'cc'), randomBytes(500));
  const target = path.join(path.dirname(env.exeDir), 'New Home');

  equal(await codeOf(changeLocation(current, 'relative', 'move', false)), 'BAD_PATH', 'a relative target is refused');
  equal(await codeOf(changeLocation(current, target, 'use', false)), 'NO_VAULT', '"use" needs a vault in the target');
  equal(await codeOf(changeLocation({ ...current, source: 'forced' }, target, 'move', false)), 'LOCATION_FIXED', 'a folder fixed on the command line cannot be changed');
  equal(await codeOf(changeLocation({ ...current, source: 'portable' }, target, 'move', false)), 'LOCATION_FIXED', 'nor in portable mode');
  equal(existsSync(current.pointerFile), false, 'refused changes remember nothing');

  await changeLocation(current, target, 'move', false);
  for (const name of [VAULT_FILE, `${VAULT_FILE}.bak`, SETTINGS_FILE]) assert((await fs.readFile(path.join(target, name))).equals(await fs.readFile(path.join(current.dataDir, name))), `${name} was copied`);
  assert((await fs.readFile(path.join(target, STORE_FOLDER, 'aa', 'bb', 'cc'))).equals(await fs.readFile(path.join(current.dataDir, STORE_FOLDER, 'aa', 'bb', 'cc'))), 'the encrypted store was copied');
  assert(existsSync(path.join(current.dataDir, VAULT_FILE)), 'without "remove", the old copy stays');
  const moved = resolveLocation(env);
  equal(moved.source, 'custom', 'the new folder is remembered');
  equal(moved.dataDir, target, 'and used from the next start');

  // A folder that already holds a vault is never overwritten.
  const occupied = path.join(path.dirname(env.exeDir), 'Occupied');
  await fs.mkdir(occupied, { recursive: true });
  await fs.writeFile(path.join(occupied, VAULT_FILE), 'someone-elses-vault');
  equal(await codeOf(changeLocation(moved, occupied, 'move', false)), 'VAULT_EXISTS', 'moving onto another vault is refused');
  equal(await codeOf(changeLocation(moved, occupied, 'fresh', false)), 'VAULT_EXISTS', 'so is starting fresh there');
  equal(await fs.readFile(path.join(occupied, VAULT_FILE), 'utf8'), 'someone-elses-vault', 'the other vault is untouched');
  await changeLocation(moved, occupied, 'use', false);
  equal(resolveLocation(env).dataDir, occupied, '"use" adopts it');
  equal(await fs.readFile(path.join(occupied, SETTINGS_FILE), 'utf8'), '{"a":1}', 'and brings the preferences along when there are none');

  // Moving back to the default with "remove": the pointer disappears, the old folder is emptied.
  await fs.rm(current.dataDir, { recursive: true, force: true });
  const fromTarget = { ...moved, dataDir: target };
  await changeLocation(fromTarget, current.defaultDir, 'move', true);
  equal(existsSync(current.pointerFile), false, 'the default needs no note');
  equal(resolveLocation(env).source, 'default', 'the default is used again');
  equal(await fs.readFile(path.join(current.defaultDir, VAULT_FILE), 'utf8'), 'vault-bytes', 'the vault arrived');
  deepEqual((await fs.readdir(target)).sort(), [], 'the folder it came from is empty');
  await changeLocation(resolveLocation(env), current.defaultDir, 'move', false); // moving to where it already is changes nothing
  equal(await fs.readFile(path.join(current.defaultDir, VAULT_FILE), 'utf8'), 'vault-bytes', 'still there');
});

/* ====================================================================== */
group('Preferences');
/* ====================================================================== */

test('the default preferences are valid as they are', async () => {
  const dir = await tempDir('settings-default');
  const store = new SettingsStore(path.join(dir, SETTINGS_FILE));
  deepEqual(store.get(), DEFAULT_SETTINGS, 'checking the defaults changes nothing');
  equal(existsSync(path.join(dir, SETTINGS_FILE)), false, 'reading writes no file');
  assert(BUILTIN_THEMES.some((theme) => theme.id === DEFAULT_SETTINGS.appearance.themeId), 'the default theme exists');
  equal(DEFAULT_SETTINGS.privacy.remoteImages, 'ask', 'remote pictures are not loaded on their own');
  equal(DEFAULT_SETTINGS.privacy.blockTrackers, true, 'trackers are blocked');
  equal(DEFAULT_SETTINGS.privacy.readReceipts, 'never', 'read receipts are not sent');
  equal(DEFAULT_SETTINGS.privacy.identifyClient, false, 'the server is not told which program connects');
  equal(DEFAULT_SETTINGS.privacy.userAgentHeader, false, 'messages do not name the program');
  equal(DEFAULT_SETTINGS.security.revealRequiresPassword, true, 'showing a password needs the master password');
  equal(DEFAULT_SETTINGS.security.minTls, 'TLSv1.2', 'nothing older than TLS 1.2');
  assert(DEFAULT_SETTINGS.security.autoLockMinutes > 0, 'the vault locks by itself');
  equal(DEFAULT_SETTINGS.general.advancedMode, false, 'the developer tools are off');
});

test('values out of range are corrected and unknown entries dropped', async () => {
  const dir = await tempDir('settings-sanitize');
  const file = path.join(dir, SETTINGS_FILE);
  const store = new SettingsStore(file);
  const changed = store.update({
    appearance: { uiScale: 9, sidebarWidth: 5, listWidth: 99999, customThemes: 'nope' as never },
    layout: { previewLines: 12, readingPane: 'top' as never },
    reading: { textSize: 1000, markReadSeconds: 999 },
    compose: { undoSendSeconds: 100000, fontSize: -3, autosaveSeconds: -1 },
    security: { autoLockMinutes: -5, clipboardClearSeconds: 1e9, minTls: 'SSLv3' as never },
    privacy: { remoteImages: 'yes please' as never },
    window: { width: 10, height: 100000 },
    keybindings: { 'mail.compose': 'Ctrl+M', 'evil.action': 'Ctrl+E', 'mail.reply': 7 as never },
  });
  equal(changed.appearance.uiScale, 1.5, 'the zoom has an upper limit');
  equal(changed.appearance.sidebarWidth, 180, 'the sidebar a minimum width');
  equal(changed.appearance.listWidth, 1200, 'the list a maximum width');
  deepEqual(changed.appearance.customThemes, [], 'themes must be a list');
  equal(changed.layout.previewLines, 3, 'at most three preview lines');
  equal(changed.layout.readingPane, 'right', 'an unknown position falls back');
  equal(changed.reading.textSize, 28, 'text size');
  equal(changed.reading.markReadSeconds, 60, 'mark-as-read delay');
  equal(changed.compose.undoSendSeconds, 120, 'undo send is at most two minutes');
  equal(changed.compose.autosaveSeconds, 0, 'negative autosave means off');
  equal(changed.security.autoLockMinutes, 0, 'a negative auto-lock means off, not "never reached"');
  equal(changed.security.clipboardClearSeconds, 3600, 'clipboard clearing has a limit');
  equal(changed.security.minTls, 'TLSv1.2', 'the oldest allowed TLS version cannot be lowered below 1.2');
  equal(changed.privacy.remoteImages, 'ask', 'an unknown picture policy means asking');
  equal(changed.window.width, 760, 'the window keeps a usable size');
  equal(changed.window.height, 10000, 'in both directions');
  equal(changed.keybindings['mail.compose'], 'Ctrl+M', 'a changed shortcut is kept');
  equal(changed.keybindings['mail.reply'], DEFAULT_KEYBINDINGS['mail.reply'], 'a shortcut of the wrong type falls back');
  assert(!('evil.action' in changed.keybindings), 'unknown actions are dropped');
  deepEqual(Object.keys(changed.keybindings), Object.keys(DEFAULT_KEYBINDINGS), 'every action has a binding');
  store.update({ evil: { nested: true }, appearance: { injected: 'x' } } as never);
  assert(!('evil' in store.get()) && !('injected' in store.get().appearance), 'sections and keys that do not exist are not stored');
  store.update({ security: { minTls: 'TLSv1.3' }, layout: { readingPane: 'bottom' } });
  equal(store.get().security.minTls, 'TLSv1.3', 'TLS 1.3 only can be chosen');
  equal(store.get().layout.readingPane, 'bottom', 'valid values pass');

  await store.flush();
  const reloaded = new SettingsStore(file);
  deepEqual(reloaded.get(), store.get(), 'what was saved is what is loaded');
  // Types that do not fit are replaced by the defaults when loading.
  await fs.writeFile(file, JSON.stringify({ appearance: { themeId: 42, uiScale: 'huge' }, privacy: 'none', security: { autoLockMinutes: '15', revealRequiresPassword: 'no' }, reading: null }));
  const repaired = new SettingsStore(file).get();
  equal(repaired.appearance.themeId, DEFAULT_SETTINGS.appearance.themeId, 'a number is not a theme');
  equal(repaired.appearance.uiScale, 1, 'a word is not a zoom factor');
  deepEqual(repaired.privacy, DEFAULT_SETTINGS.privacy, 'a section of the wrong type is replaced as a whole');
  equal(repaired.security.revealRequiresPassword, true, 'a protection cannot be switched off with a value of the wrong type');
  deepEqual(repaired.reading, DEFAULT_SETTINGS.reading, 'null is not a section');
  await fs.writeFile(file, 'this is not JSON');
  deepEqual(new SettingsStore(file).get(), DEFAULT_SETTINGS, 'a damaged file means defaults, not a crash');
});

test('a change of the wrong shape changes nothing – it never resets what was chosen', async () => {
  const dir = await tempDir('settings-shape');
  const store = new SettingsStore(path.join(dir, SETTINGS_FILE));
  store.update({ appearance: { themeId: 'paper', uiScale: 1.25 }, privacy: { remoteImages: 'never', blockTrackers: true }, security: { autoLockMinutes: 3, kdfProfile: 'strong' }, window: { width: 1234, height: 800 }, keybindings: { 'mail.compose': 'Ctrl+M' } });
  const chosen = JSON.stringify(store.get());
  for (const bad of ['evil', 5, true, [], [{ appearance: { themeId: 'dark' } }], null, undefined, () => ({})]) {
    store.update(bad as never);
    equal(JSON.stringify(store.get()), chosen, `a patch that is ${Array.isArray(bad) ? 'a list' : typeof bad}`);
  }
  for (const bad of [{ privacy: 'none' }, { privacy: null }, { privacy: [] }, { security: 0 }, { appearance: 'dark' }, { keybindings: 'none' }, { window: 'big' }, { privacy: { remoteImages: null } }, { privacy: { blockTrackers: 'no' } }, { security: { autoLockMinutes: '0' } }, { appearance: { uiScale: { valueOf: () => 1 } } }]) {
    store.update(bad as never);
    equal(JSON.stringify(store.get()), chosen, `a patch like ${JSON.stringify(bad)}`);
  }
  // A valid part next to an invalid one is applied.
  store.update({ privacy: { blockTrackers: 'no', cleanLinks: false }, appearance: 7 } as never);
  equal(store.get().privacy.cleanLinks, false, 'the valid part is applied');
  equal(store.get().privacy.blockTrackers, true, 'the invalid part is not');
  equal(store.get().appearance.themeId, 'paper', 'and the rest stays');
  // The window may gain a position, which the defaults do not have.
  store.update({ window: { x: 40, y: 60 } } as never);
  deepEqual([(store.get().window as { x?: number }).x, (store.get().window as { y?: number }).y, store.get().window.width], [40, 60, 1234], 'the position of the window is remembered');
  store.update({ window: { x: { evil: true } } } as never);
  equal((store.get().window as { x?: number }).x, 40, 'but only as a number');
});

test('resetting keeps the window and the protection level of the vault', async () => {
  const engine = await shared();
  await engine.rpc('settings.update', { appearance: { themeId: 'paper', uiScale: 1.25 }, privacy: { remoteImages: 'always' }, general: { advancedMode: true }, window: { width: 1111, height: 777, maximized: true }, security: { kdfProfile: 'strong', autoLockMinutes: 3 } });
  const before = await engine.rpc('settings.get');
  equal(before.appearance.themeId, 'paper', 'changed');
  const after = await engine.rpc('settings.reset');
  deepEqual(after.window, { width: 1111, height: 777, maximized: true }, 'the window is where it was');
  equal(after.security.kdfProfile, 'strong', 'the level describes the vault and stays');
  deepEqual({ ...after, window: DEFAULT_SETTINGS.window, security: { ...after.security, kdfProfile: DEFAULT_SETTINGS.security.kdfProfile } }, DEFAULT_SETTINGS, 'everything else is back to the defaults');
  deepEqual(await engine.rpc('settings.get'), after, 'and stays that way');
  await engine.rpc('settings.update', { security: { kdfProfile: 'standard' } });
});

/* ====================================================================== */
group('What the window may ask for');
/* ====================================================================== */

const withAccount = lazy(async () => {
  const engine = await unlockedEngine('rpc');
  const account = await addAccount(engine);
  const ref = await seedMessage(engine, account.id, 'INBOX', 1, rawMessage('A message', 'Body text.'));
  return { engine, account, ref };
});

test('while locked, only starting, unlocking and the look of the window are answered', async () => {
  const engine = await unlockedEngine('rpc-locked');
  const account = await addAccount(engine);
  await engine.rpc('vault.lock');
  const methods = Object.keys(engine.handlers);
  assert(methods.length > 120, `all requests are known (${methods.length})`);
  for (const allowed of ALLOWED_WHILE_LOCKED) assert(methods.includes(allowed), `"${allowed}" is a real request`);
  let refused = 0;
  for (const method of methods) {
    if (ALLOWED_WHILE_LOCKED.has(method)) continue;
    // Arguments that would work when unlocked, so that only the lock can be the reason for a refusal.
    for (const args of [[], [account.id], [{ accountId: account.id, folder: 'INBOX', uid: 1 }, OPEN], [MASTER], [account.id, 'imap', MASTER]]) {
      equal(await codeOf(dispatch(engine.core, engine.handlers, method, args)), 'LOCKED', `"${method}" while locked`);
    }
    refused++;
  }
  equal(refused, methods.length - ALLOWED_WHILE_LOCKED.size, 'every other request is refused');
  // The list of exceptions itself: nothing in it can read or change mail, contacts or secrets.
  deepEqual(
    [...ALLOWED_WHILE_LOCKED].sort(),
    ['app.info', 'app.licenseText', 'app.openExternal', 'app.quit', 'app.relaunch', 'app.setBadge', 'app.setTitleBar', 'app.thirdPartyNotices', 'dialog.open', 'settings.get', 'settings.update', 'storage.location', 'storage.probe', 'storage.resetLocation', 'storage.setLocation', 'vault.create', 'vault.lock', 'vault.status', 'vault.unlock'],
    'the exceptions are exactly these',
  );
  for (const sensitive of ['vault.data', 'vault.verifyPassword', 'vault.changePassword', 'vault.exportBackup', 'accounts.revealPassword', 'settings.reset', 'storage.cacheStats', 'storage.clearCache', 'storage.rotateCacheKey', 'dialog.save', 'dialog.readTextFile', 'dialog.writeTextFile', 'clipboard.read', 'clipboard.write', 'ui.state', 'dev.trace', 'prompt.respond', 'contacts.photoUrl', 'outbox.list', 'compose.recover']) {
    assert(methods.includes(sensitive) && !ALLOWED_WHILE_LOCKED.has(sensitive), `"${sensitive}" needs an unlocked vault`);
  }
  // The harmless ones do answer.
  equal((await engine.rpc('app.info')).name, 'Mailfish', 'the name of the program');
  equal((await engine.rpc('vault.status')).unlocked, false, 'the status of the vault');
  equal((await engine.rpc('settings.get')).appearance.themeId, DEFAULT_SETTINGS.appearance.themeId, 'how the window looks');
  equal((await engine.rpc('storage.location')).vaultExists, true, 'where the vault lies');
  // Deliberate: the preferences are plain, non-secret JSON and the lock screen applies theme and zoom, so they can be changed while locked.
  equal((await engine.rpc('settings.update', { appearance: { uiScale: 1.1 } })).appearance.uiScale, 1.1, 'the preferences can be changed while locked');
  await rejects(engine.rpc('settings.reset'), 'LOCKED', 'but not thrown away');
  await rejects(engine.rpc('vault.create', MASTER, 'standard'), 'VAULT_EXISTS', 'creating a vault over the locked one is refused');
  await closeEngine(engine);
});

test('requests that do not exist are refused, whatever they are called', async () => {
  const { engine } = await withAccount();
  for (const method of ['nope', '', 'constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf', 'vault.data ', 'VAULT.DATA', 'vault..data', 42, null, undefined, {}, ['vault.data']]) {
    equal(await codeOf(dispatch(engine.core, engine.handlers, method, [])), 'INVALID', `request ${JSON.stringify(method) ?? 'undefined'}`);
  }
  // Arguments that are not a list are treated as "no arguments".
  equal(((await dispatch(engine.core, engine.handlers, 'app.info', 'not a list')) as { name: string }).name, 'Mailfish', 'a text instead of arguments');
  equal(await codeOf(dispatch(engine.core, engine.handlers, 'accounts.delete', { 0: 'x' })), 'INVALID', 'an object instead of arguments');
});

test('messages, folders and ids are checked before anything is done with them', async () => {
  const { engine, account, ref } = await withAccount();
  const call = (method: string, ...args: unknown[]): Promise<string> => codeOf(dispatch(engine.core, engine.handlers, method, args));
  for (const bad of [null, undefined, 'x', 7, [], {}, { accountId: 5, folder: 'INBOX', uid: 1 }, { accountId: account.id, folder: 9, uid: 1 }, { ...ref, uid: 0 }, { ...ref, uid: -1 }, { ...ref, uid: 1.5 }, { ...ref, uid: '1' }, { ...ref, uid: NaN }, { ...ref, folder: 'x'.repeat(2001) }]) {
    equal(await call('mail.open', bad, OPEN), 'INVALID', `mail.open with ${JSON.stringify(bad)?.slice(0, 60)}`);
    equal(await call('mail.setFlags', [bad], { seen: true }), 'INVALID', 'the same inside a list');
    equal(await call('mail.delete', [ref, bad], true), 'INVALID', 'one bad entry spoils the list');
  }
  equal(await call('mail.delete', 'everything', true), 'INVALID', 'a text is not a list of messages');
  equal(await call('mail.open', { ...ref, uid: 999 }, OPEN), 'GONE', 'a message that is not there');
  equal(await call('mail.open', { ...ref, accountId: 'no-such-account' }, OPEN), 'NOT_FOUND', 'an account that is not there');
  equal(await call('mail.open', { ...ref, extra: 'ignored' }, OPEN), 'no error', 'a valid message with an extra field is fine');

  for (const bad of ['', '   ', 'a\r\nb', 'a\nb', 'a\0b', 'x'.repeat(2001), 5, null, undefined, ['INBOX'], { path: 'INBOX' }]) {
    equal(await call('folders.create', account.id, bad), 'INVALID', `a folder called ${JSON.stringify(bad)?.slice(0, 30)}`);
    equal(await call('folders.rename', account.id, 'INBOX', bad), 'INVALID', 'the same as a new name');
    equal(await call('mail.move', [ref], { folder: bad }), 'INVALID', 'the same as a target');
    equal(await call('mail.copy', [ref], bad), 'INVALID', 'the same as a copy target');
    equal(await call('filters.run', account.id, bad, null), 'INVALID', 'the same for running filters');
  }
  for (const bad of [null, undefined, 'trash', {}, { role: 'outbox' }, { role: 'INBOX' }, { role: ['trash'] }]) equal(await call('mail.move', [ref], bad), 'INVALID', `a move target ${JSON.stringify(bad)}`);

  for (const bad of [123, null, undefined, {}, ['a'], 'x'.repeat(65)]) {
    equal(await call('accounts.delete', bad), 'INVALID', `an account id ${JSON.stringify(bad)?.slice(0, 20)}`);
    equal(await call('folders.list', bad), 'INVALID', 'the same for the folder list');
    equal(await call('mail.closeView', bad), 'INVALID', 'the same for a view token');
    equal(await call('signatures.delete', bad), 'INVALID', 'the same for a signature');
    equal(await call('contacts.get', bad), 'INVALID', 'the same for a contact');
  }
  equal(await call('accounts.delete', 'no-such-account'), 'no error', 'deleting what is not there is not an error');
  equal(await call('folders.list', 'no-such-account'), 'NOT_FOUND', 'the folders of an unknown account');
  equal((await engine.rpc('vault.data')).accounts.length, 1, 'the account is still there after all of this');

  for (const bad of [null, undefined, 'inbox', 5, {}, { view: 'inbox' }, { view: null }]) equal(await call('mail.list', bad), 'INVALID', `a list request ${JSON.stringify(bad)}`);
  const request: ListRequest = { view: { kind: 'folder', accountId: account.id, folder: 'INBOX' }, query: '', scope: 'folder', sort: 'date', ascending: false, conversations: false, offset: 0, limit: 50 };
  equal(await call('mail.list', { ...request, query: 'x'.repeat(4001) }), 'INVALID', 'a search text that is too long');
  equal(await call('mail.list', { ...request, query: 7 }), 'INVALID', 'a search that is not text');
  const lenient = await engine.rpc('mail.list', { ...request, sort: 'evil; DROP TABLE' as never, scope: 'everything' as never, offset: 'x' as never, limit: 1.5 as never });
  equal(lenient.rows.length, 1, 'unknown sort orders and scopes fall back to the defaults');
  equal(lenient.rows[0].subject, 'A message', 'and the list is the usual one');

  equal(await call('compose.create', 'evil', null, {}), 'INVALID', 'an unknown way of composing');
  equal(await call('compose.create', 'reply', { ...ref, uid: 0 }, {}), 'INVALID', 'replying to an invalid message');
  equal(await call('lists.addEntry', 'grey', 'x@example.org'), 'INVALID', 'a list that does not exist');
  equal(await call('lists.addEntry', 'block', 'x'.repeat(321)), 'INVALID', 'an entry that is too long');
  equal(await call('mail.setFlags', [ref], { addKeywords: [1, 2] }), 'INVALID', 'keywords must be text');
  equal(await call('mail.setFlags', [ref], { addKeywords: 'x'.repeat(10) }), 'INVALID', 'and a list');
  equal(await call('accounts.test', 'pop3', { host: 'x', port: 110 }), 'INVALID', 'a protocol Mailfish does not speak');
  equal(await call('accounts.test', 'imap', { host: 5, port: 993 }), 'INVALID', 'a server without a name');
  equal(await call('accounts.test', 'imap', { host: 'mail.example.org', port: '993' }), 'INVALID', 'a port that is not a number');
  equal(await call('accounts.test', 'imap', null), 'INVALID', 'no server at all');
  equal(await call('storage.probe', 5), 'INVALID', 'a folder that is not text');
  equal(await call('storage.setLocation', engine.dir, 'copy', false), 'INVALID', 'an unknown way of moving the data');
  equal(await call('storage.setLocation', 5, 'move', false), 'INVALID', 'a target folder that is not text');
  equal(await call('storage.setLocation', 'x'.repeat(5000), 'fresh', false), 'INVALID', 'or of absurd length');
  assert(engine.core.unlocked, 'a refused move does not shut anything down');
  // Refusals that only show when the folder is looked at come before the shutdown as well: the tests run with a
  // fixed data folder, which cannot be moved at all.
  for (const mode of ['move', 'use', 'fresh']) equal(await call('storage.setLocation', path.join(engine.dir, 'elsewhere'), mode, false), 'LOCATION_FIXED', `a fixed data folder is not changed (${mode})`);
  equal(await call('storage.resetLocation'), 'LOCATION_FIXED', 'nor reset');
  assert(engine.core.unlocked, 'and the vault is still open afterwards');
  // vault.unlock answers { ok: false } instead of failing, so that the lock screen can show the reason.
  const absurd = (await dispatch(engine.core, engine.handlers, 'vault.unlock', ['x'.repeat(1025)])) as { ok: boolean; error?: string };
  equal(absurd.ok, false, 'a master password of absurd length is refused');
  assert(absurd.error !== 'Wrong master password.', `and not even tried (${absurd.error})`);
  equal(((await dispatch(engine.core, engine.handlers, 'vault.unlock', [{ length: 12 }])) as { ok: boolean }).ok, false, 'so is one that is not text');
  equal(await call('vault.verifyPassword', { length: 3 }), 'INVALID', 'nor one that is not text');
  equal(await call('vault.changePassword', MASTER, 12345678, 'standard', false), 'INVALID', 'a new password that is not text');
});

test('saving an account, a tag, a rule or an address book checks what it is given', async () => {
  const { engine } = await withAccount();
  const call = (method: string, ...args: unknown[]): Promise<string> => codeOf(dispatch(engine.core, engine.handlers, method, args));
  const input = { name: 'X', email: 'x@example.org', color: '#123456', enabled: false, imap: { host: '127.0.0.1', port: 1, security: 'tls', username: 'x', password: 'p' }, smtp: { host: '127.0.0.1', port: 1, security: 'tls', username: '', sameAsImap: true, noAuth: false }, identities: [], defaultIdentityId: '', special: {}, sync: { push: true, intervalMinutes: 10, offlineDays: 30, offlineMaxKb: 2048, subscribedOnly: false }, saveSent: false, deleteMode: 'trash' };
  equal(await call('accounts.save', { ...input, email: 'not an address' }), 'INVALID', 'an e-mail address without @');
  equal(await call('accounts.save', { ...input, email: 'a b@example.org' }), 'INVALID', 'an address with a space');
  equal(await call('accounts.save', { ...input, imap: { ...input.imap, host: '' } }), 'INVALID', 'no incoming server');
  equal(await call('accounts.save', { ...input, imap: { ...input.imap, host: 'mail.example.org/evil' } }), 'INVALID', 'a server name with a path');
  equal(await call('accounts.save', { ...input, imap: { ...input.imap, host: 'user@mail.example.org' } }), 'INVALID', 'a server name with a user in it');
  equal(await call('accounts.save', { ...input, imap: { ...input.imap, port: 0 } }), 'INVALID', 'port 0');
  equal(await call('accounts.save', { ...input, imap: { ...input.imap, port: 70000 } }), 'INVALID', 'a port above 65535');
  equal(await call('accounts.save', { ...input, imap: { ...input.imap, username: '  ' } }), 'INVALID', 'no user name');
  equal(await call('accounts.save', { ...input, identities: [{ id: '', name: 'X', email: 'broken', replyTo: '', organization: '', signatureId: null, autoBcc: '' }] }), 'INVALID', 'an identity with a broken address');
  for (const bad of [null, undefined, 'account', 5, []]) assert((await call('accounts.save', bad)) !== 'no error', `accounts.save with ${JSON.stringify(bad)} is refused`);
  equal((await engine.rpc('vault.data')).accounts.length, 1, 'none of them was saved');

  equal(await call('tags.save', { keyword: 'with space', name: 'X', color: '#000000' }), 'INVALID', 'a keyword with a space');
  equal(await call('tags.save', { keyword: 'quote"', name: 'X', color: '#000000' }), 'INVALID', 'a keyword that would break an IMAP command');
  equal(await call('tags.save', { keyword: 'a\r\nb', name: 'X', color: '#000000' }), 'INVALID', 'a keyword with a line break');
  equal(await call('tags.save', { keyword: 'grüße', name: 'X', color: '#000000' }), 'INVALID', 'a keyword outside ASCII');
  equal(await call('tags.save', { keyword: 'fine_tag', name: '  ', color: '#000000' }), 'INVALID', 'a tag without a name');
  equal(await call('signatures.save', { name: '', html: '<p>x</p>' }), 'INVALID', 'a signature without a name');
  equal(await call('signatures.save', { name: 'x', html: 5 }), 'INVALID', 'a signature that is not text');
  equal(await call('snippets.save', { name: 'x', shortcut: 'two words', subject: '', html: '<p>x</p>', category: '' }), 'INVALID', 'a shortcut with a space');
  equal(await call('filters.save', { name: 'No actions', enabled: true, accountIds: [], root: { kind: 'group', id: 'g', match: 'all', children: [] }, actions: [], notes: '' }), 'INVALID', 'a rule without an action');
  equal(await call('filters.save', { name: ' ', enabled: true, accountIds: [], root: { kind: 'group', id: 'g', match: 'all', children: [] }, actions: [{ type: 'flag' }], notes: '' }), 'INVALID', 'a rule without a name');
  equal(await call('lists.delete', 'list-block'), 'INVALID', 'the block list cannot be deleted');
  equal(await call('lists.delete', 'list-allow'), 'INVALID', 'nor the allow list');

  const book = { name: 'Remote', color: '#123456', kind: 'carddav', url: '', username: 'u', password: 'p', autocomplete: true, readOnly: false, syncMinutes: 0 };
  equal(await call('books.save', { ...book, url: 'ftp://dav.example.org/' }), 'INVALID', 'contacts are not synchronised over FTP');
  equal(await call('books.save', { ...book, url: 'https://user:secret@dav.example.org/' }), 'INVALID', 'no password inside the address');
  equal(await call('books.save', { ...book, url: 'not a url' }), 'INVALID', 'an address that is none');
  equal(await call('books.save', { ...book, name: ' ' }), 'INVALID', 'a book without a name');

  // Signatures and snippets are cleaned like any other HTML before they are stored.
  const signature = await engine.rpc('signatures.save', { name: 'Hostile', html: '<p onclick="steal()">Regards<script>alert(1)</script><img src="x" onerror="alert(2)"><a href="javascript:alert(3)">link</a></p>' });
  excludes(signature.html, /<script|onclick|onerror|javascript:/i, 'a signature cannot carry code');
  includes(signature.html, 'Regards', 'its text stays');
  const snippet = await engine.rpc('snippets.save', { name: 'Hostile', shortcut: ';h', subject: '', html: '<iframe src="https://evil.example"></iframe><b>bold</b><form action="https://evil.example"><input name="x"></form>', category: '' });
  excludes(snippet.html, /<iframe|<form|<input|evil\.example/i, 'nor can a text snippet');
  includes(snippet.html, '<b>bold</b>', 'formatting stays');
  equal(await call('snippets.save', { name: 'Twin', shortcut: ';h', subject: '', html: '<p>x</p>', category: '' }), 'DUPLICATE', 'two snippets cannot share a shortcut');
  await engine.rpc('signatures.delete', signature.id);
  await engine.rpc('snippets.delete', snippet.id);
});

test('files are only touched when the user chose them in a dialog', async () => {
  const { engine } = await withAccount();
  const dir = await tempDir('rpc-files');
  const secret = path.join(dir, 'secret.txt');
  const chosen = path.join(dir, 'chosen.txt');
  await fs.writeFile(secret, 'not for the page');
  await fs.writeFile(chosen, 'picked by the user');
  await rejects(engine.rpc('dialog.readTextFile', secret), 'DENIED', 'a file nobody picked cannot be read');
  await rejects(engine.rpc('dialog.readTextFile', 'C:\\Windows\\win.ini'), 'DENIED', 'nor a file of the system');
  await rejects(engine.rpc('dialog.writeTextFile', path.join(dir, 'planted.txt'), 'x'), 'DENIED', 'nor written');
  equal(existsSync(path.join(dir, 'planted.txt')), false, 'nothing was written');
  const book = (await engine.rpc('vault.data')).addressBooks[0];
  await rejects(engine.rpc('contacts.import', book.id, secret), 'DENIED', 'importing needs a picked file too');
  await rejects(engine.rpc('contacts.save', { ...contact(book.id, 'Photo', 'Thief', 'p@example.org'), photoPath: secret }), 'DENIED', 'so does a contact photo');
  equal((await engine.rpc('contacts.list', null, 'Thief')).length, 0, 'the contact was not saved');

  engine.dialog.open = [chosen];
  deepEqual(await engine.rpc('dialog.open', { title: 'Pick' }), [chosen], 'the dialog returns what the user picked');
  equal(await engine.rpc('dialog.readTextFile', chosen), 'picked by the user', 'that file can be read');
  equal(await engine.rpc('dialog.readTextFile', chosen.toUpperCase()), 'picked by the user', 'however its name is spelled');
  await rejects(engine.rpc('dialog.readTextFile', secret), 'DENIED', 'its neighbour still cannot');
  await rejects(engine.rpc('dialog.readTextFile', path.join(dir, 'sub', '..', 'secret.txt')), 'DENIED', 'not through a detour either');
  equal(await engine.rpc('dialog.readTextFile', path.join(dir, 'sub', '..', 'chosen.txt')), 'picked by the user', 'paths are compared in their resolved form');
  engine.dialog.open = null;
  equal(await engine.rpc('dialog.open', {}), null, 'a cancelled dialog approves nothing');
  const target = path.join(dir, 'export.txt');
  engine.dialog.save = target;
  equal(await engine.rpc('dialog.save', { title: 'Save' }), target, 'a save dialog approves its target');
  await engine.rpc('dialog.writeTextFile', target, 'written');
  equal(await fs.readFile(target, 'utf8'), 'written', 'which can then be written');
  await rejects(engine.rpc('dialog.writeTextFile', target, 5 as never), 'INVALID', 'only text');
  engine.dialog.save = null;
  const big = path.join(dir, 'big.txt');
  await fs.writeFile(big, Buffer.alloc(4 * 1024 * 1024 + 1, 0x61));
  engine.dialog.open = [big];
  await engine.rpc('dialog.open', {});
  await rejects(engine.rpc('dialog.readTextFile', big), 'TOO_LARGE', 'a file of more than 4 MB is not loaded into the page');
  engine.dialog.open = null;
});

test('only web and mail links leave the program, without their tracking parameters', async () => {
  const { engine } = await withAccount();
  engine.opened.length = 0;
  for (const bad of ['file:///C:/Windows/System32/calc.exe', 'javascript:alert(1)', 'data:text/html,<script>alert(1)</script>', 'vbscript:msgbox(1)', 'ms-settings:privacy', 'smb://server/share', 'mailfish://app/index.html', 'mailfish-view://token/', 'not a url', '', 5, null]) {
    assert((await codeOf(dispatch(engine.core, engine.handlers, 'app.openExternal', [bad]))) !== 'no error', `${JSON.stringify(bad)} is not opened`);
  }
  equal(await codeOf(dispatch(engine.core, engine.handlers, 'app.openExternal', [`https://example.org/${'x'.repeat(8200)}`])), 'INVALID', 'an address of absurd length');
  deepEqual(engine.opened, [], 'nothing was handed to Windows');
  await engine.rpc('app.openExternal', 'https://shop.example.org/item?id=7&utm_source=newsletter&utm_campaign=spring&fbclid=abc&gclid=def&mc_eid=123#top');
  await engine.rpc('app.openExternal', 'mailto:someone@example.org?subject=Hello');
  await engine.rpc('app.openExternal', 'http://example.org/plain');
  deepEqual(engine.opened, ['https://shop.example.org/item?id=7#top', 'mailto:someone@example.org?subject=Hello', 'http://example.org/plain'], 'web and mail links are opened, cleaned');
  equal(cleanLink('https://example.org/?a=1&b=2'), 'https://example.org/?a=1&b=2', 'a link without trackers is not rewritten');
  equal(cleanLink('https://example.org/?utm_medium=email'), 'https://example.org/', 'a link with nothing else loses its question mark');
  equal(cleanLink('mailto:x@example.org?utm_source=x'), 'mailto:x@example.org?utm_source=x', 'only web links are cleaned');
  equal(cleanLink('::nonsense::'), '::nonsense::', 'what is not a link is left alone');
  await engine.rpc('settings.update', { privacy: { cleanLinks: false } });
  engine.opened.length = 0;
  await engine.rpc('app.openExternal', 'https://example.org/?utm_source=x');
  deepEqual(engine.opened, ['https://example.org/?utm_source=x'], 'cleaning can be switched off');
  await engine.rpc('settings.update', { privacy: { cleanLinks: true } });
  engine.opened.length = 0;
});

test('a saved password is shown only against the master password', async () => {
  const { engine, account } = await withAccount();
  await rejects(engine.rpc('accounts.revealPassword', account.id, 'imap'), 'BAD_PASSWORD', 'without the master password');
  await rejects(engine.rpc('accounts.revealPassword', account.id, 'imap', 'wrong master password'), 'BAD_PASSWORD', 'with a wrong one');
  await rejects(engine.rpc('accounts.revealPassword', account.id, 'imap', ''), 'BAD_PASSWORD', 'with an empty one');
  equal(await codeOf(dispatch(engine.core, engine.handlers, 'accounts.revealPassword', [account.id, 'imap', { toString: () => MASTER }])), 'BAD_PASSWORD', 'with something that only pretends to be text');
  equal(await engine.rpc('accounts.revealPassword', account.id, 'imap', MASTER), IMAP_PASSWORD, 'with the right one: the incoming password');
  equal(await engine.rpc('accounts.revealPassword', account.id, 'smtp', MASTER), SMTP_PASSWORD, 'and the outgoing one');
  await rejects(engine.rpc('accounts.revealPassword', 'no-such-account', 'imap', MASTER), 'NOT_FOUND', 'an unknown account');
  equal(await engine.rpc('vault.verifyPassword', MASTER), true, 'the master password can be checked');
  equal(await engine.rpc('vault.verifyPassword', 'wrong'), false, 'a wrong one is just "no"');
  // The setting exists for people who want it that way; it is on by default (see "Preferences").
  await engine.rpc('settings.update', { security: { revealRequiresPassword: false } });
  equal(await engine.rpc('accounts.revealPassword', account.id, 'imap'), IMAP_PASSWORD, 'the check can be switched off in the settings');
  await engine.rpc('settings.update', { security: { revealRequiresPassword: true } });
});

test('what the window receives never contains a password or a key', async () => {
  const { engine, account } = await withAccount();
  const port = await closedPort();
  const davPassword = 'dav-Pa55w0rd-OKAPI-3391';
  const book = await engine.rpc('books.save', { name: 'Remote book', color: '#123456', kind: 'carddav', url: `https://127.0.0.1:${port}/dav/addressbooks/me/`, username: 'dav-user', password: davPassword, autocomplete: true, readOnly: false, syncMinutes: 0 });
  equal(book.hasPassword, true, 'the window learns that a password is saved');
  const data = await engine.rpc('vault.data');
  const text = JSON.stringify(data);
  const storeKey = engine.core.vault.data.storeKey;
  for (const secret of [IMAP_PASSWORD, SMTP_PASSWORD, davPassword, storeKey]) excludes(text, secret, 'a secret in what the window gets');
  const keys = new Set<string>();
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === 'object') for (const [key, inner] of Object.entries(value)) {
      keys.add(key);
      walk(inner);
    }
  };
  walk(data);
  for (const forbidden of ['password', 'storeKey', 'dek', 'key', 'secret']) assert(!keys.has(forbidden), `no field called "${forbidden}"`);
  const shown = data.accounts.find((a) => a.id === account.id);
  assert(shown, 'the account is listed');
  deepEqual([(shown.imap as { hasPassword?: boolean }).hasPassword, shown.imap.username, shown.imap.host], [true, 'me@example.org', '127.0.0.1'], 'with everything but the password');
  assert(!('version' in data), 'internal fields of the vault are not passed on');
  // Nothing that was announced to the window on the way contains them either.
  const events = JSON.stringify(engine.events);
  for (const secret of [IMAP_PASSWORD, SMTP_PASSWORD, davPassword, storeKey, MASTER]) excludes(events, secret, 'a secret in an event');
  // Nor the other requests a window makes all the time.
  for (const answer of [await engine.rpc('accounts.status'), await engine.rpc('settings.get'), await engine.rpc('vault.status'), await engine.rpc('storage.location'), await engine.rpc('folders.all')]) {
    for (const secret of [IMAP_PASSWORD, SMTP_PASSWORD, davPassword, storeKey, MASTER]) excludes(JSON.stringify(answer), secret, 'a secret in an answer');
  }
  await engine.rpc('books.delete', book.id);
});

test('the developer tools stay shut until advanced mode is switched on', async () => {
  const { engine, account } = await withAccount();
  await engine.rpc('settings.update', { general: { advancedMode: false } });
  await rejects(engine.rpc('dev.report', account.id), 'REFUSED', 'no server report');
  await rejects(engine.rpc('dev.console.open', 'c1', { accountId: account.id, protocol: 'imap', login: true }), 'REFUSED', 'no raw console');
  engine.core.trace.add(account.id, 'imap main', 'c', 'A1 NOOP');
  deepEqual(await engine.rpc('dev.trace', 0), [], 'and nothing is recorded in the protocol log');
  await engine.rpc('settings.update', { general: { advancedMode: true } });
  await rejects(engine.rpc('dev.console.open', 'c1', { accountId: account.id, protocol: 'http' as never, login: false }), 'INVALID', 'the console speaks IMAP and SMTP only');
  await rejects(engine.rpc('dev.console.open', 'c1', null as never), 'INVALID', 'and needs a target');
  await rejects(engine.rpc('dev.report', 'no-such-account'), 'NOT_FOUND', 'a report needs an account');
  engine.core.trace.add(account.id, 'imap main', 'c', 'A2 NOOP');
  equal((await engine.rpc('dev.trace', 0)).length, 1, 'now the log records');
  await engine.rpc('dev.clearTrace');
  deepEqual(await engine.rpc('dev.trace', 0), [], 'and can be emptied');
  await engine.rpc('settings.update', { general: { advancedMode: false } });
});

test('the remembered state of the window is reduced to what it may contain', async () => {
  const { engine, account } = await withAccount();
  deepEqual(await engine.rpc('ui.state'), { lastView: null, collapsed: [], folderOrder: {} }, 'nothing is remembered at first');
  const good: UiState = { lastView: { kind: 'folder', accountId: account.id, folder: 'Projects/Website' }, collapsed: [account.id, `${account.id}\u001fProjects`, 'Favourites'], folderOrder: {} };
  await engine.rpc('ui.saveState', good);
  deepEqual(await engine.rpc('ui.state'), good, 'a folder view and folded entries come back as they were');
  await engine.rpc('ui.saveState', { lastView: { kind: 'unified', role: 'flagged' }, collapsed: [], folderOrder: {} });
  deepEqual((await engine.rpc('ui.state')).lastView, { kind: 'unified', role: 'flagged' }, 'a unified view');
  await engine.rpc('ui.saveState', { lastView: { kind: 'tag', keyword: '$label1' }, collapsed: [], folderOrder: {} });
  deepEqual((await engine.rpc('ui.state')).lastView, { kind: 'tag', keyword: '$label1' }, 'a tag view');

  const cases: [string, unknown, UiState][] = [
    ['nothing', null, { lastView: null, collapsed: [], folderOrder: {} }],
    ['a text', 'state', { lastView: null, collapsed: [], folderOrder: {} }],
    ['an unknown kind of view', { lastView: { kind: 'script', src: 'x' }, collapsed: [] }, { lastView: null, collapsed: [], folderOrder: {} }],
    ['an unknown role', { lastView: { kind: 'unified', role: 'everything' }, collapsed: [] }, { lastView: null, collapsed: [], folderOrder: {} }],
    ['an account id that is too long', { lastView: { kind: 'folder', accountId: 'x'.repeat(65), folder: 'INBOX' }, collapsed: [] }, { lastView: null, collapsed: [], folderOrder: {} }],
    ['a folder that is not text', { lastView: { kind: 'folder', accountId: account.id, folder: { evil: true } }, collapsed: [] }, { lastView: null, collapsed: [], folderOrder: {} }],
    ['a folder name that is too long', { lastView: { kind: 'folder', accountId: account.id, folder: 'x'.repeat(1001) }, collapsed: [] }, { lastView: null, collapsed: [], folderOrder: {} }],
    ['a keyword that is too long', { lastView: { kind: 'tag', keyword: 'x'.repeat(201) }, collapsed: [] }, { lastView: null, collapsed: [], folderOrder: {} }],
    ['extra fields', { lastView: { kind: 'tag', keyword: 'k', extra: 'dropped' }, collapsed: ['a'], evil: { nested: true } }, { lastView: { kind: 'tag', keyword: 'k' }, collapsed: ['a'], folderOrder: {} }],
    ['folded entries of the wrong type', { lastView: null, collapsed: ['ok', 5, null, { a: 1 }, ['x'], 'x'.repeat(1101), 'also ok'] }, { lastView: null, collapsed: ['ok', 'also ok'], folderOrder: {} }],
    ['folded entries that are not a list', { lastView: null, collapsed: 'all of them' }, { lastView: null, collapsed: [], folderOrder: {} }],
  ];
  for (const [what, input, expected] of cases) {
    await dispatch(engine.core, engine.handlers, 'ui.saveState', [input]);
    deepEqual(await engine.rpc('ui.state'), expected, what);
  }
  await engine.rpc('ui.saveState', { lastView: null, collapsed: Array.from({ length: 2500 }, (_, i) => `entry-${i}`), folderOrder: {} });
  equal((await engine.rpc('ui.state')).collapsed.length, 2000, 'the list of folded entries has an upper limit');
  await engine.rpc('ui.saveState', { lastView: null, collapsed: [], folderOrder: {} });
});

test('the clipboard is cleared again after a password was copied', async () => {
  const { engine } = await withAccount();
  await engine.rpc('clipboard.write', 'ordinary text', false);
  equal(await engine.rpc('clipboard.read'), 'ordinary text', 'copied');
  await rejects(engine.rpc('clipboard.write', 5 as never, true), 'INVALID', 'only text can be copied');
  await engine.rpc('settings.update', { security: { clipboardClearSeconds: 1 } });
  await engine.rpc('clipboard.write', 'a copied password', true);
  equal(engine.clipboard, 'a copied password', 'the password is in the clipboard');
  const started = Date.now();
  while (engine.clipboard !== '' && Date.now() - started < 4000) await new Promise((resolve) => setTimeout(resolve, 40));
  equal(engine.clipboard, '', 'and gone a moment later');
  // Something the user copied in the meantime is not touched.
  await engine.rpc('clipboard.write', 'another password', true);
  engine.clipboard = 'copied by the user elsewhere';
  await new Promise((resolve) => setTimeout(resolve, 1300));
  equal(engine.clipboard, 'copied by the user elsewhere', 'only what Mailfish put there is cleared');
  await engine.rpc('settings.update', { security: { clipboardClearSeconds: 30 } });
});

/* ====================================================================== */
group('Defaults');
/* ====================================================================== */

test('every action that can have a shortcut has a name, and no shortcut is used twice where it counts', () => {
  deepEqual(Object.keys(KEYBINDING_LABELS).sort(), Object.keys(DEFAULT_KEYBINDINGS).sort(), 'the same actions in both lists');
  deepEqual(Object.keys(DEFAULT_SETTINGS.keybindings), Object.keys(DEFAULT_KEYBINDINGS), 'the default settings bind every action');
  const KEY = /^(Ctrl\+)?(Alt\+)?(Shift\+)?([A-Z]|[0-9]|F([1-9]|1[0-2])|Delete|Enter|Tab|Escape|Space|Insert|Home|End|PageUp|PageDown|[,;.\/\\\[\]'=-])$/;
  for (const [action, key] of Object.entries(DEFAULT_KEYBINDINGS)) {
    assert(KEY.test(key), `"${key}" (${action}) is written the way shortcuts are written`);
    assert(KEYBINDING_LABELS[action].trim().length > 2, `${action} has a readable name`);
    assert(/^[a-z]+\.[a-zA-Z]+$/.test(action), `${action} is named context.action`);
  }
  // "mail" and "compose" shortcuts apply in different places and may share a key; everything else applies everywhere.
  const contextOf = (action: string): string => (action.startsWith('mail.') ? 'mail' : action.startsWith('compose.') ? 'compose' : 'everywhere');
  const entries = Object.entries(DEFAULT_KEYBINDINGS);
  for (const [a, keyA] of entries) {
    for (const [b, keyB] of entries) {
      if (a >= b || keyA.toLowerCase() !== keyB.toLowerCase()) continue;
      const [ca, cb] = [contextOf(a), contextOf(b)];
      assert(ca !== cb && ca !== 'everywhere' && cb !== 'everywhere', `${a} and ${b} both use ${keyA}`);
    }
  }
  // Plain letters work in the message list only; in the editor they must stay letters.
  for (const [action, key] of entries) if (!action.startsWith('mail.')) assert(key.includes('+') || /^F\d+$/.test(key), `${action} (${key}) cannot be triggered by typing text`);
  // Shortcuts Windows and the browser engine need stay free.
  for (const reserved of ['Ctrl+C', 'Ctrl+V', 'Ctrl+X', 'Ctrl+Z', 'Ctrl+Y', 'Alt+F4', 'Ctrl+Shift+I', 'F12', 'F11']) assert(!Object.values(DEFAULT_KEYBINDINGS).includes(reserved), `${reserved} is not taken`);
});

test('the built-in themes are complete', () => {
  equal(new Set(BUILTIN_THEMES.map((t) => t.id)).size, BUILTIN_THEMES.length, 'every theme has its own id');
  equal(new Set(BUILTIN_THEMES.map((t) => t.name)).size, BUILTIN_THEMES.length, 'and its own name');
  assert(BUILTIN_THEMES.some((t) => t.dark) && BUILTIN_THEMES.some((t) => !t.dark), 'there are dark and light themes');
  const luminance = (hex: string): number => {
    const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a: string, b: string): number => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  for (const theme of BUILTIN_THEMES) {
    deepEqual(Object.keys(theme.colors).sort(), ['accent', 'bg', 'bgElevated', 'bgSunken', 'border', 'text', 'textMuted'], `${theme.name} defines every colour`);
    for (const [name, value] of Object.entries(theme.colors)) assert(/^#[0-9a-f]{6}$/.test(value), `${theme.name}.${name} is a colour`);
    assert(contrast(theme.colors.text, theme.colors.bg) >= 7, `${theme.name}: text is easy to read on the background`);
    assert(contrast(theme.colors.textMuted, theme.colors.bg) >= 4.5, `${theme.name}: so is the quieter text`);
    equal(luminance(theme.colors.bg) < 0.2, theme.dark, `${theme.name} is ${theme.dark ? 'dark' : 'light'} as it says`);
  }
});

/* ====================================================================== */
group('Search expressions');
/* ====================================================================== */

const NOW = new Date(2026, 11, 15, 12, 0, 0).getTime();
const day = (y: number, m: number, d: number): number => new Date(y, m - 1, d).getTime();

function message(patch: Partial<Searchable> = {}): Searchable {
  return {
    subject: 'Invoice 2026-114 for the website relaunch',
    from: [{ name: 'Mira Okafor', address: 'mira@studio-okafor.example' }],
    to: [{ name: 'Anna Lindqvist', address: 'anna@example.org' }],
    cc: [{ name: 'Jonas Weber', address: 'jonas@example.com' }],
    preview: 'Hi Anna, attached you find the invoice. Kind regards, Mira',
    date: day(2026, 12, 10) + 9 * 3600000,
    size: 250_000,
    flags: ['\\Seen', '$label2'],
    attachments: 1,
    listId: '',
    known: true,
    folder: 'INBOX',
    accountName: 'Work',
    tagNames: ['work'],
    ...patch,
  };
}

const matches = (text: string, patch: Partial<Searchable> = {}): boolean => matchQuery(parseQuery(text, NOW), message(patch));

test('an empty search matches everything', () => {
  for (const text of ['', '   ', '\t\n', 'AND', 'OR', '|']) {
    const query = parseQuery(text, NOW);
    assert(query.empty && query.groups.length === 0 && query.errors.length === 0, `"${text}" is empty`);
    assert(matchQuery(query, message()), 'and matches');
    deepEqual(toImapSearch(query), { all: true }, 'on the server: all messages');
  }
  assert(parseQuery(undefined as never).empty, 'a missing text is an empty search');
});

test('plain words look in subject, people and the preview – all of them, in any case', () => {
  assert(matches('invoice'), 'a word of the subject');
  assert(matches('INVOICE'), 'case does not matter');
  assert(matches('okafor'), 'part of the sender name');
  assert(matches('studio-okafor.example'), 'part of the sender address');
  assert(matches('jonas'), 'a person in copy');
  assert(matches('attached'), 'a word of the preview');
  assert(matches('invoice relaunch mira'), 'several words must all be there');
  assert(!matches('invoice banana'), 'one missing word is enough to fail');
  assert(!matches('banana'), 'a word that is nowhere');
  const query = parseQuery('invoice relaunch', NOW);
  deepEqual(query.groups.map((g) => g.map((t) => [t.field, t.value, t.negate])), [[['any', 'invoice', false]], [['any', 'relaunch', false]]], 'two words are two conditions');
});

test('quotes keep a phrase together', () => {
  assert(matches('"website relaunch"'), 'the phrase is in the subject');
  assert(!matches('"relaunch website"'), 'the words in another order are not');
  assert(matches('subject:"website relaunch"'), 'a phrase after an operator');
  assert(!matches('subject:"website launch"'), 'a different phrase');
  assert(matches('from:"Mira Okafor"'), 'a name with a space');
  deepEqual(parseQuery('from:"Mira Okafor" "kind regards"', NOW).groups.map((g) => [g[0].field, g[0].value]), [['from', 'Mira Okafor'], ['any', 'kind regards']], 'the quotes themselves are not part of the value');
  deepEqual(parseQuery('"unterminated phrase', NOW).groups.map((g) => g[0].value), ['unterminated phrase'], 'a missing closing quote takes the rest');
  assert(parseQuery('""', NOW).empty, 'empty quotes are nothing');
  deepEqual(parseQuery('"from:mira"', NOW).groups[0][0], { field: 'any', value: 'from:mira', negate: false }, 'an operator inside quotes is just text');
});

test('every operator narrows by its own field', () => {
  assert(matches('from:mira') && !matches('from:anna'), 'from: looks at the sender only');
  assert(matches('to:anna') && matches('to:jonas') && !matches('to:mira'), 'to: looks at recipients, including copies');
  assert(matches('cc:jonas') && !matches('cc:anna'), 'cc: looks at copies only');
  assert(matches('subject:invoice') && !matches('subject:attached'), 'subject: looks at the subject only');
  assert(matches('body:attached') && matches('body:invoice') && !matches('body:banana'), 'body: uses what is known locally (preview and subject)');
  assert(matches('has:attachment') && !matches('has:attachment', { attachments: 0 }), 'has:attachment');
  assert(matches('has:tag') && !matches('has:tag', { tagNames: [] }), 'has:tag');
  assert(matches('tag:work') && matches('tag:label2') && !matches('tag:personal'), 'tag: by name or keyword');
  assert(!matches('tag:seen'), 'system flags are not tags');
  assert(matches('list:announce', { listId: '<announce.lists.example.org>' }) && !matches('list:announce'), 'list:');
  assert(matches('in:inbox') && !matches('in:archive'), 'in:');
  assert(matches('account:work') && !matches('account:private'), 'account:');
  assert(matches('larger:200K') && !matches('larger:300K'), 'larger:');
  assert(matches('smaller:1M') && !matches('smaller:100K'), 'smaller:');
  assert(matches('header:X-Mailer:anything'), 'header: cannot be answered locally and lets everything through');
  // Aliases.
  for (const [alias, canonical] of [['f:mira', 'from'], ['sender:mira', 'from'], ['t:anna', 'to'], ['s:invoice', 'subject'], ['text:attached', 'body'], ['label:work', 'tag'], ['keyword:work', 'tag'], ['folder:inbox', 'in'], ['since:2026-12-01', 'after'], ['until:2026-12-31', 'before'], ['date:2026-12-10', 'on'], ['bigger:1K', 'larger']] as const) {
    const parsed = parseQuery(alias, NOW);
    equal(parsed.groups[0]?.[0]?.field, canonical, `${alias} means ${canonical}:`);
    assert(matchQuery(parsed, message()), `${alias} matches`);
  }
  equal(parseQuery('FROM:mira', NOW).groups[0][0].field, 'from', 'operators are not case-sensitive');
  deepEqual(parseQuery('unknown:value', NOW).groups[0][0], { field: 'any', value: 'unknown:value', negate: false }, 'an unknown operator is a word');
  deepEqual(parseQuery('from:', NOW).groups[0][0], { field: 'any', value: 'from:', negate: false }, 'an operator without a value is a word');
  deepEqual(parseQuery('12:30', NOW).groups[0][0], { field: 'any', value: '12:30', negate: false }, 'so is a time');
  deepEqual(parseQuery('https://example.org/x', NOW).groups[0][0].field, 'any', 'and a web address');
});

test('is: knows the states of a message', () => {
  const states: [string, Partial<Searchable>, Partial<Searchable>][] = [
    ['unread', { flags: [] }, { flags: ['\\Seen'] }],
    ['unseen', { flags: [] }, { flags: ['\\Seen'] }],
    ['read', { flags: ['\\Seen'] }, { flags: [] }],
    ['seen', { flags: ['\\SEEN'] }, { flags: [] }],
    ['flagged', { flags: ['\\Flagged'] }, { flags: [] }],
    ['starred', { flags: ['\\Flagged'] }, { flags: [] }],
    ['unflagged', { flags: [] }, { flags: ['\\Flagged'] }],
    ['answered', { flags: ['\\Answered'] }, { flags: [] }],
    ['replied', { flags: ['\\Answered'] }, { flags: [] }],
    ['unanswered', { flags: [] }, { flags: ['\\Answered'] }],
    ['forwarded', { flags: ['$Forwarded'] }, { flags: [] }],
    ['draft', { flags: ['\\Draft'] }, { flags: [] }],
    ['deleted', { flags: ['\\Deleted'] }, { flags: [] }],
    ['junk', { flags: ['$Junk'] }, { flags: ['$NotJunk'] }],
    ['spam', { flags: ['Junk'] }, { flags: [] }],
    ['known', { known: true }, { known: false }],
    ['unknown', { known: false }, { known: true }],
  ];
  for (const [state, yes, no] of states) {
    assert(matches(`is:${state}`, yes), `is:${state} matches`);
    assert(!matches(`is:${state}`, no), `is:${state} does not match the opposite`);
    assert(matches(`-is:${state}`, no), `-is:${state} is the opposite`);
    assert(matches(`is:${state.toUpperCase()}`, yes), 'in any case');
  }
});

test('dates and ages', () => {
  equal(parseDate('2026-01-31'), day(2026, 1, 31), 'year-month-day');
  equal(parseDate('2026-1-5'), day(2026, 1, 5), 'without leading zeros');
  equal(parseDate('31.01.2026'), day(2026, 1, 31), 'day.month.year');
  equal(parseDate('1/31/2026'), day(2026, 1, 31), 'month/day/year');
  equal(parseDate('2026-03'), day(2026, 3, 1), 'a month');
  equal(parseDate('2026'), day(2026, 1, 1), 'a year');
  equal(parseDate('today', NOW), day(2026, 12, 15), 'today');
  equal(parseDate('YESTERDAY', NOW), day(2026, 12, 14), 'yesterday');
  for (const bad of ['', 'tomorrow', '31-01-2026', '2026/01/31', '20260131', 'soon', '2026-01-31T10:00']) equal(parseDate(bad, NOW), null, `"${bad}" is not a date`);
  equal(parseAge('7d'), 7 * 86400000, 'days');
  equal(parseAge('2w'), 14 * 86400000, 'weeks');
  equal(parseAge('6m'), 180 * 86400000, 'months');
  equal(parseAge('1y'), 365 * 86400000, 'years');
  equal(parseAge('12h'), 12 * 3600000, 'hours');
  equal(parseAge('1.5D'), 1.5 * 86400000, 'fractions and capitals');
  for (const bad of ['', '7', 'd', '7 days', '-7d', '7x']) equal(parseAge(bad), null, `"${bad}" is not an age`);

  assert(matches('after:2026-12-10') && !matches('after:2026-12-11'), 'after: includes the day itself');
  assert(matches('before:2026-12-11') && !matches('before:2026-12-10'), 'before: excludes the day itself');
  assert(matches('on:2026-12-10') && !matches('on:2026-12-09') && !matches('on:2026-12-11'), 'on: is that day only');
  assert(matches('after:2026-12-01 before:2027-01-01'), 'a range');
  assert(matches('newer:7d') && !matches('newer:2d'), 'newer: counts back from now');
  assert(matches('older:2d') && !matches('older:7d'), 'older: too');
  equal(parseQuery('newer:7d', NOW).groups[0][0].number, NOW - 7 * 86400000, 'the moment seven days ago');
  equal(parseQuery('after:yesterday', NOW).groups[0][0].number, day(2026, 12, 14), 'words work as dates');
  // An age needs newer:/older:, a date needs the others.
  equal(parseQuery('after:7d', NOW).errors.length, 1, 'after:7d is explained instead of guessed');
  equal(parseQuery('older:2026-01-01', NOW).groups[0][0].number, day(2026, 1, 1), 'older: with a date means "before that date"');
});

test('sizes', () => {
  equal(parseSize('900'), 900, 'bytes');
  equal(parseSize('900b'), 900, 'bytes with a unit');
  equal(parseSize('200K'), 200 * 1024, 'kilobytes');
  equal(parseSize('200kb'), 200 * 1024, 'kb');
  equal(parseSize('5M'), 5 * 1048576, 'megabytes');
  equal(parseSize('1.5G'), 1.5 * 1073741824, 'gigabytes');
  equal(parseSize('1,5m'), 1.5 * 1048576, 'a comma as decimal separator');
  for (const bad of ['', 'big', '5T', '-5M', 'M', '5 5']) equal(parseSize(bad), null, `"${bad}" is not a size`);
  equal(parseQuery('larger:5M', NOW).groups[0][0].number, 5 * 1048576, 'the number is kept with the term');
});

test('mistakes are explained and do not spoil the rest of the search', () => {
  const cases: [string, RegExp][] = [
    ['before:someday', /date such as 2026-01-31/],
    ['after:2026-13-45x', /date/],
    ['larger:huge', /size such as 500K or 5M/],
    ['is:purple', /is: knows unread/],
    ['has:money', /has: knows attachment and tag/],
    ['header:X-Mailer', /header:Name:text/],
    ['header::value', /header:Name:text/],
  ];
  for (const [text, explanation] of cases) {
    const query = parseQuery(`invoice ${text} from:mira`, NOW);
    equal(query.errors.length, 1, `${text} is a mistake`);
    assert(explanation.test(query.errors[0]), `the message explains it: ${query.errors[0]}`);
    includes(query.errors[0], text, 'and names the part that is wrong');
    deepEqual(query.groups.map((g) => g[0].field), ['any', 'from'], 'the rest of the search still works');
    assert(matchQuery(query, message()), 'and finds what it should');
  }
  equal(parseQuery('is:purple has:money before:never', NOW).errors.length, 3, 'every mistake is listed');
  assert(parseQuery('is:purple', NOW).empty, 'a search that is only a mistake is empty');
});

test('a minus excludes, OR offers alternatives', () => {
  assert(matches('-banana'), 'not containing a word');
  assert(!matches('-invoice'), 'not containing a word that is there');
  assert(matches('invoice -from:anna') && !matches('invoice -from:mira'), 'excluding a sender');
  assert(!matches('-has:attachment') && matches('-has:attachment', { attachments: 0 }), 'excluding a state');
  assert(matches('!banana') && !matches('!invoice'), 'an exclamation mark works like a minus');
  assert(matches('-"website launch"') && !matches('-"website relaunch"'), 'excluding a phrase');
  deepEqual(parseQuery('-', NOW).groups[0][0], { field: 'any', value: '-', negate: false }, 'a lone minus is a character to look for');
  assert(matches('from:anna OR from:mira'), 'one of two senders');
  assert(matches('from:mira OR from:anna'), 'in either order');
  assert(!matches('from:anna OR from:jonas'), 'none of them');
  assert(matches('from:anna | from:mira'), 'a bar works like OR');
  assert(matches('from:anna OR from:jonas OR from:mira'), 'three alternatives');
  assert(matches('invoice from:anna OR from:mira') && !matches('banana from:anna OR from:mira'), 'OR binds the two terms next to it, the rest still has to match');
  deepEqual(parseQuery('a OR b c', NOW).groups.map((g) => g.map((t) => t.value)), [['a', 'b'], ['c']], 'grouping');
  deepEqual(parseQuery('OR a', NOW).groups.map((g) => g.map((t) => t.value)), [['a']], 'an OR at the start is ignored');
  deepEqual(parseQuery('a OR', NOW).groups.map((g) => g.map((t) => t.value)), [['a']], 'an OR at the end too');
  deepEqual(parseQuery('a AND b', NOW).groups.map((g) => g.map((t) => t.value)), [['a'], ['b']], 'AND is what a space already means');
  deepEqual(parseQuery('a or b', NOW).groups.length, 3, 'a lower-case "or" is a word to look for');
  assert(matches('from:anna OR -from:anna'), 'an alternative can be an exclusion');
  deepEqual(parseQuery('a OR is:purple b', NOW).groups.map((g) => g.map((t) => t.value)), [['a'], ['b']], 'a mistake after OR does not glue the next term on');
});

test('what only the server can answer is recognised', () => {
  assert(needsServer(parseQuery('body:contract', NOW)), 'the full text');
  assert(needsServer(parseQuery('invoice header:X-Mailer:outlook', NOW)), 'any header');
  assert(needsServer(parseQuery('from:mira OR body:contract', NOW)), 'inside an alternative');
  for (const local of ['invoice', 'from:mira subject:x', 'is:unread has:attachment', 'after:2026-01-01 larger:1M', 'tag:work in:inbox']) assert(!needsServer(parseQuery(local, NOW)), `"${local}" is answered locally`);
});

test('a search is translated for the server', () => {
  const imap = (text: string, tags?: (name: string) => string): unknown => toImapSearch(parseQuery(text, NOW), tags);
  deepEqual(imap('from:mira'), { from: 'mira' }, 'a sender');
  deepEqual(imap('from:mira subject:invoice'), { from: 'mira', subject: 'invoice' }, 'two different keys mean AND');
  deepEqual(imap('to:anna'), { or: [{ to: 'anna' }, { cc: 'anna' }] }, 'to: includes copies');
  deepEqual(imap('invoice'), { or: [{ subject: 'invoice' }, { from: 'invoice' }, { to: 'invoice' }, { body: 'invoice' }] }, 'a plain word looks everywhere');
  deepEqual(imap('-from:mira'), { not: { from: 'mira' } }, 'an exclusion');
  deepEqual(imap('from:mira OR from:anna'), { or: [{ from: 'mira' }, { from: 'anna' }] }, 'alternatives');
  deepEqual(imap('is:unread'), { seen: false }, 'unread');
  deepEqual(imap('is:read is:flagged is:answered'), { seen: true, flagged: true, answered: true }, 'states combine');
  deepEqual(imap('is:unflagged is:unanswered is:draft is:deleted'), { flagged: false, answered: false, draft: true, deleted: true }, 'more states');
  deepEqual(imap('is:forwarded'), { keyword: '$Forwarded' }, 'forwarded is a keyword');
  deepEqual(imap('is:junk'), { keyword: '$Junk' }, 'junk too');
  deepEqual(imap('tag:Work', (name) => (name.toLowerCase() === 'work' ? '$label2' : name)), { keyword: '$label2' }, 'a tag name becomes its keyword');
  deepEqual(imap('tag:custom'), { keyword: 'custom' }, 'an unknown tag is used as it is');
  deepEqual(imap('has:attachment'), { header: { 'content-type': 'multipart/mixed' } }, 'attachments are approximated');
  deepEqual(imap('list:announce'), { header: { 'list-id': 'announce' } }, 'a mailing list');
  deepEqual(imap('header:X-Mailer:Outlook Express'.replace(' ', '_')), { header: { 'X-Mailer': 'Outlook_Express' } }, 'any header');
  deepEqual(imap('larger:5M smaller:10M'), { larger: 5 * 1048576, smaller: 10 * 1048576 }, 'sizes');
  deepEqual(imap('after:2026-12-01 before:2026-12-31'), { since: new Date(2026, 11, 1), before: new Date(2026, 11, 31) }, 'a date range');
  deepEqual(imap('on:2026-12-10'), { on: new Date(2026, 11, 10) }, 'a day');
  deepEqual(imap('in:archive account:work'), { all: true }, 'folder and account are not the server\'s business');
  deepEqual(imap('has:tag is:known'), { all: true }, 'nor is what only Mailfish knows');
  deepEqual(imap('from:mira in:archive'), { from: 'mira' }, 'they are left out without disturbing the rest');
  // Two terms with the same key must not overwrite each other.
  // from mira AND from okafor = from mira AND NOT (NOT from okafor)
  deepEqual(imap('from:mira from:okafor'), { from: 'mira', not: { or: [{ not: { from: 'okafor' } }] } }, 'two senders are both kept');
  deepEqual(imap('subject:a subject:b subject:c'), { subject: 'a', not: { or: [{ not: { subject: 'b' } }, { not: { subject: 'c' } }] } }, 'three words of the subject too');
  deepEqual(imap('list:announce has:attachment'), { header: { 'list-id': 'announce' }, not: { or: [{ not: { header: { 'content-type': 'multipart/mixed' } } }] } }, 'two header conditions do not overwrite each other');
  deepEqual(imap('from:mira -from:okafor'), { from: 'mira', not: { from: 'okafor' } }, 'one exclusion fits next to the plain keys');
  deepEqual(imap('subject:x from:a OR from:b'), { subject: 'x', or: [{ from: 'a' }, { from: 'b' }] }, 'so does one alternative');
  const mixed = JSON.stringify(imap('-from:a -from:b subject:x'));
  assert(mixed.includes('"a"') && mixed.includes('"b"') && mixed.includes('"x"'), 'several exclusions are all kept');
  const alternatives = JSON.stringify(imap('from:a OR from:b to:c OR to:d'));
  for (const value of ['"a"', '"b"', '"c"', '"d"']) assert(alternatives.includes(value), `two alternatives side by side keep ${value}`);
});

test('the helpers that build searches for buttons and menus', () => {
  equal(term('from', 'mira'), 'from:mira', 'a simple term');
  equal(term('from', 'Mira Okafor'), 'from:"Mira Okafor"', 'a value with a space is quoted');
  equal(term('subject', 'say "hello" now'), 'subject:"say hello now"', 'quotes inside are dropped');
  equal(setTerm('', 'is', 'unread'), 'is:unread', 'into an empty search');
  equal(setTerm('invoice from:mira', 'is', 'unread'), 'invoice from:mira is:unread', 'added at the end');
  equal(setTerm('invoice from:mira is:unread', 'from', 'Anna Lindqvist'), 'invoice is:unread from:"Anna Lindqvist"', 'replacing a term');
  equal(setTerm('invoice FROM:mira is:unread', 'from', null), 'invoice is:unread', 'removing a term');
  equal(setTerm('from:"Mira Okafor" invoice', 'from', null), 'invoice', 'removing a quoted term');
  equal(setTerm('invoice', 'from', null), 'invoice', 'removing what is not there');
  assert(hasTerm('invoice from:mira', 'from'), 'a field is present');
  assert(hasTerm('invoice FROM:mira', 'from'), 'in any case');
  assert(!hasTerm('invoice', 'from'), 'a field is absent');
  assert(hasTerm('is:unread from:"Mira Okafor"', 'from', 'Mira Okafor'), 'a field with exactly this value');
  assert(!hasTerm('is:unread from:mira', 'from', 'anna'), 'a field with another value');
  assert(!hasTerm('subject:from:mira', 'from'), 'the field name inside another term does not count');
  // What the helpers build parses back to what was meant.
  const built = setTerm(setTerm('', 'from', 'Mira Okafor'), 'subject', 'website relaunch');
  deepEqual(parseQuery(built, NOW).groups.map((g) => [g[0].field, g[0].value]), [['from', 'Mira Okafor'], ['subject', 'website relaunch']], 'round trip');
  assert(matchQuery(parseQuery(built, NOW), message()), 'and matches');
});

void ({} as Engine);
