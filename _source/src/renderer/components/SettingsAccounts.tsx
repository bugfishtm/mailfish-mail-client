/*
 * Mailfish – settings: the mail accounts.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { ArrowDown, ArrowUp, Ellipsis, Import, Mail, Pencil, Plug, PlugZap, Plus, RefreshCw, ShieldAlert, ShieldCheck, Trash2, Unplug } from 'lucide-react';
import type { AccountConnectionState, AccountInput, AccountStatus, ConnectionSecurity, PublicAccount } from '../../shared/types';
import { rpc } from '../api';
import { confirmDialog } from '../dialogs';
import { app, useApp } from '../store';
import { cx, formatBytes, formatIso, relativeMs } from '../util';
import { openAccountEditor } from './AccountEditor';
import { guard } from './SettingsParts';
import { openThunderbirdImport } from './ThunderbirdImport';
import { Badge, Button, EmptyState, IconButton, Section, Toggle, showMenuAt } from './ui';

type Tone = 'neutral' | 'accent' | 'success' | 'warn' | 'danger';

const STATES: Record<AccountConnectionState, { label: string; tone: Tone }> = {
  online: { label: 'Connected', tone: 'success' },
  syncing: { label: 'Synchronising', tone: 'accent' },
  connecting: { label: 'Connecting', tone: 'accent' },
  offline: { label: 'Not connected', tone: 'neutral' },
  error: { label: 'Problem', tone: 'danger' },
  'needs-password': { label: 'Password needed', tone: 'warn' },
  'needs-trust': { label: 'Certificate not trusted', tone: 'warn' },
};

const SECURITY: Record<ConnectionSecurity, string> = { tls: 'TLS', starttls: 'STARTTLS', none: 'not encrypted' };

/** What the server can do, and what Mailfish does when it cannot. */
const FEATURES: { caps: string[]; label: string; has: string; lacks: string }[] = [
  { caps: ['IDLE'], label: 'Push', has: 'IDLE: new mail shows up the moment the server receives it.', lacks: 'No IDLE: Mailfish looks for new mail at the interval set for the account.' },
  { caps: ['CONDSTORE', 'QRESYNC'], label: 'Quick sync', has: 'CONDSTORE: only what changed since the last look is compared.', lacks: 'No CONDSTORE: the flags of all messages are compared on every check.' },
  { caps: ['MOVE'], label: 'Move', has: 'MOVE: messages are moved in one step.', lacks: 'No MOVE: moving is done as copy, then delete.' },
  { caps: ['SPECIAL-USE'], label: 'Special folders', has: 'SPECIAL-USE: the server says which folders are Sent, Drafts, Trash and Junk.', lacks: 'No SPECIAL-USE: these folders are recognised by name. You can set them in the account.' },
  { caps: ['UIDPLUS'], label: 'UIDPLUS', has: 'UIDPLUS: saved drafts and sent copies are found again without searching.', lacks: 'No UIDPLUS: saved drafts are looked up by their message id.' },
  { caps: ['QUOTA'], label: 'Quota', has: 'QUOTA: the server reports how much space is used.', lacks: 'No QUOTA: the server does not say how much space is used.' },
];

/** Everything of an account except the passwords, which stay as they are. */
function toInput(account: PublicAccount, patch: Partial<AccountInput> = {}): AccountInput {
  return {
    id: account.id,
    name: account.name,
    email: account.email,
    color: account.color,
    enabled: account.enabled,
    imap: { host: account.imap.host, port: account.imap.port, security: account.imap.security, username: account.imap.username },
    smtp: { host: account.smtp.host, port: account.smtp.port, security: account.smtp.security, username: account.smtp.username, sameAsImap: account.smtp.sameAsImap, noAuth: account.smtp.noAuth },
    identities: account.identities,
    defaultIdentityId: account.defaultIdentityId,
    special: account.special,
    sync: account.sync,
    saveSent: account.saveSent,
    deleteMode: account.deleteMode,
    ...patch,
  };
}

