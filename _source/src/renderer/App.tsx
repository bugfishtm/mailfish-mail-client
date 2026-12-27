/*
 * Mailfish – the window: title bar, activity bar, the views, status bar and all overlays.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { CircleAlert, CloudOff, FlaskConical, RefreshCw, Send, ShieldCheck, Undo2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { rpc } from './api';
import { syncAll } from './actions';
import { reportError } from './dialogs';
import { app, inboxUnread, useApp } from './store';
import { cx, plural } from './util';
import { Composer } from './components/Composer';
import { ContactsPage } from './components/ContactsPage';
import { DeveloperPage } from './components/DeveloperPage';
import { FiltersPage } from './components/FiltersPage';
import { ProtectionPage } from './components/ProtectionPage';
import { LockScreen } from './components/LockScreen';
import { MailView } from './components/MailView';
import { Palette } from './components/Palette';
import { PromptHost } from './components/Prompts';
import { MessageTabView } from './components/Reader';
import { SettingsPage } from './components/SettingsPage';
import { ActivityBar, MailSidebar } from './components/Sidebar';
import { TitleBar } from './components/TitleBar';
import { Button, Logo, MenuHost, ModalHost, Spinner, ToastHost } from './components/ui';

function OutboxStatus() {
  const outbox = useApp((s) => s.outbox);
  const [, tick] = useState(0);
  const waiting = outbox.filter((i) => i.state === 'waiting');
  const sending = outbox.filter((i) => i.state === 'sending');
  const failed = outbox.filter((i) => i.state === 'failed');

  useEffect(() => {
    if (!waiting.length) return undefined;
    const timer = window.setInterval(() => tick((n) => n + 1), 500);
    return () => window.clearInterval(timer);
  }, [waiting.length]);

  if (!outbox.length) return null;
  const undo = async (id: string) => {
    try {
      const draft = await rpc('outbox.cancel', id);
      if (draft) {
        const tabId = app().openCompose(draft);
        app().updateTab(tabId, { dirty: true });
      }
    } catch (err) {
      reportError(err);
    }
  };
  if (failed.length) {
    return (
      <button type="button" className="status-item" title={failed.map((i) => `${i.subject || '(no subject)'}: ${i.error}`).join('\n')} onClick={() => app().set({ section: 'mail', activeTabId: null })}>
        <CircleAlert size={13} className="text-danger" />
        <span>
          {plural(failed.length, 'message')} could not be sent –{' '}
          <span
            className="status-link"
            onClick={(event) => {
              event.stopPropagation();
              for (const item of failed) void rpc('outbox.retry', item.id).catch(reportError);
            }}
          >
            try again
          </span>{' '}
          ·{' '}
          <span
            className="status-link"
            onClick={(event) => {
              event.stopPropagation();
              void undo(failed[0].id);
            }}
          >
            edit
          </span>
        </span>
      </button>
    );
  }
  if (waiting.length) {
    const first = waiting.reduce((a, b) => (a.sendAt < b.sendAt ? a : b));
    const seconds = Math.max(0, Math.ceil((first.sendAt - Date.now()) / 1000));
    return (
      <button type="button" className="status-item is-accent" title="Take the message back and continue writing" onClick={() => void undo(first.id)}>
        <Undo2 size={13} />
        <span>
          Sending{waiting.length > 1 ? ` ${waiting.length} messages` : ''} in {seconds} s · Undo
        </span>
      </button>
    );
  }
  return (
    <span className="status-item is-static">
      <Send size={13} />
      <span>Sending {sending.length > 1 ? `${sending.length} messages` : `"${sending[0]?.subject || '(no subject)'}"`}…</span>
    </span>
  );
}

function StatusBar() {
  const accounts = useApp((s) => s.data.accounts);
  const statuses = useApp((s) => s.statuses);
  const folders = useApp((s) => s.folders);
  const autoLock = useApp((s) => s.settings.security.autoLockMinutes);
  const advanced = useApp((s) => s.settings.general.advancedMode);
  const location = useApp((s) => s.location);

  const enabled = accounts.filter((a) => a.enabled);
  const list = enabled.map((a) => statuses[a.id]).filter(Boolean);
  const syncing = list.find((s) => s.state === 'syncing' || s.state === 'connecting');
  const broken = list.filter((s) => s.state === 'error' || s.state === 'needs-password' || s.state === 'needs-trust');
  const online = list.filter((s) => s.state === 'online').length;
  const unread = inboxUnread(folders);
  const nameOf = (id: string) => accounts.find((a) => a.id === id)?.name ?? '';

  return (
    <footer className="statusbar">
      <button type="button" className="status-item" title={`Everything is stored encrypted in\n${location?.dataDir ?? ''}\nClick to lock now`} onClick={() => app().lock()}>
        <ShieldCheck size={13} />
        <span>Encrypted vault unlocked{autoLock > 0 ? ` · locks after ${autoLock} min idle` : ''}</span>
      </button>
      {broken.length > 0 ? (
        <button type="button" className="status-item" title={broken.map((s) => `${nameOf(s.accountId)}: ${s.detail}`).join('\n')} onClick={() => app().openSection('settings', 'accounts')}>
          <CircleAlert size={13} className="text-danger" />
          <span>{broken.length === 1 ? `${nameOf(broken[0].accountId)}: ${broken[0].detail}` : `${broken.length} accounts need attention`}</span>
        </button>
      ) : syncing ? (
        <span className="status-item is-static status-detail">
          <Spinner size={12} />
          <span>
            {nameOf(syncing.accountId)}: {syncing.detail || 'Synchronising…'}
          </span>
        </span>
      ) : enabled.length > 0 ? (
        <button type="button" className="status-item" title="Check all accounts for new mail" onClick={syncAll}>
          {online === enabled.length ? <RefreshCw size={12} /> : <CloudOff size={13} />}
          <span>{online === enabled.length ? (enabled.length === 1 ? 'Connected' : `${enabled.length} accounts connected`) : `${online} of ${enabled.length} accounts connected`}</span>
        </button>
      ) : null}
      <span className="toolbar-spacer" />
      <OutboxStatus />
      {unread > 0 && <span className="status-item is-static">{unread} unread</span>}
      {advanced && (
        <button type="button" className="status-item" title="Advanced mode is on: developer tools and the protocol log are available" onClick={() => app().openSection('developer')}>
          <FlaskConical size={13} />
          <span>Advanced</span>
        </button>
      )}
    </footer>
  );
}

function Splash({ error }: { error: string | null }) {
  return (
    <div className="lock-screen">
      <div className="lock-drag" />
      <div className="splash">
        <Logo size={72} />
        {error ? (
          <>
            <div className="splash-title">Mailfish could not start</div>
            <div className="splash-error">{error}</div>
            <Button onClick={() => void rpc('app.relaunch')}>Restart</Button>
          </>
        ) : null}
      </div>
    </div>
  );
}

function SectionView() {
  const section = useApp((s) => s.section);
  const sidebarVisible = useApp((s) => s.sidebarVisible);
  const advanced = useApp((s) => s.settings.general.advancedMode);
  return (
    <>
      <div className={cx('section-view section-mail', section === 'mail' && 'is-active')}>
        {sidebarVisible && <MailSidebar />}
        <MailView active={section === 'mail'} />
      </div>
      {section === 'contacts' && (
        <div className="section-view is-active">
          <ContactsPage />
        </div>
      )}
      {section === 'filters' && (
        <div className="section-view is-active">
          <FiltersPage />
        </div>
      )}
      {section === 'protection' && (
        <div className="section-view is-active">
          <ProtectionPage />
        </div>
      )}
      {section === 'developer' && advanced && (
        <div className="section-view is-active">
          <DeveloperPage />
        </div>
      )}
      {(section === 'settings' || (section === 'developer' && !advanced)) && (
        <div className="section-view is-active">
          <SettingsPage />
        </div>
      )}
    </>
  );
}

export function App() {
  const phase = useApp((s) => s.phase);
  const fatal = useApp((s) => s.fatal);
  const tabs = useApp((s) => s.tabs);
  const activeTabId = useApp((s) => s.activeTabId);
  const locked = phase !== 'ready';

  // Whatever had the keyboard must not keep it behind the lock screen.
  useEffect(() => {
    if (locked && document.activeElement instanceof HTMLElement) document.activeElement.blur();
  }, [locked]);

  if (phase === 'loading' || fatal) return <Splash error={fatal} />;

  return (
    <>
      <div className={cx('app', locked && 'is-locked')} inert={locked} aria-hidden={locked}>
        <TitleBar />
        <div className="app-body">
          <ActivityBar />
          <main className="workspace">
            <div className="tab-contents">
              {!locked && (
                <>
                  <div className={cx('tab-content', activeTabId === null && 'is-active')}>
                    <SectionView />
                  </div>
                  {tabs.map((tab) => (
                    <div key={tab.id} className={cx('tab-content', tab.id === activeTabId && 'is-active')}>
                      {tab.kind === 'compose' ? <Composer tab={tab} active={tab.id === activeTabId} /> : <MessageTabView tab={tab} active={tab.id === activeTabId} />}
                    </div>
                  ))}
                </>
              )}
            </div>
            <StatusBar />
          </main>
        </div>
      </div>
      <div className={cx('overlays', locked && 'is-locked')} inert={locked}>
        <ModalHost />
      </div>
      {!locked && (
        <>
          <PromptHost />
          <Palette />
        </>
      )}
      {locked && <LockScreen />}
      <MenuHost />
      <ToastHost />
    </>
  );
}
