/*
 * Mailfish – the CardDAV client that synchronises address books with Nextcloud and other
 * servers (RFC 6352). Connections go through the same TLS guard as mail: the certificate is
 * verified (or pinned by the user) before the first byte – and so before the password – is sent.
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import http from 'node:http';
import type { DiscoveredBook } from '../../shared/types';
import { AppError } from '../util';
import { decodeEntities } from '../mail/mime';
import { openSocket, type TlsPolicy } from '../mail/tls';

const DAV = 'DAV:';
const CARD = 'urn:ietf:params:xml:ns:carddav';
const CS = 'http://calendarserver.org/ns/';

/* ---- a small XML reader: enough for WebDAV answers, and nothing that resolves entities or fetches anything ---- */

export interface XmlNode {
  /** Local name without prefix. */
  name: string;
  ns: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
}

export function parseXml(text: string): XmlNode | null {
  const root: XmlNode = { name: '#root', ns: '', attrs: {}, children: [], text: '' };
  const stack: { node: XmlNode; scopes: Record<string, string> }[] = [{ node: root, scopes: { xml: 'http://www.w3.org/XML/1998/namespace' } }];
  const pattern = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/([^\s>]+)\s*>|<([^\s/>]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const top = stack[stack.length - 1];
    if (match[1] !== undefined) top.node.text += match[1];
    else if (match[2] !== undefined) {
      if (stack.length > 1) stack.pop();
    } else if (match[3] !== undefined) {
      const attrs: Record<string, string> = {};
      const scopes = { ...top.scopes };
      for (const a of (match[4] ?? '').matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
        const value = decodeEntities(a[2] ?? a[3] ?? '');
        if (a[1] === 'xmlns') scopes[''] = value;
        else if (a[1].startsWith('xmlns:')) scopes[a[1].slice(6)] = value;
        else attrs[a[1]] = value;
      }
      const colon = match[3].indexOf(':');
      const prefix = colon < 0 ? '' : match[3].slice(0, colon);
      const node: XmlNode = { name: colon < 0 ? match[3] : match[3].slice(colon + 1), ns: scopes[prefix] ?? '', attrs, children: [], text: '' };
      top.node.children.push(node);
      if (!match[5]) {
        if (stack.length > 200) return null;
        stack.push({ node, scopes });
      }
    } else if (match[6] !== undefined) top.node.text += decodeEntities(match[6]);
  }
  return root.children[0] ?? null;
}

export function xmlFind(node: XmlNode | null | undefined, ns: string, name: string): XmlNode | undefined {
  return node?.children.find((c) => c.name === name && c.ns === ns);
}

export function xmlAll(node: XmlNode | null | undefined, ns: string, name: string): XmlNode[] {
  return node?.children.filter((c) => c.name === name && c.ns === ns) ?? [];
}

function xmlPath(node: XmlNode | undefined, ...path: [string, string][]): XmlNode | undefined {
  let current = node;
  for (const [ns, name] of path) current = xmlFind(current, ns, name);
  return current;
}

function escapeXml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/* ---- HTTP ---- */

export interface DavOptions {
  username: string;
  password: string;
  policy: TlsPolicy;
  trace?: (dir: 'c' | 's' | 'i', text: string) => void;
  /** Tests talk to a server on this machine without TLS. Never set in the program itself. */
  allowHttp?: boolean;
  timeoutMs?: number;
}

export interface DavResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
  /** The address that finally answered (after redirects). */
  url: string;
}

export interface DavItem {
  href: string;
  etag: string;
}

export interface DavChanges {
  /** Cards that are new or changed. */
  changed: DavItem[];
  /** Addresses of cards that are gone. */
  removed: string[];
  syncToken: string;
  ctag: string;
  /** False when the server answered with the complete list instead of the differences. */
  incremental: boolean;
}

export class DavClient {
  constructor(private readonly options: DavOptions) {}

  private log(dir: 'c' | 's' | 'i', text: string): void {
    this.options.trace?.(dir, text);
  }

