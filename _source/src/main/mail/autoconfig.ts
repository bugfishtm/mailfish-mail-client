/*
 * Mailfish – finds the server settings for an e-mail address.
 *
 * Asked, in this order: the DNS of the mail domain (SRV records, RFC 6186), the configuration
 * file the domain itself publishes (autoconfig), the mail exchanger of the domain, and common
 * host names. All of that only talks to the user's own provider. The public provider database
 * of Thunderbird is asked only when the user ticks the box, because that tells a third party
 * which mail domain is being set up. The address itself is never sent anywhere.
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { promises as dns } from 'node:dns';
import https from 'node:https';
import net from 'node:net';
import type { ConnectionSecurity, DiscoveredConfig } from '../../shared/types';
import { parseXml, type XmlNode } from '../contacts/carddav';
import { baseDomain } from './mime';

type Endpoint = NonNullable<DiscoveredConfig['imap']>;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([promise.catch(() => null), new Promise<null>((resolve) => setTimeout(() => resolve(null), ms))]);
}

function httpsGet(url: string, timeoutMs = 6000): Promise<string | null> {
  return new Promise((resolve) => {
    const request = https.get(url, { timeout: timeoutMs, headers: { Accept: 'application/xml,text/xml', 'User-Agent': 'Mailfish' }, agent: false }, (response) => {
      if (response.statusCode !== 200) {
        response.resume();
        return resolve(null);
      }
      const chunks: Buffer[] = [];
      let size = 0;
      response.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > 512 * 1024) {
          request.destroy();
          resolve(null);
        } else chunks.push(chunk);
      });
      response.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      response.on('error', () => resolve(null));
    });
    request.on('timeout', () => request.destroy());
    request.on('error', () => resolve(null));
  });
}

/** True when something accepts connections on the port. */
export function portOpen(host: string, port: number, timeoutMs = 2500): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (ok: boolean): void => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

function childText(node: XmlNode | undefined, name: string): string {
  return (node?.children.find((c) => c.name === name)?.text ?? '').trim();
}

/** Reads a Thunderbird-style "config-v1.1.xml". */
export function parseAutoconfig(xml: string, email: string): { imap: Endpoint | null; smtp: Endpoint | null } {
  const root = parseXml(xml);
  const provider = root?.children.find((c) => c.name === 'emailProvider');
  const [local, domain] = [email.slice(0, email.lastIndexOf('@')), email.slice(email.lastIndexOf('@') + 1)];
  const fill = (text: string): string => text.replace(/%EMAILADDRESS%/gi, email).replace(/%EMAILLOCALPART%/gi, local).replace(/%EMAILDOMAIN%/gi, domain);
  const read = (tag: string, type: string): Endpoint | null => {
    for (const server of provider?.children.filter((c) => c.name === tag && (c.attrs.type ?? '').toLowerCase() === type) ?? []) {
      const host = fill(childText(server, 'hostname'));
      const port = Number(childText(server, 'port'));
      const socketType = childText(server, 'socketType').toUpperCase();
      const security: ConnectionSecurity | null = socketType === 'SSL' ? 'tls' : socketType === 'STARTTLS' ? 'starttls' : null;
      // Settings without encryption are not offered.
      if (!host || !Number.isInteger(port) || port <= 0 || port > 65535 || !security) continue;
      if (!/^[a-z0-9.-]+$/i.test(host)) continue;
      return { host: host.toLowerCase(), port, security, username: fill(childText(server, 'username')) || email };
    }
    return null;
  };
  return { imap: read('incomingServer', 'imap'), smtp: read('outgoingServer', 'smtp') };
}

async function fromSrv(domain: string, email: string): Promise<DiscoveredConfig | null> {
  const lookup = async (name: string): Promise<{ host: string; port: number } | null> => {
    const records = await withTimeout(dns.resolveSrv(`${name}.${domain}`), 4000);
    const usable = (records ?? []).filter((r) => r.name && r.name !== '.' && r.port > 0).sort((a, b) => a.priority - b.priority || b.weight - a.weight);
    return usable.length ? { host: usable[0].name.toLowerCase(), port: usable[0].port } : null;
  };
  const [imaps, imap, submissions, submission] = await Promise.all([lookup('_imaps._tcp'), lookup('_imap._tcp'), lookup('_submissions._tcp'), lookup('_submission._tcp')]);
  const incoming: Endpoint | null = imaps ? { ...imaps, security: 'tls', username: email } : imap ? { ...imap, security: 'starttls', username: email } : null;
  const outgoing: Endpoint | null = submissions ? { ...submissions, security: 'tls', username: email } : submission ? { ...submission, security: 'starttls', username: email } : null;
  if (!incoming && !outgoing) return null;
  return { source: 'srv', detail: `Published in the DNS of ${domain} (SRV records)`, imap: incoming, smtp: outgoing };
}

