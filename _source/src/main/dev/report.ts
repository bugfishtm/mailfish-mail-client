/*
 * Mailfish – the server report of the advanced mode: connects to the IMAP and SMTP server of an
 * account step by step, measures each step, lists what the servers can do (and what Mailfish
 * does with it), looks at the DNS records of the mail domain and points out what is good and
 * what should be improved.
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { promises as dns } from 'node:dns';
import type net from 'node:net';
import type { Account, CapabilityInfo, DnsRecordSet, ServerReport, TlsDetails } from '../../shared/types';
import { SmtpClient } from '../mail/smtp';
import { openSocket, upgradeSocket, type TlsPolicy } from '../mail/tls';
import { errorMessage } from '../util';

/** IMAP capabilities: where they are specified, what they are, and what Mailfish does with them. */
const IMAP_CAPABILITIES: Record<string, [rfc: string, description: string, use: string]> = {
  IMAP4REV1: ['RFC 3501', 'The IMAP protocol every server speaks.', 'Required.'],
  IMAP4REV2: ['RFC 9051', 'The current revision of IMAP.', 'Used when the server offers it.'],
  STARTTLS: ['RFC 3501', 'The connection can be upgraded to TLS.', 'Used for accounts set to STARTTLS; Mailfish never continues without it.'],
  LOGINDISABLED: ['RFC 3501', 'Logging in is refused until the connection is encrypted.', 'Good practice of the server.'],
  IDLE: ['RFC 2177', 'The server reports new mail the moment it arrives.', 'New mail appears instantly (push).'],
  NAMESPACE: ['RFC 2342', 'Tells where personal, shared and other users\' folders live.', 'Used to create folders in the right place.'],
  UIDPLUS: ['RFC 4315', 'Reports the new number of a copied or appended message; deletes exactly the chosen messages.', 'Local copies follow moved messages without downloading them again; safe permanent delete.'],
  MOVE: ['RFC 6851', 'Moves messages in one step.', 'Used for every move, archive and delete-to-trash.'],
  CONDSTORE: ['RFC 7162', 'Every change gets a sequence number.', 'Only flags that changed since the last look are fetched.'],
  QRESYNC: ['RFC 7162', 'Quick resynchronisation after a reconnect.', 'Not needed; CONDSTORE is used.'],
  ENABLE: ['RFC 5161', 'Switches extensions on.', 'Used to enable CONDSTORE and UTF-8.'],
  'SPECIAL-USE': ['RFC 6154', 'Marks the Sent, Drafts, Trash, Junk and Archive folders.', 'Folders get their role automatically, whatever they are called.'],
  'LIST-EXTENDED': ['RFC 5258', 'Richer folder listings.', 'Used for subscription state.'],
  'LIST-STATUS': ['RFC 5819', 'Folder list and counters in one answer.', 'Checking all folders takes a single request.'],
  'LITERAL+': ['RFC 7888', 'Sends data without waiting for a go-ahead.', 'Faster uploads of drafts and sent mail.'],
  'LITERAL-': ['RFC 7888', 'Like LITERAL+ for small data.', 'Used for uploads.'],
  'SASL-IR': ['RFC 4959', 'Login in one round trip.', 'Used when logging in.'],
  ID: ['RFC 2971', 'Client and server can name their software.', 'Mailfish reads the server name and sends nothing about itself unless you allow it.'],
  UNSELECT: ['RFC 3691', 'Closes a folder without deleting marked messages.', 'Used when switching folders.'],
  CHILDREN: ['RFC 3348', 'Tells whether a folder has subfolders.', 'Used for the folder tree.'],
  ESEARCH: ['RFC 4731', 'Compact search answers.', 'Used for large folders.'],
  SEARCHRES: ['RFC 5182', 'Reuses the result of the last search.', 'Not used.'],
  SORT: ['RFC 5256', 'The server sorts messages.', 'Not used; Mailfish sorts locally.'],
  'THREAD=REFERENCES': ['RFC 5256', 'The server groups conversations.', 'Not used; conversations are built locally.'],
  'THREAD=REFS': ['RFC 5256', 'The server groups conversations.', 'Not used; conversations are built locally.'],
  'THREAD=ORDEREDSUBJECT': ['RFC 5256', 'The server groups conversations by subject.', 'Not used.'],
  ESORT: ['RFC 5267', 'Extended sorting.', 'Not used.'],
  'CONTEXT=SEARCH': ['RFC 5267', 'Live search results.', 'Not used.'],
  WITHIN: ['RFC 5032', 'Search by age ("younger than").', 'Not used.'],
  BINARY: ['RFC 3516', 'Transfers attachments without base64 overhead.', 'Not used; complete messages are stored as they are.'],
  CATENATE: ['RFC 4469', 'Builds a message from parts already on the server.', 'Not used.'],
  URLAUTH: ['RFC 4467', 'Hands out links to message parts.', 'Not used.'],
  'COMPRESS=DEFLATE': ['RFC 4978', 'Compresses the connection.', 'Used on the working connection: faster synchronisation.'],
  QUOTA: ['RFC 9208', 'Reports used and available space.', 'Shown in the account status.'],
  ACL: ['RFC 4314', 'Access rights for shared folders.', 'Not used.'],
  METADATA: ['RFC 5464', 'Annotations on folders.', 'Not used.'],
  NOTIFY: ['RFC 5465', 'Reports changes in several folders at once.', 'Not used; the inbox is watched with IDLE, the rest is checked periodically.'],
  OBJECTID: ['RFC 8474', 'Stable ids for messages and conversations.', 'Not used.'],
  APPENDLIMIT: ['RFC 7889', 'Largest message that can be uploaded.', 'Shown here.'],
  'STATUS=SIZE': ['RFC 8438', 'Reports the size of a folder.', 'Not used.'],
  PREVIEW: ['RFC 8970', 'The server provides a text preview.', 'Not used; previews are made locally.'],
  SAVEDATE: ['RFC 8514', 'When a message was filed into a folder.', 'Not used.'],
  'UTF8=ACCEPT': ['RFC 6855', 'Folder names and addresses in UTF-8.', 'Used when offered.'],
  'I18NLEVEL=1': ['RFC 5255', 'Language-aware comparisons.', 'Not used.'],
  MULTIAPPEND: ['RFC 3502', 'Uploads several messages at once.', 'Not used.'],
  'LOGIN-REFERRALS': ['RFC 2221', 'The server may point to another server.', 'Ignored: Mailfish never follows a referral with your password.'],
  'SNIPPET=FUZZY': ['Dovecot', 'Server-made text previews.', 'Not used.'],
  XLIST: ['Gmail', 'Old way to mark special folders.', 'Understood as a fallback.'],
  'X-GM-EXT-1': ['Gmail', 'Gmail labels and thread ids.', 'Not used.'],
  UIDONLY: ['RFC 9586', 'The server stops keeping sequence numbers.', 'Not used.'],
  PARTIAL: ['RFC 9394', 'Paged search results.', 'Not used.'],
  REPLACE: ['RFC 8508', 'Replaces a message in one step.', 'Not used; drafts are appended and the old one is deleted.'],
  UNAUTHENTICATE: ['RFC 8437', 'Logs out without closing the connection.', 'Not used.'],
  'SORT=DISPLAY': ['RFC 5957', 'Sorting by display name.', 'Not used.'],
  MULTISEARCH: ['RFC 7377', 'Searches several folders at once.', 'Not used.'],
  'AUTH=PLAIN': ['RFC 4616', 'Login with user name and password (inside TLS).', 'Used.'],
  'AUTH=LOGIN': ['draft', 'Older login with user name and password (inside TLS).', 'Used when PLAIN is not offered.'],
  'AUTH=XOAUTH2': ['Google', 'Login with an OAuth token.', 'Not supported.'],
  'AUTH=OAUTHBEARER': ['RFC 7628', 'Login with an OAuth token.', 'Not supported.'],
  'AUTH=CRAM-MD5': ['RFC 2195', 'Challenge-response login (outdated).', 'Not used.'],
  'AUTH=SCRAM-SHA-1': ['RFC 5802', 'Challenge-response login.', 'Not used.'],
  'AUTH=SCRAM-SHA-256': ['RFC 7677', 'Challenge-response login.', 'Not used.'],
  'AUTH=GSSAPI': ['RFC 4752', 'Kerberos login.', 'Not supported.'],
  'AUTH=NTLM': ['Microsoft', 'Windows domain login (outdated).', 'Not supported.'],
};

