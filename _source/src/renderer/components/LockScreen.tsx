/*
 * Mailfish – first-run set-up, unlocking and the "data folder missing" screen.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { FolderCog, HardDrive, LockKeyhole, RefreshCw, ShieldCheck } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { KdfProfile } from '../../shared/types';
import { errorText, rpc } from '../api';
import { useApp } from '../store';
import { cx, passwordStrength } from '../util';
import { openStorageDialog } from './StorageDialog';
import { Button, Field, Logo, Notice, PasswordInput, Segmented } from './ui';

export const MIN_PASSWORD_LENGTH = 8;

export const KDF_LABELS: Record<KdfProfile, { label: string; text: string }> = {
  standard: { label: 'Standard', text: 'Argon2id with 64 MiB of memory. Unlocks in well under a second on most computers.' },
  strong: { label: 'Strong', text: 'Argon2id with 256 MiB of memory. Unlocking takes about a second; guessing becomes four times as expensive.' },
  maximum: { label: 'Maximum', text: 'Argon2id with 1 GiB of memory. Unlocking takes a few seconds and needs that much free memory each time.' },
};

export function StrengthMeter({ password }: { password: string }) {
  const strength = passwordStrength(password);
  return (
    <div className="strength">
      <div className="strength-bars">
        {[0, 1, 2, 3].map((i) => (
          <span key={i} className={cx('strength-bar', password && strength.score > i && `strength-${strength.score}`, password && strength.score === 0 && i === 0 && 'strength-0')} />
        ))}
      </div>
      <div className="strength-text">
        {password ? (
          <>
            <strong>{strength.label}</strong> · {strength.hint}
          </>
        ) : (
          'Use a long passphrase that you do not use anywhere else.'
        )}
      </div>
    </div>
  );
}

function LocationLine() {
  const location = useApp((s) => s.location);
  if (!location) return null;
  return (
    <button type="button" className="lock-location" onClick={openStorageDialog} title="Change where Mailfish keeps its data">
      <HardDrive size={13} />
      <span className="mono">{location.dataDir}</span>
      <span className="lock-location-action">Change…</span>
    </button>
  );
}

function Setup() {
  const createVault = useApp((s) => s.createVault);
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [profile, setProfile] = useState<KdfProfile>('standard');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const tooShort = password.length > 0 && password.length < MIN_PASSWORD_LENGTH;
  const mismatch = repeat.length > 0 && repeat !== password;
  const ready = password.length >= MIN_PASSWORD_LENGTH && repeat === password;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError('');
    try {
      await createVault(password, profile);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  return (
    <form className="lock-card" onSubmit={submit}>
      <div className="lock-brand">
        <Logo size={56} />
        <h1>Welcome to Mailfish</h1>
        <p>
          Choose a master password. It encrypts everything Mailfish keeps on this computer – accounts and passwords, every cached message and attachment, your contacts and your filters. Nobody can recover it for you, so pick something you will remember.
        </p>
      </div>
      <Field label="Master password" error={tooShort ? `Use at least ${MIN_PASSWORD_LENGTH} characters.` : undefined}>
        <PasswordInput autoFocus value={password} invalid={tooShort} onChange={(e) => setPassword(e.target.value)} />
      </Field>
      <StrengthMeter password={password} />
      <Field label="Repeat the master password" error={mismatch ? 'The two entries do not match.' : undefined}>
        <PasswordInput value={repeat} invalid={mismatch} onChange={(e) => setRepeat(e.target.value)} />
      </Field>
      <Field label="Protection against guessing" hint={KDF_LABELS[profile].text}>
        <Segmented value={profile} onChange={setProfile} options={(Object.keys(KDF_LABELS) as KdfProfile[]).map((value) => ({ value, label: KDF_LABELS[value].label }))} />
      </Field>
      {error && <Notice tone="danger">{error}</Notice>}
      <Button type="submit" variant="primary" size="lg" loading={busy} disabled={!ready} icon={<ShieldCheck size={17} />}>
        {busy ? 'Creating the vault…' : 'Create vault'}
      </Button>
      <LocationLine />
    </form>
  );
}

function Unlock() {
  const unlock = useApp((s) => s.unlock);
  const lockReason = useApp((s) => s.lockReason);
  const drafts = useApp((s) => s.tabs.filter((t) => t.kind === 'compose').length);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [shake, setShake] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    input.current?.focus();
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    setError('');
    try {
      const failure = await unlock(password);
      if (failure) {
        setError(failure);
        setShake((n) => n + 1);
        setPassword('');
        setBusy(false);
        window.setTimeout(() => input.current?.focus(), 0);
      }
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  return (
    <form key={shake} className={cx('lock-card', shake > 0 && 'is-shaking')} onSubmit={submit}>
      <div className="lock-brand">
        <Logo size={56} />
        <h1>Mailfish is locked</h1>
        <p>{lockReason || 'Enter your master password to open the vault.'}</p>
      </div>
      <Field label="Master password" error={error || undefined}>
        <PasswordInput ref={input} value={password} invalid={!!error} disabled={busy} onChange={(e) => setPassword(e.target.value)} />
      </Field>
      <Button type="submit" variant="primary" size="lg" loading={busy} disabled={!password} icon={<LockKeyhole size={17} />}>
        {busy ? 'Unlocking…' : 'Unlock'}
      </Button>
      {drafts > 0 && <div className="lock-note">{drafts === 1 ? 'One message you were writing is' : `${drafts} messages you were writing are`} kept, encrypted, and come back after unlocking.</div>}
      <LocationLine />
    </form>
  );
}

function Unavailable() {
  const location = useApp((s) => s.location);
  const reloadStatus = useApp((s) => s.reloadStatus);
  const [busy, setBusy] = useState(false);
  return (
    <div className="lock-card">
      <div className="lock-brand">
        <Logo size={56} />
        <h1>The data folder cannot be reached</h1>
        <p>Mailfish is set up to keep its vault in the folder below, but that folder is not available right now. If it is on a removable or network drive, connect it and try again.</p>
      </div>
      <div className="path-display mono">{location?.dataDir}</div>
      <Button
        variant="primary"
        size="lg"
        loading={busy}
        icon={<RefreshCw size={16} />}
        onClick={async () => {
          setBusy(true);
          await reloadStatus().catch(() => undefined);
          setBusy(false);
        }}
      >
        Try again
      </Button>
      <Button size="lg" icon={<FolderCog size={16} />} onClick={openStorageDialog}>
        Choose a different folder…
      </Button>
      <Button variant="ghost" onClick={() => void rpc('app.quit')}>
        Quit Mailfish
      </Button>
    </div>
  );
}

export function LockScreen() {
  const phase = useApp((s) => s.phase);
  const info = useApp((s) => s.info);
  return (
    <div className="lock-screen">
      <div className="lock-drag" />
      <div className="lock-glow" />
      {phase === 'setup' ? <Setup /> : phase === 'unavailable' ? <Unavailable /> : <Unlock />}
      <div className="lock-footer">
        Mailfish {info?.version} · AES-256-GCM · Argon2id · free software under the GNU GPL v3
      </div>
    </div>
  );
}
