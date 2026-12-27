/*
 * Mailfish – developer tools: one message taken apart (authentication, route, headers, MIME parts, source, filters).
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 *
 * Everything here is shown as text. Nothing of the message is rendered or executed.
 */
import { Check, ChevronDown, ChevronRight, ClipboardCopy, Download, FileSearch, Lock, LockOpen, Search, X } from 'lucide-react';
import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { FilterTrace, HeaderLine, MessageAnalysis, MessageRef, MimeNode, ReceivedHop } from '../../shared/types';
import { errorText, rpc } from '../api';
import { reportError } from '../dialogs';
import { app } from '../store';
import { cx, formatBytes, formatDuration, formatTime, plural } from '../util';
import { Fact, Highlight, copyText, verdictTone } from './DevParts';
import { Badge, Button, Checkbox, EmptyState, Modal, Notice, Segmented, Spinner, TextInput } from './ui';

type Tab = 'summary' | 'headers' | 'structure' | 'source' | 'filters';

function header(headers: HeaderLine[], name: string): string {
  const wanted = name.toLowerCase();
  return headers.find((h) => h.name.toLowerCase() === wanted)?.value ?? '';
}

const AUTH_ORDER = ['spf', 'dkim', 'dmarc', 'arc', 'bimi'];

const AUTH_EXPLAIN: Record<string, string> = {
  spf: 'Was the sending server allowed to send mail for the domain of the envelope sender?',
  dkim: 'Is the signature of the sending domain intact, so that the message was not changed on the way?',
  dmarc: 'Does SPF or DKIM match the domain shown in "From", as the owner of that domain demands?',
  arc: 'Seal of a forwarding server that vouches for the checks it made before passing the message on.',
  bimi: 'Whether the sender may show a verified brand logo.',
  auth: 'The sender logged in to the server that accepted the message.',
  iprev: 'Do the IP address of the sending server and its name point to each other?',
};

/* ------------------------------------------------------------------ */
/* Summary                                                              */
/* ------------------------------------------------------------------ */

function countParts(node: MimeNode | null): number {
  return node ? 1 + node.children.reduce((n, child) => n + countParts(child), 0) : 0;
}

function Route({ hops }: { hops: ReceivedHop[] }) {
  const [raw, setRaw] = useState<number | null>(null);
  if (!hops.length) return <div className="text-muted">The message carries no "Received" lines, so its way cannot be shown.</div>;
  const timed = hops.filter((h) => h.time);
  const total = timed.length > 1 ? Math.max(0, Math.round((timed[timed.length - 1].time - timed[0].time) / 1000)) : 0;
  return (
    <>
      <div className="dev-route">
        {hops.map((hop, index) => (
          <div key={index} className="dev-hop">
            <div className="dev-hop-rail">
              <span className={cx('dev-hop-dot', hop.tls ? 'is-tls' : 'is-plain')} />
              {index < hops.length - 1 && <span className="dev-hop-line" />}
            </div>
            <div className="dev-hop-body">
              <div className="dev-hop-head">
                <span className="dev-hop-number">{index + 1}</span>
                <span className="mono dev-hop-servers">
                  {hop.from || <span className="text-muted">unknown</span>} <span className="text-muted">→</span> {hop.by || <span className="text-muted">unknown</span>}
                </span>
                <span className="toolbar-spacer" />
                {index > 0 && hop.time > 0 && <Badge tone={hop.delay > 600 ? 'danger' : hop.delay > 60 ? 'warn' : 'neutral'}>{hop.delay > 0 ? `+${formatDuration(hop.delay)}` : 'at once'}</Badge>}
              </div>
              <div className="dev-hop-meta">
                <span className={cx('dev-inline', hop.tls ? 'text-success' : 'text-muted')} title={hop.tls ? 'This hop says the message was passed on over an encrypted connection' : 'This hop does not mention encryption'}>
                  {hop.tls ? <Lock size={12} /> : <LockOpen size={12} />}
                  {hop.tls ? 'encrypted' : 'no sign of encryption'}
                </span>
                {hop.with && <span className="mono">{hop.with}</span>}
                <span>{hop.time ? formatTime(Math.floor(hop.time / 1000), true) : 'no readable time'}</span>
                <button type="button" className="dev-link" onClick={() => setRaw(raw === index ? null : index)}>
                  {raw === index ? 'Hide the line' : 'Show the line'}
                </button>
              </div>
              {raw === index && <pre className="dev-hop-raw mono">{hop.raw}</pre>}
            </div>
          </div>
        ))}
      </div>
      <p className="dev-footnote">
        Oldest hop first. {plural(hops.length, 'hop')}
        {total > 0 ? `, ${formatDuration(total)} from the first to the last` : ''}. Every server writes its own line and uses its own clock; lines below the first server you trust can be made up by the sender.
      </p>
    </>
  );
}