  async request(method: string, url: string, headers: Record<string, string> = {}, body = '', redirects = 0, origin?: string): Promise<DavResponse> {
    const target = new URL(url);
    if (target.protocol !== 'https:' && !(this.options.allowHttp && target.protocol === 'http:')) throw new AppError('Address books are only synchronised over HTTPS.', 'NO_TLS');
    const secure = target.protocol === 'https:';
    const port = Number(target.port) || (secure ? 443 : 80);
    const host = target.hostname.replace(/^\[|\]$/g, '');
    // The password only ever goes to the server it was entered for.
    const sameOrigin = !origin || origin === target.origin;
    const opened = await openSocket(host, port, secure ? 'tls' : 'none', this.options.policy, this.options.timeoutMs ?? 20000);
    const payload = Buffer.from(body, 'utf8');
    const allHeaders: Record<string, string> = {
      Host: target.host,
      'User-Agent': 'Mailfish',
      Accept: '*/*',
      Connection: 'close',
      ...headers,
    };
    if (sameOrigin && this.options.username) allHeaders.Authorization = `Basic ${Buffer.from(`${this.options.username}:${this.options.password}`, 'utf8').toString('base64')}`;
    if (payload.length || ['PUT', 'POST', 'PROPFIND', 'REPORT'].includes(method)) allHeaders['Content-Length'] = String(payload.length);
    this.log('c', `${method} ${target.pathname}${target.search}${headers.Depth !== undefined ? ` (Depth ${headers.Depth})` : ''}`);
    const response = await new Promise<DavResponse>((resolve, reject) => {
      const request = http.request({ agent: false, createConnection: () => opened.socket, method, path: `${target.pathname}${target.search}`, headers: allHeaders, host, port, timeout: this.options.timeoutMs ?? 60000 }, (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > 64 * 1024 * 1024) request.destroy(new Error('The answer of the server is too large.'));
          else chunks.push(chunk);
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8'), url: target.toString() }));
        res.on('error', reject);
      });
      request.on('timeout', () => request.destroy(new AppError(`${host} did not answer in time.`, 'TIMEOUT')));
      request.on('error', (err) => reject(err instanceof AppError ? err : new AppError(`The connection to ${host} failed: ${err.message}`, 'CONNECT')));
      request.end(payload);
    }).finally(() => opened.socket.destroy());
    this.log('s', `${response.status} ${http.STATUS_CODES[response.status] ?? ''} (${response.body.length} characters)`);
    if ([301, 302, 303, 307, 308].includes(response.status) && response.headers.location && redirects < 5) {
      const next = new URL(response.headers.location, target);
      // A redirect may tidy up the path; it may not lower the protection.
      if (next.protocol !== target.protocol && next.protocol !== 'https:') throw new AppError('The server redirected to an unencrypted address.', 'NO_TLS');
      return this.request(response.status === 303 ? 'GET' : method, next.toString(), headers, response.status === 303 ? '' : body, redirects + 1, origin ?? target.origin);
    }
    return response;
  }

  private fail(response: DavResponse, what: string): never {
    if (response.status === 401) throw new AppError('The server did not accept the user name or password. With two-factor authentication enabled, Nextcloud needs an app password (Settings → Security → Devices & sessions).', 'AUTH');
    if (response.status === 403) throw new AppError(`${what}: the server does not allow it (403).`, 'FORBIDDEN');
    if (response.status === 404) throw new AppError(`${what}: nothing was found at this address (404).`, 'NOT_FOUND');
    throw new AppError(`${what}: the server answered ${response.status} ${http.STATUS_CODES[response.status] ?? ''}.`, 'DAV');
  }

  private async propfind(url: string, depth: '0' | '1', props: string): Promise<{ response: DavResponse; items: XmlNode[] }> {
    const body = `<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:" xmlns:card="${CARD}" xmlns:cs="${CS}"><d:prop>${props}</d:prop></d:propfind>`;
    const response = await this.request('PROPFIND', url, { Depth: depth, 'Content-Type': 'application/xml; charset=utf-8' }, body);
    if (response.status !== 207) return { response, items: [] };
    return { response, items: xmlAll(parseXml(response.body), DAV, 'response') };
  }

  /** The properties of a response that were found (status 200). */
  private static props(item: XmlNode): XmlNode | undefined {
    for (const stat of xmlAll(item, DAV, 'propstat')) {
      const status = xmlFind(stat, DAV, 'status')?.text ?? '';
      if (/\s2\d\d\s/.test(` ${status} `) || !status) return xmlFind(stat, DAV, 'prop');
    }
    return undefined;
  }

  private static href(item: XmlNode | undefined): string {
    return (xmlFind(item, DAV, 'href')?.text ?? '').trim();
  }

  /**
   * Finds the address books behind an address. Accepts the address of the server
   * ("https://cloud.example.org"), of its DAV root or of one address book.
   */
  async discover(startUrl: string): Promise<DiscoveredBook[]> {
    let start = startUrl.trim();
    if (!/^https?:\/\//i.test(start)) start = `https://${start}`;
    const base = new URL(start);
    const candidates = [base.toString()];
    if (base.pathname === '/' || base.pathname === '') candidates.push(new URL('/.well-known/carddav', base).toString(), new URL('/remote.php/dav/', base).toString());
    let lastError: AppError | null = null;
    for (const candidate of candidates) {
      try {
        const found = await this.discoverAt(candidate);
        if (found.length) return found;
      } catch (err) {
        if (err instanceof AppError && (err.code === 'AUTH' || err.code === 'CERTIFICATE' || err.code === 'NO_TLS')) throw err;
        lastError = err instanceof AppError ? err : new AppError(String(err));
      }
    }
    if (lastError) throw lastError;
    throw new AppError('No address books were found at this address.', 'NOT_FOUND');
  }

  private async discoverAt(url: string): Promise<DiscoveredBook[]> {
    const props = '<d:resourcetype/><d:displayname/><d:current-user-principal/><card:addressbook-home-set/><card:addressbook-description/><d:current-user-privilege-set/>';
    const { response, items } = await this.propfind(url, '0', props);
    if (response.status === 401 || response.status === 403) this.fail(response, 'Looking for address books');
    if (!items.length) return [];
    const here = response.url;
    const prop = DavClient.props(items[0]);
    if (xmlPath(prop, [DAV, 'resourcetype'], [CARD, 'addressbook'])) return [this.describeBook(items[0], here)].filter((b): b is DiscoveredBook => Boolean(b));
    let home = DavClient.href(xmlFind(prop, CARD, 'addressbook-home-set'));
    if (!home) {
      const principal = DavClient.href(xmlFind(prop, DAV, 'current-user-principal'));
      if (!principal) return [];
      const second = await this.propfind(new URL(principal, here).toString(), '0', '<card:addressbook-home-set/>');
      home = DavClient.href(xmlFind(second.items[0] ? DavClient.props(second.items[0]) : undefined, CARD, 'addressbook-home-set'));
      if (!home) return [];
    }
    const homeUrl = new URL(home, here).toString();
    const list = await this.propfind(homeUrl, '1', props);
    if (list.response.status !== 207) this.fail(list.response, 'Listing the address books');
    return list.items.map((item) => this.describeBook(item, list.response.url)).filter((b): b is DiscoveredBook => Boolean(b));
  }

  private describeBook(item: XmlNode, baseUrl: string): DiscoveredBook | null {
    const prop = DavClient.props(item);
    if (!xmlPath(prop, [DAV, 'resourcetype'], [CARD, 'addressbook'])) return null;
    const href = DavClient.href(item);
    if (!href) return null;
    const url = new URL(href, baseUrl).toString();
    const privileges = xmlFind(prop, DAV, 'current-user-privilege-set');
    const granted = new Set(xmlAll(privileges, DAV, 'privilege').flatMap((p) => p.children.map((c) => c.name)));
    const readOnly = Boolean(privileges) && !['write', 'write-content', 'all', 'bind'].some((p) => granted.has(p));
    const name = (xmlFind(prop, DAV, 'displayname')?.text ?? '').trim() || decodeURIComponent(url.replace(/\/$/, '').split('/').pop() ?? 'Address book');
    return { url, name, readOnly, description: (xmlFind(prop, CARD, 'addressbook-description')?.text ?? '').trim() };
  }

  /** What changed in an address book since `syncToken` (everything when the token is empty or no longer valid). */
  async changes(collectionUrl: string, syncToken: string): Promise<DavChanges> {
    const info = await this.propfind(collectionUrl, '0', '<d:sync-token/><cs:getctag/>');
    if (info.response.status !== 207) this.fail(info.response, 'Reading the address book');
    const prop = info.items[0] ? DavClient.props(info.items[0]) : undefined;
    const ctag = (xmlFind(prop, CS, 'getctag')?.text ?? '').trim();
    const serverToken = (xmlFind(prop, DAV, 'sync-token')?.text ?? '').trim();
    const base = info.response.url;

    if (serverToken) {
      const report = async (token: string): Promise<DavResponse> =>
        this.request('REPORT', base, { Depth: '1', 'Content-Type': 'application/xml; charset=utf-8' }, `<?xml version="1.0" encoding="utf-8"?><d:sync-collection xmlns:d="DAV:"><d:sync-token>${escapeXml(token)}</d:sync-token><d:sync-level>1</d:sync-level><d:prop><d:getetag/></d:prop></d:sync-collection>`);
      let incremental = Boolean(syncToken);
      let response = await report(syncToken);
      if (response.status !== 207 && syncToken) {
        // The server forgot our token: start over.
        incremental = false;
        response = await report('');
      }
      if (response.status === 207) {
        const root = parseXml(response.body);
        const changed: DavItem[] = [];
        const removed: string[] = [];
        for (const item of xmlAll(root, DAV, 'response')) {
          const href = DavClient.href(item);
          if (!href) continue;
          const absolute = new URL(href, base).toString();
          if (absolute.replace(/\/$/, '') === base.replace(/\/$/, '')) continue;
          const status = xmlFind(item, DAV, 'status')?.text ?? '';
          const etag = (xmlFind(DavClient.props(item), DAV, 'getetag')?.text ?? '').trim();
          if (/\s404\s/.test(` ${status} `) || (!etag && !DavClient.props(item))) removed.push(absolute);
          else if (!absolute.endsWith('/')) changed.push({ href: absolute, etag });
        }
        return { changed, removed, syncToken: (xmlFind(root, DAV, 'sync-token')?.text ?? serverToken).trim(), ctag, incremental };
      }
    }

    // No sync-collection: list every card with its ETag and let the caller compare.
    const list = await this.propfind(base, '1', '<d:getetag/><d:resourcetype/>');
    if (list.response.status !== 207) this.fail(list.response, 'Listing the contacts');
    const changed: DavItem[] = [];
    for (const item of list.items) {
      const href = DavClient.href(item);
      const prop2 = DavClient.props(item);
      if (!href || xmlPath(prop2, [DAV, 'resourcetype'], [DAV, 'collection'])) continue;
      const absolute = new URL(href, list.response.url).toString();
      if (absolute.endsWith('/')) continue;
      changed.push({ href: absolute, etag: (xmlFind(prop2, DAV, 'getetag')?.text ?? '').trim() });
    }
    return { changed, removed: [], syncToken: '', ctag, incremental: false };
  }

  /** Downloads cards, fifty per request. */
  async fetchCards(collectionUrl: string, hrefs: string[]): Promise<{ href: string; etag: string; data: string }[]> {
    const out: { href: string; etag: string; data: string }[] = [];
    for (let i = 0; i < hrefs.length; i += 50) {
      const part = hrefs.slice(i, i + 50);
      const body = `<?xml version="1.0" encoding="utf-8"?><card:addressbook-multiget xmlns:d="DAV:" xmlns:card="${CARD}"><d:prop><d:getetag/><card:address-data/></d:prop>${part.map((href) => `<d:href>${escapeXml(new URL(href).pathname)}</d:href>`).join('')}</card:addressbook-multiget>`;
      const response = await this.request('REPORT', collectionUrl, { Depth: '1', 'Content-Type': 'application/xml; charset=utf-8' }, body);
      if (response.status !== 207) this.fail(response, 'Downloading contacts');
      for (const item of xmlAll(parseXml(response.body), DAV, 'response')) {
        const href = DavClient.href(item);
        const prop = DavClient.props(item);
        const data = xmlFind(prop, CARD, 'address-data')?.text ?? '';
        if (!href || !data.trim()) continue;
        out.push({ href: new URL(href, response.url).toString(), etag: (xmlFind(prop, DAV, 'getetag')?.text ?? '').trim(), data });
      }
    }
    return out;
  }

  /**
   * Uploads a card. `etag` null creates it (and fails when the name is taken), otherwise the
   * card is only replaced when it still is the version Mailfish knows. Returns the new ETag
   * ('' when the server does not tell) or 'conflict'.
   */
  async put(url: string, vcard: string, etag: string | null): Promise<{ etag: string } | 'conflict'> {
    const headers: Record<string, string> = { 'Content-Type': 'text/vcard; charset=utf-8' };
    if (etag === null) headers['If-None-Match'] = '*';
    else if (etag) headers['If-Match'] = etag;
    const response = await this.request('PUT', url, headers, vcard);
    if (response.status === 412) return 'conflict';
    if (response.status < 200 || response.status >= 300) this.fail(response, 'Saving the contact on the server');
    return { etag: String(response.headers.etag ?? '').trim() };
  }

  async delete(url: string, etag: string): Promise<'ok' | 'conflict'> {
    const response = await this.request('DELETE', url, etag ? { 'If-Match': etag } : {});
    if (response.status === 412) return 'conflict';
    if (response.status === 404) return 'ok';
    if (response.status < 200 || response.status >= 300) this.fail(response, 'Deleting the contact on the server');
    return 'ok';
  }
}
