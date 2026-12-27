/*
 * Mailfish – small promise-based dialogs (confirm, ask for text, progress).
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { AlertTriangle, Copy, KeyRound } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { errorText, onEvent, rpc } from './api';
import { Button, Field, Modal, PasswordInput, Spinner, TextArea, TextInput } from './components/ui';
import { app } from './store';
import { newId } from './util';

export function confirmDialog(options: { title: string; message: ReactNode; confirmLabel?: string; cancelLabel?: string; danger?: boolean; detail?: ReactNode }): Promise<boolean> {
  return new Promise((resolve) => {
    app().openModal((close) => {
      const finish = (value: boolean) => {
        close();
        resolve(value);
      };
      return (
        <Modal
          title={options.title}
          icon={options.danger ? <AlertTriangle size={18} className="text-danger" /> : undefined}
          width={440}
          onClose={() => finish(false)}
          footer={
            <>
              <Button onClick={() => finish(false)}>{options.cancelLabel ?? 'Cancel'}</Button>
              <Button variant={options.danger ? 'danger' : 'primary'} data-autofocus onClick={() => finish(true)}>
                {options.confirmLabel ?? 'OK'}
              </Button>
            </>
          }
        >
          <div className="dialog-message">{options.message}</div>
          {options.detail && <div className="dialog-detail">{options.detail}</div>}
        </Modal>
      );
    });
  });
}

interface AskOptions {
  title: string;
  label?: string;
  initial?: string;
  placeholder?: string;
  confirmLabel?: string;
  password?: boolean;
  hint?: ReactNode;
  mono?: boolean;
  /** Returns an error message, or null when the value is acceptable. */
  validate?: (value: string) => string | null;
  /** Select only the part before the extension (file names). */
  selectStem?: boolean;
}

function AskModal({ options, onDone }: { options: AskOptions; onDone: (value: string | null) => void }) {
  const [value, setValue] = useState(options.initial ?? '');
  const [touched, setTouched] = useState(false);
  const error = options.validate ? options.validate(value) : null;
  const submit = () => {
    setTouched(true);
    if (error) return;
    onDone(value);
  };
  const Input = options.password ? PasswordInput : TextInput;
  return (
    <Modal
      title={options.title}
      width={440}
      onClose={() => onDone(null)}
      onSubmit={submit}
      footer={
        <>
          <Button onClick={() => onDone(null)}>Cancel</Button>
          <Button variant="primary" onClick={submit} disabled={touched && !!error}>
            {options.confirmLabel ?? 'OK'}
          </Button>
        </>
      }
    >
      <Field label={options.label} hint={options.hint} error={touched ? error : null}>
        <Input
          data-autofocus
          mono={options.mono}
          value={value}
          placeholder={options.placeholder}
          invalid={touched && !!error}
          onChange={(e) => setValue(e.target.value)}
          onFocus={(e) => {
            if (!options.selectStem) return;
            const dot = e.target.value.lastIndexOf('.');
            if (dot > 0) e.target.setSelectionRange(0, dot);
          }}
        />
      </Field>
    </Modal>
  );
}

export function askText(options: AskOptions): Promise<string | null> {
  return new Promise((resolve) => {
    app().openModal((close) => (
      <AskModal
        options={options}
        onDone={(value) => {
          close();
          resolve(value);
        }}
      />
    ));
  });
}

function MasterPasswordModal({ reason, onDone }: { reason: string; onDone: (value: string | null) => void }) {
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!value || busy) return;
    setBusy(true);
    setError('');
    try {
      if (await rpc('vault.verifyPassword', value)) onDone(value);
      else setError('The master password is wrong.');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Confirm with your master password"
      icon={<KeyRound size={18} />}
      width={440}
      onClose={() => onDone(null)}
      onSubmit={submit}
      footer={
        <>
          <Button onClick={() => onDone(null)}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={!value} onClick={submit}>
            Confirm
          </Button>
        </>
      }
    >
      <p className="dialog-message">{reason}</p>
      <Field label="Master password" error={error}>
        <PasswordInput data-autofocus value={value} invalid={!!error} onChange={(e) => setValue(e.target.value)} />
      </Field>
    </Modal>
  );
}

/**
 * Asks for the master password when the security settings demand it before a secret is shown or exported.
 * Resolves to the password, to `undefined` when no confirmation is needed, or to `null` when cancelled.
 */
export function confirmWithMasterPassword(reason: string): Promise<string | undefined | null> {
  if (!app().settings.security.revealRequiresPassword) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    app().openModal((close) => (
      <MasterPasswordModal
        reason={reason}
        onDone={(value) => {
          close();
          resolve(value);
        }}
      />
    ));
  });
}

export function showText(options: { title: string; text: string; description?: ReactNode; mono?: boolean; sensitive?: boolean; rows?: number }): void {
  app().openModal((close) => (
    <Modal
      title={options.title}
      width={620}
      onClose={close}
      footer={
        <>
          <Button
            icon={<Copy size={15} />}
            onClick={() => {
              void rpc('clipboard.write', options.text, !!options.sensitive).then(() => app().toast('success', options.sensitive ? 'Copied – the clipboard is cleared again shortly.' : 'Copied to the clipboard.'));
            }}
          >
            Copy
          </Button>
          <Button variant="primary" onClick={close}>
            Close
          </Button>
        </>
      }
    >
      {options.description && <p className="dialog-message">{options.description}</p>}
      <TextArea readOnly mono={options.mono ?? true} rows={options.rows ?? 6} value={options.text} onFocus={(e) => e.target.select()} />
    </Modal>
  ));
}

/* ------------------------------------------------------------------ */
/* Long-running operations                                              */
/* ------------------------------------------------------------------ */

function ProgressModal({ title, opId }: { title: string; opId: string }) {
  const [progress, setProgress] = useState<{ label: string; done: number; total: number } | null>(null);
  useEffect(() => onEvent('operation', (event) => event.opId === opId && !event.finished && setProgress({ label: event.label, done: event.done, total: event.total })), [opId]);
  return (
    <Modal title={title} width={460} dismissable={false} onClose={() => undefined}>
      <div className="progress-line">
        <Spinner />
        <span>{progress ? (progress.total ? `${progress.done} of ${progress.total}` : `${progress.done} done`) : 'Working…'}</span>
      </div>
      <div className="progress-current">{progress?.label ?? ''}</div>
    </Modal>
  );
}

/** Runs something that may take a while. A progress dialog appears when it takes longer than a moment. */
export async function runOperation<T>(title: string, run: (opId: string) => Promise<T>): Promise<T> {
  const opId = newId();
  let modalId: string | null = null;
  const timer = window.setTimeout(() => {
    modalId = app().openModal(() => <ProgressModal title={title} opId={opId} />);
  }, 350);
  try {
    return await run(opId);
  } finally {
    window.clearTimeout(timer);
    if (modalId) app().closeModal(modalId);
  }
}

/** Shows an error toast for a failed promise and swallows the error. */
export function reportError(err: unknown): void {
  app().toast('error', errorText(err));
}
