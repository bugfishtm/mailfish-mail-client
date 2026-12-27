/*
 * Mailfish – the formatted-text editor used for messages, signatures and text snippets.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 *
 * What is typed here is ordinary HTML in an editable element. Pasted content is cleaned before it
 * is inserted, and the main process sanitises the result once more before anything is stored or sent.
 */
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Eraser,
  Highlighter,
  Image as ImageIcon,
  IndentDecrease,
  IndentIncrease,
  Italic,
  Link as LinkIcon,
  List,
  ListOrdered,
  Minus,
  Palette,
  Quote,
  Strikethrough,
  Type,
  Underline,
} from 'lucide-react';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { askText } from '../dialogs';
import { cx, escapeHtml } from '../util';
import { showMenuAt } from './ui';

export interface RichEditorHandle {
  focus(atStart?: boolean): void;
  getHtml(): string;
  setHtml(html: string): void;
  /** Inserts at the cursor (or at the end when the editor never had the cursor). */
  insertHtml(html: string): void;
  insertText(text: string): void;
  element(): HTMLDivElement | null;
  /** The characters in front of the cursor inside the current text node (for typed shortcuts). */
  textBeforeCaret(max: number): string;
  deleteBeforeCaret(count: number): void;
  isEmpty(): boolean;
}

export interface RichEditorProps {
  initialHtml: string;
  onChange?: (html: string) => void;
  placeholder?: string;
  className?: string;
  spellCheck?: boolean;
  /** full = all tools, compact = the essentials, false = no tool bar. */
  toolbar?: 'full' | 'compact' | false;
  minHeight?: number;
  /** Font of the text, e.g. { fontFamily, fontSize }. */
  contentStyle?: CSSProperties;
  /** Files pasted or dropped into the text. */
  onFiles?: (files: File[]) => void;
  /** Shows the "insert picture" tool. */
  onInsertImage?: () => void;
  onKeyDown?: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  /** More tools at the end of the tool bar. */
  extraTools?: ReactNode;
  autoFocus?: boolean;
}

const ALLOWED_TAGS = new Set([
  'A', 'B', 'I', 'U', 'S', 'EM', 'STRONG', 'STRIKE', 'DEL', 'INS', 'SUB', 'SUP', 'SMALL', 'BIG', 'MARK', 'CODE', 'PRE', 'KBD', 'TT', 'P', 'DIV', 'SPAN', 'BR', 'HR', 'BLOCKQUOTE', 'UL', 'OL', 'LI', 'DL', 'DT', 'DD',
  'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'TD', 'TH', 'CAPTION', 'COLGROUP', 'COL', 'FONT', 'CENTER', 'IMG',
]);
const DROPPED_TAGS = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'FORM', 'INPUT', 'BUTTON', 'SELECT', 'TEXTAREA', 'LINK', 'META', 'BASE', 'HEAD', 'TITLE', 'SVG', 'MATH', 'VIDEO', 'AUDIO', 'NOSCRIPT', 'TEMPLATE', 'CANVAS']);
const ALLOWED_ATTRS = new Set(['href', 'src', 'alt', 'title', 'width', 'height', 'align', 'valign', 'colspan', 'rowspan', 'color', 'face', 'size', 'style', 'border', 'cellpadding', 'cellspacing', 'bgcolor', 'dir', 'lang', 'start', 'type', 'class']);

