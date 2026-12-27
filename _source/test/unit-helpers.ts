/*
 * Mailfish – helpers of the offline tests: temporary folders, engines without a window, and small
 * servers (HTTP, SMTP, IMAP, CardDAV, TLS) that only ever listen on 127.0.0.1.
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import crypto from 'node:crypto';
import { promises as fs, rmSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { mailArea } from '../src/main/mail/folder-index';
import { metaFromParsed, parseMessage } from '../src/main/mail/mime';
import type { TlsPolicy } from '../src/main/mail/tls';
import { newAccountInput } from '../src/shared/defaults';
import type { AccountInput, CertPin, MessageRef, PublicAccount } from '../src/shared/types';
import { makeEngine, waitFor, type Engine } from './harness';

/* ------------------------------------------------------------------ */
/* Temporary folders and engines                                        */
/* ------------------------------------------------------------------ */

const tempDirs: string[] = [];
const openEngines = new Set<Engine>();
const closers: (() => Promise<void>)[] = [];

// Whatever happens (a filtered run, a crash), nothing of a test stays behind in the temp folder.
process.on('exit', () => {
  for (const dir of tempDirs) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* the folder is in the system temp folder and harmless */
    }
  }
});

export async function tempDir(label: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `mailfish-unit-${label}-`));
  tempDirs.push(dir);
  return dir;
}

/** The master password of every test vault. Not a credential of anything real. */
export const MASTER = 'correct horse battery staple';

export async function tempEngine(label: string, existingDir?: string): Promise<Engine> {
  const engine = await makeEngine(label, existingDir ?? (await tempDir(label)));
  openEngines.add(engine);
  return engine;
}

export async function closeEngine(engine: Engine): Promise<void> {
  openEngines.delete(engine);
  await engine.close();
}

/** An engine with a fresh, unlocked vault. */
export async function unlockedEngine(label: string): Promise<Engine> {
  const engine = await tempEngine(label);
  await engine.rpc('vault.create', MASTER, 'standard');
  return engine;
}

/** Runs `make` once, however many tests ask for the result. */
export function lazy<T>(make: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | null = null;
  return () => (pending ??= make());
}

export function onCleanup(close: () => Promise<void>): void {
  closers.push(close);
}

/** Closes every engine and server and removes every temporary folder. Returns what could not be removed. */
export async function cleanupAll(): Promise<string[]> {
  for (const engine of [...openEngines]) await closeEngine(engine).catch(() => undefined);
  for (const close of closers.splice(0)) await close().catch(() => undefined);
  const left: string[] = [];
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 }).catch(() => undefined);
    try {
      await fs.access(dir);
      left.push(dir);
      tempDirs.push(dir);
    } catch {
      /* gone */
    }
  }
  return left;
}

/* ------------------------------------------------------------------ */
/* Looking for plaintext on disk                                        */
/* ------------------------------------------------------------------ */

export async function listFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (current: string): Promise<void> => {
    let entries;
    try {
      entries = await fs.readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else out.push(full);
    }
  };
  await walk(dir);
  return out;
}

/** The parts of the base64 form of a text that do not depend on where the text starts. */
function base64Forms(secret: string): Buffer[] {
  const bytes = Buffer.from(secret, 'utf8');
  if (bytes.length < 8) return [];
  const out: Buffer[] = [];
  for (let pad = 0; pad < 3; pad++) {
    const encoded = Buffer.concat([Buffer.alloc(pad), bytes]).toString('base64');
    const start = pad === 0 ? 0 : pad + 1;
    const end = Math.floor(((pad + bytes.length) * 8) / 6);
    out.push(Buffer.from(encoded.slice(start, end), 'latin1'));
  }
  return out;
}

/**
 * Searches the raw bytes of every file below `dir` – and the file names – for the given texts,
 * as UTF-8, as UTF-16 and base64-encoded. Returns one line per hit.
 */
