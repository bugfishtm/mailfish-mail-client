/*
 * Mailfish – the folders of an account as a tree, in the order the user gave them.
 * Pure functions, used by the folder list, the folder picker and the tests.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import type { FolderInfo, SpecialRole } from './types';

const ROLE_NAMES: Record<SpecialRole, string> = { inbox: 'Inbox', sent: 'Sent', drafts: 'Drafts', trash: 'Trash', junk: 'Junk', archive: 'Archive' };
const ROLE_ORDER: SpecialRole[] = ['inbox', 'drafts', 'sent', 'archive', 'junk', 'trash'];

/** Special folders get the same name everywhere, whatever the server calls them. */
export function folderLabel(folder: Pick<FolderInfo, 'role' | 'name'>): string {
  return folder.role ? ROLE_NAMES[folder.role] : folder.name;
}

export interface FolderNode {
  folder: FolderInfo;
  /** Path of the folder this one is shown below; null at the top. */
  shownIn: string | null;
  depth: number;
  children: FolderNode[];
}

/**
 * Special folders first, then the rest by name – unless the user arranged them: `order` lists the paths of folders
 * that have a place of their own. Only the order among folders with the same parent counts; what is not listed follows.
 */
export function buildFolderTree(folders: FolderInfo[], order: string[] = []): FolderNode[] {
  const byPath = new Map<string, FolderNode>();
  for (const folder of folders) byPath.set(folder.path, { folder, shownIn: null, depth: 0, children: [] });
  const roots: FolderNode[] = [];
  for (const node of byPath.values()) {
    const parent = node.folder.parent ? byPath.get(node.folder.parent) : undefined;
    // Special folders are always at hand, wherever the server keeps them.
    if (parent && parent !== node && !node.folder.role) {
      node.shownIn = parent.folder.path;
      parent.children.push(node);
    } else roots.push(node);
  }
  const place = new Map(order.map((path, i) => [path, i]));
  const rank = (node: FolderNode): number => (node.folder.role ? ROLE_ORDER.indexOf(node.folder.role) : 99);
  const compare = (a: FolderNode, b: FolderNode): number => {
    const pa = place.get(a.folder.path) ?? Infinity;
    const pb = place.get(b.folder.path) ?? Infinity;
    if (pa !== pb) return pa < pb ? -1 : 1;
    return rank(a) - rank(b) || folderLabel(a.folder).localeCompare(folderLabel(b.folder), undefined, { sensitivity: 'base', numeric: true });
  };
  const walk = (nodes: FolderNode[], depth: number): void => {
    nodes.sort(compare);
    for (const node of nodes) {
      node.depth = depth;
      walk(node.children, depth + 1);
    }
  };
  walk(roots, 0);
  return roots;
}

/** The tree from top to bottom, as it is read. */
export function flattenTree(nodes: FolderNode[]): FolderNode[] {
  return nodes.flatMap((node) => [node, ...flattenTree(node.children)]);
}

/** The folders shown on the same level as this one, itself included, from top to bottom. */
export function siblingsOf(tree: FolderNode[], path: string): FolderNode[] {
  if (tree.some((node) => node.folder.path === path)) return tree;
  for (const node of tree) {
    const found = siblingsOf(node.children, path);
    if (found.length) return found;
  }
  return [];
}

/** Puts a folder in front of one of its siblings (or at the end) and returns the new order of the account. */
export function placeFolder(order: string[], siblings: string[], path: string, before: string | null): string[] {
  const level = siblings.filter((p) => p !== path);
  const at = before === null ? -1 : level.indexOf(before);
  level.splice(at < 0 ? level.length : at, 0, path);
  const moved = new Set(level);
  return [...order.filter((p) => !moved.has(p)), ...level];
}

/** True for the folder itself and everything below it. */
export function isWithin(path: string, folder: string, delimiter: string): boolean {
  return path === folder || (delimiter !== '' && path.startsWith(folder + delimiter));
}

/** What a path is called after a folder was renamed or moved. */
export function renamedPath(path: string, from: string, to: string, delimiter: string): string {
  return isWithin(path, from, delimiter) ? to + path.slice(from.length) : path;
}

/** Whether a folder may be moved into another one (null = to the top level) of the same account. */
export function canMoveInto(folder: FolderInfo, target: FolderInfo | null): boolean {
  // Special folders stay where the mail server and other mail programs look for them.
  if (folder.role) return false;
  if (!target) return folder.parent !== '';
  if (target.accountId !== folder.accountId || target.path === folder.parent) return false;
  if (isWithin(target.path, folder.path, folder.delimiter)) return false;
  return target.delimiter !== '' && !target.flags.some((flag) => /^\\(noinferiors|nonexistent)$/i.test(flag));
}

/** Unread and read messages of an account. Junk and trash do not count: nobody waits for them. */
export function accountCounts(folders: FolderInfo[]): { unread: number; read: number; total: number } {
  let unread = 0;
  let total = 0;
  for (const folder of folders) {
    // "All mail" of some providers holds every message a second time.
    if (!folder.selectable || folder.role === 'junk' || folder.role === 'trash' || folder.flags.some((flag) => flag.toLowerCase() === '\\all')) continue;
    unread += folder.unread;
    total += folder.total;
  }
  return { unread, read: Math.max(0, total - unread), total };
}

/**
 * Finds the folder a filter rule names. Rules are often written for several accounts or brought along from another
 * program, while servers separate folder names differently ("Work/Bills", "Work.Bills", "INBOX.Work.Bills").
 */
export function findFolderPath(folders: Iterable<Pick<FolderInfo, 'path' | 'delimiter'>>, wanted: string): string | null {
  const list = [...folders];
  if (list.some((f) => f.path === wanted)) return wanted;
  const parts = (path: string, delimiter: string): string => {
    const names = (delimiter ? path.split(delimiter) : [path]).map((name) => name.trim().toLowerCase()).filter(Boolean);
    if (names.length > 1 && names[0] === 'inbox') names.shift();
    return names.join('\u001f');
  };
  const key = parts(wanted, '/');
  const found = list.filter((f) => parts(f.path, f.delimiter) === key);
  return found.length === 1 ? found[0].path : null;
}