async function fromAutoconfig(domain: string, email: string): Promise<DiscoveredConfig | null> {
  for (const url of [`https://autoconfig.${domain}/mail/config-v1.1.xml`, `https://${domain}/.well-known/autoconfig/mail/config-v1.1.xml`]) {
    const xml = await httpsGet(url);
    if (!xml) continue;
    const { imap, smtp } = parseAutoconfig(xml, email);
    if (imap || smtp) return { source: 'autoconfig', detail: `Configuration published by ${domain}`, imap, smtp };
  }
  return null;
}

async function fromProviderDatabase(domain: string, email: string): Promise<DiscoveredConfig | null> {
  const xml = await httpsGet(`https://autoconfig.thunderbird.net/v1.1/${encodeURIComponent(domain)}`);
  if (!xml) return null;
  const { imap, smtp } = parseAutoconfig(xml, email);
  return imap || smtp ? { source: 'ispdb', detail: 'Thunderbird provider database', imap, smtp } : null;
}

async function probeHosts(hosts: string[], email: string): Promise<{ imap: Endpoint | null; smtp: Endpoint | null }> {
  let imap: Endpoint | null = null;
  let smtp: Endpoint | null = null;
  for (const host of hosts) {
    if (!imap) {
      if (await portOpen(host, 993)) imap = { host, port: 993, security: 'tls', username: email };
      else if (await portOpen(host, 143)) imap = { host, port: 143, security: 'starttls', username: email };
    }
    if (!smtp) {
      if (await portOpen(host, 465)) smtp = { host, port: 465, security: 'tls', username: email };
      else if (await portOpen(host, 587)) smtp = { host, port: 587, security: 'starttls', username: email };
    }
    if (imap && smtp) break;
  }
  return { imap, smtp };
}

export async function discoverConfig(email: string, useProviderDatabase: boolean): Promise<DiscoveredConfig[]> {
  const address = email.trim().toLowerCase();
  const at = address.lastIndexOf('@');
  if (at <= 0 || at === address.length - 1) return [];
  const domain = address.slice(at + 1);
  if (!/^[a-z0-9.-]+$/.test(domain)) return [];
  const results: DiscoveredConfig[] = [];
  const add = (config: DiscoveredConfig | null): void => {
    if (!config) return;
    const key = JSON.stringify([config.imap, config.smtp]);
    if (!results.some((r) => JSON.stringify([r.imap, r.smtp]) === key)) results.push(config);
  };

  const [srv, auto] = await Promise.all([fromSrv(domain, address), fromAutoconfig(domain, address)]);
  add(srv);
  add(auto);
  if (useProviderDatabase) add(await fromProviderDatabase(domain, address));

  // The mail exchanger often is the server that also offers IMAP and submission.
  const mx = (await withTimeout(dns.resolveMx(domain), 4000)) ?? [];
  const exchangers = mx
    .sort((a, b) => a.priority - b.priority)
    .map((r) => r.exchange.toLowerCase().replace(/\.$/, ''))
    .filter(Boolean)
    .slice(0, 2);
  if (!results.some((r) => r.imap && r.smtp)) {
    const mxDomain = exchangers[0] ? baseDomain(exchangers[0]) : '';
    if (mxDomain && mxDomain !== baseDomain(domain)) {
      add(await fromSrv(mxDomain, address).then((c) => (c ? { ...c, source: 'mx' as const, detail: `DNS of the mail provider ${mxDomain}` } : null)));
      if (useProviderDatabase) add(await fromProviderDatabase(mxDomain, address).then((c) => (c ? { ...c, source: 'mx' as const, detail: `Thunderbird provider database (${mxDomain})` } : null)));
    }
    if (exchangers.length) {
      const probed = await probeHosts(exchangers, address);
      if (probed.imap || probed.smtp) add({ source: 'mx', detail: `The mail server of ${domain} (${exchangers[0]})`, ...probed });
    }
  }
  if (!results.some((r) => r.imap && r.smtp)) {
    const guessed = await probeHosts([`imap.${domain}`, `mail.${domain}`, `smtp.${domain}`, domain], address);
    if (guessed.imap || guessed.smtp) add({ source: 'guess', detail: 'Common server names that answered', ...guessed });
  }
  return results;
}
