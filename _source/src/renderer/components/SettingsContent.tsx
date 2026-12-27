/*
 * Mailfish – settings: signatures, text snippets and tags.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { Copy, FileText, Pencil, Plus, Search, Signature as SignatureIcon, Sparkles, Tag as TagIcon, Trash2 } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import type { Signature, Snippet, Tag } from '../../shared/types';
import { errorText, rpc } from '../api';
import { confirmDialog } from '../dialogs';
import { app, useApp } from '../store';
import { isHexColor } from '../theme';
import { cx, plural } from '../util';
import { RichEditor, type RichEditorHandle } from './RichEditor';
import { Item, LinkButton, goTo, guard, plainText } from './SettingsParts';
import { Button, ColorInput, EmptyState, Field, IconButton, Modal, Notice, Section, TextInput } from './ui';

/** Asks before a dialog with changes in it is closed. */
async function discardChanges(dirty: boolean): Promise<boolean> {
  if (!dirty) return true;
  return confirmDialog({ title: 'Discard your changes?', message: 'What you changed in this dialog has not been saved.', confirmLabel: 'Discard', danger: true });
}

/* ------------------------------------------------------------------ */
/* Signatures                                                           */
/* ------------------------------------------------------------------ */

function SignatureEditor({ initial, onClose }: { initial: Signature | null; onClose: () => void }) {
  const spellcheck = useApp((s) => s.settings.compose.spellcheck);
  const [name, setName] = useState(initial?.name ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const editor = useRef<RichEditorHandle>(null);
  const dirty = useRef(false);

  const close = async () => {
    if (await discardChanges(dirty.current)) onClose();
  };
  const save = async () => {
    if (busy) return;
    if (!name.trim()) {
      setError('Please give the signature a name.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await rpc('signatures.save', { id: initial?.id, name: name.trim(), html: editor.current?.getHtml() ?? initial?.html ?? '' });
      onClose();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  return (
    <Modal
      title={initial ? 'Edit signature' : 'New signature'}
      icon={<SignatureIcon size={18} />}
      width={680}
      onClose={() => void close()}
      footer={
        <>
          <Button onClick={() => void close()}>Cancel</Button>
          <Button variant="primary" loading={busy} onClick={() => void save()}>
            Save
          </Button>
        </>
      }
    >
      <Field label="Name" hint="Only you see the name. It is what you pick in the account settings and in the composer.">
        <TextInput
          data-autofocus
          value={name}
          placeholder="Work"
          maxLength={80}
          onChange={(e) => {
            dirty.current = true;
            setName(e.target.value);
          }}
        />
      </Field>
      <Field label="Signature">
        <div className="set-editor">
          <RichEditor ref={editor} initialHtml={initial?.html ?? ''} toolbar="full" placeholder="Kind regards …" spellCheck={spellcheck} onChange={() => (dirty.current = true)} />
        </div>
      </Field>
      <div className="set-note">
        Pictures that are loaded from the web are removed from a signature – they would report to their server every time one of your messages is opened. In plain-text messages the signature is sent without its formatting.
      </div>
      {error && <Notice tone="danger">{error}</Notice>}
    </Modal>
  );
}

function openSignatureEditor(signature: Signature | null): void {
  app().openModal((close) => <SignatureEditor initial={signature} onClose={close} />);
}

export function SignaturesSettings() {
  const signatures = useApp((s) => s.data.signatures);
  const accounts = useApp((s) => s.data.accounts);
  const usedBy = (id: string): string[] => accounts.flatMap((a) => a.identities.filter((i) => i.signatureId === id).map((i) => (accounts.length > 1 || a.identities.length > 1 ? `${a.name || a.email} (${i.email})` : i.email)));

  const remove = async (signature: Signature) => {
    const users = usedBy(signature.id);
    const ok = await confirmDialog({
      title: `Delete the signature "${signature.name}"?`,
      message: users.length ? `It is used by ${users.join(', ')}. ${users.length === 1 ? 'That identity' : 'Those identities'} will have no signature afterwards.` : 'It is not used by any identity.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (ok) await guard(() => rpc('signatures.delete', signature.id));
  };

  return (
    <>
      <Section
        title="Signatures"
        description="The text that is put under your messages. Make as many as you need – each sender address can have its own."
        actions={
          <Button size="sm" variant="primary" icon={<Plus size={14} />} onClick={() => openSignatureEditor(null)}>
            New signature
          </Button>
        }
      >
        {signatures.length ? (
          signatures.map((signature) => {
            const users = usedBy(signature.id);
            return (
              <Item
                key={signature.id}
                icon={<SignatureIcon size={17} />}
                title={signature.name}
                sub={users.length ? `Used by ${users.join(', ')}` : 'Not assigned to a sender address yet'}
                preview={plainText(signature.html) || <em>(empty)</em>}
                onOpen={() => openSignatureEditor(signature)}
                actions={
                  <>
                    <IconButton size="sm" icon={<Pencil size={14} />} label="Edit" onClick={() => openSignatureEditor(signature)} />
                    <IconButton size="sm" icon={<Copy size={14} />} label="Duplicate" onClick={() => void guard(() => rpc('signatures.save', { name: `${signature.name} (copy)`, html: signature.html }))} />
                    <IconButton size="sm" icon={<Trash2 size={14} />} label="Delete" danger onClick={() => void remove(signature)} />
                  </>
                }
              />
            );
          })
        ) : (
          <EmptyState
            icon={<SignatureIcon size={30} />}
            title="No signature yet"
            action={
              <Button variant="primary" icon={<Plus size={15} />} onClick={() => openSignatureEditor(null)}>
                Create a signature
              </Button>
            }
          >
            A signature can hold your name, a phone number or a legal note, with formatting and links.
          </EmptyState>
        )}
      </Section>
      <Section title="Where a signature is used">
        <div className="section-intro">
          A signature belongs to an identity – a sender name and address of an account. Open <LinkButton onClick={() => goTo('accounts')}>Accounts</LinkButton>, choose “Edit” and pick the signature for each identity. While writing, the signature can be changed
          or left out for a single message.
        </div>
      </Section>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Text snippets                                                        */
/* ------------------------------------------------------------------ */

const PLACEHOLDERS: { token: string; text: string }[] = [
  { token: '{{first_name}}', text: 'First name of the first recipient' },
  { token: '{{last_name}}', text: 'Last name of the first recipient' },
  { token: '{{name}}', text: 'Full name of the first recipient' },
  { token: '{{email}}', text: 'Address of the first recipient' },
  { token: '{{my_name}}', text: 'Your sender name' },
  { token: '{{my_email}}', text: 'Your sender address' },
  { token: '{{date}}', text: 'Today’s date' },
  { token: '{{time}}', text: 'The current time' },
  { token: '{{subject}}', text: 'Subject of the message' },
  { token: '{{cursor}}', text: 'Where the cursor is placed after inserting' },
];

const EXAMPLES: Omit<Snippet, 'id'>[] = [
  { name: 'Thank you', shortcut: ';thanks', subject: '', category: 'Replies', html: '<div>Hello {{first_name}},</div><div><br></div><div>thank you for your message. {{cursor}}</div><div><br></div><div>Kind regards</div><div>{{my_name}}</div>' },
  {
    name: 'Received, answer follows',
    shortcut: ';ack',
    subject: '',
    category: 'Replies',
    html: '<div>Hello {{first_name}},</div><div><br></div><div>I have received your message and will get back to you by {{cursor}}.</div><div><br></div><div>Kind regards</div><div>{{my_name}}</div>',
  },
  {
    name: 'Meeting proposal',
    shortcut: ';meet',
    subject: 'Meeting proposal',
    category: 'Appointments',
    html: '<div>Hello {{first_name}},</div><div><br></div><div>would one of these dates suit you?</div><ul><li>{{cursor}}</li><li></li></ul><div>Kind regards</div><div>{{my_name}}</div>',
  },
  { name: 'Please call me back', shortcut: ';call', subject: 'Please call me back', category: 'Appointments', html: '<div>Hello {{first_name}},</div><div><br></div><div>could you call me back about {{cursor}}? You can reach me at </div><div><br></div><div>Thank you</div><div>{{my_name}}</div>' },
];

function SnippetEditor({ initial, isNew, onClose }: { initial: Omit<Snippet, 'id'> & { id?: string }; isNew: boolean; onClose: () => void }) {
  const snippets = useApp((s) => s.data.snippets);
  const spellcheck = useApp((s) => s.settings.compose.spellcheck);
  const trigger = useApp((s) => s.settings.compose.snippetTrigger);
  const [name, setName] = useState(initial.name);
  const [shortcut, setShortcut] = useState(initial.shortcut);
  const [subject, setSubject] = useState(initial.subject);
  const [category, setCategory] = useState(initial.category);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const editor = useRef<RichEditorHandle>(null);
  const dirty = useRef(false);
  const categories = useMemo(() => [...new Set(snippets.map((s) => s.category).filter(Boolean))].sort((a, b) => a.localeCompare(b)), [snippets]);

  const key = shortcut.trim();
  const clash = key ? snippets.find((s) => s.shortcut === key && s.id !== initial.id) : undefined;
  const shortcutError = /\s/.test(key) ? 'A shortcut must not contain spaces.' : clash ? `“${clash.name}” already uses this shortcut.` : key.length === 1 ? 'Use at least two characters.' : '';
  const touch = <T,>(set: (value: T) => void) => (value: T) => {
    dirty.current = true;
    set(value);
  };

  const close = async () => {
    if (await discardChanges(dirty.current)) onClose();
  };
  const save = async () => {
    if (busy) return;
    if (!name.trim()) {
      setError('Please give the snippet a name.');
      return;
    }
    if (shortcutError) {
      setError(shortcutError);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await rpc('snippets.save', { id: initial.id, name: name.trim(), shortcut: key, subject: subject.trim(), category: category.trim(), html: editor.current?.getHtml() ?? initial.html });
      onClose();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  return (
    <Modal
      title={isNew ? 'New text snippet' : 'Edit text snippet'}
      icon={<FileText size={18} />}
      width={720}
      onClose={() => void close()}
      footer={
        <>
          <Button onClick={() => void close()}>Cancel</Button>
          <Button variant="primary" loading={busy} onClick={() => void save()}>
            Save
          </Button>
        </>
      }
    >
      <div className="form-grid">
        <Field label="Name">
          <TextInput data-autofocus value={name} placeholder="Thank you" maxLength={120} onChange={(e) => touch(setName)(e.target.value)} />
        </Field>
        <Field label="Category" hint="Optional. Groups the snippets in lists.">
          <TextInput value={category} list="set-snippet-categories" placeholder="Replies" maxLength={60} onChange={(e) => touch(setCategory)(e.target.value)} />
          <datalist id="set-snippet-categories">
            {categories.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </Field>
        <Field
          label="Shortcut"
          error={shortcutError || undefined}
          hint={trigger ? 'Optional. Type it in a message, then a space, Enter or Tab, and it is replaced by the snippet. Start it with a character you rarely type, such as ; or /.' : 'Optional. Typing shortcuts is switched off under “Writing”; the snippet can still be inserted from the list.'}
        >
          <TextInput mono value={shortcut} placeholder=";thanks" maxLength={32} invalid={!!shortcutError} onChange={(e) => touch(setShortcut)(e.target.value)} />
        </Field>
        <Field label="Subject" hint="Optional. Fills in the subject when it is still empty.">
          <TextInput value={subject} maxLength={300} onChange={(e) => touch(setSubject)(e.target.value)} />
        </Field>
      </div>
      <Field label="Text">
        <div className="set-editor">
          <RichEditor ref={editor} initialHtml={initial.html} toolbar="full" placeholder="The text that is inserted …" spellCheck={spellcheck} onChange={() => (dirty.current = true)} />
        </div>
        <div className="set-placeholders">
          {PLACEHOLDERS.map((p) => (
            <button
              key={p.token}
              type="button"
              className="set-placeholder"
              title={`${p.text} – click to insert`}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                dirty.current = true;
                editor.current?.insertText(p.token);
              }}
            >
              {p.token}
            </button>
          ))}
        </div>
      </Field>
      <div className="set-note">Placeholders are filled in at the moment the snippet is inserted into a message.</div>
      {error && <Notice tone="danger">{error}</Notice>}
    </Modal>
  );
}

function openSnippetEditor(snippet: Omit<Snippet, 'id'> & { id?: string }, isNew: boolean): void {
  app().openModal((close) => <SnippetEditor initial={snippet} isNew={isNew} onClose={close} />);
}

const EMPTY_SNIPPET: Omit<Snippet, 'id'> = { name: '', shortcut: '', subject: '', html: '', category: '' };

export function SnippetsSettings() {
  const snippets = useApp((s) => s.data.snippets);
  const trigger = useApp((s) => s.settings.compose.snippetTrigger);
  const insertKey = useApp((s) => s.settings.keybindings['compose.snippet']);
  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState(false);

  const groups = useMemo(() => {
    const q = search.trim().toLowerCase();
    const shown = snippets.filter((s) => !q || [s.name, s.shortcut, s.subject, s.category, plainText(s.html, 2000)].some((v) => v.toLowerCase().includes(q)));
    const map = new Map<string, Snippet[]>();
    for (const snippet of shown) {
      const key = snippet.category.trim();
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(snippet);
    }
    return [...map.entries()].sort((a, b) => (a[0] === '' ? 1 : b[0] === '' ? -1 : a[0].localeCompare(b[0]))).map(([category, list]) => ({ category, list: list.sort((a, b) => a.name.localeCompare(b.name)) }));
  }, [snippets, search]);

  const remove = async (snippet: Snippet) => {
    const ok = await confirmDialog({ title: `Delete the snippet "${snippet.name}"?`, message: 'The text is removed from the vault. Messages you already wrote with it stay as they are.', confirmLabel: 'Delete', danger: true });
    if (ok) await guard(() => rpc('snippets.delete', snippet.id));
  };

  const addExamples = async () => {
    setAdding(true);
    const taken = new Set(snippets.map((s) => s.shortcut));
    let added = 0;
    for (const example of EXAMPLES) {
      if (snippets.some((s) => s.name === example.name)) continue;
      const ok = await guard(() => rpc('snippets.save', { ...example, shortcut: taken.has(example.shortcut) ? '' : example.shortcut }));
      if (ok) added++;
    }
    setAdding(false);
    if (added) app().toast('success', `${plural(added, 'example')} added. Change them to your own words.`);
  };

  return (
    <>
      <Section
        title="Text snippets"
        description="Texts you write again and again, ready to be inserted into a message."
        actions={
          <>
            {snippets.length > 0 && <TextInput className="set-search" leading={<Search size={14} />} placeholder="Find a snippet" value={search} onChange={(e) => setSearch(e.target.value)} />}
            <Button size="sm" variant="primary" icon={<Plus size={14} />} onClick={() => openSnippetEditor(EMPTY_SNIPPET, true)}>
              New snippet
            </Button>
          </>
        }
      >
        {!snippets.length && (
          <EmptyState
            icon={<FileText size={30} />}
            title="No text snippets yet"
            action={
              <div className="button-row">
                <Button variant="primary" icon={<Plus size={15} />} onClick={() => openSnippetEditor(EMPTY_SNIPPET, true)}>
                  Write a snippet
                </Button>
                <Button icon={<Sparkles size={15} />} loading={adding} onClick={() => void addExamples()}>
                  Add a few examples
                </Button>
              </div>
            }
          >
            A greeting, an answer you give often, directions to your office – save it once and insert it with a few keys.
          </EmptyState>
        )}
        {snippets.length > 0 && !groups.length && <div className="set-note">No snippet matches “{search}”.</div>}
        {groups.map((group) => (
          <div key={group.category || '#none'}>
            {(groups.length > 1 || group.category) && <div className="set-group-title">{group.category || 'Without category'}</div>}
            {group.list.map((snippet) => (
              <Item
                key={snippet.id}
                title={
                  <>
                    <span>{snippet.name}</span>
                    {snippet.shortcut && (
                      <span className="set-shortcut" title={trigger ? 'Type this in a message, then a space, Enter or Tab' : 'Typing shortcuts is switched off under “Writing”'}>
                        {snippet.shortcut}
                      </span>
                    )}
                  </>
                }
                sub={snippet.subject ? `Subject: ${snippet.subject}` : undefined}
                preview={plainText(snippet.html) || <em>(empty)</em>}
                onOpen={() => openSnippetEditor(snippet, false)}
                actions={
                  <>
                    <IconButton size="sm" icon={<Pencil size={14} />} label="Edit" onClick={() => openSnippetEditor(snippet, false)} />
                    <IconButton size="sm" icon={<Copy size={14} />} label="Duplicate" onClick={() => openSnippetEditor({ ...snippet, id: undefined, name: `${snippet.name} (copy)`, shortcut: '' }, true)} />
                    <IconButton size="sm" icon={<Trash2 size={14} />} label="Delete" danger onClick={() => void remove(snippet)} />
                  </>
                }
              />
            ))}
          </div>
        ))}
      </Section>
      <Section title="Using snippets">
        <ul className="set-bullets">
          <li>
            While writing, press {insertKey ? <strong>{insertKey}</strong> : 'the snippet button of the editor'} to pick a snippet from a list you can search.
          </li>
          <li>
            {trigger ? (
              <>Or type the shortcut of a snippet and then a space, Enter or Tab. </>
            ) : (
              <>
                Inserting by typing the shortcut is switched off at the moment – see <LinkButton onClick={() => goTo('compose')}>Writing</LinkButton>.{' '}
              </>
            )}
            The shortcut is then replaced by the text of the snippet.
          </li>
          <li>Snippets are stored in the encrypted vault, like everything else you write here.</li>
        </ul>
        <div className="set-gap" />
        <dl className="set-help">
          {PLACEHOLDERS.map((p) => (
            <div key={p.token} style={{ display: 'contents' }}>
              <dt>{p.token}</dt>
              <dd>{p.text}</dd>
            </div>
          ))}
        </dl>
      </Section>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Tags                                                                 */
/* ------------------------------------------------------------------ */

const TAG_COLORS = ['#f85149', '#f59e0b', '#facc15', '#3fb950', '#2dd4bf', '#58a6ff', '#7c9cff', '#bc8cff', '#f472b6', '#8b949e'];

/** An IMAP keyword is an "atom": printable ASCII without spaces and a few special characters. */
function keywordError(keyword: string): string {
  if (!keyword) return 'Please enter a keyword.';
  if (/[\s(){%*"\\\]]/.test(keyword)) return 'No spaces and none of ( ) { % * " \\ ]';
  if (/[^\x21-\x7e]/.test(keyword)) return 'Only plain letters, digits and signs such as - _ $ .';
  return '';
}

function suggestKeyword(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[^\x20-\x7e]/g, '')
    .trim()
    .replace(/\s+/g, '_')
    .replace(/[(){%*"\\\]]/g, '')
    .slice(0, 40);
}

function TagEditor({ initial, onClose }: { initial: Tag | null; onClose: () => void }) {
  const tags = useApp((s) => s.data.tags);
  const [name, setName] = useState(initial?.name ?? '');
  const [color, setColor] = useState(initial?.color ?? TAG_COLORS[tags.length % TAG_COLORS.length]);
  const [keyword, setKeyword] = useState(initial?.keyword ?? '');
  const [typedKeyword, setTypedKeyword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const effective = initial ? initial.keyword : (typedKeyword ? keyword : suggestKeyword(name)).trim();
  const exists = !initial && tags.some((t) => t.keyword.toLowerCase() === effective.toLowerCase());
  const problem = initial ? '' : exists ? 'A tag with this keyword already exists.' : effective || typedKeyword || name.trim() ? keywordError(effective) : '';
  const valid = name.trim().length > 0 && isHexColor(color) && !!effective && !problem;

  const save = async () => {
    if (!valid || busy) return;
    setBusy(true);
    setError('');
    try {
      await rpc('tags.save', { keyword: effective, name: name.trim(), color });
      onClose();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  return (
    <Modal
      title={initial ? 'Edit tag' : 'New tag'}
      icon={<TagIcon size={18} />}
      width={480}
      onClose={onClose}
      onSubmit={() => void save()}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={!valid} onClick={() => void save()}>
            Save
          </Button>
        </>
      }
    >
      <Field label="Name">
        <TextInput data-autofocus value={name} placeholder="Invoices" maxLength={60} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label="Colour">
        <ColorInput value={color} onChange={setColor} />
        <div className="set-swatches">
          {TAG_COLORS.map((c) => (
            <button key={c} type="button" className={cx('swatch', color.toLowerCase() === c && 'is-active')} style={{ background: c }} title={c} onClick={() => setColor(c)} />
          ))}
        </div>
      </Field>
      <Field
        label="Keyword on the server"
        error={problem || undefined}
        hint={
          initial
            ? 'The keyword cannot be changed afterwards: it is what is stored on the messages.'
            : 'This is what is stored on the message on the mail server, so the tag is there on every device. Other mail programs show it under this keyword.'
        }
      >
        <TextInput
          mono
          value={initial ? initial.keyword : typedKeyword ? keyword : suggestKeyword(name)}
          disabled={!!initial}
          invalid={!!problem}
          maxLength={60}
          onChange={(e) => {
            setTypedKeyword(true);
            setKeyword(e.target.value);
          }}
        />
      </Field>
      {error && <Notice tone="danger">{error}</Notice>}
    </Modal>
  );
}

function openTagEditor(tag: Tag | null): void {
  app().openModal((close) => <TagEditor initial={tag} onClose={close} />);
}

export function TagsSettings() {
  const tags = useApp((s) => s.data.tags);
  const remove = async (tag: Tag) => {
    const ok = await confirmDialog({
      title: `Delete the tag "${tag.name}"?`,
      message: 'The tag disappears from Mailfish.',
      detail: `Messages that carry it keep the keyword “${tag.keyword}” on the server. Create a tag with the same keyword and they show it again.`,
      confirmLabel: 'Delete tag',
      danger: true,
    });
    if (ok) await guard(() => rpc('tags.delete', tag.keyword));
  };
  return (
    <>
      <Section
        title="Tags"
        description="Coloured labels for messages. A message can carry several, and the list can be filtered by them."
        actions={
          <Button size="sm" variant="primary" icon={<Plus size={14} />} onClick={() => openTagEditor(null)}>
            New tag
          </Button>
        }
      >
        {tags.length ? (
          <div className="table">
            <div className="table-row table-head set-grid-tags">
              <span />
              <span>Name</span>
              <span>Keyword</span>
              <span />
            </div>
            {tags.map((tag) => (
              <div key={tag.keyword} className="table-row set-grid-tags" onDoubleClick={() => openTagEditor(tag)}>
                <span className="set-tag-dot" style={{ background: tag.color }} />
                <span className="cell-ellipsis">{tag.name}</span>
                <span className="cell-ellipsis mono text-muted">{tag.keyword}</span>
                <span className="set-item-actions">
                  <IconButton size="sm" icon={<Pencil size={13} />} label="Edit" onClick={() => openTagEditor(tag)} />
                  <IconButton size="sm" icon={<Trash2 size={13} />} label="Delete" danger onClick={() => void remove(tag)} />
                </span>
              </div>
            ))}
          </div>
        ) : (
          <EmptyState
            icon={<TagIcon size={30} />}
            title="No tags"
            action={
              <Button variant="primary" icon={<Plus size={15} />} onClick={() => openTagEditor(null)}>
                Create a tag
              </Button>
            }
          >
            Tags mark messages across folders – “Invoices”, “Waiting for answer”, a project name.
          </EmptyState>
        )}
      </Section>
      <Section title="How tags are stored">
        <ul className="set-bullets">
          <li>A tag is an IMAP keyword on the message itself. It lives on the mail server, not only in Mailfish, so it is there on every device.</li>
          <li>
            The keywords <span className="mono">$label1</span> to <span className="mono">$label5</span> are the ones Thunderbird uses for its five standard tags, so those show up in both programs.
          </li>
          <li>A few mail servers do not accept keywords of your own. On those, tags cannot be stored.</li>
          <li>Filter rules can set tags automatically, and the search understands them: type <span className="mono">tag:Invoices</span> in the search field.</li>
        </ul>
      </Section>
    </>
  );
}
