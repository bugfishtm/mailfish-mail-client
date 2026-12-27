/*
 * Mailfish – developer tools: raw IMAP and SMTP consoles (type a command, see what the server answers).
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { ClipboardCopy, CornerDownLeft, Download, Eraser, Plug, Plus, RefreshCw, SquareTerminal, Unplug, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { ConnectionSecurity, ConsoleTarget, PublicAccount } from '../../shared/types';
import { useApp } from '../store';
import { cx } from '../util';
import { copyText, fileStamp, saveText, timeWithMillis } from './DevParts';
import { MAX_CONSOLES, clearConsole, disconnectConsole, openConsole, reconnectConsole, removeConsole, sendConsole, transcript, useDev, type ConsoleSession } from './DevStore';
import { Badge, Button, Checkbox, Field, IconButton, Notice, NumberInput, Segmented, Select, Spinner, TextInput } from './ui';

/** Lines kept in the document; older ones are one click away. */
const WINDOW = 800;

const QUICK: Record<'imap' | 'smtp', string[]> = {
  imap: ['CAPABILITY', 'NOOP', 'NAMESPACE', 'LIST "" "*"', 'SELECT INBOX', 'EXAMINE INBOX', 'STATUS INBOX (MESSAGES UNSEEN UIDNEXT)', 'UID SEARCH ALL', 'FETCH 1 (FLAGS ENVELOPE)', 'ID NIL', 'IDLE', 'DONE', 'LOGOUT'],
  smtp: ['EHLO mailfish.test', 'NOOP', 'RSET', 'HELP', 'VRFY postmaster', 'QUIT'],
};

const SECURITY_SHORT: Record<ConnectionSecurity, string> = { tls: 'TLS', starttls: 'STARTTLS', none: 'not encrypted' };

function defaultPort(protocol: 'imap' | 'smtp', security: ConnectionSecurity): number {
  if (protocol === 'imap') return security === 'tls' ? 993 : 143;
  return security === 'tls' ? 465 : security === 'starttls' ? 587 : 25;
}

/** Where a console is connected to, in words. */
function describe(target: ConsoleTarget, accounts: PublicAccount[]): { host: string; port: number; security: ConnectionSecurity; account: PublicAccount | undefined } {
  const account = target.accountId ? accounts.find((a) => a.id === target.accountId) : undefined;
  const endpoint = account ? (target.protocol === 'imap' ? account.imap : account.smtp) : undefined;
  const security = target.security ?? endpoint?.security ?? 'tls';
  return { host: target.host ?? endpoint?.host ?? '', port: target.port ?? endpoint?.port ?? defaultPort(target.protocol, security), security, account };
}

/* ------------------------------------------------------------------ */
/* Starting a console                                                   */
/* ------------------------------------------------------------------ */

