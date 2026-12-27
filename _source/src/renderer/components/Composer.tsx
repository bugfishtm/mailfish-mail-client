/*
 * Mailfish – writing a message.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 *
 * What is being written is remembered in the encrypted store every moment (the "journal"), so
 * locking the vault or a crash loses nothing; the draft is also saved to the Drafts folder of the
 * account from time to time.
 */
import { AlertTriangle, Eye, FileText, MailCheck, Paperclip, PenLine, Save, Send, Signature as SignatureIcon, Sparkles, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { ComposeAttachment, ComposeDraft, ContactSuggestion, HeaderLine, MailAddress, Snippet } from '../../shared/types';
import { rpc } from '../api';
import { onCommand } from '../actions';
import { confirmDialog, reportError } from '../dialogs';
import { app, useApp, type ComposeTab } from '../store';
import { viewTheme } from '../theme';
import { cx, escapeHtml, formatAddress, formatBytes, isAddress, parseAddresses, plural } from '../util';
import { RichEditor, textToHtml, type RichEditorHandle } from './RichEditor';
import { Avatar, Button, IconButton, Modal, Segmented, Select, Spinner, TextInput, showMenu, showMenuAt } from './ui';

/* ------------------------------------------------------------------ */
/* Recipients                                                           */
/* ------------------------------------------------------------------ */

function RecipientField({ label, value, onChange, autoFocus, trailing }: { label: string; value: MailAddress[]; onChange: (next: MailAddress[]) => void; autoFocus?: boolean; trailing?: React.ReactNode }) {
  const [text, setText] = useState('');
  const [suggestions, setSuggestions] = useState<ContactSuggestion[]>([]);
  const [index, setIndex] = useState(0);
  const [focused, setFocused] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const ticket = useRef(0);

  useEffect(() => {
    const query = text.trim();
    const mine = ++ticket.current;
    if (query.length < 1) {
      setSuggestions([]);
      return undefined;
    }
    const timer = window.setTimeout(() => {
      rpc('contacts.suggest', query, 8)
        .then((list) => {
          if (mine !== ticket.current) return;
          const have = new Set(value.map((v) => v.address.toLowerCase()));
          setSuggestions(list.filter((s) => s.members || !have.has(s.address.toLowerCase())));
          setIndex(0);
        })
        .catch(() => undefined);
    }, 90);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);

  const add = (list: MailAddress[]) => {
    const have = new Set(value.map((v) => v.address.toLowerCase()));
    const fresh = list.filter((a) => a.address && !have.has(a.address.toLowerCase()) && Boolean(have.add(a.address.toLowerCase())));
    if (fresh.length) onChange([...value, ...fresh]);
  };

  const commit = (): boolean => {
    const raw = text.trim();
    if (!raw) return false;
    add(parseAddresses(raw));
    setText('');
    setSuggestions([]);
    return true;
  };

  const pick = (suggestion: ContactSuggestion) => {
    add(suggestion.members ?? [{ name: suggestion.name, address: suggestion.address }]);
    setText('');
    setSuggestions([]);
    input.current?.focus();
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (suggestions.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      setIndex((i) => (i + (event.key === 'ArrowDown' ? 1 : -1) + suggestions.length) % suggestions.length);
    } else if ((event.key === 'Enter' || event.key === 'Tab') && suggestions.length && text.trim() && !isAddress(text)) {
      event.preventDefault();
      pick(suggestions[index]);
    } else if (event.key === 'Enter' || event.key === ',' || event.key === ';') {
      if (text.trim()) {
        event.preventDefault();
        commit();
      } else if (event.key !== 'Enter') event.preventDefault();
    } else if (event.key === 'Tab' && text.trim()) {
      commit();
    } else if (event.key === 'Backspace' && !text && value.length) {
      onChange(value.slice(0, -1));
    } else if (event.key === 'Escape' && suggestions.length) {
      event.stopPropagation();
      setSuggestions([]);
    }
  };

  return (
    <div className="compose-field">
      <label className="compose-label">{label}</label>
      <div className={cx('recipients', focused && 'is-focused')} onClick={() => input.current?.focus()}>
        {value.map((person, i) => (
          <span
            key={`${person.address}${i}`}
            className={cx('recipient', !isAddress(person.address) && 'is-invalid')}
            title={isAddress(person.address) ? person.address : `"${person.address}" is not an e-mail address`}
            onContextMenu={(event) =>
              showMenu(event, [
                {
                  label: 'Edit',
                  onClick: () => {
                    onChange(value.filter((_, j) => j !== i));
                    setText(formatAddress(person));
                    input.current?.focus();
                  },
                },
                { label: 'Copy the address', onClick: () => void rpc('clipboard.write', person.address, false).catch(reportError) },
                { label: 'Remove', danger: true, onClick: () => onChange(value.filter((_, j) => j !== i)) },
              ])
            }
          >
            <span className="recipient-name">{person.name || person.address}</span>
            <button
              type="button"
              className="recipient-remove"
              aria-label={`Remove ${person.address}`}
              tabIndex={-1}
              onClick={(event) => {
                event.stopPropagation();
                onChange(value.filter((_, j) => j !== i));
              }}
            >
              <X size={12} />
            </button>
          </span>
        ))}
        <input
          ref={input}
          className="recipient-input"
          value={text}
          autoFocus={autoFocus}
          spellCheck={false}
          autoComplete="off"
          aria-label={label}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false);
            commit();
            window.setTimeout(() => setSuggestions([]), 120);
          }}
          onPaste={(event) => {
            const pasted = event.clipboardData.getData('text/plain');
            if (/[,;\n]/.test(pasted) || /@.*\s/.test(pasted.trim())) {
              event.preventDefault();
              add(parseAddresses(pasted));
            }
          }}
        />
        {focused && suggestions.length > 0 && (
          <div className="suggestions" onMouseDown={(event) => event.preventDefault()}>
            {suggestions.map((s, i) => (
              <button key={`${s.address}${s.name}${i}`} type="button" className={cx('suggestion', i === index && 'is-focused')} onMouseMove={() => setIndex(i)} onClick={() => pick(s)}>
                <Avatar name={s.name} address={s.address} size={24} />
                <span className="suggestion-name">{s.name || s.address}</span>
                <span className="suggestion-address">{s.members ? plural(s.members.length, 'member') : s.address}</span>
                {s.source === 'recent' && <span className="suggestion-source">recent</span>}
                {s.source === 'group' && <span className="suggestion-source">group</span>}
              </button>
            ))}
          </div>
        )}
      </div>
      {trailing}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Helpers                                                              */
/* ------------------------------------------------------------------ */

function htmlToPlain(html: string): string {
  const holder = document.createElement('div');
  holder.innerHTML = html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(div|p|li|tr|h[1-6]|blockquote)>/gi, '\n');
  return (holder.textContent ?? '').replace(/\n{3,}/g, '\n\n').trim();
}

