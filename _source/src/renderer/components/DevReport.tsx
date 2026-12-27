/*
 * Mailfish – developer tools: what a mail server offers and how well it is set up.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { Check, ClipboardCopy, Download, Minus, Play, PlugZap, RefreshCw, Search, ServerCog } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { AccountStatus, CapabilityInfo, PublicAccount, ServerReport } from '../../shared/types';
import { rpc } from '../api';
import { reportError } from '../dialogs';
import { useApp } from '../store';
import { cx, formatBytes, formatIso, relativeMs } from '../util';
import { DnsTable, dnsText } from './DevDns';
import { Fact, LEVEL_LABEL, LevelIcon, TlsFacts, copyText, fileStamp, saveText, tlsText } from './DevParts';
import { runReport, useDev } from './DevStore';
import { Badge, Button, EmptyState, Notice, Section, Select, Spinner, TextInput, showMenuAt } from './ui';

const SECURITY_LABEL: Record<string, string> = { tls: 'TLS from the first byte', starttls: 'STARTTLS (upgraded before login)', none: 'NOT ENCRYPTED' };

const STATE_LABEL: Record<AccountStatus['state'], string> = {
  offline: 'Not connected',
  connecting: 'Connecting',
  syncing: 'Synchronising',
  online: 'Connected',
  error: 'Error',
  'needs-password': 'Waiting for the password',
  'needs-trust': 'Waiting for your decision about the certificate',
};

function quotaText(quota: { usedKb: number; limitKb: number } | null): string {
  if (!quota || quota.limitKb <= 0) return 'not reported';
  return `${formatBytes(quota.usedKb * 1024)} of ${formatBytes(quota.limitKb * 1024)} used (${Math.round((quota.usedKb / quota.limitKb) * 100)} %)`;
}

/* ------------------------------------------------------------------ */
/* Plain-text version                                                   */
/* ------------------------------------------------------------------ */

export function reportText(report: ServerReport, account: PublicAccount | undefined): string {
  const out: string[] = [];
  const line = (text = '') => out.push(text);
  line(`Mailfish server report${account ? ` – ${account.name} <${account.email}>` : ''}`);
  line(`Generated ${report.generatedAt}`);
  line();
  line('FINDINGS');
  for (const f of report.findings) line(`  [${LEVEL_LABEL[f.level].toUpperCase()}] ${f.text}`);
  if (!report.findings.length) line('  (none)');
  line();

  const i = report.imap;
  line(`IMAP  ${i.host}:${i.port}  (${SECURITY_LABEL[i.security] ?? i.security})`);
  if (i.error) line(`  Error:        ${i.error}`);
  if (i.greeting) line(`  Greeting:     ${i.greeting}`);
  out.push(tlsText(i.tls).trimEnd());
  line(`  Timings:      connect ${i.timings.connect} ms, TLS ${i.timings.tls} ms, login ${i.timings.login} ms, LIST ${i.timings.list} ms, SELECT ${i.timings.select} ms`);
  if (i.serverId) line(`  Server ID:    ${Object.entries(i.serverId).map(([k, v]) => `${k}=${v}`).join(', ')}`);
  if (i.authMechanisms.length) line(`  Login with:   ${i.authMechanisms.join(', ')}`);
  for (const ns of i.namespaces) line(`  Namespace:    ${ns.kind}: prefix "${ns.prefix}", delimiter "${ns.delimiter}"`);
  line(`  Folders:      ${i.folders}`);
  line(`  Quota:        ${quotaText(i.quota)}`);
  line('  Capabilities:');
  for (const c of i.capabilities) {
    const when = c.preAuth && c.postAuth ? 'before and after login' : c.preAuth ? 'before login only' : 'after login';
    line(`    ${c.name.padEnd(24)} ${when}${c.rfc ? `, ${c.rfc}` : ''}${c.description ? ` – ${c.description}` : ''}${c.use ? ` Mailfish: ${c.use}` : ''}`);
  }
  if (i.unknownCapabilities.length) line(`  Not known to Mailfish: ${i.unknownCapabilities.join(', ')}`);
  line();

  const s = report.smtp;
  line(`SMTP  ${s.host}:${s.port}  (${SECURITY_LABEL[s.security] ?? s.security})`);
  if (s.error) line(`  Error:        ${s.error}`);
  if (s.greeting) line(`  Greeting:     ${s.greeting}`);
  out.push(tlsText(s.tls).trimEnd());
  line(`  Timings:      connect ${s.timings.connect} ms, TLS ${s.timings.tls} ms, login ${s.timings.login} ms`);
  if (s.authMechanisms.length) line(`  Login with:   ${s.authMechanisms.join(', ')}`);
  if (s.maxSizeKb) line(`  Largest message: ${formatBytes(s.maxSizeKb * 1024)}`);
  line('  Extensions:');
  for (const e of s.extensions) line(`    ${e.name.padEnd(24)} ${e.value}${e.description ? ` – ${e.description}` : ''}`);
  line();

  line('DNS');
  out.push(dnsText(report.dns));
  return out.join('\r\n');
}

