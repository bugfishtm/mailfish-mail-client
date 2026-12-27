/*
 * Mailfish – reading a message. The text itself is drawn in a sandboxed frame (no scripts, no
 * network, a process of its own); everything around it – header, warnings, attachments – is ours.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import {
  Archive,
  BellOff,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  Copy,
  Download,
  ExternalLink,
  Eye,
  File as FileIcon,
  FileArchive,
  FileAudio,
  FileImage,
  FileText,
  FileVideo,
  FolderInput,
  Forward,
  ImageOff,
  Images,
  Mail,
  MailOpen,
  MailWarning,
  MoreHorizontal,
  Paperclip,
  PenLine,
  Reply,
  ReplyAll,
  Search,
  ShieldAlert,
  ShieldCheck,
  Star,
  Trash2,
  TriangleAlert,
  UserPlus,
  UserRound,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { AttachmentInfo, AuthVerdict, BodyMode, MailAddress, MessageRef, MessageRow, MessageView } from '../../shared/types';
import { errorCode, errorText, onEvent, rpc } from '../api';
import { archiveMessages, compose, deleteMessages, idOf, junkMessages, moveWithPicker, noteView, onCommand, openLink, parseId, replyTo, setFlagged, setRead, targets, targetsOfRows, type Targets } from '../actions';
import { confirmDialog, reportError } from '../dialogs';
import { app, mail, useApp, useMail, type MessageTab } from '../store';
import { openOptions } from '../theme';
import { cx, formatBytes, fullDate, messageDate, plural } from '../util';
import { openContactEditor, showContact } from './ContactsPage';
import { contactIdOf, messageMenu } from './messageMenu';
import { Avatar, Badge, Button, EmptyState, IconButton, Modal, Notice, Segmented, Spinner, showMenu, showMenuAt } from './ui';

/* ------------------------------------------------------------------ */
/* Pieces                                                               */
/* ------------------------------------------------------------------ */

function attachmentIcon(attachment: AttachmentInfo): ReactNode {
  const type = attachment.mimeType;
  if (type.startsWith('image/')) return <FileImage size={18} />;
  if (type.startsWith('audio/')) return <FileAudio size={18} />;
  if (type.startsWith('video/')) return <FileVideo size={18} />;
  if (/zip|compressed|tar|rar|7z/.test(type)) return <FileArchive size={18} />;
  if (type.startsWith('text/') || /pdf|word|document|sheet|presentation/.test(type)) return <FileText size={18} />;
  return <FileIcon size={18} />;
}

function canPreview(attachment: AttachmentInfo): boolean {
  const type = attachment.mimeType;
  return /^image\/(png|jpeg|gif|webp|bmp)$/.test(type) || type.startsWith('text/') || type === 'application/json' || type === 'message/rfc822';
}

function previewAttachment(view: MessageView, attachment: AttachmentInfo): void {
  app().openModal((close) => (
    <Modal title={attachment.filename || 'Attachment'} icon={<Eye size={17} />} large bodyClassName="preview-body" onClose={close} footer={<Button onClick={close}>Close</Button>}>
      {/* Shown in the same kind of sandbox as the message: nothing in the file can run or phone home. */}
      <iframe className="message-frame" sandbox="" referrerPolicy="no-referrer" title="Attachment preview" src={`${view.url}preview/${attachment.id}`} />
    </Modal>
  ));
}

async function openAttachment(view: MessageView, attachment: AttachmentInfo): Promise<void> {
  if (attachment.risky) {
    app().toast('warn', `"${attachment.filename}" is a kind of file that can run code. Mailfish does not open it directly – save it first if you are sure about it.`);
    return;
  }
  const ok = await confirmDialog({
    title: 'Open with another program?',
    message: `"${attachment.filename}" is written to a temporary file, unencrypted, and handed to the program Windows uses for this type. Mailfish deletes the temporary file when the vault is locked.`,
    confirmLabel: 'Open',
  });
  if (ok) await rpc('mail.openAttachment', view.ref, attachment.id).catch(reportError);
}