const SMTP_EXTENSIONS: Record<string, string> = {
  PIPELINING: 'Several commands may be sent without waiting for each answer.',
  SIZE: 'The largest message the server accepts.',
  STARTTLS: 'The connection can be upgraded to TLS.',
  AUTH: 'Login methods the server offers.',
  ENHANCEDSTATUSCODES: 'Detailed status codes such as 5.7.1.',
  '8BITMIME': 'Message text may contain 8-bit characters.',
  DSN: 'Delivery status notifications can be requested.',
  SMTPUTF8: 'Addresses with international characters are accepted.',
  CHUNKING: 'Messages can be sent in chunks (BDAT).',
  BINARYMIME: 'Binary message content without encoding.',
  VRFY: 'The server may confirm that an address exists.',
  ETRN: 'Asks the server to deliver queued mail.',
  REQUIRETLS: 'The message may only be passed on over TLS.',
  DELIVERBY: 'A delivery deadline can be requested.',
  'MT-PRIORITY': 'Messages can carry a transport priority.',
  LIMITS: 'The server announces its limits.',
  HELP: 'The server explains its commands.',
};

/* ---- a tiny IMAP dialogue, just enough for the measurements ---- */

class ImapProbe {
  private buffer = Buffer.alloc(0);
  private waiting: (() => void) | null = null;
  private closed = false;
  private tag = 0;