export async function findPlaintext(dir: string, secrets: string[]): Promise<string[]> {
  const hits: string[] = [];
  const files = await listFiles(dir);
  for (const file of files) {
    const data = await fs.readFile(file);
    const name = path.relative(dir, file);
    for (const secret of secrets) {
      const forms: [string, Buffer][] = [
        ['utf-8', Buffer.from(secret, 'utf8')],
        ['utf-16', Buffer.from(secret, 'utf16le')],
        ...base64Forms(secret).map((form): [string, Buffer] => ['base64', form]),
      ];
      for (const [kind, form] of forms) if (form.length && data.includes(form)) hits.push(`"${secret}" (${kind}) in ${name}`);
      if (name.toLowerCase().includes(secret.toLowerCase())) hits.push(`"${secret}" in the file name ${name}`);
    }
  }
  return hits;
}

/* ------------------------------------------------------------------ */
/* HTTP                                                                 */
/* ------------------------------------------------------------------ */

export interface SeenRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

export interface HttpMock {
  port: number;
  origin: string;
  requests: SeenRequest[];
  close(): Promise<void>;
}

/** A 1×1 PNG. */
export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

export async function httpMock(handler: (request: SeenRequest, response: http.ServerResponse) => void | Promise<void>): Promise<HttpMock> {
  const requests: SeenRequest[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const seen: SeenRequest = { method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: Buffer.concat(chunks).toString('utf8') };
      requests.push(seen);
      void Promise.resolve(handler(seen, res)).catch((err) => {
        if (!res.headersSent) res.writeHead(500);
        res.end(String(err));
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as net.AddressInfo).port;
  const close = async (): Promise<void> => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  onCleanup(close);
  return { port, origin: `http://127.0.0.1:${port}`, requests, close };
}

/** A port on which nothing listens. */
export async function closedPort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as net.AddressInfo).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

/* ------------------------------------------------------------------ */
/* A self-signed certificate, made without any tool                     */
/* ------------------------------------------------------------------ */

function der(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  const length = body.length < 128 ? Buffer.from([body.length]) : body.length < 256 ? Buffer.from([0x81, body.length]) : Buffer.from([0x82, body.length >> 8, body.length & 0xff]);
  return Buffer.concat([Buffer.from([tag]), length, body]);
}

export interface TestCertificate {
  key: string;
  cert: string;
  fingerprint256: string;
}

/** An ECDSA P-256 certificate for 127.0.0.1 and localhost, signed by itself. */
export function selfSignedCertificate(commonName = 'mailfish-test'): TestCertificate {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const oid = (hex: string): Buffer => der(0x06, Buffer.from(hex, 'hex'));
  const name = der(0x30, der(0x31, der(0x30, oid('550403'), der(0x0c, Buffer.from(commonName, 'utf8')))));
  const time = (date: Date): Buffer => der(0x17, Buffer.from(`${date.toISOString().replace(/[-:T]/g, '').slice(2, 14)}Z`, 'ascii'));
  const algorithm = der(0x30, oid('2a8648ce3d040302'));
  const altNames = der(0x30, der(0x82, Buffer.from('localhost', 'ascii')), der(0x87, Buffer.from([127, 0, 0, 1])));
  const extensions = der(0xa3, der(0x30, der(0x30, oid('551d11'), der(0x04, altNames))));
  const now = Date.now();
  const tbs = der(
    0x30,
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, Buffer.concat([Buffer.from([0x01]), crypto.randomBytes(8)])),
    algorithm,
    name,
    der(0x30, time(new Date(now - 86400000)), time(new Date(now + 30 * 86400000))),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
    extensions,
  );
  const signature = crypto.sign('sha256', tbs, privateKey);
  const certificate = der(0x30, tbs, algorithm, der(0x03, Buffer.concat([Buffer.from([0]), signature])));
  const cert = `-----BEGIN CERTIFICATE-----\n${(certificate.toString('base64').match(/.{1,64}/g) ?? []).join('\n')}\n-----END CERTIFICATE-----\n`;
  return { key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, cert, fingerprint256: new crypto.X509Certificate(cert).fingerprint256 };
}

/** A TLS policy without a vault behind it. */
export function testPolicy(pins: { host: string; port: number; fingerprint256: string }[] = [], minVersion: TlsPolicy['minVersion'] = 'TLSv1.2'): TlsPolicy {
  return {
    minVersion,
    systemCertificates: false,
    findPin: (host, port) => pins.find((pin) => pin.host === host && pin.port === port) as CertPin | undefined,
    sessionTrust: new Set<string>(),
  };
}

