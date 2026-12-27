/*
 * Mailfish – the raw protocol console of the advanced mode: talk to an IMAP or SMTP server line
 * by line and see exactly what it answers. Connections still go through the TLS guard; an
 * unencrypted connection has to be asked for explicitly.
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import type net from 'node:net';
import type { Account, ConsoleTarget, MainEvent } from '../../shared/types';
import { openSocket, upgradeSocket, type TlsPolicy } from '../mail/tls';
import { AppError, errorMessage } from '../util';

const IMAP_VERBS = new Set([
  'CAPABILITY', 'NOOP', 'LOGOUT', 'LOGIN', 'AUTHENTICATE', 'STARTTLS', 'SELECT', 'EXAMINE', 'CREATE', 'DELETE', 'RENAME', 'SUBSCRIBE', 'UNSUBSCRIBE', 'LIST', 'LSUB', 'STATUS', 'APPEND', 'CHECK', 'CLOSE', 'UNSELECT',
  'EXPUNGE', 'SEARCH', 'FETCH', 'STORE', 'COPY', 'MOVE', 'UID', 'IDLE', 'ID', 'ENABLE', 'NAMESPACE', 'GETQUOTA', 'GETQUOTAROOT', 'SETQUOTA', 'SORT', 'THREAD', 'COMPRESS', 'GETACL', 'MYRIGHTS', 'LISTRIGHTS', 'GETMETADATA',
  'SETMETADATA', 'NOTIFY', 'XLIST', 'UNAUTHENTICATE', 'REPLACE',
]);

interface Session {
  id: string;
  target: ConsoleTarget;
  host: string;
  port: number;
  socket: net.Socket;
  buffer: string;
  tag: number;
  /** Lines of the next reply are hidden from the log when a secret was just sent. */
  waiters: ((line: string) => boolean)[];
  idle: NodeJS.Timeout | null;
}

export interface ConsoleHost {
  policy: TlsPolicy;
  emit(event: MainEvent): void;
  account(id: string): Account | undefined;
  /** Unencrypted connections are a deliberate choice of the advanced mode. */
  allowPlain(): boolean;
}

export class ConsoleManager {
  private readonly sessions = new Map<string, Session>();

  constructor(private readonly host: ConsoleHost) {}

  private say(id: string, dir: 'c' | 's' | 'i' | 'closed', text: string): void {
    this.host.emit({ type: 'console', consoleId: id, dir, text });
  }

  private attach(session: Session, socket: net.Socket): void {
    session.socket = socket;
    session.buffer = '';
    socket.on('data', (chunk: Buffer) => {
      session.buffer += chunk.toString('utf8');
      if (session.buffer.length > 4_000_000) session.buffer = session.buffer.slice(-1_000_000);
      for (;;) {
        const end = session.buffer.indexOf('\n');
        if (end < 0) break;
        const line = session.buffer.slice(0, end).replace(/\r$/, '');
        session.buffer = session.buffer.slice(end + 1);
        this.say(session.id, 's', line.length > 4000 ? `${line.slice(0, 4000)} … (${line.length - 4000} more characters)` : line);
        const waiter = session.waiters[0];
        if (waiter && waiter(line)) session.waiters.shift();
      }
      this.touch(session);
    });
    socket.on('error', (err) => this.say(session.id, 'i', `Connection error: ${err.message}`));
    socket.on('close', () => {
      if (this.sessions.get(session.id) === session && session.socket === socket) {
        this.sessions.delete(session.id);
        if (session.idle) clearTimeout(session.idle);
        this.say(session.id, 'closed', 'Connection closed.');
      }
    });
  }

  private touch(session: Session): void {
    if (session.idle) clearTimeout(session.idle);
    session.idle = setTimeout(() => {
      this.say(session.id, 'i', 'Closed after 15 minutes without activity.');
      session.socket.destroy();
    }, 15 * 60 * 1000);
  }