function NewConsole({ accounts, preferredAccount, full }: { accounts: PublicAccount[]; preferredAccount: string; full: boolean }) {
  const [mode, setMode] = useState<'account' | 'other'>(accounts.length ? 'account' : 'other');
  const [protocol, setProtocol] = useState<'imap' | 'smtp'>('imap');
  const [accountId, setAccountId] = useState(preferredAccount || accounts[0]?.id || '');
  const [login, setLogin] = useState(true);
  const [host, setHost] = useState('');
  const [security, setSecurity] = useState<ConnectionSecurity>('tls');
  const [port, setPort] = useState(993);

  useEffect(() => {
    if (!accounts.some((a) => a.id === accountId)) setAccountId(preferredAccount || accounts[0]?.id || '');
  }, [accounts, accountId, preferredAccount]);

  const account = accounts.find((a) => a.id === accountId);
  const endpoint = account ? (protocol === 'imap' ? account.imap : account.smtp) : undefined;
  const hostValid = /^[a-z0-9.:[\]-]+$/i.test(host.trim());
  const ready = !full && (mode === 'account' ? !!account : hostValid);

  const start = () => {
    if (!ready) return;
    if (mode === 'account' && account) {
      openConsole({ accountId: account.id, protocol, login }, `${protocol.toUpperCase()} · ${account.name || account.email}`);
    } else {
      openConsole({ host: host.trim(), port, security, protocol, login: false }, `${protocol.toUpperCase()} · ${host.trim()}`);
    }
  };

  return (
    <div className="dev-scroll">
      <form
        className="dev-inner dev-console-form"
        onSubmit={(event) => {
          event.preventDefault();
          start();
        }}
      >
        <h3 className="dev-title">New console</h3>
        <p className="section-intro">
          Opens a connection of its own and lets you talk to the server line by line. The connection goes through the same certificate checks as your mail. It closes after 15 minutes without activity and when the vault locks.
        </p>
        {full && <Notice tone="warn">{MAX_CONSOLES} consoles are open, which is the limit. Close one to start another.</Notice>}
        <div className="dev-form-row">
          <Field label="Protocol">
            <Segmented
              value={protocol}
              onChange={(value) => {
                setProtocol(value);
                setPort(defaultPort(value, security));
              }}
              options={[
                { value: 'imap', label: 'IMAP' },
                { value: 'smtp', label: 'SMTP' },
              ]}
            />
          </Field>
          <Field label="Connect to">
            <Segmented
              value={mode}
              onChange={setMode}
              options={[
                { value: 'account', label: 'One of my accounts' },
                { value: 'other', label: 'Any server' },
              ]}
            />
          </Field>
        </div>

        {mode === 'account' ? (
          accounts.length ? (
            <>
              <Field label="Account" hint={endpoint ? `${endpoint.host}:${endpoint.port} · ${SECURITY_SHORT[endpoint.security]}` : undefined}>
                <Select value={accountId} onChange={(e) => setAccountId(e.target.value)}>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name || a.email}
                    </option>
                  ))}
                </Select>
              </Field>
              <Checkbox checked={login} onChange={setLogin}>
                Log in with the saved user name and password
              </Checkbox>
              <p className="dev-footnote">The login is done by Mailfish itself. The password stays in the vault: it is not shown here and not written to the transcript.</p>
            </>
          ) : (
            <Notice>There is no mail account yet. Choose "Any server" to connect to a server by its name.</Notice>
          )
        ) : (
          <>
            <div className="dev-form-row dev-form-server">
              <Field label="Server" error={host.trim() && !hostValid ? 'This is not a valid server name.' : undefined}>
                <TextInput mono autoFocus placeholder="mail.example.org" value={host} invalid={!!host.trim() && !hostValid} onChange={(e) => setHost(e.target.value)} />
              </Field>
              <Field label="Security">
                <Select
                  value={security}
                  onChange={(e) => {
                    const value = e.target.value as ConnectionSecurity;
                    setSecurity(value);
                    setPort(defaultPort(protocol, value));
                  }}
                >
                  <option value="tls">TLS</option>
                  <option value="starttls">STARTTLS</option>
                  <option value="none">None (not encrypted)</option>
                </Select>
              </Field>
              <Field label="Port">
                <NumberInput value={port} min={1} max={65535} onChange={setPort} />
              </Field>
            </div>
            {security === 'none' && (
              <Notice tone="warn" title="This connection will not be encrypted">
                Everything you type – a password included – crosses the network readable for anyone on the way. Use it only for test servers.
              </Notice>
            )}
            <p className="dev-footnote">You are not logged in automatically. A password typed into a LOGIN or AUTH command is sent and shown exactly as typed.</p>
          </>
        )}
        <div>
          <Button type="submit" variant="primary" icon={<Plug size={15} />} disabled={!ready}>
            Connect
          </Button>
        </div>
      </form>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* One console                                                          */
/* ------------------------------------------------------------------ */

