/*
 * Mailfish – state of the developer tools: the protocol log, the raw consoles and the last reports.
 * It lives outside the page so that a console session and the log go on while you look at your mail.
 * Everything here is forgotten when the vault locks.
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { create } from 'zustand';
import type { ConsoleTarget, DnsRecordSet, ServerReport, TraceEntry } from '../../shared/types';
import { errorText, onEvent, rpc } from '../api';
import { useApp } from '../store';
import { newId } from '../util';

export type DevTab = 'report' | 'log' | 'console' | 'dns';

export interface ConsoleLine {
  id: number;
  time: number;
  dir: 'c' | 's' | 'i' | 'closed';
  text: string;
}

export interface ConsoleSession {
  id: string;
  title: string;
  target: ConsoleTarget;
  state: 'connecting' | 'open' | 'closed';
  lines: ConsoleLine[];
  /** Commands typed so far, oldest first. */
  history: string[];
}

export interface ReportState {
  report: ServerReport | null;
  loading: boolean;
  error: string;
}

/** The engine keeps this many lines; more would only cost memory here. */
const MAX_TRACE = 6000;
const MAX_CONSOLE_LINES = 5000;
/** The engine refuses a ninth console. */
export const MAX_CONSOLES = 8;

interface DevState {
  tab: DevTab;
  /** The account the report and the DNS check are about. */
  accountId: string;
  reports: Record<string, ReportState>;
  trace: TraceEntry[];
  traceReady: boolean;
  consoles: ConsoleSession[];
  activeConsole: string | null;
  dns: { domain: string; records: DnsRecordSet[] | null; loading: boolean; error: string };
  set(patch: Partial<DevState>): void;
}

const EMPTY_DNS = { domain: '', records: null, loading: false, error: '' };

export const useDev = create<DevState>((set) => ({
  tab: 'report',
  accountId: '',
  reports: {},
  trace: [],
  traceReady: false,
  consoles: [],
  activeConsole: null,
  dns: EMPTY_DNS,
  set: (patch) => set(patch),
}));

export const dev = (): DevState => useDev.getState();

let lineId = 1;

function patchConsole(id: string, change: (session: ConsoleSession) => ConsoleSession): void {
  useDev.setState((s) => ({ consoles: s.consoles.map((c) => (c.id === id ? change(c) : c)) }));
}

function appendLine(id: string, dir: ConsoleLine['dir'], text: string): void {
  patchConsole(id, (c) => {
    const lines = [...c.lines, { id: lineId++, time: Date.now(), dir, text }];
    return { ...c, lines: lines.length > MAX_CONSOLE_LINES ? lines.slice(lines.length - MAX_CONSOLE_LINES) : lines, state: dir === 'closed' ? 'closed' : c.state };
  });
}

/* ------------------------------------------------------------------ */
/* Protocol log                                                         */
/* ------------------------------------------------------------------ */

function addTrace(entries: TraceEntry[]): void {
  if (!entries.length) return;
  useDev.setState((s) => {
    const last = s.trace.length ? s.trace[s.trace.length - 1].id : 0;
    const fresh = entries.filter((e) => e.id > last);
    if (!fresh.length) return s;
    const trace = [...s.trace, ...fresh];
    return { trace: trace.length > MAX_TRACE ? trace.slice(trace.length - MAX_TRACE) : trace };
  });
}

/** Reads what the engine has recorded so far; later lines arrive as events. */
export async function loadTrace(): Promise<void> {
  const state = dev();
  const last = state.trace.length ? state.trace[state.trace.length - 1].id : 0;
  try {
    addTrace(await rpc('dev.trace', last));
  } catch {
    /* locked in the meantime */
  }
  useDev.setState({ traceReady: true });
}

export async function clearTrace(): Promise<void> {
  await rpc('dev.clearTrace');
  useDev.setState({ trace: [] });
}

/* ------------------------------------------------------------------ */
/* Consoles                                                             */
/* ------------------------------------------------------------------ */

function connect(id: string, target: ConsoleTarget): void {
  patchConsole(id, (c) => ({ ...c, state: 'connecting' }));
  rpc('dev.console.open', id, target)
    .then(() => patchConsole(id, (c) => (c.state === 'connecting' ? { ...c, state: 'open' } : c)))
    .catch((err) => {
      const message = errorText(err);
      const session = dev().consoles.find((c) => c.id === id);
      if (!session) return;
      // The engine reports most failures itself; say it here when it could not.
      if (!session.lines.slice(-3).some((l) => l.text === message)) appendLine(id, 'i', message);
      patchConsole(id, (c) => ({ ...c, state: 'closed' }));
    });
}