/** Fills the placeholders of a text snippet. */
function fillSnippet(html: string, draft: Pick<ComposeDraft, 'to' | 'subject'>, me: { name: string; email: string }): string {
  const first = draft.to[0];
  const name = first?.name.trim() || (first ? first.address.split('@')[0].replace(/[._-]+/g, ' ') : '');
  const parts = name.split(/\s+/).filter(Boolean);
  const now = new Date();
  const values: Record<string, string> = {
    name,
    first_name: parts[0] ?? '',
    last_name: parts.length > 1 ? parts[parts.length - 1] : '',
    email: first?.address ?? '',
    my_name: me.name,
    my_email: me.email,
    date: now.toLocaleDateString(),
    time: now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    subject: draft.subject,
  };
  return html.replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (whole, key: string) => {
    const k = key.toLowerCase();
    if (k === 'cursor') return '<span data-mf-cursor="1"></span>';
    return k in values ? escapeHtml(values[k]) : whole;
  });
}

const ATTACH_WORDS = /\b(attach(ed|ment|ments|ing)?|enclosed|anhang|anbei|angehängt|beigefügt|im anhang|pièce jointe|adjunto|allegato|bijlage)\b/i;

function ExtraHeaders({ value, onChange }: { value: HeaderLine[]; onChange: (next: HeaderLine[]) => void }) {
  return (
    <div className="extra-headers">
      {value.map((line, i) => (
        <div key={i} className="extra-header">
          <TextInput mono placeholder="X-Header-Name" value={line.name} onChange={(e) => onChange(value.map((l, j) => (j === i ? { ...l, name: e.target.value.replace(/[^\x21-\x39\x3b-\x7e]/g, '') } : l)))} />
          <TextInput mono placeholder="value" value={line.value} onChange={(e) => onChange(value.map((l, j) => (j === i ? { ...l, value: e.target.value.replace(/[\r\n]/g, ' ') } : l)))} />
          <IconButton size="sm" icon={<X size={14} />} label="Remove" onClick={() => onChange(value.filter((_, j) => j !== i))} />
        </div>
      ))}
      <button type="button" className="link-button" onClick={() => onChange([...value, { name: '', value: '' }])}>
        Add a header line
      </button>
    </div>
  );
}