/** A TLS server that only records what it is sent. */
export interface TlsMock {
  port: number;
  /** Bytes of application data that arrived after the handshake. */
  received: Buffer[];
  handshakes: number;
  close(): Promise<void>;
}

export async function tlsMock(certificate: TestCertificate, options: { minVersion?: tls.SecureVersion; maxVersion?: tls.SecureVersion; greeting?: string } = {}): Promise<TlsMock> {
  const received: Buffer[] = [];
  const sockets = new Set<net.Socket>();
  const mock = { port: 0, received, handshakes: 0, close: async (): Promise<void> => undefined };
  const server = tls.createServer({ key: certificate.key, cert: certificate.cert, minVersion: options.minVersion, maxVersion: options.maxVersion }, (socket) => {
    mock.handshakes++;
    socket.on('data', (chunk: Buffer) => received.push(chunk));
    socket.on('error', () => undefined);
    if (options.greeting) socket.write(options.greeting);
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  server.on('tlsClientError', () => undefined);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  mock.port = (server.address() as net.AddressInfo).port;
  mock.close = async (): Promise<void> => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  onCleanup(mock.close);
  return mock;
}

/* ------------------------------------------------------------------ */
/* SMTP                                                                 */
/* ------------------------------------------------------------------ */

export interface SmtpMockOptions {
  /** EHLO keywords. STARTTLS is added by itself when `secure` is set. */
  extensions?: string[];
  users?: Record<string, string>;
  /** Recipient address → the complete reply line, e.g. "550 5.1.1 No such user". */
  rejectRecipients?: Record<string, string>;
  /** Reply after the message data. */
  dataReply?: string;
  mailReply?: string;
  greeting?: string;
  /** Answers EHLO with an error, as servers from the last century do. */
  heloOnly?: boolean;
  secure?: TestCertificate;
  /** TLS from the first byte instead of STARTTLS. */
  implicitTls?: boolean;
}

export interface SmtpMock {
  port: number;
  options: SmtpMockOptions;
  /** Every command line as it arrived (login data is listed under `logins` instead). */
  commands: string[];
  logins: { mechanism: string; username: string; password: string; ok: boolean; encrypted: boolean }[];
  messages: { from: string; to: string[]; wire: string; data: string; encrypted: boolean }[];
  connections: number;
  close(): Promise<void>;
}

export async function smtpMock(options: SmtpMockOptions = {}): Promise<SmtpMock> {
  const sockets = new Set<net.Socket>();
  const mock: SmtpMock = { port: 0, options, commands: [], logins: [], messages: [], connections: 0, close: async () => undefined };

  const serve = (socket: net.Socket, encrypted: boolean, greet: boolean): void => {
    let buffer = '';
    let mode: 'command' | 'data' | 'plain' | 'login-user' | 'login-pass' = 'command';
    let from = '';
    let to: string[] = [];
    let loginUser = '';
    const reply = (...lines: string[]): void => void socket.write(lines.map((line) => `${line}\r\n`).join(''));
    const check = (mechanism: string, username: string, password: string): void => {
      const ok = (mock.options.users ?? {})[username] === password;
      mock.logins.push({ mechanism, username, password, ok, encrypted });
      reply(ok ? '235 2.7.0 Authentication successful' : '535 5.7.8 Authentication credentials invalid');
    };
    const plain = (token: string): void => {
      const parts = Buffer.from(token, 'base64').toString('utf8').split('\u0000');
      check('PLAIN', parts[1] ?? '', parts[2] ?? '');
    };
    const command = (line: string): void => {
      if (mode === 'plain') {
        mode = 'command';
        return plain(line);
      }
      if (mode === 'login-user') {
        loginUser = Buffer.from(line, 'base64').toString('utf8');
        mode = 'login-pass';
        return reply('334 UGFzc3dvcmQ6');
      }
      if (mode === 'login-pass') {
        mode = 'command';
        return check('LOGIN', loginUser, Buffer.from(line, 'base64').toString('utf8'));
      }
      const upper = line.toUpperCase();
      if (upper.startsWith('AUTH PLAIN')) {
        mock.commands.push('AUTH PLAIN');
        const token = line.slice(10).trim();
        if (token) return plain(token);
        mode = 'plain';
        return reply('334 ');
      }
      mock.commands.push(line);
      if (upper.startsWith('EHLO')) {
        if (mock.options.heloOnly) return reply('502 5.5.2 Command not implemented');
        const extensions = [...(mock.options.extensions ?? ['PIPELINING', 'SIZE 10485760', 'AUTH PLAIN LOGIN', '8BITMIME', 'ENHANCEDSTATUSCODES'])];
        if (mock.options.secure && !mock.options.implicitTls && !encrypted) extensions.push('STARTTLS');
        const lines = ['mock.test at your service', ...extensions];
        return reply(...lines.map((text, index) => `250${index === lines.length - 1 ? ' ' : '-'}${text}`));
      }
      if (upper.startsWith('HELO')) return reply('250 mock.test');
      if (upper === 'STARTTLS') {
        const certificate = mock.options.secure;
        if (!certificate || encrypted) return reply('454 4.7.0 TLS not available');
        socket.removeAllListeners('data');
        reply('220 2.0.0 Ready to start TLS');
        const secure = new tls.TLSSocket(socket, { isServer: true, secureContext: tls.createSecureContext({ key: certificate.key, cert: certificate.cert }) });
        secure.on('error', () => undefined);
        return serve(secure, true, false);
      }
      if (upper === 'AUTH LOGIN') {
        mode = 'login-user';
        return reply('334 VXNlcm5hbWU6');
      }
      if (upper.startsWith('MAIL FROM:')) {
        from = /<([^>]*)>/.exec(line)?.[1] ?? '';
        to = [];
        return reply(mock.options.mailReply ?? '250 2.1.0 Sender OK');
      }
      if (upper.startsWith('RCPT TO:')) {
        const address = /<([^>]*)>/.exec(line)?.[1] ?? '';
        const refused = (mock.options.rejectRecipients ?? {})[address];
        if (refused) return reply(refused);
        to.push(address);
        return reply('250 2.1.5 Recipient OK');
      }
      if (upper === 'DATA') {
        if (!to.length) return reply('503 5.5.1 No valid recipients');
        mode = 'data';
        return reply('354 End data with <CR><LF>.<CR><LF>');
      }
      if (upper === 'RSET') {
        from = '';
        to = [];
        return reply('250 2.0.0 Reset');
      }
      if (upper === 'NOOP') return reply('250 2.0.0 OK');
      if (upper === 'QUIT') {
        reply('221 2.0.0 Bye');
        socket.end();
        return;
      }
      reply('500 5.5.2 Unknown command');
    };
    socket.on('error', () => undefined);
    socket.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('latin1');
      for (;;) {
        if (mode === 'data') {
          const end = buffer.startsWith('.\r\n') ? -2 : buffer.indexOf('\r\n.\r\n');
          if (end === -1) return;
          const wire = end === -2 ? '' : buffer.slice(0, end + 2);
          buffer = buffer.slice(end + 5);
          const data = wire
            .split('\r\n')
            .map((line) => (line.startsWith('.') ? line.slice(1) : line))
            .join('\r\n');
          mock.messages.push({ from, to: [...to], wire, data, encrypted });
          mode = 'command';
          from = '';
          to = [];
          reply(mock.options.dataReply ?? '250 2.0.0 Queued as MOCK1');
          continue;
        }
        const end = buffer.indexOf('\r\n');
        if (end < 0) return;
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        command(line);
        // STARTTLS hands the socket to a new reader.
        if (line.toUpperCase() === 'STARTTLS' && mock.options.secure && !encrypted) return;
      }
    });
    if (greet) reply(mock.options.greeting ?? '220 mock.test ESMTP ready');
  };

  const accept = (socket: net.Socket, encrypted: boolean): void => {
    mock.connections++;
    serve(socket, encrypted, true);
  };
  const server = options.secure && options.implicitTls ? tls.createServer({ key: options.secure.key, cert: options.secure.cert }, (socket) => accept(socket, true)) : net.createServer((socket) => accept(socket, false));
  server.on('connection', (socket: net.Socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
  });
  server.on('tlsClientError', () => undefined);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  mock.port = (server.address() as net.AddressInfo).port;
  mock.close = async (): Promise<void> => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  onCleanup(mock.close);
  return mock;
}