  /** Waits for a line of the server that satisfies `test`. */
  private expect(session: Session, test: (line: string) => boolean, timeoutMs = 20000): Promise<string> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new AppError('The server did not answer in time.', 'TIMEOUT')), timeoutMs);
      session.waiters.push((line) => {
        if (!test(line)) return false;
        clearTimeout(timer);
        resolve(line);
        return true;
      });
    });
  }

  private write(session: Session, line: string, shown?: string): void {
    this.say(session.id, 'c', shown ?? line);
    session.socket.write(`${line}\r\n`);
    this.touch(session);
  }

  async open(id: string, target: ConsoleTarget): Promise<void> {
    this.close(id);
    if (this.sessions.size >= 8) throw new AppError('Too many consoles are open. Close one first.', 'LIMIT');
    const account = target.accountId ? this.host.account(target.accountId) : undefined;
    if (target.accountId && !account) throw new AppError('This account no longer exists.', 'NOT_FOUND');
    const endpoint = account ? (target.protocol === 'imap' ? account.imap : account.smtp) : null;
    const host = (target.host ?? endpoint?.host ?? '').trim();
    const port = target.port ?? endpoint?.port ?? (target.protocol === 'imap' ? 993 : 465);
    const security = target.security ?? endpoint?.security ?? 'tls';
    if (!host) throw new AppError('Enter a server name.', 'BAD_REQUEST');
    if (!/^[a-z0-9.:[\]-]+$/i.test(host)) throw new AppError('This is not a valid server name.', 'BAD_REQUEST');
    if (security === 'none' && !this.host.allowPlain()) throw new AppError('Unencrypted connections are only available in advanced mode.', 'REFUSED');

    this.say(id, 'i', `Connecting to ${host}:${port} (${security === 'tls' ? 'TLS' : security === 'starttls' ? 'STARTTLS' : 'NOT ENCRYPTED'})…`);
    const opened = await openSocket(host, port, security === 'tls' ? 'tls' : 'none', this.host.policy);
    const session: Session = { id, target, host, port, socket: opened.socket, buffer: '', tag: 0, waiters: [], idle: null };
    this.sessions.set(id, session);
    if (opened.tls) this.say(id, 'i', `TLS ${opened.tls.protocol}, ${opened.tls.cipher}. Certificate: ${opened.tls.subject}, issued by ${opened.tls.issuer}, valid until ${opened.tls.validTo.slice(0, 10)}${opened.tls.pinned ? ' (pinned by you)' : ''}.`);
    this.attach(session, opened.socket);
    this.touch(session);

    try {
      const imap = target.protocol === 'imap';
      await this.expect(session, (line) => (imap ? /^\* (OK|PREAUTH|BYE)/i.test(line) : /^\d{3} /.test(line)));
      if (!imap) {
        this.write(session, 'EHLO [127.0.0.1]');
        await this.expect(session, (line) => /^\d{3} /.test(line));
      }
      if (security === 'starttls') {
        if (imap) {
          this.write(session, 'mf0 STARTTLS');
          const reply = await this.expect(session, (line) => /^mf0 /i.test(line));
          if (!/^mf0 OK/i.test(reply)) throw new AppError('The server refused STARTTLS.', 'NO_TLS');
        } else {
          this.write(session, 'STARTTLS');
          const reply = await this.expect(session, (line) => /^\d{3} /.test(line));
          if (!reply.startsWith('220')) throw new AppError('The server refused STARTTLS.', 'NO_TLS');
        }
        const plain = session.socket;
        plain.removeAllListeners('data');
        plain.removeAllListeners('close');
        const upgraded = await upgradeSocket(plain, host, port, this.host.policy);
        this.say(id, 'i', `TLS ${upgraded.tls.protocol}, ${upgraded.tls.cipher}. Certificate: ${upgraded.tls.subject}, issued by ${upgraded.tls.issuer}, valid until ${upgraded.tls.validTo.slice(0, 10)}${upgraded.tls.pinned ? ' (pinned by you)' : ''}.`);
        this.attach(session, upgraded.socket);
        if (!imap) {
          this.write(session, 'EHLO [127.0.0.1]');
          await this.expect(session, (line) => /^\d{3} /.test(line));
        }
      }
      if (target.login && account) {
        const smtpSame = target.protocol === 'smtp' && account.smtp.sameAsImap;
        const username = smtpSame ? account.imap.username : (endpoint?.username ?? '');
        const password = (smtpSame ? account.imap.password : endpoint?.password) ?? '';
        if (target.protocol === 'smtp' && account.smtp.noAuth) this.say(id, 'i', 'This account sends without logging in.');
        else {
          const token = Buffer.from(`\u0000${username}\u0000${password}`, 'utf8').toString('base64');
          if (imap) this.write(session, `mf1 AUTHENTICATE PLAIN ${token}`, 'mf1 AUTHENTICATE PLAIN (credentials hidden)');
          else this.write(session, `AUTH PLAIN ${token}`, 'AUTH PLAIN (credentials hidden)');
          await this.expect(session, (line) => (imap ? /^(mf1 |\+)/i.test(line) : /^\d{3} /.test(line)));
        }
      }
      this.say(id, 'i', imap ? 'Ready. Commands get a tag automatically – type for example: CAPABILITY, LIST "" "*", SELECT INBOX, UID FETCH 1:5 (FLAGS ENVELOPE).' : 'Ready. Type SMTP commands, for example: EHLO example.org, NOOP, VRFY postmaster, QUIT.');
    } catch (err) {
      this.say(id, 'i', errorMessage(err));
      session.socket.destroy();
      throw err;
    }
  }

  send(id: string, line: string): void {
    const session = this.sessions.get(id);
    if (!session) throw new AppError('This console is not connected.', 'OFFLINE');
    const text = line.replace(/[\r\n]+/g, ' ');
    if (!text.trim()) return;
    if (session.target.protocol === 'imap') {
      const verb = text.trim().split(/\s+/)[0].toUpperCase();
      if (IMAP_VERBS.has(verb)) {
        this.write(session, `c${++session.tag} ${text.trim()}`);
        return;
      }
    }
    this.write(session, text);
  }

  close(id: string): void {
    const session = this.sessions.get(id);
    if (!session) return;
    this.sessions.delete(id);
    if (session.idle) clearTimeout(session.idle);
    session.socket.destroy();
    this.say(id, 'closed', 'Connection closed.');
  }

  closeAll(): void {
    for (const id of [...this.sessions.keys()]) this.close(id);
  }
}