/* ------------------------------------------------------------------ */
/* Pieces                                                               */
/* ------------------------------------------------------------------ */

function Timings({ timings }: { timings: Record<string, number> }) {
  const labels: Record<string, string> = { connect: 'Connect', tls: 'TLS handshake', login: 'Login', list: 'Folder list', select: 'Open inbox' };
  const entries = Object.entries(timings);
  const max = Math.max(1, ...entries.map(([, v]) => v));
  return (
    <div className="dev-timings">
      {entries.map(([key, value]) => (
        <div key={key} className="dev-timing">
          <span className="dev-timing-label">{labels[key] ?? key}</span>
          <span className="dev-timing-track">
            <span className={cx('dev-timing-fill', value > 3000 ? 'is-slow' : value > 1000 && 'is-medium')} style={{ width: `${Math.max(value > 0 ? 2 : 0, (value / max) * 100)}%` }} />
          </span>
          <span className="dev-timing-value mono">{value > 0 ? `${value} ms` : '–'}</span>
        </div>
      ))}
    </div>
  );
}

function Yes({ on }: { on: boolean }) {
  return on ? <Check size={14} className="text-success" aria-label="yes" /> : <Minus size={14} className="text-muted" aria-label="no" />;
}

function Capabilities({ capabilities, unknown }: { capabilities: CapabilityInfo[]; unknown: string[] }) {
  const [query, setQuery] = useState('');
  const [usedOnly, setUsedOnly] = useState(false);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return capabilities.filter((c) => (!usedOnly || !!c.use) && (!q || c.name.toLowerCase().includes(q) || c.description.toLowerCase().includes(q) || c.use.toLowerCase().includes(q) || c.rfc.toLowerCase().includes(q)));
  }, [capabilities, query, usedOnly]);
  const used = capabilities.filter((c) => c.use).length;
  return (
    <>
      <div className="dev-bar">
        <TextInput className="dev-bar-search" leading={<Search size={14} />} placeholder="Find a capability" value={query} onChange={(e) => setQuery(e.target.value)} />
        <button type="button" className={cx('dev-chip', usedOnly && 'is-active')} onClick={() => setUsedOnly((v) => !v)} title="Show only what Mailfish makes use of">
          Used by Mailfish · {used}
        </button>
        <span className="toolbar-spacer" />
        <span className="text-muted">
          {shown.length} of {capabilities.length}
        </span>
      </div>
      <div className="table dev-table">
        <div className="table-head dev-cap-grid">
          <span>Capability</span>
          <span title="Announced before the login">Before</span>
          <span title="Announced after the login">After</span>
          <span>Defined in</span>
          <span>What it is</span>
          <span>What Mailfish does with it</span>
        </div>
        {shown.map((c) => (
          <div key={c.name} className="table-row dev-cap-grid">
            <span className="mono dev-cap-name">{c.name}</span>
            <span>
              <Yes on={c.preAuth} />
            </span>
            <span>
              <Yes on={c.postAuth} />
            </span>
            <span className="text-muted">{c.rfc || '–'}</span>
            <span>{c.description || <span className="text-muted">–</span>}</span>
            <span>{c.use || <span className="text-muted">Not used</span>}</span>
          </div>
        ))}
        {!shown.length && <div className="dev-table-empty">Nothing matches.</div>}
      </div>
      {unknown.length > 0 && (
        <div className="dev-unknown">
          <span className="text-muted">Announced by the server, not known to Mailfish:</span>
          {unknown.map((name) => (
            <span key={name} className="dev-tag mono">
              {name}
            </span>
          ))}
        </div>
      )}
    </>
  );
}

