/*
 * Mailfish – the contacts: address books, groups, the list of people and the card of one of them.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import '../styles/contacts.css';
import {
  ArrowDownAZ,
  BookPlus,
  BookUser,
  Cake,
  CircleAlert,
  Cloud,
  CloudUpload,
  Copy,
  Download,
  Ellipsis,
  FolderInput,
  Globe,
  HardDrive,
  Heart,
  Lock,
  Mail,
  MapPin,
  Merge,
  PenLine,
  Pencil,
  Phone,
  RefreshCw,
  Search,
  ShieldCheck,
  Star,
  StickyNote,
  Tag,
  Trash2,
  Upload,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import type { Contact, PublicAddressBook } from '../../shared/types';
import { compose } from '../actions';
import { errorText, rpc } from '../api';
import { askText, confirmDialog, reportError } from '../dialogs';
import { app, useApp } from '../store';
import { cx, formatIso, plural, relativeMs, relativeTime } from '../util';
import { chooseBook, chooseGroups, Loading, openBookEditor, openDuplicates, removeBook, saveMany, showContactEditor, type ContactEditorInit } from './ContactEditors';
import { ContactAvatar, copyText, describeDate, displayName, fold, postalLines, primaryEmail, recipientOf, syncBooks, toInput, typeLabel, useSyncing, writableBooks } from './ContactShared';
import { Badge, Button, EmptyState, IconButton, Notice, Spinner, TextInput, showMenu, showMenuAt } from './ui';

/** Opens the contact editor: with contactId it edits, otherwise it starts a new contact with what is known. */
export function openContactEditor(init: { contactId?: string; bookId?: string; name?: string; email?: string }): void {
  showContactEditor(init);
}

/** Opens the contacts and shows this person, whatever was looked at there before. */
export function showContact(contactId: string): void {
  memory.scope = { kind: 'all' };
  memory.search = '';
  memory.activeId = contactId;
  useApp.getState().set({ activeTabId: null, section: 'contacts' });
  // A page that is already open does not read the memory again.
  window.dispatchEvent(new CustomEvent('mailfish-show-contact', { detail: contactId }));
}

/* ------------------------------------------------------------------ */
/* What is shown                                                        */
/* ------------------------------------------------------------------ */

type Scope = { kind: 'all' } | { kind: 'favorites' } | { kind: 'book'; id: string } | { kind: 'group'; name: string };
type SortMode = 'name' | 'last' | 'org' | 'recent';

const SORT_LABELS: Record<SortMode, string> = { name: 'Name', last: 'Last name', org: 'Organisation', recent: 'Recently written to' };

/** Survives switching to the mail view and back. */
const memory: { scope: Scope; search: string; sort: SortMode; activeId: string | null } = { scope: { kind: 'all' }, search: '', sort: 'name', activeId: null };

const DRAG_TYPE = 'application/x-mailfish-contacts';

function sortKey(contact: Contact, mode: SortMode): string {
  if (mode === 'last') return fold(contact.lastName || contact.firstName ? `${contact.lastName} ${contact.firstName}`.trim() : displayName(contact));
  if (mode === 'org') return fold(contact.organization);
  return fold(displayName(contact));
}

function rowTitle(contact: Contact, mode: SortMode): string {
  if (mode === 'last' && contact.lastName && contact.firstName) return `${contact.lastName}, ${[contact.firstName, contact.middleName].filter(Boolean).join(' ')}`;
  return displayName(contact);
}

function letterOf(key: string): string {
  const first = key.charAt(0).toUpperCase();
  return first >= 'A' && first <= 'Z' ? first : '#';
}

function haystack(contact: Contact): string {
  return fold(
    [
      contact.fullName,
      contact.firstName,
      contact.lastName,
      contact.nickname,
      contact.organization,
      contact.department,
      contact.title,
      contact.notes,
      ...contact.emails.map((e) => e.value),
      ...contact.phones.flatMap((p) => [p.value, p.value.replace(/[^\d+]/g, '')]),
      ...contact.addresses.flatMap((a) => [a.city, a.country]),
      ...contact.urls.map((u) => u.value),
      ...contact.categories,
    ].join(' '),
  );
}

type Item = { kind: 'head'; label: string } | { kind: 'row'; contact: Contact };

/* ------------------------------------------------------------------ */
/* Things one can do with contacts                                      */
/* ------------------------------------------------------------------ */

function isReadOnly(contact: Contact): boolean {
  return !!app().data.addressBooks.find((b) => b.id === contact.bookId)?.readOnly;
}

function writeTo(contacts: Contact[]): void {
  const recipients = contacts.filter((c) => primaryEmail(c)).map((c) => recipientOf(c));
  if (!recipients.length) {
    app().toast('info', contacts.length === 1 ? 'This contact has no e-mail address.' : 'None of these contacts has an e-mail address.');
    return;
  }
  void compose('new', null, { to: recipients.join(', ') });
}

async function deleteContacts(contacts: Contact[]): Promise<boolean> {
  if (!contacts.length) return false;
  const books = app().data.addressBooks;
  const locked = contacts.filter(isReadOnly);
  if (locked.length === contacts.length) {
    app().toast('info', 'Contacts of a read-only address book cannot be deleted.');
    return false;
  }
  const synced = contacts.some((c) => books.find((b) => b.id === c.bookId)?.kind === 'carddav');
  const ok = await confirmDialog({
    title: contacts.length === 1 ? `Delete ${displayName(contacts[0])}?` : `Delete ${contacts.length} contacts?`,
    message: `${contacts.length === 1 ? 'The contact is' : 'The contacts are'} deleted for good.${synced ? ' Contacts of a synchronised address book are removed from the server too.' : ''}`,
    detail: locked.length ? `${plural(locked.length, 'contact')} in read-only address books ${locked.length === 1 ? 'is' : 'are'} left alone.` : undefined,
    confirmLabel: 'Delete',
    danger: true,
  });
  if (!ok) return false;
  try {
    await rpc(
      'contacts.delete',
      contacts.filter((c) => !isReadOnly(c)).map((c) => c.id),
    );
    return true;
  } catch (err) {
    reportError(err);
    return false;
  }
}

async function moveContacts(contacts: Contact[]): Promise<void> {
  if (!contacts.length) return;
  const sameBook = contacts.every((c) => c.bookId === contacts[0].bookId) ? contacts[0].bookId : undefined;
  const mustCopy = contacts.every(isReadOnly);
  const choice = await chooseBook({
    title: contacts.length === 1 ? `Move ${displayName(contacts[0])}` : `Move ${contacts.length} contacts`,
    text: mustCopy ? 'The address book is read-only, so the contacts are copied. Where to?' : 'Which address book should they go to?',
    confirmLabel: mustCopy ? 'Copy' : 'Move',
    exclude: sameBook,
    allowCopy: !mustCopy,
  });
  if (!choice) return;
  const copy = choice.copy || mustCopy;
  try {
    await rpc(
      'contacts.move',
      contacts.filter((c) => copy || !isReadOnly(c)).map((c) => c.id),
      choice.bookId,
      copy,
    );
    const name = app().data.addressBooks.find((b) => b.id === choice.bookId)?.name ?? 'the address book';
    app().toast('success', `${plural(contacts.length, 'contact')} ${copy ? 'copied' : 'moved'} to ${name}.`);
  } catch (err) {
    reportError(err);
  }
}