  constructor(
    private socket: net.Socket,
    private readonly log: (dir: 'c' | 's' | 'i', text: string) => void,
  ) {
    this.bind();
  }

  private bind(): void {
    this.socket.on('data', (chunk: Buffer) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      this.waiting?.();
    });
    this.socket.on('close', () => {
      this.closed = true;
      this.waiting?.();
    });
    this.socket.on('error', () => undefined);
  }

  replace(socket: net.Socket): void {
    this.socket.removeAllListeners('data');
    this.socket.removeAllListeners('close');
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    this.closed = false;
    this.bind();
  }

  get raw(): net.Socket {
    return this.socket;
  }

  /** One logical line; literals ({n} followed by n bytes) are folded into it. */
  async line(timeoutMs = 20000): Promise<string> {
    let out = '';
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const end = this.buffer.indexOf('\n');
      if (end >= 0) {
        const text = this.buffer.subarray(0, end).toString('utf8').replace(/\r$/, '');
        const literal = /\{(\d+)\+?\}$/.exec(text);
        if (literal) {
          const need = end + 1 + Number(literal[1]);
          if (this.buffer.length >= need) {
            out += `${text.slice(0, literal.index)}"${this.buffer.subarray(end + 1, need).toString('utf8').replace(/[\r\n]+/g, ' ')}"`;
            this.buffer = this.buffer.subarray(need);
            continue;
          }
        } else {
          this.buffer = this.buffer.subarray(end + 1);
          this.log('s', out + text);
          return out + text;
        }
      }
      if (this.closed) throw new Error('The server closed the connection.');
      const left = deadline - Date.now();
      if (left <= 0) throw new Error('The server did not answer in time.');
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, left);
        this.waiting = () => {
          clearTimeout(timer);
          this.waiting = null;
          resolve();
        };
      });
    }
  }

  /** Sends a command and collects the untagged lines until the tagged answer. */
  async command(text: string, shown?: string): Promise<{ ok: boolean; status: string; lines: string[] }> {
    const tag = `r${++this.tag}`;
    this.log('c', `${tag} ${shown ?? text}`);
    this.socket.write(`${tag} ${text}\r\n`);
    const lines: string[] = [];
    for (;;) {
      const line = await this.line();
      if (line.startsWith(`${tag} `)) return { ok: /^OK\b/i.test(line.slice(tag.length + 1)), status: line.slice(tag.length + 1), lines };
      lines.push(line);
    }
  }
}

