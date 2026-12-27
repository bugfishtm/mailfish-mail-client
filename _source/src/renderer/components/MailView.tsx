/*
 * Mailfish – the mail view: search, message list and reading pane.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import {
  Archive,
  ArrowDownUp,
  BookmarkPlus,
  CircleAlert,
  CloudDownload,
  FolderInput,
  Forward,
  Import,
  Inbox,
  MailOpen,
  MailWarning,
  Paperclip,
  Plus,
  RefreshCw,
  Reply,
  Search,
  ShieldCheck,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react';
import { needsServer, parseQuery } from '../../shared/query';
import type { MessageRow, SearchScope, SortKey } from '../../shared/types';
import { rpc } from '../api';
import { archiveMessages, compose, deleteMessages, junkMessages, moveWithPicker, onCommand, setFlagged, setRead, syncView, targets, targetsOfRows } from '../actions';
import { askText, reportError } from '../dialogs';
import { app, mail, useApp, useMail, viewTitle } from '../store';
import { clamp, cx, dateGroup, formatBytes, messageDate, plural } from '../util';
import { openAccountEditor } from './AccountEditor';
import { openThunderbirdImport } from './ThunderbirdImport';
import { contactIdOf, messageMenu } from './messageMenu';
import { ReadingPane } from './Reader';
import { DRAG_TYPE } from './Sidebar';
import { Avatar, Button, EmptyState, IconButton, Segmented, Spinner, showMenu, showMenuAt } from './ui';

/* ------------------------------------------------------------------ */
/* Search field                                                         */
/* ------------------------------------------------------------------ */

const CHIPS: { token: string; label: string }[] = [
  { token: 'is:unread', label: 'Unread' },
  { token: 'is:flagged', label: 'Flagged' },
  { token: 'has:attachment', label: 'Attachments' },
  { token: 'newer:7d', label: 'Last 7 days' },
  { token: 'is:known', label: 'From contacts' },
];

function hasToken(query: string, token: string): boolean {
  return query.toLowerCase().split(/\s+/).includes(token);
}

function toggleToken(query: string, token: string): string {
  const parts = query.split(/\s+/).filter(Boolean);
  const without = parts.filter((p) => p.toLowerCase() !== token);
  return (without.length === parts.length ? [...parts, token] : without).join(' ');
}

const SEARCH_HELP = [
  ['invoice', 'words are looked for in subject, sender, recipients and text'],
  ['"annual report"', 'a phrase'],
  ['from:anna to:bob cc:carol', 'who sent it, who got it'],
  ['subject:offer body:deadline', 'where to look'],
  ['has:attachment', 'with attachments'],
  ['is:unread is:flagged is:answered is:known', 'state of the message, sender in the contacts'],
  ['tag:work list:announce', 'tags and mailing lists'],
  ['after:2026-01-01 before:2026-02-01 newer:7d older:6m', 'when'],
  ['larger:5M smaller:200K', 'size'],
  ['-from:newsletter', 'a minus excludes'],
  ['from:anna OR from:bob', 'alternatives'],
];