async function dropOnBook(ids: string[], book: PublicAddressBook, copy: boolean): Promise<void> {
  if (book.readOnly) {
    app().toast('info', `"${book.name}" is read-only.`);
    return;
  }
  try {
    await rpc('contacts.move', ids, book.id, copy);
    app().toast('success', `${plural(ids.length, 'contact')} ${copy ? 'copied' : 'moved'} to ${book.name}.`);
  } catch (err) {
    reportError(err);
  }
}

async function exportContacts(bookId: string | null, ids: string[] | null): Promise<void> {
  try {
    const path = await rpc('contacts.export', bookId, ids);
    if (path) app().toast('success', `Exported to ${path}`);
  } catch (err) {
    reportError(err);
  }
}

async function importContacts(preferred?: string): Promise<void> {
  const books = writableBooks();
  if (!books.length) {
    app().toast('info', app().data.addressBooks.length ? 'Every address book is read-only. Add another address book first.' : 'Add an address book first.');
    return;
  }
  let bookId = books.find((b) => b.id === preferred)?.id;
  if (!bookId) {
    if (books.length === 1) bookId = books[0].id;
    else {
      const choice = await chooseBook({ title: 'Import contacts', text: 'Into which address book should the contacts be imported?', confirmLabel: 'Choose file…' });
      if (!choice) return;
      bookId = choice.bookId;
    }
  }
  try {
    const files = await rpc('dialog.open', { title: 'Import contacts (vCard)', multiple: true, filters: [{ name: 'vCard files', extensions: ['vcf', 'vcard'] }] });
    if (!files?.length) return;
    let imported = 0;
    let skipped = 0;
    for (const file of files) {
      const result = await rpc('contacts.import', bookId, file);
      imported += result.imported;
      skipped += result.skipped;
    }
    app().toast(imported ? 'success' : 'info', `${plural(imported, 'contact')} imported${skipped ? `, ${skipped} skipped (already there or empty)` : ''}.`);
  } catch (err) {
    reportError(err);
  }
}

async function addToGroups(contacts: Contact[], allGroups: string[]): Promise<void> {
  const groups = await chooseGroups(contacts.length, allGroups);
  if (!groups?.length) return;
  const result = await saveMany(
    contacts,
    (contact) => {
      const missing = groups.filter((g) => !contact.categories.some((c) => c.toLowerCase() === g.toLowerCase()));
      return missing.length ? { categories: [...contact.categories, ...missing] } : null;
    },
    'Adding to groups',
  );
  app().toast(result.skipped ? 'warn' : 'success', `${plural(result.changed, 'contact')} added${result.skipped ? `, ${result.skipped} could not be changed (read-only)` : ''}.`);
}

async function dropOnGroup(contacts: Contact[], group: string): Promise<void> {
  const result = await saveMany(contacts, (contact) => (contact.categories.some((c) => c.toLowerCase() === group.toLowerCase()) ? null : { categories: [...contact.categories, group] }), 'Adding to the group');
  if (result.changed || result.skipped) app().toast(result.skipped ? 'warn' : 'success', `${plural(result.changed, 'contact')} added to "${group}"${result.skipped ? `, ${result.skipped} could not be changed (read-only)` : ''}.`);
}

async function renameGroup(group: string, members: Contact[]): Promise<string | null> {
  const name = await askText({ title: 'Rename group', label: 'Name', initial: group, confirmLabel: 'Rename', validate: (v) => (v.trim() ? (v.includes(',') ? 'A group name cannot contain a comma.' : null) : 'Enter a name.') });
  if (!name || name.trim() === group) return null;
  const next = name.trim();
  const result = await saveMany(members, (contact) => ({ categories: [...new Set(contact.categories.map((c) => (c === group ? next : c)))] }), 'Renaming the group');
  if (result.skipped) app().toast('warn', `${plural(result.skipped, 'contact')} in read-only address books ${result.skipped === 1 ? 'keeps' : 'keep'} the old group name.`);
  return next;
}

async function removeGroup(group: string, members: Contact[]): Promise<boolean> {
  const ok = await confirmDialog({ title: `Remove the group "${group}"?`, message: `The ${plural(members.length, 'contact')} in it ${members.length === 1 ? 'stays' : 'stay'} in your address books – only the group is taken off.`, confirmLabel: 'Remove group', danger: true });
  if (!ok) return false;
  const result = await saveMany(members, (contact) => ({ categories: contact.categories.filter((c) => c !== group) }), 'Removing the group');
  if (result.skipped) app().toast('warn', `${plural(result.skipped, 'contact')} in read-only address books could not be changed.`);
  return true;
}

function toggleFavorite(contact: Contact): void {
  // Kept on this computer only, so it also works in read-only address books.
  rpc('contacts.setFavorite', contact.id, !contact.favorite).catch(reportError);
}