function capabilitiesFrom(text: string): string[] {
  const match = /CAPABILITY\s+([^\]\r\n]+)/i.exec(text);
  return match ? match[1].trim().split(/\s+/).filter((c) => c && c.toUpperCase() !== 'CAPABILITY') : [];
}

function describeCapabilities(pre: string[], post: string[]): { known: CapabilityInfo[]; unknown: string[] } {
  const names = [...new Set([...pre, ...post].map((c) => c.toUpperCase()))];
  const known: CapabilityInfo[] = [];
  const unknown: string[] = [];
  const preSet = new Set(pre.map((c) => c.toUpperCase()));
  const postSet = new Set(post.map((c) => c.toUpperCase()));
  for (const name of names.sort()) {
    const base = IMAP_CAPABILITIES[name] ?? (name.startsWith('APPENDLIMIT=') ? IMAP_CAPABILITIES.APPENDLIMIT : name.startsWith('RIGHTS=') ? ['RFC 4314', 'Access rights the server knows.', 'Not used.'] : name.startsWith('QUOTA=') ? ['RFC 9208', 'A resource the quota counts.', 'Shown in the account status.'] : undefined);
    if (!base) {
      unknown.push(name);
      continue;
    }
    known.push({ name, preAuth: preSet.has(name), postAuth: postSet.has(name), rfc: base[0], description: base[1], use: base[2] });
  }
  return { known, unknown };
}

