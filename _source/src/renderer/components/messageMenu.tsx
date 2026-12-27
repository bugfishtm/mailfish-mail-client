/*
 * Mailfish – the context menu of a message, shared by the list and the reading pane.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import {
  Archive,
  Ban,
  Bug,
  Copy,
  FileCode2,
  Filter,
  FolderInput,
  Forward,
  HelpCircle,
  Mail,
  MailOpen,
  MailWarning,
  PanelsTopLeft,
  PenLine,
  Printer,
  Reply,
  ReplyAll,
  ShieldCheck,
  Star,
  StarOff,
  Tag,
  Trash2,
  UserPlus,
  UserRound,
  Wand2,
} from 'lucide-react';
import type { MessageRef } from '../../shared/types';
import { rpc } from '../api';
import { archiveMessages, compose, deleteMessages, emitCommand, junkMessages, moveWithPicker, replyTo, setFlagged, setRead, toggleTag, type Targets } from '../actions';
import { reportError } from '../dialogs';
import { app, type MenuItem } from '../store';
import { openContactEditor, showContact } from './ContactsPage';
import { openAnalysis } from './DeveloperPage';
import { openFilterTrace, openRuleEditor } from './FiltersPage';

export interface MenuSubject {
  ref: MessageRef;
  subject: string;
  /** Address and name of the sender. */
  address: string;
  name: string;
  draft: boolean;
  keywords: string[];
  listId?: string;
  /** The contact this sender already is, when the caller knows it. */
  contactId?: string | null;
  /** "reader:pane" or "reader:<tabId>" when the menu belongs to an open message. */
  reader?: string;
}

/** The contact that has this address, or null. */
export async function contactIdOf(address: string): Promise<string | null> {
  const key = address.trim().toLowerCase();
  if (!key) return null;
  try {
    return (await rpc('contacts.lookup', [key]))[key]?.id ?? null;
  } catch {
    return null;
  }
}

/** Everything that can be done with the chosen messages. `one` is the message the single-message entries act on. */
export function messageMenu(t: Targets, one: MenuSubject | null): (MenuItem | false | null | undefined)[] {
  const state = app();
  const keys = state.settings.keybindings;
  const many = t.refs.length > 1 && t.rows.length > 1;
  const single = !many && one;
  const tags = state.data.tags;
  const hasTag = (keyword: string) => (t.rows.length ? t.rows.every((r) => r.keywords.includes(keyword)) : (one?.keywords.includes(keyword) ?? false));
  return [
    single && one.draft && { label: 'Continue writing', icon: <PenLine size={14} />, onClick: () => void compose('edit', one.ref) },
    single && !one.draft && { label: 'Reply', icon: <Reply size={14} />, shortcut: keys['mail.reply'], onClick: () => replyTo('reply', one.ref) },
    single && !one.draft && { label: 'Reply to all', icon: <ReplyAll size={14} />, shortcut: keys['mail.replyAll'], onClick: () => replyTo('replyAll', one.ref) },
    single && !one.draft && { label: 'Forward', icon: <Forward size={14} />, shortcut: keys['mail.forward'], onClick: () => replyTo('forward', one.ref) },
    single && !one.draft && { label: 'Forward as attachment', onClick: () => void compose('forwardAttachment', one.ref) },
    single && !one.draft && { label: 'Use as a new message', icon: <Copy size={14} />, onClick: () => void compose('editAsNew', one.ref) },
    { separator: true },
    { label: t.seen ? 'Mark as unread' : 'Mark as read', icon: t.seen ? <Mail size={14} /> : <MailOpen size={14} />, shortcut: keys['mail.toggleRead'], onClick: () => setRead(t, !t.seen) },
    { label: t.flagged ? 'Remove flag' : 'Flag', icon: t.flagged ? <StarOff size={14} /> : <Star size={14} />, shortcut: keys['mail.toggleFlag'], onClick: () => setFlagged(t, !t.flagged) },
    ...tags.map((tag) => ({ label: `Tag: ${tag.name}`, icon: <Tag size={14} style={{ color: tag.color }} />, checked: hasTag(tag.keyword), onClick: () => toggleTag(t, tag.keyword) })),
    { separator: true },
    { label: 'Archive', icon: <Archive size={14} />, shortcut: keys['mail.archive'], onClick: () => void archiveMessages(t) },
    { label: 'Move to folder…', icon: <FolderInput size={14} />, shortcut: keys['mail.move'], onClick: () => void moveWithPicker(t) },
    { label: 'Copy to folder…', onClick: () => void moveWithPicker(t, true) },
    !one?.draft && { label: 'Move and make a rule…', icon: <Wand2 size={14} />, onClick: () => void moveWithPicker(t, false, true) },
    t.junk
      ? { label: 'Not junk', icon: <ShieldCheck size={14} />, shortcut: keys['mail.junk'], onClick: () => void junkMessages(t, false) }
      : { label: 'Mark as junk', icon: <MailWarning size={14} />, shortcut: keys['mail.junk'], onClick: () => void junkMessages(t, true) },
    { label: 'Delete', icon: <Trash2 size={14} />, danger: true, shortcut: keys['mail.delete'], onClick: () => void deleteMessages(t) },
    { separator: true },
    single && { label: 'Open in a new tab', icon: <PanelsTopLeft size={14} />, onClick: () => (one.draft ? void compose('edit', one.ref) : state.openMessageTab(one.ref, one.subject)) },
    single && !!one.reader && { label: 'Print…', icon: <Printer size={14} />, shortcut: keys['mail.print'], onClick: () => emitCommand(one.reader!, 'print') },
    single && { label: 'Save as file (.eml)…', onClick: () => void rpc('mail.saveSource', one.ref).catch(reportError) },
    { separator: true },
    single &&
      !!one.address &&
      (one.contactId
        ? { label: `Show ${one.name || one.address} in the contacts`, icon: <UserRound size={14} />, onClick: () => showContact(one.contactId!) }
        : { label: `Add ${one.name || one.address} to the contacts…`, icon: <UserPlus size={14} />, onClick: () => openContactEditor({ name: one.name, email: one.address }) }),
    single && !!one.address && { label: 'Create a filter from this message…', icon: <Filter size={14} />, onClick: () => openRuleEditor({ from: { sender: one.address, subject: one.subject, listId: one.listId } }) },
    single &&
      !!one.address && {
        label: `Block ${one.address}`,
        icon: <Ban size={14} />,
        onClick: () =>
          void rpc('lists.addEntry', 'block', one.address)
            .then(() => app().toast('success', `${one.address} is on the block list. New mail from this address is treated as junk.`))
            .catch(reportError),
      },
    single && { label: 'Why was this message filtered?', icon: <HelpCircle size={14} />, onClick: () => openFilterTrace(one.ref) },
    single && !!one.reader && { label: 'Show the source', icon: <FileCode2 size={14} />, shortcut: keys['mail.source'], onClick: () => emitCommand(one.reader!, 'source') },
    single && state.settings.general.advancedMode && { label: 'Analyse (headers, route, structure)', icon: <Bug size={14} />, onClick: () => openAnalysis(one.ref) },
  ];
}
