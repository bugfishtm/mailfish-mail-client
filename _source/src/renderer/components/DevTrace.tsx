/*
 * Mailfish – developer tools: the live protocol log (what Mailfish sent and what the servers answered).
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 *
 * Only the lines in view are in the document, so thousands of lines stay cheap.
 */
import { ArrowDownToLine, ClipboardCopy, Download, Pause, Play, RefreshCw, ScrollText, Search, Trash2, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react';
import type { TraceEntry } from '../../shared/types';
import { rpc } from '../api';
import { syncAll } from '../actions';
import { reportError, showText } from '../dialogs';
import { app, useApp } from '../store';
import { cx } from '../util';
import { Highlight, copyText, timeWithMillis } from './DevParts';
import { clearTrace, loadTrace, useDev } from './DevStore';
import { Button, EmptyState, IconButton, Segmented, Select, TextInput } from './ui';

/** Height of one line in CSS pixels; developer.css uses the same number. */
const LINE = 20;
const OVERSCAN = 12;

type DirFilter = 'all' | 'c' | 's' | 'i';

function formatEntry(entry: TraceEntry): string {
  return `${new Date(entry.time).toISOString()} [${entry.channel}] ${entry.dir === 'c' ? 'C:' : entry.dir === 's' ? 'S:' : '--'} ${entry.text}`;
}

/** First index whose entry has an id of at least `id` (the ids only grow). */
function indexOfId(entries: TraceEntry[], id: number): number {
  let low = 0;
  let high = entries.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (entries[mid].id < id) low = mid + 1;
    else high = mid;
  }
  return low;
}

