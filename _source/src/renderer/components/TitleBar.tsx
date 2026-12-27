/*
 * Mailfish – the title bar with the tab strip.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { Filter, FlaskConical, Lock, Mail, MailOpen, PanelLeft, PenLine, Plus, Settings, ShieldCheck, Users, X } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import { compose, requestCloseTab } from '../actions';
import { useApp, useMail, viewTitle, type Section, type Tab } from '../store';
import { cx } from '../util';
import { IconButton, Logo, showMenu } from './ui';

export const SECTION_ICONS: Record<Section, ReactNode> = {
  mail: <Mail size={14} />,
  contacts: <Users size={14} />,
  filters: <Filter size={14} />,
  protection: <ShieldCheck size={14} />,
  developer: <FlaskConical size={14} />,
  settings: <Settings size={14} />,
};

export const SECTION_NAMES: Record<Section, string> = { mail: 'Mail', contacts: 'Contacts', filters: 'Filters', protection: 'Protection', developer: 'Developer tools', settings: 'Settings' };

function HomeTab() {
  const section = useApp((s) => s.section);
  const active = useApp((s) => s.activeTabId === null);
  const view = useMail((s) => s.view);
  // Subscribing to the folders keeps the name right when a folder is renamed.
  useApp((s) => s.folders);
  const title = section === 'mail' ? viewTitle(view) : SECTION_NAMES[section];
  return (
    <div
      className={cx('tab tab-home', active && 'is-active')}
      role="tab"
      aria-selected={active}
      title={title}
      onMouseDown={(event) => {
        if (event.button === 0) useApp.getState().activateTab(null);
      }}
    >
      <span className="tab-icon">{SECTION_ICONS[section]}</span>
      <span className="tab-title">{title}</span>
    </div>
  );
}

function TabItem({ tab, active }: { tab: Tab; active: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active]);

  const menu = (event: React.MouseEvent) => {
    const tabs = useApp.getState().tabs;
    showMenu(event, [
      { label: 'Close', icon: <X size={14} />, onClick: () => requestCloseTab(tab.id) },
      {
        label: 'Close other tabs',
        disabled: tabs.length < 2,
        onClick: () => {
          for (const other of tabs) if (other.id !== tab.id) requestCloseTab(other.id);
        },
      },
    ]);
  };

  return (
    <div
      ref={ref}
      className={cx('tab', active && 'is-active')}
      role="tab"
      aria-selected={active}
      title={tab.title}
      onMouseDown={(event) => {
        if (event.button === 0) useApp.getState().activateTab(tab.id);
      }}
      onAuxClick={(event) => {
        if (event.button === 1) {
          event.preventDefault();
          requestCloseTab(tab.id);
        }
      }}
      onContextMenu={menu}
    >
      <span className="tab-icon">{tab.kind === 'compose' ? <PenLine size={14} /> : <MailOpen size={14} />}</span>
      <span className="tab-title">{tab.title}</span>
      {tab.kind === 'compose' && tab.dirty && <span className="tab-dot" title="Not sent yet" />}
      <button
        type="button"
        className="tab-close"
        aria-label="Close tab"
        onMouseDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          requestCloseTab(tab.id);
        }}
      >
        <X size={13} />
      </button>
    </div>
  );
}

export function TitleBar() {
  const tabs = useApp((s) => s.tabs);
  const activeTabId = useApp((s) => s.activeTabId);
  const sidebarVisible = useApp((s) => s.sidebarVisible);
  const lock = useApp((s) => s.lock);
  const strip = useRef<HTMLDivElement>(null);

  return (
    <header className="titlebar">
      <div className="titlebar-brand">
        <Logo size={22} />
      </div>
      <IconButton className="no-drag" icon={<PanelLeft size={16} />} label="Show or hide the folder list" size="sm" active={sidebarVisible} onClick={() => useApp.getState().set({ sidebarVisible: !sidebarVisible })} />
      <div
        ref={strip}
        className="tabstrip"
        role="tablist"
        onWheel={(event) => {
          if (strip.current && event.deltaY) strip.current.scrollLeft += event.deltaY;
        }}
      >
        <HomeTab />
        {tabs.map((tab) => (
          <TabItem key={tab.id} tab={tab} active={tab.id === activeTabId} />
        ))}
        <IconButton className="no-drag tab-new" icon={<Plus size={16} />} label="New message" size="sm" onClick={() => void compose('new', null)} />
      </div>
      <div className="titlebar-drag" />
      <IconButton className="no-drag" icon={<Lock size={15} />} label="Lock the vault" size="sm" onClick={lock} />
      <div className="titlebar-controls" />
    </header>
  );
}