function Mechanisms({ list }: { list: string[] }) {
  if (!list.length) return <span className="text-muted">none announced</span>;
  return (
    <span className="dev-tags">
      {list.map((name) => (
        <span key={name} className="dev-tag mono">
          {name}
        </span>
      ))}
    </span>
  );
}

function LiveStatus({ account, status }: { account: PublicAccount; status: AccountStatus | undefined }) {
  const [showAll, setShowAll] = useState(false);
  const tone = !status ? 'neutral' : status.state === 'online' ? 'success' : status.state === 'error' ? 'danger' : status.state === 'offline' ? 'neutral' : 'warn';
  const capabilities = status?.capabilities ?? [];
  return (
    <Section
      title="The connection right now"
      description="What the running session of this account knows – it changes while you watch."
      actions={
        <Button size="sm" icon={<PlugZap size={14} />} disabled={!account.enabled} onClick={() => void rpc('accounts.connect', account.id).catch(reportError)}>
          Reconnect
        </Button>
      }
    >
      <dl className="detail-list detail-compact dev-facts">
        <Fact label="State">
          <span className="dev-inline">
            <Badge tone={tone}>{!account.enabled ? 'Switched off' : status ? STATE_LABEL[status.state] : 'Unknown'}</Badge>
            {status?.detail && <span className="text-muted">{status.detail}</span>}
            {status && typeof status.progress === 'number' && <span className="text-muted">{Math.round(status.progress * 100)} %</span>}
          </span>
        </Fact>
        <Fact label="Last check">{status?.lastSyncAt ? `${relativeMs(status.lastSyncAt)} (${formatIso(new Date(status.lastSyncAt).toISOString())})` : 'never'}</Fact>
        <Fact label="Encryption">{status?.tls ? <span className="mono">{`${status.tls.protocol} · ${status.tls.cipher}${status.tls.pinned ? ' · pinned certificate' : ''}`}</span> : <span className="text-muted">no connection</span>}</Fact>
        {status?.serverId && (
          <Fact label="Server ID" mono>
            {Object.entries(status.serverId)
              .map(([k, v]) => `${k}=${v}`)
              .join(', ')}
          </Fact>
        )}
        <Fact label="Mailbox space">{quotaText(status?.quota ?? null)}</Fact>
        <Fact label={`Capabilities (${capabilities.length})`}>
          {capabilities.length ? (
            <span className="dev-tags">
              {(showAll ? capabilities : capabilities.slice(0, 14)).map((name) => (
                <span key={name} className="dev-tag mono">
                  {name}
                </span>
              ))}
              {capabilities.length > 14 && (
                <button type="button" className="dev-link" onClick={() => setShowAll((v) => !v)}>
                  {showAll ? 'Show fewer' : `${capabilities.length - 14} more`}
                </button>
              )}
            </span>
          ) : (
            <span className="text-muted">not connected yet</span>
          )}
        </Fact>
      </dl>
    </Section>
  );
}

