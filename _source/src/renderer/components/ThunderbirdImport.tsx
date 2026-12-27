/*
 * Mailfish – the dialog that imports a Thunderbird profile.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { ArrowLeft, BookUser, CheckCircle2, Filter, FolderOpen, Import, Mail, Tag as TagIcon } from 'lucide-react';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { ThunderbirdPreview, ThunderbirdProfile, ThunderbirdResult } from '../../shared/types';
import { errorText, rpc } from '../api';
import { app } from '../store';
import { formatIso, plural } from '../util';
import { Badge, Button, Checkbox, Modal, Notice, Spinner } from './ui';

export function openThunderbirdImport(): void {
  app().openModal((close) => <ThunderbirdImport onClose={close} />);
}

const toggled = (set: Set<string>, key: string, on: boolean): Set<string> => {
  const next = new Set(set);
  if (on) next.add(key);
  else next.delete(key);
  return next;
};

function Part({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <section className="import-part">
      <h3>
        {icon} {title}
      </h3>
      {children}
    </section>
  );
}

function ThunderbirdImport({ onClose }: { onClose: () => void }) {
  const [profiles, setProfiles] = useState<ThunderbirdProfile[] | null>(null);
  const [preview, setPreview] = useState<ThunderbirdPreview | null>(null);
  const [result, setResult] = useState<ThunderbirdResult | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [accounts, setAccounts] = useState<Set<string>>(new Set());
  const [books, setBooks] = useState<Set<string>>(new Set());
  const [rules, setRules] = useState<Set<string>>(new Set());
  const [tags, setTags] = useState(true);
  const [connect, setConnect] = useState(true);

  const run = async (what: string, work: () => Promise<void>) => {
    setBusy(what);
    setError('');
    try {
      await work();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy('');
    }
  };

  const look = (dir: string) =>
    run('Reading the profile…', async () => {
      const found = await rpc('thunderbird.preview', dir);
      setPreview(found);
      setAccounts(new Set(found.accounts.filter((a) => a.state === 'new').map((a) => a.key)));
      setBooks(new Set(found.books.filter((b) => b.kind !== 'unsupported').map((b) => b.key)));
      setRules(new Set(found.rules.filter((r) => r.state !== 'unsupported').map((r) => r.key)));
      setTags(true);
    });

  useEffect(() => {
    void run('Looking for Thunderbird…', async () => setProfiles(await rpc('thunderbird.profiles')));
  }, []);

  const pick = async () => {
    const chosen = await rpc('dialog.open', { title: 'Choose the folder of the Thunderbird profile', directory: true }).catch(() => null);
    if (chosen?.[0]) await look(chosen[0]);
  };

  // Filters need their account: one that is there already, or one that is being imported now.
  const usable = useMemo(() => new Set(preview?.accounts.filter((a) => a.state === 'exists' || accounts.has(a.key)).map((a) => a.key)), [preview, accounts]);
  const chosenRules = preview?.rules.filter((r) => rules.has(r.key) && usable.has(r.account)) ?? [];
  const nothing = !accounts.size && !books.size && !chosenRules.length && !(tags && preview?.tags.length);

  const start = () =>
    run('Importing…', async () => {
      if (!preview) return;
      setResult(await rpc('thunderbird.import', preview.dir, { accounts: [...accounts], books: [...books], rules: chosenRules.map((r) => r.key), tags, connect }));
    });

  if (result) {
    const lines = [
      result.accounts > 0 && plural(result.accounts, 'account'),
      result.signatures > 0 && plural(result.signatures, 'signature'),
      result.contacts > 0 && plural(result.contacts, 'contact'),
      result.tags > 0 && plural(result.tags, 'tag'),
      result.rules > 0 && plural(result.rules, 'filter rule'),
    ].filter(Boolean);
    return (
      <Modal title="Thunderbird profile imported" icon={<CheckCircle2 size={17} className="text-success" />} width={560} onClose={onClose} footer={<Button variant="primary" data-autofocus onClick={onClose}>Done</Button>}>
        <p className="dialog-message">{lines.length ? `Imported: ${lines.join(', ')}.` : 'There was nothing new to import.'}</p>
        {result.known > 0 && <p className="dialog-detail">{plural(result.known, 'contact')} {result.known === 1 ? 'was' : 'were'} here already and stayed as {result.known === 1 ? 'it is' : 'they are'}.</p>}
        {result.accounts > 0 && <Notice tone="info">{connect ? 'Mailfish now asks for the password of each account and then fetches the messages from the server.' : 'The accounts are switched off. Switch them on under Settings › Accounts; Mailfish then asks for the password.'}</Notice>}
        {result.notes.length > 0 && (
          <ul className="set-bullets import-notes">
            {result.notes.map((note, i) => (
              <li key={i}>{note}</li>
            ))}
          </ul>
        )}
      </Modal>
    );
  }

  if (!preview) {
    return (
      <Modal title="Import a Thunderbird profile" icon={<Import size={17} />} width={560} onClose={onClose} footer={<Button onClick={onClose}>Cancel</Button>}>
        <p className="dialog-message">Mailfish can import your accounts with their signatures, your address books, tags and message filters. The profile is only read; Thunderbird keeps working as before.</p>
        {error && <Notice tone="danger">{error}</Notice>}
        {busy ? (
          <div className="import-busy">
            <Spinner size={16} /> {busy}
          </div>
        ) : (
          <div className="import-profiles">
            {profiles?.map((profile) => (
              <button key={profile.dir} type="button" className="import-profile" onClick={() => void look(profile.dir)}>
                <Import size={16} />
                <span>
                  <b>{profile.name}</b> {profile.isDefault && <Badge tone="accent">in use</Badge>}
                  <small title={profile.dir}>last changed {formatIso(new Date(profile.changedAt).toISOString())}</small>
                </span>
              </button>
            ))}
            {profiles?.length === 0 && <Notice tone="info">No Thunderbird profile was found for this Windows user. If you have one somewhere else, for example a copy from another computer, choose its folder.</Notice>}
            <Button icon={<FolderOpen size={14} />} onClick={() => void pick()}>
              Choose a folder…
            </Button>
          </div>
        )}
      </Modal>
    );
  }

  const unsupported = preview.rules.filter((r) => r.state === 'unsupported');
  return (
    <Modal
      title="What should be imported?"
      icon={<Import size={17} />}
      width={680}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" icon={<ArrowLeft size={14} />} disabled={Boolean(busy)} onClick={() => setPreview(null)}>
            Back
          </Button>
          <span className="toolbar-spacer" />
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={nothing || Boolean(busy)} onClick={() => void start()}>
            {busy ? 'Working…' : 'Import'}
          </Button>
        </>
      }
    >
      {error && <Notice tone="danger">{error}</Notice>}
      <Part icon={<Mail size={15} />} title="Accounts">
        {!preview.accounts.length && <p className="import-none">No mail account in this profile.</p>}
        {preview.accounts.map((account) => (
          <div key={account.key} className="import-row">
            <Checkbox checked={accounts.has(account.key)} disabled={account.state !== 'new'} onChange={(on) => setAccounts(toggled(accounts, account.key, on))}>
              <b>{account.name}</b> {account.email && account.email !== account.name && <span className="text-muted">{account.email}</span>}{' '}
              {account.state === 'exists' && <Badge>already in Mailfish</Badge>}
              {account.state === 'unsupported' && <Badge tone="warn">not possible</Badge>}
            </Checkbox>
            <small>
              {account.state !== 'unsupported' && `${account.server}${account.identities > 1 ? ` · ${account.identities} addresses` : ''}${account.signatures ? ` · ${plural(account.signatures, 'signature')}` : ''}`}
              {account.notes.map((note) => (
                <span key={note}>{note}</span>
              ))}
            </small>
          </div>
        ))}
        {accounts.size > 0 && (
          <div className="import-row">
            <Checkbox checked={connect} onChange={setConnect}>
              Connect at once
            </Checkbox>
            <small>Passwords are not imported. Mailfish asks for the password of each account.</small>
          </div>
        )}
      </Part>
      {preview.books.length > 0 && (
        <Part icon={<BookUser size={15} />} title="Address books">
          {preview.books.map((book) => (
            <div key={book.key} className="import-row">
              <Checkbox checked={books.has(book.key)} disabled={book.kind === 'unsupported'} onChange={(on) => setBooks(toggled(books, book.key, on))}>
                <b>{book.name}</b> {book.kind === 'carddav' ? <Badge tone="accent">synchronised</Badge> : book.kind === 'unsupported' ? <Badge tone="warn">not possible</Badge> : <span className="text-muted">{plural(book.contacts, 'contact')}</span>}
              </Checkbox>
              {(book.note || book.kind === 'carddav' || book.lists > 0) && (
                <small>{book.note || (book.kind === 'carddav' ? 'Its contacts come from the server once you have entered the password.' : `${plural(book.lists, 'mailing list')} become${book.lists === 1 ? 's a category' : ' categories'} of the contacts`)}</small>
              )}
            </div>
          ))}
        </Part>
      )}
      {preview.tags.length > 0 && (
        <Part icon={<TagIcon size={15} />} title="Tags">
          <div className="import-row">
            <Checkbox checked={tags} onChange={setTags}>
              {preview.tags.map((tag) => (
                <span key={tag.keyword} className="import-tag">
                  <i style={{ background: tag.color }} /> {tag.name}
                </span>
              ))}
            </Checkbox>
          </div>
        </Part>
      )}
      {preview.rules.length > 0 && (
        <Part icon={<Filter size={15} />} title="Message filters">
          {preview.rules
            .filter((rule) => rule.state !== 'unsupported')
            .map((rule) => (
              <div key={rule.key} className="import-row">
                <Checkbox checked={rules.has(rule.key) && usable.has(rule.account)} disabled={!usable.has(rule.account)} onChange={(on) => setRules(toggled(rules, rule.key, on))}>
                  <b>{rule.name}</b> {!rule.enabled && <Badge>switched off</Badge>}
                </Checkbox>
                {(rule.note || !usable.has(rule.account)) && <small>{usable.has(rule.account) ? rule.note : 'Belongs to an account that is not imported.'}</small>}
              </div>
            ))}
          {unsupported.length > 0 && (
            <details className="import-details">
              <summary>{plural(unsupported.length, 'filter')} without an equivalent in Mailfish</summary>
              <ul className="set-bullets">
                {unsupported.map((rule) => (
                  <li key={rule.key}>
                    <b>{rule.name}</b>: {rule.note}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </Part>
      )}
      {preview.notes.map((note) => (
        <Notice key={note} tone="info">
          {note}
        </Notice>
      ))}
    </Modal>
  );
}