export function TraceTab() {
  const live = useDev((s) => s.trace);
  const ready = useDev((s) => s.traceReady);
  const accounts = useApp((s) => s.data.accounts);

  const [frozen, setFrozen] = useState<TraceEntry[] | null>(null);
  const [accountId, setAccountId] = useState('');
  const [channel, setChannel] = useState('');
  const [dir, setDir] = useState<DirFilter>('all');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<Set<number>>(() => new Set());
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(400);
  const [following, setFollowing] = useState(true);

  const list = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  /** The line at the top of the view, so that it stays put when lines are added or dropped. */
  const anchor = useRef({ id: 0, offset: 0 });
  const lastClicked = useRef<number | null>(null);

  useEffect(() => {
    void loadTrace();
  }, []);

  const source = frozen ?? live;
  const channels = useMemo(() => [...new Set(live.map((e) => e.channel))].sort(), [live]);
  const accountName = useMemo(() => new Map(accounts.map((a) => [a.id, { name: a.name || a.email, color: a.color }])), [accounts]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!accountId && !channel && dir === 'all' && !q) return source;
    return source.filter((e) => (!accountId || e.accountId === accountId) && (!channel || e.channel === channel) && (dir === 'all' || e.dir === dir) && (!q || e.text.toLowerCase().includes(q)));
  }, [source, accountId, channel, dir, query]);

  // Keep the newest line in view – or, when the user scrolled up, keep the lines they are reading where they are.
  useLayoutEffect(() => {
    const node = list.current;
    if (!node) return;
    if (follow.current) node.scrollTop = node.scrollHeight;
    else if (anchor.current.id) node.scrollTop = indexOfId(shown, anchor.current.id) * LINE + anchor.current.offset;
    setScrollTop(node.scrollTop);
  }, [shown, height]);

  useEffect(() => {
    const node = list.current;
    if (!node) return undefined;
    const observer = new ResizeObserver(() => setHeight(node.clientHeight));
    observer.observe(node);
    setHeight(node.clientHeight);
    return () => observer.disconnect();
  }, []);

  const onScroll = () => {
    const node = list.current;
    if (!node) return;
    const atEnd = node.scrollTop + node.clientHeight >= node.scrollHeight - LINE * 1.5;
    follow.current = atEnd;
    if (atEnd !== following) setFollowing(atEnd);
    const first = Math.floor(node.scrollTop / LINE);
    anchor.current = { id: shown[first]?.id ?? 0, offset: node.scrollTop - first * LINE };
    setScrollTop(node.scrollTop);
  };

  const jumpToEnd = () => {
    const node = list.current;
    if (!node) return;
    follow.current = true;
    setFollowing(true);
    node.scrollTop = node.scrollHeight;
  };

  const selectedEntries = useMemo(() => (selected.size ? shown.filter((e) => selected.has(e.id)) : []), [shown, selected]);
  const detail = selectedEntries.length === 1 ? selectedEntries[0] : null;

  const click = (event: ReactMouseEvent, entry: TraceEntry, index: number) => {
    if (event.shiftKey && lastClicked.current !== null) {
      const from = Math.min(lastClicked.current, index);
      const to = Math.max(lastClicked.current, index);
      setSelected(new Set(shown.slice(from, to + 1).map((e) => e.id)));
      return;
    }
    lastClicked.current = index;
    if (event.ctrlKey || event.metaKey) {
      setSelected((before) => {
        const next = new Set(before);
        if (next.has(entry.id)) next.delete(entry.id);
        else next.add(entry.id);
        return next;
      });
    } else setSelected(selected.size === 1 && selected.has(entry.id) ? new Set() : new Set([entry.id]));
  };

  const copy = () => {
    const entries = selectedEntries.length ? selectedEntries : shown;
    if (!entries.length) return;
    void copyText(entries.map(formatEntry).join('\r\n'), `${entries.length} ${entries.length === 1 ? 'line' : 'lines'} copied`);
  };

  const onKeyDown = (event: ReactKeyboardEvent) => {
    const ctrl = event.ctrlKey || event.metaKey;
    if (ctrl && event.key.toLowerCase() === 'c' && selectedEntries.length) {
      event.preventDefault();
      copy();
    } else if (ctrl && event.key.toLowerCase() === 'a') {
      event.preventDefault();
      setSelected(new Set(shown.map((e) => e.id)));
    } else if (event.key === 'Escape' && selected.size) {
      event.preventDefault();
      setSelected(new Set());
    } else if (event.key === 'End') {
      event.preventDefault();
      jumpToEnd();
    }
  };

  const start = Math.max(0, Math.floor(scrollTop / LINE) - OVERSCAN);
  const end = Math.min(shown.length, Math.ceil((scrollTop + height) / LINE) + OVERSCAN);
  const waiting = frozen ? live.length - indexOfId(live, (frozen[frozen.length - 1]?.id ?? 0) + 1) : 0;
  const showAccount = accounts.length > 1 && !accountId;
  const filtered = shown.length !== source.length;

  return (
    <div className="dev-fill">
      <div className="dev-bar dev-bar-pad">
        <Button
          icon={frozen ? <Play size={15} /> : <Pause size={15} />}
          variant={frozen ? 'primary' : 'default'}
          title={frozen ? 'Show the lines that arrived in the meantime and go on' : 'Hold the view still; recording goes on'}
          onClick={() => {
            if (frozen) {
              setFrozen(null);
              follow.current = true;
              setFollowing(true);
            } else setFrozen(live);
          }}
        >
          {frozen ? `Resume${waiting > 0 ? ` (${waiting} new)` : ''}` : 'Pause'}
        </Button>
        <IconButton
          icon={<Trash2 size={15} />}
          label="Clear the log"
          disabled={!live.length}
          onClick={() => {
            setFrozen(null);
            setSelected(new Set());
            void clearTrace().catch(reportError);
          }}
        />
        <IconButton icon={<ClipboardCopy size={15} />} label={selectedEntries.length ? 'Copy the marked lines (Ctrl+C)' : 'Copy all lines shown'} disabled={!shown.length} onClick={copy} />
        <IconButton
          icon={<Download size={15} />}
          label="Save the whole log to a file"
          disabled={!live.length}
          onClick={() =>
            void rpc('dev.saveTrace')
              .then((path) => path && app().toast('success', `Saved to ${path}`))
              .catch(reportError)
          }
        />
        <span className="toolbar-divider" />
        {accounts.length > 1 && (
          <Select value={accountId} onChange={(e) => setAccountId(e.target.value)} title="Account">
            <option value="">All accounts</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name || a.email}
              </option>
            ))}
          </Select>
        )}
        <Select value={channel} onChange={(e) => setChannel(e.target.value)} title="Connection">
          <option value="">All connections</option>
          {channels.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </Select>
        <Segmented<DirFilter>
          size="sm"
          value={dir}
          onChange={setDir}
          options={[
            { value: 'all', label: 'All' },
            { value: 'c', label: 'Sent', title: 'What Mailfish sent' },
            { value: 's', label: 'Received', title: 'What the server answered' },
            { value: 'i', label: 'Notes', title: 'Remarks such as the TLS version of a connection' },
          ]}
        />
        <TextInput
          className="dev-bar-search"
          leading={<Search size={14} />}
          placeholder="Find in the log"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          trailing={
            query ? (
              <button type="button" className="input-action" title="Clear" onClick={() => setQuery('')}>
                <X size={14} />
              </button>
            ) : undefined
          }
        />
        <span className="toolbar-spacer" />
        <span className="text-muted dev-count">
          {filtered ? `${shown.length} of ${source.length}` : source.length} {source.length === 1 ? 'line' : 'lines'}
          {selectedEntries.length > 1 ? ` · ${selectedEntries.length} marked` : ''}
        </span>
      </div>

      <div className="dev-log-wrap">
        <div ref={list} className="dev-log" tabIndex={0} onScroll={onScroll} onKeyDown={onKeyDown} role="log" aria-label="Protocol log">
          <div className="dev-log-size" style={{ height: shown.length * LINE }}>
            <div className="dev-log-window" style={{ transform: `translateY(${start * LINE}px)` }}>
              {shown.slice(start, end).map((entry, i) => {
                const account = accountName.get(entry.accountId);
                return (
                  <div
                    key={entry.id}
                    className={cx('dev-line', `is-${entry.dir}`, selected.has(entry.id) && 'is-selected')}
                    onMouseDown={(event) => event.shiftKey && event.preventDefault()}
                    onClick={(event) => click(event, entry, start + i)}
                    onDoubleClick={() => showText({ title: `${entry.channel} · ${timeWithMillis(entry.time)}`, text: entry.text, rows: 12 })}
                  >
                    <span className="dev-line-time">{timeWithMillis(entry.time)}</span>
                    {showAccount && (
                      <span className="dev-line-account" title={account?.name ?? ''}>
                        {account && <span className="dev-dot" style={{ background: account.color }} />}
                        {account?.name ?? ''}
                      </span>
                    )}
                    <span className="dev-line-channel">{entry.channel}</span>
                    <span className="dev-line-dir">{entry.dir === 'c' ? 'C:' : entry.dir === 's' ? 'S:' : '··'}</span>
                    <span className="dev-line-text">
                      <Highlight text={entry.text} query={query} />
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
          {!shown.length && (
            <div className="dev-log-empty">
              {source.length ? (
                <EmptyState icon={<Search size={28} />} title="No line matches">
                  Change the filters or the text you are looking for.
                </EmptyState>
              ) : (
                <EmptyState
                  icon={<ScrollText size={28} />}
                  title={ready ? 'Nothing recorded yet' : 'Reading the log…'}
                  action={
                    accounts.length > 0 ? (
                      <Button icon={<RefreshCw size={15} />} onClick={syncAll}>
                        Check for new mail
                      </Button>
                    ) : undefined
                  }
                >
                  The log shows every line Mailfish and the mail servers exchange (IMAP, SMTP, CardDAV) while advanced mode is on. Passwords are replaced before a line is recorded; the log is kept in memory only and erased when the vault locks.
                </EmptyState>
              )}
            </div>
          )}
        </div>
        {!following && shown.length > 0 && (
          <button type="button" className="dev-jump" onClick={jumpToEnd} title="Go to the newest line and keep following (End)">
            <ArrowDownToLine size={14} />
            <span>Newest</span>
          </button>
        )}
      </div>

      {detail && (
        <div className="dev-detail">
          <div className="dev-detail-head">
            <span className={cx('dev-tag mono', `is-${detail.dir}`)}>{detail.dir === 'c' ? 'Sent by Mailfish' : detail.dir === 's' ? 'Sent by the server' : 'Note'}</span>
            <span className="text-muted mono">
              {new Date(detail.time).toISOString()} · {detail.channel}
              {accountName.get(detail.accountId) ? ` · ${accountName.get(detail.accountId)!.name}` : ''} · {detail.text.length} characters
            </span>
            <span className="toolbar-spacer" />
            <IconButton size="sm" icon={<ClipboardCopy size={13} />} label="Copy this line" onClick={() => void copyText(detail.text, 'Line copied')} />
            <IconButton size="sm" icon={<X size={13} />} label="Close" onClick={() => setSelected(new Set())} />
          </div>
          <pre className="dev-detail-text mono">{detail.text}</pre>
        </div>
      )}
    </div>
  );
}
