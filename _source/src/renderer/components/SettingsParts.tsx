/*
 * Mailfish – small building blocks shared by the pages of the settings.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import type { ReactNode } from 'react';
import { reportError } from '../dialogs';
import { app } from '../store';
import { cx } from '../util';

/** Shows another page of the settings. */
export function goTo(page: string): void {
  app().set({ settingsPage: page });
}

/** Runs something that talks to the main process; a failure becomes an error message. */
export async function guard<T>(run: () => Promise<T>): Promise<T | undefined> {
  try {
    return await run();
  } catch (err) {
    reportError(err);
    return undefined;
  }
}

/** The text of a piece of HTML, for previews. Nothing of the HTML is ever inserted into the page. */
export function plainText(html: string, max = 240): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  for (const br of doc.body.querySelectorAll('br')) br.replaceWith('\n');
  for (const block of doc.body.querySelectorAll('div, p, li, tr, h1, h2, h3, h4, blockquote, pre')) block.append('\n');
  const text = (doc.body.textContent ?? '')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

export function LinkButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" className="link-button" onClick={onClick}>
      {children}
    </button>
  );
}

/** One entry of a list: icon, title, a line below, an optional preview and its buttons. */
export function Item({ icon, title, sub, preview, actions, className, onOpen }: { icon?: ReactNode; title: ReactNode; sub?: ReactNode; preview?: ReactNode; actions?: ReactNode; className?: string; onOpen?: () => void }) {
  return (
    <div className={cx('set-item', className)}>
      {icon && <span className="set-item-icon">{icon}</span>}
      <div className="set-item-main" onDoubleClick={onOpen}>
        <div className="set-item-title">{title}</div>
        {sub && <div className="set-item-sub">{sub}</div>}
        {preview && <div className="set-item-preview">{preview}</div>}
      </div>
      {actions && <div className="set-item-actions">{actions}</div>}
    </div>
  );
}
