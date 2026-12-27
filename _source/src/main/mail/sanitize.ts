/*
 * Mailfish – the HTML sanitiser.
 *
 * E-mail HTML is written by strangers. Before any of it is shown it is parsed here, in the main
 * process, and written out again from scratch: only elements and attributes on the lists below
 * survive, everything else is dropped. The result contains no script, no form, no frame, no
 * plug-in content, no event handler and no address that could be loaded without Mailfish knowing.
 *
 * This is the first of three independent layers. The second is the sandboxed frame the result is
 * shown in (no scripts, own origin, own process), the third the content security policy sent
 * with it (no network at all). Each one alone stops code from running.
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { parse, parseFragment, type DefaultTreeAdapterMap } from 'parse5';
import type { LinkInfo } from '../../shared/types';
import { baseDomain, escapeHtml } from './mime';

type Node = DefaultTreeAdapterMap['node'];
type Element = DefaultTreeAdapterMap['element'];
type ParentNode = DefaultTreeAdapterMap['parentNode'];

const HTML_NS = 'http://www.w3.org/1999/xhtml';

/** Elements that are written out again. */
const ALLOWED = new Set([
  'a', 'abbr', 'address', 'article', 'aside', 'b', 'bdi', 'bdo', 'big', 'blockquote', 'br', 'caption', 'center', 'cite', 'code', 'col', 'colgroup', 'dd', 'del', 'details', 'dfn', 'div', 'dl', 'dt', 'em',
  'figcaption', 'figure', 'font', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'i', 'img', 'ins', 'kbd', 'li', 'main', 'mark', 'nav', 'ol', 'p', 'pre', 'q', 'rp', 'rt', 'ruby', 's', 'samp',
  'section', 'small', 'span', 'strike', 'strong', 'sub', 'summary', 'sup', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'tt', 'u', 'ul', 'var', 'wbr',
]);

const VOID = new Set(['br', 'hr', 'img', 'wbr', 'col']);

/** Elements that disappear together with everything inside them. */
const DROPPED = new Set([
  'script', 'style', 'head', 'title', 'iframe', 'frame', 'frameset', 'noframes', 'object', 'embed', 'applet', 'svg', 'math', 'template', 'noscript', 'audio', 'video', 'canvas', 'input', 'button', 'select',
  'textarea', 'option', 'optgroup', 'datalist', 'link', 'meta', 'base', 'source', 'track', 'param', 'area', 'map', 'dialog', 'slot', 'portal', 'xml', 'bgsound', 'keygen', 'menuitem', 'output', 'progress', 'meter',
]);

const GLOBAL_ATTRIBUTES = new Set(['class', 'id', 'title', 'dir', 'lang', 'align', 'valign', 'bgcolor', 'color', 'width', 'height', 'border', 'cellpadding', 'cellspacing', 'colspan', 'rowspan', 'face', 'size', 'nowrap', 'hspace', 'vspace', 'start', 'type', 'span', 'summary', 'role', 'style']);

/** What an inline style may set when the HTML ends up inside the editor of the application itself. */
const COMPOSE_STYLE_PROPERTIES = /^(color|background-color|font(-family|-size|-style|-weight|-variant)?|text-(align|decoration|decoration-line|indent|transform)|line-height|letter-spacing|white-space|vertical-align|margin(-top|-right|-bottom|-left)?|padding(-top|-right|-bottom|-left)?|border(-top|-right|-bottom|-left)?(-color|-style|-width)?|border-collapse|border-spacing|border-radius|width|max-width|min-width|height|list-style(-type)?|display)$/;

const TRACKER_PATTERNS = [
  /list-manage\.com\/track\/open/i,
  /sendgrid\.net\/wf\/open/i,
  /mandrillapp\.com\/track\/open/i,
  /mailgun\.[a-z]+\/o\//i,
  /\.hubspot(email)?\.net\//i,
  /\/e3t\/[A-Za-z]+\//,
  /awstrack\.me\/I0\//i,
  /sparkpost(mail)?\.com\/q\//i,
  /mailtrack\.io\//i,
  /google-analytics\.com\//i,
  /doubleclick\.net\//i,
  /\/(open|track(ing)?|pixel|beacon|wf\/open|trk|o)\.(gif|png|aspx|php)(\?|$)/i,
  /\/(emailopen|email-open|open-tracking|track\/open)\b/i,
  /[?&](utm_[a-z]+|mc_eid|trk|tracking_?id)=/i,
];