async function probeImap(account: Account, policy: TlsPolicy, log: (dir: 'c' | 's' | 'i', text: string) => void): Promise<ServerReport['imap']> {
  const endpoint = account.imap;
  const report: ServerReport['imap'] = {
    host: endpoint.host,
    port: endpoint.port,
    security: endpoint.security,
    greeting: '',
    tls: null,
    timings: { connect: 0, tls: 0, login: 0, list: 0, select: 0 },
    capabilities: [],
    unknownCapabilities: [],
    serverId: null,
    namespaces: [],
    quota: null,
    folders: 0,
    authMechanisms: [],
    error: '',
  };
  let probe: ImapProbe | null = null;
  try {
    const opened = await openSocket(endpoint.host, endpoint.port, endpoint.security === 'tls' ? 'tls' : 'none', policy);
    report.timings.connect = opened.connectMs;
    report.timings.tls = opened.tlsMs;
    report.tls = opened.tls;
    probe = new ImapProbe(opened.socket, log);
    report.greeting = await probe.line();
    let pre = capabilitiesFrom(report.greeting);
    if (!pre.length) pre = capabilitiesFrom((await probe.command('CAPABILITY')).lines.join(' '));
    if (endpoint.security === 'starttls') {
      const reply = await probe.command('STARTTLS');
      if (!reply.ok) throw new Error(`The server refused STARTTLS: ${reply.status}`);
      const started = Date.now();
      const upgraded = await upgradeSocket(probe.raw, endpoint.host, endpoint.port, policy);
      report.timings.tls = Date.now() - started;
      report.tls = upgraded.tls;
      probe.replace(upgraded.socket);
      pre = capabilitiesFrom((await probe.command('CAPABILITY')).lines.join(' '));
    }
    report.authMechanisms = pre.filter((c) => /^AUTH=/i.test(c)).map((c) => c.slice(5).toUpperCase());
    const started = Date.now();
    const token = Buffer.from(`\u0000${endpoint.username}\u0000${endpoint.password ?? ''}`, 'utf8').toString('base64');
    const usePlain = report.authMechanisms.includes('PLAIN') && pre.some((c) => c.toUpperCase() === 'SASL-IR');
    const quoted = (text: string): string => `"${text.replace(/(["\\])/g, '\\$1')}"`;
    const login = usePlain ? await probe.command(`AUTHENTICATE PLAIN ${token}`, 'AUTHENTICATE PLAIN (credentials hidden)') : await probe.command(`LOGIN ${quoted(endpoint.username)} ${quoted(endpoint.password ?? '')}`, `LOGIN ${quoted(endpoint.username)} (password hidden)`);
    report.timings.login = Date.now() - started;
    if (!login.ok) throw new Error(`Login failed: ${login.status}`);
    let post = capabilitiesFrom(login.status).length ? capabilitiesFrom(login.status) : capabilitiesFrom(login.lines.join(' '));
    if (!post.length) post = capabilitiesFrom((await probe.command('CAPABILITY')).lines.join(' '));
    const described = describeCapabilities(pre, post);
    report.capabilities = described.known;
    report.unknownCapabilities = described.unknown;
    const has = (name: string): boolean => post.some((c) => c.toUpperCase() === name);

    if (has('ID')) {
      const id = await probe.command('ID NIL');
      const line = id.lines.find((l) => /^\* ID /i.test(l));
      const pairs = [...(line ?? '').matchAll(/"((?:[^"\\]|\\.)*)"\s+"((?:[^"\\]|\\.)*)"/g)];
      if (pairs.length) report.serverId = Object.fromEntries(pairs.map((p) => [p[1].toLowerCase(), p[2]]));
    }
    if (has('NAMESPACE')) {
      const ns = await probe.command('NAMESPACE');
      const line = ns.lines.find((l) => /^\* NAMESPACE /i.test(l)) ?? '';
      // Three groups: personal, other users, shared – each NIL or a list of ("prefix" "delimiter").
      const groups = line.replace(/^\* NAMESPACE /i, '').match(/NIL|\(\((?:[^()]|\([^()]*\))*\)\)/gi) ?? [];
      ['personal', 'other users', 'shared'].forEach((kind, index) => {
        for (const entry of (groups[index] ?? '').matchAll(/\("((?:[^"\\]|\\.)*)"\s+(?:"((?:[^"\\]|\\.)*)"|NIL)/g)) report.namespaces.push({ kind, prefix: entry[1], delimiter: entry[2] ?? '' });
      });
    }
    const listStarted = Date.now();
    const list = await probe.command('LIST "" "*"');
    report.timings.list = Date.now() - listStarted;
    report.folders = list.lines.filter((l) => /^\* LIST /i.test(l)).length;
    const selectStarted = Date.now();
    await probe.command('EXAMINE INBOX');
    report.timings.select = Date.now() - selectStarted;
    if (has('QUOTA')) {
      const quota = await probe.command('GETQUOTAROOT INBOX');
      const storage = /STORAGE\s+(\d+)\s+(\d+)/i.exec(quota.lines.join(' '));
      if (storage) report.quota = { usedKb: Number(storage[1]), limitKb: Number(storage[2]) };
    }
    await probe.command('LOGOUT').catch(() => undefined);
  } catch (err) {
    report.error = errorMessage(err);
  } finally {
    probe?.raw.destroy();
  }
  return report;
}

async function probeSmtp(account: Account, policy: TlsPolicy, log: (dir: 'c' | 's' | 'i', text: string) => void): Promise<ServerReport['smtp']> {
  const endpoint = account.smtp;
  const report: ServerReport['smtp'] = { host: endpoint.host, port: endpoint.port, security: endpoint.security, greeting: '', tls: null, timings: { connect: 0, tls: 0, login: 0 }, extensions: [], maxSizeKb: 0, authMechanisms: [], error: '' };
  let client: SmtpClient | null = null;
  try {
    client = await SmtpClient.connect({
      host: endpoint.host,
      port: endpoint.port,
      security: endpoint.security,
      username: endpoint.sameAsImap ? account.imap.username : endpoint.username,
      password: (endpoint.sameAsImap ? account.imap.password : endpoint.password) ?? '',
      noAuth: endpoint.noAuth,
      policy,
      trace: log,
    });
    report.greeting = client.greeting.split('\n')[0];
    report.tls = client.tls;
    report.extensions = [...client.extensions].map(([name, value]) => ({ name, value, description: SMTP_EXTENSIONS[name] ?? '' })).sort((a, b) => a.name.localeCompare(b.name));
    report.maxSizeKb = Math.round(client.maxSize / 1024);
    report.authMechanisms = client.authMechanisms;
    await client.login();
    report.timings = { ...client.timings };
  } catch (err) {
    report.error = errorMessage(err);
    if (client) report.timings = { ...client.timings };
  } finally {
    await client?.quit().catch(() => undefined);
  }
  return report;
}