/* ------------------------------------------------------------------ */
/* IMAP (just enough for a login and a look around)                     */
/* ------------------------------------------------------------------ */

export interface ImapMockOptions {
  /** Announced before the login. */
  capabilities?: string[];
  /** Announced after the login; the same as before when left out. */
  postCapabilities?: string[];
  users?: Record<string, string>;
}

export interface ImapMock {
  port: number;
  /** Command lines without their tag; login data is listed under `logins`. */
  commands: string[];
  logins: { mechanism: string; username: string; password: string; ok: boolean }[];
  close(): Promise<void>;
}

export async function imapMock(options: ImapMockOptions = {}): Promise<ImapMock> {
  const sockets = new Set<net.Socket>();
  const mock: ImapMock = { port: 0, commands: [], logins: [], close: async () => undefined };
  const pre = options.capabilities ?? ['IMAP4rev1', 'SASL-IR', 'AUTH=PLAIN', 'ID', 'NAMESPACE', 'IDLE'];
  const post = options.postCapabilities ?? pre;
  const unquote = (text: string): string => (text.startsWith('"') ? text.slice(1, -1).replace(/\\(.)/g, '$1') : text);

  const server = net.createServer((socket) => {
    let buffer = '';
    let continuation: string | null = null;
    const reply = (...lines: string[]): void => void socket.write(lines.map((line) => `${line}\r\n`).join(''));
    const check = (tag: string, mechanism: string, username: string, password: string): void => {
      const ok = (options.users ?? {})[username] === password;
      mock.logins.push({ mechanism, username, password, ok });
      reply(ok ? `${tag} OK [CAPABILITY ${post.join(' ')}] Logged in` : `${tag} NO [AUTHENTICATIONFAILED] Authentication failed.`);
    };
    const plain = (tag: string, token: string): void => {
      const parts = Buffer.from(token, 'base64').toString('utf8').split('\u0000');
      check(tag, 'PLAIN', parts[1] ?? '', parts[2] ?? '');
    };
    const handle = (line: string): void => {
      if (continuation !== null) {
        const tag = continuation;
        continuation = null;
        return plain(tag, line.trim());
      }
      const space = line.indexOf(' ');
      const tag = space < 0 ? line : line.slice(0, space);
      const rest = space < 0 ? '' : line.slice(space + 1).trim();
      const verb = rest.split(' ')[0].toUpperCase();
      if (verb === 'LOGIN') {
        mock.commands.push('LOGIN');
        const args = rest.slice(5).trim().match(/"(?:[^"\\]|\\.)*"|\S+/g) ?? [];
        return check(tag, 'LOGIN', unquote(args[0] ?? ''), unquote(args[1] ?? ''));
      }
      if (verb === 'AUTHENTICATE') {
        mock.commands.push('AUTHENTICATE PLAIN');
        const token = rest.split(/\s+/)[2];
        if (token) return plain(tag, token);
        continuation = tag;
        return reply('+ ');
      }
      mock.commands.push(rest);
      switch (verb) {
        case 'CAPABILITY':
          return reply(`* CAPABILITY ${pre.join(' ')}`, `${tag} OK Capability completed`);
        case 'ID':
          return reply('* ID ("name" "MockIMAP" "version" "1.0")', `${tag} OK ID completed`);
        case 'NAMESPACE':
          return reply('* NAMESPACE (("" "/")) NIL (("Shared/" "/"))', `${tag} OK Namespace completed`);
        case 'LIST':
          return reply('* LIST (\\HasNoChildren) "/" "INBOX"', '* LIST (\\HasNoChildren \\Sent) "/" "Sent"', '* LIST (\\HasNoChildren \\Trash) "/" "Trash"', `${tag} OK List completed`);
        case 'EXAMINE':
        case 'SELECT':
          return reply('* 0 EXISTS', '* OK [UIDVALIDITY 1] UIDs valid', `${tag} OK [READ-ONLY] Done`);
        case 'GETQUOTAROOT':
          return reply('* QUOTAROOT INBOX ""', '* QUOTA "" (STORAGE 512 1048576)', `${tag} OK Getquotaroot completed`);
        case 'ENABLE':
          return reply('* ENABLED', `${tag} OK Enabled`);
        case 'NOOP':
          return reply(`${tag} OK Noop completed`);
        case 'LOGOUT':
          reply('* BYE Logging out', `${tag} OK Logout completed`);
          socket.end();
          return;
        default:
          return reply(`${tag} BAD Unknown command`);
      }
    };
    socket.on('error', () => undefined);
    socket.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      for (;;) {
        const end = buffer.indexOf('\n');
        if (end < 0) return;
        const line = buffer.slice(0, end).replace(/\r$/, '');
        buffer = buffer.slice(end + 1);
        handle(line);
      }
    });
    reply(`* OK [CAPABILITY ${pre.join(' ')}] Mock IMAP ready`);
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  mock.port = (server.address() as net.AddressInfo).port;
  mock.close = async (): Promise<void> => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  onCleanup(mock.close);
  return mock;
}