function SearchBar() {
  const query = useMail((s) => s.query);
  const scope = useMail((s) => s.scope);
  const view = useMail((s) => s.view);
  const errors = useMail((s) => s.queryErrors);
  const server = useMail((s) => s.server);
  const total = useMail((s) => s.total);
  const loading = useMail((s) => s.loading);
  const [text, setText] = useState(query);
  const [help, setHelp] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => setText(query), [query]);
  useEffect(
    () =>
      onCommand('list', (command) => {
        if (command === 'search') {
          input.current?.focus();
          input.current?.select();
        }
      }),
    [],
  );

  const apply = (value: string, now = false) => {
    setText(value);
    window.clearTimeout(timer.current);
    if (now) mail().setQuery(value.trim());
    else timer.current = window.setTimeout(() => mail().setQuery(value.trim()), 240);
  };

  const active = query.trim().length > 0;
  const remote = useMemo(() => active && needsServer(parseQuery(query)), [active, query]);

  return (
    <div className="list-search">
      <div className="search-line">
        <div className={cx('input-wrap search-input', help && 'has-help')}>
          <span className="input-leading">{loading && active ? <Spinner size={14} /> : <Search size={15} />}</span>
          <input
            ref={input}
            className="input"
            type="text"
            spellCheck={false}
            autoComplete="off"
            placeholder="Search mail – for example  from:anna has:attachment"
            value={text}
            onChange={(e) => apply(e.target.value)}
            onFocus={() => setHelp(true)}
            onBlur={() => window.setTimeout(() => setHelp(false), 150)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') apply(text, true);
              else if (event.key === 'Escape') {
                if (text) apply('', true);
                else (document.querySelector('.message-list') as HTMLElement | null)?.focus();
              } else if (event.key === 'ArrowDown') {
                event.preventDefault();
                (document.querySelector('.message-list') as HTMLElement | null)?.focus();
              }
            }}
          />
          {text && (
            <button type="button" className="input-clear" aria-label="Clear the search" onMouseDown={(e) => e.preventDefault()} onClick={() => apply('', true)}>
              <X size={14} />
            </button>
          )}
        </div>
        {active && (
          <IconButton
            icon={<BookmarkPlus size={15} />}
            label="Save this search in the folder list"
            onClick={async () => {
              const name = await askText({ title: 'Save search', label: 'Name', initial: query.slice(0, 40), confirmLabel: 'Save', hint: <span className="mono">{query}</span> });
              if (name) await rpc('searches.save', { name: name.trim(), query, scope }).catch(reportError);
            }}
          />
        )}
      </div>
      {help && !text && (
        <div className="search-help" onMouseDown={(e) => e.preventDefault()}>
          {SEARCH_HELP.map(([example, meaning]) => (
            <button key={example} type="button" className="search-help-row" onClick={() => apply(example.split(' ')[0])}>
              <span className="mono">{example}</span>
              <span>{meaning}</span>
            </button>
          ))}
        </div>
      )}
      <div className="search-chips">
        {CHIPS.map((chip) => (
          <button key={chip.token} type="button" className={cx('chip', hasToken(text, chip.token) && 'is-active')} onClick={() => apply(toggleToken(text, chip.token), true)}>
            {chip.label}
          </button>
        ))}
      </div>
      {active && (
        <div className="search-scope">
          <Segmented<SearchScope>
            size="sm"
            value={scope}
            onChange={(value) => mail().setQuery(query, value)}
            options={[
              { value: 'folder', label: view.kind === 'folder' ? 'This folder' : 'This view' },
              { value: 'account', label: 'Whole account', title: 'Every folder of the account' },
              { value: 'all', label: 'Everywhere', title: 'Every folder of every account' },
            ]}
          />
          <span className="search-result">
            {server.state === 'running' ? (
              <>
                <Spinner size={12} /> asking the server…
              </>
            ) : (
              <>
                {plural(total, 'result')}
                {server.state === 'done' && !server.error && ' · server asked'}
              </>
            )}
          </span>
          {server.state !== 'running' && (
            <button type="button" className={cx('link-button', remote && server.state === 'idle' && 'is-strong')} title="Mailfish searches its encrypted local copies. The server can also search text that was never downloaded." onClick={() => void mail().searchServer()}>
              <CloudDownload size={13} /> {server.state === 'done' ? 'Ask the server again' : 'Also search on the server'}
            </button>
          )}
        </div>
      )}
      {(errors.length > 0 || server.error) && (
        <div className="search-error">
          <CircleAlert size={13} /> {server.error || `Not understood: ${errors.join(', ')}`}
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* List                                                                 */
/* ------------------------------------------------------------------ */

type Item = { kind: 'header'; label: string; top: number; height: number } | { kind: 'row'; row: MessageRow; index: number; top: number; height: number };

function Tags({ keywords }: { keywords: string[] }) {
  const tags = useApp((s) => s.data.tags);
  const shown = tags.filter((t) => keywords.includes(t.keyword));
  if (!shown.length) return null;
  return (
    <span className="msg-tags">
      {shown.map((tag) => (
        <span key={tag.keyword} className="msg-tag" style={{ background: tag.color }} title={tag.name}>
          {tag.name}
        </span>
      ))}
    </span>
  );
}

function openRow(row: MessageRow): void {
  if (row.draft) void compose('edit', row.ref);
  else app().openMessageTab(row.ref, row.subject);
}

function rowMenu(event: ReactMouseEvent, row: MessageRow): void {
  event.preventDefault();
  event.stopPropagation();
  const m = mail();
  if (!m.selected.includes(row.id)) m.select([row.id], row.id);
  const t = targets();
  const at = { clientX: event.clientX, clientY: event.clientY };
  const address = row.role === 'sent' || row.role === 'drafts' ? '' : row.whoAddress;
  const open = (contactId: string | null) => showMenu(at, messageMenu(t, { ref: row.ref, subject: row.subject, address, name: row.who, draft: row.draft, keywords: row.keywords, contactId }));
  // Whether the sender already is a contact decides what the menu offers; the answer comes from the address books.
  void contactIdOf(address).then(open);
}

function Row({ row, wide, selected, open, top, height, onClick }: { row: MessageRow; wide: boolean; selected: boolean; open: boolean; top: number; height: number; onClick: (event: ReactMouseEvent, row: MessageRow) => void }) {
  const layout = useApp((s) => s.settings.layout);
  const relative = useApp((s) => s.settings.reading.relativeDates);
  const technical = useApp((s) => s.settings.general.advancedMode && s.settings.layout.technicalColumns);
  const unread = row.threadSize > 1 ? row.threadUnread > 0 : !row.seen;
  const date = messageDate(row.date, relative);
  const star = (
    <button
      type="button"
      className={cx('msg-star', row.flagged && 'is-on')}
      aria-label={row.flagged ? 'Remove flag' : 'Flag'}
      tabIndex={-1}
      onClick={(event) => {
        event.stopPropagation();
        setFlagged(targetsOfRows([row]), !row.flagged);
      }}
      onDoubleClick={(event) => event.stopPropagation()}
    >
      <Star size={14} fill={row.flagged ? 'currentColor' : 'none'} />
    </button>
  );
  const marks = (
    <>
      {row.threadSize > 1 && <span className="msg-count" title={`${row.threadSize} messages in this conversation`}>{row.threadSize}</span>}
      {row.answered && <Reply size={12} className="msg-mark" aria-label="Answered" />}
      {row.forwarded && <Forward size={12} className="msg-mark" aria-label="Forwarded" />}
      {row.attachments > 0 && <Paperclip size={12} className="msg-mark" aria-label="Has attachments" />}
      {row.junk && row.role !== 'junk' && <MailWarning size={12} className="msg-mark text-warn" aria-label="Junk" />}
      {row.priority > 0 && row.priority < 3 && <span className="msg-priority" title="High priority">!</span>}
    </>
  );
  const tech = technical && (
    <span className="msg-tech mono">
      {row.spamScore !== undefined && <span title="Spam points given by the filters">{row.spamScore > 0 ? `+${row.spamScore}` : row.spamScore}</span>}
      <span>{formatBytes(row.size, 0)}</span>
      <span title="UID on the server">#{row.ref.uid}</span>
    </span>
  );
  return (
    <div
      className={cx('msg-row', wide ? 'is-wide' : 'is-stacked', unread && 'is-unread', selected && 'is-selected', open && 'is-open')}
      style={{ top, height }}
      role="option"
      aria-selected={selected}
      data-id={row.id}
      draggable
      onClick={(event) => onClick(event, row)}
      onDoubleClick={() => openRow(row)}
      onContextMenu={(event) => rowMenu(event, row)}
      onDragStart={(event) => {
        const m = mail();
        const ids = m.selected.includes(row.id) ? m.selected : [row.id];
        event.dataTransfer.setData(DRAG_TYPE, JSON.stringify(ids));
        event.dataTransfer.effectAllowed = 'copyMove';
        const ghost = document.createElement('div');
        ghost.className = 'drag-ghost';
        ghost.textContent = ids.length === 1 ? row.subject || '(no subject)' : `${ids.length} conversations`;
        document.body.appendChild(ghost);
        event.dataTransfer.setDragImage(ghost, 12, 12);
        window.setTimeout(() => ghost.remove(), 0);
      }}
    >
      <span className="msg-unread-dot" />
      {wide ? (
        <>
          {star}
          <span className="msg-who">{row.who || '(unknown)'}</span>
          <span className="msg-line">
            <span className="msg-subject">{row.subject || '(no subject)'}</span>
            <Tags keywords={row.keywords} />
            {layout.previewLines > 0 && <span className="msg-preview">{row.preview}</span>}
          </span>
          <span className="msg-marks">{marks}</span>
          {tech}
          <span className="msg-date">{date}</span>
        </>
      ) : (
        <>
          {layout.avatars && <Avatar name={row.who} address={row.whoAddress} size={32} />}
          <div className="msg-body">
            <div className="msg-top">
              <span className="msg-who">{row.who || '(unknown)'}</span>
              <span className="msg-marks">{marks}</span>
              <span className="msg-date">{date}</span>
            </div>
            <div className="msg-mid">
              <span className="msg-subject">{row.subject || '(no subject)'}</span>
              <Tags keywords={row.keywords} />
              {tech}
              {star}
            </div>
            {layout.previewLines > 0 && (
              <div className="msg-preview" style={{ WebkitLineClamp: layout.previewLines }}>
                {row.preview}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function sortMenu(button: HTMLElement): void {
  const layout = app().settings.layout;
  const update = app().updateSettings;
  const sort = (key: SortKey, label: string) => ({ label: `Sort by ${label}`, checked: layout.sort === key, onClick: () => update({ layout: { sort: key } }) });
  showMenuAt(button, [
    sort('date', 'date'),
    sort('from', 'sender'),
    sort('subject', 'subject'),
    sort('size', 'size'),
    { separator: true },
    { label: layout.sortAscending ? 'Oldest / A first' : 'Newest / Z first', icon: <ArrowDownUp size={14} />, onClick: () => update({ layout: { sortAscending: !layout.sortAscending } }) },
    { separator: true },
    { label: 'Group conversations', checked: layout.conversations, onClick: () => update({ layout: { conversations: !layout.conversations } }) },
    { label: 'Group by date', checked: layout.groupByDate, onClick: () => update({ layout: { groupByDate: !layout.groupByDate } }) },
    { label: 'Show pictures of senders', checked: layout.avatars, onClick: () => update({ layout: { avatars: !layout.avatars } }) },
    { separator: true },
    { label: 'No preview text', checked: layout.previewLines === 0, onClick: () => update({ layout: { previewLines: 0 } }) },
    { label: 'One line of preview', checked: layout.previewLines === 1, onClick: () => update({ layout: { previewLines: 1 } }) },
    { label: 'Two lines of preview', checked: layout.previewLines === 2, onClick: () => update({ layout: { previewLines: 2 } }) },
    { separator: true },
    { label: 'Reading pane on the right', checked: layout.readingPane === 'right', onClick: () => update({ layout: { readingPane: 'right' } }) },
    { label: 'Reading pane below', checked: layout.readingPane === 'bottom', onClick: () => update({ layout: { readingPane: 'bottom' } }) },
    { label: 'No reading pane', checked: layout.readingPane === 'off', onClick: () => update({ layout: { readingPane: 'off' } }) },
  ]);
}

function BulkBar() {
  const count = useMail((s) => s.selected.length);
  if (count < 2) return null;
  const t = targets();
  return (
    <div className="bulk-bar">
      <span className="bulk-count">{count} selected</span>
      <IconButton size="sm" icon={<MailOpen size={15} />} label={t.seen ? 'Mark as unread' : 'Mark as read'} onClick={() => setRead(targets(), !t.seen)} />
      <IconButton size="sm" icon={<Star size={15} />} label={t.flagged ? 'Remove flag' : 'Flag'} onClick={() => setFlagged(targets(), !t.flagged)} />
      <IconButton size="sm" icon={<Archive size={15} />} label="Archive" onClick={() => void archiveMessages(targets())} />
      <IconButton size="sm" icon={<FolderInput size={15} />} label="Move to folder…" onClick={() => void moveWithPicker(targets())} />
      <IconButton size="sm" icon={t.junk ? <ShieldCheck size={15} /> : <MailWarning size={15} />} label={t.junk ? 'Not junk' : 'Mark as junk'} onClick={() => void junkMessages(targets(), !t.junk)} />
      <IconButton size="sm" danger icon={<Trash2 size={15} />} label="Delete" onClick={() => void deleteMessages(targets())} />
      <span className="toolbar-spacer" />
      <IconButton size="sm" icon={<X size={15} />} label="Clear the selection" onClick={() => mail().select([], null)} />
    </div>
  );
}

function MessageList() {
  const rows = useMail((s) => s.rows);
  const total = useMail((s) => s.total);
  const unreadCount = useMail((s) => s.unread);
  const loaded = useMail((s) => s.loaded);
  const loading = useMail((s) => s.loading);
  const error = useMail((s) => s.error);
  const selected = useMail((s) => s.selected);
  const openId = useMail((s) => s.openId);
  const view = useMail((s) => s.view);
  const query = useMail((s) => s.query);
  const layout = useApp((s) => s.settings.layout);
  const density = useApp((s) => s.settings.appearance.density);
  const hasAccounts = useApp((s) => s.data.accounts.length > 0);
  useApp((s) => s.folders); // the title follows renamed folders
  const scroller = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [size, setSize] = useState({ width: 400, height: 600 });
  const wide = size.width >= 780;

  useLayoutEffect(() => {
    const node = scroller.current;
    if (!node) return undefined;
    const observer = new ResizeObserver(() => setSize({ width: node.clientWidth, height: node.clientHeight }));
    observer.observe(node);
    setSize({ width: node.clientWidth, height: node.clientHeight });
    return () => observer.disconnect();
  }, []);

  const rowHeight = wide ? (density === 'compact' ? 28 : 36) : density === 'compact' ? 44 + layout.previewLines * 16 : 54 + layout.previewLines * 18;
  const headerHeight = 28;

  const { items, height } = useMemo(() => {
    const list: Item[] = [];
    let top = 0;
    let last = '';
    const grouped = layout.groupByDate && layout.sort === 'date';
    rows.forEach((row, index) => {
      if (grouped) {
        const label = dateGroup(row.date);
        if (label !== last) {
          last = label;
          list.push({ kind: 'header', label, top, height: headerHeight });
          top += headerHeight;
        }
      }
      list.push({ kind: 'row', row, index, top, height: rowHeight });
      top += rowHeight;
    });
    return { items: list, height: top };
  }, [rows, layout.groupByDate, layout.sort, rowHeight]);

  // Back to the top when another folder or search is shown.
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
    setScrollTop(0);
  }, [view, query]);

  const reveal = (id: string) => {
    const node = scroller.current;
    const item = items.find((i) => i.kind === 'row' && i.row.id === id);
    if (!node || !item) return;
    if (item.top < node.scrollTop + (layout.groupByDate ? headerHeight : 0)) node.scrollTop = Math.max(0, item.top - headerHeight);
    else if (item.top + item.height > node.scrollTop + node.clientHeight) node.scrollTop = item.top + item.height - node.clientHeight;
  };
  const latestReveal = useRef(reveal);
  latestReveal.current = reveal;
  useEffect(() => onCommand('list', (command, arg) => command === 'reveal' && typeof arg === 'string' && latestReveal.current(arg)), []);

  const visible = useMemo(() => {
    const from = scrollTop - 600;
    const to = scrollTop + size.height + 600;
    let lo = 0;
    let hi = items.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (items[mid].top + items[mid].height < from) lo = mid + 1;
      else hi = mid;
    }
    const out: Item[] = [];
    for (let i = lo; i < items.length && items[i].top < to; i++) out.push(items[i]);
    return out;
  }, [items, scrollTop, size.height]);

  useEffect(() => {
    if (height > 0 && scrollTop + size.height > height - 1600) mail().loadMore();
  }, [scrollTop, size.height, height]);

  const selectedSet = useMemo(() => new Set(selected), [selected]);

  const onRowClick = (event: ReactMouseEvent, row: MessageRow) => {
    const m = mail();
    scroller.current?.focus();
    if (event.ctrlKey || event.metaKey) {
      const next = m.selected.includes(row.id) ? m.selected.filter((id) => id !== row.id) : [...m.selected, row.id];
      m.select(next, row.id);
      return;
    }
    if (event.shiftKey && m.anchor) {
      const a = m.rows.findIndex((r) => r.id === m.anchor);
      const b = m.rows.findIndex((r) => r.id === row.id);
      if (a >= 0 && b >= 0) {
        m.select(m.rows.slice(Math.min(a, b), Math.max(a, b) + 1).map((r) => r.id));
        return;
      }
    }
    m.select([row.id], row.id);
    if (app().settings.layout.readingPane !== 'off') m.open(row.id);
  };

  const onKeyDown = (event: ReactKeyboardEvent) => {
    const m = mail();
    if (!m.rows.length) return;
    const current = m.openId && m.selected.includes(m.openId) ? m.openId : (m.selected[m.selected.length - 1] ?? null);
    const index = current ? m.rows.findIndex((r) => r.id === current) : -1;
    const page = Math.max(1, Math.floor(size.height / rowHeight) - 1);
    let next = index;
    if (event.key === 'ArrowDown') next = index + 1;
    else if (event.key === 'ArrowUp') next = index < 0 ? 0 : index - 1;
    else if (event.key === 'PageDown') next = index + page;
    else if (event.key === 'PageUp') next = index - page;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = m.rows.length - 1;
    else if (event.key === 'Enter' && index >= 0) {
      event.preventDefault();
      openRow(m.rows[index]);
      return;
    } else if (event.key === 'Escape' && m.selected.length > 1) {
      m.select(current ? [current] : [], current);
      return;
    } else return;
    event.preventDefault();
    next = clamp(next, 0, m.rows.length - 1);
    const row = m.rows[next];
    if (event.shiftKey && m.anchor) {
      const a = m.rows.findIndex((r) => r.id === m.anchor);
      const ids = m.rows.slice(Math.min(a, next), Math.max(a, next) + 1).map((r) => r.id);
      // The row the cursor is on goes last, so that the next key press continues from there.
      m.select([...ids.filter((id) => id !== row.id), row.id]);
    } else {
      m.select([row.id], row.id);
      if (app().settings.layout.readingPane !== 'off') m.open(row.id);
    }
    reveal(row.id);
    if (next > m.rows.length - 30) m.loadMore();
  };

  const title = viewTitle(view);
  return (
    <section className="list-pane">
      <header className="list-header">
        <div className="list-title">
          <h2>{query.trim() ? 'Search' : title}</h2>
          <span className="list-count">
            {loaded ? `${total.toLocaleString()} ${layout.conversations ? (total === 1 ? 'conversation' : 'conversations') : total === 1 ? 'message' : 'messages'}${unreadCount ? ` · ${unreadCount} unread` : ''}` : ''}
          </span>
          <span className="toolbar-spacer" />
          <IconButton size="sm" icon={loading ? <Spinner size={14} /> : <RefreshCw size={15} />} label="Check for new mail (F5)" onClick={() => syncView()} />
          <IconButton size="sm" icon={<ArrowDownUp size={15} />} label="Sorting and layout of the list" onClick={(event) => sortMenu(event.currentTarget)} />
        </div>
        <SearchBar />
        <BulkBar />
      </header>
      <div ref={scroller} className="message-list" tabIndex={0} role="listbox" aria-multiselectable="true" aria-label={title} onKeyDown={onKeyDown} onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}>
        {rows.length > 0 ? (
          <div className="list-spacer" style={{ height }}>
            {visible.map((item) =>
              item.kind === 'header' ? (
                <div key={`h:${item.label}`} className="list-group" style={{ top: item.top, height: item.height }}>
                  {item.label}
                </div>
              ) : (
                <Row key={item.row.id} row={item.row} wide={wide} selected={selectedSet.has(item.row.id)} open={item.row.id === openId} top={item.top} height={item.height} onClick={onRowClick} />
              ),
            )}
          </div>
        ) : !hasAccounts ? (
          <EmptyState icon={<Inbox size={30} />} title="Welcome to Mailfish" action={
              <div className="button-row">
                <Button variant="primary" icon={<Plus size={15} />} onClick={() => openAccountEditor()}>
                  Add a mail account
                </Button>
                <Button icon={<Import size={15} />} onClick={openThunderbirdImport}>
                  Import from Thunderbird
                </Button>
              </div>
            }
          >
            Add your first IMAP account to get started. Mailfish finds the server settings for you, and everything it stores – passwords, messages, attachments, contacts – stays encrypted with your master password.
          </EmptyState>
        ) : error ? (
          <EmptyState icon={<CircleAlert size={28} />} title="The list could not be read">
            {error}
          </EmptyState>
        ) : !loaded ? (
          <div className="list-loading">
            <Spinner size={18} />
          </div>
        ) : query.trim() ? (
          <EmptyState icon={<Search size={28} />} title="Nothing found" action={<Button onClick={() => void mail().searchServer()} icon={<CloudDownload size={15} />}>Search on the server</Button>}>
            No message in the local copies matches. Try fewer words, another scope – or let the server search.
          </EmptyState>
        ) : (
          <EmptyState icon={<Inbox size={28} />} title="Nothing here">
            {view.kind === 'unified' && view.role === 'inbox' ? 'No messages in your inboxes. Enjoy the quiet.' : 'This folder is empty.'}
          </EmptyState>
        )}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* The view                                                             */
/* ------------------------------------------------------------------ */

export function MailView({ active }: { active: boolean }) {
  const pane = useApp((s) => s.settings.layout.readingPane);
  const root = useRef<HTMLDivElement>(null);

  const startResize = (event: ReactMouseEvent) => {
    event.preventDefault();
    const node = root.current;
    if (!node) return;
    const rect = node.getBoundingClientRect();
    const horizontal = pane === 'right';
    let value = horizontal ? app().settings.appearance.listWidth : app().settings.appearance.listHeight;
    const onMove = (e: MouseEvent) => {
      value = horizontal ? clamp(e.clientX - rect.left, 280, Math.max(300, rect.width - 320)) : clamp(e.clientY - rect.top, 160, Math.max(180, rect.height - 180));
      document.documentElement.style.setProperty(horizontal ? '--list-width' : '--list-height', `${value}px`);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      document.body.classList.remove('is-resizing');
      app().updateSettings({ appearance: horizontal ? { listWidth: Math.round(value) } : { listHeight: Math.round(value) } });
    };
    // The message frame would swallow the mouse while dragging across it.
    document.body.classList.add('is-resizing');
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  return (
    <div ref={root} className={cx('mail-view', `pane-${pane}`)}>
      <MessageList />
      {pane !== 'off' && (
        <>
          <div className="pane-splitter" onMouseDown={startResize} />
          <ReadingPane active={active} />
        </>
      )}
    </div>
  );
}
