/*
 * Mailfish – the TLS guard. Every network connection to a mail or contacts server is opened here.
 *
 * Rules:
 *   - TLS 1.2 is the minimum (TLS 1.3 when the user asks for it).
 *   - A certificate must validate against the trusted authorities and match the host name,
 *     or its SHA-256 fingerprint must be one the user pinned for exactly this host and port.
 *   - The check happens before a single byte of the mail protocol is written. Nothing that could
 *     carry a password leaves the machine on a connection that failed it.
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import net from 'node:net';
import tls from 'node:tls';
import type { ImapTransport } from 'imapflow';
import type { CertPin, ConnectionSecurity, TlsDetails } from '../../shared/types';
import { AppError } from '../util';

export interface TlsPolicy {
  minVersion: 'TLSv1.2' | 'TLSv1.3';
  /** Also trust the certificate authorities installed in the operating system. */
  systemCertificates: boolean;
  findPin(host: string, port: number): CertPin | undefined;
  /** "host:port:fingerprint" entries the user accepted for this session only. */
  sessionTrust: Set<string>;
}

/** The server showed a certificate that neither validates nor is pinned. */
export class CertificateError extends AppError {
  constructor(
    message: string,
    public readonly host: string,
    public readonly port: number,
    public readonly details: TlsDetails,
  ) {
    super(message, 'CERTIFICATE');
    this.name = 'CertificateError';
  }
}

let systemCaCache: string[] | null = null;

function trustedAuthorities(policy: TlsPolicy): string[] | undefined {
  if (!policy.systemCertificates) return undefined;
  if (!systemCaCache) {
    try {
      const get = (tls as unknown as { getCACertificates?: (type: string) => string[] }).getCACertificates;
      systemCaCache = get ? [...new Set([...tls.rootCertificates, ...get('system')])] : [];
    } catch {
      systemCaCache = [];
    }
  }
  return systemCaCache.length ? systemCaCache : undefined;
}

function secureOptions(host: string, policy: TlsPolicy): tls.ConnectionOptions {
  return {
    servername: net.isIP(host) ? undefined : host,
    minVersion: policy.minVersion,
    ca: trustedAuthorities(policy),
    // The verdict is read in verifyPeer(), which also knows the pinned certificates.
    rejectUnauthorized: false,
  };
}

function nameOf(entity: unknown): string {
  if (!entity || typeof entity !== 'object') return '';
  const e = entity as Record<string, string | string[] | undefined>;
  const pick = (key: string): string => {
    const value = e[key];
    return Array.isArray(value) ? value.join(', ') : (value ?? '');
  };
  const cn = pick('CN');
  const org = pick('O');
  return cn && org && cn !== org ? `${cn} (${org})` : cn || org;
}

export function describePeer(socket: tls.TLSSocket, pinned = false): TlsDetails {
  const cert = socket.getPeerCertificate(false);
  const cipher = socket.getCipher();
  const has = cert && Object.keys(cert).length > 0;
  return {
    protocol: socket.getProtocol() ?? '',
    cipher: cipher?.name ?? '',
    authorized: socket.authorized,
    pinned,
    error: socket.authorized ? '' : explainTlsError(String(socket.authorizationError ?? 'The certificate could not be verified')),
    subject: has ? nameOf(cert.subject) : '',
    issuer: has ? nameOf(cert.issuer) : '',
    validFrom: has ? safeDate(cert.valid_from) : '',
    validTo: has ? safeDate(cert.valid_to) : '',
    fingerprint256: has ? (cert.fingerprint256 ?? '') : '',
    altNames: has ? (cert.subjectaltname ?? '').replace(/DNS:/g, '').replace(/IP Address:/g, '') : '',
  };
}

function safeDate(text: string): string {
  const time = Date.parse(text);
  return Number.isNaN(time) ? text : new Date(time).toISOString();
}

export function explainTlsError(code: string): string {
  switch (code) {
    case 'DEPTH_ZERO_SELF_SIGNED_CERT':
      return 'The certificate is self-signed.';
    case 'SELF_SIGNED_CERT_IN_CHAIN':
      return 'The certificate chain contains a self-signed certificate.';
    case 'UNABLE_TO_VERIFY_LEAF_SIGNATURE':
    case 'UNABLE_TO_GET_ISSUER_CERT':
    case 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY':
      return 'The certificate was issued by an authority that is not trusted.';
    case 'CERT_HAS_EXPIRED':
      return 'The certificate has expired.';
    case 'CERT_NOT_YET_VALID':
      return 'The certificate is not valid yet.';
    case 'ERR_TLS_CERT_ALTNAME_INVALID':
      return 'The certificate was issued for a different server name.';
    case 'CERT_REVOKED':
      return 'The certificate was revoked.';
    default:
      return code;
  }
}

/** Returns an error when the peer must not be talked to, otherwise reports what was negotiated. */
function verifyPeer(socket: tls.TLSSocket, host: string, port: number, policy: TlsPolicy, report?: (details: TlsDetails) => void): Error | null {
  let details = describePeer(socket);
  if (!socket.authorized) {
    const fingerprint = details.fingerprint256;
    const pin = policy.findPin(host, port);
    const pinned = Boolean(fingerprint) && (pin?.fingerprint256 === fingerprint || policy.sessionTrust.has(`${host.toLowerCase()}:${port}:${fingerprint}`));
    if (!pinned) {
      const changed = pin ? ' It is not the certificate you trusted earlier for this server.' : '';
      return new CertificateError(`The identity of ${host} could not be verified. ${details.error}${changed}`, host, port, details);
    }
    details = describePeer(socket, true);
  }
  report?.(details);
  return null;
}