/* ------------------------------------------------------------------ */
/* CardDAV                                                              */
/* ------------------------------------------------------------------ */

interface DavCard {
  etag: string;
  data: string;
}

interface DavBook {
  name: string;
  readOnly: boolean;
  cards: Map<string, DavCard>;
  /** Changes in order: the sync token is the length of this list. */
  log: { file: string; deleted: boolean }[];
}

const xml = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** An address book server in the shape of Nextcloud: principal → home → books. */
export class DavMock {
  readonly requests: SeenRequest[] = [];
  readonly books = new Map<string, DavBook>();
  readonly home = '/dav/addressbooks/users/tester/';
  /** Without sync-collection the client has to compare the complete listing. */
  supportsSync = true;
  /** The server no longer knows the tokens it handed out. */
  forgetTokens = false;
  /** Leaves the ETag header out of the answer to PUT. */
  hideEtagOnPut = false;
  port = 0;
  private etagCounter = 0;
  private server: http.Server | null = null;

  constructor(
    readonly username: string,
    readonly password: string,
  ) {}

  get origin(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  bookUrl(id: string): string {
    return `${this.origin}${this.home}${id}/`;
  }

  addBook(id: string, name: string, readOnly = false): void {
    this.books.set(id, { name, readOnly, cards: new Map(), log: [] });
  }

  /** Stores a card as another program would. */
  put(bookId: string, file: string, data: string): string {
    const book = this.books.get(bookId)!;
    const etag = `"e${++this.etagCounter}"`;
    book.cards.set(file, { etag, data });
    book.log.push({ file, deleted: false });
    return etag;
  }

  remove(bookId: string, file: string): void {
    const book = this.books.get(bookId)!;
    if (book.cards.delete(file)) book.log.push({ file, deleted: true });
  }

  card(bookId: string, file: string): string | null {
    return this.books.get(bookId)?.cards.get(file)?.data ?? null;
  }

  files(bookId: string): string[] {
    return [...(this.books.get(bookId)?.cards.keys() ?? [])];
  }

  /** Requests of one method, optionally below one path. */
  seen(method: string, pathPart = ''): SeenRequest[] {
    return this.requests.filter((r) => r.method === method && r.url.includes(pathPart));
  }

  async start(): Promise<this> {
    this.server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const seen: SeenRequest = { method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: Buffer.concat(chunks).toString('utf8') };
        this.requests.push(seen);
        try {
          this.handle(seen, res);
        } catch (err) {
          res.writeHead(500);
          res.end(String(err));
        }
      });
    });
    const server = this.server;
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    this.port = (server.address() as net.AddressInfo).port;
    onCleanup(() => this.close());
    return this;
  }

  async close(): Promise<void> {
    const server = this.server;
    if (!server) return;
    this.server = null;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private multistatus(res: http.ServerResponse, responses: string[], token = ''): void {
    const body = `<?xml version="1.0" encoding="utf-8"?>\n<d:multistatus xmlns:d="DAV:" xmlns:card="urn:ietf:params:xml:ns:carddav" xmlns:cs="http://calendarserver.org/ns/">${responses.join('')}${token ? `<d:sync-token>${token}</d:sync-token>` : ''}</d:multistatus>`;
    res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' });
    res.end(body);
  }

  private static found(href: string, props: string): string {
    return `<d:response><d:href>${xml(href)}</d:href><d:propstat><d:prop>${props}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
  }

  private token(book: DavBook): string {
    return `http://mock.test/sync/${book.log.length}`;
  }

  private bookProps(book: DavBook): string {
    const privileges = book.readOnly ? '<d:privilege><d:read/></d:privilege>' : '<d:privilege><d:read/></d:privilege><d:privilege><d:write/></d:privilege><d:privilege><d:bind/></d:privilege>';
    return `<d:resourcetype><d:collection/><card:addressbook/></d:resourcetype><d:displayname>${xml(book.name)}</d:displayname><card:addressbook-description>${xml(`${book.name} of the test server`)}</card:addressbook-description><d:current-user-privilege-set>${privileges}</d:current-user-privilege-set>${this.supportsSync ? `<d:sync-token>${this.token(book)}</d:sync-token>` : ''}<cs:getctag>ctag-${book.log.length}</cs:getctag>`;
  }

  private handle(req: SeenRequest, res: http.ServerResponse): void {
    const url = new URL(req.url, this.origin);
    const pathname = decodeURIComponent(url.pathname);
    if (pathname === '/.well-known/carddav') {
      res.writeHead(301, { Location: '/dav/' });
      res.end();
      return;
    }
    const expected = `Basic ${Buffer.from(`${this.username}:${this.password}`, 'utf8').toString('base64')}`;
    if (req.headers.authorization !== expected) {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="mock"' });
      res.end();
      return;
    }
    const depth = String(req.headers.depth ?? '0');
    if (pathname === '/dav/' || pathname === '/dav') {
      if (req.method !== 'PROPFIND') return void res.writeHead(405).end();
      return this.multistatus(res, [DavMock.found('/dav/', '<d:resourcetype><d:collection/></d:resourcetype><d:current-user-principal><d:href>/dav/principals/users/tester/</d:href></d:current-user-principal>')]);
    }
    if (pathname === '/dav/principals/users/tester/') {
      return this.multistatus(res, [DavMock.found(pathname, `<card:addressbook-home-set><d:href>${this.home}</d:href></card:addressbook-home-set>`)]);
    }
    if (pathname === this.home) {
      const responses = [DavMock.found(this.home, '<d:resourcetype><d:collection/></d:resourcetype>')];
      if (depth !== '0') for (const [id, book] of this.books) responses.push(DavMock.found(`${this.home}${id}/`, this.bookProps(book)));
      return this.multistatus(res, responses);
    }
    if (!pathname.startsWith(this.home)) return void res.writeHead(404).end();
    const [bookId, file] = pathname.slice(this.home.length).split('/');
    const book = this.books.get(bookId);
    if (!book) return void res.writeHead(404).end();
    const hrefOf = (name: string): string => `${this.home}${bookId}/${encodeURIComponent(name)}`;

    if (!file) {
      if (req.method === 'PROPFIND') {
        const responses = [DavMock.found(`${this.home}${bookId}/`, this.bookProps(book))];
        if (depth !== '0') for (const [name, card] of book.cards) responses.push(DavMock.found(hrefOf(name), `<d:getetag>${xml(card.etag)}</d:getetag><d:resourcetype/>`));
        return this.multistatus(res, responses);
      }
      if (req.method === 'REPORT' && req.body.includes('sync-collection')) {
        if (!this.supportsSync) return void res.writeHead(501).end();
        const given = (/<d:sync-token>([^<]*)<\/d:sync-token>/.exec(req.body)?.[1] ?? '').trim();
        let since = 0;
        if (given) {
          const known = /\/sync\/(\d+)$/.exec(given);
          if (!known || this.forgetTokens || Number(known[1]) > book.log.length) return void res.writeHead(403, { 'Content-Type': 'application/xml' }).end('<d:error xmlns:d="DAV:"><d:valid-sync-token/></d:error>');
          since = Number(known[1]);
        }
        const responses: string[] = [];
        const names = given ? [...new Set(book.log.slice(since).map((entry) => entry.file))] : [...book.cards.keys()];
        for (const name of names) {
          const card = book.cards.get(name);
          if (card) responses.push(DavMock.found(hrefOf(name), `<d:getetag>${xml(card.etag)}</d:getetag>`));
          else responses.push(`<d:response><d:href>${xml(hrefOf(name))}</d:href><d:status>HTTP/1.1 404 Not Found</d:status></d:response>`);
        }
        return this.multistatus(res, responses, this.token(book));
      }
      if (req.method === 'REPORT' && req.body.includes('addressbook-multiget')) {
        const responses: string[] = [];
        for (const match of req.body.matchAll(/<d:href>([^<]*)<\/d:href>/g)) {
          const name = decodeURIComponent(match[1].replace(/&amp;/g, '&').split('/').pop() ?? '');
          const card = book.cards.get(name);
          if (card) responses.push(DavMock.found(hrefOf(name), `<d:getetag>${xml(card.etag)}</d:getetag><card:address-data>${xml(card.data)}</card:address-data>`));
        }
        return this.multistatus(res, responses);
      }
      return void res.writeHead(405).end();
    }

    const existing = book.cards.get(file);
    if (req.method === 'PUT') {
      if (book.readOnly) return void res.writeHead(403).end();
      if (req.headers['if-none-match'] === '*' && existing) return void res.writeHead(412).end();
      if (req.headers['if-match'] && (!existing || existing.etag !== req.headers['if-match'])) return void res.writeHead(412).end();
      const etag = this.put(bookId, file, req.body);
      res.writeHead(existing ? 204 : 201, this.hideEtagOnPut ? {} : { ETag: etag });
      res.end();
      return;
    }
    if (req.method === 'DELETE') {
      if (book.readOnly) return void res.writeHead(403).end();
      if (!existing) return void res.writeHead(404).end();
      if (req.headers['if-match'] && existing.etag !== req.headers['if-match']) return void res.writeHead(412).end();
      this.remove(bookId, file);
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method === 'GET') {
      if (!existing) return void res.writeHead(404).end();
      res.writeHead(200, { 'Content-Type': 'text/vcard; charset=utf-8', ETag: existing.etag });
      res.end(existing.data);
      return;
    }
    res.writeHead(405).end();
  }
}