function Attachments({ view }: { view: MessageView }) {
  const files = view.attachments.filter((a) => !a.inline);
  const warn = useApp((s) => s.settings.security.warnRiskyAttachments);
  if (!files.length) return null;
  const total = files.reduce((n, a) => n + a.size, 0);
  const menu = (event: React.MouseEvent, attachment: AttachmentInfo) =>
    showMenu(event, [
      canPreview(attachment) && { label: 'Preview', icon: <Eye size={14} />, onClick: () => previewAttachment(view, attachment) },
      { label: 'Save as…', icon: <Download size={14} />, onClick: () => void rpc('mail.saveAttachment', view.ref, attachment.id).then((path) => path && app().toast('success', `Saved to ${path}`)).catch(reportError) },
      { label: 'Open with another program…', icon: <ExternalLink size={14} />, disabled: attachment.risky, onClick: () => void openAttachment(view, attachment) },
    ]);
  return (
    <div className="attachments">
      <div className="attachments-head">
        <Paperclip size={14} />
        <span>
          {plural(files.length, 'attachment')} · {formatBytes(total)}
        </span>
        {files.length > 1 && (
          <button type="button" className="link-button" onClick={() => void rpc('mail.saveAllAttachments', view.ref).then((count) => count > 0 && app().toast('success', `${plural(count, 'file')} saved.`)).catch(reportError)}>
            Save all…
          </button>
        )}
      </div>
      <div className="attachment-list">
        {files.map((attachment) => (
          <button
            key={attachment.id}
            type="button"
            className={cx('attachment', attachment.risky && warn && 'is-risky')}
            title={attachment.risky ? `${attachment.filename}\nThis kind of file can run code when it is opened.` : `${attachment.filename}\n${attachment.mimeType}`}
            onClick={(event) => (canPreview(attachment) ? previewAttachment(view, attachment) : menu(event, attachment))}
            onContextMenu={(event) => menu(event, attachment)}
          >
            <span className="attachment-icon">{attachment.risky && warn ? <TriangleAlert size={18} /> : attachmentIcon(attachment)}</span>
            <span className="attachment-text">
              <span className="attachment-name">{attachment.filename || 'unnamed'}</span>
              <span className="attachment-size">
                {formatBytes(attachment.size)}
                {attachment.risky && warn ? ' · can run code' : ''}
              </span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

const VERDICT_TONE: Record<string, 'success' | 'danger' | 'warn' | 'neutral'> = { pass: 'success', fail: 'danger', softfail: 'warn', temperror: 'warn', permerror: 'warn', policy: 'warn' };

function AuthBadge({ label, verdict, server }: { label: string; verdict: AuthVerdict; server: string }) {
  if (!verdict || verdict === 'none') return null;
  const explain: Record<string, string> = {
    SPF: 'whether the sending server is allowed to send for this domain',
    DKIM: 'whether the message carries a valid signature of the sending domain',
    DMARC: 'whether the visible sender address matches what SPF/DKIM confirmed',
  };
  return (
    <span title={`${label} ${verdict} – ${explain[label]}.${server ? `\nChecked by ${server}.` : ''}`}>
      <Badge tone={VERDICT_TONE[verdict] ?? 'neutral'}>
        {label} {verdict}
      </Badge>
    </span>
  );
}

function People({ label, list }: { label: string; list: MailAddress[] }) {
  if (!list.length) return null;
  return (
    <div className="people-line">
      <span className="people-label">{label}</span>
      <span className="people-list">
        {list.map((person, i) => (
          <button key={`${person.address}${i}`} type="button" className="person" title={person.address} onClick={(event) => void personMenu(event.currentTarget, person)}>
            {person.name || person.address}
            {person.name && <span className="person-address"> &lt;{person.address}&gt;</span>}
          </button>
        ))}
      </span>
    </div>
  );
}

/** "Northwind club <club.example.org>" is shown as its name; a bare id stays as it is. */
function listName(listId: string): string {
  const named = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(listId);
  return named ? named[1].trim() || named[2] : listId.replace(/[<>]/g, '').trim();
}

async function personMenu(element: HTMLElement, person: MailAddress): Promise<void> {
  const domain = person.address.split('@')[1] ?? '';
  const contactId = await contactIdOf(person.address);
  showMenuAt(element, [
    { label: `Write to ${person.name || person.address}`, icon: <PenLine size={14} />, onClick: () => void compose('new', null, { to: person.name ? `${person.name} <${person.address}>` : person.address }) },
    contactId
      ? { label: 'Show in the contacts', icon: <UserRound size={14} />, onClick: () => showContact(contactId) }
      : { label: 'Add to the contacts…', icon: <UserPlus size={14} />, onClick: () => openContactEditor({ name: person.name, email: person.address }) },
    { label: 'Copy the address', icon: <Copy size={14} />, onClick: () => void rpc('clipboard.write', person.address, false).catch(reportError) },
    {
      label: 'Show all mail from this address',
      icon: <Search size={14} />,
      onClick: () => {
        app().set({ activeTabId: null, section: 'mail' });
        mail().setQuery(`from:${person.address}`, 'all');
      },
    },
    { separator: true },
    { label: `Always load pictures from ${person.address}`, icon: <Images size={14} />, onClick: () => void rpc('mail.allowImages', person.address, true).catch(reportError) },
    !!domain && { label: `Always load pictures from @${domain}`, onClick: () => void rpc('mail.allowImages', `@${domain}`, true).catch(reportError) },
    { label: 'Never load pictures from this address', icon: <ImageOff size={14} />, onClick: () => void rpc('mail.allowImages', person.address, false).catch(reportError) },
  ]);
}

/* ------------------------------------------------------------------ */
/* The reader                                                           */
/* ------------------------------------------------------------------ */

interface ReaderProps {
  /** "pane" or the id of the tab – the address for commands. */
  readerKey: string;
  messageRef: MessageRef;
  active: boolean;
  /** The line of the list this message is, when it is not part of a conversation. */
  listRow?: MessageRow;
  onGone?: () => void;
  header?: ReactNode;
}

function Reader({ readerKey, messageRef, active, listRow, onGone, header }: ReaderProps) {
  const settings = useApp((s) => s.settings);
  const tags = useApp((s) => s.data.tags);
  const id = idOf(messageRef);
  const [view, setView] = useState<MessageView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [mode, setMode] = useState<BodyMode | undefined>(undefined);
  const [loadImages, setLoadImages] = useState(false);
  const [details, setDetails] = useState(false);
  const [receiptDone, setReceiptDone] = useState(false);
  const token = useRef<string | null>(null);
  // The contact the sender is, for the menus ("Show in the contacts" instead of "Add").
  const [senderContact, setSenderContact] = useState<string | null>(null);
  const contactsVersion = useApp((s) => s.contactsVersion);
  const latest = useRef({ view, active, onGone, senderContact });
  latest.current = { view, active, onGone, senderContact };
  const senderAddress = view?.meta.from[0]?.address ?? '';
  useEffect(() => {
    let alive = true;
    setSenderContact(null);
    if (senderAddress) void contactIdOf(senderAddress).then((found) => alive && setSenderContact(found));
    return () => {
      alive = false;
    };
  }, [senderAddress, contactsVersion]);

  // Another message: start from its defaults.
  useEffect(() => {
    setMode(undefined);
    setLoadImages(false);
    setDetails(false);
    setReceiptDone(false);
  }, [id]);

  const options = useMemo(() => openOptions(settings, { mode, loadImages }), [settings.appearance.themeId, settings.appearance.accent, settings.appearance.customThemes, settings.reading.darkReader, settings.reading.textSize, settings.reading.collapseQuotes, settings.reading.monospacePlainText, settings.reading.preferPlainText, settings.privacy.remoteImages, settings.privacy.blockTrackers, mode, loadImages]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    rpc('mail.open', messageRef, options)
      .then((next) => {
        if (cancelled) {
          void rpc('mail.closeView', next.token).catch(() => undefined);
          return;
        }
        const old = token.current;
        token.current = next.token;
        setView(next);
        setLoading(false);
        noteView(readerKey, next);
        if (old) void rpc('mail.closeView', old).catch(() => undefined);
      })
      .catch((err) => {
        if (cancelled) return;
        setLoading(false);
        if (errorCode(err) === 'GONE') {
          setView(null);
          latest.current.onGone?.();
        }
        setError(errorText(err));
      });
    return () => {
      cancelled = true;
    };
    // messageRef is identified by its id
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, options, readerKey]);

  // The sandboxed document is released when the reader goes away.
  useEffect(
    () => () => {
      noteView(readerKey, null);
      if (token.current) void rpc('mail.closeView', token.current).catch(() => undefined);
      token.current = null;
    },
    [readerKey],
  );

  const current = view && view.id === id ? view : null;
  const flags = current?.meta.flags ?? [];
  const seen = listRow ? listRow.seen : flags.includes('\\Seen');
  const flagged = listRow ? listRow.flagged : flags.includes('\\Flagged');
  const isJunk = current ? current.role === 'junk' || flags.some((f) => f.toLowerCase() === '$junk') : false;

  const oneTarget = (): Targets => {
    if (listRow) return targetsOfRows([listRow]);
    if (readerKey !== 'pane') return targets();
    return { refs: [messageRef], rows: [], tabId: null, seen, flagged, junk: isJunk };
  };

  // An opened message counts as read after the time chosen in the settings.
  useEffect(() => {
    if (!current || !active || seen || current.role === 'drafts') return undefined;
    const seconds = settings.reading.markReadSeconds;
    if (seconds < 0) return undefined;
    const timer = window.setTimeout(() => {
      if (listRow) setRead(targetsOfRows([listRow]), true);
      else void rpc('mail.setFlags', [messageRef], { seen: true }).catch(() => undefined);
    }, seconds * 1000);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.id, active, seen, settings.reading.markReadSeconds]);

  const print = () => void rpc('mail.print', messageRef, options).catch(reportError);

  useEffect(
    () =>
      onCommand(`reader:${readerKey}`, (command) => {
        if (command === 'loadImages') setLoadImages(true);
        else if (command === 'source') setMode((m) => (m === 'source' ? undefined : 'source'));
        else if (command === 'print') void rpc('mail.print', messageRef, options).catch(reportError);
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [readerKey, id, options],
  );

  // Clicks and right clicks inside the frame arrive through the main process.
  useEffect(() => {
    const offLink = onEvent('mail-link', (event) => {
      const v = latest.current.view;
      if (v && event.token === v.token) void openLink(event.url, v.links);
    });
    const offContext = onEvent('mail-context', (event) => {
      const v = latest.current.view;
      if (!v || !latest.current.active) return;
      const scale = app().settings.appearance.uiScale || 1;
      const at = { clientX: event.x / scale, clientY: event.y / scale };
      const sender = v.meta.from[0];
      showMenu(at, [
        !!event.linkUrl && { label: /^mailto:/i.test(event.linkUrl) ? 'Write to this address' : 'Open link in the browser', icon: <ExternalLink size={14} />, onClick: () => void openLink(event.linkUrl, v.links) },
        !!event.linkUrl && { label: 'Copy link address', icon: <Copy size={14} />, onClick: () => void rpc('clipboard.write', event.linkUrl.replace(/^mailto:/i, ''), false).catch(reportError) },
        !!event.selection && { label: 'Copy', icon: <Copy size={14} />, onClick: () => void rpc('clipboard.write', event.selection, false).catch(reportError) },
        !!event.selection &&
          event.selection.length < 200 && {
            label: `Search mail for "${event.selection.trim().slice(0, 40)}"`,
            icon: <Search size={14} />,
            onClick: () => {
              app().set({ activeTabId: null, section: 'mail' });
              mail().setQuery(`"${event.selection.trim().replace(/"/g, '')}"`, 'all');
            },
          },
        { separator: true },
        ...messageMenu(readerKey === 'pane' && !listRow ? { refs: [v.ref], rows: [], tabId: null, seen: v.meta.flags.includes('\\Seen'), flagged: v.meta.flags.includes('\\Flagged'), junk: v.role === 'junk' } : listRow ? targetsOfRows([listRow]) : targets(), {
          ref: v.ref,
          subject: v.meta.subject,
          address: sender?.address ?? '',
          name: sender?.name ?? '',
          draft: v.role === 'drafts',
          keywords: v.meta.flags,
          listId: v.meta.listId,
          reader: `reader:${readerKey}`,
          contactId: latest.current.senderContact,
        }),
      ]);
    });
    return () => {
      offLink();
      offContext();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readerKey, listRow]);

  if (!current) {
    return (
      <div className="reader">
        {header}
        <div className="reader-empty">
          {loading ? (
            <Spinner size={20} />
          ) : (
            <EmptyState icon={<CircleAlert size={28} />} title="This message cannot be shown">
              {error}
            </EmptyState>
          )}
        </div>
      </div>
    );
  }

  const meta = current.meta;
  const sender = meta.from[0] ?? { name: '', address: '' };
  const isDraft = current.role === 'drafts' || flags.includes('\\Draft');
  const mismatches = current.links.filter((l) => l.mismatch).length;
  const removed = current.removed.scripts + current.removed.forms + current.removed.embeds;
  const policy = settings.privacy.remoteImages;
  const shownTags = tags.filter((t) => flags.includes(t.keyword));
  const more = (event: React.MouseEvent<HTMLButtonElement>) =>
    showMenuAt(
      event.currentTarget,
      messageMenu(oneTarget(), { ref: current.ref, subject: meta.subject, address: sender.address, name: sender.name, draft: isDraft, keywords: flags, listId: meta.listId, reader: `reader:${readerKey}`, contactId: senderContact }),
    );

  return (
    <div className="reader">
      {header}
      <div className="reader-toolbar">
        {isDraft ? (
          <Button size="sm" variant="primary" icon={<PenLine size={15} />} onClick={() => void compose('edit', current.ref)}>
            Continue writing
          </Button>
        ) : (
          <>
            <Button size="sm" icon={<Reply size={15} />} onClick={() => replyTo('reply', current.ref)}>
              Reply
            </Button>
            <IconButton icon={<ReplyAll size={16} />} label="Reply to all" onClick={() => replyTo('replyAll', current.ref)} />
            <IconButton icon={<Forward size={16} />} label="Forward" onClick={() => replyTo('forward', current.ref)} />
          </>
        )}
        <span className="toolbar-divider" />
        <IconButton icon={<Archive size={16} />} label="Archive" onClick={() => void archiveMessages(oneTarget())} />
        <IconButton icon={<FolderInput size={16} />} label="Move to folder…" onClick={() => void moveWithPicker(oneTarget())} />
        <IconButton icon={isJunk ? <ShieldCheck size={16} /> : <MailWarning size={16} />} label={isJunk ? 'Not junk' : 'Mark as junk'} onClick={() => void junkMessages(oneTarget(), !isJunk)} />
        <IconButton danger icon={<Trash2 size={16} />} label="Delete" onClick={() => void deleteMessages(oneTarget())} />
        <span className="toolbar-divider" />
        <IconButton icon={seen ? <Mail size={16} /> : <MailOpen size={16} />} label={seen ? 'Mark as unread' : 'Mark as read'} onClick={() => (listRow ? setRead(targetsOfRows([listRow]), !seen) : void rpc('mail.setFlags', [current.ref], { seen: !seen }).catch(reportError))} />
        <IconButton icon={<Star size={16} fill={flagged ? 'currentColor' : 'none'} />} active={flagged} label={flagged ? 'Remove flag' : 'Flag'} onClick={() => (listRow ? setFlagged(targetsOfRows([listRow]), !flagged) : void rpc('mail.setFlags', [current.ref], { flagged: !flagged }).catch(reportError))} />
        <span className="toolbar-spacer" />
        {loading && <Spinner size={14} />}
        <Segmented<BodyMode>
          size="sm"
          value={current.mode}
          onChange={(value) => setMode(value)}
          options={[
            ...(current.hasHtml ? [{ value: 'html' as const, label: 'Formatted' }] : []),
            { value: 'text' as const, label: 'Plain text', title: 'Only the text, without the layout of the sender' },
            { value: 'source' as const, label: 'Source', title: 'The message exactly as it was received' },
          ]}
        />
        <IconButton icon={<MoreHorizontal size={16} />} label="More" onClick={more} />
      </div>

      <div className="reader-head">
        <h1 className="reader-subject">
          {meta.subject || '(no subject)'}
          {shownTags.map((tag) => (
            <span key={tag.keyword} className="msg-tag" style={{ background: tag.color }}>
              {tag.name}
            </span>
          ))}
        </h1>
        <div className="reader-from">
          {settings.layout.avatars && <Avatar name={sender.name} address={sender.address} size={38} />}
          <div className="reader-from-text">
            <div className="reader-from-line">
              <button type="button" className="person is-sender" onClick={(event) => void personMenu(event.currentTarget, sender)}>
                <span className="reader-sender">{sender.name || sender.address || '(unknown sender)'}</span>
                {sender.name && <span className="person-address"> &lt;{sender.address}&gt;</span>}
              </button>
              {current.senderKnown ? (
                <span title="This address is in your contacts.">
                  <Badge tone="success">in contacts</Badge>
                </span>
              ) : null}
              <span className="toolbar-spacer" />
              <span className="reader-date" title={fullDate(meta.date || meta.received)}>
                {settings.reading.relativeDates ? messageDate(meta.date || meta.received) : fullDate(meta.date || meta.received)}
              </span>
            </div>
            <div className="reader-to-line">
              <span className="reader-to">
                to {meta.to.length ? meta.to.slice(0, 3).map((p) => p.name || p.address).join(', ') : 'undisclosed recipients'}
                {meta.to.length > 3 ? ` and ${meta.to.length - 3} more` : ''}
                {meta.cc.length ? ` · cc ${meta.cc.slice(0, 2).map((p) => p.name || p.address).join(', ')}${meta.cc.length > 2 ? ` +${meta.cc.length - 2}` : ''}` : ''}
              </span>
              <button type="button" className="link-button" onClick={() => setDetails((d) => !d)}>
                {details ? <ChevronUp size={13} /> : <ChevronDown size={13} />} {details ? 'Less' : 'Details'}
              </button>
            </div>
          </div>
        </div>
        {details && (
          <div className="reader-details">
            <People label="From" list={meta.from} />
            <People label="Reply to" list={meta.replyTo} />
            <People label="To" list={meta.to} />
            <People label="Cc" list={meta.cc} />
            <People label="Bcc" list={meta.bcc} />
            <div className="people-line">
              <span className="people-label">Date</span>
              <span>{fullDate(meta.date || meta.received)}</span>
            </div>
            <div className="people-line">
              <span className="people-label">Folder</span>
              <span>
                {current.accountName} · {current.folderName} · {formatBytes(meta.size)}
              </span>
            </div>
            {meta.listId && (
              <div className="people-line">
                <span className="people-label">Mailing list</span>
                <span className="mono">{meta.listId}</span>
              </div>
            )}
            {settings.general.advancedMode && (
              <div className="people-line">
                <span className="people-label">Message-ID</span>
                <span className="mono">{meta.messageId || '–'}</span>
              </div>
            )}
          </div>
        )}
        <div className="reader-shield">
          <span className="shield-item" title="The message is drawn in a sandbox: its own process, scripts switched off, no access to the network, to files or to Mailfish.">
            <ShieldCheck size={13} /> sandboxed
          </span>
          {meta.auth && (
            <>
              <AuthBadge label="SPF" verdict={meta.auth.spf} server={meta.auth.server} />
              <AuthBadge label="DKIM" verdict={meta.auth.dkim} server={meta.auth.server} />
              <AuthBadge label="DMARC" verdict={meta.auth.dmarc} server={meta.auth.server} />
            </>
          )}
          {current.trackersBlocked > 0 && (
            <span className="shield-item" title="Tracking pixels tell the sender when and where you read the message. They were removed.">
              <BellOff size={13} /> {plural(current.trackersBlocked, 'tracker')} blocked
            </span>
          )}
          {removed > 0 && (
            <span className="shield-item" title={`Removed: ${current.removed.scripts} scripts, ${current.removed.forms} forms, ${current.removed.embeds} embedded objects.`}>
              <ShieldAlert size={13} /> active content removed
            </span>
          )}
          {current.imagesLoaded && (
            <span className="shield-item" title="Remote pictures were fetched by Mailfish without cookies and without telling the server which program asks. Your IP address is still visible to that server.">
              <Images size={13} /> pictures loaded
            </span>
          )}
          {typeof meta.spamScore === 'number' && (settings.general.advancedMode || meta.spamScore > 0) && (
            <span className="shield-item" title={(meta.spamReasons ?? []).join('\n') || 'Points given by your filter rules'}>
              spam points {meta.spamScore}
            </span>
          )}
        </div>
      </div>

      <div className="reader-notices">
        {current.nameSpoof && (
          <Notice tone="danger" title="The sender may not be who the name says">
            The display name contains an e-mail address that differs from the real one: <span className="mono">{sender.address}</span>
          </Notice>
        )}
        {isJunk && (
          <Notice tone="warn" title="This message is treated as junk">
            {(meta.spamReasons ?? []).slice(0, 4).join(' · ') || 'Links and pictures in junk mail deserve extra care.'}{' '}
            <button type="button" className="link-button" onClick={() => void junkMessages(oneTarget(), false)}>
              Not junk
            </button>
          </Notice>
        )}
        {mismatches > 0 && (
          <Notice tone="warn">
            {mismatches === 1 ? 'One link shows' : `${mismatches} links show`} a different address than the one {mismatches === 1 ? 'it leads' : 'they lead'} to. Mailfish asks before opening {mismatches === 1 ? 'it' : 'them'}.
          </Notice>
        )}
        {current.remoteImages > 0 && !current.imagesLoaded && current.mode === 'html' && (
          <div className="reader-banner">
            <ImageOff size={15} />
            <span>
              {plural(current.remoteImages, 'remote picture')} not loaded – loading tells the sender that and when you read this.
              {policy === 'never' && ' Loading is switched off in the privacy settings.'}
            </span>
            {policy !== 'never' && (
              <>
                <Button size="sm" onClick={() => setLoadImages(true)}>
                  Load pictures
                </Button>
                {sender.address && current.role !== 'junk' && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={(event) =>
                      showMenuAt(event.currentTarget, [
                        { label: `Always from ${sender.address}`, onClick: () => void rpc('mail.allowImages', sender.address, true).then(() => setLoadImages(true)).catch(reportError) },
                        { label: `Always from @${sender.address.split('@')[1] ?? ''}`, onClick: () => void rpc('mail.allowImages', `@${sender.address.split('@')[1] ?? ''}`, true).then(() => setLoadImages(true)).catch(reportError) },
                      ])
                    }
                  >
                    Always…
                  </Button>
                )}
              </>
            )}
          </div>
        )}
        {current.receiptTo && !receiptDone && (
          <div className="reader-banner">
            <MailOpen size={15} />
            <span>
              The sender asks for a confirmation that you read this message (to {current.receiptTo}).
            </span>
            <Button
              size="sm"
              onClick={() =>
                void rpc('mail.sendReceipt', current.ref)
                  .then(() => {
                    setReceiptDone(true);
                    app().toast('success', 'The read receipt was sent.');
                  })
                  .catch(reportError)
              }
            >
              Send receipt
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setReceiptDone(true)}>
              Ignore
            </Button>
          </div>
        )}
        {current.listUnsubscribe && !isDraft && (
          <div className="reader-banner is-quiet">
            <span title={meta.listId || undefined}>This is a mailing list{meta.listId ? ` (${listName(meta.listId)})` : ''}.</span>
            <button
              type="button"
              className="link-button"
              onClick={async () => {
                const info = current.listUnsubscribe!;
                const ok = await confirmDialog({
                  title: 'Unsubscribe from this mailing list?',
                  message: info.oneClick ? 'Mailfish sends the unsubscribe request to the address the sender published.' : info.mailto ? 'Mailfish sends an unsubscribe message to the address the sender published.' : 'The unsubscribe page of the sender opens in your browser.',
                  confirmLabel: 'Unsubscribe',
                });
                if (!ok) return;
                try {
                  const result = await rpc('mail.unsubscribe', current.ref);
                  if (result.done) app().toast('success', 'The unsubscribe request was sent.');
                  else if (result.openUrl) await openLink(result.openUrl);
                } catch (err) {
                  reportError(err);
                }
              }}
            >
              Unsubscribe
            </button>
          </div>
        )}
      </div>

      <Attachments view={current} />

      <div className="reader-frame">
        {/* sandbox="" – nothing is allowed: no scripts, no forms, no pop-ups, an origin of its own. */}
        <iframe key={current.token} className="message-frame" sandbox="" referrerPolicy="no-referrer" title="Message" src={current.url} />
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Reading pane next to the list                                        */
/* ------------------------------------------------------------------ */

function Conversation({ row, currentId, onPick }: { row: MessageRow; currentId: string; onPick: (id: string) => void }) {
  const [rows, setRows] = useState<MessageRow[]>([]);
  const [open, setOpen] = useState(true);
  const key = (row.threadIds ?? []).join('|') + `|${row.threadUnread}`;
  useEffect(() => {
    let cancelled = false;
    rpc('mail.rows', (row.threadIds ?? []).map(parseId))
      .then((list) => !cancelled && setRows(list))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const relative = useApp((s) => s.settings.reading.relativeDates);
  const shown = open ? rows : rows.filter((r) => r.id === currentId);
  return (
    <div className="conversation">
      <button type="button" className="conversation-head" onClick={() => setOpen((o) => !o)}>
        {open ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        <span>
          Conversation with {row.threadSize} messages{row.threadUnread ? ` · ${row.threadUnread} unread` : ''}
        </span>
      </button>
      {open &&
        shown.map((item) => (
          <button key={item.id} type="button" className={cx('conversation-item', item.id === currentId && 'is-current', !item.seen && 'is-unread')} onClick={() => onPick(item.id)}>
            <span className="conversation-who">{item.who || '(unknown)'}</span>
            <span className="conversation-preview">{item.preview || item.subject}</span>
            {item.attachments > 0 && <Paperclip size={12} />}
            <span className="conversation-date">{messageDate(item.date, relative)}</span>
          </button>
        ))}
    </div>
  );
}

export function ReadingPane({ active }: { active: boolean }) {
  const openId = useMail((s) => s.openId);
  const count = useMail((s) => s.selected.length);
  const row = useMail((s) => (s.openId ? s.rows.find((r) => r.id === s.openId) : undefined));
  const onMain = useApp((s) => s.activeTabId === null);
  const [picked, setPicked] = useState<string | null>(null);

  useEffect(() => setPicked(null), [openId]);

  if (count > 1) {
    return (
      <section className="reading-pane">
        <EmptyState icon={<Mail size={30} />} title={`${count} conversations selected`}>
          Use the buttons above the list, the right mouse button or the keyboard to act on all of them.
        </EmptyState>
      </section>
    );
  }
  if (!openId) {
    return (
      <section className="reading-pane">
        <EmptyState icon={<MailOpen size={30} />} title="No message selected">
          Choose a message from the list to read it here.
        </EmptyState>
      </section>
    );
  }
  const thread = row?.threadIds && row.threadIds.length > 1 ? row.threadIds : null;
  const currentId = thread ? (picked && thread.includes(picked) ? picked : thread[0]) : openId;
  return (
    <section className="reading-pane">
      <Reader
        readerKey="pane"
        messageRef={parseId(currentId)}
        active={active && onMain}
        listRow={thread ? undefined : row}
        onGone={() => (thread ? setPicked(null) : mail().open(null))}
        header={thread && row ? <Conversation row={row} currentId={currentId} onPick={setPicked} /> : undefined}
      />
    </section>
  );
}

export function MessageTabView({ tab, active }: { tab: MessageTab; active: boolean }) {
  return (
    <section className="reading-pane is-tab">
      <Reader readerKey={tab.id} messageRef={tab.ref} active={active} onGone={() => app().closeTab(tab.id)} />
    </section>
  );
}