/* ---- DNS ---- */

async function resolve<T>(job: Promise<T>, ms = 5000): Promise<{ value: T | null; error: string }> {
  try {
    const value = await Promise.race([job, new Promise<never>((_r, reject) => setTimeout(() => reject(new Error('no answer in time')), ms))]);
    return { value, error: '' };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return { value: null, error: code === 'ENODATA' || code === 'ENOTFOUND' ? 'no record' : errorMessage(err) };
  }
}

/** The DNS records that decide how mail for a domain is delivered and how forgeries are recognised. */
export async function dnsReport(domainInput: string): Promise<DnsRecordSet[]> {
  const domain = domainInput.trim().toLowerCase().replace(/^.*@/, '').replace(/\.$/, '');
  if (!/^[a-z0-9.-]+\.[a-z0-9-]+$/.test(domain)) return [];
  const txt = async (name: string): Promise<{ value: string[] | null; error: string }> => {
    const result = await resolve(dns.resolveTxt(name));
    return { value: result.value ? result.value.map((parts) => parts.join('')) : null, error: result.error };
  };
  const [mx, spfAll, dmarc, mtaSts, tlsRpt, imaps, submissions, submission, autoconfig] = await Promise.all([
    resolve(dns.resolveMx(domain)),
    txt(domain),
    txt(`_dmarc.${domain}`),
    txt(`_mta-sts.${domain}`),
    txt(`_smtp._tls.${domain}`),
    resolve(dns.resolveSrv(`_imaps._tcp.${domain}`)),
    resolve(dns.resolveSrv(`_submissions._tcp.${domain}`)),
    resolve(dns.resolveSrv(`_submission._tcp.${domain}`)),
    resolve(dns.resolve(`autoconfig.${domain}`)),
  ]);
  const out: DnsRecordSet[] = [];
  const mxRecords = (mx.value ?? []).sort((a, b) => a.priority - b.priority);
  // A single record that names the root ("0 .") is the null MX of RFC 7505: the domain says that it takes no mail.
  const nullMx = mxRecords.length === 1 && ['', '.'].includes(mxRecords[0].exchange.trim());
  const mxValues = mxRecords.map((r) => `${r.priority} ${r.exchange.trim() || '.'}`);
  out.push({
    name: domain,
    type: 'MX',
    values: mxValues,
    error: mxValues.length ? '' : mx.error,
    verdict: nullMx ? 'info' : mxValues.length ? 'good' : 'bad',
    note: nullMx ? 'The domain declares that it accepts no mail at all (null MX).' : mxValues.length ? 'Servers that receive mail for this domain.' : 'Without an MX record the domain cannot receive mail reliably.',
  });

  const spf = (spfAll.value ?? []).filter((t) => /^v=spf1\b/i.test(t));
  let spfVerdict: DnsRecordSet['verdict'] = 'bad';
  let spfNote = 'No SPF record: any server may claim to send mail for this domain.';
  if (spf.length > 1) spfNote = 'More than one SPF record: receivers treat that as an error.';
  else if (spf.length === 1) {
    if (/^v=spf1\s+-all\s*$/i.test(spf[0])) [spfVerdict, spfNote] = ['good', 'No server may send mail in the name of this domain (-all with nothing allowed).'];
    else if (/[-]all\b/i.test(spf[0])) [spfVerdict, spfNote] = ['good', 'Strict: mail from other servers is to be rejected (-all).'];
    else if (/~all\b/i.test(spf[0])) [spfVerdict, spfNote] = ['good', 'Mail from other servers is to be treated as suspicious (~all).'];
    else if (/\+all\b/i.test(spf[0])) [spfVerdict, spfNote] = ['bad', 'Allows every server on the Internet to send for this domain (+all).'];
    else [spfVerdict, spfNote] = ['warn', 'Does not say what to do with mail from other servers (no -all or ~all).'];
  }
  out.push({ name: domain, type: 'SPF', values: spf, error: spf.length ? '' : spfAll.error, verdict: spfVerdict, note: spfNote });

  const dmarcValues = (dmarc.value ?? []).filter((t) => /^v=DMARC1\b/i.test(t));
  const policy = /\bp=([a-z]+)/i.exec(dmarcValues[0] ?? '')?.[1]?.toLowerCase();
  out.push({
    name: `_dmarc.${domain}`,
    type: 'DMARC',
    values: dmarcValues,
    error: dmarcValues.length ? '' : dmarc.error,
    verdict: policy === 'reject' || policy === 'quarantine' ? 'good' : policy === 'none' ? 'warn' : 'bad',
    note: policy === 'reject' ? 'Forged mail is to be rejected.' : policy === 'quarantine' ? 'Forged mail is to go to the junk folder.' : policy === 'none' ? 'Forgeries are only reported, not stopped (p=none).' : dmarcValues.length ? 'The DMARC record names no valid policy (p=reject, quarantine or none), so receivers treat it as if there were none.' : 'No DMARC record: receivers cannot tell forged sender addresses from real ones.',
  });

  const sts = (mtaSts.value ?? []).filter((t) => /^v=STSv1\b/i.test(t));
  out.push({ name: `_mta-sts.${domain}`, type: 'MTA-STS', values: sts, error: sts.length ? '' : mtaSts.error, verdict: sts.length ? 'good' : 'info', note: sts.length ? 'Other servers must use verified TLS when delivering to this domain.' : 'Optional: would force other servers to deliver over verified TLS.' });
  const rpt = (tlsRpt.value ?? []).filter((t) => /^v=TLSRPTv1\b/i.test(t));
  out.push({ name: `_smtp._tls.${domain}`, type: 'TLS-RPT', values: rpt, error: rpt.length ? '' : tlsRpt.error, verdict: 'info', note: rpt.length ? 'Reports about TLS problems are sent to the domain owner.' : 'Optional: reports about failed TLS deliveries.' });

  const srv = (label: string, name: string, result: { value: { name: string; port: number; priority: number }[] | null; error: string }): void => {
    const values = (result.value ?? []).filter((r) => r.name && r.name !== '.').map((r) => `${r.name}:${r.port}`);
    out.push({ name: `${name}.${domain}`, type: 'SRV', values, error: values.length ? '' : result.error, verdict: 'info', note: values.length ? `${label}: mail programs find the server automatically.` : `Optional: lets mail programs find the ${label.toLowerCase()} server automatically.` });
  };
  srv('IMAP', '_imaps._tcp', imaps);
  srv('Submission (TLS)', '_submissions._tcp', submissions);
  srv('Submission (STARTTLS)', '_submission._tcp', submission);
  out.push({ name: `autoconfig.${domain}`, type: 'A', values: autoconfig.value ?? [], error: autoconfig.value?.length ? '' : autoconfig.error, verdict: 'info', note: autoconfig.value?.length ? 'The domain publishes its mail settings for automatic set-up.' : 'Optional: a place to publish mail settings for automatic set-up.' });
  return out;
}

