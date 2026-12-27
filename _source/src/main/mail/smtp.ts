/*
 * Mailfish – the SMTP client that submits outgoing mail.
 *
 * Written for Mailfish so that every step is visible in the developer tools and so that it obeys
 * the same TLS guard as everything else: no login and no message on a connection that is not
 * encrypted and verified (unless the user explicitly set up an unencrypted test server).
 * It greets the server as "[127.0.0.1]" – the name of this computer is nobody's business.
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import type net from 'node:net';
import type { ConnectionSecurity, TlsDetails } from '../../shared/types';
import { AppError } from '../util';
import { openSocket, upgradeSocket, type TlsPolicy } from './tls';

export interface SmtpOptions {
  host: string;
  port: number;
  security: ConnectionSecurity;
  username: string;
  password: string;
  /** Send without logging in. */
  noAuth: boolean;
  policy: TlsPolicy;
  trace?: (dir: 'c' | 's' | 'i', text: string) => void;
  timeoutMs?: number;
}

export interface SmtpReply {
  code: number;
  /** Enhanced status code such as 5.7.1, when the server sent one. */
  enhanced: string;
  lines: string[];
  text: string;
}

export interface SmtpSendResult {
  accepted: string[];
  rejected: { address: string; response: string }[];
  response: string;
}

export class SmtpError extends AppError {
  constructor(
    message: string,
    public readonly reply: SmtpReply | null,
    code = 'SMTP',
  ) {
    super(message, code);
    this.name = 'SmtpError';
  }
}

const EHLO_NAME = '[127.0.0.1]';

export class SmtpClient {
  greeting = '';
  /** Upper-case keyword → parameters, from the last EHLO. */
  extensions = new Map<string, string>();
  tls: TlsDetails | null = null;
  timings = { connect: 0, tls: 0, login: 0 };
  authenticated = false;

  private socket!: net.Socket;
  private buffer = '';
  private pendingLines: string[] = [];
  private waiter: { resolve: (reply: SmtpReply) => void; reject: (err: Error) => void; timer: NodeJS.Timeout } | null = null;
  private closed = false;
  private closeError: Error | null = null;

  private constructor(private readonly options: SmtpOptions) {}

  private log(dir: 'c' | 's' | 'i', text: string): void {
    this.options.trace?.(dir, text);
  }

  static async connect(options: SmtpOptions): Promise<SmtpClient> {
    const client = new SmtpClient(options);
    try {
      await client.open();
      return client;
    } catch (err) {
      client.destroy();
      throw err;
    }
  }

  private attach(socket: net.Socket): void {
    this.socket = socket;
    this.buffer = '';
    socket.setKeepAlive(true, 30000);
    socket.on('data', (chunk: Buffer) => this.onData(chunk));
    socket.on('error', (err) => this.onClose(err));
    socket.on('close', () => this.onClose(null));
  }

  private onClose(err: Error | null): void {
    if (this.closed) return;
    this.closed = true;
    this.closeError = err;
    const waiter = this.waiter;
    this.waiter = null;
    if (waiter) {
      clearTimeout(waiter.timer);
      waiter.reject(new SmtpError(err ? `The connection to ${this.options.host} failed: ${err.message}` : `${this.options.host} closed the connection.`, null, 'CONNECT'));
    }
  }

  private onData(chunk: Buffer): void {
    this.buffer += chunk.toString('utf8');
    if (this.buffer.length > 1_000_000) {
      this.socket.destroy(new Error('The server sent an oversized reply.'));
      return;
    }
    for (;;) {
      const end = this.buffer.indexOf('\n');
      if (end < 0) break;
      const line = this.buffer.slice(0, end).replace(/\r$/, '');
      this.buffer = this.buffer.slice(end + 1);
      this.log('s', line);
      this.pendingLines.push(line);
      // "250-…" continues, "250 …" (or a bare code) ends the reply.
      if (/^\d{3}(?: |$)/.test(line)) {
        const lines = this.pendingLines;
        this.pendingLines = [];
        const code = Number(lines[lines.length - 1].slice(0, 3));
        const texts = lines.map((l) => l.slice(4));
        const enhanced = /^([245]\.\d{1,3}\.\d{1,3})\b/.exec(texts[texts.length - 1])?.[1] ?? '';
        const waiter = this.waiter;
        this.waiter = null;
        if (waiter) {
          clearTimeout(waiter.timer);
          waiter.resolve({ code, enhanced, lines: texts, text: texts.join('\n') });
        }
      }
    }
  }

