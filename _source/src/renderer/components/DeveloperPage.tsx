/*
 * Mailfish – the developer tools of the advanced mode: server report, protocol log, raw consoles
 * and a DNS check – for testing mail servers and seeing exactly what they say.
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import '../styles/developer.css';
import { FlaskConical, Globe, ScrollText, ServerCog, SquareTerminal } from 'lucide-react';
import { useEffect } from 'react';
import { useApp, useMail } from '../store';
import { ConsoleTab } from './DevConsole';
import { DnsTab } from './DevDns';
import { ReportTab } from './DevReport';
import { useDev, wireDev, loadTrace, type DevTab } from './DevStore';
import { TraceTab } from './DevTrace';
import { Segmented, Select } from './ui';

export { openAnalysis } from './DevAnalysis';

export function DeveloperPage() {
  const accounts = useApp((s) => s.data.accounts);
  const tab = useDev((s) => s.tab);
  const chosen = useDev((s) => s.accountId);
  const lines = useDev((s) => s.trace.length);
  const consoles = useDev((s) => s.consoles.filter((c) => c.state !== 'closed').length);
  const view = useMail((s) => s.view);

  // From the first visit on the log is collected, whichever tab is in front.
  useEffect(() => {
    wireDev();
    void loadTrace();
  }, []);

  // Start with the account whose folder is open in the mail view.
  const fallback = (view.kind === 'folder' && accounts.some((a) => a.id === view.accountId) ? view.accountId : accounts[0]?.id) ?? '';
  const accountId = accounts.some((a) => a.id === chosen) ? chosen : fallback;
  const account = accounts.find((a) => a.id === accountId);

  return (
    <div className="dev-page">
      <header className="dev-header">
        <div className="dev-heading">
          <span className="dev-heading-icon">
            <FlaskConical size={18} />
          </span>
          <div>
            <h1>Developer tools</h1>
            <p>See what your mail servers offer and what is said on the line.</p>
          </div>
        </div>
        <Segmented<DevTab>
          value={tab}
          onChange={(value) => useDev.setState({ tab: value })}
          options={[
            {
              value: 'report',
              title: 'Capabilities, certificates, timings and DNS of an account',
              label: (
                <span className="dev-tab-label">
                  <ServerCog size={14} /> Server report
                </span>
              ),
            },
            {
              value: 'log',
              title: 'Every line Mailfish and the servers exchange',
              label: (
                <span className="dev-tab-label">
                  <ScrollText size={14} /> Protocol log{lines > 0 && <span className="dev-tab-count">{lines > 999 ? `${Math.floor(lines / 1000)}k` : lines}</span>}
                </span>
              ),
            },
            {
              value: 'console',
              title: 'Talk to an IMAP or SMTP server by hand',
              label: (
                <span className="dev-tab-label">
                  <SquareTerminal size={14} /> Console{consoles > 0 && <span className="dev-tab-count">{consoles}</span>}
                </span>
              ),
            },
            {
              value: 'dns',
              title: 'MX, SPF, DMARC and the other mail records of a domain',
              label: (
                <span className="dev-tab-label">
                  <Globe size={14} /> DNS check
                </span>
              ),
            },
          ]}
        />
        <span className="toolbar-spacer" />
        {(tab === 'report' || tab === 'dns') && accounts.length > 0 && (
          <label className="dev-account">
            <span className="text-muted">Account</span>
            <Select value={accountId} onChange={(e) => useDev.setState({ accountId: e.target.value })}>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name || a.email}
                </option>
              ))}
            </Select>
          </label>
        )}
      </header>
      <div className="dev-body">
        {tab === 'report' && <ReportTab account={account} />}
        {tab === 'log' && <TraceTab />}
        {tab === 'console' && <ConsoleTab preferredAccount={accountId} />}
        {tab === 'dns' && <DnsTab account={account} />}
      </div>
    </div>
  );
}