function tlsFindings(label: string, tls: TlsDetails | null, security: string, findings: ServerReport['findings']): void {
  if (!tls) {
    if (security === 'none') findings.push({ level: 'bad', text: `${label}: the connection is not encrypted. Passwords and mail can be read on the way.` });
    return;
  }
  findings.push({ level: tls.protocol === 'TLSv1.3' ? 'good' : 'warn', text: `${label}: ${tls.protocol}${tls.protocol === 'TLSv1.3' ? '' : ' – the server does not offer TLS 1.3'}, cipher ${tls.cipher}.` });
  if (tls.pinned) findings.push({ level: 'warn', text: `${label}: the certificate does not validate; it is accepted because you pinned it.` });
  const days = Math.round((Date.parse(tls.validTo) - Date.now()) / 86400000);
  if (Number.isFinite(days)) findings.push({ level: days < 0 ? 'bad' : days < 15 ? 'warn' : 'good', text: days < 0 ? `${label}: the certificate expired ${-days} days ago.` : `${label}: the certificate is valid for another ${days} days.` });
  if (security === 'starttls') findings.push({ level: 'info', text: `${label}: uses STARTTLS. Where the server also offers a TLS-only port (993 / 465), that is the more robust choice.` });
}

export async function serverReport(account: Account, policy: TlsPolicy, log: (channel: string) => (dir: 'c' | 's' | 'i', text: string) => void): Promise<ServerReport> {
  const domain = account.email.slice(account.email.lastIndexOf('@') + 1);
  const [imap, smtp, records] = await Promise.all([probeImap(account, policy, log('report imap')), probeSmtp(account, policy, log('report smtp')), dnsReport(domain)]);
  const findings: ServerReport['findings'] = [];
  if (imap.error) findings.push({ level: 'bad', text: `IMAP: ${imap.error}` });
  if (smtp.error) findings.push({ level: 'bad', text: `SMTP: ${smtp.error}` });
  tlsFindings('IMAP', imap.tls, imap.security, findings);
  tlsFindings('SMTP', smtp.tls, smtp.security, findings);
  if (!imap.error) {
    const has = (name: string): boolean => imap.capabilities.some((c) => c.name === name);
    findings.push(has('IDLE') ? { level: 'good', text: 'Push: new mail arrives instantly (IDLE).' } : { level: 'warn', text: 'No IDLE: new mail is only noticed at the next check.' });
    findings.push(has('CONDSTORE') || has('QRESYNC') ? { level: 'good', text: 'Fast synchronisation: only changes are transferred (CONDSTORE).' } : { level: 'info', text: 'No CONDSTORE: the flags of every message are compared at each synchronisation.' });
    if (!has('MOVE')) findings.push({ level: 'info', text: 'No MOVE: messages are copied and then deleted.' });
    if (!has('UIDPLUS')) findings.push({ level: 'info', text: 'No UIDPLUS: moved messages are downloaded again in their new folder.' });
    if (!has('SPECIAL-USE')) findings.push({ level: 'info', text: 'No SPECIAL-USE: Sent, Drafts, Trash and Junk are recognised by their names; set them by hand if that fails.' });
    if (imap.security !== 'none' && imap.capabilities.some((c) => c.name.startsWith('AUTH=') && c.preAuth) && imap.security === 'starttls') findings.push({ level: 'info', text: 'IMAP: logins are offered only after the connection is encrypted.' });
    if (imap.quota && imap.quota.limitKb > 0) {
      const used = imap.quota.usedKb / imap.quota.limitKb;
      findings.push({ level: used > 0.9 ? 'warn' : 'info', text: `Mailbox space: ${Math.round(used * 100)} % of ${(imap.quota.limitKb / 1048576).toFixed(1)} GB used.` });
    }
    if (imap.timings.login > 3000) findings.push({ level: 'warn', text: `IMAP login took ${(imap.timings.login / 1000).toFixed(1)} seconds.` });
  }
  if (!smtp.error) {
    if (smtp.maxSizeKb) findings.push({ level: 'info', text: `Largest message the outgoing server accepts: ${(smtp.maxSizeKb / 1024).toFixed(0)} MB (attachments grow by a third when sent).` });
    if (!smtp.extensions.some((e) => e.name === 'SMTPUTF8')) findings.push({ level: 'info', text: 'SMTP: no SMTPUTF8 – addresses with international characters cannot be used.' });
  }
  for (const record of records) if (record.verdict === 'bad' || record.verdict === 'warn') findings.push({ level: record.verdict, text: `${record.type} of ${domain}: ${record.note}` });
  const order = { bad: 0, warn: 1, good: 2, info: 3 };
  findings.sort((a, b) => order[a.level] - order[b.level]);
  return { accountId: account.id, generatedAt: new Date().toISOString(), imap, smtp, dns: records, findings };
}
