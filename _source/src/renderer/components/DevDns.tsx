/*
 * Mailfish – developer tools: the DNS records that decide how mail for a domain is delivered and protected.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { ClipboardCopy, Globe, Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { DnsRecordSet, PublicAccount } from '../../shared/types';
import { LEVEL_LABEL, LevelBadge, copyText } from './DevParts';
import { runDns, useDev } from './DevStore';
import { Button, EmptyState, Notice, TextInput } from './ui';

/** One sentence about what each kind of record is for. */
const EXPLAIN: Record<string, string> = {
  MX: 'Mail exchanger: names the servers that accept mail for the domain, lowest number first.',
  SPF: 'Sender Policy Framework: lists the servers that may send mail in the name of the domain.',
  DMARC: 'Tells receivers what to do with mail that fails SPF and DKIM, and where to send reports about it.',
  'MTA-STS': 'Strict Transport Security for mail: other servers must deliver over verified TLS.',
  'TLS-RPT': 'The address to which other servers report failed TLS deliveries.',
  SRV: 'Service record (RFC 6186): lets mail programs find the server and port by themselves.',
  A: 'The host from which mail programs fetch the settings of the domain (autoconfig).',
};

export function dnsText(records: DnsRecordSet[]): string {
  const out: string[] = [];
  for (const r of records) {
    out.push(`  ${r.type.padEnd(8)} ${r.name}  [${LEVEL_LABEL[r.verdict].toUpperCase()}] ${r.note}`);
    for (const value of r.values) out.push(`             ${value}`);
    if (!r.values.length) out.push(`             (${r.error || 'no record'})`);
  }
  return out.join('\r\n');
}

export function DnsTable({ records }: { records: DnsRecordSet[] }) {
  if (!records.length) return <div className="text-muted">No records were looked up.</div>;
  return (
    <div className="table dev-table">
      <div className="table-head dev-dns-grid">
        <span>Record</span>
        <span>Published value</span>
        <span>Verdict</span>
        <span>What it means</span>
      </div>
      {records.map((record) => (
        <div key={`${record.type}|${record.name}`} className="table-row dev-dns-grid">
          <span className="dev-dns-name">
            <span className="dev-tag mono">{record.type}</span>
            <span className="mono text-muted">{record.name}</span>
          </span>
          <span className="dev-dns-values mono">
            {record.values.length ? record.values.map((value, index) => <span key={index}>{value}</span>) : <span className="text-muted">{record.error || 'no record'}</span>}
          </span>
          <span>
            <LevelBadge level={record.verdict} />
          </span>
          <span className="dev-dns-note">
            <span>{record.note}</span>
            {EXPLAIN[record.type] && <span className="text-muted">{EXPLAIN[record.type]}</span>}
          </span>
        </div>
      ))}
    </div>
  );
}

export function DnsTab({ account }: { account: PublicAccount | undefined }) {
  const dns = useDev((s) => s.dns);
  const accountDomain = account ? account.email.slice(account.email.lastIndexOf('@') + 1) : '';
  const [domain, setDomain] = useState(dns.domain || accountDomain);

  // Another account was chosen: offer its domain, unless a different one was typed.
  useEffect(() => {
    setDomain((before) => (!before || !dns.records ? accountDomain || before : before));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountDomain]);

  const valid = /^[^\s@]*@?[a-z0-9.-]+\.[a-z0-9-]+\.?$/i.test(domain.trim());
  const check = () => {
    if (valid && !dns.loading) void runDns(domain);
  };

  return (
    <div className="dev-scroll">
      <div className="dev-inner">
        <form
          className="dev-bar dev-bar-top"
          onSubmit={(event) => {
            event.preventDefault();
            check();
          }}
        >
          <TextInput className="dev-domain" mono leading={<Globe size={14} />} placeholder="example.org" value={domain} invalid={!!domain.trim() && !valid} onChange={(e) => setDomain(e.target.value)} />
          <Button type="submit" variant="primary" icon={dns.loading ? undefined : <Search size={15} />} loading={dns.loading} disabled={!valid}>
            {dns.loading ? 'Looking up…' : 'Check'}
          </Button>
          {accountDomain && accountDomain !== domain.trim().toLowerCase() && (
            <button type="button" className="dev-link" onClick={() => setDomain(accountDomain)}>
              Use {accountDomain}
            </button>
          )}
          <span className="toolbar-spacer" />
          <Button icon={<ClipboardCopy size={15} />} disabled={!dns.records?.length} onClick={() => dns.records && void copyText(`DNS of ${dns.domain}\r\n${dnsText(dns.records)}`, 'Result copied')}>
            Copy as text
          </Button>
        </form>

        {dns.error && <Notice tone="danger">{dns.error}</Notice>}

        {dns.records?.length ? (
          <>
            <h4 className="dev-subtitle">
              Mail records of <span className="mono">{dns.domain}</span>
            </h4>
            <DnsTable records={dns.records} />
            <p className="dev-footnote">
              The look-ups go to the DNS resolver of this computer. DKIM keys are not listed: they are published under a selector that only a signed message reveals – the analysis of a received message shows whether its signature was accepted.
            </p>
          </>
        ) : (
          !dns.error &&
          !dns.loading && (
            <EmptyState icon={<Globe size={30} />} title="Check the mail set-up of a domain">
              Looks up MX, SPF, DMARC, MTA-STS, TLS reporting, the service records for automatic set-up and the autoconfig host, and says for each what it means for delivery and for protection against forged mail.
            </EmptyState>
          )
        )}
      </div>
    </div>
  );
}
