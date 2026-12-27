/*
 * Mailfish – the sandbox messages are shown in.
 *
 * A message is never inserted into the user interface. Its sanitised HTML is handed out under
 * its own address, mailfish-view://<random token>/, and the interface shows that address in an
 * <iframe sandbox>. For the browser engine this is a foreign website with an opaque origin: it
 * runs in its own process, cannot run scripts, cannot reach the interface or the vault, cannot
 * submit forms, open windows or navigate. The policy sent with every document forbids all network
 * access; the only things it may load are pictures from its own token address.
 *
 * Remote pictures are never fetched by the frame. When the user allows them, the main process
 * fetches them here: no cookies, no referrer, no browser fingerprint, pictures only, and never
 * from an address inside the local network.
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { randomBytes } from 'node:crypto';
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { escapeHtml, SHOWN_IMAGE_TYPES as IMAGE_TYPES } from './mime';

export const VIEW_SCHEME = 'mailfish-view';

// With the names some programs use instead of the registered ones ("image/jpg"); what is served is decided by the bytes in any case.
const MAX_IMAGE_BYTES = 12 * 1024 * 1024;

/** The policy of every document in the sandbox: nothing but its own pictures and inline styles. */
export const VIEW_CSP = [
  "default-src 'none'",
  `img-src ${VIEW_SCHEME}: data:`,
  "style-src 'unsafe-inline'",
  "font-src 'none'",
  "script-src 'none'",
  "object-src 'none'",
  "frame-src 'none'",
  "connect-src 'none'",
  "media-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  'sandbox',
].join('; ');

export interface ViewTheme {
  dark: boolean;
  bg: string;
  text: string;
  muted: string;
  accent: string;
  border: string;
}

export interface ViewResource {
  mimeType: string;
  content: Buffer;
  filename?: string;
}

interface View {
  token: string;
  html: string;
  /** Inline pictures of the message, by index. */
  inline: ViewResource[];
  /** Attachments that can be previewed, by attachment id. */
  attachments: Map<number, ViewResource>;
  /** Remote pictures the user allowed, by index. */
  remote: string[];
  fetched: Map<number, Promise<ViewResource | null>>;
  theme: ViewTheme;
}