export interface SanitizeOptions {
  /** Maps a Content-ID to the address of the inline picture, or null when there is none. */
  cidUrl: (cid: string) => string | null;
  /** Called for every remote picture that may be shown; returns the address it is served from, or null to leave it blocked. */
  remoteImage: (url: string) => string | null;
  blockTrackers: boolean;
  collapseQuotes: boolean;
  /** Stricter rules for HTML that is placed in the message editor: no style sheets, no classes, safe inline styles only, pictures keep their address. */
  compose?: boolean;
}

export interface SanitizeResult {
  html: string;
  css: string;
  links: LinkInfo[];
  remoteImages: number;
  trackersBlocked: number;
  removed: { scripts: number; forms: number; embeds: number; styles: number };
  /** Plain text of the document, for previews and the learning filter. */
  text: string;
}

/** Nesting deeper than this is not followed: no real message has it (browsers stop at 512 levels), and it would exhaust the stack. */
const MAX_DEPTH = 256;

function attr(el: Element, name: string): string | undefined {
  return el.attrs.find((a) => a.name === name && !a.namespace)?.value;
}

function textOf(node: Node, limit = 400): string {
  let out = '';
  const walk = (n: Node, depth = 0): void => {
    if (out.length >= limit || depth > MAX_DEPTH) return;
    if (n.nodeName === '#text') out += (n as DefaultTreeAdapterMap['textNode']).value;
    else if ('childNodes' in n) for (const child of (n as ParentNode).childNodes) walk(child, depth + 1);
  };
  walk(node);
  return out.replace(/\s+/g, ' ').trim().slice(0, limit);
}