export function openConsole(target: ConsoleTarget, title: string): string {
  const id = newId();
  useDev.setState((s) => ({ consoles: [...s.consoles, { id, title, target, state: 'connecting', lines: [], history: [] }], activeConsole: id }));
  connect(id, target);
  return id;
}

export function reconnectConsole(id: string): void {
  const session = dev().consoles.find((c) => c.id === id);
  if (!session || session.state === 'connecting') return;
  if (session.lines.length) appendLine(id, 'i', '────────');
  connect(id, session.target);
}

export function sendConsole(id: string, line: string): void {
  const text = line.trim();
  if (!text) return;
  patchConsole(id, (c) => ({ ...c, history: [...c.history.filter((h) => h !== text), text].slice(-100) }));
  rpc('dev.console.send', id, text).catch((err) => appendLine(id, 'i', errorText(err)));
}

export function disconnectConsole(id: string): void {
  void rpc('dev.console.close', id).catch(() => undefined);
}

/** Closes the connection and takes the console away. */
export function removeConsole(id: string): void {
  disconnectConsole(id);
  useDev.setState((s) => {
    const index = s.consoles.findIndex((c) => c.id === id);
    const consoles = s.consoles.filter((c) => c.id !== id);
    const next = s.activeConsole === id ? ((consoles[index] ?? consoles[index - 1])?.id ?? null) : s.activeConsole;
    return { consoles, activeConsole: next };
  });
}

export function clearConsole(id: string): void {
  patchConsole(id, (c) => ({ ...c, lines: [] }));
}

export function transcript(session: ConsoleSession): string {
  return session.lines.map((l) => `${new Date(l.time).toISOString()} ${l.dir === 'c' ? 'C:' : l.dir === 's' ? 'S:' : '--'} ${l.text}`).join('\r\n');
}

/* ------------------------------------------------------------------ */
/* Reports                                                              */
/* ------------------------------------------------------------------ */

export async function runReport(accountId: string): Promise<void> {
  const patch = (state: ReportState) => useDev.setState((s) => ({ reports: { ...s.reports, [accountId]: state } }));
  patch({ report: dev().reports[accountId]?.report ?? null, loading: true, error: '' });
  try {
    patch({ report: await rpc('dev.report', accountId), loading: false, error: '' });
  } catch (err) {
    patch({ report: null, loading: false, error: errorText(err) });
  }
}

export async function runDns(domainInput: string): Promise<void> {
  const domain = domainInput.trim().toLowerCase().replace(/^.*@/, '').replace(/\.$/, '');
  if (!domain) return;
  useDev.setState({ dns: { domain, records: dev().dns.records, loading: true, error: '' } });
  try {
    const records = await rpc('dev.dns', domain);
    if (dev().dns.domain !== domain) return;
    useDev.setState({ dns: { domain, records, loading: false, error: records.length ? '' : 'This does not look like a domain name.' } });
  } catch (err) {
    useDev.setState({ dns: { domain, records: null, loading: false, error: errorText(err) } });
  }
}

/* ------------------------------------------------------------------ */
/* Wiring                                                               */
/* ------------------------------------------------------------------ */

let wired = false;

/** Starts listening to the engine. Called when the developer tools are opened for the first time. */
export function wireDev(): void {
  if (wired) return;
  wired = true;

  onEvent('trace', (event) => addTrace(event.entries));
  onEvent('console', (event) => {
    if (dev().consoles.some((c) => c.id === event.consoleId)) appendLine(event.consoleId, event.dir, event.text);
  });

  useApp.subscribe((state, before) => {
    // Locking erases the log in the engine and closes every console; nothing of it stays here either.
    if (state.phase !== 'ready' && before.phase === 'ready') {
      useDev.setState({ reports: {}, trace: [], traceReady: false, consoles: [], activeConsole: null, dns: EMPTY_DNS, accountId: '' });
      return;
    }
    // Without advanced mode there are no consoles.
    if (before.settings.general.advancedMode && !state.settings.general.advancedMode) {
      for (const session of dev().consoles) disconnectConsole(session.id);
      useDev.setState({ consoles: [], activeConsole: null });
    }
  });
}