/** Makes pasted HTML harmless: known tags and attributes only, no scripts, no remote pictures. */
export function cleanHtml(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const walk = (node: Element): void => {
    for (const child of [...node.children]) {
      if (DROPPED_TAGS.has(child.tagName)) {
        child.remove();
        continue;
      }
      walk(child);
      if (!ALLOWED_TAGS.has(child.tagName)) {
        child.replaceWith(...child.childNodes);
        continue;
      }
      for (const attr of [...child.attributes]) {
        const name = attr.name.toLowerCase();
        const value = attr.value.trim();
        if (!ALLOWED_ATTRS.has(name) || name.startsWith('on')) child.removeAttribute(attr.name);
        else if (name === 'href' && !/^(https?:|mailto:|#)/i.test(value)) child.removeAttribute(attr.name);
        else if (name === 'src' && !/^(data:image\/(png|jpeg|gif|webp);|mailfish-view:\/\/draft\/)/i.test(value)) child.remove();
        else if (name === 'style' && /url\s*\(|expression|position\s*:|@import|behavior/i.test(value)) child.removeAttribute(attr.name);
        else if (name === 'class' && value !== 'mf-signature' && value !== 'mf-quote') child.removeAttribute(attr.name);
      }
    }
  };
  walk(doc.body);
  return doc.body.innerHTML;
}

export function textToHtml(text: string): string {
  return escapeHtml(text).replace(/\r?\n/g, '<br>');
}

const COLORS = ['#000000', '#444444', '#888888', '#c0392b', '#e67e22', '#b7950b', '#1e8449', '#117a8b', '#1f5fbf', '#7d3c98'];
const HIGHLIGHTS = ['#fff3a3', '#ffd6a5', '#ffc9c9', '#c8f7c5', '#c5e8ff', '#e3d0ff'];

function ToolButton({ icon, label, active, onClick }: { icon: ReactNode; label: string; active?: boolean; onClick: (event: React.MouseEvent<HTMLButtonElement>) => void }) {
  return (
    <button type="button" className={cx('editor-tool', active && 'is-active')} title={label} aria-label={label} tabIndex={-1} onMouseDown={(event) => event.preventDefault()} onClick={onClick}>
      {icon}
    </button>
  );
}

export const RichEditor = forwardRef<RichEditorHandle, RichEditorProps>(function RichEditor(
  { initialHtml, onChange, placeholder, className, spellCheck = true, toolbar = 'full', minHeight, contentStyle, onFiles, onInsertImage, onKeyDown, extraTools, autoFocus },
  ref,
) {
  const element = useRef<HTMLDivElement>(null);
  const savedRange = useRef<Range | null>(null);
  const [empty, setEmpty] = useState(true);
  const [state, setState] = useState({ bold: false, italic: false, underline: false, strike: false, ul: false, ol: false });
  const latest = useRef({ onChange });
  latest.current = { onChange };

  const checkEmpty = useCallback(() => {
    const node = element.current;
    if (!node) return;
    setEmpty(!node.textContent?.trim() && !node.querySelector('img, hr, table, li'));
  }, []);

  const changed = useCallback(() => {
    checkEmpty();
    latest.current.onChange?.(element.current?.innerHTML ?? '');
  }, [checkEmpty]);

  useEffect(() => {
    const node = element.current;
    if (!node) return;
    node.innerHTML = initialHtml;
    checkEmpty();
    try {
      document.execCommand('styleWithCSS', false, 'true');
      document.execCommand('defaultParagraphSeparator', false, 'div');
    } catch {
      /* older engines */
    }
    if (autoFocus) node.focus();
    // The initial text is set once; later changes come from typing or from setHtml().
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Remember where the cursor was, so that tools and inserted snippets find it again.
  useEffect(() => {
    const onSelection = () => {
      const node = element.current;
      const selection = document.getSelection();
      if (!node || !selection || !selection.rangeCount) return;
      const range = selection.getRangeAt(0);
      if (!node.contains(range.commonAncestorContainer)) return;
      savedRange.current = range.cloneRange();
      try {
        setState({
          bold: document.queryCommandState('bold'),
          italic: document.queryCommandState('italic'),
          underline: document.queryCommandState('underline'),
          strike: document.queryCommandState('strikeThrough'),
          ul: document.queryCommandState('insertUnorderedList'),
          ol: document.queryCommandState('insertOrderedList'),
        });
      } catch {
        /* no state available */
      }
    };
    document.addEventListener('selectionchange', onSelection);
    return () => document.removeEventListener('selectionchange', onSelection);
  }, []);

  const restore = (atStart = false) => {
    const node = element.current;
    if (!node) return;
    node.focus();
    const selection = document.getSelection();
    if (!selection) return;
    if (savedRange.current && node.contains(savedRange.current.commonAncestorContainer) && !atStart) {
      selection.removeAllRanges();
      selection.addRange(savedRange.current);
    } else {
      const range = document.createRange();
      range.selectNodeContents(node);
      range.collapse(atStart || !savedRange.current ? atStart : false);
      selection.removeAllRanges();
      selection.addRange(range);
    }
  };

  const exec = (command: string, value?: string) => {
    restore();
    document.execCommand(command, false, value);
    changed();
  };

  useImperativeHandle(ref, () => ({
    focus: (atStart) => restore(atStart ?? false),
    getHtml: () => element.current?.innerHTML ?? '',
    setHtml: (html) => {
      if (!element.current) return;
      element.current.innerHTML = html;
      savedRange.current = null;
      changed();
    },
    insertHtml: (html) => exec('insertHTML', html),
    insertText: (text) => exec('insertText', text),
    element: () => element.current,
    textBeforeCaret: (max) => {
      const selection = document.getSelection();
      if (!selection || !selection.rangeCount || !selection.isCollapsed) return '';
      const range = selection.getRangeAt(0);
      if (!element.current?.contains(range.startContainer) || range.startContainer.nodeType !== Node.TEXT_NODE) return '';
      return (range.startContainer.textContent ?? '').slice(Math.max(0, range.startOffset - max), range.startOffset);
    },
    deleteBeforeCaret: (count) => {
      const selection = document.getSelection();
      if (!selection || !selection.rangeCount) return;
      const range = selection.getRangeAt(0);
      if (range.startContainer.nodeType !== Node.TEXT_NODE) return;
      const cut = document.createRange();
      cut.setStart(range.startContainer, Math.max(0, range.startOffset - count));
      cut.setEnd(range.startContainer, range.startOffset);
      cut.deleteContents();
      changed();
    },
    isEmpty: () => {
      const node = element.current;
      return !node || (!node.textContent?.trim() && !node.querySelector('img, hr, table'));
    },
  }));

  const addLink = async () => {
    const selection = document.getSelection();
    const selected = selection && !selection.isCollapsed ? selection.toString() : '';
    const url = await askText({ title: 'Insert link', label: 'Web address', placeholder: 'https://', confirmLabel: 'Insert', validate: (v) => (/^(https?:\/\/|mailto:)\S+$/i.test(v.trim()) ? null : 'Enter an address that starts with https:// or mailto:') });
    if (!url) return;
    const href = url.trim();
    if (selected) exec('createLink', href);
    else exec('insertHTML', `<a href="${escapeHtml(href)}">${escapeHtml(href)}</a>`);
  };

  const full = toolbar === 'full';
  return (
    <div className={cx('rich-editor', className)}>
      {toolbar && (
        <div className="editor-toolbar">
          <ToolButton icon={<Bold size={15} />} label="Bold (Ctrl+B)" active={state.bold} onClick={() => exec('bold')} />
          <ToolButton icon={<Italic size={15} />} label="Italic (Ctrl+I)" active={state.italic} onClick={() => exec('italic')} />
          <ToolButton icon={<Underline size={15} />} label="Underline (Ctrl+U)" active={state.underline} onClick={() => exec('underline')} />
          {full && <ToolButton icon={<Strikethrough size={15} />} label="Strike through" active={state.strike} onClick={() => exec('strikeThrough')} />}
          <span className="editor-divider" />
          <ToolButton
            icon={<Type size={15} />}
            label="Text size"
            onClick={(event) =>
              showMenuAt(event.currentTarget, [
                { label: 'Small', onClick: () => exec('fontSize', '2') },
                { label: 'Normal', onClick: () => exec('fontSize', '3') },
                { label: 'Large', onClick: () => exec('fontSize', '5') },
                { label: 'Huge', onClick: () => exec('fontSize', '6') },
                { separator: true },
                { label: 'Heading', onClick: () => exec('formatBlock', 'h2') },
                { label: 'Subheading', onClick: () => exec('formatBlock', 'h3') },
                { label: 'Paragraph', onClick: () => exec('formatBlock', 'div') },
                { label: 'Fixed-width text', onClick: () => exec('formatBlock', 'pre') },
              ])
            }
          />
          <ToolButton
            icon={<Palette size={15} />}
            label="Text colour"
            onClick={(event) => showMenuAt(event.currentTarget, COLORS.map((color) => ({ label: color, icon: <span className="color-dot" style={{ background: color }} />, onClick: () => exec('foreColor', color) })))}
          />
          {full && (
            <ToolButton
              icon={<Highlighter size={15} />}
              label="Highlight"
              onClick={(event) =>
                showMenuAt(event.currentTarget, [
                  ...HIGHLIGHTS.map((color) => ({ label: color, icon: <span className="color-dot" style={{ background: color }} />, onClick: () => exec('hiliteColor', color) })),
                  { separator: true },
                  { label: 'No highlight', onClick: () => exec('hiliteColor', 'transparent') },
                ])
              }
            />
          )}
          <span className="editor-divider" />
          <ToolButton icon={<List size={15} />} label="Bullet list" active={state.ul} onClick={() => exec('insertUnorderedList')} />
          <ToolButton icon={<ListOrdered size={15} />} label="Numbered list" active={state.ol} onClick={() => exec('insertOrderedList')} />
          {full && (
            <>
              <ToolButton icon={<IndentDecrease size={15} />} label="Decrease indent" onClick={() => exec('outdent')} />
              <ToolButton icon={<IndentIncrease size={15} />} label="Increase indent" onClick={() => exec('indent')} />
              <ToolButton icon={<Quote size={15} />} label="Quote" onClick={() => exec('formatBlock', 'blockquote')} />
              <span className="editor-divider" />
              <ToolButton icon={<AlignLeft size={15} />} label="Align left" onClick={() => exec('justifyLeft')} />
              <ToolButton icon={<AlignCenter size={15} />} label="Centre" onClick={() => exec('justifyCenter')} />
              <ToolButton icon={<AlignRight size={15} />} label="Align right" onClick={() => exec('justifyRight')} />
            </>
          )}
          <span className="editor-divider" />
          <ToolButton icon={<LinkIcon size={15} />} label="Insert link" onClick={() => void addLink()} />
          {onInsertImage && <ToolButton icon={<ImageIcon size={15} />} label="Insert picture" onClick={() => onInsertImage()} />}
          {full && <ToolButton icon={<Minus size={15} />} label="Horizontal line" onClick={() => exec('insertHorizontalRule')} />}
          <ToolButton icon={<Eraser size={15} />} label="Remove formatting" onClick={() => exec('removeFormat')} />
          {extraTools && (
            <>
              <span className="editor-divider" />
              {extraTools}
            </>
          )}
        </div>
      )}
      <div
        ref={element}
        className={cx('editor-content', empty && 'is-empty')}
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        spellCheck={spellCheck}
        data-placeholder={placeholder}
        style={{ minHeight, ...contentStyle }}
        onInput={changed}
        onKeyDown={onKeyDown}
        onPaste={(event) => {
          const data = event.clipboardData;
          const files = [...data.files];
          if (files.length && onFiles) {
            event.preventDefault();
            onFiles(files);
            return;
          }
          const html = data.getData('text/html');
          event.preventDefault();
          if (html) document.execCommand('insertHTML', false, cleanHtml(html));
          else document.execCommand('insertText', false, data.getData('text/plain'));
          changed();
        }}
        onDrop={(event) => {
          const files = [...event.dataTransfer.files];
          if (files.length && onFiles) {
            event.preventDefault();
            event.stopPropagation();
            onFiles(files);
            return;
          }
          const html = event.dataTransfer.getData('text/html');
          if (html) {
            event.preventDefault();
            document.execCommand('insertHTML', false, cleanHtml(html));
            changed();
          }
        }}
      />
    </div>
  );
});
