/*
 * Mailfish – settings: privacy, security and where the data is kept.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { Copy, DatabaseBackup, Eraser, HardDrive, ImageOff, Images, KeyRound, RefreshCw, RotateCw, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { CacheStats, CertPin, KdfProfile, VaultStatus } from '../../shared/types';
import { errorText, rpc } from '../api';
import { askText, confirmDialog, runOperation } from '../dialogs';
import { app, useApp } from '../store';
import { formatBytes, formatIso } from '../util';
import { KDF_LABELS, MIN_PASSWORD_LENGTH, StrengthMeter } from './LockScreen';
import { guard } from './SettingsParts';
import { openStorageDialog } from './StorageDialog';
import { Badge, Button, Checkbox, Field, IconButton, Modal, Notice, NumberInput, PasswordInput, Row, Section, Segmented, Select, Spinner, Toggle } from './ui';

/* ------------------------------------------------------------------ */
/* Privacy                                                              */
/* ------------------------------------------------------------------ */

const IMAGE_TEXT = {
  never: 'Pictures from the web are never loaded. Pictures that are part of the message itself are always shown.',
  ask: 'Pictures from the web stay blocked until you allow them – for one message, or always for a sender.',
  always: 'Pictures from the web are loaded as soon as a message is opened. Senders can then tell that, when and roughly where you read their mail.',
} as const;

const SENDER_RULE = /^(@[^\s@]+\.[^\s@]+|[^\s@]+@[^\s@]+\.[^\s@]+)$/;

async function addImageRule(allow: boolean): Promise<void> {
  const sender = await askText({
    title: allow ? 'Always load pictures from …' : 'Never load pictures from …',
    label: 'Address or domain',
    placeholder: 'news@example.org or @example.org',
    confirmLabel: 'Add',
    validate: (value) => (SENDER_RULE.test(value.trim()) ? null : 'Enter an address (name@example.org) or a whole domain (@example.org).'),
  });
  if (sender) await guard(() => rpc('mail.allowImages', sender.trim().toLowerCase(), allow));
}

