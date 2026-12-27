/*
 * Mailfish – the dialogs of the contacts page: contact, address book, groups, moving and duplicates.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { BookUser, Camera, Check, Cloud, HardDrive, Lock, Merge, Plus, Search, Star, Tag, Trash2, UserRound, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { ACCOUNT_COLORS } from '../../shared/defaults';
import type { Contact, ContactInput, ContactPostal, ContactValue, DiscoveredBook, PublicAddressBook } from '../../shared/types';
import { errorText, rpc } from '../api';
import { askText, confirmDialog, reportError, runOperation } from '../dialogs';
import { app, useApp } from '../store';
import { cx, isAddress, localBase, plural, relativeTime } from '../util';
import { ContactAvatar, MONTHS, PHONE_TYPES, composedName, displayName, joinDate, splitDate, syncBooks, toInput, typeLabel, usePhoto, writableBooks, type DateParts } from './ContactShared';
import { Avatar, Badge, Button, Checkbox, ColorInput, Field, IconButton, Modal, Notice, PasswordInput, Select, Spinner, TextArea, TextInput, Toggle } from './ui';

/* ------------------------------------------------------------------ */
/* Small form parts                                                     */
/* ------------------------------------------------------------------ */

function cleanType(label: string): string {
  return label
    .trim()
    .replace(/[^A-Za-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
}

function TypeSelect({ value, types, onChange }: { value: string; types: string[]; onChange: (type: string) => void }) {
  const current = value || 'other';
  const custom = !types.includes(current);
  return (
    <Select
      className="ct-type"
      value={current}
      aria-label="Kind"
      onChange={async (event) => {
        const next = event.target.value;
        if (next !== '__custom') {
          onChange(next);
          return;
        }
        const label = await askText({ title: 'Your own label', label: 'Label', placeholder: 'for example assistant', confirmLabel: 'Use label', validate: (v) => (cleanType(v) ? null : 'Use letters and digits.') });
        if (label) onChange(cleanType(label));
      }}
    >
      {types.map((type) => (
        <option key={type} value={type}>
          {typeLabel(type)}
        </option>
      ))}
      {custom && <option value={current}>{typeLabel(current)}</option>}
      <option value="__custom">Own label…</option>
    </Select>
  );
}

function ValueRows({
  title,
  values,
  onChange,
  types,
  placeholder,
  addLabel,
  inputMode,
  invalid,
}: {
  title: string;
  values: ContactValue[];
  onChange: (values: ContactValue[]) => void;
  types: string[];
  placeholder: string;
  addLabel: string;
  inputMode?: 'email' | 'tel' | 'url';
  invalid?: (value: string) => boolean;
}) {
  const set = (index: number, patch: Partial<ContactValue>) => onChange(values.map((v, i) => (i === index ? { ...v, ...patch } : patch.pref ? { ...v, pref: false } : v)));
  return (
    <div className="ct-group">
      <div className="ct-group-title">{title}</div>
      {values.map((value, index) => (
        <div key={index} className="ct-value-row">
          <TypeSelect value={value.type} types={types} onChange={(type) => set(index, { type })} />
          <TextInput value={value.value} placeholder={placeholder} inputMode={inputMode} invalid={!!value.value.trim() && !!invalid?.(value.value)} onChange={(e) => set(index, { value: e.target.value })} />
          <IconButton
            icon={<Star size={15} fill={value.pref ? 'currentColor' : 'none'} />}
            label={value.pref ? 'Preferred – click to unset' : 'Make this the preferred one'}
            size="sm"
            active={value.pref}
            onClick={() => set(index, { pref: !value.pref })}
          />
          <IconButton icon={<X size={15} />} label="Remove" size="sm" onClick={() => onChange(values.filter((_, i) => i !== index))} />
        </div>
      ))}
      <button type="button" className="ct-add" onClick={() => onChange([...values, { value: '', type: types[0] ?? 'other', pref: values.length === 0 }])}>
        <Plus size={14} /> {addLabel}
      </button>
    </div>
  );
}

function DateInput({ label, value, onChange, invalid }: { label: string; value: DateParts; onChange: (value: DateParts) => void; invalid: boolean }) {
  return (
    <Field label={label} error={invalid ? 'This is not a date.' : undefined}>
      <div className="ct-date">
        <TextInput value={value.day} placeholder="Day" inputMode="numeric" maxLength={2} invalid={invalid} onChange={(e) => onChange({ ...value, day: e.target.value.replace(/\D/g, '') })} />
        <Select value={value.month} aria-label="Month" onChange={(e) => onChange({ ...value, month: e.target.value })}>
          <option value="">Month</option>
          {MONTHS.map((month, index) => (
            <option key={month} value={String(index + 1)}>
              {month}
            </option>
          ))}
        </Select>
        <TextInput value={value.year} placeholder="Year (optional)" inputMode="numeric" maxLength={4} invalid={invalid} onChange={(e) => onChange({ ...value, year: e.target.value.replace(/\D/g, '') })} />
      </div>
    </Field>
  );
}

export function GroupChips({ value, onChange, suggestions }: { value: string[]; onChange: (value: string[]) => void; suggestions: string[] }) {
  const [text, setText] = useState('');
  const add = (raw: string) => {
    const names = raw
      .split(',')
      .map((n) => n.trim())
      .filter(Boolean);
    if (!names.length) return;
    const next = [...value];
    for (const name of names) if (!next.some((g) => g.toLowerCase() === name.toLowerCase())) next.push(name);
    onChange(next);
    setText('');
  };
  const open = suggestions.filter((s) => !value.some((g) => g.toLowerCase() === s.toLowerCase()));
  const matching = text.trim() ? open.filter((s) => s.toLowerCase().includes(text.trim().toLowerCase())) : open;
  return (
    <div className="ct-chips-editor">
      <div className="ct-chips">
        {value.map((group) => (
          <span key={group} className="ct-chip">
            <Tag size={12} />
            {group}
            <button type="button" aria-label={`Remove ${group}`} onClick={() => onChange(value.filter((g) => g !== group))}>
              <X size={12} />
            </button>
          </span>
        ))}
        <input
          className="ct-chip-input"
          value={text}
          placeholder={value.length ? 'Add another group' : 'Type a group name and press Enter'}
          spellCheck={false}
          onChange={(e) => {
            if (e.target.value.endsWith(',')) add(e.target.value);
            else setText(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              e.stopPropagation();
              add(text);
            } else if (e.key === 'Backspace' && !text && value.length) {
              onChange(value.slice(0, -1));
            }
          }}
          onBlur={() => add(text)}
        />
      </div>
      {matching.length > 0 && (
        <div className="ct-chip-suggestions">
          {matching.slice(0, 12).map((group) => (
            <button key={group} type="button" className="ct-chip is-suggestion" onMouseDown={(e) => e.preventDefault()} onClick={() => add(group)}>
              <Plus size={12} />
              {group}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Contact editor                                                       */
/* ------------------------------------------------------------------ */

export interface ContactEditorInit {
  contactId?: string;
  bookId?: string;
  name?: string;
  email?: string;
  group?: string;
}

function blank(bookId: string, init: ContactEditorInit): ContactInput {
  const name = (init.name ?? '').trim();
  let firstName = '';
  let lastName = '';
  if (name && !isAddress(name)) {
    if (name.includes(',')) {
      [lastName, firstName] = name.split(',', 2).map((p) => p.trim());
    } else {
      const words = name.split(/\s+/);
      lastName = words.length > 1 ? (words.pop() ?? '') : '';
      firstName = words.join(' ');
    }
  }
  const email = (init.email ?? '').trim();
  return {
    bookId,
    fullName: name && !isAddress(name) ? [firstName, lastName].filter(Boolean).join(' ') : '',
    prefix: '',
    firstName,
    middleName: '',
    lastName,
    suffix: '',
    nickname: '',
    organization: '',
    department: '',
    title: '',
    emails: email ? [{ value: email, type: 'home', pref: true }] : [],
    phones: [],
    addresses: [],
    urls: [],
    birthday: '',
    anniversary: '',
    notes: '',
    categories: init.group ? [init.group] : [],
    favorite: false,
  };
}

function ContactEditor({ initial, existing, groups, onClose }: { initial: ContactInput; existing: Contact | null; groups: string[]; onClose: () => void }) {
  const books = useApp((s) => s.data.addressBooks);
  const [form, setForm] = useState<ContactInput>(initial);
  const [autoName, setAutoName] = useState(() => !initial.fullName.trim() || initial.fullName.trim() === composedName(initial));
  const [birthday, setBirthday] = useState(() => splitDate(initial.birthday));
  const [anniversary, setAnniversary] = useState(() => splitDate(initial.anniversary));
  const [photo, setPhoto] = useState<{ state: 'keep' | 'new' | 'remove'; path: string }>({ state: 'keep', path: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const storedPhoto = usePhoto(existing);

  const patch = (change: Partial<ContactInput>) => setForm((f) => ({ ...f, ...change }));
  const generated = composedName(form);
  const fullName = autoName ? generated : form.fullName;
  const book = books.find((b) => b.id === form.bookId);
  const targets = writableBooks(books);
  const badBirthday = joinDate(birthday) === null;
  const badAnniversary = joinDate(anniversary) === null;
  const shownName = fullName.trim() || form.organization.trim() || form.emails.find((e) => e.value.trim())?.value || '';

  const choosePhoto = async () => {
    try {
      const picked = await rpc('dialog.open', { title: 'Choose a picture', filters: [{ name: 'Pictures', extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp'] }] });
      if (picked?.[0]) setPhoto({ state: 'new', path: picked[0] });
    } catch (err) {
      reportError(err);
    }
  };

  const save = async () => {
    const emails = form.emails.map((e) => ({ ...e, value: e.value.trim() })).filter((e) => e.value);
    const phones = form.phones.map((p) => ({ ...p, value: p.value.trim() })).filter((p) => p.value);
    const urls = form.urls.map((u) => ({ ...u, value: u.value.trim() })).filter((u) => u.value);
    const addresses = form.addresses.filter((a) => [a.street, a.city, a.region, a.postalCode, a.country].some((x) => x.trim()));
    const wrong = emails.find((e) => !isAddress(e.value));
    if (wrong) return setError(`"${wrong.value}" is not an e-mail address.`);
    if (!fullName.trim() && !form.organization.trim() && !emails.length) return setError('Enter at least a name, an organisation or an e-mail address.');
    const bday = joinDate(birthday);
    const anniv = joinDate(anniversary);
    if (bday === null || anniv === null) return setError('Please check the dates.');
    if (!book) return setError('Choose an address book.');
    setBusy(true);
    setError('');
    try {
      await rpc('contacts.save', {
        ...form,
        fullName: fullName.trim(),
        emails,
        phones,
        urls: urls.map((u) => ({ ...u, value: /^[a-z][a-z0-9+.-]*:/i.test(u.value) ? u.value : `https://${u.value}` })),
        addresses,
        birthday: bday,
        anniversary: anniv,
        categories: form.categories.map((c) => c.trim()).filter(Boolean),
        photoPath: photo.state === 'new' ? photo.path : photo.state === 'remove' ? null : undefined,
      });
      onClose();
      if (book.kind === 'carddav') app().toast('success', `Saved – the change is sent to ${book.name}.`);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  const hasPhoto = photo.state === 'new' || (photo.state === 'keep' && !!existing?.hasPhoto);
  return (
    <Modal
      title={existing ? 'Edit contact' : 'New contact'}
      icon={<UserRound size={17} />}
      width={720}
      bodyClassName="ct-editor"
      onClose={onClose}
      footer={
        <>
          {error && <span className="footer-error">{error}</span>}
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} onClick={() => void save()}>
            {existing ? 'Save' : 'Add contact'}
          </Button>
        </>
      }
    >
      <div className="ct-editor-top">
        <div className="ct-photo">
          {photo.state === 'new' ? (
            <span className="ct-photo-new" title={photo.path}>
              <Camera size={22} />
            </span>
          ) : (
            <Avatar name={shownName || '?'} address={form.emails[0]?.value || form.id || shownName} size={84} photo={photo.state === 'keep' ? storedPhoto : null} />
          )}
          <Button size="sm" onClick={() => void choosePhoto()}>
            {hasPhoto ? 'Change picture' : 'Add picture'}
          </Button>
          {hasPhoto && (
            <button type="button" className="ct-link" onClick={() => setPhoto({ state: 'remove', path: '' })}>
              Remove picture
            </button>
          )}
          {photo.state === 'new' && <div className="ct-photo-note">{localBase(photo.path)} – shown after saving</div>}
        </div>
        <div className="ct-editor-names">
          <div className="ct-name-grid">
            <Field label="First name">
              <TextInput data-autofocus value={form.firstName} onChange={(e) => patch({ firstName: e.target.value })} />
            </Field>
            <Field label="Last name">
              <TextInput value={form.lastName} onChange={(e) => patch({ lastName: e.target.value })} />
            </Field>
          </div>
          <div className="ct-name-grid is-three">
            <Field label="Title before the name">
              <TextInput value={form.prefix} placeholder="Dr." onChange={(e) => patch({ prefix: e.target.value })} />
            </Field>
            <Field label="Middle name">
              <TextInput value={form.middleName} onChange={(e) => patch({ middleName: e.target.value })} />
            </Field>
            <Field label="After the name">
              <TextInput value={form.suffix} placeholder="Jr." onChange={(e) => patch({ suffix: e.target.value })} />
            </Field>
          </div>
          <div className="ct-name-grid">
            <Field label="Shown as" hint={autoName ? 'Follows the name. Type here to choose your own.' : undefined}>
              <TextInput
                value={fullName}
                placeholder={form.organization || 'Name'}
                onChange={(e) => {
                  setAutoName(false);
                  patch({ fullName: e.target.value });
                }}
                trailing={
                  !autoName ? (
                    <button type="button" className="input-action" title="Follow the name again" onClick={() => setAutoName(true)}>
                      <X size={14} />
                    </button>
                  ) : undefined
                }
              />
            </Field>
            <Field label="Nickname">
              <TextInput value={form.nickname} onChange={(e) => patch({ nickname: e.target.value })} />
            </Field>
          </div>
        </div>
      </div>

      <div className="ct-group">
        <div className="ct-group-title">Work</div>
        <div className="ct-name-grid is-three">
          <Field label="Organisation">
            <TextInput value={form.organization} onChange={(e) => patch({ organization: e.target.value })} />
          </Field>
          <Field label="Department">
            <TextInput value={form.department} onChange={(e) => patch({ department: e.target.value })} />
          </Field>
          <Field label="Position">
            <TextInput value={form.title} onChange={(e) => patch({ title: e.target.value })} />
          </Field>
        </div>
      </div>

      <ValueRows title="E-mail" values={form.emails} onChange={(emails) => patch({ emails })} types={['home', 'work', 'other']} placeholder="name@example.org" addLabel="Add e-mail address" inputMode="email" invalid={(v) => !isAddress(v)} />
      <ValueRows title="Phone" values={form.phones} onChange={(phones) => patch({ phones })} types={PHONE_TYPES} placeholder="+49 …" addLabel="Add phone number" inputMode="tel" />

      <div className="ct-group">
        <div className="ct-group-title">Postal address</div>
        {form.addresses.map((address, index) => {
          const set = (change: Partial<ContactPostal>) => patch({ addresses: form.addresses.map((a, i) => (i === index ? { ...a, ...change } : a)) });
          return (
            <div key={index} className="ct-address">
              <div className="ct-address-head">
                <TypeSelect value={address.type} types={['home', 'work', 'other']} onChange={(type) => set({ type })} />
                <span className="toolbar-spacer" />
                <IconButton icon={<X size={15} />} label="Remove this address" size="sm" onClick={() => patch({ addresses: form.addresses.filter((_, i) => i !== index) })} />
              </div>
              <TextArea rows={2} value={address.street} placeholder="Street and house number" onChange={(e) => set({ street: e.target.value })} />
              <div className="ct-address-grid">
                <TextInput value={address.postalCode} placeholder="Postal code" onChange={(e) => set({ postalCode: e.target.value })} />
                <TextInput value={address.city} placeholder="City" onChange={(e) => set({ city: e.target.value })} />
                <TextInput value={address.region} placeholder="State or region" onChange={(e) => set({ region: e.target.value })} />
                <TextInput value={address.country} placeholder="Country" onChange={(e) => set({ country: e.target.value })} />
              </div>
            </div>
          );
        })}
        <button type="button" className="ct-add" onClick={() => patch({ addresses: [...form.addresses, { type: 'home', street: '', city: '', region: '', postalCode: '', country: '' }] })}>
          <Plus size={14} /> Add postal address
        </button>
      </div>

      <ValueRows title="Web" values={form.urls} onChange={(urls) => patch({ urls })} types={['home', 'work', 'other']} placeholder="https://example.org" addLabel="Add web address" inputMode="url" />

      <div className="ct-group">
        <div className="ct-group-title">Dates</div>
        <div className="ct-name-grid">
          <DateInput label="Birthday" value={birthday} onChange={setBirthday} invalid={badBirthday} />
          <DateInput label="Anniversary" value={anniversary} onChange={setAnniversary} invalid={badAnniversary} />
        </div>
      </div>

      <div className="ct-group">
        <div className="ct-group-title">Groups</div>
        <GroupChips value={form.categories} onChange={(categories) => patch({ categories })} suggestions={groups} />
      </div>

      <div className="ct-group">
        <div className="ct-group-title">Notes</div>
        <TextArea rows={4} spellCheck value={form.notes} onChange={(e) => patch({ notes: e.target.value })} />
      </div>

      <div className="ct-group ct-editor-foot">
        <Checkbox checked={form.favorite} onChange={(favorite) => patch({ favorite })}>
          Favourite – offered first when you type a recipient
        </Checkbox>
        {existing ? (
          <div className="ct-book-line">
            <span className="ct-dot" style={{ background: book?.color }} />
            Kept in {book?.name ?? 'an address book that no longer exists'}
          </div>
        ) : (
          <Field label="Address book" hint={book?.kind === 'carddav' ? 'The contact is sent to the server right after saving.' : 'Kept on this computer only, inside the encrypted data folder.'}>
            <Select value={form.bookId} onChange={(e) => patch({ bookId: e.target.value })}>
              {targets.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                  {b.kind === 'carddav' ? ' (synchronised)' : ''}
                </option>
              ))}
            </Select>
          </Field>
        )}
      </div>
    </Modal>
  );
}

async function existingGroups(): Promise<string[]> {
  try {
    const all = await rpc('contacts.list', null, '');
    return [...new Set(all.flatMap((c) => c.categories))].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  } catch {
    return [];
  }
}

/** Opens the contact editor: for an existing contact, or for a new one that starts with what is known. */
export function showContactEditor(init: ContactEditorInit): void {
  void (async () => {
    try {
      const state = app();
      let existing: Contact | null = null;
      if (init.contactId) {
        existing = await rpc('contacts.get', init.contactId);
        if (!existing) {
          state.toast('warn', 'This contact no longer exists.');
          return;
        }
        if (state.data.addressBooks.find((b) => b.id === existing?.bookId)?.readOnly) {
          state.toast('info', 'This address book is read-only. Copy the contact into another address book to change it.');
          return;
        }
      }
      const targets = writableBooks(state.data.addressBooks);
      if (!existing && !targets.length) {
        state.toast('info', state.data.addressBooks.length ? 'Every address book is read-only. Add another address book first.' : 'Add an address book first.');
        return;
      }
      const preferred = targets.find((b) => b.id === init.bookId) ?? targets.find((b) => !b.collected) ?? targets[0];
      const initial = existing ? toInput(existing) : blank(preferred.id, init);
      const groups = await existingGroups();
      state.openModal((close) => <ContactEditor initial={initial} existing={existing} groups={groups} onClose={close} />);
    } catch (err) {
      reportError(err);
    }
  })();
}

/* ------------------------------------------------------------------ */
/* Address book editor                                                  */
/* ------------------------------------------------------------------ */

const INTERVALS: { value: number; label: string }[] = [
  { value: 0, label: 'Only when I ask for it' },
  { value: 5, label: 'Every 5 minutes' },
  { value: 15, label: 'Every 15 minutes' },
  { value: 30, label: 'Every 30 minutes' },
  { value: 60, label: 'Every hour' },
  { value: 180, label: 'Every 3 hours' },
  { value: 1440, label: 'Once a day' },
];

function sameCollection(a: string, b: string): boolean {
  return a.replace(/\/+$/, '').toLowerCase() === b.replace(/\/+$/, '').toLowerCase();
}

/** Asks, then removes an address book. The contacts on a server stay where they are. */
export async function removeBook(book: PublicAddressBook): Promise<boolean> {
  const ok = await confirmDialog({
    title: `Remove "${book.name}"?`,
    message:
      book.kind === 'carddav'
        ? 'The address book is disconnected and its local copy is deleted. The contacts on the server stay untouched.'
        : `The address book and the ${plural(book.contactCount, 'contact')} in it are deleted for good. Export them first if you still need them.`,
    confirmLabel: 'Remove',
    danger: true,
  });
  if (!ok) return false;
  try {
    await rpc('books.delete', book.id);
    return true;
  } catch (err) {
    reportError(err);
    return false;
  }
}

function BookEditor({ book, startKind, onClose }: { book: PublicAddressBook | null; startKind: 'local' | 'carddav'; onClose: () => void }) {
  const books = useApp((s) => s.data.addressBooks);
  const [kind, setKind] = useState<'local' | 'carddav'>(book?.kind ?? startKind);
  const [name, setName] = useState(book?.name ?? '');
  const [nameTouched, setNameTouched] = useState(!!book);
  const [color, setColor] = useState(book?.color ?? ACCOUNT_COLORS[books.length % ACCOUNT_COLORS.length]);
  const [url, setUrl] = useState(book?.url ?? '');
  const [username, setUsername] = useState(book?.username ?? '');
  const [password, setPassword] = useState('');
  const [autocomplete, setAutocomplete] = useState(book?.autocomplete ?? true);
  const [readOnly, setReadOnly] = useState(book?.readOnly ?? false);
  const [syncMinutes, setSyncMinutes] = useState(book?.syncMinutes ?? 30);
  const [found, setFound] = useState<DiscoveredBook[] | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [finding, setFinding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const dav = kind === 'carddav';
  const taken = (candidate: DiscoveredBook) => books.some((b) => b.kind === 'carddav' && b.id !== book?.id && sameCollection(b.url, candidate.url));
  const picked = (found ?? []).filter((f) => chosen.includes(f.url));
  const several = !book && picked.length > 1;

  const find = async (): Promise<DiscoveredBook[] | null> => {
    if (!url.trim()) {
      setError('Enter the address of your Nextcloud or CardDAV server.');
      return null;
    }
    if (!username.trim() || !password) {
      setError(book ? 'Enter the password again to look for address books on the server.' : 'Enter your user name and the password.');
      return null;
    }
    setFinding(true);
    setError('');
    try {
      const list = await rpc('books.discover', url.trim(), username.trim(), password);
      setFound(list);
      const free = list.filter((f) => !taken(f));
      const first = book ? (list.find((f) => sameCollection(f.url, book.url)) ?? free[0]) : free[0];
      setChosen(first ? [first.url] : []);
      if (first && !nameTouched) setName(first.name);
      if (!list.length) setError('No address books were found at this address.');
      return list;
    } catch (err) {
      setFound(null);
      setError(errorText(err));
      return null;
    } finally {
      setFinding(false);
    }
  };

  const toggle = (candidate: DiscoveredBook) => {
    if (book) {
      setChosen([candidate.url]);
      return;
    }
    setChosen((before) => {
      const next = before.includes(candidate.url) ? before.filter((u) => u !== candidate.url) : [...before, candidate.url];
      if (next.length === 1 && !nameTouched) setName((found ?? []).find((f) => f.url === next[0])?.name ?? name);
      return next;
    });
  };

  const save = async () => {
    setError('');
    const base = { color, autocomplete, syncMinutes: dav ? syncMinutes : 0 };
    try {
      if (!dav) {
        if (!name.trim()) return setError('Give the address book a name.');
        setBusy(true);
        await rpc('books.save', { ...base, id: book?.id, name: name.trim(), kind: 'local', url: '', username: '', readOnly });
        onClose();
        return;
      }
      if (book) {
        if (!name.trim()) return setError('Give the address book a name.');
        const target = picked[0]?.url ?? url.trim();
        setBusy(true);
        const saved = await rpc('books.save', { ...base, id: book.id, name: name.trim(), kind: 'carddav', url: target, username: username.trim(), password: password ? password : undefined, readOnly });
        onClose();
        void syncBooks(saved.id);
        return;
      }
      // A new connection: make sure we know which address books of the server are meant.
      let list = found;
      let selection = picked;
      if (!list) {
        list = await find();
        if (!list) return;
        const free = list.filter((f) => !taken(f));
        if (free.length !== 1) {
          if (free.length > 1) setError('Several address books were found – choose the ones you want.');
          else if (list.length) setError('Every address book of this account is already connected.');
          return;
        }
        selection = free;
      }
      if (!selection.length) return setError('Choose at least one address book.');
      setBusy(true);
      const ids: string[] = [];
      for (const [index, candidate] of selection.entries()) {
        const saved = await rpc('books.save', {
          ...base,
          color: selection.length > 1 ? ACCOUNT_COLORS[(books.length + index) % ACCOUNT_COLORS.length] : color,
          name: selection.length > 1 ? candidate.name : name.trim() || candidate.name,
          kind: 'carddav',
          url: candidate.url,
          username: username.trim(),
          password,
          readOnly: readOnly || candidate.readOnly,
        });
        ids.push(saved.id);
      }
      onClose();
      app().toast('success', ids.length > 1 ? `${ids.length} address books connected – the contacts are being fetched.` : 'Address book connected – the contacts are being fetched.');
      for (const id of ids) void syncBooks(id, ids.length > 1);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  const remove = async () => {
    if (book && (await removeBook(book))) onClose();
  };

  return (
    <Modal
      title={book ? 'Address book' : 'New address book'}
      icon={<BookUser size={17} />}
      width={560}
      onClose={onClose}
      footer={
        <>
          {book && (
            <Button className="footer-left" variant="danger" icon={<Trash2 size={14} />} disabled={busy || books.length <= 1} title={books.length <= 1 ? 'The last address book cannot be removed' : undefined} onClick={() => void remove()}>
              Remove
            </Button>
          )}
          {error && <span className="footer-error">{error}</span>}
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy || (finding && !found)} onClick={() => void save()}>
            {book ? 'Save' : dav ? (several ? `Connect ${picked.length} address books` : 'Connect') : 'Create'}
          </Button>
        </>
      }
    >
      {!book && (
        <div className="choice-list ct-kind">
          <label className="choice">
            <input type="radio" name="book-kind" checked={!dav} onChange={() => setKind('local')} />
            <div>
              <div className="choice-title">
                <HardDrive size={14} /> On this computer
              </div>
              <div className="choice-text">Kept only in the encrypted data folder of Mailfish. Nothing leaves this computer.</div>
            </div>
          </label>
          <label className="choice">
            <input type="radio" name="book-kind" checked={dav} onChange={() => setKind('carddav')} />
            <div>
              <div className="choice-title">
                <Cloud size={14} /> Nextcloud or another CardDAV server
              </div>
              <div className="choice-text">Synchronised in both directions with the Contacts app of your Nextcloud, so phone and computer show the same people.</div>
            </div>
          </label>
        </div>
      )}
      {book?.collected && <Notice>Addresses you write to are collected in this address book automatically. You can switch that off in the settings under "Writing".</Notice>}

      {dav && (
        <>
          <Field label={book ? 'Address of the address book' : 'Server address'} hint={book ? undefined : 'The address of your Nextcloud is enough, for example https://cloud.example.org – Mailfish finds the address books itself. A full CardDAV address works too.'}>
            <TextInput
              mono
              data-autofocus={!book || undefined}
              value={url}
              placeholder="https://cloud.example.org"
              onChange={(e) => {
                setUrl(e.target.value);
                setFound(null);
                setChosen([]);
              }}
            />
          </Field>
          <div className="form-grid">
            <Field label="User name">
              <TextInput
                value={username}
                onChange={(e) => {
                  setUsername(e.target.value);
                  setFound(null);
                }}
              />
            </Field>
            <Field label="Password">
              <PasswordInput
                value={password}
                placeholder={book?.hasPassword ? 'Unchanged' : ''}
                onChange={(e) => setPassword(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !found) {
                    e.preventDefault();
                    e.stopPropagation();
                    void find();
                  }
                }}
              />
            </Field>
          </div>
          <div className="field-hint ct-hint">
            Tip for Nextcloud: create an <strong>app password</strong> for Mailfish (Nextcloud → Settings → Security → Devices &amp; sessions) and enter that one here. It works with two-factor sign-in and can be revoked on its own. The
            password is stored only inside your encrypted vault, and contacts are only ever synchronised over https.
          </div>
          <div className="ct-find">
            <Button icon={finding ? undefined : <Search size={14} />} loading={finding} onClick={() => void find()}>
              {found ? 'Look again' : book ? 'Look for address books on the server' : 'Find address books'}
            </Button>
            {found && found.length > 0 && <span className="text-muted">{plural(found.length, 'address book')} found</span>}
          </div>
          {found && found.length > 0 && (
            <div className="ct-found">
              {found.map((candidate) => {
                const used = taken(candidate);
                const active = chosen.includes(candidate.url);
                return (
                  <label key={candidate.url} className={cx('choice', used && 'is-disabled')}>
                    <input type={book ? 'radio' : 'checkbox'} name="found-book" checked={active} disabled={used} onChange={() => toggle(candidate)} />
                    <div className="ct-found-text">
                      <div className="choice-title">
                        {candidate.name}
                        {candidate.readOnly && (
                          <Badge tone="warn">
                            <Lock size={10} /> read-only
                          </Badge>
                        )}
                        {used && <Badge>already connected</Badge>}
                      </div>
                      {candidate.description && <div className="choice-text">{candidate.description}</div>}
                      <div className="choice-text mono ct-found-url">{candidate.url}</div>
                    </div>
                  </label>
                );
              })}
            </div>
          )}
        </>
      )}

      {several ? (
        <Notice>Each address book keeps the name it has on the server. You can rename them and choose their colours afterwards.</Notice>
      ) : (
        <div className="form-grid ct-book-name">
          <Field label="Name">
            <TextInput
              data-autofocus={!dav && !book ? true : undefined}
              value={name}
              placeholder={dav ? 'Nextcloud' : 'Family'}
              onChange={(e) => {
                setName(e.target.value);
                setNameTouched(true);
              }}
            />
          </Field>
          <Field label="Colour">
            <div className="ct-colors">
              {ACCOUNT_COLORS.slice(0, 8).map((c) => (
                <button key={c} type="button" className={cx('ct-swatch', c.toLowerCase() === color.toLowerCase() && 'is-active')} style={{ background: c }} aria-label={`Colour ${c}`} onClick={() => setColor(c)}>
                  {c.toLowerCase() === color.toLowerCase() && <Check size={12} />}
                </button>
              ))}
              <ColorInput value={color} onChange={setColor} />
            </div>
          </Field>
        </div>
      )}

      <div className="ct-switches">
        <label className="ct-switch">
          <Toggle checked={autocomplete} onChange={setAutocomplete} label="Offer these addresses when typing recipients" />
          <span>
            <span className="ct-switch-title">Offer these addresses when typing recipients</span>
            <span className="ct-switch-text">Contacts of this address book are suggested in the To, Cc and Bcc fields.</span>
          </span>
        </label>
        <label className="ct-switch">
          <Toggle checked={readOnly} onChange={setReadOnly} label="Read-only" />
          <span>
            <span className="ct-switch-title">Read-only</span>
            <span className="ct-switch-text">{dav ? 'Mailfish only reads this address book and never changes anything on the server.' : 'Protects the contacts of this address book from being changed.'}</span>
          </span>
        </label>
      </div>

      {dav && (
        <Field label="Synchronise" hint={book?.lastSyncAt ? `Last synchronised ${relativeTime(book.lastSyncAt)}${book.lastSyncError ? ` – it failed: ${book.lastSyncError}` : ''}` : undefined}>
          <Select value={String(syncMinutes)} onChange={(e) => setSyncMinutes(Number(e.target.value))}>
            {INTERVALS.map((interval) => (
              <option key={interval.value} value={interval.value}>
                {interval.label}
              </option>
            ))}
            {!INTERVALS.some((i) => i.value === syncMinutes) && <option value={syncMinutes}>Every {syncMinutes} minutes</option>}
          </Select>
        </Field>
      )}
    </Modal>
  );
}

export function openBookEditor(options: { bookId?: string; kind?: 'local' | 'carddav' } = {}): void {
  const book = options.bookId ? (app().data.addressBooks.find((b) => b.id === options.bookId) ?? null) : null;
  app().openModal((close) => <BookEditor book={book} startKind={options.kind ?? 'carddav'} onClose={close} />);
}

/* ------------------------------------------------------------------ */
/* Choosing an address book (move, copy, import)                        */
/* ------------------------------------------------------------------ */

function BookChoice({ title, text, confirmLabel, exclude, allowCopy, onDone, onClose }: { title: string; text: ReactNode; confirmLabel: string; exclude?: string; allowCopy?: boolean; onDone: (bookId: string, copy: boolean) => void; onClose: () => void }) {
  const books = useApp((s) => s.data.addressBooks);
  const options = writableBooks(books).filter((b) => b.id !== exclude);
  const [bookId, setBookId] = useState(options[0]?.id ?? '');
  const [copy, setCopy] = useState(false);
  const submit = () => {
    if (!bookId) return;
    onClose();
    onDone(bookId, copy);
  };
  return (
    <Modal
      title={title}
      icon={<BookUser size={17} />}
      width={440}
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!bookId} onClick={submit}>
            {allowCopy && copy ? 'Copy' : confirmLabel}
          </Button>
        </>
      }
    >
      <p className="dialog-message">{text}</p>
      {options.length ? (
        <div className="choice-list">
          {options.map((b) => (
            <label key={b.id} className="choice">
              <input type="radio" name="target-book" checked={b.id === bookId} onChange={() => setBookId(b.id)} />
              <div>
                <div className="choice-title">
                  <span className="ct-dot" style={{ background: b.color }} /> {b.name}
                </div>
                <div className="choice-text">{b.kind === 'carddav' ? 'Synchronised with the server' : 'On this computer'}</div>
              </div>
            </label>
          ))}
        </div>
      ) : (
        <Notice tone="warn">There is no other address book that can be changed.</Notice>
      )}
      {allowCopy && options.length > 0 && (
        <Checkbox checked={copy} onChange={setCopy}>
          Keep the original where it is (copy instead of move)
        </Checkbox>
      )}
    </Modal>
  );
}

export function chooseBook(options: { title: string; text: ReactNode; confirmLabel: string; exclude?: string; allowCopy?: boolean }): Promise<{ bookId: string; copy: boolean } | null> {
  return new Promise((resolve) => {
    let done = false;
    app().openModal((close) => (
      <BookChoice
        {...options}
        onDone={(bookId, copy) => {
          done = true;
          resolve({ bookId, copy });
        }}
        onClose={() => {
          close();
          window.setTimeout(() => !done && resolve(null), 0);
        }}
      />
    ));
  });
}

/* ------------------------------------------------------------------ */
/* Groups                                                               */
/* ------------------------------------------------------------------ */

function GroupDialog({ count, groups, onDone, onClose }: { count: number; groups: string[]; onDone: (groups: string[]) => void; onClose: () => void }) {
  const [value, setValue] = useState<string[]>([]);
  return (
    <Modal
      title="Add to groups"
      icon={<Tag size={17} />}
      width={460}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            disabled={!value.length}
            onClick={() => {
              onClose();
              onDone(value);
            }}
          >
            Add
          </Button>
        </>
      }
    >
      <p className="dialog-message">
        {count === 1 ? 'The contact is' : `The ${count} contacts are`} added to the groups you choose. Groups are stored with the contacts, so Nextcloud shows them too.
      </p>
      <GroupChips value={value} onChange={setValue} suggestions={groups} />
    </Modal>
  );
}

export function chooseGroups(count: number, groups: string[]): Promise<string[] | null> {
  return new Promise((resolve) => {
    let done = false;
    app().openModal((close) => (
      <GroupDialog
        count={count}
        groups={groups}
        onDone={(value) => {
          done = true;
          resolve(value);
        }}
        onClose={() => {
          close();
          window.setTimeout(() => !done && resolve(null), 0);
        }}
      />
    ));
  });
}

/** Saves the same change for many contacts; read-only address books are left alone and counted. */
export async function saveMany(contacts: Contact[], change: (contact: Contact) => Partial<ContactInput> | null, title: string): Promise<{ changed: number; skipped: number }> {
  const books = app().data.addressBooks;
  let changed = 0;
  let skipped = 0;
  await runOperation(title, async () => {
    for (const contact of contacts) {
      if (books.find((b) => b.id === contact.bookId)?.readOnly) {
        skipped++;
        continue;
      }
      const patch = change(contact);
      if (!patch) continue;
      try {
        await rpc('contacts.save', toInput(contact, patch));
        changed++;
      } catch {
        skipped++;
      }
    }
  });
  return { changed, skipped };
}

/* ------------------------------------------------------------------ */
/* Duplicates                                                           */
/* ------------------------------------------------------------------ */

function DuplicateCard({ contact, main, onMain }: { contact: Contact; main: boolean; onMain: () => void }) {
  const book = useApp((s) => s.data.addressBooks.find((b) => b.id === contact.bookId));
  return (
    <label className={cx('ct-dup-card', main && 'is-main')}>
      <div className="ct-dup-head">
        <ContactAvatar contact={contact} size={34} />
        <div className="ct-dup-name">
          <div className="cell-ellipsis">{displayName(contact)}</div>
          <div className="ct-dup-book">
            <span className="ct-dot" style={{ background: book?.color }} />
            {book?.name ?? 'Unknown address book'}
          </div>
        </div>
      </div>
      <div className="ct-dup-lines">
        {contact.emails.map((e) => (
          <div key={`e${e.value}`} className="cell-ellipsis">
            {e.value}
          </div>
        ))}
        {contact.phones.map((p) => (
          <div key={`p${p.value}`} className="cell-ellipsis">
            {p.value}
          </div>
        ))}
        {(contact.organization || contact.title) && <div className="cell-ellipsis">{[contact.title, contact.organization].filter(Boolean).join(', ')}</div>}
        {!contact.emails.length && !contact.phones.length && !contact.organization && <div className="text-muted">No further details</div>}
      </div>
      <div className="ct-dup-main">
        <input type="radio" checked={main} onChange={onMain} />
        {main ? 'Kept – the others are merged into it' : 'Keep this one'}
      </div>
    </label>
  );
}

function DuplicatesDialog({ groups, contacts, onClose }: { groups: string[][]; contacts: Map<string, Contact>; onClose: () => void }) {
  const [open, setOpen] = useState(() => groups.map((ids) => ids.filter((id) => contacts.has(id))).filter((ids) => ids.length > 1));
  const [mains, setMains] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [merged, setMerged] = useState(0);

  const keyOf = (ids: string[]) => ids.join('|');
  const ordered = (ids: string[]) => {
    const main = mains[keyOf(ids)] ?? defaultMain(ids);
    return [main, ...ids.filter((id) => id !== main)];
  };
  // The most complete card is the best starting point.
  const defaultMain = (ids: string[]) => {
    const weight = (c: Contact) => c.emails.length + c.phones.length + c.addresses.length + (c.hasPhoto ? 2 : 0) + (c.notes ? 1 : 0) + (c.organization ? 1 : 0) + c.usageCount / 100;
    return [...ids].sort((a, b) => weight(contacts.get(b)!) - weight(contacts.get(a)!))[0];
  };

  const merge = async (ids: string[]): Promise<boolean> => {
    setBusy(keyOf(ids));
    setError('');
    try {
      await rpc('contacts.merge', ordered(ids));
      setOpen((list) => list.filter((g) => keyOf(g) !== keyOf(ids)));
      setMerged((n) => n + 1);
      return true;
    } catch (err) {
      setError(errorText(err));
      return false;
    } finally {
      setBusy('');
    }
  };

  const mergeAll = async () => {
    for (const ids of [...open]) if (!(await merge(ids))) break;
  };

  return (
    <Modal
      title="Duplicate contacts"
      icon={<Merge size={17} />}
      width={760}
      onClose={onClose}
      footer={
        <>
          {error && <span className="footer-error">{error}</span>}
          {open.length > 1 && (
            <Button className="footer-left" disabled={!!busy} onClick={() => void mergeAll()}>
              Merge all {open.length} groups
            </Button>
          )}
          <Button variant={open.length ? 'default' : 'primary'} onClick={onClose}>
            {open.length ? 'Close' : 'Done'}
          </Button>
        </>
      }
    >
      {!open.length ? (
        <div className="empty ct-dup-empty">
          <div className="empty-icon">
            <Check size={28} />
          </div>
          <div className="empty-title">{merged ? `${plural(merged, 'group')} merged` : 'No duplicates found'}</div>
          <div className="empty-text">{merged ? 'Nothing that was filled in got lost: e-mail addresses, phone numbers, addresses, groups and notes of all cards were combined.' : 'No two contacts share an e-mail address or a name.'}</div>
        </div>
      ) : (
        <>
          <p className="dialog-message">
            These contacts share an e-mail address or have the same name. Merging keeps one card and adds everything the others know – nothing that is filled in gets lost. The other cards are then deleted.
          </p>
          {open.map((ids) => {
            const main = mains[keyOf(ids)] ?? defaultMain(ids);
            return (
              <div key={keyOf(ids)} className="ct-dup-group">
                <div className="ct-dup-cards">
                  {ids.map((id) => (
                    <DuplicateCard key={id} contact={contacts.get(id)!} main={id === main} onMain={() => setMains((m) => ({ ...m, [keyOf(ids)]: id }))} />
                  ))}
                </div>
                <div className="ct-dup-actions">
                  <Button size="sm" disabled={!!busy} onClick={() => setOpen((list) => list.filter((g) => keyOf(g) !== keyOf(ids)))}>
                    Not the same person
                  </Button>
                  <Button size="sm" variant="primary" icon={<Merge size={14} />} loading={busy === keyOf(ids)} disabled={!!busy && busy !== keyOf(ids)} onClick={() => void merge(ids)}>
                    Merge
                  </Button>
                </div>
              </div>
            );
          })}
        </>
      )}
    </Modal>
  );
}

export async function openDuplicates(bookId: string | null): Promise<void> {
  try {
    const [groups, all] = await Promise.all([rpc('contacts.duplicates', bookId), rpc('contacts.list', null, '')]);
    const contacts = new Map(all.map((c) => [c.id, c]));
    app().openModal((close) => <DuplicatesDialog groups={groups} contacts={contacts} onClose={close} />);
  } catch (err) {
    reportError(err);
  }
}

/** A small "working" line for places that wait for the engine. */
export function Loading({ text }: { text: string }) {
  return (
    <div className="ct-loading">
      <Spinner size={14} /> {text}
    </div>
  );
}