/** The connection layer handed to the IMAP library. */
export function imapTransport(policy: TlsPolicy, report: (details: TlsDetails) => void): ImapTransport {
  return {
    connect(options, onConnect) {
      if (!options.secure) return net.connect({ host: options.host, port: options.port }, onConnect);
      const socket = tls.connect({ host: options.host, port: options.port, ...secureOptions(options.host, policy) });
      socket.once('secureConnect', () => {
        const err = verifyPeer(socket, options.host, options.port, policy, report);
        if (err) socket.destroy(err);
        else onConnect();
      });
      return socket;
    },
    upgrade(plain, options, onSecure) {
      const socket = tls.connect({ socket: plain as net.Socket, ...secureOptions(options.host, policy) });
      socket.once('secureConnect', () => {
        const err = verifyPeer(socket, options.host, options.port, policy, report);
        if (err) socket.destroy(err);
        else onSecure();
      });
      return socket;
    },
  };
}

export interface OpenSocket {
  socket: net.Socket | tls.TLSSocket;
  tls: TlsDetails | null;
  /** Milliseconds for the TCP connection and for the TLS handshake. */
  connectMs: number;
  tlsMs: number;
}

/** Opens a socket for the SMTP client and the raw consoles: encrypted from the first byte, or plain. */
export function openSocket(host: string, port: number, security: ConnectionSecurity, policy: TlsPolicy, timeoutMs = 20000): Promise<OpenSocket> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    let connectMs = 0;
    let settled = false;
    const fail = (err: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      reject(err instanceof AppError ? err : new AppError(explainSocketError(err, host, port), 'CONNECT'));
    };
    const timer = setTimeout(() => fail(new AppError(`${host}:${port} did not answer within ${Math.round(timeoutMs / 1000)} seconds.`, 'TIMEOUT')), timeoutMs);
    const done = (details: TlsDetails | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.removeListener('error', fail);
      resolve({ socket, tls: details, connectMs, tlsMs: details ? Date.now() - started - connectMs : 0 });
    };
    let socket: net.Socket | tls.TLSSocket;
    if (security === 'tls') {
      const secure = tls.connect({ host, port, ...secureOptions(host, policy) });
      socket = secure;
      secure.once('connect', () => (connectMs = Date.now() - started));
      secure.once('secureConnect', () => {
        let details: TlsDetails | null = null;
        const err = verifyPeer(secure, host, port, policy, (d) => (details = d));
        if (err) fail(err);
        else done(details);
      });
    } else {
      socket = net.connect({ host, port }, () => {
        connectMs = Date.now() - started;
        done(null);
      });
    }
    socket.once('error', fail);
  });
}

/** STARTTLS: wraps a connected plain socket. */
export function upgradeSocket(plain: net.Socket, host: string, port: number, policy: TlsPolicy, timeoutMs = 20000): Promise<{ socket: tls.TLSSocket; tls: TlsDetails }> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const secure = tls.connect({ socket: plain, ...secureOptions(host, policy) });
    const fail = (err: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      secure.destroy();
      reject(err instanceof AppError ? err : new AppError(explainSocketError(err, host, port), 'CONNECT'));
    };
    const timer = setTimeout(() => fail(new AppError(`The TLS handshake with ${host} timed out.`, 'TIMEOUT')), timeoutMs);
    secure.once('error', fail);
    secure.once('secureConnect', () => {
      let details: TlsDetails | null = null;
      const err = verifyPeer(secure, host, port, policy, (d) => (details = d));
      if (err) return fail(err);
      settled = true;
      clearTimeout(timer);
      secure.removeListener('error', fail);
      resolve({ socket: secure, tls: details as unknown as TlsDetails });
    });
  });
}

export function explainSocketError(err: unknown, host: string, port: number): string {
  const e = err as NodeJS.ErrnoException;
  switch (e?.code) {
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return `The server name ${host} could not be found. Check the spelling and your network connection.`;
    case 'ECONNREFUSED':
      return `${host} refused the connection on port ${port}.`;
    case 'ETIMEDOUT':
    case 'CONNECT_TIMEOUT':
      return `${host}:${port} did not answer in time.`;
    case 'ECONNRESET':
    case 'EPIPE':
      return `The connection to ${host} was closed unexpectedly.`;
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
      return `${host} cannot be reached. Check your network connection.`;
    case 'ERR_SSL_WRONG_VERSION_NUMBER':
      return `${host}:${port} does not speak TLS on this port. Try the other connection security setting.`;
    case 'ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION':
    case 'ERR_SSL_UNSUPPORTED_PROTOCOL':
    case 'ERR_SSL_NO_PROTOCOLS_AVAILABLE':
      return `${host} only offers TLS versions that are older than the minimum set in the security settings.`;
    default:
      return e?.message || String(err);
  }
}