function Summary({ analysis }: { analysis: MessageAnalysis }) {
  const h = analysis.headers;
  const auth = useMemo(
    () =>
      [...analysis.auth].sort((a, b) => {
        const ia = AUTH_ORDER.indexOf(a.method);
        const ib = AUTH_ORDER.indexOf(b.method);
        return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
      }),
    [analysis.auth],
  );
  return (
    <div className="dev-analysis-pane">
      <dl className="detail-list detail-compact dev-facts">
        <Fact label="Subject">{header(h, 'subject') || <span className="text-muted">(none)</span>}</Fact>
        <Fact label="From" mono>
          {header(h, 'from') || '–'}
        </Fact>
        <Fact label="To" mono>
          {header(h, 'to') || '–'}
        </Fact>
        <Fact label="Date" mono>
          {header(h, 'date') || '–'}
        </Fact>
        <Fact label="Message-ID" mono>
          {header(h, 'message-id') || '–'}
        </Fact>
        <Fact label="Size">
          {formatBytes(analysis.size)} · {plural(h.length, 'header line')} · {plural(countParts(analysis.structure), 'MIME part')}
        </Fact>
      </dl>

      <h4 className="dev-subtitle">Is the sender who they claim to be?</h4>
      {auth.length ? (
        <div className="dev-auth">
          {auth.map((entry, index) => (
            <div key={index} className="dev-auth-card">
              <div className="dev-auth-head">
                <span className="dev-auth-method">{entry.method.toUpperCase()}</span>
                <Badge tone={verdictTone(entry.result)}>{entry.result}</Badge>
              </div>
              {AUTH_EXPLAIN[entry.method] && <div className="dev-auth-explain">{AUTH_EXPLAIN[entry.method]}</div>}
              {entry.detail && <div className="dev-auth-detail mono">{entry.detail}</div>}
            </div>
          ))}
        </div>
      ) : (
        <Notice>The receiving server recorded no authentication results for this message (no "Authentication-Results" or "Received-SPF" header).</Notice>
      )}
      <p className="dev-footnote">These checks were made by the mail server that received the message and written into its headers. Mailfish shows what the server found; it does not repeat the checks.</p>

      <h4 className="dev-subtitle">The way the message took</h4>
      <Route hops={analysis.hops} />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Headers                                                              */
/* ------------------------------------------------------------------ */

function Headers({ headers }: { headers: HeaderLine[] }) {
  const [query, setQuery] = useState('');
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? headers.filter((h) => h.name.toLowerCase().includes(q) || h.value.toLowerCase().includes(q)) : headers;
  }, [headers, query]);
  return (
    <div className="dev-analysis-pane">
      <div className="dev-bar">
        <TextInput
          className="dev-bar-search"
          autoFocus
          leading={<Search size={14} />}
          placeholder="Find a header or a value"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          trailing={
            query ? (
              <button type="button" className="input-action" title="Clear" onClick={() => setQuery('')}>
                <X size={14} />
              </button>
            ) : undefined
          }
        />
        <span className="text-muted">
          {shown.length === headers.length ? plural(headers.length, 'line') : `${shown.length} of ${headers.length} lines`} · in the order of the message, newest hop on top
        </span>
        <span className="toolbar-spacer" />
        <Button icon={<ClipboardCopy size={15} />} disabled={!shown.length} onClick={() => void copyText(shown.map((line) => `${line.name}: ${line.value}`).join('\r\n'), 'Headers copied')}>
          Copy
        </Button>
      </div>
      <div className="dev-headers">
        {shown.map((line, index) => (
          <div key={index} className="dev-header-line">
            <span className="dev-header-name mono">
              <Highlight text={line.name} query={query} />
            </span>
            <span className="dev-header-value mono">
              <Highlight text={line.value} query={query} />
            </span>
          </div>
        ))}
        {!shown.length && <div className="dev-table-empty">No header matches.</div>}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Structure                                                            */
/* ------------------------------------------------------------------ */

function flatten(node: MimeNode, depth: number, out: { node: MimeNode; depth: number }[]): { node: MimeNode; depth: number }[] {
  out.push({ node, depth });
  for (const child of node.children) flatten(child, depth + 1, out);
  return out;
}

function Structure({ structure }: { structure: MimeNode | null }) {
  const rows = useMemo(() => (structure ? flatten(structure, 0, []) : []), [structure]);
  if (!structure) return <EmptyState title="The structure could not be read">The source of the message does not follow the MIME format.</EmptyState>;
  return (
    <div className="dev-analysis-pane">
      <p className="section-intro">A message is a tree of parts: containers ("multipart") that hold the text in one or two forms, the pictures that belong to it and the attachments. The part number is what IMAP uses to fetch a single part.</p>
      <div className="table dev-table">
        <div className="table-head dev-mime-grid">
          <span>Part</span>
          <span>Type</span>
          <span>Size</span>
          <span>Encoding</span>
          <span>Charset</span>
          <span>Disposition</span>
          <span>File name</span>
        </div>
        {rows.map(({ node, depth }, index) => (
          <div key={index} className="table-row dev-mime-grid">
            <span className="mono" style={{ paddingLeft: depth * 14 }}>
              {node.part}
            </span>
            <span className={cx('mono', node.type.startsWith('multipart/') && 'text-muted')}>{node.type}</span>
            <span>{formatBytes(node.size)}</span>
            <span className="mono">{node.children.length ? <span className="text-muted">–</span> : node.encoding}</span>
            <span className="mono">{node.charset || <span className="text-muted">–</span>}</span>
            <span>{node.disposition || <span className="text-muted">–</span>}</span>
            <span className="dev-mime-file">{node.filename || <span className="text-muted">–</span>}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Source                                                               */
/* ------------------------------------------------------------------ */

function Source({ analysis, messageRef }: { analysis: MessageAnalysis; messageRef: MessageRef }) {
  const save = () =>
    void rpc('mail.saveSource', messageRef)
      .then((path) => path && app().toast('success', `Saved to ${path}`))
      .catch(reportError);
  return (
    <div className="dev-analysis-pane dev-source-pane">
      <div className="dev-bar">
        <span className="text-muted">
          The message exactly as the server delivered it · {formatBytes(analysis.size)}
          {analysis.sourceTruncated ? ' · only the first 512 KB are shown here' : ''}
        </span>
        <span className="toolbar-spacer" />
        <Button icon={<ClipboardCopy size={15} />} onClick={() => void copyText(analysis.source, analysis.sourceTruncated ? 'The part shown was copied' : 'Source copied')}>
          Copy
        </Button>
        <Button icon={<Download size={15} />} onClick={save}>
          Save as .eml
        </Button>
      </div>
      {analysis.sourceTruncated && <Notice tone="warn">This message is larger than what is shown. Save it as a file to get all of it.</Notice>}
      <pre className="dev-source mono">{analysis.source}</pre>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Filters                                                              */
/* ------------------------------------------------------------------ */

function Filters({ trace }: { trace: FilterTrace | null }) {
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  if (!trace) return <Notice>The filter rules could not be evaluated for this message.</Notice>;
  const matched = trace.rules.filter((r) => r.matched);
  const rules = all ? trace.rules : matched;
  const ratio = trace.threshold > 0 ? Math.max(0, Math.min(1, trace.score / trace.threshold)) : 0;
  const toggle = (id: string) =>
    setOpen((before) => {
      const next = new Set(before);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  return (
    <div className="dev-analysis-pane">
      <p className="section-intro">What the filter rules make of this message as it is now. Nothing is moved or changed by looking.</p>
      <div className="dev-score">
        <div className="dev-score-head">
          <Badge tone={trace.junk ? 'danger' : 'success'}>{trace.junk ? 'Treated as junk' : 'Not junk'}</Badge>
          <span>
            <strong>{trace.score}</strong> of {trace.threshold} spam points
          </span>
          <span className="text-muted">Learning filter: {trace.learned < 0 ? 'has not learned enough yet' : `${Math.round(trace.learned)} % junk`}</span>
        </div>
        <span className="dev-score-track">
          <span className={cx('dev-score-fill', trace.score >= trace.threshold && 'is-over')} style={{ width: `${ratio * 100}%` }} />
        </span>
        <ul className="dev-outcome">
          {trace.outcome.map((line, index) => (
            <li key={index}>{line}</li>
          ))}
        </ul>
      </div>

      <div className="dev-bar">
        <h4 className="dev-subtitle dev-subtitle-inline">
          {matched.length} of {plural(trace.rules.length, 'rule')} matched
        </h4>
        <span className="toolbar-spacer" />
        <Checkbox checked={all} onChange={setAll}>
          Also show the rules that did not match
        </Checkbox>
      </div>
      <div className="dev-rules">
        {rules.map((rule) => {
          const expanded = open.has(rule.ruleId) || (rule.matched && !all);
          return (
            <div key={rule.ruleId} className={cx('dev-rule', rule.matched && 'is-matched')}>
              <button type="button" className="dev-rule-head" onClick={() => toggle(rule.ruleId)}>
                {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                <span className="dev-rule-name">{rule.name}</span>
                <Badge tone={rule.matched ? 'accent' : 'neutral'}>{rule.matched ? 'matched' : 'no match'}</Badge>
                <span className="toolbar-spacer" />
                {rule.actions.length > 0 && <span className="text-muted dev-rule-actions">{rule.actions.join(' · ')}</span>}
              </button>
              {expanded && (
                <div className="dev-conditions">
                  {rule.conditions.map((c) => (
                    <Fragment key={c.id}>
                      <span className={cx('dev-condition-mark', c.matched ? 'text-success' : 'text-muted')}>{c.matched ? <Check size={13} /> : <X size={13} />}</span>
                      <span>{c.label}</span>
                      <span className="mono text-muted dev-condition-actual" title="What the rule found in the message">
                        {c.actual}
                      </span>
                    </Fragment>
                  ))}
                  {!rule.conditions.length && <span className="text-muted dev-condition-none">This rule has no conditions.</span>}
                </div>
              )}
            </div>
          );
        })}
        {!rules.length && <div className="text-muted">No rule matched this message.</div>}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* The dialog                                                           */
/* ------------------------------------------------------------------ */

function AnalysisModal({ messageRef, onClose }: { messageRef: MessageRef; onClose: () => void }) {
  const [analysis, setAnalysis] = useState<MessageAnalysis | null>(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<Tab>('summary');

  useEffect(() => {
    let alive = true;
    rpc('mail.analyse', messageRef)
      .then((result) => alive && setAnalysis(result))
      .catch((err) => alive && setError(errorText(err)));
    return () => {
      alive = false;
    };
  }, [messageRef]);

  let body: ReactNode;
  if (error) body = <Notice tone="danger" title="The message could not be analysed">{error}</Notice>;
  else if (!analysis) {
    body = (
      <div className="dev-waiting">
        <Spinner size={18} />
        <span>Reading the message…</span>
      </div>
    );
  } else if (tab === 'summary') body = <Summary analysis={analysis} />;
  else if (tab === 'headers') body = <Headers headers={analysis.headers} />;
  else if (tab === 'structure') body = <Structure structure={analysis.structure} />;
  else if (tab === 'source') body = <Source analysis={analysis} messageRef={messageRef} />;
  else body = <Filters trace={analysis.filterTrace} />;

  const subject = analysis ? header(analysis.headers, 'subject') : '';
  return (
    <Modal title={subject ? `Message analysis – ${subject}` : 'Message analysis'} icon={<FileSearch size={17} />} large bodyClassName="dev-analysis" onClose={onClose} footer={<Button onClick={onClose}>Close</Button>}>
      <div className="dev-analysis-tabs">
        <Segmented<Tab>
          value={tab}
          onChange={setTab}
          options={[
            { value: 'summary', label: 'Summary', title: 'Authentication and the way the message took' },
            { value: 'headers', label: analysis ? `Headers (${analysis.headers.length})` : 'Headers' },
            { value: 'structure', label: 'Structure', title: 'The MIME parts' },
            { value: 'source', label: 'Source' },
            { value: 'filters', label: 'Filters', title: 'What the filter rules make of it' },
          ]}
        />
      </div>
      {body}
    </Modal>
  );
}

/** Opens the developer view of one message. */
export function openAnalysis(ref: MessageRef): void {
  app().openModal((close) => <AnalysisModal messageRef={ref} onClose={close} />);
}
