/*
 * Mailfish – choose where the vault and the settings are stored.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { FolderOpen, HardDrive } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { DirectoryProbe } from '../../shared/types';
import { errorText, rpc } from '../api';
import { confirmDialog } from '../dialogs';
import { app, useApp } from '../store';
import { Button, Checkbox, Field, Modal, Notice, TextInput } from './ui';

type Mode = 'move' | 'use' | 'fresh';

function StorageDialog({ onClose }: { onClose: () => void }) {
  const location = useApp((s) => s.location);
  const phase = useApp((s) => s.phase);
  const [dir, setDir] = useState(location?.dataDir ?? '');
  const [probe, setProbe] = useState<DirectoryProbe | null>(null);
  const [mode, setMode] = useState<Mode>('move');
  const [removeOld, setRemoveOld] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const fixed = location?.source === 'forced' || location?.source === 'portable';
  const hasVault = !!location?.vaultExists;
  const canMove = hasVault && phase === 'ready';
  const same = !!location && dir.trim().replace(/[\\/]+$/, '').toLowerCase() === location.dataDir.replace(/[\\/]+$/, '').toLowerCase();

  useEffect(() => {
    setProbe(null);
    const target = dir.trim();
    if (!target || same) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      rpc('storage.probe', target)
        .then((result) => {
          if (cancelled) return;
          setProbe(result);
          setMode(result.vaultExists ? 'use' : canMove ? 'move' : 'fresh');
        })
        .catch(() => undefined);
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [dir, same, canMove]);

  const browse = async () => {
    const picked = await rpc('dialog.open', { title: 'Choose a folder for the Mailfish data', directory: true, defaultPath: dir || undefined });
    if (picked?.[0]) setDir(picked[0]);
  };

  const apply = async () => {
    if (!probe || !probe.writable) return;
    const ok = await confirmDialog({
      title: 'Change the data location?',
      message:
        mode === 'use'
          ? 'Mailfish will restart and open the vault that is stored in the chosen folder. You need the master password of that vault.'
          : mode === 'move'
            ? 'Your vault and settings are copied to the new folder and verified. Mailfish then restarts.'
            : 'Mailfish will restart and let you create a new, empty vault in the chosen folder. The current vault stays where it is.',
      confirmLabel: 'Change and restart',
    });
    if (!ok) return;
    setBusy(true);
    setError('');
    try {
      await rpc('storage.setLocation', probe.dir, mode, mode === 'move' && removeOld);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  const reset = async () => {
    const ok = await confirmDialog({
      title: 'Return to the default location?',
      message: `Mailfish will store its data in ${location?.defaultDir} again and restart.`,
      confirmLabel: 'Reset and restart',
    });
    if (!ok) return;
    setBusy(true);
    try {
      await rpc('storage.resetLocation');
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  return (
    <Modal
      title="Data location"
      icon={<HardDrive size={18} />}
      width={600}
      onClose={onClose}
      footer={
        <>
          {location?.source === 'custom' && (
            <Button className="footer-left" onClick={reset} disabled={busy}>
              Use the default location
            </Button>
          )}
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={fixed || same || !probe?.writable} onClick={apply}>
            Apply
          </Button>
        </>
      }
    >
      <p className="dialog-message">
        The encrypted vault (<span className="mono">vault.mailfish</span>) and your preferences (<span className="mono">settings.json</span>) are kept together in one folder. Put it wherever you like – an encrypted drive, a USB stick or a synchronised
        folder.
      </p>
      <Field label="Current location">
        <div className="path-display mono">{location?.dataDir}</div>
      </Field>
      {fixed ? (
        <Notice tone="info">
          {location?.source === 'portable'
            ? 'Mailfish runs in portable mode: the data lives in the "mailfish-data" folder next to the program and moves with it.'
            : 'The location was set on the command line (--data-dir) or with the MAILFISH_DATA_DIR environment variable and cannot be changed here.'}
        </Notice>
      ) : (
        <>
          <Field label="New location" error={probe?.error}>
            <div className="input-with-button">
              <TextInput mono value={dir} placeholder="D:\Secure\mailfish" onChange={(e) => setDir(e.target.value)} />
              <Button icon={<FolderOpen size={15} />} onClick={browse}>
                Browse…
              </Button>
            </div>
          </Field>
          {probe && probe.writable && (
            <div className="choice-list">
              {probe.vaultExists ? (
                <Notice tone="info" title="This folder already contains a vault">
                  Mailfish will open that vault. Nothing is copied or overwritten.
                </Notice>
              ) : (
                <>
                  {canMove && (
                    <label className="choice">
                      <input type="radio" name="mode" checked={mode === 'move'} onChange={() => setMode('move')} />
                      <div>
                        <div className="choice-title">Move my vault and settings there</div>
                        <div className="choice-text">Everything is copied and verified before Mailfish switches over.</div>
                        {mode === 'move' && (
                          <Checkbox checked={removeOld} onChange={setRemoveOld}>
                            Delete the files in the old folder afterwards
                          </Checkbox>
                        )}
                      </div>
                    </label>
                  )}
                  <label className="choice">
                    <input type="radio" name="mode" checked={mode === 'fresh'} onChange={() => setMode('fresh')} />
                    <div>
                      <div className="choice-title">{hasVault ? 'Start with a new, empty vault there' : 'Create the vault in this folder'}</div>
                      <div className="choice-text">{hasVault ? 'The current vault is left untouched in its folder.' : 'You choose the master password after the restart.'}</div>
                    </div>
                  </label>
                  {hasVault && !canMove && <Notice tone="info">Unlock the vault first if you want to move it instead.</Notice>}
                </>
              )}
              {!probe.exists && <div className="field-hint">The folder does not exist yet and will be created.</div>}
            </div>
          )}
        </>
      )}
      {error && <Notice tone="danger">{error}</Notice>}
    </Modal>
  );
}

export function openStorageDialog(): void {
  app().openModal((close) => <StorageDialog onClose={close} />);
}