function openWeb(url: string): void {
  const target = /^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`;
  rpc('app.openExternal', target).catch(reportError);
}

function draggedIds(event: DragEvent): string[] | null {
  const raw = event.dataTransfer.getData(DRAG_TYPE);
  if (!raw) return null;
  try {
    const ids = JSON.parse(raw) as unknown;
    return Array.isArray(ids) && ids.every((id) => typeof id === 'string') ? (ids as string[]) : null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Left: address books and groups                                       */
/* ------------------------------------------------------------------ */

function sameScope(a: Scope, b: Scope): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'book' && b.kind === 'book') return a.id === b.id;
  if (a.kind === 'group' && b.kind === 'group') return a.name === b.name;
  return true;
}

function SideRow({
  icon,
  label,
  count,
  selected,
  trailing,
  title,
  onClick,
  onContextMenu,
  onDropIds,
}: {
  icon: ReactNode;
  label: string;
  count?: number;
  selected: boolean;
  trailing?: ReactNode;
  title?: string;
  onClick: () => void;
  onContextMenu?: (event: ReactMouseEvent) => void;
  onDropIds?: (ids: string[], copy: boolean) => void;
}) {
  const [over, setOver] = useState(false);
  return (
    <div
      className={cx('tree-row ct-side-row', selected && 'is-selected', over && 'is-drop')}
      title={title}
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onClick();
        }
      }}
      onContextMenu={onContextMenu}
      onDragOver={(event) => {
        if (!onDropIds || !event.dataTransfer.types.includes(DRAG_TYPE)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = event.ctrlKey ? 'copy' : 'move';
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        setOver(false);
        const ids = onDropIds ? draggedIds(event) : null;
        if (!ids?.length) return;
        event.preventDefault();
        onDropIds?.(ids, event.ctrlKey);
      }}
    >
      <span className="ct-side-icon">{icon}</span>
      <span className="ct-side-name">{label}</span>
      {trailing}
      {count !== undefined && <span className="ct-count">{count}</span>}
    </div>
  );
}

function BookState({ book, busy }: { book: PublicAddressBook; busy: boolean }) {
  if (busy) {
    return (
      <span className="ct-side-state" title="Synchronising…">
        <Spinner size={12} />
      </span>
    );
  }
  if (book.kind === 'carddav' && book.lastSyncError) {
    return (
      <span className="ct-side-state text-danger" title={`The last synchronisation failed:\n${book.lastSyncError}`}>
        <CircleAlert size={13} />
      </span>
    );
  }
  return (
    <>
      {book.readOnly && (
        <span className="ct-side-state" title="Read-only">
          <Lock size={12} />
        </span>
      )}
      {book.kind === 'carddav' && (
        <span className="ct-side-state" title={book.lastSyncAt ? `Synchronised with the server ${relativeTime(book.lastSyncAt)}` : 'Synchronised with a server – not fetched yet'}>
          <Cloud size={13} />
        </span>
      )}
    </>
  );
}

interface SideProps {
  books: PublicAddressBook[];
  contacts: Contact[];
  groups: { name: string; count: number }[];
  scope: Scope;
  setScope: (scope: Scope) => void;
  onNew: () => void;
}

function Side({ books, contacts, groups, scope, setScope, onNew }: SideProps) {
  const syncing = useSyncing();
  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const contact of contacts) map.set(contact.bookId, (map.get(contact.bookId) ?? 0) + 1);
    return map;
  }, [contacts]);
  const favorites = useMemo(() => contacts.filter((c) => c.favorite).length, [contacts]);
  const hasServer = books.some((b) => b.kind === 'carddav');
  const byId = useMemo(() => new Map(contacts.map((c) => [c.id, c])), [contacts]);
  const bookMenu = (event: ReactMouseEvent, book: PublicAddressBook) =>
    showMenu(event, [
      book.kind === 'carddav' && { label: 'Synchronise now', icon: <RefreshCw size={14} />, onClick: () => void syncBooks(book.id) },
      { label: 'New contact here', icon: <UserPlus size={14} />, disabled: book.readOnly, onClick: () => showContactEditor({ bookId: book.id }) },
      { label: 'Edit address book…', icon: <Pencil size={14} />, onClick: () => openBookEditor({ bookId: book.id }) },
      { separator: true },
      { label: 'Import vCard file…', icon: <Upload size={14} />, disabled: book.readOnly, onClick: () => void importContacts(book.id) },
      { label: 'Export as vCard…', icon: <Download size={14} />, disabled: !counts.get(book.id), onClick: () => void exportContacts(book.id, null) },
      { label: 'Find duplicates…', icon: <Merge size={14} />, disabled: (counts.get(book.id) ?? 0) < 2, onClick: () => void openDuplicates(book.id) },
      { separator: true },
      {
        label: 'Remove address book…',
        icon: <Trash2 size={14} />,
        danger: true,
        disabled: books.length <= 1,
        onClick: async () => {
          if ((await removeBook(book)) && scope.kind === 'book' && scope.id === book.id) setScope({ kind: 'all' });
        },
      },
    ]);

  const groupMenu = (event: ReactMouseEvent, group: string) => {
    const members = contacts.filter((c) => c.categories.includes(group));
    showMenu(event, [
      { label: 'Write to everyone in this group', icon: <PenLine size={14} />, onClick: () => writeTo(members) },
      { label: 'New contact in this group', icon: <UserPlus size={14} />, onClick: () => showContactEditor({ group }) },
      { label: 'Export group as vCard…', icon: <Download size={14} />, onClick: () => void exportContacts(null, members.map((c) => c.id)) },
      { separator: true },
      {
        label: 'Rename…',
        icon: <Pencil size={14} />,
        onClick: async () => {
          const next = await renameGroup(group, members);
          if (next && scope.kind === 'group' && scope.name === group) setScope({ kind: 'group', name: next });
        },
      },
      {
        label: 'Remove group…',
        icon: <Trash2 size={14} />,
        danger: true,
        onClick: async () => {
          if ((await removeGroup(group, members)) && scope.kind === 'group' && scope.name === group) setScope({ kind: 'all' });
        },
      },
    ]);
  };

  return (
    <aside className="ct-side">
      <div className="ct-side-top">
        <Button variant="primary" icon={<UserPlus size={15} />} onClick={onNew}>
          New contact
        </Button>
        {hasServer && <IconButton icon={<RefreshCw size={15} className={syncing.size ? 'spin' : undefined} />} label="Synchronise all address books" onClick={() => void syncBooks(null)} />}
        <IconButton
          icon={<Ellipsis size={16} />}
          label="More"
          onClick={(event) =>
            showMenuAt(event.currentTarget, [
              { label: 'New address book…', icon: <BookPlus size={14} />, onClick: () => openBookEditor({ kind: 'local' }) },
              { label: 'Connect Nextcloud or CardDAV…', icon: <Cloud size={14} />, onClick: () => openBookEditor({ kind: 'carddav' }) },
              { separator: true },
              { label: 'Import vCard file…', icon: <Upload size={14} />, onClick: () => void importContacts(scope.kind === 'book' ? scope.id : undefined) },
              { label: 'Export all contacts…', icon: <Download size={14} />, disabled: !contacts.length, onClick: () => void exportContacts(null, null) },
              { label: 'Find duplicates…', icon: <Merge size={14} />, disabled: contacts.length < 2, onClick: () => void openDuplicates(null) },
            ])
          }
        />
      </div>
      <div className="ct-side-scroll">
        <SideRow icon={<Users size={15} />} label="All contacts" count={contacts.length} selected={sameScope(scope, { kind: 'all' })} onClick={() => setScope({ kind: 'all' })} />
        {(favorites > 0 || scope.kind === 'favorites') && <SideRow icon={<Star size={15} />} label="Favourites" count={favorites} selected={scope.kind === 'favorites'} onClick={() => setScope({ kind: 'favorites' })} />}

        <div className="ct-side-title">
          <span>Address books</span>
          <IconButton
            icon={<BookPlus size={14} />}
            label="New address book"
            size="sm"
            onClick={(event) =>
              showMenuAt(event.currentTarget, [
                { label: 'On this computer…', icon: <HardDrive size={14} />, onClick: () => openBookEditor({ kind: 'local' }) },
                { label: 'Nextcloud or CardDAV…', icon: <Cloud size={14} />, onClick: () => openBookEditor({ kind: 'carddav' }) },
              ])
            }
          />
        </div>
        {books.map((book) => (
          <SideRow
            key={book.id}
            icon={<span className="ct-dot" style={{ background: book.color }} />}
            label={book.name}
            count={counts.get(book.id) ?? 0}
            selected={scope.kind === 'book' && scope.id === book.id}
            title={book.kind === 'carddav' ? `${book.name}\n${book.url}` : `${book.name}\nKept on this computer`}
            trailing={<BookState book={book} busy={syncing.has(book.id)} />}
            onClick={() => setScope({ kind: 'book', id: book.id })}
            onContextMenu={(event) => bookMenu(event, book)}
            onDropIds={(ids, copy) => void dropOnBook(ids, book, copy)}
          />
        ))}

        {groups.length > 0 && (
          <>
            <div className="ct-side-title">
              <span>Groups</span>
            </div>
            {groups.map((group) => (
              <SideRow
                key={group.name}
                icon={<Tag size={14} />}
                label={group.name}
                count={group.count}
                selected={scope.kind === 'group' && scope.name === group.name}
                onClick={() => setScope({ kind: 'group', name: group.name })}
                onContextMenu={(event) => groupMenu(event, group.name)}
                onDropIds={(ids) =>
                  void dropOnGroup(
                    ids.map((id) => byId.get(id)).filter((c): c is Contact => !!c),
                    group.name,
                  )
                }
              />
            ))}
          </>
        )}
        {!groups.length && contacts.length > 0 && <div className="ct-side-note">Groups appear here once a contact belongs to one: select contacts and choose "Add to group".</div>}
      </div>
      <div className="ct-side-foot" title="Address books, photos and the copies of synchronised contacts are part of the encrypted data folder.">
        <ShieldCheck size={13} />
        <span>Stored encrypted on this computer</span>
      </div>
    </aside>
  );
}

/* ------------------------------------------------------------------ */
/* Middle: the list                                                     */
/* ------------------------------------------------------------------ */

const HEAD_HEIGHT = 26;

function ContactRow({ contact, title, selected, active, showBook, onClick, onDoubleClick, onContextMenu, onDragStart }: { contact: Contact; title: string; selected: boolean; active: boolean; showBook: boolean; onClick: (event: ReactMouseEvent) => void; onDoubleClick: () => void; onContextMenu: (event: ReactMouseEvent) => void; onDragStart: (event: DragEvent) => void }) {
  const book = useApp((s) => (showBook ? s.data.addressBooks.find((b) => b.id === contact.bookId) : undefined));
  const email = primaryEmail(contact);
  const second = [email, contact.organization && contact.organization !== title ? contact.organization : ''].filter(Boolean).join(' · ') || contact.phones[0]?.value || '';
  return (
    <div className={cx('ct-row', selected && 'is-selected', active && 'is-active')} role="option" aria-selected={selected} draggable onClick={onClick} onDoubleClick={onDoubleClick} onContextMenu={onContextMenu} onDragStart={onDragStart}>
      <ContactAvatar contact={contact} size={34} />
      <div className="ct-row-text">
        <div className="ct-row-name">{title}</div>
        {second && <div className="ct-row-sub">{second}</div>}
      </div>
      <div className="ct-row-marks">
        {contact.pending && (
          <span className="ct-mark" title="Waiting to be sent to the server">
            <CloudUpload size={13} />
          </span>
        )}
        {contact.favorite && (
          <span className="ct-mark is-star" title="Favourite">
            <Star size={13} fill="currentColor" />
          </span>
        )}
        {book && <span className="ct-dot" style={{ background: book.color }} title={book.name} />}
      </div>
    </div>
  );
}

interface ListProps {
  items: Item[];
  rows: Contact[];
  sort: SortMode;
  selected: string[];
  activeId: string | null;
  showBook: boolean;
  onSelect: (ids: string[], activeId: string | null, anchor?: string | null) => void;
  anchor: string | null;
  onOpen: (contact: Contact) => void;
  onDelete: (contacts: Contact[]) => void;
  onMenu: (event: ReactMouseEvent, contact: Contact) => void;
}

function ContactList({ items, rows, sort, selected, activeId, showBook, onSelect, anchor, onOpen, onDelete, onMenu }: ListProps) {
  const density = useApp((s) => s.settings.appearance.density);
  const rowHeight = density === 'compact' ? 46 : 54;
  const scroller = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(600);

  const layout = useMemo(() => {
    const tops: number[] = [];
    let y = 0;
    for (const item of items) {
      tops.push(y);
      y += item.kind === 'head' ? HEAD_HEIGHT : rowHeight;
    }
    return { tops, total: y };
  }, [items, rowHeight]);

  useLayoutEffect(() => {
    const node = scroller.current;
    if (!node) return undefined;
    setHeight(node.clientHeight);
    const observer = new ResizeObserver(() => setHeight(node.clientHeight));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const reveal = useCallback(
    (id: string) => {
      const node = scroller.current;
      if (!node) return;
      const index = items.findIndex((item) => item.kind === 'row' && item.contact.id === id);
      if (index < 0) return;
      const top = layout.tops[index];
      if (top < node.scrollTop + HEAD_HEIGHT) node.scrollTop = Math.max(0, top - HEAD_HEIGHT);
      else if (top + rowHeight > node.scrollTop + node.clientHeight) node.scrollTop = top + rowHeight - node.clientHeight;
    },
    [items, layout, rowHeight],
  );

  // Keep the open contact in sight when the list changes around it.
  const lastRevealed = useRef<string | null>(null);
  useEffect(() => {
    if (activeId && activeId !== lastRevealed.current) reveal(activeId);
    lastRevealed.current = activeId;
  }, [activeId, reveal]);

  const range = (from: string, to: string): string[] => {
    const a = rows.findIndex((c) => c.id === from);
    const b = rows.findIndex((c) => c.id === to);
    if (a < 0 || b < 0) return [to];
    return rows.slice(Math.min(a, b), Math.max(a, b) + 1).map((c) => c.id);
  };

  const click = (event: ReactMouseEvent, contact: Contact) => {
    if (event.shiftKey && anchor) onSelect(range(anchor, contact.id), contact.id);
    else if (event.ctrlKey || event.metaKey) {
      const next = selected.includes(contact.id) ? selected.filter((id) => id !== contact.id) : [...selected, contact.id];
      onSelect(next, next.includes(contact.id) ? contact.id : (next[next.length - 1] ?? null), contact.id);
    } else onSelect([contact.id], contact.id, contact.id);
  };

  const onKeyDown = (event: ReactKeyboardEvent) => {
    if (!rows.length) return;
    const index = activeId ? rows.findIndex((c) => c.id === activeId) : -1;
    const page = Math.max(1, Math.floor(height / rowHeight) - 1);
    let next = -1;
    if (event.key === 'ArrowDown') next = Math.min(rows.length - 1, index + 1);
    else if (event.key === 'ArrowUp') next = Math.max(0, index < 0 ? 0 : index - 1);
    else if (event.key === 'PageDown') next = Math.min(rows.length - 1, Math.max(0, index) + page);
    else if (event.key === 'PageUp') next = Math.max(0, Math.max(0, index) - page);
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = rows.length - 1;
    if (next >= 0) {
      event.preventDefault();
      const target = rows[next];
      if (event.shiftKey && (anchor ?? activeId)) onSelect(range(anchor ?? activeId ?? target.id, target.id), target.id);
      else onSelect([target.id], target.id, target.id);
      reveal(target.id);
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
      event.preventDefault();
      onSelect(
        rows.map((c) => c.id),
        activeId,
      );
    } else if (event.key === 'Enter' && index >= 0) {
      event.preventDefault();
      onOpen(rows[index]);
    } else if (event.key === 'Delete' && selected.length) {
      event.preventDefault();
      const wanted = new Set(selected);
      onDelete(rows.filter((c) => wanted.has(c.id)));
    } else if (event.key === 'Escape' && selected.length > 1 && activeId) {
      event.preventDefault();
      onSelect([activeId], activeId, activeId);
    }
  };

  // Which part of the list is in view (plus a little above and below).
  const overscan = 6 * rowHeight;
  let first = 0;
  let low = 0;
  let high = items.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (layout.tops[mid] + rowHeight < scrollTop - overscan) low = mid + 1;
    else {
      first = mid;
      high = mid - 1;
    }
  }
  const visible: { item: Item; index: number }[] = [];
  for (let i = first; i < items.length && layout.tops[i] < scrollTop + height + overscan; i++) visible.push({ item: items[i], index: i });
  const selectedSet = new Set(selected);

  return (
    <div ref={scroller} className="ct-list-scroll" tabIndex={0} role="listbox" aria-multiselectable="true" aria-label="Contacts" onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)} onKeyDown={onKeyDown}>
      <div className="ct-list-inner" style={{ height: layout.total }}>
        {visible.map(({ item, index }) =>
          item.kind === 'head' ? (
            <div key={`h${item.label}`} className="ct-head" style={{ transform: `translateY(${layout.tops[index]}px)`, height: HEAD_HEIGHT }}>
              {item.label}
            </div>
          ) : (
            <div key={item.contact.id} className="ct-row-slot" style={{ transform: `translateY(${layout.tops[index]}px)`, height: rowHeight }}>
              <ContactRow
                contact={item.contact}
                title={rowTitle(item.contact, sort)}
                selected={selectedSet.has(item.contact.id)}
                active={item.contact.id === activeId}
                showBook={showBook}
                onClick={(event) => click(event, item.contact)}
                onDoubleClick={() => onOpen(item.contact)}
                onContextMenu={(event) => onMenu(event, item.contact)}
                onDragStart={(event) => {
                  const ids = selectedSet.has(item.contact.id) ? selected : [item.contact.id];
                  event.dataTransfer.setData(DRAG_TYPE, JSON.stringify(ids));
                  event.dataTransfer.setData('text/plain', ids.length === 1 ? recipientOf(item.contact) : `${ids.length} contacts`);
                  event.dataTransfer.effectAllowed = 'copyMove';
                }}
              />
            </div>
          ),
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Right: the card of one contact                                       */
/* ------------------------------------------------------------------ */

function DetailSection({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <section className="ct-card-section">
      <div className="ct-card-icon" title={title}>
        {icon}
      </div>
      <div className="ct-card-body">
        <div className="ct-card-title">{title}</div>
        {children}
      </div>
    </section>
  );
}

function Line({ label, children, actions }: { label?: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="ct-line">
      <div className="ct-line-main">
        <div className="ct-line-value">{children}</div>
        {label && <div className="ct-line-label">{label}</div>}
      </div>
      {actions && <div className="ct-line-actions">{actions}</div>}
    </div>
  );
}

function Detail({ contact, allGroups, onGroup, onDeleted }: { contact: Contact; allGroups: string[]; onGroup: (group: string) => void; onDeleted: (contacts: Contact[]) => void }) {
  const book = useApp((s) => s.data.addressBooks.find((b) => b.id === contact.bookId));
  const syncing = useSyncing();
  const readOnly = !!book?.readOnly;
  const name = displayName(contact);
  const subtitle = [contact.title, [contact.organization, contact.department].filter(Boolean).join(' · ')].filter((x) => x && x !== name).join(', ');
  const birthday = describeDate(contact.birthday, 'birthday');
  const anniversary = describeDate(contact.anniversary, 'anniversary');
  const email = primaryEmail(contact);

  const more = (event: ReactMouseEvent<HTMLButtonElement>) =>
    showMenuAt(event.currentTarget, [
      { label: readOnly ? 'Copy to another address book…' : 'Move or copy to…', icon: <FolderInput size={14} />, onClick: () => void moveContacts([contact]) },
      { label: 'Add to group…', icon: <Tag size={14} />, disabled: readOnly, onClick: () => void addToGroups([contact], allGroups) },
      { label: 'Export vCard…', icon: <Download size={14} />, onClick: () => void exportContacts(null, [contact.id]) },
      { label: 'Copy name and address', icon: <Copy size={14} />, disabled: !email, onClick: () => copyText(recipientOf(contact), 'Copied') },
      { separator: true },
      { label: 'Delete…', icon: <Trash2 size={14} />, danger: true, disabled: readOnly, onClick: () => onDeleted([contact]) },
    ]);

  return (
    <div className="ct-card">
      <header className="ct-card-head">
        <ContactAvatar contact={contact} size={84} />
        <div className="ct-card-names">
          <h1>{name}</h1>
          {subtitle && <div className="ct-card-sub">{subtitle}</div>}
          {contact.nickname && contact.nickname !== name && <div className="ct-card-nick">“{contact.nickname}”</div>}
          <div className="ct-card-actions">
            <Button variant="primary" icon={<PenLine size={15} />} disabled={!email} title={email ? `Write to ${email}` : 'This contact has no e-mail address'} onClick={() => writeTo([contact])}>
              Write message
            </Button>
            <Button icon={<Pencil size={15} />} disabled={readOnly} title={readOnly ? 'This address book is read-only' : undefined} onClick={() => showContactEditor({ contactId: contact.id })}>
              Edit
            </Button>
            <IconButton
              icon={<Star size={16} fill={contact.favorite ? 'currentColor' : 'none'} />}
              label={contact.favorite ? 'Remove from favourites' : 'Add to favourites'}
              active={contact.favorite}
              className={cx(contact.favorite && 'ct-star-on')}
              onClick={() => toggleFavorite(contact)}
            />
            <IconButton icon={<Ellipsis size={16} />} label="More" onClick={more} />
          </div>
        </div>
      </header>

      {contact.pending && (
        <Notice tone="info">
          {contact.pending === 'create' ? 'This contact is new and has not been sent to the server yet.' : 'The changes to this contact have not been sent to the server yet.'}{' '}
          <button type="button" className="ct-link" disabled={syncing.has(contact.bookId)} onClick={() => void syncBooks(contact.bookId)}>
            {syncing.has(contact.bookId) ? 'Synchronising…' : 'Synchronise now'}
          </button>
        </Notice>
      )}

      {contact.emails.length > 0 && (
        <DetailSection icon={<Mail size={16} />} title="E-mail">
          {contact.emails.map((entry) => (
            <Line
              key={entry.value}
              label={`${typeLabel(entry.type)}${entry.pref && contact.emails.length > 1 ? ' · preferred' : ''}`}
              actions={
                <>
                  <IconButton icon={<PenLine size={14} />} label={`Write to ${entry.value}`} size="sm" onClick={() => void compose('new', null, { to: recipientOf(contact, entry.value) })} />
                  <IconButton icon={<Copy size={14} />} label="Copy the address" size="sm" onClick={() => copyText(entry.value, 'Address copied')} />
                </>
              }
            >
              <button type="button" className="ct-value-link" title="Write a message" onClick={() => void compose('new', null, { to: recipientOf(contact, entry.value) })}>
                {entry.value}
              </button>
            </Line>
          ))}
        </DetailSection>
      )}

      {contact.phones.length > 0 && (
        <DetailSection icon={<Phone size={16} />} title="Phone">
          {contact.phones.map((entry) => (
            <Line key={entry.value} label={`${typeLabel(entry.type)}${entry.pref && contact.phones.length > 1 ? ' · preferred' : ''}`} actions={<IconButton icon={<Copy size={14} />} label="Copy the number" size="sm" onClick={() => copyText(entry.value, 'Number copied')} />}>
              <span className="ct-selectable">{entry.value}</span>
            </Line>
          ))}
        </DetailSection>
      )}

      {contact.addresses.length > 0 && (
        <DetailSection icon={<MapPin size={16} />} title="Address">
          {contact.addresses.map((address, index) => {
            const lines = postalLines(address);
            return (
              <Line key={index} label={typeLabel(address.type)} actions={<IconButton icon={<Copy size={14} />} label="Copy the address" size="sm" onClick={() => copyText(lines.join('\n'), 'Address copied')} />}>
                <span className="ct-selectable ct-multiline">{lines.join('\n')}</span>
              </Line>
            );
          })}
        </DetailSection>
      )}

      {contact.urls.length > 0 && (
        <DetailSection icon={<Globe size={16} />} title="Web">
          {contact.urls.map((entry) => (
            <Line key={entry.value} label={typeLabel(entry.type)} actions={<IconButton icon={<Copy size={14} />} label="Copy the address" size="sm" onClick={() => copyText(entry.value, 'Address copied')} />}>
              <button type="button" className="ct-value-link" title="Open in the browser" onClick={() => openWeb(entry.value)}>
                {entry.value}
              </button>
            </Line>
          ))}
        </DetailSection>
      )}

      {(birthday || anniversary) && (
        <DetailSection icon={<Cake size={16} />} title="Dates">
          {birthday && (
            <Line label="Birthday">
              {birthday.text}
              {birthday.note && <span className="ct-date-note">{birthday.note}</span>}
            </Line>
          )}
          {anniversary && (
            <Line label="Anniversary">
              <Heart size={12} className="ct-inline-icon" />
              {anniversary.text}
              {anniversary.note && <span className="ct-date-note">{anniversary.note}</span>}
            </Line>
          )}
        </DetailSection>
      )}

      {contact.categories.length > 0 && (
        <DetailSection icon={<Tag size={16} />} title="Groups">
          <div className="ct-chips is-static">
            {contact.categories.map((group) => (
              <button key={group} type="button" className="ct-chip is-link" title={`Show the group "${group}"`} onClick={() => onGroup(group)}>
                {group}
              </button>
            ))}
          </div>
        </DetailSection>
      )}

      {contact.notes.trim() && (
        <DetailSection icon={<StickyNote size={16} />} title="Notes">
          <div className="ct-notes ct-selectable">{contact.notes}</div>
        </DetailSection>
      )}

      <footer className="ct-card-foot">
        <span className="ct-foot-item">
          <span className="ct-dot" style={{ background: book?.color }} />
          {book?.name ?? 'Unknown address book'}
          {book?.kind === 'carddav' ? ' · synchronised' : ' · on this computer'}
          {readOnly && <Badge>read-only</Badge>}
        </span>
        <span className="ct-foot-item">{contact.usageCount > 0 ? `Written to ${contact.usageCount === 1 ? 'once' : `${contact.usageCount} times`}, last ${relativeMs(contact.lastUsedAt)}` : 'Not written to yet'}</span>
        <span className="ct-foot-item">Changed {formatIso(contact.updatedAt)}</span>
      </footer>
    </div>
  );
}

function Bulk({ contacts, allGroups, onDelete, onClear }: { contacts: Contact[]; allGroups: string[]; onDelete: (contacts: Contact[]) => void; onClear: () => void }) {
  const withMail = contacts.filter((c) => primaryEmail(c)).length;
  return (
    <div className="ct-bulk">
      <div className="ct-bulk-avatars">
        {contacts.slice(0, 5).map((contact) => (
          <ContactAvatar key={contact.id} contact={contact} size={44} />
        ))}
        {contacts.length > 5 && <span className="ct-bulk-more">+{contacts.length - 5}</span>}
      </div>
      <h2>{contacts.length} contacts selected</h2>
      <p>{withMail === contacts.length ? 'All of them have an e-mail address.' : `${withMail} of them ${withMail === 1 ? 'has' : 'have'} an e-mail address.`}</p>
      <div className="ct-bulk-actions">
        <Button variant="primary" icon={<PenLine size={15} />} disabled={!withMail} onClick={() => writeTo(contacts)}>
          Write to all
        </Button>
        <Button icon={<FolderInput size={15} />} onClick={() => void moveContacts(contacts)}>
          Move or copy…
        </Button>
        <Button icon={<Tag size={15} />} onClick={() => void addToGroups(contacts, allGroups)}>
          Add to group…
        </Button>
        <Button
          icon={<Download size={15} />}
          onClick={() =>
            void exportContacts(
              null,
              contacts.map((c) => c.id),
            )
          }
        >
          Export…
        </Button>
        <Button variant="danger" icon={<Trash2 size={15} />} onClick={() => onDelete(contacts)}>
          Delete…
        </Button>
      </div>
      <button type="button" className="ct-link" onClick={onClear}>
        Clear the selection
      </button>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* The page                                                             */
/* ------------------------------------------------------------------ */

export function ContactsPage() {
  const books = useApp((s) => s.data.addressBooks);
  const version = useApp((s) => s.contactsVersion);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [scope, setScopeState] = useState<Scope>(memory.scope);
  const [search, setSearch] = useState(memory.search);
  const [sort, setSort] = useState<SortMode>(memory.sort);
  const [selected, setSelected] = useState<string[]>(memory.activeId ? [memory.activeId] : []);
  const [activeId, setActiveId] = useState<string | null>(memory.activeId);
  const [anchor, setAnchor] = useState<string | null>(memory.activeId);
  const searchInput = useRef<HTMLInputElement>(null);

  const booksKey = books.map((b) => b.id).join('|');

  useEffect(() => {
    const onShow = (event: Event) => {
      const id = (event as CustomEvent<string>).detail;
      setScopeState({ kind: 'all' });
      setSearch('');
      setSelected([id]);
      setActiveId(id);
      setAnchor(id);
    };
    window.addEventListener('mailfish-show-contact', onShow);
    return () => window.removeEventListener('mailfish-show-contact', onShow);
  }, []);

  // The list is read again whenever contacts or address books change.
  useEffect(() => {
    let alive = true;
    rpc('contacts.list', null, '')
      .then((list) => {
        if (!alive) return;
        setContacts(list);
        setLoaded(true);
        setLoadError('');
      })
      .catch((err) => {
        if (!alive) return;
        setLoaded(true);
        setLoadError(errorText(err));
      });
    return () => {
      alive = false;
    };
  }, [version, booksKey]);

  // The address books know when and how they were last synchronised; fetch that along.
  useEffect(() => {
    const timer = window.setTimeout(() => void app().refreshData(), 250);
    return () => window.clearTimeout(timer);
  }, [version]);

  useEffect(() => {
    memory.scope = scope;
    memory.search = search;
    memory.sort = sort;
    memory.activeId = activeId;
  }, [scope, search, sort, activeId]);

  // A scope that no longer exists falls back to everything.
  useEffect(() => {
    if (scope.kind === 'book' && !books.some((b) => b.id === scope.id)) setScopeState({ kind: 'all' });
  }, [books, scope]);

  const groups = useMemo(() => {
    const map = new Map<string, number>();
    for (const contact of contacts) for (const group of contact.categories) map.set(group, (map.get(group) ?? 0) + 1);
    return [...map.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
  }, [contacts]);
  const allGroups = useMemo(() => groups.map((g) => g.name), [groups]);

  const hays = useMemo(() => new Map(contacts.map((c) => [c.id, haystack(c)])), [contacts]);

  const rows = useMemo(() => {
    const words = fold(search.trim()).split(/\s+/).filter(Boolean);
    const list = contacts.filter((contact) => {
      if (scope.kind === 'book' && contact.bookId !== scope.id) return false;
      if (scope.kind === 'favorites' && !contact.favorite) return false;
      if (scope.kind === 'group' && !contact.categories.includes(scope.name)) return false;
      if (!words.length) return true;
      const hay = hays.get(contact.id) ?? '';
      return words.every((word) => hay.includes(word));
    });
    if (sort === 'recent') return list.sort((a, b) => b.lastUsedAt - a.lastUsedAt || b.usageCount - a.usageCount || sortKey(a, 'name').localeCompare(sortKey(b, 'name')));
    const keys = new Map(list.map((c) => [c.id, sortKey(c, sort)]));
    const names = sort === 'org' ? new Map(list.map((c) => [c.id, sortKey(c, 'name')])) : keys;
    return list.sort((a, b) => {
      const ka = keys.get(a.id) ?? '';
      const kb = keys.get(b.id) ?? '';
      // Contacts without an organisation come last when sorting by organisation.
      if (sort === 'org' && !ka !== !kb) return ka ? -1 : 1;
      return ka.localeCompare(kb, undefined, { numeric: true }) || (names.get(a.id) ?? '').localeCompare(names.get(b.id) ?? '');
    });
  }, [contacts, hays, scope, search, sort]);

  const items = useMemo(() => {
    const out: Item[] = [];
    let last = '';
    for (const contact of rows) {
      let label: string;
      if (sort === 'recent') label = contact.lastUsedAt ? 'Written to' : 'Not written to yet';
      else if (sort === 'org') label = contact.organization.trim() ? letterOf(sortKey(contact, 'org')) : 'No organisation';
      else label = letterOf(sortKey(contact, sort));
      if (label !== last) {
        out.push({ kind: 'head', label });
        last = label;
      }
      out.push({ kind: 'row', contact });
    }
    return out;
  }, [rows, sort]);

  const byId = useMemo(() => new Map(contacts.map((c) => [c.id, c])), [contacts]);
  const visibleIds = useMemo(() => new Set(rows.map((c) => c.id)), [rows]);

  // What is selected must be in the list; with nothing chosen, the first contact is shown.
  useEffect(() => {
    if (!loaded) return;
    const kept = selected.filter((id) => visibleIds.has(id));
    const active = activeId && visibleIds.has(activeId) ? activeId : (kept[kept.length - 1] ?? null);
    if (!active && rows.length) {
      setSelected([rows[0].id]);
      setActiveId(rows[0].id);
      setAnchor(rows[0].id);
      return;
    }
    if (kept.length !== selected.length) setSelected(kept.length ? kept : active ? [active] : []);
    if (active !== activeId) setActiveId(active);
  }, [loaded, rows, visibleIds, selected, activeId]);

  const setScope = (next: Scope) => {
    setScopeState(next);
    setSelected([]);
    setActiveId(null);
    setAnchor(null);
  };

  const select = (ids: string[], active: string | null, nextAnchor?: string | null) => {
    setSelected(ids);
    setActiveId(active);
    if (nextAnchor !== undefined) setAnchor(nextAnchor);
  };

  const remove = async (targets: Contact[]) => {
    if (!targets.length) return;
    const gone = new Set(targets.map((c) => c.id));
    const indexes = rows.map((c, i) => (gone.has(c.id) ? i : -1)).filter((i) => i >= 0);
    const next = indexes.length ? (rows.slice(indexes[indexes.length - 1] + 1).find((c) => !gone.has(c.id)) ?? rows.slice(0, indexes[0]).reverse().find((c) => !gone.has(c.id))) : undefined;
    if (!(await deleteContacts(targets))) return;
    if (next) select([next.id], next.id, next.id);
    else select([], null, null);
  };

  const rowMenu = (event: ReactMouseEvent, contact: Contact) => {
    let targets: Contact[];
    if (selected.includes(contact.id) && selected.length > 1) {
      const wanted = new Set(selected);
      targets = rows.filter((c) => wanted.has(c.id));
    } else {
      targets = [contact];
      select([contact.id], contact.id, contact.id);
    }
    const one = targets.length === 1 ? targets[0] : null;
    const locked = targets.every(isReadOnly);
    showMenu(event, [
      { label: one ? 'Write message' : `Write to all ${targets.length}`, icon: <PenLine size={14} />, disabled: !targets.some((c) => primaryEmail(c)), onClick: () => writeTo(targets) },
      one && { label: 'Edit…', icon: <Pencil size={14} />, disabled: locked, onClick: () => showContactEditor({ contactId: one.id }) },
      one && { label: one.favorite ? 'Remove from favourites' : 'Add to favourites', icon: <Star size={14} />, onClick: () => toggleFavorite(one) },
      { separator: true },
      { label: locked ? 'Copy to another address book…' : 'Move or copy to…', icon: <FolderInput size={14} />, onClick: () => void moveContacts(targets) },
      { label: 'Add to group…', icon: <Tag size={14} />, disabled: locked, onClick: () => void addToGroups(targets, allGroups) },
      scope.kind === 'group' && {
        label: `Take out of "${scope.name}"`,
        icon: <X size={14} />,
        disabled: locked,
        onClick: () => void saveMany(targets, (c) => ({ categories: c.categories.filter((g) => g !== scope.name) }), 'Removing from the group'),
      },
      {
        label: one ? 'Export vCard…' : 'Export as vCard…',
        icon: <Download size={14} />,
        onClick: () =>
          void exportContacts(
            null,
            targets.map((c) => c.id),
          ),
      },
      one && { label: 'Copy e-mail address', icon: <Copy size={14} />, disabled: !primaryEmail(one), onClick: () => copyText(primaryEmail(one), 'Address copied') },
      { separator: true },
      { label: 'Delete…', icon: <Trash2 size={14} />, danger: true, disabled: locked, onClick: () => void remove(targets) },
    ]);
  };

  const newContact = () => {
    const init: ContactEditorInit = {};
    if (scope.kind === 'book') init.bookId = scope.id;
    if (scope.kind === 'group') init.group = scope.name;
    showContactEditor(init);
  };

  const scopeBook = scope.kind === 'book' ? books.find((b) => b.id === scope.id) : undefined;
  const scopeTitle = scope.kind === 'all' ? 'All contacts' : scope.kind === 'favorites' ? 'Favourites' : scope.kind === 'group' ? scope.name : (scopeBook?.name ?? 'Address book');
  const selectedContacts = useMemo(() => {
    const wanted = new Set(selected);
    return rows.filter((c) => wanted.has(c.id));
  }, [rows, selected]);
  const active = activeId ? byId.get(activeId) : undefined;
  const empty = loaded && !loadError && !contacts.length;

  return (
    <div
      className="contacts-page"
      onKeyDown={(event) => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
          event.preventDefault();
          searchInput.current?.focus();
          searchInput.current?.select();
        }
      }}
    >
      <Side books={books} contacts={contacts} groups={groups} scope={scope} setScope={setScope} onNew={newContact} />

      {empty ? (
        <div className="ct-welcome">
          {!books.length ? (
            <EmptyState
              icon={<BookUser size={30} />}
              title="No address book yet"
              action={
                <div className="ct-welcome-actions">
                  <Button variant="primary" icon={<HardDrive size={15} />} onClick={() => openBookEditor({ kind: 'local' })}>
                    Address book on this computer
                  </Button>
                  <Button icon={<Cloud size={15} />} onClick={() => openBookEditor({ kind: 'carddav' })}>
                    Connect Nextcloud
                  </Button>
                </div>
              }
            >
              Contacts live in address books. An address book <strong>on this computer</strong> is kept only inside the encrypted data folder of Mailfish. An address book from your <strong>Nextcloud</strong> (or any other CardDAV server) is
              synchronised in both directions, so your phone and this computer show the same people – its local copy is encrypted as well.
            </EmptyState>
          ) : (
            <EmptyState
              icon={<BookUser size={30} />}
              title="No contacts yet"
              action={
                <div className="ct-welcome-actions">
                  <Button variant="primary" icon={<UserPlus size={15} />} onClick={newContact}>
                    New contact
                  </Button>
                  <Button icon={<Cloud size={15} />} onClick={() => openBookEditor({ kind: 'carddav' })}>
                    Connect Nextcloud
                  </Button>
                  <Button icon={<Upload size={15} />} onClick={() => void importContacts(scope.kind === 'book' ? scope.id : undefined)}>
                    Import vCard file
                  </Button>
                </div>
              }
            >
              Keep your contacts in an address book <strong>on this computer</strong> – stored only inside the encrypted data folder – or connect the Contacts app of your <strong>Nextcloud</strong> (or any other CardDAV server) and have the same people on every device.
              Addresses you write to are collected automatically, and every address book can offer its people while you type a recipient.
            </EmptyState>
          )}
        </div>
      ) : (
        <>
          <section className="ct-list">
            <div className="ct-list-top">
              <TextInput
                ref={searchInput}
                className="ct-search"
                leading={<Search size={15} />}
                placeholder="Search names, addresses, numbers…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && search) {
                    e.stopPropagation();
                    setSearch('');
                  } else if (e.key === 'ArrowDown' || e.key === 'Enter') {
                    e.preventDefault();
                    (e.currentTarget.closest('.ct-list')?.querySelector('.ct-list-scroll') as HTMLElement | null)?.focus();
                  }
                }}
                trailing={
                  search ? (
                    <button type="button" className="input-action" title="Clear the search" onClick={() => setSearch('')}>
                      <X size={14} />
                    </button>
                  ) : undefined
                }
              />
              <IconButton
                icon={<ArrowDownAZ size={16} />}
                label={`Sorted by: ${SORT_LABELS[sort]}`}
                onClick={(event) => showMenuAt(event.currentTarget, (Object.keys(SORT_LABELS) as SortMode[]).map((mode) => ({ label: SORT_LABELS[mode], checked: mode === sort, onClick: () => setSort(mode) })))}
              />
            </div>
            <div className="ct-list-info">
              <span className="cell-ellipsis">{scopeTitle}</span>
              <span className="ct-list-count">{search.trim() ? `${rows.length} found` : plural(rows.length, 'contact')}</span>
            </div>
            {!loaded ? (
              <Loading text="Reading the contacts…" />
            ) : loadError ? (
              <div className="ct-list-empty">
                <Notice tone="danger">{loadError}</Notice>
              </div>
            ) : rows.length ? (
              <ContactList
                items={items}
                rows={rows}
                sort={sort}
                selected={selected}
                activeId={activeId}
                anchor={anchor}
                showBook={scope.kind !== 'book' && books.length > 1}
                onSelect={select}
                onOpen={(contact) => showContactEditor({ contactId: contact.id })}
                onDelete={(targets) => void remove(targets)}
                onMenu={rowMenu}
              />
            ) : (
              <div className="ct-list-empty">
                {search.trim() ? (
                  <>
                    <p>
                      Nobody matches “{search.trim()}”{scope.kind !== 'all' ? ` in ${scopeTitle}` : ''}.
                    </p>
                    {scope.kind !== 'all' && (
                      <button type="button" className="ct-link" onClick={() => setScope({ kind: 'all' })}>
                        Search all contacts
                      </button>
                    )}
                  </>
                ) : scopeBook?.kind === 'carddav' && !scopeBook.lastSyncAt ? (
                  <>
                    <p>This address book has not been fetched from the server yet.</p>
                    <Button size="sm" icon={<RefreshCw size={14} />} onClick={() => void syncBooks(scopeBook.id)}>
                      Synchronise now
                    </Button>
                  </>
                ) : (
                  <>
                    <p>{scope.kind === 'group' ? 'Nobody is in this group any more.' : scope.kind === 'favorites' ? 'No favourites yet.' : 'This address book is empty.'}</p>
                    {(scope.kind !== 'book' || !scopeBook?.readOnly) && (
                      <Button size="sm" icon={<UserPlus size={14} />} onClick={newContact}>
                        New contact
                      </Button>
                    )}
                  </>
                )}
              </div>
            )}
          </section>

          <section className="ct-detail">
            {selectedContacts.length > 1 ? (
              <Bulk contacts={selectedContacts} allGroups={allGroups} onDelete={(targets) => void remove(targets)} onClear={() => select(activeId ? [activeId] : [], activeId, activeId)} />
            ) : active ? (
              <Detail key={active.id} contact={active} allGroups={allGroups} onGroup={(group) => setScope({ kind: 'group', name: group })} onDeleted={(targets) => void remove(targets)} />
            ) : (
              <EmptyState icon={<Users size={28} />} title={loaded ? 'Nobody selected' : 'Contacts'}>
                {loaded ? 'Choose a contact on the left to see the details.' : ''}
              </EmptyState>
            )}
          </section>
        </>
      )}
    </div>
  );
}