async function deleteAccount(account: PublicAccount): Promise<void> {
  const ok = await confirmDialog({
    title: `Remove "${account.name || account.email}" from Mailfish?`,
    message: 'The account settings, the saved password and the local copies of its messages are removed from this computer.',
    detail: 'Nothing is deleted on the mail server: all messages and folders stay there, and you can add the account again at any time.',
    confirmLabel: 'Remove account',
    danger: true,
  });
  if (!ok) return;
  await guard(async () => {
    await rpc('accounts.delete', account.id);
    app().toast('success', `${account.name || account.email} was removed. The mail on the server was not touched.`);
  });
}

function TlsLine({ status }: { status: AccountStatus }) {
  const tls = status.tls;
  if (!tls || !tls.protocol) return null;
  const until = tls.validTo ? formatIso(tls.validTo).split(/,?\s/)[0] : '';
  return (
    <div className="set-account-line" title={`${tls.cipher}\nFingerprint (SHA-256): ${tls.fingerprint256}${tls.altNames ? `\nNames: ${tls.altNames}` : ''}`}>
      {tls.authorized || tls.pinned ? <ShieldCheck size={13} className="text-success" /> : <ShieldAlert size={13} className="text-warn" />}
      <span>
        {tls.protocol.replace('TLSv', 'TLS ')} · certificate for {tls.subject || 'unknown'}
        {tls.issuer ? ` from ${tls.issuer}` : ''}
        {until ? `, valid until ${until}` : ''}
        {tls.pinned ? ' · trusted by you (pinned)' : ''}
      </span>
    </div>
  );
}

function AccountCard({ account, index, count, ids }: { account: PublicAccount; index: number; count: number; ids: string[] }) {
  const status = useApp((s) => s.statuses[account.id]);
  const state = account.enabled ? (status?.state ?? 'offline') : 'offline';
  const info = STATES[state];
  const live = state === 'online' || state === 'syncing' || state === 'connecting';
  const problem = state === 'error' || state === 'needs-password' || state === 'needs-trust';
  const caps = new Set(status?.capabilities ?? []);
  const plain = account.imap.security === 'none' || account.smtp.security === 'none';

  const move = (delta: number) => {
    const next = [...ids];
    const [id] = next.splice(index, 1);
    next.splice(index + delta, 0, id);
    void guard(() => rpc('accounts.reorder', next));
  };

  return (
    <div className={cx('set-account', !account.enabled && 'is-off')}>
      <span className="set-account-mark" style={{ background: account.color }}>
        <Mail size={19} />
      </span>
      <div className="set-account-main">
        <div className="set-account-title">
          <span>{account.name || account.email}</span>
          {account.enabled ? <Badge tone={info.tone}>{info.label}</Badge> : <Badge>Switched off</Badge>}
          {plain && <Badge tone="danger">Not encrypted</Badge>}
        </div>
        <div className="set-account-line">
          <span>
            {account.email}
            {account.identities.length > 1 ? ` · ${account.identities.length} identities` : ''}
          </span>
        </div>
        <div className="set-account-line mono">
          <span>
            IMAP {account.imap.host}:{account.imap.port} ({SECURITY[account.imap.security]}) · SMTP {account.smtp.host}:{account.smtp.port} ({SECURITY[account.smtp.security]})
          </span>
        </div>
        {account.enabled && status && live && <TlsLine status={status} />}
        {account.enabled && status && problem && status.detail && <div className={cx('set-account-error', state !== 'error' && 'is-warn')}>{status.detail}</div>}
        {account.enabled && status && (state === 'syncing' || state === 'connecting') && status.detail && (
          <div className="set-account-line">
            <span>
              {status.detail}
              {status.progress != null ? ` (${Math.round(status.progress * 100)} %)` : ''}
            </span>
          </div>
        )}
        {account.enabled && caps.size > 0 && (
          <div className="set-chips">
            {FEATURES.map((feature) => {
              const has = feature.caps.some((c) => caps.has(c));
              return (
                <span key={feature.label} className={cx('set-chip', !has && 'is-off')} title={has ? feature.has : feature.lacks}>
                  {feature.label}
                </span>
              );
            })}
          </div>
        )}
        {account.enabled && status && (status.lastSyncAt || status.quota) && (
          <div className="set-account-line">
            <span>
              {status.lastSyncAt ? `Last checked ${relativeMs(status.lastSyncAt)}` : ''}
              {status.lastSyncAt && status.quota ? ' · ' : ''}
              {status.quota ? `${formatBytes(status.quota.usedKb * 1024)} of ${formatBytes(status.quota.limitKb * 1024)} used on the server` : ''}
              {status.serverId?.name ? ` · server: ${status.serverId.name}${status.serverId.version ? ` ${status.serverId.version}` : ''}` : ''}
            </span>
          </div>
        )}
      </div>
      <div className="set-account-actions">
        <Toggle checked={account.enabled} label={account.enabled ? 'Switch this account off' : 'Switch this account on'} onChange={(enabled) => void guard(() => rpc('accounts.save', toInput(account, { enabled })))} />
        <IconButton size="sm" icon={<ArrowUp size={14} />} label="Move up" disabled={index === 0} onClick={() => move(-1)} />
        <IconButton size="sm" icon={<ArrowDown size={14} />} label="Move down" disabled={index === count - 1} onClick={() => move(1)} />
        {account.enabled && !live && (
          <Button size="sm" icon={<PlugZap size={13} />} onClick={() => void guard(() => rpc('accounts.connect', account.id))}>
            {problem ? 'Try again' : 'Connect'}
          </Button>
        )}
        <Button size="sm" icon={<Pencil size={13} />} onClick={() => openAccountEditor(account.id)}>
          Edit
        </Button>
        <IconButton
          size="sm"
          icon={<Ellipsis size={15} />}
          label="More"
          onClick={(event) =>
            showMenuAt(event.currentTarget, [
              { label: 'Check for new mail', icon: <RefreshCw size={14} />, disabled: !account.enabled, onClick: () => void guard(() => rpc('folders.sync', account.id, null)) },
              live
                ? { label: 'Disconnect', icon: <Unplug size={14} />, onClick: () => void guard(() => rpc('accounts.disconnect', account.id)) }
                : { label: 'Connect', icon: <PlugZap size={14} />, disabled: !account.enabled, onClick: () => void guard(() => rpc('accounts.connect', account.id)) },
              { label: 'Edit…', icon: <Pencil size={14} />, onClick: () => openAccountEditor(account.id) },
              { separator: true },
              { label: 'Remove account…', icon: <Trash2 size={14} />, danger: true, onClick: () => void deleteAccount(account) },
            ])
          }
        />
      </div>
    </div>
  );
}

