/*
 * Mailfish – questions asked by the main process while connecting: a certificate that cannot be
 * verified, or a password the server no longer accepts.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { Fingerprint, KeyRound, ShieldAlert, ShieldQuestion } from 'lucide-react';
import { useState } from 'react';
import type { PromptRequest, PromptResponse } from '../../shared/types';
import { rpc } from '../api';
import { useApp, type PendingPrompt } from '../store';
import { Button, Checkbox, Field, Modal, Notice, PasswordInput } from './ui';

type Respond = (response: PromptResponse) => void;

function CertificatePrompt({ request, respond }: { request: Extract<PromptRequest, { kind: 'certificate' }>; respond: Respond }) {
  const [verified, setVerified] = useState(false);
  const { details, known } = request;
  const target = `${request.host}:${request.port}`;
  const changed = !!known && known.fingerprint256 !== details.fingerprint256;
  const reject = () => respond({ kind: 'certificate', decision: 'reject' });
  return (
    <Modal
      title={changed ? 'Warning: the certificate of the server has changed' : 'The certificate of the server cannot be verified'}
      icon={changed ? <ShieldAlert size={18} className="text-danger" /> : <ShieldQuestion size={18} className="text-accent" />}
      width={600}
      onClose={reject}
      footer={
        <>
          <Button variant={changed ? 'danger' : undefined} className="footer-left" disabled={!verified} onClick={() => respond({ kind: 'certificate', decision: 'trust' })}>
            {changed ? 'Replace the trusted certificate' : 'Trust this certificate'}
          </Button>
          <Button disabled={!verified} onClick={() => respond({ kind: 'certificate', decision: 'once' })}>
            Connect once
          </Button>
          <Button variant="primary" data-autofocus onClick={reject}>
            Do not connect
          </Button>
        </>
      }
    >
      {changed ? (
        <Notice tone="danger" title={`${target} presents a different certificate than the one you trusted.`}>
          Someone may be intercepting the connection to read your mail and your password. It is also possible that the administrator renewed the certificate. Continue only if you have confirmed the new fingerprint through another channel.
        </Notice>
      ) : (
        <Notice tone="warn" title={`${target} (${request.service.toUpperCase()}) could not prove who it is.`}>
          {request.error}
        </Notice>
      )}
      <p className="dialog-message">
        Without a verified certificate anyone between you and the server could pose as it. This is normal only for servers with a self-signed certificate – your own, for example. If you trust it, Mailfish accepts exactly this certificate for this server and asks again when it changes.
      </p>
      <div className="fingerprint">
        <div className="fingerprint-row">
          <Fingerprint size={16} />
          <span className="fingerprint-type">SHA-256 fingerprint</span>
        </div>
        <div className="fingerprint-value mono">{details.fingerprint256}</div>
        <div className="fingerprint-alt">
          Issued to {details.subject || '–'} · by {details.issuer || '–'} · valid {details.validFrom.slice(0, 10)} – {details.validTo.slice(0, 10)}
        </div>
        {details.altNames && <div className="fingerprint-alt mono">{details.altNames}</div>}
      </div>
      {changed && known && (
        <div className="fingerprint fingerprint-old">
          <div className="fingerprint-row">
            <span className="fingerprint-type">Trusted until now (since {known.addedAt.slice(0, 10)})</span>
          </div>
          <div className="fingerprint-value mono">{known.fingerprint256}</div>
        </div>
      )}
      <Checkbox checked={verified} onChange={setVerified}>
        I have compared the fingerprint and know why this certificate does not validate.
      </Checkbox>
    </Modal>
  );
}

function PasswordPrompt({ request, respond }: { request: Extract<PromptRequest, { kind: 'password' }>; respond: Respond }) {
  const [password, setPassword] = useState('');
  const [save, setSave] = useState(true);
  const submit = () => password && respond({ kind: 'password', password, save });
  return (
    <Modal
      title="Password required"
      icon={<KeyRound size={18} className="text-accent" />}
      width={460}
      onClose={() => respond(null)}
      onSubmit={submit}
      footer={
        <>
          <Button onClick={() => respond(null)}>Cancel</Button>
          <Button variant="primary" disabled={!password} onClick={submit}>
            Log in
          </Button>
        </>
      }
    >
      {request.error ? (
        <Notice tone="warn" title={`${request.host} did not accept the login for “${request.accountName}”.`}>
          {request.error}
        </Notice>
      ) : (
        <p className="dialog-message">
          No password is saved for “{request.accountName}” ({request.service === 'smtp' ? 'sending' : 'reading'} mail).
        </p>
      )}
      <Field label={`Password for ${request.username} on ${request.host}`}>
        <PasswordInput data-autofocus value={password} onChange={(e) => setPassword(e.target.value)} />
      </Field>
      <Checkbox checked={save} onChange={setSave}>
        Save it in the encrypted vault
      </Checkbox>
    </Modal>
  );
}

function PromptView({ prompt }: { prompt: PendingPrompt }) {
  const respond: Respond = (response) => {
    useApp.getState().resolvePrompt(prompt.promptId);
    void rpc('prompt.respond', prompt.promptId, response).catch(() => undefined);
  };
  const { request } = prompt;
  if (request.kind === 'certificate') return <CertificatePrompt request={request} respond={respond} />;
  return <PasswordPrompt request={request} respond={respond} />;
}

/** Shows one question at a time, oldest first. */
export function PromptHost() {
  const prompt = useApp((s) => s.prompts[0]);
  if (!prompt) return null;
  return (
    <div className="modal-layer">
      <PromptView key={prompt.promptId} prompt={prompt} />
    </div>
  );
}