export function PrivacySettings() {
  const privacy = useApp((s) => s.settings.privacy);
  const rules = useApp((s) => s.data.imageRules);
  const update = useApp((s) => s.updateSettings);
  const sorted = [...rules].sort((a, b) => a.sender.localeCompare(b.sender));
  return (
    <>
      <Section title="Pictures from the web" description="Many newsletters and nearly all advertising mail contain pictures that are fetched from the sender's server when the message is shown. Each fetch tells the sender that the message was opened.">
        <Row title="Load pictures from the web" description={IMAGE_TEXT[privacy.remoteImages]}>
          <Segmented
            value={privacy.remoteImages}
            onChange={(remoteImages) => update({ privacy: { remoteImages } })}
            options={[
              { value: 'never', label: 'Never' },
              { value: 'ask', label: 'When I allow it' },
              { value: 'always', label: 'Always' },
            ]}
          />
        </Row>
        <Row
          title="Block tracking pixels"
          description="Invisible one-pixel pictures and the addresses of known tracking services are left out even when pictures are loaded. This catches the common cases, not every trick."
        >
          <Toggle checked={privacy.blockTrackers} onChange={(blockTrackers) => update({ privacy: { blockTrackers } })} />
        </Row>
        <Notice tone="info" title="What loading pictures still reveals">
          Mailfish fetches allowed pictures itself, outside the message: without cookies, without a referrer and with the same neutral request for everyone. The server that delivers them still sees your IP address and the time of the request – and
          if the address of a picture is unique to you, it knows that it was you who opened the message. Only “Never” avoids that.
        </Notice>
      </Section>

      <Section
        title="Senders with their own rule"
        description="Decisions you made with “Always load pictures from this sender”. A rule for an address counts more than a rule for its whole domain."
        actions={
          <>
            <Button size="sm" icon={<Images size={14} />} onClick={() => void addImageRule(true)}>
              Always load from …
            </Button>
            <Button size="sm" icon={<ImageOff size={14} />} onClick={() => void addImageRule(false)}>
              Never load from …
            </Button>
          </>
        }
      >
        {sorted.length ? (
          <div className="table">
            <div className="table-row table-head set-grid-rules">
              <span>Sender</span>
              <span>Pictures</span>
              <span />
            </div>
            {sorted.map((rule) => (
              <div key={rule.sender} className="table-row set-grid-rules">
                <span className="cell-ellipsis mono" title={rule.sender}>
                  {rule.sender}
                </span>
                <span>{rule.allow ? <Badge tone="success">Always loaded</Badge> : <Badge tone="danger">Never loaded</Badge>}</span>
                <IconButton size="sm" icon={<Trash2 size={13} />} label="Remove this rule" danger onClick={() => void guard(() => rpc('imageRules.delete', rule.sender))} />
              </div>
            ))}
          </div>
        ) : (
          <div className="set-note">No sender has a rule of its own. The setting above applies to everyone.</div>
        )}
      </Section>

      <Section title="Read receipts" description="Some senders ask for a confirmation that you opened their message.">
        <Row title="When a sender asks for a read receipt" description={privacy.readReceipts === 'never' ? 'Requests are ignored and nothing is sent. The sender is not told that you declined.' : 'You are asked each time. A receipt is only ever sent when you say yes.'}>
          <Segmented
            value={privacy.readReceipts}
            onChange={(readReceipts) => update({ privacy: { readReceipts } })}
            options={[
              { value: 'never', label: 'Never answer' },
              { value: 'ask', label: 'Ask me' },
            ]}
          />
        </Row>
      </Section>

      <Section title="Links" description="A link in a message never opens inside Mailfish. It is handed to your web browser – after these checks.">
        <Row title="Ask before a link is opened" description="“When suspicious” asks if the visible text of a link looks like a different address than the one it really leads to – the usual sign of phishing.">
          <Select value={privacy.confirmLinks} onChange={(e) => update({ privacy: { confirmLinks: e.target.value as typeof privacy.confirmLinks } })}>
            <option value="always">Always, and show the full address</option>
            <option value="mismatch">When suspicious</option>
            <option value="never">Never</option>
          </Select>
        </Row>
        <Row title="Remove tracking parameters from links" description="Additions such as utm_source, fbclid or gclid are cut off before the link is opened. They only serve to follow you from the mail to the web site.">
          <Toggle checked={privacy.cleanLinks} onChange={(cleanLinks) => update({ privacy: { cleanLinks } })} />
        </Row>
      </Section>

      <Section title="What your own mail reveals" description="Details that are sent along with every message or connection unless you switch them off.">
        <Row title="Write the date of sent messages in UTC" description="Normally the Date line contains your time zone, which shows roughly where you are. With UTC it does not; the time itself stays correct.">
          <Toggle checked={privacy.utcDates} onChange={(utcDates) => update({ privacy: { utcDates } })} />
        </Row>
        <Row title="Name Mailfish in sent messages" description="Adds a User-Agent line with the program name and version. Off: recipients cannot see which mail program you use.">
          <Toggle checked={privacy.userAgentHeader} onChange={(userAgentHeader) => update({ privacy: { userAgentHeader } })} />
        </Row>
        <Row title="Tell the mail server which program connects" description="Sends the name and version of Mailfish with the IMAP ID command. Off: the server learns nothing about the program. Some providers ask for it when you contact their support.">
          <Toggle checked={privacy.identifyClient} onChange={(identifyClient) => update({ privacy: { identifyClient } })} />
        </Row>
      </Section>

      <Section title="What Mailfish connects to">
        <ul className="set-bullets">
          <li>Your mail servers, and the address-book servers you set up for contacts.</li>
          <li>The servers of pictures in messages – only when you allow pictures, as described above.</li>
          <li>While an account is being set up: the name service (DNS) and the mail provider to find the server settings, and the public provider list of Thunderbird only if you tick that option.</li>
          <li>Mailfish has no telemetry, no crash reporting, no automatic update check and no account with Bugfish.</li>
        </ul>
      </Section>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Security                                                             */
/* ------------------------------------------------------------------ */

/** The level the vault is really encrypted with, read from its parameters; the setting is only a fallback. */
function levelOf(status: VaultStatus | null, fallback: KdfProfile): KdfProfile {
  const memory = status?.kdf?.memoryKiB;
  if (!memory) return fallback;
  return memory >= 1024 * 1024 ? 'maximum' : memory >= 256 * 1024 ? 'strong' : 'standard';
}

function ChangePasswordDialog({ preset, onClose }: { preset?: KdfProfile; onClose: () => void }) {
  const currentProfile = useApp((s) => levelOf(s.vaultStatus, s.settings.security.kdfProfile));
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [profile, setProfile] = useState<KdfProfile>(preset ?? currentProfile);
  const [rotate, setRotate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const valid = current.length > 0 && next.length >= MIN_PASSWORD_LENGTH && next === repeat;
  const submit = async () => {
    if (!valid || busy) return;
    setBusy(true);
    setError('');
    try {
      await rpc('vault.changePassword', current, next, profile, rotate);
      app().set({ vaultStatus: await rpc('vault.status') });
      app().toast('success', rotate ? 'The master password was changed. Vault and message cache have new keys; the cache is being filled again.' : 'The master password was changed. The vault was encrypted again with a new key.');
      onClose();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Change the master password"
      icon={<KeyRound size={18} />}
      width={520}
      onClose={onClose}
      onSubmit={() => void submit()}
      dismissable={!busy}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} disabled={!valid} onClick={() => void submit()}>
            Change password
          </Button>
        </>
      }
    >
      <Field label="Current master password">
        <PasswordInput data-autofocus value={current} onChange={(e) => setCurrent(e.target.value)} />
      </Field>
      <Field label="New master password" hint="It may be the same as the current one if you only want a different protection level." error={next && next.length < MIN_PASSWORD_LENGTH ? `Use at least ${MIN_PASSWORD_LENGTH} characters.` : undefined}>
        <PasswordInput value={next} onChange={(e) => setNext(e.target.value)} />
      </Field>
      <StrengthMeter password={next} />
      <Field label="Repeat the new master password" error={repeat && repeat !== next ? 'The two entries do not match.' : undefined}>
        <PasswordInput value={repeat} onChange={(e) => setRepeat(e.target.value)} />
      </Field>
      <Field label="Protection against guessing" hint={KDF_LABELS[profile].text}>
        <Segmented value={profile} onChange={setProfile} options={(Object.keys(KDF_LABELS) as KdfProfile[]).map((value) => ({ value, label: KDF_LABELS[value].label }))} />
      </Field>
      <div className="set-check">
        <Checkbox checked={rotate} onChange={setRotate}>
          Also give the message cache a new key
        </Checkbox>
        <div className="field-hint">
          Use this if somebody may have known the old password. The local copies of your messages are thrown away and downloaded again; contacts, the learning filter and unsent messages are kept and encrypted with the new key.
        </div>
      </div>
      {error && <Notice tone="danger">{error}</Notice>}
    </Modal>
  );
}

function openChangePassword(preset?: KdfProfile): void {
  app().openModal((close) => <ChangePasswordDialog preset={preset} onClose={close} />);
}

async function removePin(pin: CertPin): Promise<void> {
  const ok = await confirmDialog({
    title: `Stop trusting the certificate of ${pin.host}?`,
    message: 'The next connection to this server checks its certificate in the normal way again. If it still does not validate, Mailfish asks you once more.',
    confirmLabel: 'Remove',
    danger: true,
  });
  if (ok) await guard(() => rpc('certPins.delete', pin.id));
}

export function SecuritySettings() {
  const sec = useApp((s) => s.settings.security);
  const status = useApp((s) => s.vaultStatus);
  const pins = useApp((s) => s.data.certPins);
  const update = useApp((s) => s.updateSettings);
  const level = levelOf(status, sec.kdfProfile);
  const lockChoices = [0, 1, 5, 15, 30, 60, 240];

  useEffect(() => {
    void rpc('vault.status')
      .then((vaultStatus) => app().set({ vaultStatus }))
      .catch(() => undefined);
  }, []);

  return (
    <>
      <Section title="Master password" description="The one password that opens everything. It is never stored; the key that encrypts the vault is calculated from it each time you unlock.">
        <Row title="Master password" description="Changing it encrypts the vault again with a fresh key and salt. Nobody can reset it for you – without it the data cannot be read.">
          <Button icon={<KeyRound size={15} />} onClick={() => openChangePassword()}>
            Change…
          </Button>
        </Row>
        <Row title="Encryption" description={status?.file}>
          <div className="stack-right">
            <Badge tone="accent">{status?.cipher ?? 'AES-256-GCM'}</Badge>
            {status?.kdf && (
              <span className="row-note">
                {status.kdf.algorithm} · {Math.round(status.kdf.memoryKiB / 1024)} MiB · {status.kdf.iterations} {status.kdf.iterations === 1 ? 'pass' : 'passes'} · {status.kdf.parallelism} {status.kdf.parallelism === 1 ? 'lane' : 'lanes'}
              </span>
            )}
            {status?.updatedAt && <span className="row-note">last written {formatIso(status.updatedAt)}</span>}
          </div>
        </Row>
        <Row title="Protection against guessing" description={`${KDF_LABELS[level].text} A different level takes effect when the key is calculated again, so you are asked for the master password.`}>
          <Segmented value={level} onChange={(profile) => profile !== level && openChangePassword(profile)} options={(Object.keys(KDF_LABELS) as KdfProfile[]).map((value) => ({ value, label: KDF_LABELS[value].label }))} />
        </Row>
      </Section>

      <Section
        title="Locking"
        description="A locked vault forgets its keys: accounts, cached messages and contacts cannot be read until you unlock again, and all connections are closed. Messages you were writing are kept, encrypted, and come back afterwards."
      >
        <Row title="Lock automatically when idle" description="Counts from your last key press or mouse movement in Mailfish.">
          <Select value={lockChoices.includes(sec.autoLockMinutes) ? sec.autoLockMinutes : -1} onChange={(e) => Number(e.target.value) >= 0 && update({ security: { autoLockMinutes: Number(e.target.value) } })}>
            <option value={0}>Never</option>
            <option value={1}>After 1 minute</option>
            <option value={5}>After 5 minutes</option>
            <option value={15}>After 15 minutes</option>
            <option value={30}>After 30 minutes</option>
            <option value={60}>After 1 hour</option>
            <option value={240}>After 4 hours</option>
            {!lockChoices.includes(sec.autoLockMinutes) && <option value={-1}>After {sec.autoLockMinutes} minutes</option>}
          </Select>
        </Row>
        <Row title="Lock when Windows is locked or goes to sleep">
          <Toggle checked={sec.lockOnSystemLock} onChange={(lockOnSystemLock) => update({ security: { lockOnSystemLock } })} />
        </Row>
        <Row title="Lock when the window is minimised" description="While locked, Mailfish does not fetch mail and cannot notify you.">
          <Toggle checked={sec.lockOnMinimize} onChange={(lockOnMinimize) => update({ security: { lockOnMinimize } })} />
        </Row>
      </Section>

      <Section title="Secrets on screen and in the clipboard">
        <Row title="Ask for the master password before showing a saved password" description="Applies to revealing the password of a mail account or an address book.">
          <Toggle checked={sec.revealRequiresPassword} onChange={(revealRequiresPassword) => update({ security: { revealRequiresPassword } })} />
        </Row>
        <Row title="Clear copied secrets from the clipboard" description="A password you copied is removed again after this time. 0 leaves it on the clipboard.">
          <NumberInput min={0} max={3600} value={sec.clipboardClearSeconds} suffix="s" onChange={(clipboardClearSeconds) => update({ security: { clipboardClearSeconds } })} />
        </Row>
        <Row title="Hide the window from screen capture" description="Screenshots, screen recordings and screen sharing do not show what is in the Mailfish window. A camera pointed at the screen still does.">
          <Toggle checked={sec.blockScreenCapture} onChange={(blockScreenCapture) => update({ security: { blockScreenCapture } })} />
        </Row>
      </Section>

      <Section title="Connections" description="Mailfish only talks to mail servers over encrypted connections and checks who is on the other end. Unencrypted connections exist for test servers in advanced mode only.">
        <Row
          title="Oldest TLS version accepted"
          description={sec.minTls === 'TLSv1.3' ? 'Only TLS 1.3. Servers that offer nothing newer than TLS 1.2 are refused – some providers still do.' : 'TLS 1.2 and 1.3. Older, broken versions are always refused.'}
        >
          <Segmented
            value={sec.minTls}
            onChange={(minTls) => update({ security: { minTls } })}
            options={[
              { value: 'TLSv1.2', label: 'TLS 1.2' },
              { value: 'TLSv1.3', label: 'TLS 1.3 only' },
            ]}
          />
        </Row>
        <Row
          title="Trust the certificate authorities installed in Windows"
          description="Needed when your organisation runs its own certificate authority. Off: only the public authorities built into Mailfish count, so nothing that was added to Windows can vouch for a mail server."
        >
          <Toggle checked={sec.systemCertificates} onChange={(systemCertificates) => update({ security: { systemCertificates } })} />
        </Row>
        <div className="set-note">Changes here apply to connections that are opened from now on.</div>
      </Section>

      <Section title="Attachments">
        <Row
          title="Mark attachments that can run code"
          description="Programs, scripts, shortcuts, disk images, web pages and Office files with macros are shown with a warning sign in the message. Mailfish never opens such a file directly, whatever is set here – it can only be saved."
        >
          <Toggle checked={sec.warnRiskyAttachments} onChange={(warnRiskyAttachments) => update({ security: { warnRiskyAttachments } })} />
        </Row>
      </Section>

      <Section
        title="Certificates you chose to trust"
        description="When the certificate of a server does not validate – self-signed, expired, wrong name – Mailfish stops and asks. If you answer “trust”, exactly that certificate is remembered for that server. A different certificate makes Mailfish ask again."
      >
        {pins.length ? (
          <div className="table">
            <div className="table-row table-head set-grid-pins">
              <span>Server</span>
              <span>Certificate</span>
              <span>Trusted since</span>
              <span />
            </div>
            {pins.map((pin) => (
              <div key={pin.id} className="table-row set-grid-pins">
                <span className="set-cell-stack">
                  <div className="mono" title={`${pin.host}:${pin.port}`}>
                    {pin.host}:{pin.port}
                  </div>
                  <div title={pin.reason}>{pin.reason || 'not validated'}</div>
                </span>
                <span className="set-cell-stack">
                  <div title={`${pin.subject}${pin.issuer ? ` – issued by ${pin.issuer}` : ''}`}>
                    {pin.subject || 'unknown'}
                    {pin.validTo ? ` · valid until ${formatIso(pin.validTo).split(/,?\s/)[0]}` : ''}
                  </div>
                  <div className="mono" title={`SHA-256 ${pin.fingerprint256}`}>
                    {pin.fingerprint256}
                  </div>
                </span>
                <span className="row-note">{formatIso(pin.addedAt).split(/,?\s/)[0]}</span>
                <IconButton size="sm" icon={<Trash2 size={13} />} label="Stop trusting this certificate" danger onClick={() => void removePin(pin)} />
              </div>
            ))}
          </div>
        ) : (
          <div className="set-note">None. Every server you connect to proves its identity with a certificate that validates.</div>
        )}
      </Section>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Storage                                                              */
/* ------------------------------------------------------------------ */

const SOURCE_TEXT: Record<string, string> = {
  default: 'Default location in your Windows profile',
  custom: 'A folder you chose',
  portable: 'Portable mode – next to the program',
  forced: 'Set on the command line or by environment variable',
};

export function StorageSettings() {
  const location = useApp((s) => s.location);
  const accounts = useApp((s) => s.data.accounts);
  const [stats, setStats] = useState<CacheStats | null>(null);
  const [loading, setLoading] = useState(false);
  const [target, setTarget] = useState('');
  const [backup, setBackup] = useState(false);

  const refresh = useCallback(() => {
    setLoading(true);
    rpc('storage.cacheStats')
      .then(setStats)
      .catch(() => undefined)
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    refresh();
    void rpc('storage.location')
      .then((value) => app().set({ location: value }))
      .catch(() => undefined);
  }, [refresh]);

  const clear = async () => {
    const account = accounts.find((a) => a.id === target);
    const ok = await confirmDialog({
      title: account ? `Clear the local copies of "${account.name || account.email}"?` : 'Clear the local copies of all accounts?',
      message: 'The messages stored on this computer are deleted. Nothing changes on the mail server.',
      detail: 'Mailfish reads the folders again right away. Message texts and attachments are downloaded again as the offline settings of each account say, or when you open a message.',
      confirmLabel: 'Clear local copies',
      danger: true,
    });
    if (!ok) return;
    await guard(async () => {
      await runOperation('Clearing the local copies', () => rpc('storage.clearCache', account ? account.id : null));
      app().toast('success', 'The local copies were removed. The folders are being read again.');
    });
    refresh();
  };

  const rotate = async () => {
    const ok = await confirmDialog({
      title: 'Give the message cache a new key?',
      message: 'A new random key is created. The local copies of your messages are thrown away and downloaded again; contacts, the learning filter and unsent messages are kept and encrypted with the new key.',
      detail: 'Useful after you changed the master password because somebody else may have known it. All accounts reconnect; with a lot of mail the download takes a while.',
      confirmLabel: 'Create a new key',
      danger: true,
    });
    if (!ok) return;
    await guard(async () => {
      await runOperation('Creating a new cache key', () => rpc('storage.rotateCacheKey'));
      app().toast('success', 'The message cache has a new key and is being filled again.');
    });
    refresh();
  };

  const saveBackup = async () => {
    setBackup(true);
    await guard(async () => {
      const folder = await rpc('vault.exportBackup');
      if (folder) app().toast('success', `Backup written to ${folder}`);
    });
    setBackup(false);
  };

  return (
    <>
      <Section title="Where Mailfish keeps its data" description="Everything is in one folder that you choose – on this computer, an encrypted drive or a USB stick.">
        <Row stacked title="Folder" description={location ? SOURCE_TEXT[location.source] : ''}>
          <div className="path-display mono">{location?.dataDir}</div>
        </Row>
        <div className="button-row set-gap">
          <Button variant="primary" icon={<HardDrive size={15} />} onClick={openStorageDialog}>
            Change location…
          </Button>
          <Button icon={<Copy size={15} />} onClick={() => location && void guard(() => rpc('clipboard.write', location.dataDir, false).then(() => app().toast('success', 'The path was copied.')))}>
            Copy path
          </Button>
        </div>
      </Section>

      <Section title="What is stored, and how" description="Nothing that belongs to your mail is written to disk unencrypted. Without the master password the files are random bytes.">
        <div className="set-facts">
          <div className="set-fact">
            <span className="mono">vault.mailfish</span>
            <span>Accounts with their passwords, signatures, text snippets, filter rules, address lists, tags, trusted certificates – and the key of the store below. Encrypted with a key calculated from your master password (Argon2id).</span>
            <Badge tone="success">AES-256-GCM</Badge>
          </div>
          <div className="set-fact">
            <span className="mono">store\</span>
            <span>
              The message cache (headers, texts, attachments), your contacts, what the junk filter has learned, and messages that are being written or wait to be sent. Every file is encrypted on its own, and file and folder names are keyed hashes – they
              reveal neither subjects nor folder names nor how the mail is organised.
            </span>
            <Badge tone="success">AES-256-GCM</Badge>
          </div>
          <div className="set-fact">
            <span className="mono">settings.json</span>
            <span>How Mailfish looks and behaves: theme, layout, shortcuts, the options of these pages. Readable text – it contains no addresses, no server names and no passwords.</span>
            <Badge>not secret</Badge>
          </div>
        </div>
        <Notice tone="warn" title="Where decrypted data can leave the vault">
          Opening an attachment in another program writes a decrypted copy to the temporary folder of Windows; Mailfish deletes it when the vault is locked or the program closes. Attachments, messages and contacts you save or export yourself are
          ordinary files. While the vault is unlocked, its content is in the memory of this computer.
        </Notice>
      </Section>

      <Section
        title="Local copies of your mail"
        description="Messages are kept on this computer so that reading and searching are fast and work without a connection. How much is downloaded is set for each account."
        actions={<IconButton size="sm" icon={loading ? <Spinner size={14} /> : <RefreshCw size={14} />} label="Count again" onClick={refresh} />}
      >
        <div className="set-stats">
          <div className="set-stat">
            <div className="set-stat-value">{stats ? formatBytes(stats.bytes) : '–'}</div>
            <div className="set-stat-label">on disk, encrypted</div>
          </div>
          <div className="set-stat">
            <div className="set-stat-value">{stats ? stats.messages.toLocaleString() : '–'}</div>
            <div className="set-stat-label">messages listed</div>
          </div>
          <div className="set-stat">
            <div className="set-stat-value">{stats ? stats.bodies.toLocaleString() : '–'}</div>
            <div className="set-stat-label">downloaded completely</div>
          </div>
          <div className="set-stat">
            <div className="set-stat-value">{stats ? stats.folders.toLocaleString() : '–'}</div>
            <div className="set-stat-label">folders</div>
          </div>
          <div className="set-stat">
            <div className="set-stat-value">{stats ? stats.files.toLocaleString() : '–'}</div>
            <div className="set-stat-label">encrypted files</div>
          </div>
        </div>
        <Row title="Clear local copies" description="Deletes the messages stored on this computer – never anything on the mail server. They are fetched again when needed.">
          <Select value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="">All accounts</option>
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.name || account.email}
              </option>
            ))}
          </Select>
          <Button icon={<Eraser size={15} />} disabled={!accounts.length} onClick={() => void clear()}>
            Clear…
          </Button>
        </Row>
        <Row title="New cache key" description="Throws the cache away and encrypts the new one, together with contacts and the junk filter data, with a fresh random key.">
          <Button icon={<RotateCw size={15} />} onClick={() => void rotate()}>
            New key…
          </Button>
        </Row>
      </Section>

      <Section title="Backup" description="A backup is a complete, smaller data folder that Mailfish can open directly.">
        <Row
          title="Save an encrypted backup"
          description="Contains the vault, the settings, your contacts, the junk filter data and unsent messages. Cached mail is left out – it is on the server and is downloaded again. The backup is exactly as protected as the original and opens with the same master password."
        >
          <Button icon={<DatabaseBackup size={15} />} loading={backup} onClick={() => void saveBackup()}>
            Save a backup…
          </Button>
        </Row>
        <div className="set-note">To restore, choose “Change location…” above and point Mailfish to the backup folder or a copy of it. It finds the vault in that folder and opens it with your master password.</div>
      </Section>

      <Section title="Portable use" description="Create an empty folder named mailfish-data next to the program (for example on a USB stick). Mailfish then keeps everything in that folder and leaves nothing in the Windows profile.">
        <Notice tone="info">
          You can also start Mailfish with <span className="mono">--data-dir=D:\path</span> or set the <span className="mono">MAILFISH_DATA_DIR</span> environment variable to use a specific folder for one run.
        </Notice>
      </Section>
    </>
  );
}