export function AccountsSettings() {
  const accounts = useApp((s) => s.data.accounts);
  const sorted = [...accounts].sort((a, b) => a.position - b.position);
  const ids = sorted.map((a) => a.id);
  return (
    <>
      <Section
        title="Mail accounts"
        description="Mailfish works with any mail server that speaks IMAP. Passwords are kept in the encrypted vault and are never shown again without your master password."
        actions={
          <div className="button-row">
            <Button size="sm" icon={<Import size={14} />} title="Accounts, signatures, address books, tags and filters" onClick={openThunderbirdImport}>
              Import from Thunderbird…
            </Button>
            <Button size="sm" variant="primary" icon={<Plus size={14} />} onClick={() => openAccountEditor()}>
              Add account
            </Button>
          </div>
        }
      >
        {sorted.length ? (
          sorted.map((account, index) => <AccountCard key={account.id} account={account} index={index} count={sorted.length} ids={ids} />)
        ) : (
          <EmptyState
            icon={<Plug size={30} />}
            title="No mail account yet"
            action={
              <Button variant="primary" icon={<Plus size={15} />} onClick={() => openAccountEditor()}>
                Add your first account
              </Button>
            }
          >
            Enter your e-mail address and password. Mailfish looks up the servers, tests the connection and shows you what it found before anything is saved.
          </EmptyState>
        )}
      </Section>
      {sorted.length > 0 && (
        <Section title="Good to know">
          <ul className="set-bullets">
            <li>The coloured chips show what the server supports. A crossed-out chip is not an error – hover over it to see what Mailfish does instead.</li>
            <li>Switching an account off closes its connections. What was already downloaded stays on this computer until you clear it under “Storage”.</li>
            <li>The order here is the order of the accounts in the folder list.</li>
            <li>Signatures, sender names and additional addresses (identities) are part of each account – choose “Edit”.</li>
          </ul>
        </Section>
      )}
    </>
  );
}