function askClose(): Promise<'save' | 'discard' | 'cancel'> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (answer: 'save' | 'discard' | 'cancel', close: () => void) => {
      if (done) return;
      done = true;
      close();
      resolve(answer);
    };
    app().openModal((close) => (
      <Modal
        title="Keep this message?"
        icon={<PenLine size={17} />}
        width={460}
        onClose={() => finish('cancel', close)}
        footer={
          <>
            <Button variant="danger" onClick={() => finish('discard', close)}>
              Discard
            </Button>
            <span className="toolbar-spacer" />
            <Button onClick={() => finish('cancel', close)}>Keep writing</Button>
            <Button variant="primary" data-autofocus onClick={() => finish('save', close)}>
              Save as draft
            </Button>
          </>
        }
      >
        <p className="dialog-message">The message has not been sent. Save it in the Drafts folder to continue later, or discard it.</p>
      </Modal>
    ));
  });
}

/* ------------------------------------------------------------------ */
/* The composer                                                         */
/* ------------------------------------------------------------------ */

export function Composer({ tab, active }: { tab: ComposeTab; active: boolean }) {
  const accounts = useApp((s) => s.data.accounts);
  const signatures = useApp((s) => s.data.signatures);
  const snippets = useApp((s) => s.data.snippets);
  const settings = useApp((s) => s.settings);
  const initial = tab.draft;

  const [accountId, setAccountId] = useState(initial.accountId);
  const [identityId, setIdentityId] = useState(initial.identityId);
  const [to, setTo] = useState(initial.to);
  const [cc, setCc] = useState(initial.cc);
  const [bcc, setBcc] = useState(initial.bcc);
  const [replyTo, setReplyTo] = useState(initial.replyTo);
  const [showCc, setShowCc] = useState(initial.cc.length > 0);
  const [showBcc, setShowBcc] = useState(initial.bcc.length > 0);
  const [showMore, setShowMore] = useState(initial.replyTo.length > 0 || initial.extraHeaders.length > 0);
  const [subject, setSubject] = useState(initial.subject);
  const [format, setFormat] = useState(initial.format);
  const [text, setText] = useState(initial.text);
  const [attachments, setAttachments] = useState<ComposeAttachment[]>(initial.attachments);
  const [requestReceipt, setRequestReceipt] = useState(initial.requestReceipt);
  const [priority, setPriority] = useState(initial.priority);
  const [extraHeaders, setExtraHeaders] = useState<HeaderLine[]>(initial.extraHeaders);
  const [busy, setBusy] = useState<'' | 'sending' | 'saving' | 'attaching'>('');
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [dropping, setDropping] = useState(false);

  const editor = useRef<RichEditorHandle>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const html = useRef(initial.html);
  const draftRef = useRef(initial.draftRef);
  const dirty = useRef(tab.dirty);
  const changedSinceSave = useRef(false);
  const closed = useRef(false);
  const journalTimer = useRef<number | undefined>(undefined);

  const account = accounts.find((a) => a.id === accountId) ?? accounts[0];
  const identity = account?.identities.find((i) => i.id === identityId) ?? account?.identities[0];

  const collect = useCallback((): ComposeDraft => {
    if (format === 'html' && editor.current) html.current = editor.current.getHtml();
    return {
      ...initial,
      accountId: account?.id ?? accountId,
      identityId: identity?.id ?? identityId,
      to,
      cc: showCc ? cc : [],
      bcc: showBcc ? bcc : [],
      replyTo: showMore ? replyTo : [],
      subject,
      format,
      html: format === 'html' ? html.current : '',
      text: format === 'plain' ? text : '',
      attachments,
      draftRef: draftRef.current,
      requestReceipt,
      priority,
      extraHeaders: showMore ? extraHeaders.filter((h) => h.name.trim()) : [],
    };
  }, [initial, account, identity, accountId, identityId, to, cc, bcc, replyTo, showCc, showBcc, showMore, subject, format, text, attachments, requestReceipt, priority, extraHeaders]);
  const latest = useRef({ collect, active });
  latest.current = { collect, active };

  /** Something was typed: remember it soon, and mark the tab. */
  const touch = useCallback(() => {
    changedSinceSave.current = true;
    if (!dirty.current) {
      dirty.current = true;
      app().updateTab(tab.id, { dirty: true });
    }
    window.clearTimeout(journalTimer.current);
    journalTimer.current = window.setTimeout(() => {
      if (!closed.current) void rpc('compose.journal', latest.current.collect()).catch(() => undefined);
    }, 1200);
  }, [tab.id]);

  // Every change of a field is a change of the draft.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    touch();
  }, [to, cc, bcc, replyTo, subject, format, text, attachments, requestReceipt, priority, extraHeaders, accountId, identityId, touch]);

  useEffect(() => {
    app().updateTab(tab.id, { title: subject.trim() || 'New message' });
  }, [subject, tab.id]);

  useEffect(() => () => window.clearTimeout(journalTimer.current), []);

  const saveDraft = useCallback(
    async (quiet = false): Promise<boolean> => {
      if (closed.current) return false;
      if (!quiet) setBusy('saving');
      try {
        const ref = await rpc('compose.saveDraft', latest.current.collect());
        if (ref) draftRef.current = ref;
        changedSinceSave.current = false;
        setSavedAt(Date.now());
        return true;
      } catch (err) {
        if (!quiet) reportError(err);
        return false;
      } finally {
        if (!quiet) setBusy('');
      }
    },
    [],
  );

  // Save to the Drafts folder in the background.
  useEffect(() => {
    const seconds = settings.compose.autosaveSeconds;
    if (seconds <= 0) return undefined;
    const timer = window.setInterval(() => {
      if (changedSinceSave.current && dirty.current && !closed.current) void saveDraft(true);
    }, seconds * 1000);
    return () => window.clearInterval(timer);
  }, [settings.compose.autosaveSeconds, saveDraft]);

  /* ---- attachments ---- */

  const attachPaths = async (paths: string[], inline = false) => {
    if (!paths.length) return;
    setBusy('attaching');
    try {
      const added = await rpc('compose.attachFiles', initial.id, paths, inline);
      setAttachments((before) => [...before, ...added]);
      if (inline) for (const item of added) if (item.inline) editor.current?.insertHtml(`<img src="mailfish-view://draft/${initial.id}/${item.id}" alt="${escapeHtml(item.filename)}" style="max-width:100%">`);
    } catch (err) {
      reportError(err);
    } finally {
      setBusy('');
    }
  };

  const attachFiles = async (files: File[], inlineImages: boolean) => {
    const paths: string[] = [];
    const loose: File[] = [];
    for (const file of files) {
      let path = '';
      try {
        path = window.mailfish.pathForFile(file);
      } catch {
        /* not a file from the disk */
      }
      if (path) paths.push(path);
      else loose.push(file);
    }
    const pictures = inlineImages && format === 'html';
    if (paths.length) {
      const images = pictures ? paths.filter((p) => /\.(png|jpe?g|gif|webp)$/i.test(p)) : [];
      const rest = paths.filter((p) => !images.includes(p));
      if (images.length) await attachPaths(images, true);
      if (rest.length) await attachPaths(rest, false);
    }
    // Pasted pictures (screenshots) have no file behind them.
    for (const file of loose) {
      if (file.size > 30 * 1024 * 1024) {
        app().toast('warn', `"${file.name}" is too large to paste. Save it and attach the file.`);
        continue;
      }
      try {
        const buffer = new Uint8Array(await file.arrayBuffer());
        let binary = '';
        for (let i = 0; i < buffer.length; i += 0x8000) binary += String.fromCharCode(...buffer.subarray(i, i + 0x8000));
        const inline = pictures && file.type.startsWith('image/');
        const name = file.name && file.name !== 'image.png' ? file.name : `picture-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.${(file.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`;
        const item = await rpc('compose.attachData', initial.id, name, file.type || 'application/octet-stream', btoa(binary), inline);
        setAttachments((before) => [...before, item]);
        if (item.inline) editor.current?.insertHtml(`<img src="mailfish-view://draft/${initial.id}/${item.id}" alt="" style="max-width:100%">`);
      } catch (err) {
        reportError(err);
      }
    }
  };

  const chooseFiles = async (inline = false) => {
    const paths = await rpc('dialog.open', { title: inline ? 'Insert picture' : 'Attach files', multiple: true, filters: inline ? [{ name: 'Pictures', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] }] : undefined }).catch(() => null);
    if (paths?.length) await attachPaths(paths, inline);
  };

  const removeAttachment = (item: ComposeAttachment) => {
    setAttachments((before) => before.filter((a) => a.id !== item.id));
    if (item.inline) {
      const node = editor.current?.element();
      node?.querySelectorAll(`img[src="mailfish-view://draft/${initial.id}/${item.id}"]`).forEach((img) => img.remove());
    }
    void rpc('compose.removeAttachment', initial.id, item.id).catch(() => undefined);
  };

  /* ---- signature and snippets ---- */

  const setSignature = (signatureId: string | null) => {
    const signature = signatures.find((s) => s.id === signatureId);
    if (format === 'plain') {
      const body = text.replace(/\n-- \n[\s\S]*$/, '');
      setText(signature ? `${body}\n-- \n${htmlToPlain(signature.html)}` : body);
      return;
    }
    const node = editor.current?.element();
    if (!node) return;
    const existing = node.querySelector('.mf-signature');
    if (!signature) existing?.remove();
    else if (existing) existing.innerHTML = signature.html;
    else {
      const holder = document.createElement('div');
      holder.className = 'mf-signature';
      holder.innerHTML = signature.html;
      const quote = node.querySelector('blockquote, .mf-quote');
      const spacer = document.createElement('div');
      spacer.innerHTML = '<br>';
      if (quote && settings.compose.replyPosition === 'above') {
        quote.parentNode?.insertBefore(holder, quote.previousElementSibling ?? quote);
      } else {
        node.appendChild(spacer);
        node.appendChild(holder);
      }
    }
    html.current = node.innerHTML;
    touch();
  };

  const insertSnippet = (snippet: Snippet) => {
    const me = { name: identity?.name ?? '', email: identity?.email ?? '' };
    const filled = fillSnippet(snippet.html, { to, subject }, me);
    if (snippet.subject && !subject.trim()) setSubject(fillSnippet(escapeHtml(snippet.subject), { to, subject }, me).replace(/<[^>]+>/g, ''));
    if (format === 'plain') {
      const area = textarea.current;
      const plain = htmlToPlain(filled);
      if (!area) return;
      const start = area.selectionStart ?? text.length;
      const end = area.selectionEnd ?? text.length;
      setText(text.slice(0, start) + plain + text.slice(end));
      window.setTimeout(() => {
        area.focus();
        area.setSelectionRange(start + plain.length, start + plain.length);
      }, 0);
      return;
    }
    editor.current?.insertHtml(filled);
    const marker = editor.current?.element()?.querySelector('[data-mf-cursor]');
    if (marker) {
      const range = document.createRange();
      range.setStartBefore(marker);
      range.collapse(true);
      const selection = document.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      marker.remove();
    }
  };

  const snippetMenu = (element: HTMLElement) => {
    if (!snippets.length) {
      app().toast('info', 'No text snippets yet. Create some in the settings under "Text snippets".', { label: 'Open', run: () => app().openSection('settings', 'snippets') });
      return;
    }
    const sorted = [...snippets].sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
    let last = '';
    const items = [];
    for (const snippet of sorted) {
      if (snippet.category !== last && items.length) items.push({ separator: true });
      last = snippet.category;
      items.push({ label: snippet.category ? `${snippet.category}: ${snippet.name}` : snippet.name, shortcut: snippet.shortcut || undefined, icon: <FileText size={14} />, onClick: () => insertSnippet(snippet) });
    }
    showMenuAt(element, [...items, { separator: true }, { label: 'Manage text snippets…', onClick: () => app().openSection('settings', 'snippets') }]);
  };

  /** A typed shortcut such as ";thanks" turns into its snippet when a space follows. */
  const onEditorKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!settings.compose.snippetTrigger || (event.key !== ' ' && event.key !== 'Enter' && event.key !== 'Tab')) return;
    const before = editor.current?.textBeforeCaret(48) ?? '';
    if (!before) return;
    const snippet = snippets.find((s) => s.shortcut && before.endsWith(s.shortcut) && (before.length === s.shortcut.length || /\s/.test(before[before.length - s.shortcut.length - 1])));
    if (!snippet) return;
    event.preventDefault();
    editor.current?.deleteBeforeCaret(snippet.shortcut.length);
    insertSnippet(snippet);
  };

  const switchFormat = async (next: 'html' | 'plain') => {
    if (next === format) return;
    if (next === 'plain') {
      const current = editor.current?.getHtml() ?? html.current;
      if (attachments.some((a) => a.inline) || /<(b|i|u|strong|em|font|span|img|table|ul|ol|h\d)\b/i.test(current)) {
        const ok = await confirmDialog({ title: 'Switch to plain text?', message: 'Formatting and pictures inside the text are lost.', confirmLabel: 'Switch' });
        if (!ok) return;
      }
      for (const item of attachments.filter((a) => a.inline)) removeAttachment(item);
      setText(htmlToPlain(current));
    } else {
      html.current = textToHtml(text);
    }
    setFormat(next);
  };

  /* ---- sending and closing ---- */

  const close = () => {
    closed.current = true;
    window.clearTimeout(journalTimer.current);
    app().closeTab(tab.id);
  };

  const send = async () => {
    if (busy) return;
    const draft = collect();
    const everyone = [...draft.to, ...draft.cc, ...draft.bcc];
    if (!everyone.length) {
      app().toast('warn', 'Add at least one recipient.');
      return;
    }
    const invalid = everyone.filter((p) => !isAddress(p.address));
    if (invalid.length) {
      app().toast('warn', `"${invalid[0].address}" is not an e-mail address.`);
      return;
    }
    if (!draft.subject.trim() && settings.compose.warnEmptySubject) {
      const ok = await confirmDialog({ title: 'Send without a subject?', message: 'The message has no subject line.', confirmLabel: 'Send anyway' });
      if (!ok) return;
    }
    if (settings.compose.warnMissingAttachment && !draft.attachments.some((a) => !a.inline)) {
      const body = draft.format === 'html' ? htmlToPlain(draft.html.replace(/<blockquote[\s\S]*$/i, '')) : draft.text.split(/\n>/)[0];
      if (ATTACH_WORDS.test(`${draft.subject}\n${body}`)) {
        const ok = await confirmDialog({ title: 'Send without an attachment?', message: 'The text mentions an attachment, but no file is attached.', confirmLabel: 'Send anyway' });
        if (!ok) return;
      }
    }
    setBusy('sending');
    try {
      const item = await rpc('compose.send', draft);
      const wait = Math.round((item.sendAt - Date.now()) / 1000);
      close();
      if (wait > 0) {
        app().toast('info', `The message is sent in ${wait} s.`, {
          label: 'Undo',
          run: () =>
            void rpc('outbox.cancel', item.id)
              .then((back) => {
                if (!back) {
                  app().toast('warn', 'Too late – the message is already on its way.');
                  return;
                }
                const id = app().openCompose(back);
                app().updateTab(id, { dirty: true });
              })
              .catch(reportError),
        });
      }
    } catch (err) {
      setBusy('');
      reportError(err);
    }
  };

  const discard = async (ask: boolean) => {
    if (ask && dirty.current) {
      const ok = await confirmDialog({ title: 'Discard this message?', message: 'What you wrote is deleted, including the copy in the Drafts folder.', confirmLabel: 'Discard', danger: true });
      if (!ok) return;
    }
    closed.current = true;
    await rpc('compose.discard', initial.id, true).catch(() => undefined);
    close();
  };

  const requestClose = async () => {
    if (busy === 'sending') return;
    const untouched = !dirty.current && !draftRef.current;
    if (untouched || !settings.general.confirmCloseWithDrafts) {
      if (untouched) await rpc('compose.discard', initial.id, false).catch(() => undefined);
      else if (await saveDraft()) await rpc('compose.discard', initial.id, false).catch(() => undefined);
      else return;
      close();
      return;
    }
    const answer = await askClose();
    if (answer === 'cancel') return;
    if (answer === 'discard') {
      await discard(false);
      return;
    }
    if (!(await saveDraft())) return;
    closed.current = true;
    await rpc('compose.discard', initial.id, false).catch(() => undefined);
    close();
    app().toast('success', 'Saved in the Drafts folder.');
  };

  const preview = async () => {
    try {
      const url = await rpc('compose.preview', collect(), viewTheme(settings));
      app().openModal((closeModal) => (
        <Modal title="This is what the recipients get" icon={<Eye size={17} />} large bodyClassName="preview-body" onClose={closeModal} footer={<Button onClick={closeModal}>Close</Button>}>
          <iframe className="message-frame" sandbox="" referrerPolicy="no-referrer" title="Preview" src={url} />
        </Modal>
      ));
    } catch (err) {
      reportError(err);
    }
  };

  const handlers = useRef({ send, saveDraft, requestClose, chooseFiles, snippetMenu });
  handlers.current = { send, saveDraft, requestClose, chooseFiles, snippetMenu };
  useEffect(
    () =>
      onCommand(`compose:${tab.id}`, (command) => {
        const h = handlers.current;
        if (command === 'send') void h.send();
        else if (command === 'saveDraft') void h.saveDraft().then((ok) => ok && app().toast('success', 'Draft saved.'));
        else if (command === 'close') void h.requestClose();
        else if (command === 'attach') void h.chooseFiles();
        else if (command === 'snippet') {
          const button = document.querySelector<HTMLElement>(`[data-compose="${tab.id}"] [data-snippets]`);
          if (button) h.snippetMenu(button);
        }
      }),
    [tab.id],
  );

  const identities = useMemo(() => accounts.filter((a) => a.enabled || a.id === accountId).flatMap((a) => a.identities.map((i) => ({ account: a, identity: i }))), [accounts, accountId]);
  const files = attachments.filter((a) => !a.inline);
  const totalSize = attachments.reduce((n, a) => n + a.size, 0);
  const keys = settings.keybindings;

  const onDrop = (event: DragEvent) => {
    setDropping(false);
    const dropped = [...event.dataTransfer.files];
    if (!dropped.length) return;
    event.preventDefault();
    event.stopPropagation();
    void attachFiles(dropped, false);
  };

  if (!account || !identity) {
    return (
      <div className="composer">
        <div className="reader-empty">This message belongs to an account that no longer exists.</div>
      </div>
    );
  }

  return (
    <div
      className={cx('composer', dropping && 'is-dropping')}
      data-compose={tab.id}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        setDropping(true);
      }}
      onDragLeave={(event) => {
        if (event.currentTarget === event.target) setDropping(false);
      }}
      onDrop={onDrop}
    >
      <div className="composer-toolbar">
        <Button variant="primary" icon={busy === 'sending' ? <Spinner size={15} /> : <Send size={15} />} disabled={!!busy} onClick={() => void send()} title={`Send (${keys['compose.send'] ?? ''})`}>
          Send
        </Button>
        <Button icon={<Paperclip size={15} />} disabled={busy === 'sending'} onClick={() => void chooseFiles()} title={`Attach files (${keys['compose.attach'] ?? ''})`}>
          Attach
        </Button>
        <Button icon={<Sparkles size={15} />} data-snippets onClick={(event) => snippetMenu(event.currentTarget)} title={`Insert a text snippet (${keys['compose.snippet'] ?? ''})`}>
          Snippets
        </Button>
        <Button
          icon={<SignatureIcon size={15} />}
          onClick={(event) =>
            showMenuAt(event.currentTarget, [
              ...signatures.map((s) => ({ label: s.name, onClick: () => setSignature(s.id) })),
              signatures.length > 0 && { separator: true },
              { label: 'No signature', onClick: () => setSignature(null) },
              { label: 'Manage signatures…', onClick: () => app().openSection('settings', 'signatures') },
            ])
          }
        >
          Signature
        </Button>
        <span className="toolbar-divider" />
        <Segmented size="sm" value={format} onChange={(value) => void switchFormat(value)} options={[{ value: 'html', label: 'Formatted' }, { value: 'plain', label: 'Plain text' }]} />
        <IconButton
          icon={<MailCheck size={16} />}
          label="Priority, read receipt and more"
          active={priority !== 'normal' || requestReceipt || showMore}
          onClick={(event) =>
            showMenuAt(event.currentTarget, [
              { label: 'High priority', checked: priority === 'high', onClick: () => setPriority(priority === 'high' ? 'normal' : 'high') },
              { label: 'Low priority', checked: priority === 'low', onClick: () => setPriority(priority === 'low' ? 'normal' : 'low') },
              { separator: true },
              { label: 'Ask for a read receipt', checked: requestReceipt, onClick: () => setRequestReceipt(!requestReceipt) },
              { separator: true },
              { label: settings.general.advancedMode ? 'Reply-To and extra header lines' : 'Different reply address (Reply-To)', checked: showMore, onClick: () => setShowMore(!showMore) },
            ])
          }
        />
        <span className="toolbar-spacer" />
        <span className="composer-state">
          {busy === 'saving' ? 'Saving…' : busy === 'attaching' ? 'Attaching…' : savedAt ? `Draft saved ${new Date(savedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}
        </span>
        <IconButton icon={<Eye size={16} />} label="Preview what the recipients get" onClick={() => void preview()} />
        <IconButton icon={<Save size={16} />} label={`Save as draft (${keys['compose.saveDraft'] ?? ''})`} onClick={() => void saveDraft().then((ok) => ok && app().toast('success', 'Draft saved.'))} />
        <IconButton danger icon={<Trash2 size={16} />} label="Discard this message" onClick={() => void discard(true)} />
      </div>

      <div className="composer-fields">
        <div className="compose-field">
          <label className="compose-label">From</label>
          <Select
            className="compose-from"
            value={`${account.id}|${identity.id}`}
            onChange={(event) => {
              const [nextAccount, nextIdentity] = event.target.value.split('|');
              const found = identities.find((i) => i.account.id === nextAccount && i.identity.id === nextIdentity);
              setAccountId(nextAccount);
              setIdentityId(nextIdentity);
              if (found && found.identity.signatureId !== identity.signatureId) setSignature(found.identity.signatureId);
            }}
          >
            {identities.map(({ account: a, identity: i }) => (
              <option key={`${a.id}|${i.id}`} value={`${a.id}|${i.id}`}>
                {i.name ? `${i.name} <${i.email}>` : i.email}
                {accounts.length > 1 ? ` – ${a.name}` : ''}
              </option>
            ))}
          </Select>
          <span className="compose-toggles">
            {!showCc && (
              <button type="button" className="link-button" onClick={() => setShowCc(true)}>
                Cc
              </button>
            )}
            {!showBcc && (
              <button type="button" className="link-button" onClick={() => setShowBcc(true)}>
                Bcc
              </button>
            )}
          </span>
        </div>
        <RecipientField label="To" value={to} onChange={setTo} autoFocus={!initial.to.length} />
        {showCc && <RecipientField label="Cc" value={cc} onChange={setCc} />}
        {showBcc && <RecipientField label="Bcc" value={bcc} onChange={setBcc} />}
        {showMore && <RecipientField label="Reply to" value={replyTo} onChange={setReplyTo} />}
        {showMore && settings.general.advancedMode && (
          <div className="compose-field">
            <label className="compose-label">Headers</label>
            <ExtraHeaders value={extraHeaders} onChange={setExtraHeaders} />
          </div>
        )}
        <div className="compose-field">
          <label className="compose-label">Subject</label>
          <input className="compose-subject" value={subject} spellCheck={settings.compose.spellcheck} autoFocus={initial.to.length > 0 && !initial.subject} onChange={(e) => setSubject(e.target.value)} />
          {priority !== 'normal' && <span className={cx('compose-flag', priority === 'high' && 'is-high')}>{priority === 'high' ? 'high priority' : 'low priority'}</span>}
        </div>
      </div>

      {files.length > 0 && (
        <div className="compose-attachments">
          {files.map((item) => (
            <span key={item.id} className="compose-attachment" title={`${item.filename} · ${item.mimeType}`}>
              <Paperclip size={13} />
              <span className="attachment-name">{item.filename}</span>
              <span className="attachment-size">{formatBytes(item.size)}</span>
              <button type="button" className="recipient-remove" aria-label={`Remove ${item.filename}`} onClick={() => removeAttachment(item)}>
                <X size={12} />
              </button>
            </span>
          ))}
          <span className={cx('compose-total', totalSize > 20 * 1024 * 1024 && 'is-large')}>
            {totalSize > 20 * 1024 * 1024 && <AlertTriangle size={13} />} {formatBytes(totalSize)} in total{totalSize > 20 * 1024 * 1024 ? ' – many servers refuse messages this large' : ''}
          </span>
        </div>
      )}

      {format === 'html' ? (
        <RichEditor
          ref={editor}
          className="composer-editor"
          initialHtml={html.current}
          placeholder="Write your message…"
          spellCheck={settings.compose.spellcheck}
          contentStyle={{ fontFamily: settings.compose.fontFamily || undefined, fontSize: settings.compose.fontSize }}
          autoFocus={initial.to.length > 0 && !!initial.subject}
          onChange={(value) => {
            html.current = value;
            touch();
          }}
          onFiles={(dropped) => void attachFiles(dropped, true)}
          onInsertImage={() => void chooseFiles(true)}
          onKeyDown={onEditorKey}
        />
      ) : (
        <textarea
          ref={textarea}
          className="composer-plain"
          value={text}
          spellCheck={settings.compose.spellcheck}
          placeholder="Write your message…"
          style={{ fontSize: settings.compose.fontSize }}
          onChange={(e) => setText(e.target.value)}
        />
      )}
      {dropping && (
        <div className="drop-hint">
          <Paperclip size={22} /> Drop the files to attach them
        </div>
      )}
    </div>
  );
}