const color = (value: string, fallback: string): string => (/^#[0-9a-f]{3,8}$/i.test(value) ? value : fallback);

export function documentCss(theme: ViewTheme, options: { plain: boolean; darkReader: boolean; textSize: number; monospace?: boolean }): string {
  const bg = color(theme.bg, '#ffffff');
  const text = color(theme.text, '#1b1f27');
  const muted = color(theme.muted, '#6b7280');
  const accent = color(theme.accent, '#0d9488');
  const border = color(theme.border, '#d5d9e0');
  const size = Math.min(28, Math.max(9, Math.round(options.textSize) || 14));
  const invert = options.darkReader && theme.dark && !options.plain;
  const paper = options.plain ? bg : '#ffffff';
  const ink = options.plain ? text : '#1b1f27';
  return `
html{background:${paper};color:${ink};color-scheme:${options.plain && theme.dark ? 'dark' : 'light'};${invert ? 'filter:invert(1) hue-rotate(180deg);' : ''}}
body{margin:0;padding:18px 22px 28px;font:${size}px/1.55 "Segoe UI Variable Text","Segoe UI",system-ui,-apple-system,Roboto,"Helvetica Neue",Arial,sans-serif;overflow-wrap:anywhere;word-break:normal;}
${invert ? 'img,.mf-blocked{filter:invert(1) hue-rotate(180deg);}' : ''}
img{max-width:100%;height:auto;}
table{max-width:100%;}
a{color:${options.plain ? accent : '#0b6bcb'};}
pre{white-space:pre-wrap;}
blockquote{margin:8px 0 8px 2px;padding:2px 0 2px 12px;border-left:3px solid ${options.plain ? border : '#c5cbd6'};color:${options.plain ? muted : '#4b5563'};}
.mf-plain{white-space:pre-wrap;${options.monospace ? `font-family:"Cascadia Mono","Cascadia Code",Consolas,"SF Mono",Menlo,monospace;font-size:${Math.max(9, size - 1)}px;line-height:1.5;` : ''}}
.mf-plain blockquote{margin:0;white-space:pre-wrap;}
.mf-source{white-space:pre-wrap;word-break:break-all;font-family:"Cascadia Mono","Cascadia Code",Consolas,monospace;font-size:${Math.max(9, size - 2)}px;line-height:1.45;}
.mf-quote{margin:10px 0;}
.mf-quote>summary{display:inline-block;list-style:none;cursor:pointer;user-select:none;padding:1px 10px;border-radius:999px;font-size:12px;border:1px solid ${options.plain ? border : '#c5cbd6'};color:${options.plain ? muted : '#4b5563'};}
.mf-quote>summary::-webkit-details-marker{display:none;}
.mf-quote[open]>summary{margin-bottom:8px;}
.mf-blocked{display:inline-block;box-sizing:border-box;max-width:100%;min-width:24px;min-height:20px;padding:4px 8px;margin:1px;border:1px dashed ${options.plain ? border : '#b8bfcc'};border-radius:6px;font:12px/1.4 "Segoe UI",system-ui,sans-serif;color:${options.plain ? muted : '#6b7280'};vertical-align:middle;overflow:hidden;text-overflow:ellipsis;}
.mf-preview{display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:12px;box-sizing:border-box;}
.mf-preview img{max-width:100%;max-height:calc(100vh - 24px);object-fit:contain;}
::-webkit-scrollbar{width:12px;height:12px;}
::-webkit-scrollbar-thumb{background:${options.plain ? border : '#c1c7d2'};border-radius:8px;border:3px solid ${paper};}
::-webkit-scrollbar-corner{background:transparent;}
@media print{html{filter:none!important;background:#fff!important;color:#000!important;}body{padding:0;}.mf-quote>summary{display:none;}}
`;
}

/* ---- the network guard of the picture proxy ---- */

/** The eight groups of an IPv6 address, or null when it cannot be read exactly. */
function ipv6Groups(address: string): number[] | null {
  let text = address;
  // A dotted IPv4 address at the end stands for the last two groups.
  const dotted = /^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text);
  if (dotted) {
    const bytes = dotted.slice(2).map(Number);
    if (bytes.some((byte) => byte > 255)) return null;
    text = `${dotted[1]}${((bytes[0] << 8) | bytes[1]).toString(16)}:${((bytes[2] << 8) | bytes[3]).toString(16)}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...head, ...new Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...tail].map((group) => (/^[0-9a-f]{1,4}$/.test(group) ? Number.parseInt(group, 16) : Number.NaN));
  return groups.length === 8 && groups.every((group) => Number.isInteger(group)) ? groups : null;
}

export function isPrivateAddress(address: string): boolean {
  const family = net.isIP(address);
  if (family === 4) {
    const [a, b, c] = address.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0 && (c === 0 || c === 2)) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  if (family === 6) {
    const g = ipv6Groups(address.toLowerCase());
    // What cannot be read exactly (an address with a zone, for example) is never treated as public.
    if (!g) return true;
    const carried = (high: number, low: number) => isPrivateAddress(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
    const zero = (from: number, to: number) => g.slice(from, to).every((group) => group === 0);
    // An IPv4 address that travels inside an IPv6 one is judged as what it is: "::ffff:127.0.0.1" is this computer.
    if (zero(0, 5) && g[5] === 0xffff) return carried(g[6], g[7]);
    // The same for the translation prefix of IPv6-only networks (NAT64, RFC 6052) and for 6to4.
    if (g[0] === 0x64 && g[1] === 0xff9b && zero(2, 6)) return carried(g[6], g[7]);
    if (g[0] === 0x2002) return carried(g[1], g[2]);
    // Tunnels that hide an IPv4 address (Teredo) and the documentation range lead nowhere worth fetching from.
    if (g[0] === 0x2001 && (g[1] === 0 || g[1] === 0x0db8)) return true;
    // Only 2000::/3 is handed out for the public internet. That also settles every spelling of "::1",
    // the private (fc00::/7), link-local (fe80::/10) and multicast (ff00::/8) ranges.
    return (g[0] & 0xe000) !== 0x2000;
  }
  return true;
}

function sniffImage(data: Buffer): string | null {
  if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  if (data.length >= 6 && (data.subarray(0, 6).toString('latin1') === 'GIF87a' || data.subarray(0, 6).toString('latin1') === 'GIF89a')) return 'image/gif';
  if (data.length >= 12 && data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  if (data.length >= 2 && data[0] === 0x42 && data[1] === 0x4d) return 'image/bmp';
  if (data.length >= 12 && data.subarray(4, 12).toString('latin1') === 'ftypavif') return 'image/avif';
  if (data.length >= 4 && data[0] === 0 && data[1] === 0 && data[2] === 1 && data[3] === 0) return 'image/x-icon';
  return null;
}

export interface FetchImageOptions {
  /** Tests fetch from a server on this machine. Never set in the released program. */
  allowPrivate?: boolean;
  timeoutMs?: number;
}

/** Fetches one remote picture for the sandbox. Anything that is not a picture is discarded. */
export function fetchRemoteImage(url: string, options: FetchImageOptions = {}, redirects = 0): Promise<ViewResource | null> {
  return new Promise((resolve) => {
    let target: URL;
    try {
      target = new URL(url);
    } catch {
      return resolve(null);
    }
    if (target.protocol !== 'https:' && target.protocol !== 'http:') return resolve(null);
    const host = target.hostname.replace(/^\[|\]$/g, '');
    if (!options.allowPrivate && net.isIP(host) && isPrivateAddress(host)) return resolve(null);
    if (!options.allowPrivate && /^(localhost|.*\.localhost|.*\.local|.*\.internal|.*\.lan)$/i.test(host)) return resolve(null);
    const lookup: net.LookupFunction = (hostname, lookupOptions, callback) => {
      dns.lookup(hostname, lookupOptions, (err, address, family) => {
        if (!err && !options.allowPrivate) {
          const all = Array.isArray(address) ? address.map((a) => a.address) : [address];
          if (all.some(isPrivateAddress)) return callback(new Error('Address inside the local network'), address as never, family as never);
        }
        callback(err, address as never, family as never);
      });
    };
    const client = target.protocol === 'https:' ? https : http;
    const request = client.request(
      target,
      {
        method: 'GET',
        lookup,
        agent: false,
        timeout: options.timeoutMs ?? 12000,
        // The same few headers for everyone: nothing that tells one Mailfish user from another, no cookies, no referrer.
        headers: { Accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif,image/*;q=0.8', 'User-Agent': 'Mozilla/5.0', 'Accept-Encoding': 'identity' },
      },
      (response) => {
        const status = response.statusCode ?? 0;
        if (status >= 300 && status < 400 && response.headers.location && redirects < 4) {
          response.resume();
          let next: string;
          try {
            next = new URL(response.headers.location, target).toString();
          } catch {
            return resolve(null);
          }
          return resolve(fetchRemoteImage(next, options, redirects + 1));
        }
        if (status !== 200) {
          response.resume();
          return resolve(null);
        }
        const declared = String(response.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
        if (declared && !declared.startsWith('image/') && declared !== 'application/octet-stream' && declared !== 'binary/octet-stream') {
          response.resume();
          return resolve(null);
        }
        const chunks: Buffer[] = [];
        let size = 0;
        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_IMAGE_BYTES) {
            request.destroy();
            resolve(null);
          } else chunks.push(chunk);
        });
        response.on('end', () => {
          const content = Buffer.concat(chunks);
          // The bytes decide what it is, not what the server claims.
          const mimeType = sniffImage(content);
          resolve(mimeType ? { mimeType, content } : null);
        });
        response.on('error', () => resolve(null));
      },
    );
    request.on('timeout', () => request.destroy());
    request.on('error', () => resolve(null));
    request.end();
  });
}

/* ---- the registry of open views ---- */

export interface DraftResource extends ViewResource {
  /** Came from a received message: it is sent along but not shown inside the editor. */
  foreign: boolean;
}

export class Viewer {
  private readonly views = new Map<string, View>();
  private draftResource: ((draftId: string, attachmentId: string) => DraftResource | null) | null = null;
  private contactPhoto: ((contactId: string) => Promise<ViewResource | null>) | null = null;

  constructor(private readonly fetchOptions: FetchImageOptions = {}) {}

  setDraftResources(provider: (draftId: string, attachmentId: string) => DraftResource | null): void {
    this.draftResource = provider;
  }

  setContactPhotos(provider: (contactId: string) => Promise<ViewResource | null>): void {
    this.contactPhoto = provider;
  }

  /** Registers a document and returns its token. `body` must already be sanitised. */
  create(input: { body: string; css: string; theme: ViewTheme; plain: boolean; darkReader: boolean; textSize: number; monospace?: boolean; inline: ViewResource[]; attachments: Map<number, ViewResource>; remote: string[]; token?: string }): string {
    const token = input.token ?? Viewer.newToken();
    const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><style>${documentCss(input.theme, input)}</style>${input.css ? `<style>${input.css}</style>` : ''}</head><body>${input.body}</body></html>`;
    this.views.set(token, { token, html, inline: input.inline, attachments: input.attachments, remote: input.remote, fetched: new Map(), theme: input.theme });
    // Views that were never closed (a crashed window) do not pile up for ever.
    if (this.views.size > 60) {
      const oldest = this.views.keys().next().value;
      if (oldest !== undefined && oldest !== token) this.views.delete(oldest);
    }
    return token;
  }

  /** A fresh, unguessable address for a document that is still being prepared. */
  static newToken(): string {
    return randomBytes(16).toString('hex');
  }

  static pathFor(kind: 'cid' | 'img' | 'att' | 'preview', token: string, index: number): string {
    return `${VIEW_SCHEME}://${token}/${kind}/${index}`;
  }

  urlOf(token: string): string {
    return `${VIEW_SCHEME}://${token}/`;
  }

  has(token: string): boolean {
    return this.views.has(token);
  }

  close(token: string): void {
    this.views.delete(token);
  }

  clear(): void {
    this.views.clear();
  }

  private static respond(status: number, body: BodyInit | null, type?: string): Response {
    const headers: Record<string, string> = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': VIEW_CSP, 'Cross-Origin-Resource-Policy': 'cross-origin' };
    if (type) headers['Content-Type'] = type;
    return new Response(body, { status, headers });
  }

  private static image(resource: ViewResource | null): Response {
    if (!resource) return Viewer.respond(404, null);
    const type = IMAGE_TYPES.has(resource.mimeType) ? sniffImage(resource.content) : null;
    if (!type) return Viewer.respond(415, null);
    return Viewer.respond(200, new Uint8Array(resource.content), type);
  }

  /** Answers a request for mailfish-view://… */
  async handle(request: { url: string; method: string }): Promise<Response> {
    if (request.method !== 'GET') return Viewer.respond(405, null);
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return Viewer.respond(400, null);
    }
    const host = url.hostname;
    const parts = url.pathname.split('/').filter(Boolean);

    if (host === 'contact') {
      const photo = this.contactPhoto && parts.length === 1 ? await this.contactPhoto(decodeURIComponent(parts[0])) : null;
      return Viewer.image(photo);
    }
    if (host === 'draft') {
      const resource = this.draftResource && parts.length === 2 ? this.draftResource(decodeURIComponent(parts[0]), decodeURIComponent(parts[1])) : null;
      return Viewer.image(resource && !resource.foreign ? resource : null);
    }

    const view = this.views.get(host);
    if (!view) return Viewer.respond(404, null);
    if (parts.length === 0) return Viewer.respond(200, view.html, 'text/html; charset=utf-8');
    const index = Number(parts[1]);
    if (parts.length !== 2 || !Number.isInteger(index) || index < 0) return Viewer.respond(404, null);
    switch (parts[0]) {
      case 'cid':
        return Viewer.image(view.inline[index] ?? null);
      case 'att':
        return Viewer.image(view.attachments.get(index) ?? null);
      case 'img': {
        const target = view.remote[index];
        if (!target) return Viewer.respond(404, null);
        let pending = view.fetched.get(index);
        if (!pending) {
          pending = fetchRemoteImage(target, this.fetchOptions);
          view.fetched.set(index, pending);
        }
        return Viewer.image(await pending);
      }
      case 'preview': {
        const attachment = view.attachments.get(index);
        if (!attachment) return Viewer.respond(404, null);
        const css = documentCss(view.theme, { plain: true, darkReader: false, textSize: 13 });
        let body: string;
        if (IMAGE_TYPES.has(attachment.mimeType)) body = `<div class="mf-preview"><img src="${Viewer.pathFor('att', view.token, index)}" alt=""></div>`;
        else if (attachment.mimeType.startsWith('text/') || attachment.mimeType === 'application/json' || attachment.mimeType === 'message/rfc822') {
          const text = attachment.content.subarray(0, 400_000).toString('utf8');
          body = `<div class="mf-source">${escapeHtml(text)}${attachment.content.length > 400_000 ? '\n\n… (shortened)' : ''}</div>`;
        } else return Viewer.respond(415, null);
        return Viewer.respond(200, `<!doctype html><html><head><meta charset="utf-8"><style>${css}</style></head><body>${body}</body></html>`, 'text/html; charset=utf-8');
      }
      default:
        return Viewer.respond(404, null);
    }
  }
}

export function canPreview(mimeType: string): boolean {
  return IMAGE_TYPES.has(mimeType) || mimeType.startsWith('text/') || mimeType === 'application/json' || mimeType === 'message/rfc822';
}