/* ------------------------------------------------------------------ */
/* Accounts and messages without a mail server                          */
/* ------------------------------------------------------------------ */

/** Invented passwords of the invented accounts; the tests look for them where they must not be. */
export const IMAP_PASSWORD = 'imap-Pa55w0rd-ZEBRA-7731';
export const SMTP_PASSWORD = 'smtp-Pa55w0rd-QUAGGA-5512';

/** Saves an account that is switched off, so nothing tries to reach a mail server. */
export async function addAccount(engine: Engine, patch: Partial<AccountInput> = {}): Promise<PublicAccount> {
  const base = newAccountInput();
  const input: AccountInput = {
    ...base,
    name: 'Test account',
    email: 'me@example.org',
    enabled: false,
    saveSent: false,
    imap: { host: '127.0.0.1', port: 1, security: 'tls', username: 'me@example.org', password: IMAP_PASSWORD },
    smtp: { host: '127.0.0.1', port: 1, security: 'tls', username: 'smtp-user', password: SMTP_PASSWORD, sameAsImap: false, noAuth: false },
    ...patch,
  };
  const account = await engine.rpc('accounts.save', input);
  await waitFor(
    () => {
      try {
        return engine.core.mail.session(account.id);
      } catch {
        return null;
      }
    },
    'the session of the new account',
    5000,
    5,
  );
  return account;
}

/** Puts a message into the local copy of a folder, as a synchronisation would. */
export async function seedMessage(engine: Engine, accountId: string, folder: string, uid: number, raw: string | Buffer, flags: string[] = []): Promise<MessageRef> {
  const source = typeof raw === 'string' ? Buffer.from(raw.replace(/\r?\n/g, '\r\n'), 'utf8') : raw;
  const session = engine.core.mail.session(accountId);
  const index = await session.index(folder);
  if (!index.state.uidValidity) {
    index.state.uidValidity = '1';
    index.touchState();
  }
  const parsed = await parseMessage(source);
  index.set(metaFromParsed(parsed, uid, source.length, flags, Date.now()));
  await engine.core.store.write(mailArea(accountId), index.bodyName(uid), source);
  await index.flush();
  return { accountId, folder, uid };
}

/** The forms in which a login could leak into a log. */
export function secretForms(username: string, password: string): string[] {
  const b64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64');
  return [password, b64(password), b64(`\u0000${username}\u0000${password}`), b64(`${username}:${password}`), b64(username)];
}