/** A web or mail address that may be followed, in normal form – or null. */
export function safeLink(raw: string): string | null {
  // White space around an address is not part of it (a trailing blank must not become "%20"); inside it, it is encoded.
  const value = raw.replace(/^[\u0000-\u0020\u007f]+|[\u0000-\u0020\u007f]+$/g, '').replace(/[\u0000-\u0020\u007f]+/g, (m) => (m.includes(' ') ? '%20' : ''));
  if (!value) return null;
  if (/^mailto:/i.test(value)) return value.length < 2000 ? value : null;
  let candidate = value;
  if (candidate.startsWith('//')) candidate = `https:${candidate}`;
  if (!/^https?:\/\//i.test(candidate)) return null;
  try {
    const url = new URL(candidate);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (!url.hostname) return null;
    // Credentials in a link ("https://bank.com@evil.example") exist to deceive; they are removed.
    url.username = '';
    url.password = '';
    return url.toString();
  } catch {
    return null;
  }
}

function hostOfText(text: string): string | null {
  const t = text.trim().toLowerCase();
  if (!/^(https?:\/\/)?(www\.)?([a-z0-9-]+\.)+[a-z]{2,}(:\d+)?([/?#]\S*)?$/.test(t)) return null;
  try {
    return new URL(/^https?:\/\//.test(t) ? t : `https://${t}`).hostname;
  } catch {
    return null;
  }
}

/** The visible text of a link names one website while the link leads to another. */
export function isLinkMismatch(text: string, url: string): boolean {
  const shown = hostOfText(text);
  if (!shown) return false;
  try {
    const real = new URL(url);
    if (real.protocol === 'mailto:') return true;
    return baseDomain(shown) !== baseDomain(real.hostname);
  } catch {
    return false;
  }
}

export function looksLikeTracker(url: string, width: string | undefined, height: string | undefined, style: string): boolean {
  const tiny = (value: string | undefined): boolean => value !== undefined && /^\s*[0-2](px)?\s*$/i.test(value);
  if (tiny(width) || tiny(height)) return true;
  const css = style.toLowerCase().replace(/\s+/g, '');
  if (/display:none|visibility:hidden|opacity:0(\.0+)?(;|$)|(^|;)(max-)?(width|height):[0-2](px)?(;|!|$)/.test(css)) return true;
  return TRACKER_PATTERNS.some((pattern) => pattern.test(url));
}

/**
 * Makes a style sheet or a style attribute harmless: nothing is imported, no font or other
 * file is referenced, and every address goes through `mapUrl`.
 */
export function sanitizeCss(css: string, mapUrl: (url: string) => string | null, attribute = false): string {
  let out = css
    .replace(/\/\*[\s\S]*?(\*\/|$)/g, '')
    // Escapes can spell "url" or "@import" in ways the checks below would not see; letters and digits are written out.
    .replace(/\\\r?\n/g, '')
    .replace(/\\([0-9a-f]{1,6})\s?/gi, (m, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) ? String.fromCharCode(code) : m;
    })
    .replace(/\\([g-zG-Z])/g, '$1')
    // HTML comment marks (old programs wrap style sheets in them) mean nothing in CSS and go before anything is checked.
    .replace(/<!--|-->/g, '')
    // What is taken out below leaves a space behind: with nothing in its place the text around it could join into the
    // very thing that was removed ("@imp@import x;ort").
    .replace(/@import[^;]*(;|$)/gi, ' ')
    .replace(/@charset[^;]*(;|$)/gi, ' ')
    .replace(/@namespace[^;]*(;|$)/gi, ' ')
    .replace(/@font-face\s*\{[^}]*\}?/gi, ' ')
    .replace(/expression\s*\(/gi, 'blocked(')
    // The old "behavior" property loads code; "scroll-behavior" and the like are something else and stay.
    .replace(/(?<![\w-])(behavior|-moz-binding|-webkit-binding)\s*:/gi, 'blocked:')
    .replace(/(java|vb|live)script\s*:/gi, 'blocked:')
    .replace(/image-set\s*\(/gi, 'blocked(')
    .replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)?/gi, (_m, a?: string, b?: string, c?: string) => {
      const mapped = mapUrl((a ?? b ?? c ?? '').trim());
      return mapped ? `url("${mapped.replace(/["\\\n\r()<>]/g, '')}")` : 'none';
    });
  // The result is written into a <style> element or an attribute: it must not be able to end either.
  out = out.replace(/</g, '\\3c ');
  if (attribute) out = out.replace(/[{}]/g, ' ');
  return out.trim();
}

function composeStyle(style: string): string {
  const kept: string[] = [];
  for (const declaration of style.split(';')) {
    const colon = declaration.indexOf(':');
    if (colon < 0) continue;
    const property = declaration.slice(0, colon).trim().toLowerCase();
    const value = declaration.slice(colon + 1).trim();
    if (!COMPOSE_STYLE_PROPERTIES.test(property)) continue;
    if (/url\(|expression|[<>{}\\]|!important/i.test(value) || value.length > 200) continue;
    if (property === 'display' && !/^(inline|block|inline-block|table|table-row|table-cell|list-item)$/i.test(value)) continue;
    kept.push(`${property}: ${value}`);
  }
  return kept.join('; ');
}

function isQuote(el: Element): boolean {
  const cls = ` ${(attr(el, 'class') ?? '').toLowerCase()} `;
  if (el.tagName === 'blockquote') return true;
  if (el.tagName === 'div' && (cls.includes(' gmail_quote ') || cls.includes(' yahoo_quoted ') || cls.includes(' protonmail_quote '))) return true;
  return false;
}

export function sanitizeHtml(input: string, options: SanitizeOptions): SanitizeResult {
  const result: SanitizeResult = { html: '', css: '', links: [], remoteImages: 0, trackersBlocked: 0, removed: { scripts: 0, forms: 0, embeds: 0, styles: 0 }, text: '' };
  // Pathological documents are cut instead of taking the program down.
  const source = input.length > 6_000_000 ? input.slice(0, 6_000_000) : input;
  const document = parse(source, { scriptingEnabled: true });
  const styles: string[] = [];
  const out: string[] = [];
  const text: string[] = [];
  let quoteDepth = 0;
  let seenContent = false;
  let elements = 0;

  const mapCssUrl = (raw: string): string | null => {
    if (options.compose) return null;
    if (/^cid:/i.test(raw)) return options.cidUrl(raw.slice(4));
    if (/^data:image\/(png|jpe?g|gif|webp|bmp);base64,[a-z0-9+/=\s]+$/i.test(raw) && raw.length < 3_000_000) return raw.replace(/\s+/g, '');
    const remote = safeLink(raw);
    if (!remote || remote.startsWith('mailto:')) return null;
    if (options.blockTrackers && TRACKER_PATTERNS.some((p) => p.test(remote))) {
      result.trackersBlocked++;
      return null;
    }
    result.remoteImages++;
    return options.remoteImage(remote);
  };

  const attributes = (el: Element): string => {
    const parts: string[] = [];
    const push = (name: string, value: string): void => {
      parts.push(` ${name}="${escapeHtml(value)}"`);
    };
    for (const a of el.attrs) {
      if (a.namespace || a.prefix) continue;
      const name = a.name.toLowerCase();
      if (!GLOBAL_ATTRIBUTES.has(name)) continue;
      if (name === 'style') {
        const css = options.compose ? composeStyle(a.value) : sanitizeCss(a.value, mapCssUrl, true);
        if (css) push('style', css);
        continue;
      }
      if (options.compose && (name === 'class' || name === 'id' || name === 'role')) continue;
      if (name === 'type' && !['ol', 'ul', 'li'].includes(el.tagName)) continue;
      if (a.value.length > 2000) continue;
      push(name, a.value);
    }
    return parts.join('');
  };

  const image = (el: Element): void => {
    const style = attr(el, 'style') ?? '';
    const width = attr(el, 'width');
    const height = attr(el, 'height');
    let src = (attr(el, 'src') ?? '').trim();
    if (!src) {
      // srcset is never used as such; its first candidate stands in for a missing src.
      src = (attr(el, 'srcset') ?? '').trim().split(/[\s,]+/)[0] ?? '';
    }
    const alt = (attr(el, 'alt') ?? '').slice(0, 300);
    const common = `${attributes(el)}${alt ? ` alt="${escapeHtml(alt)}"` : ' alt=""'}`;
    if (/^cid:/i.test(src)) {
      const url = options.cidUrl(src.slice(4).trim());
      if (url) out.push(`<img${common} src="${escapeHtml(url)}">`);
      else out.push(`<span class="mf-blocked">${escapeHtml(alt || 'Picture missing')}</span>`);
      return;
    }
    if (/^data:image\/(png|jpe?g|gif|webp|bmp);base64,/i.test(src)) {
      const clean = src.replace(/\s+/g, '');
      if (clean.length < 8_000_000 && /^data:image\/[a-z]+;base64,[a-z0-9+/=]+$/i.test(clean)) out.push(`<img${common} src="${clean}">`);
      return;
    }
    const remote = safeLink(src);
    if (!remote || remote.startsWith('mailto:')) return;
    if (options.compose) {
      result.remoteImages++;
      out.push(`<img${common} src="${escapeHtml(remote)}">`);
      return;
    }
    if (options.blockTrackers && looksLikeTracker(remote, width, height, style)) {
      result.trackersBlocked++;
      return;
    }
    result.remoteImages++;
    const served = options.remoteImage(remote);
    if (served) out.push(`<img${common} src="${escapeHtml(served)}" loading="lazy">`);
    else out.push(`<span class="mf-blocked"${width && /^\d+$/.test(width) ? ` style="width:${Math.min(Number(width), 1200)}px"` : ''} title="${escapeHtml(new URL(remote).hostname)}">${escapeHtml(alt || 'Picture not loaded')}</span>`);
  };

  let depth = 0;
  const children = (parent: ParentNode): void => {
    if (depth >= MAX_DEPTH) return;
    depth++;
    for (const child of parent.childNodes) walk(child);
    depth--;
  };

  const walk = (node: Node): void => {
    if (node.nodeName === '#text') {
      const value = (node as DefaultTreeAdapterMap['textNode']).value;
      if (value.trim()) seenContent = true;
      out.push(escapeHtml(value));
      if (text.length < 20000) text.push(value);
      return;
    }
    if (node.nodeName === '#comment' || node.nodeName === '#documentType') return;
    if (!('tagName' in node)) {
      if ('childNodes' in node) children(node as ParentNode);
      return;
    }
    const el = node as Element;
    if (++elements > 150_000) return;
    const tag = el.tagName.toLowerCase();
    if (el.namespaceURI !== HTML_NS) {
      result.removed.embeds++;
      return;
    }
    if (tag === 'style') {
      if (options.compose) return;
      const css = textOf(el, 600_000);
      if (css && styles.join('').length < 1_500_000) styles.push(css);
      return;
    }
    if (tag === 'head') {
      // Style sheets in the head still count; everything else in there goes. Scripts and linked style sheets go
      // through the ordinary path, so they are reported as removed like those of the body.
      for (const child of el.childNodes) if ('tagName' in child && ['style', 'script', 'link'].includes((child as Element).tagName)) walk(child);
      return;
    }
    if (DROPPED.has(tag)) {
      if (tag === 'script') result.removed.scripts++;
      else if (['input', 'button', 'select', 'textarea', 'option', 'optgroup', 'datalist', 'output', 'keygen'].includes(tag)) result.removed.forms++;
      else if (['iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'svg', 'math', 'audio', 'video', 'canvas', 'portal'].includes(tag)) result.removed.embeds++;
      else if (tag === 'link' && /stylesheet/i.test(attr(el, 'rel') ?? '')) result.removed.styles++;
      return;
    }
    if (tag === 'img') {
      seenContent = true;
      image(el);
      return;
    }
    if (!ALLOWED.has(tag)) {
      // Unknown and structural elements (html, body, form, o:p …) are unwrapped: the content stays, the element goes.
      if (tag === 'form') result.removed.forms++;
      if (tag === 'body' && !options.compose) {
        const bg = attr(el, 'bgcolor');
        const style = sanitizeCss(attr(el, 'style') ?? '', mapCssUrl, true);
        const rules = [bg && /^[#\w]+$/.test(bg) ? `background-color:${bg}` : '', style].filter(Boolean).join(';');
        if (rules) {
          out.push(`<div style="${escapeHtml(rules)}">`);
          children(el);
          out.push('</div>');
          return;
        }
      }
      if (['p', 'div', 'tr', 'li'].includes(tag)) text.push('\n');
      children(el);
      return;
    }
    if (VOID.has(tag)) {
      out.push(`<${tag}${attributes(el)}>`);
      if (tag === 'br') text.push('\n');
      return;
    }
    if (tag === 'a') {
      const href = attr(el, 'href');
      const name = attr(el, 'name');
      const anchor = name && /^[\w:.-]{1,80}$/.test(name) ? ` name="${escapeHtml(name)}"` : '';
      const target = href?.trim().startsWith('#') && /^#[\w:.-]{1,80}$/.test(href.trim()) ? href.trim() : href ? safeLink(href) : null;
      if (!target) {
        out.push(`<a${attributes(el)}${anchor}>`);
        children(el);
        out.push('</a>');
        return;
      }
      if (!target.startsWith('#') && result.links.length < 2000) {
        const label = textOf(el, 200);
        result.links.push({ url: target, text: label, mismatch: isLinkMismatch(label, target) });
      }
      out.push(`<a${attributes(el)}${anchor} href="${escapeHtml(target)}" rel="noopener noreferrer nofollow">`);
      children(el);
      out.push('</a>');
      return;
    }
    const quote = options.collapseQuotes && !options.compose && quoteDepth === 0 && seenContent && isQuote(el);
    if (quote) out.push('<details class="mf-quote"><summary>Quoted text</summary>');
    if (isQuote(el)) quoteDepth++;
    if (['p', 'div', 'tr', 'li', 'blockquote', 'h1', 'h2', 'h3', 'table'].includes(tag)) text.push('\n');
    const background = !options.compose ? attr(el, 'background') : undefined;
    const backgroundUrl = background ? mapCssUrl(background.trim()) : null;
    out.push(`<${tag}${attributes(el)}${backgroundUrl ? ` background="${escapeHtml(backgroundUrl)}"` : ''}${tag === 'details' && attr(el, 'open') !== undefined ? ' open' : ''}>`);
    children(el);
    out.push(`</${tag}>`);
    if (isQuote(el)) quoteDepth--;
    if (quote) out.push('</details>');
  };

  walk(document);
  result.html = out.join('');
  result.css = options.compose ? '' : styles.map((css) => sanitizeCss(css, mapCssUrl)).join('\n');
  result.text = text
    .join('')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();
  return result;
}

/** HTML written by the user (signatures, text snippets, the message being composed). Same rules as for mail in the editor. */
export function sanitizeFragment(html: string): string {
  if (!html) return '';
  return sanitizeHtml(html, { cidUrl: () => null, remoteImage: () => null, blockTrackers: false, collapseQuotes: false, compose: true }).html;
}

/** Keeps `src` addresses of pictures that belong to the draft itself while sanitising editor content. */
export function sanitizeComposeHtml(html: string, keepSrc: (src: string) => string | null): string {
  if (!html) return '';
  const fragment = parseFragment(html, { scriptingEnabled: true });
  const kept = new Map<string, string>();
  let counter = 0;
  const mark = (node: Node, depth = 0): void => {
    if ('tagName' in node && (node as Element).tagName === 'img') {
      const el = node as Element;
      const src = el.attrs.find((a) => a.name === 'src');
      const mapped = src ? keepSrc(src.value) : null;
      if (src && mapped) {
        const key = `cid:mf-keep-${counter++}`;
        kept.set(key.slice(4), mapped);
        src.value = key;
      }
    }
    if (depth < MAX_DEPTH && 'childNodes' in node) for (const child of (node as ParentNode).childNodes) mark(child, depth + 1);
  };
  mark(fragment);
  const out: string[] = [];
  const serialize = (node: Node, depth = 0): void => {
    if (depth > MAX_DEPTH) return;
    if (node.nodeName === '#text') out.push(escapeHtml((node as DefaultTreeAdapterMap['textNode']).value));
    else if ('tagName' in node) {
      const el = node as Element;
      out.push(`<${el.tagName}${el.attrs.map((a) => ` ${a.name}="${escapeHtml(a.value)}"`).join('')}>`);
      if (!VOID.has(el.tagName)) {
        for (const child of el.childNodes) serialize(child, depth + 1);
        out.push(`</${el.tagName}>`);
      }
    } else if ('childNodes' in node) for (const child of (node as ParentNode).childNodes) serialize(child, depth + 1);
  };
  serialize(fragment);
  return sanitizeHtml(out.join(''), { cidUrl: (cid) => kept.get(cid) ?? null, remoteImage: () => null, blockTrackers: false, collapseQuotes: false, compose: true }).html;
}

/** Plain text → HTML: escaped, links made clickable, quoted lines folded. */
export function textToHtml(text: string, collapseQuotes: boolean): { html: string; links: LinkInfo[] } {
  const links: LinkInfo[] = [];
  const linkify = (line: string): string => {
    let out = '';
    let last = 0;
    const pattern = /\bhttps?:\/\/[^\s<>"'`]+|\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/gi;
    for (let match = pattern.exec(line); match; match = pattern.exec(line)) {
      let found = match[0];
      // Punctuation that ends the sentence is not part of the address.
      const trailing = /[.,;:!?)\]}>]+$/.exec(found);
      if (trailing) {
        let end = found.length - trailing[0].length;
        // A bracket that closes one opened inside the address belongs to it: "…/Mail_(software)." ends after the bracket.
        while (found[end] === ')' && found.slice(0, end).split('(').length > found.slice(0, end).split(')').length) end++;
        found = found.slice(0, end);
      }
      const url = safeLink(found.includes('://') ? found : `mailto:${found}`);
      out += escapeHtml(line.slice(last, match.index));
      if (url) {
        out += `<a href="${escapeHtml(url)}" rel="noopener noreferrer nofollow">${escapeHtml(found)}</a>`;
        if (links.length < 2000) links.push({ url, text: found, mismatch: false });
      } else out += escapeHtml(found);
      last = match.index + found.length;
      pattern.lastIndex = last;
    }
    return out + escapeHtml(line.slice(last));
  };
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let depth = 0;
  let wrote = false;
  let folded = false;
  for (const raw of lines) {
    const match = /^((?:>\s?)+)/.exec(raw);
    const level = match ? (match[1].match(/>/g) ?? []).length : 0;
    while (depth < level) {
      if (depth === 0 && collapseQuotes && wrote && !folded) {
        out.push('<details class="mf-quote"><summary>Quoted text</summary>');
        folded = true;
      }
      out.push('<blockquote>');
      depth++;
    }
    while (depth > level) {
      out.push('</blockquote>');
      depth--;
      if (depth === 0 && folded) {
        out.push('</details>');
        folded = false;
      }
    }
    const content = match ? raw.slice(match[1].length) : raw;
    if (content.trim()) wrote = true;
    out.push(`${linkify(content)}\n`);
  }
  while (depth-- > 0) out.push('</blockquote>');
  if (folded) out.push('</details>');
  return { html: `<div class="mf-plain">${out.join('')}</div>`, links };
}