function ReportBody({ report }: { report: ServerReport }) {
  const i = report.imap;
  const s = report.smtp;
  return (
    <>
      <Section title="Findings" description={`Checked ${formatIso(report.generatedAt)}. Problems first.`}>
        <div className="dev-findings">
          {report.findings.map((finding, index) => (
            <div key={index} className={cx('dev-finding', `is-${finding.level}`)}>
              <LevelIcon level={finding.level} />
              <span>{finding.text}</span>
            </div>
          ))}
          {!report.findings.length && <div className="text-muted">Nothing to remark.</div>}
        </div>
      </Section>

      <Section title={`IMAP – ${i.host}:${i.port}`} description="The server your mail is read from.">
        {i.error && (
          <Notice tone="danger" title="The check stopped early">
            {i.error}
          </Notice>
        )}
        <div className="dev-columns">
          <div>
            <h4 className="dev-subtitle">Connection</h4>
            <dl className="detail-list detail-compact dev-facts">
              <Fact label="Security">{SECURITY_LABEL[i.security] ?? i.security}</Fact>
              <Fact label="Greeting" mono>
                {i.greeting || '–'}
              </Fact>
              {i.serverId && (
                <Fact label="Server ID" mono>
                  {Object.entries(i.serverId)
                    .map(([k, v]) => `${k}=${v}`)
                    .join(', ')}
                </Fact>
              )}
              <Fact label="Login with">
                <Mechanisms list={i.authMechanisms} />
              </Fact>
              <Fact label="Folders">{i.folders}</Fact>
              <Fact label="Mailbox space">{quotaText(i.quota)}</Fact>
              {i.namespaces.map((ns, index) => (
                <Fact key={index} label={`Namespace (${ns.kind})`}>
                  <span className="mono">
                    prefix "{ns.prefix}" · delimiter "{ns.delimiter}"
                  </span>
                </Fact>
              ))}
            </dl>
            <h4 className="dev-subtitle">Timings</h4>
            <Timings timings={i.timings} />
          </div>
          <div>
            <h4 className="dev-subtitle">Encryption and certificate</h4>
            <TlsFacts tls={i.tls} security={i.security} />
          </div>
        </div>
        <h4 className="dev-subtitle">Capabilities ({i.capabilities.length})</h4>
        <Capabilities capabilities={i.capabilities} unknown={i.unknownCapabilities} />
      </Section>

      <Section title={`SMTP – ${s.host}:${s.port}`} description="The server your mail is sent through.">
        {s.error && (
          <Notice tone="danger" title="The check stopped early">
            {s.error}
          </Notice>
        )}
        <div className="dev-columns">
          <div>
            <h4 className="dev-subtitle">Connection</h4>
            <dl className="detail-list detail-compact dev-facts">
              <Fact label="Security">{SECURITY_LABEL[s.security] ?? s.security}</Fact>
              <Fact label="Greeting" mono>
                {s.greeting || '–'}
              </Fact>
              <Fact label="Login with">
                <Mechanisms list={s.authMechanisms} />
              </Fact>
              <Fact label="Largest message">{s.maxSizeKb ? `${formatBytes(s.maxSizeKb * 1024)} – attachments grow by about a third on the way` : 'not announced'}</Fact>
            </dl>
            <h4 className="dev-subtitle">Timings</h4>
            <Timings timings={s.timings} />
          </div>
          <div>
            <h4 className="dev-subtitle">Encryption and certificate</h4>
            <TlsFacts tls={s.tls} security={s.security} />
          </div>
        </div>
        <h4 className="dev-subtitle">Extensions ({s.extensions.length})</h4>
        <div className="table dev-table">
          <div className="table-head dev-ext-grid">
            <span>Extension</span>
            <span>Value</span>
            <span>What it is</span>
          </div>
          {s.extensions.map((e) => (
            <div key={e.name} className="table-row dev-ext-grid">
              <span className="mono dev-cap-name">{e.name}</span>
              <span className="mono">{e.value || <span className="text-muted">–</span>}</span>
              <span>{e.description || <span className="text-muted">–</span>}</span>
            </div>
          ))}
          {!s.extensions.length && <div className="dev-table-empty">The server announced no extensions.</div>}
        </div>
      </Section>

      <Section title="DNS of the mail domain" description="What the domain of the address publishes about its mail: who receives it, who may send it and how forgeries are treated.">
        <DnsTable records={report.dns} />
      </Section>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* The tab                                                              */
/* ------------------------------------------------------------------ */

export function ReportTab({ account }: { account: PublicAccount | undefined }) {
  const state = useDev((s) => (account ? s.reports[account.id] : undefined));
  const status = useApp((s) => (account ? s.statuses[account.id] : undefined));

  if (!account) {
    return (
      <div className="dev-scroll">
        <EmptyState icon={<ServerCog size={30} />} title="No mail account yet">
          Add an account in the settings. Its servers can then be examined here.
        </EmptyState>
      </div>
    );
  }

  const report = state?.report ?? null;
  const loading = state?.loading ?? false;
  const name = `mailfish-server-report-${account.imap.host}-${fileStamp()}`;
  return (
    <div className="dev-scroll">
      <div className="dev-inner">
        <div className="dev-bar dev-bar-top">
          <Button variant="primary" icon={loading ? undefined : report ? <RefreshCw size={15} /> : <Play size={15} />} loading={loading} onClick={() => void runReport(account.id)}>
            {loading ? 'Examining the servers…' : report ? 'Run again' : 'Run report'}
          </Button>
          <span className="text-muted dev-bar-hint">Connects to the IMAP and SMTP server of this account with its saved settings, logs in, asks what they offer and looks up the DNS records of the domain. Nothing is changed on the server.</span>
          <span className="toolbar-spacer" />
          <Button icon={<ClipboardCopy size={15} />} disabled={!report} onClick={() => report && void copyText(reportText(report, account), 'Report copied')}>
            Copy as text
          </Button>
          <Button
            icon={<Download size={15} />}
            disabled={!report}
            onClick={(event) =>
              report &&
              showMenuAt(event.currentTarget, [
                { label: 'Save as text…', onClick: () => void saveText('Save server report', `${name}.txt`, [{ name: 'Text file', extensions: ['txt'] }], reportText(report, account)) },
                { label: 'Save as JSON…', onClick: () => void saveText('Save server report', `${name}.json`, [{ name: 'JSON', extensions: ['json'] }], JSON.stringify(report, null, 2)) },
              ])
            }
          >
            Save
          </Button>
        </div>

        {state?.error && (
          <Notice tone="danger" title="The report could not be made">
            {state.error}
          </Notice>
        )}

        <LiveStatus account={account} status={status} />

        {loading && !report && (
          <div className="dev-waiting">
            <Spinner size={18} />
            <span>Talking to {account.imap.host}… this takes a few seconds. You can follow every line in the protocol log.</span>
          </div>
        )}
        {report && <ReportBody report={report} />}
        {!report && !loading && !state?.error && (
          <EmptyState icon={<ServerCog size={30} />} title="See what the server can do">
            The report lists every IMAP capability and SMTP extension the server announces, says what Mailfish uses it for, shows the certificate and the speed of each step, and checks the DNS records that protect the domain against forged mail.
          </EmptyState>
        )}
      </div>
    </div>
  );
}

export function accountOptions(accounts: PublicAccount[]) {
  return accounts.map((a) => (
    <option key={a.id} value={a.id}>
      {a.name || a.email}
    </option>
  ));
}

export function AccountSelect({ accounts, value, onChange, allowAll }: { accounts: PublicAccount[]; value: string; onChange: (id: string) => void; allowAll?: string }) {
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)} disabled={!accounts.length && !allowAll}>
      {allowAll && <option value="">{allowAll}</option>}
      {accountOptions(accounts)}
    </Select>
  );
}