function ConsoleView({ session, accounts }: { session: ConsoleSession; accounts: PublicAccount[] }) {
  const [text, setText] = useState('');
  const [historyAt, setHistoryAt] = useState<number | null>(null);
  const [older, setOlder] = useState(0);
  const output = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const follow = useRef(true);
  const draft = useRef('');

  const info = describe(session.target, accounts);
  const protocol = session.target.protocol;
  const open = session.state === 'open';
  const shown = session.lines.slice(Math.max(0, session.lines.length - WINDOW - older));
  const hidden = session.lines.length - shown.length;

  useLayoutEffect(() => {
    const node = output.current;
    if (node && follow.current) node.scrollTop = node.scrollHeight;
  }, [session.lines]);

  useEffect(() => {
    if (open) input.current?.focus();
  }, [open, session.id]);

  const send = (line: string) => {
    if (!open || !line.trim()) return;
    follow.current = true;
    sendConsole(session.id, line);
    setText('');
    setHistoryAt(null);
    draft.current = '';
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    const history = session.history;
    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault();
      send(text);
    } else if (event.key === 'ArrowUp' && history.length) {
      event.preventDefault();
      if (historyAt === null) draft.current = text;
      const next = historyAt === null ? history.length - 1 : Math.max(0, historyAt - 1);
      setHistoryAt(next);
      setText(history[next]);
    } else if (event.key === 'ArrowDown' && historyAt !== null) {
      event.preventDefault();
      if (historyAt >= history.length - 1) {
        setHistoryAt(null);
        setText(draft.current);
      } else {
        setHistoryAt(historyAt + 1);
        setText(history[historyAt + 1]);
      }
    } else if (event.key === 'l' && event.ctrlKey) {
      event.preventDefault();
      clearConsole(session.id);
    }
  };

  return (
    <div className="dev-console">
      <div className="dev-bar dev-bar-pad">
        {session.state === 'connecting' ? (
          <Badge tone="warn">
            <Spinner size={11} />
            &nbsp;Connecting
          </Badge>
        ) : open ? (
          <Badge tone="success">Connected</Badge>
        ) : (
          <Badge>Closed</Badge>
        )}
        <span className="mono dev-console-target">
          {protocol.toUpperCase()} {info.host}:{info.port}
        </span>
        <span className={cx('dev-tag', info.security === 'none' && 'is-bad')}>{SECURITY_SHORT[info.security]}</span>
        {info.account && <span className="text-muted">{session.target.login ? `logged in as ${info.account.name || info.account.email}` : `settings of ${info.account.name || info.account.email}, not logged in`}</span>}
        <span className="toolbar-spacer" />
        {session.state === 'closed' ? (
          <Button size="sm" icon={<RefreshCw size={14} />} onClick={() => reconnectConsole(session.id)}>
            Connect again
          </Button>
        ) : (
          <Button size="sm" icon={<Unplug size={14} />} onClick={() => disconnectConsole(session.id)}>
            Disconnect
          </Button>
        )}
        <IconButton size="sm" icon={<Eraser size={14} />} label="Clear the transcript (Ctrl+L)" disabled={!session.lines.length} onClick={() => clearConsole(session.id)} />
        <IconButton size="sm" icon={<ClipboardCopy size={14} />} label="Copy the transcript" disabled={!session.lines.length} onClick={() => void copyText(transcript(session), 'Transcript copied')} />
        <IconButton
          size="sm"
          icon={<Download size={14} />}
          label="Save the transcript to a file"
          disabled={!session.lines.length}
          onClick={() => void saveText('Save console transcript', `mailfish-console-${info.host || protocol}-${fileStamp()}.log`, [{ name: 'Log file', extensions: ['log', 'txt'] }], transcript(session))}
        />
      </div>

      <div
        ref={output}
        className="dev-console-output"
        role="log"
        onScroll={() => {
          const node = output.current;
          if (node) follow.current = node.scrollTop + node.clientHeight >= node.scrollHeight - 30;
        }}
        onClick={() => {
          // A click into the transcript that marks nothing means "let me type".
          if (!document.getSelection()?.toString()) input.current?.focus();
        }}
      >
        {hidden > 0 && (
          <button
            type="button"
            className="dev-older"
            onClick={(event) => {
              event.stopPropagation();
              follow.current = false;
              setOlder((n) => n + WINDOW);
            }}
          >
            Show {Math.min(hidden, WINDOW)} older lines ({hidden} hidden)
          </button>
        )}
        {shown.map((line) => (
          <div key={line.id} className={cx('dev-cline', `is-${line.dir}`)}>
            <span className="dev-line-time">{timeWithMillis(line.time)}</span>
            <span className="dev-line-dir">{line.dir === 'c' ? 'C:' : line.dir === 's' ? 'S:' : '··'}</span>
            <span className="dev-cline-text">{line.text}</span>
          </div>
        ))}
        {!session.lines.length && <div className="dev-cline is-i">Nothing here yet.</div>}
      </div>

      <div className="dev-quick">
        {QUICK[protocol].map((command) => (
          <button
            key={command}
            type="button"
            className="dev-chip mono"
            disabled={!open}
            title="Click to send · right-click to put it into the input line"
            onClick={() => send(command)}
            onContextMenu={(event) => {
              event.preventDefault();
              setText(command);
              input.current?.focus();
            }}
          >
            {command}
          </button>
        ))}
      </div>

      <div className="dev-console-input">
        <TextInput
          ref={input}
          mono
          disabled={!open}
          placeholder={open ? (protocol === 'imap' ? 'IMAP command, for example: UID FETCH 1:5 (FLAGS ENVELOPE)' : 'SMTP command, for example: EHLO example.org') : session.state === 'connecting' ? 'Connecting…' : 'Not connected'}
          value={text}
          maxLength={100000}
          onChange={(e) => {
            setText(e.target.value);
            setHistoryAt(null);
          }}
          onKeyDown={onKeyDown}
        />
        <Button variant="primary" icon={<CornerDownLeft size={15} />} disabled={!open || !text.trim()} onClick={() => send(text)}>
          Send
        </Button>
      </div>
      <p className="dev-console-hint">
        {protocol === 'imap'
          ? 'Commands get a tag automatically (c1, c2, …). A line that does not start with a command – DONE, a literal, an answer to a continuation – is sent as it is. '
          : 'Lines are sent exactly as typed. '}
        Up and Down bring back earlier commands. What you type is shown as typed, so keep passwords out of it.
      </p>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* The tab                                                              */
/* ------------------------------------------------------------------ */

export function ConsoleTab({ preferredAccount }: { preferredAccount: string }) {
  const consoles = useDev((s) => s.consoles);
  const activeId = useDev((s) => s.activeConsole);
  const accounts = useApp((s) => s.data.accounts);
  const active = consoles.find((c) => c.id === activeId) ?? null;
  const select = (id: string | null) => useDev.setState({ activeConsole: id });

  return (
    <div className="dev-fill">
      <div className="dev-console-tabs" role="tablist">
        {consoles.map((session) => (
          <div
            key={session.id}
            role="tab"
            aria-selected={session.id === activeId}
            className={cx('dev-console-tab', session.id === activeId && 'is-active')}
            title={session.title}
            onClick={() => select(session.id)}
            onAuxClick={(event) => {
              if (event.button === 1) removeConsole(session.id);
            }}
          >
            <span className={cx('dev-state-dot', `is-${session.state}`)} />
            <SquareTerminal size={13} />
            <span className="dev-console-tab-title">{session.title}</span>
            <button
              type="button"
              className="dev-console-tab-close"
              aria-label="Close this console"
              title="Disconnect and close"
              onClick={(event) => {
                event.stopPropagation();
                removeConsole(session.id);
              }}
            >
              <X size={12} />
            </button>
          </div>
        ))}
        <button type="button" className={cx('dev-console-tab dev-console-new', !active && 'is-active')} onClick={() => select(null)}>
          <Plus size={13} />
          <span>New console</span>
        </button>
      </div>
      {active ? <ConsoleView key={active.id} session={active} accounts={accounts} /> : <NewConsole accounts={accounts} preferredAccount={preferredAccount} full={consoles.filter((c) => c.state !== 'closed').length >= MAX_CONSOLES} />}
    </div>
  );
}
