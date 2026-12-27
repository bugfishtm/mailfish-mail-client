/*
 * Mailfish – add a mail account (with automatic set-up) or edit one.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { CheckCircle2, CircleAlert, Mail, Plus, Search, ShieldQuestion, Trash2, XCircle } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { ACCOUNT_COLORS, newAccountInput } from '../../shared/defaults';
import type { AccountInput, ConnectionSecurity, DiscoveredConfig, EndpointTest, Identity, PublicAccount, SpecialRole, TlsDetails } from '../../shared/types';
import { errorText, rpc } from '../api';
import { reportError } from '../dialogs';
import { app, folderLabel, useApp } from '../store';
import { cx, isAddress, newId } from '../util';
import { Button, Checkbox, Field, IconButton, Modal, Notice, NumberInput, PasswordInput, Segmented, Select, Spinner, TextInput, Toggle } from './ui';

type Tab = 'general' | 'servers' | 'identities' | 'folders' | 'sync';

interface Form extends AccountInput {
  imapPassword: string;
  smtpPassword: string;
}

function fromAccount(account: PublicAccount): Form {
  const { imap, smtp, ...rest } = account;
  return {
    ...rest,
    imap: { host: imap.host, port: imap.port, security: imap.security, username: imap.username },
    smtp: { host: smtp.host, port: smtp.port, security: smtp.security, username: smtp.username, sameAsImap: smtp.sameAsImap, noAuth: smtp.noAuth },
    imapPassword: '',
    smtpPassword: '',
  };
}

function toInput(form: Form): AccountInput {
  const { imapPassword, smtpPassword, ...rest } = form;
  return {
    ...rest,
    name: form.name.trim() || form.email.trim(),
    email: form.email.trim(),
    imap: { ...form.imap, host: form.imap.host.trim(), username: form.imap.username.trim(), password: imapPassword ? imapPassword : undefined },
    smtp: { ...form.smtp, host: form.smtp.host.trim(), username: form.smtp.username.trim(), password: form.smtp.sameAsImap || form.smtp.noAuth ? undefined : smtpPassword ? smtpPassword : undefined },
  };
}

function TlsLine({ tls }: { tls: TlsDetails | null }) {
  if (!tls) return null;
  return (
    <span className="test-detail">
      {tls.protocol} · {tls.cipher} · certificate for {tls.subject || '?'} by {tls.issuer || '?'}
      {tls.pinned ? ' (trusted by you)' : ''}
    </span>
  );
}

function TestResult({ label, test, running }: { label: string; test: EndpointTest | null; running: boolean }) {
  if (running) {
    return (
      <div className="test-line">
        <Spinner size={14} /> <span>Testing {label}…</span>
      </div>
    );
  }
  if (!test) return null;
  return (
    <div className={cx('test-line', test.ok ? 'is-ok' : 'is-bad')}>
      {test.ok ? <CheckCircle2 size={15} /> : test.needsTrust ? <ShieldQuestion size={15} /> : <XCircle size={15} />}
      <span>
        {test.ok ? `${label} works (${test.millis} ms).` : test.error}
        {test.ok && <TlsLine tls={test.tls} />}
      </span>
    </div>
  );
}

function CertificateBox({ host, port, details, onTrusted }: { host: string; port: number; details: TlsDetails; onTrusted: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <Notice tone="warn" title="The certificate of this server could not be verified">
      <p>{details.error}</p>
      <dl className="cert-facts">
        <dt>Issued to</dt>
        <dd>{details.subject || '–'}</dd>
        <dt>Issued by</dt>
        <dd>{details.issuer || '–'}</dd>
        <dt>Valid</dt>
        <dd>
          {details.validFrom.slice(0, 10)} – {details.validTo.slice(0, 10)}
        </dd>
        <dt>SHA-256</dt>
        <dd className="mono">{details.fingerprint256}</dd>
      </dl>
      <p>Trust it only if you know why it does not validate (your own server with a self-signed certificate, for example) and the fingerprint is the one you expect. Mailfish then accepts exactly this certificate for this server and warns again if it ever changes.</p>
      <Button
        size="sm"
        loading={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await rpc('accounts.trustCertificate', { host, port, fingerprint256: details.fingerprint256, subject: details.subject, issuer: details.issuer, validTo: details.validTo, reason: details.error });
            onTrusted();
          } catch (err) {
            reportError(err);
          } finally {
            setBusy(false);
          }
        }}
      >
        Trust this certificate
      </Button>
    </Notice>
  );
}

const OFFLINE_CHOICES: { value: number; label: string }[] = [
  { value: 0, label: 'Nothing in advance – download a message when it is opened' },
  { value: 7, label: 'The last 7 days' },
  { value: 30, label: 'The last 30 days' },
  { value: 90, label: 'The last 3 months' },
  { value: 365, label: 'The last year' },
  { value: -1, label: 'Everything' },
];

function AccountEditor({ account, onClose }: { account: PublicAccount | null; onClose: () => void }) {
  const advanced = useApp((s) => s.settings.general.advancedMode);
  const signatures = useApp((s) => s.data.signatures);
  const folders = useApp((s) => (account ? s.folders[account.id] : undefined)) ?? [];
  const accountCount = useApp((s) => s.data.accounts.length);
  const [form, setForm] = useState<Form>(() => (account ? fromAccount(account) : { ...newAccountInput(), color: ACCOUNT_COLORS[accountCount % ACCOUNT_COLORS.length], imapPassword: '', smtpPassword: '' }));
  const [step, setStep] = useState<'wizard' | 'details'>(account ? 'details' : 'wizard');
  const [tab, setTab] = useState<Tab>('general');
  const [yourName, setYourName] = useState('');
  const [useDatabase, setUseDatabase] = useState(false);
  const [log, setLog] = useState<{ kind: 'info' | 'ok' | 'bad'; text: string }[]>([]);
  const [working, setWorking] = useState(false);
  const [found, setFound] = useState(false);
  const [imapTest, setImapTest] = useState<EndpointTest | null>(null);
  const [smtpTest, setSmtpTest] = useState<EndpointTest | null>(null);
  const [testing, setTesting] = useState<'' | 'imap' | 'smtp' | 'both'>('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const patch = (change: Partial<Form>) => setForm((f) => ({ ...f, ...change }));
  const patchImap = (change: Partial<Form['imap']>) => setForm((f) => ({ ...f, imap: { ...f.imap, ...change } }));
  const patchSmtp = (change: Partial<Form['smtp']>) => setForm((f) => ({ ...f, smtp: { ...f.smtp, ...change } }));
  const patchSync = (change: Partial<Form['sync']>) => setForm((f) => ({ ...f, sync: { ...f.sync, ...change } }));

  const testImap = (f: Form) => rpc('accounts.test', 'imap', { ...f.imap, host: f.imap.host.trim(), password: f.imapPassword || undefined, accountId: account?.id });
  const testSmtp = (f: Form) =>
    rpc('accounts.test', 'smtp', {
      host: f.smtp.host.trim(),
      port: f.smtp.port,
      security: f.smtp.security,
      username: f.smtp.sameAsImap ? f.imap.username : f.smtp.username,
      password: (f.smtp.sameAsImap ? f.imapPassword : f.smtpPassword) || undefined,
      accountId: account?.id,
      noAuth: f.smtp.noAuth,
    });

  const runTests = async (which: 'imap' | 'smtp' | 'both', f = form): Promise<boolean> => {
    setTesting(which);
    let ok = true;
    try {
      if (which !== 'smtp') {
        setImapTest(null);
        const result = await testImap(f);
        setImapTest(result);
        ok = ok && result.ok;
      }
      if (which !== 'imap') {
        setSmtpTest(null);
        const result = await testSmtp(f);
        setSmtpTest(result);
        ok = ok && result.ok;
      }
    } catch (err) {
      setError(errorText(err));
      ok = false;
    } finally {
      setTesting('');
    }
    return ok;
  };

  /** Finds the servers for the address and tries the candidates until one accepts the login. */
  const detect = async () => {
    const email = form.email.trim();
    if (!isAddress(email)) {
      setError('Enter your complete e-mail address.');
      return;
    }
    if (!form.imapPassword) {
      setError('Enter the password of the mailbox. Many providers want an "app password" here.');
      return;
    }
    setError('');
    setWorking(true);
    setFound(false);
    setImapTest(null);
    setSmtpTest(null);
    const lines: typeof log = [];
    const say = (kind: 'info' | 'ok' | 'bad', text: string) => {
      lines.push({ kind, text });
      setLog([...lines]);
    };
    try {
      say('info', `Looking for the mail servers of ${email.split('@')[1]}…`);
      let candidates: DiscoveredConfig[] = [];
      try {
        candidates = await rpc('accounts.discover', email, useDatabase);
      } catch (err) {
        say('bad', errorText(err));
      }
      if (!candidates.length) {
        say('bad', 'No server settings were found. Enter them by hand.');
        setStep('details');
        setTab('servers');
        return;
      }
      let chosen: Form | null = null;
      let lastImap: EndpointTest | null = null;
      for (const candidate of candidates.filter((c) => c.imap).slice(0, 6)) {
        const imap = candidate.imap!;
        say('info', `Trying ${imap.host}:${imap.port} (${candidate.detail})…`);
        const next: Form = {
          ...form,
          email,
          imap: { host: imap.host, port: imap.port, security: imap.security, username: imap.username || email },
          smtp: candidate.smtp ? { host: candidate.smtp.host, port: candidate.smtp.port, security: candidate.smtp.security, username: candidate.smtp.username || email, sameAsImap: true, noAuth: false } : { ...form.smtp, host: imap.host.replace(/^imap\./, 'smtp.') },
        };
        let result = await testImap(next);
        // Some servers want the part before the @ as user name.
        if (!result.ok && !result.needsTrust && /log ?in|auth|password|credentials/i.test(result.error) && next.imap.username.includes('@')) {
          const short: Form = { ...next, imap: { ...next.imap, username: email.split('@')[0] } };
          const again = await testImap(short);
          if (again.ok) {
            result = again;
            next.imap.username = short.imap.username;
          }
        }
        lastImap = result;
        if (result.ok || result.needsTrust) {
          chosen = next;
          setImapTest(result);
          if (result.ok) say('ok', `Reading mail works: ${imap.host} (${result.tls?.protocol ?? 'no TLS'}).`);
          else say('bad', `${imap.host} answered, but its certificate could not be verified.`);
          break;
        }
        say('bad', result.error);
        if (/log ?in|auth|password|credentials/i.test(result.error)) {
          // The server is right, the login is not: no point in trying other hosts.
          chosen = next;
          setImapTest(result);
          break;
        }
      }
      if (!chosen) {
        setImapTest(lastImap);
        say('bad', 'None of the servers accepted the connection. Check the settings by hand.');
        setStep('details');
        setTab('servers');
        return;
      }
      const identities: Identity[] = chosen.identities.length ? chosen.identities : [{ id: newId(), name: yourName.trim(), email, replyTo: '', organization: '', signatureId: null, autoBcc: '' }];
      chosen = { ...chosen, name: chosen.name.trim() || email, identities, defaultIdentityId: identities[0].id };
      setForm(chosen);
      if (!lastImap?.ok) return;
      say('info', `Trying to send through ${chosen.smtp.host}:${chosen.smtp.port}…`);
      const smtp = await testSmtp(chosen);
      setSmtpTest(smtp);
      if (smtp.ok) {
        say('ok', `Sending mail works: ${chosen.smtp.host} (${smtp.tls?.protocol ?? 'no TLS'}).`);
        setFound(true);
      } else say('bad', smtp.error);
    } finally {
      setWorking(false);
    }
  };

  const save = async () => {
    const input = toInput(form);
    if (!isAddress(input.email)) {
      setError('Enter the e-mail address of the account.');
      setTab('general');
      return;
    }
    if (!input.imap.host || !input.smtp.host) {
      setError('Enter the incoming and the outgoing server.');
      setTab('servers');
      return;
    }
    if (!account && !form.imapPassword) {
      setError('Enter the password of the mailbox.');
      setTab('servers');
      return;
    }
    if (!input.identities.length) {
      const id = newId();
      input.identities = [{ id, name: yourName.trim(), email: input.email, replyTo: '', organization: '', signatureId: null, autoBcc: '' }];
      input.defaultIdentityId = id;
    }
    const bad = input.identities.find((i) => !isAddress(i.email));
    if (bad) {
      setError(`"${bad.email}" is not an e-mail address.`);
      setTab('identities');
      return;
    }
    if (!input.imap.username) input.imap.username = input.email;
    setSaving(true);
    setError('');
    try {
      await rpc('accounts.save', { ...input, id: account?.id });
      onClose();
      if (!account) {
        app().toast('success', `${input.name} was added. Mailfish is reading the folders now.`);
        app().openSection('mail');
      }
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  };

  const securityOptions = (service: 'imap' | 'smtp'): { value: ConnectionSecurity; label: string; title?: string }[] => [
    { value: 'tls', label: 'TLS', title: 'Encrypted from the first byte (recommended)' },
    { value: 'starttls', label: 'STARTTLS', title: 'Starts unencrypted and is upgraded before the login; Mailfish refuses to continue if the upgrade fails' },
    ...(advanced || form[service].security === 'none' ? [{ value: 'none' as const, label: 'None', title: 'No encryption – for test servers only (advanced mode)' }] : []),
  ];
  const setSecurity = (service: 'imap' | 'smtp', value: ConnectionSecurity) => {
    const ports = service === 'imap' ? { tls: 993, starttls: 143, none: 143 } : { tls: 465, starttls: 587, none: 25 };
    const known = Object.values(ports).includes(form[service].port);
    if (service === 'imap') patchImap({ security: value, ...(known ? { port: ports[value] } : {}) });
    else patchSmtp({ security: value, ...(known ? { port: ports[value] } : {}) });
  };

  /* ---- the wizard ---- */

  if (step === 'wizard') {
    return (
      <Modal
        title="Add a mail account"
        icon={<Mail size={17} />}
        width={560}
        onClose={onClose}
        onSubmit={() => (found ? void save() : void detect())}
        footer={
          <>
            <Button variant="ghost" onClick={() => setStep('details')}>
              Enter the settings by hand
            </Button>
            <span className="toolbar-spacer" />
            <Button onClick={onClose}>Cancel</Button>
            {found ? (
              <Button variant="primary" loading={saving} icon={<Plus size={15} />} onClick={() => void save()}>
                Add account
              </Button>
            ) : (
              <Button variant="primary" loading={working} icon={<Search size={15} />} onClick={() => void detect()}>
                Find the settings
              </Button>
            )}
          </>
        }
      >
        <p className="dialog-message">Mailfish finds the servers of your provider and checks that reading and sending work. The password is stored only inside your encrypted vault.</p>
        <div className="form-grid">
          <Field label="Your name" hint="Shown to the people you write to">
            <TextInput value={yourName} placeholder="Ada Lovelace" onChange={(e) => setYourName(e.target.value)} />
          </Field>
          <Field label="E-mail address">
            <TextInput
              value={form.email}
              placeholder="ada@example.org"
              onChange={(e) => {
                patch({ email: e.target.value });
                setFound(false);
              }}
            />
          </Field>
        </div>
        <Field label="Password" hint="With two-factor authentication, create an app password at your provider and use it here.">
          <PasswordInput
            value={form.imapPassword}
            onChange={(e) => {
              patch({ imapPassword: e.target.value });
              setFound(false);
            }}
          />
        </Field>
        <Checkbox checked={useDatabase} onChange={setUseDatabase}>
          Also ask the public provider database of Thunderbird. Only the domain of the address is sent – off by default.
        </Checkbox>
        {log.length > 0 && (
          <div className="wizard-log">
            {log.map((line, i) => (
              <div key={i} className={cx('wizard-line', `is-${line.kind}`)}>
                {line.kind === 'ok' ? <CheckCircle2 size={14} /> : line.kind === 'bad' ? <CircleAlert size={14} /> : working && i === log.length - 1 ? <Spinner size={13} /> : <span className="wizard-dot" />}
                <span>{line.text}</span>
              </div>
            ))}
          </div>
        )}
        {imapTest?.needsTrust && imapTest.certificate && <CertificateBox host={form.imap.host} port={form.imap.port} details={imapTest.certificate} onTrusted={() => void detect()} />}
        {smtpTest?.needsTrust && smtpTest.certificate && <CertificateBox host={form.smtp.host} port={form.smtp.port} details={smtpTest.certificate} onTrusted={() => void detect()} />}
        {found && (
          <Notice tone="success" title="Everything works">
            Incoming: {form.imap.host}:{form.imap.port} · Outgoing: {form.smtp.host}:{form.smtp.port} · user {form.imap.username}
            <br />
            <button type="button" className="link-button" onClick={() => setStep('details')}>
              Review all settings
            </button>
          </Notice>
        )}
        {error && <div className="field-error">{error}</div>}
      </Modal>
    );
  }

  /* ---- all settings ---- */

  const roleSelect = (role: Exclude<SpecialRole, 'inbox'>, label: string, hint: string): ReactNode => (
    <Field label={label} hint={hint}>
      <Select value={form.special[role] ?? ''} onChange={(e) => patch({ special: { ...form.special, [role]: e.target.value || undefined } })}>
        <option value="">Find automatically{folders.find((f) => f.role === role) && !form.special[role] ? ` (${folders.find((f) => f.role === role)!.path})` : ''}</option>
        {folders
          .filter((f) => f.selectable && f.role !== 'inbox')
          .map((f) => (
            <option key={f.path} value={f.path}>
              {f.path}
              {f.role && f.role !== role ? ` – used as ${folderLabel(f)}` : ''}
            </option>
          ))}
      </Select>
    </Field>
  );

  return (
    <Modal
      title={account ? `Account: ${account.name}` : 'Add a mail account'}
      icon={<Mail size={17} />}
      width={680}
      onClose={onClose}
      footer={
        <>
          <span className="footer-error">{error}</span>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={saving} onClick={() => void save()}>
            {account ? 'Save' : 'Add account'}
          </Button>
        </>
      }
    >
      <Segmented<Tab>
        value={tab}
        onChange={setTab}
        options={[
          { value: 'general', label: 'General' },
          { value: 'servers', label: 'Servers' },
          { value: 'identities', label: 'Identities' },
          { value: 'folders', label: 'Folders' },
          { value: 'sync', label: 'Synchronisation' },
        ]}
      />
      <div className="account-tab">
        {tab === 'general' && (
          <>
            <div className="form-grid">
              <Field label="Name of the account" hint="Shown in the folder list, e.g. “Work”">
                <TextInput value={form.name} placeholder={form.email || 'Work'} onChange={(e) => patch({ name: e.target.value })} />
              </Field>
              <Field label="E-mail address">
                <TextInput value={form.email} placeholder="ada@example.org" onChange={(e) => patch({ email: e.target.value })} />
              </Field>
            </div>
            <Field label="Colour">
              <div className="color-choices">
                {ACCOUNT_COLORS.map((color) => (
                  <button key={color} type="button" className={cx('color-choice', form.color === color && 'is-active')} style={{ background: color }} aria-label={color} onClick={() => patch({ color })} />
                ))}
              </div>
            </Field>
            <div className="toggle-line">
              <Toggle checked={form.enabled} onChange={(enabled) => patch({ enabled })} label="Account is active" />
              <span>Active – Mailfish connects and checks for mail. Switched off, the account and its local copies stay, but nothing is fetched.</span>
            </div>
          </>
        )}

        {tab === 'servers' && (
          <>
            <h4 className="form-heading">Incoming mail (IMAP)</h4>
            <div className="form-grid form-grid-server">
              <Field label="Server">
                <TextInput mono value={form.imap.host} placeholder="imap.example.org" onChange={(e) => patchImap({ host: e.target.value })} />
              </Field>
              <Field label="Port">
                <NumberInput value={form.imap.port} min={1} max={65535} onChange={(port) => patchImap({ port })} />
              </Field>
              <Field label="Encryption">
                <Segmented value={form.imap.security} onChange={(v) => setSecurity('imap', v)} options={securityOptions('imap')} />
              </Field>
            </div>
            <div className="form-grid">
              <Field label="User name">
                <TextInput mono value={form.imap.username} placeholder={form.email || 'usually the e-mail address'} onChange={(e) => patchImap({ username: e.target.value })} />
              </Field>
              <Field label="Password" hint={account?.imap.hasPassword ? 'Leave empty to keep the saved password.' : undefined}>
                <PasswordInput value={form.imapPassword} placeholder={account?.imap.hasPassword ? '(saved)' : ''} onChange={(e) => patch({ imapPassword: e.target.value })} />
              </Field>
            </div>
            <TestResult label="Reading mail" test={imapTest} running={testing === 'imap' || testing === 'both'} />
            {imapTest?.needsTrust && imapTest.certificate && <CertificateBox host={form.imap.host} port={form.imap.port} details={imapTest.certificate} onTrusted={() => void runTests('imap')} />}

            <h4 className="form-heading">Outgoing mail (SMTP)</h4>
            <div className="form-grid form-grid-server">
              <Field label="Server">
                <TextInput mono value={form.smtp.host} placeholder="smtp.example.org" onChange={(e) => patchSmtp({ host: e.target.value })} />
              </Field>
              <Field label="Port">
                <NumberInput value={form.smtp.port} min={1} max={65535} onChange={(port) => patchSmtp({ port })} />
              </Field>
              <Field label="Encryption">
                <Segmented value={form.smtp.security} onChange={(v) => setSecurity('smtp', v)} options={securityOptions('smtp')} />
              </Field>
            </div>
            <Checkbox checked={form.smtp.sameAsImap && !form.smtp.noAuth} onChange={(sameAsImap) => patchSmtp({ sameAsImap, noAuth: false })}>
              Log in with the same user name and password as for incoming mail
            </Checkbox>
            {advanced && (
              <Checkbox checked={form.smtp.noAuth} onChange={(noAuth) => patchSmtp({ noAuth, sameAsImap: noAuth ? false : form.smtp.sameAsImap })}>
                Send without logging in (local relays and test servers)
              </Checkbox>
            )}
            {!form.smtp.sameAsImap && !form.smtp.noAuth && (
              <div className="form-grid">
                <Field label="User name">
                  <TextInput mono value={form.smtp.username} onChange={(e) => patchSmtp({ username: e.target.value })} />
                </Field>
                <Field label="Password" hint={account?.smtp.hasPassword ? 'Leave empty to keep the saved password.' : undefined}>
                  <PasswordInput value={form.smtpPassword} placeholder={account?.smtp.hasPassword ? '(saved)' : ''} onChange={(e) => patch({ smtpPassword: e.target.value })} />
                </Field>
              </div>
            )}
            <TestResult label="Sending mail" test={smtpTest} running={testing === 'smtp' || testing === 'both'} />
            {smtpTest?.needsTrust && smtpTest.certificate && <CertificateBox host={form.smtp.host} port={form.smtp.port} details={smtpTest.certificate} onTrusted={() => void runTests('smtp')} />}
            <div className="form-actions">
              <Button loading={testing !== ''} onClick={() => void runTests('both')}>
                Test both connections
              </Button>
              {imapTest?.ok && imapTest.capabilities.length > 0 && <span className="test-detail">{imapTest.capabilities.length} IMAP capabilities announced{advanced ? ` – see the server report in the developer tools` : ''}</span>}
            </div>
          </>
        )}

        {tab === 'identities' && (
          <>
            <p className="dialog-message">An identity is a sender you can write as: your name, an address of this mailbox and a signature. Choose it in the “From” line of a message.</p>
            {form.identities.map((identity, i) => {
              const change = (c: Partial<Identity>) => patch({ identities: form.identities.map((x, j) => (j === i ? { ...x, ...c } : x)) });
              return (
                <div key={identity.id} className="identity-card">
                  <div className="identity-head">
                    <label className="identity-default">
                      <input type="radio" name="default-identity" checked={form.defaultIdentityId === identity.id || (!form.defaultIdentityId && i === 0)} onChange={() => patch({ defaultIdentityId: identity.id })} /> Default
                    </label>
                    <span className="toolbar-spacer" />
                    {form.identities.length > 1 && (
                      <IconButton
                        size="sm"
                        danger
                        icon={<Trash2 size={14} />}
                        label="Remove this identity"
                        onClick={() => {
                          const identities = form.identities.filter((_, j) => j !== i);
                          patch({ identities, defaultIdentityId: form.defaultIdentityId === identity.id ? (identities[0]?.id ?? '') : form.defaultIdentityId });
                        }}
                      />
                    )}
                  </div>
                  <div className="form-grid">
                    <Field label="Name">
                      <TextInput value={identity.name} placeholder="Ada Lovelace" onChange={(e) => change({ name: e.target.value })} />
                    </Field>
                    <Field label="E-mail address">
                      <TextInput value={identity.email} invalid={!!identity.email && !isAddress(identity.email)} onChange={(e) => change({ email: e.target.value })} />
                    </Field>
                    <Field label="Signature">
                      <Select value={identity.signatureId ?? ''} onChange={(e) => change({ signatureId: e.target.value || null })}>
                        <option value="">No signature</option>
                        {signatures.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <Field label="Organisation">
                      <TextInput value={identity.organization} onChange={(e) => change({ organization: e.target.value })} />
                    </Field>
                    <Field label="Replies go to" hint="Only if answers should arrive at another address">
                      <TextInput value={identity.replyTo} placeholder="(the address above)" onChange={(e) => change({ replyTo: e.target.value })} />
                    </Field>
                    <Field label="Always send a blind copy to" hint="Addresses separated by commas">
                      <TextInput value={identity.autoBcc} onChange={(e) => change({ autoBcc: e.target.value })} />
                    </Field>
                  </div>
                </div>
              );
            })}
            <Button
              size="sm"
              icon={<Plus size={14} />}
              onClick={() => {
                const id = newId();
                patch({ identities: [...form.identities, { id, name: form.identities[0]?.name ?? yourName, email: form.email, replyTo: '', organization: '', signatureId: null, autoBcc: '' }], defaultIdentityId: form.defaultIdentityId || id });
              }}
            >
              Add identity
            </Button>
            {!signatures.length && (
              <p className="field-hint">
                Signatures are created in the settings under “Signatures”.
              </p>
            )}
          </>
        )}

        {tab === 'folders' && (
          <>
            <p className="dialog-message">Mailfish recognises the special folders from what the server announces (SPECIAL-USE) or from their names. Choose them by hand only when the detection is wrong.{!account && ' The folders are known once the account has connected for the first time.'}</p>
            <div className="form-grid">
              {roleSelect('sent', 'Sent', 'Copies of what you send')}
              {roleSelect('drafts', 'Drafts', 'Messages you are still writing')}
              {roleSelect('archive', 'Archive', 'Where “Archive” moves messages')}
              {roleSelect('junk', 'Junk', 'Where junk mail is moved')}
              {roleSelect('trash', 'Trash', 'Where deleted messages go')}
            </div>
            <Checkbox checked={form.saveSent} onChange={(saveSent) => patch({ saveSent })}>
              Keep a copy of sent messages in the Sent folder
            </Checkbox>
            <Field label="Deleting a message">
              <Segmented
                value={form.deleteMode}
                onChange={(deleteMode) => patch({ deleteMode })}
                options={[
                  { value: 'trash', label: 'Moves it to the trash' },
                  { value: 'permanent', label: 'Removes it at once' },
                ]}
              />
            </Field>
          </>
        )}

        {tab === 'sync' && (
          <>
            <div className="toggle-line">
              <Toggle checked={form.sync.push} onChange={(push) => patchSync({ push })} label="Push" />
              <span>Let the server announce new mail in the inbox at once (IMAP IDLE).</span>
            </div>
            <div className="form-grid">
              <Field label="Check the other folders every" hint="0 = only when you ask for it">
                <NumberInput value={form.sync.intervalMinutes} min={0} max={1440} suffix="min" onChange={(intervalMinutes) => patchSync({ intervalMinutes })} />
              </Field>
              <Field label="Do not download in advance above" hint="Larger messages are fetched when you open them">
                <NumberInput value={form.sync.offlineMaxKb} min={16} max={102400} step={256} suffix="KB" onChange={(offlineMaxKb) => patchSync({ offlineMaxKb })} />
              </Field>
            </div>
            <Field label="Keep for reading without a connection" hint="Everything that is kept is stored encrypted and can be searched in full.">
              <Select value={String(form.sync.offlineDays)} onChange={(e) => patchSync({ offlineDays: Number(e.target.value) })}>
                {OFFLINE_CHOICES.map((choice) => (
                  <option key={choice.value} value={choice.value}>
                    {choice.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Checkbox checked={form.sync.subscribedOnly} onChange={(subscribedOnly) => patchSync({ subscribedOnly })}>
              Show only the folders that are subscribed on the server
            </Checkbox>
          </>
        )}
      </div>
    </Modal>
  );
}

export function openAccountEditor(accountId?: string): void {
  const account = accountId ? (app().data.accounts.find((a) => a.id === accountId) ?? null) : null;
  app().openModal((close) => <AccountEditor account={account} onClose={close} />);
}
