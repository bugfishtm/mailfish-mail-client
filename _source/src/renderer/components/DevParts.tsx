/*
 * Mailfish – small building blocks shared by the developer tools.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { AlertTriangle, CheckCircle2, CircleAlert, Copy, Info } from 'lucide-react';
import type { ReactNode } from 'react';
import type { TlsDetails } from '../../shared/types';
import { rpc } from '../api';
import { reportError } from '../dialogs';
import { app } from '../store';
import { cx, formatIso } from '../util';
import { Badge, IconButton } from './ui';

export type Level = 'good' | 'warn' | 'bad' | 'info';

export const LEVEL_LABEL: Record<Level, string> = { good: 'Good', warn: 'Check', bad: 'Problem', info: 'Info' };

export function LevelIcon({ level, size = 15 }: { level: Level; size?: number }) {
  if (level === 'good') return <CheckCircle2 size={size} className="text-success" />;
  if (level === 'warn') return <AlertTriangle size={size} className="text-warn" />;
  if (level === 'bad') return <CircleAlert size={size} className="text-danger" />;
  return <Info size={size} className="text-muted" />;
}

export function LevelBadge({ level }: { level: Level }) {
  return <Badge tone={level === 'good' ? 'success' : level === 'warn' ? 'warn' : level === 'bad' ? 'danger' : 'neutral'}>{LEVEL_LABEL[level]}</Badge>;
}

/** How a mail authentication result (SPF, DKIM, DMARC …) is to be read. */
export function verdictTone(result: string): 'success' | 'warn' | 'danger' | 'neutral' {
  const r = result.toLowerCase();
  if (r === 'pass' || r === 'bestguesspass') return 'success';
  if (r === 'fail' || r === 'permerror' || r === 'hardfail') return 'danger';
  if (r === 'softfail' || r === 'temperror' || r === 'neutral' || r === 'policy') return 'warn';
  return 'neutral';
}

export async function copyText(text: string, what = 'Copied'): Promise<void> {
  try {
    await rpc('clipboard.write', text, false);
    app().toast('success', `${what} to the clipboard.`);
  } catch (err) {
    reportError(err);
  }
}

/** Asks where to save and writes the text there. Resolves to the chosen path, or null. */
export async function saveText(title: string, defaultName: string, filters: { name: string; extensions: string[] }[], content: string | ((path: string) => string)): Promise<string | null> {
  try {
    const path = await rpc('dialog.save', { title, defaultPath: defaultName, filters });
    if (!path) return null;
    await rpc('dialog.writeTextFile', path, typeof content === 'function' ? content(path) : content);
    app().toast('success', `Saved to ${path}`);
    return path;
  } catch (err) {
    reportError(err);
    return null;
  }
}

export function fileStamp(): string {
  return new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
}

/** One line of a list of facts: name on the left, value on the right. */
export function Fact({ label, children, mono }: { label: ReactNode; children: ReactNode; mono?: boolean }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd className={cx(mono && 'mono')}>{children}</dd>
    </div>
  );
}

function daysUntil(iso: string): number | null {
  const time = Date.parse(iso);
  return Number.isNaN(time) ? null : Math.floor((time - Date.now()) / 86400000);
}

export function tlsTrust(tls: TlsDetails): { level: Level; text: string } {
  if (tls.pinned) return { level: 'warn', text: `Accepted because you pinned this certificate${tls.error ? ` (it does not validate: ${tls.error})` : ''}` };
  if (tls.authorized) return { level: 'good', text: 'Verified: the certificate chain is trusted and matches the server name' };
  return { level: 'bad', text: `Not verified${tls.error ? `: ${tls.error}` : ''}` };
}

/** Everything known about an encrypted connection and the certificate behind it. */
export function TlsFacts({ tls, security }: { tls: TlsDetails | null; security?: string }) {
  if (!tls) {
    return (
      <div className="dev-plain">
        <LevelIcon level={security === 'none' ? 'bad' : 'info'} />
        <span>{security === 'none' ? 'This connection is NOT encrypted. Everything, including the password, crosses the network readable.' : 'No encrypted connection was established.'}</span>
      </div>
    );
  }
  const trust = tlsTrust(tls);
  const days = daysUntil(tls.validTo);
  return (
    <dl className="detail-list detail-compact dev-facts">
      <Fact label="Protocol" mono>
        {tls.protocol || '–'}
      </Fact>
      <Fact label="Cipher" mono>
        {tls.cipher || '–'}
      </Fact>
      <Fact label="Trust">
        <span className="dev-inline">
          <LevelIcon level={trust.level} size={14} />
          <span>{trust.text}</span>
        </span>
      </Fact>
      <Fact label="Certificate for" mono>
        {tls.subject || '–'}
      </Fact>
      {tls.altNames && (
        <Fact label="Also valid for" mono>
          {tls.altNames}
        </Fact>
      )}
      <Fact label="Issued by" mono>
        {tls.issuer || '–'}
      </Fact>
      <Fact label="Valid">
        {formatIso(tls.validFrom)} – {formatIso(tls.validTo)}
        {days !== null && <span className={cx('dev-days', days < 0 ? 'text-danger' : days < 21 ? 'text-warn' : 'text-muted')}>{days < 0 ? ` · expired ${-days} days ago` : ` · ${days} days left`}</span>}
      </Fact>
      <Fact label="SHA-256">
        <span className="dev-fingerprint">
          <span className="mono">{tls.fingerprint256 || '–'}</span>
          {tls.fingerprint256 && <IconButton size="sm" icon={<Copy size={13} />} label="Copy the fingerprint" onClick={() => void copyText(tls.fingerprint256, 'Fingerprint copied')} />}
        </span>
      </Fact>
    </dl>
  );
}

export function tlsText(tls: TlsDetails | null, indent = '  '): string {
  if (!tls) return `${indent}(no TLS)\n`;
  return [
    `${indent}TLS:          ${tls.protocol} ${tls.cipher}`,
    `${indent}Trust:        ${tlsTrust(tls).text}`,
    `${indent}Certificate:  ${tls.subject}`,
    tls.altNames ? `${indent}Alt names:    ${tls.altNames}` : '',
    `${indent}Issuer:       ${tls.issuer}`,
    `${indent}Valid:        ${tls.validFrom} – ${tls.validTo}`,
    `${indent}SHA-256:      ${tls.fingerprint256}`,
  ]
    .filter(Boolean)
    .join('\n')
    .concat('\n');
}

/** Marks every place where `query` occurs in `text`. */
export function Highlight({ text, query }: { text: string; query: string }) {
  const q = query.trim().toLowerCase();
  if (!q) return <>{text}</>;
  const lower = text.toLowerCase();
  const parts: ReactNode[] = [];
  let at = 0;
  for (let n = 0; n < 200; n++) {
    const found = lower.indexOf(q, at);
    if (found < 0) break;
    if (found > at) parts.push(text.slice(at, found));
    parts.push(<mark key={found}>{text.slice(found, found + q.length)}</mark>);
    at = found + q.length;
  }
  if (at < text.length) parts.push(text.slice(at));
  return <>{parts}</>;
}

export function timeWithMillis(time: number): string {
  const d = new Date(time);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}.${String(d.getMilliseconds()).padStart(3, '0')}`;
}