  private read(timeoutMs = this.options.timeoutMs ?? 60000): Promise<SmtpReply> {
    if (this.closed) return Promise.reject(new SmtpError(this.closeError ? this.closeError.message : 'The connection is closed.', null, 'CONNECT'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiter = null;
        this.socket.destroy();
        reject(new SmtpError(`${this.options.host} did not answer in time.`, null, 'TIMEOUT'));
      }, timeoutMs);
      this.waiter = { resolve, reject, timer };
    });
  }

  /** Sends one command line and waits for the reply. `shown` replaces the line in the log (credentials). */
  async command(line: string, shown?: string, timeoutMs?: number): Promise<SmtpReply> {
    if (/[\r\n]/.test(line)) throw new SmtpError('A command must not contain line breaks.', null, 'BAD_COMMAND');
    const reply = this.read(timeoutMs);
    this.log('c', shown ?? line);
    this.socket.write(`${line}\r\n`);
    return reply;
  }

  private async expect(reply: SmtpReply, codes: number[], what: string): Promise<SmtpReply> {
    if (codes.includes(reply.code)) return reply;
    throw new SmtpError(`${what}: the server answered ${reply.code} ${reply.text.replace(/\n/g, ' ')}`, reply, reply.code === 535 || reply.code === 534 || reply.code === 530 ? 'AUTH' : 'SMTP');
  }

  private async ehlo(): Promise<void> {
    let reply = await this.command(`EHLO ${EHLO_NAME}`);
    if (reply.code !== 250) {
      reply = await this.expect(await this.command(`HELO ${EHLO_NAME}`), [250], 'The server refused the greeting');
      this.extensions = new Map();
      return;
    }
    this.extensions = new Map();
    for (const line of reply.lines.slice(1)) {
      const space = line.indexOf(' ');
      const keyword = (space < 0 ? line : line.slice(0, space)).toUpperCase();
      // Old servers write "AUTH=PLAIN LOGIN".
      if (keyword.startsWith('AUTH=')) this.extensions.set('AUTH', `${keyword.slice(5)} ${space < 0 ? '' : line.slice(space + 1)}`.trim());
      else if (keyword) this.extensions.set(keyword, space < 0 ? '' : line.slice(space + 1).trim());
    }
  }

  private async open(): Promise<void> {
    const { host, port, security, policy } = this.options;
    if (security === 'none') this.log('i', 'This connection is NOT encrypted.');
    const opened = await openSocket(host, port, security === 'tls' ? 'tls' : 'none', policy, this.options.timeoutMs ?? 20000);
    this.timings.connect = opened.connectMs;
    this.timings.tls = opened.tlsMs;
    this.tls = opened.tls;
    if (opened.tls) this.log('i', `TLS ${opened.tls.protocol} ${opened.tls.cipher} – ${opened.tls.subject}${opened.tls.pinned ? ' (pinned certificate)' : ''}`);
    this.attach(opened.socket);
    const greeting = await this.expect(await this.read(), [220], 'The server did not greet');
    this.greeting = greeting.text;
    await this.ehlo();
    if (security === 'starttls') {
      // No fallback: a server (or someone in between) that does not offer STARTTLS gets nothing.
      if (!this.extensions.has('STARTTLS')) throw new SmtpError(`${host} does not offer STARTTLS on port ${port}. Mailfish does not continue without encryption.`, null, 'NO_TLS');
      await this.expect(await this.command('STARTTLS'), [220], 'STARTTLS failed');
      const started = Date.now();
      const plain = this.socket;
      plain.removeAllListeners('data');
      plain.removeAllListeners('error');
      plain.removeAllListeners('close');
      const upgraded = await upgradeSocket(plain, host, port, policy, this.options.timeoutMs ?? 20000);
      this.timings.tls = Date.now() - started;
      this.tls = upgraded.tls;
      this.log('i', `TLS ${upgraded.tls.protocol} ${upgraded.tls.cipher} – ${upgraded.tls.subject}${upgraded.tls.pinned ? ' (pinned certificate)' : ''}`);
      this.attach(upgraded.socket);
      // Everything learned before the upgrade came over an unprotected line and is forgotten.
      await this.ehlo();
    }
  }

  get authMechanisms(): string[] {
    return (this.extensions.get('AUTH') ?? '').toUpperCase().split(/\s+/).filter(Boolean);
  }

  get maxSize(): number {
    const size = Number(this.extensions.get('SIZE') ?? 0);
    return Number.isFinite(size) ? size : 0;
  }

  async login(): Promise<void> {
    if (this.options.noAuth) return;
    const started = Date.now();
    const { username, password } = this.options;
    if (!this.tls && this.options.security !== 'none') throw new SmtpError('Refusing to log in over an unencrypted connection.', null, 'NO_TLS');
    if (!username) throw new SmtpError('No user name is set for the outgoing server.', null, 'AUTH');
    const mechanisms = this.authMechanisms;
    if (mechanisms.includes('PLAIN')) {
      const token = Buffer.from(`\u0000${username}\u0000${password}`, 'utf8').toString('base64');
      await this.expect(await this.command(`AUTH PLAIN ${token}`, 'AUTH PLAIN (credentials hidden)'), [235], 'Login failed');
    } else if (mechanisms.includes('LOGIN')) {
      await this.expect(await this.command('AUTH LOGIN'), [334], 'Login failed');
      await this.expect(await this.command(Buffer.from(username, 'utf8').toString('base64'), '(user name hidden)'), [334], 'Login failed');
      await this.expect(await this.command(Buffer.from(password, 'utf8').toString('base64'), '(password hidden)'), [235], 'Login failed');
    } else if (!mechanisms.length) {
      throw new SmtpError('The server does not offer a login. If it accepts mail without one, switch off authentication for the outgoing server.', null, 'AUTH');
    } else {
      throw new SmtpError(`The server only offers login methods Mailfish does not use (${mechanisms.join(', ')}).`, null, 'AUTH');
    }
    this.authenticated = true;
    this.timings.login = Date.now() - started;
  }

  async send(envelope: { from: string; to: string[] }, raw: Buffer): Promise<SmtpSendResult> {
    if (!envelope.to.length) throw new SmtpError('The message has no recipients.', null, 'NO_RECIPIENTS');
    const max = this.maxSize;
    if (max > 0 && raw.length > max) throw new SmtpError(`The message is ${(raw.length / 1048576).toFixed(1)} MB, the server accepts at most ${(max / 1048576).toFixed(1)} MB.`, null, 'TOO_LARGE');
    const all = [envelope.from, ...envelope.to];
    for (const address of all) if (/[\r\n<>\s]/.test(address)) throw new SmtpError(`"${address}" is not a usable address.`, null, 'BAD_ADDRESS');
    const unicode = all.some((a) => /[^\x00-\x7f]/.test(a));
    if (unicode && !this.extensions.has('SMTPUTF8')) throw new SmtpError('An address contains characters this server cannot transport (it does not support SMTPUTF8).', null, 'BAD_ADDRESS');
    const params = `${this.extensions.has('SIZE') ? ` SIZE=${raw.length}` : ''}${unicode ? ' SMTPUTF8' : ''}`;
    await this.expect(await this.command(`MAIL FROM:<${envelope.from}>${params}`), [250], 'The server refused the sender address');
    const accepted: string[] = [];
    const rejected: { address: string; response: string }[] = [];
    for (const address of envelope.to) {
      const reply = await this.command(`RCPT TO:<${address}>`);
      if (reply.code === 250 || reply.code === 251) accepted.push(address);
      else rejected.push({ address, response: `${reply.code} ${reply.text.replace(/\n/g, ' ')}` });
    }
    if (rejected.length) {
      // Nothing is sent when a single recipient is refused: a half-delivered message is worse than an error.
      await this.command('RSET').catch(() => undefined);
      throw new SmtpError(`The server refused ${rejected.length === 1 ? 'a recipient' : `${rejected.length} recipients`}: ${rejected.map((r) => `${r.address} (${r.response})`).join('; ')}`, null, 'RECIPIENT');
    }
    await this.expect(await this.command('DATA'), [354], 'The server refused the message');
    // Lines are CRLF (a bare CR or LF becomes one too), a leading dot is doubled, and the message ends with a line that holds a single dot.
    let body = raw.toString('latin1').replace(/\r\n|\r|\n/g, '\r\n').replace(/^\./gm, '..');
    if (!body.endsWith('\r\n')) body += '\r\n';
    const final = this.read(10 * 60 * 1000);
    this.log('c', `(message, ${raw.length} bytes)`);
    this.socket.write(Buffer.from(`${body}.\r\n`, 'latin1'));
    const reply = await this.expect(await final, [250], 'The server did not accept the message');
    return { accepted, rejected, response: `${reply.code} ${reply.text.replace(/\n/g, ' ')}` };
  }

  async quit(): Promise<void> {
    if (this.closed) return;
    try {
      await this.command('QUIT', undefined, 5000);
    } catch {
      /* the server may just hang up */
    }
    this.destroy();
  }

  /** For the raw console: writes a line without interpreting anything. */
  writeRaw(line: string): void {
    if (this.closed) throw new SmtpError('The connection is closed.', null, 'CONNECT');
    this.socket.write(`${line}\r\n`);
  }

  destroy(): void {
    this.closed = true;
    if (this.waiter) {
      clearTimeout(this.waiter.timer);
      this.waiter = null;
    }
    this.socket?.destroy();
  }
}

/** Opens a connection, logs in, sends, and says goodbye. */
export async function submitMessage(options: SmtpOptions, envelope: { from: string; to: string[] }, raw: Buffer): Promise<SmtpSendResult> {
  const client = await SmtpClient.connect(options);
  try {
    await client.login();
    return await client.send(envelope, raw);
  } finally {
    await client.quit();
  }
}
