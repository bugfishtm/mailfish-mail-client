/*
 * Mailfish – shared interface building blocks.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { AlertTriangle, Check, CheckCircle2, Eye, EyeOff, Info, Loader2, X, XCircle } from 'lucide-react';
import {
  forwardRef,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { useApp, type MenuItem } from '../store';
import { colorFor, isHexColor } from '../theme';
import { cx, initials } from '../util';

/* ------------------------------------------------------------------ */
/* Buttons                                                              */
/* ------------------------------------------------------------------ */

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'default' | 'primary' | 'ghost' | 'danger';
  size?: 'sm' | 'md' | 'lg';
  icon?: ReactNode;
  loading?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button({ variant = 'default', size = 'md', icon, loading, className, children, disabled, type = 'button', ...rest }, ref) {
  return (
    <button ref={ref} type={type} className={cx('btn', `btn-${variant}`, `btn-${size}`, className)} disabled={disabled || loading} {...rest}>
      {loading ? <Loader2 className="spin" size={15} /> : icon}
      {children != null && <span>{children}</span>}
    </button>
  );
});

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon: ReactNode;
  label: string;
  active?: boolean;
  size?: 'sm' | 'md';
  danger?: boolean;
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton({ icon, label, active, size = 'md', danger, className, type = 'button', ...rest }, ref) {
  return (
    <button ref={ref} type={type} title={label} aria-label={label} className={cx('icon-btn', `icon-btn-${size}`, active && 'is-active', danger && 'is-danger', className)} {...rest}>
      {icon}
    </button>
  );
});

/* ------------------------------------------------------------------ */
/* Inputs                                                               */
/* ------------------------------------------------------------------ */

interface TextInputProps extends InputHTMLAttributes<HTMLInputElement> {
  leading?: ReactNode;
  trailing?: ReactNode;
  invalid?: boolean;
  mono?: boolean;
}

export const TextInput = forwardRef<HTMLInputElement, TextInputProps>(function TextInput({ leading, trailing, invalid, mono, className, spellCheck = false, autoComplete = 'off', ...rest }, ref) {
  return (
    <div className={cx('input', invalid && 'is-invalid', rest.disabled && 'is-disabled', className)}>
      {leading && <span className="input-adornment">{leading}</span>}
      <input ref={ref} spellCheck={spellCheck} autoComplete={autoComplete} className={cx(mono && 'mono')} {...rest} />
      {trailing && <span className="input-adornment">{trailing}</span>}
    </div>
  );
});

export const PasswordInput = forwardRef<HTMLInputElement, TextInputProps>(function PasswordInput(props, ref) {
  const [visible, setVisible] = useState(false);
  return (
    <TextInput
      ref={ref}
      {...props}
      type={visible ? 'text' : 'password'}
      autoComplete="off"
      trailing={
        <button type="button" className="input-action" tabIndex={-1} title={visible ? 'Hide' : 'Show'} onClick={() => setVisible((v) => !v)}>
          {visible ? <EyeOff size={15} /> : <Eye size={15} />}
        </button>
      }
    />
  );
});

export const TextArea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement> & { mono?: boolean }>(function TextArea({ mono, className, spellCheck = false, ...rest }, ref) {
  return <textarea ref={ref} spellCheck={spellCheck} className={cx('textarea', mono && 'mono', className)} {...rest} />;
});

export function Select({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <div className={cx('select', className)}>
      <select {...rest}>{children}</select>
    </div>
  );
}

export function NumberInput({ value, onChange, min, max, step = 1, suffix, ...rest }: Omit<TextInputProps, 'value' | 'onChange'> & { value: number; onChange: (value: number) => void; suffix?: string }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = (raw: string) => {
    let next = Number(raw.replace(',', '.'));
    if (!Number.isFinite(next)) next = value;
    if (typeof min === 'number') next = Math.max(min, next);
    if (typeof max === 'number') next = Math.min(max, next);
    setText(String(next));
    if (next !== value) onChange(next);
  };
  return (
    <TextInput
      {...rest}
      className={cx('input-number', rest.className)}
      inputMode="decimal"
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={(e) => commit(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit((e.target as HTMLInputElement).value);
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          const delta = (e.key === 'ArrowUp' ? 1 : -1) * Number(step);
          commit(String(Math.round((Number(text) + delta) * 1000) / 1000));
        }
      }}
      trailing={suffix ? <span className="input-suffix">{suffix}</span> : undefined}
    />
  );
}

export function Toggle({ checked, onChange, disabled, label }: { checked: boolean; onChange: (value: boolean) => void; disabled?: boolean; label?: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} className={cx('toggle', checked && 'is-on')} onClick={() => onChange(!checked)}>
      <span className="toggle-knob" />
    </button>
  );
}

export function Checkbox({ checked, onChange, children, disabled, indeterminate }: { checked: boolean; onChange: (value: boolean) => void; children?: ReactNode; disabled?: boolean; indeterminate?: boolean }) {
  return (
    <label className={cx('checkbox', disabled && 'is-disabled')}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className={cx('checkbox-box', (checked || indeterminate) && 'is-checked')}>{indeterminate && !checked ? <span className="checkbox-dash" /> : checked ? <Check size={12} strokeWidth={3} /> : null}</span>
      {children != null && <span className="checkbox-label">{children}</span>}
    </label>
  );
}

export function Segmented<T extends string>({ value, onChange, options, size = 'md' }: { value: T; onChange: (value: T) => void; options: { value: T; label: ReactNode; title?: string }[]; size?: 'sm' | 'md' }) {
  return (
    <div className={cx('segmented', `segmented-${size}`)} role="radiogroup">
      {options.map((option) => (
        <button key={option.value} type="button" role="radio" aria-checked={option.value === value} title={option.title} className={cx(option.value === value && 'is-active')} onClick={() => onChange(option.value)}>
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function ColorInput({ value, onChange, allowEmpty, placeholder }: { value: string; onChange: (value: string) => void; allowEmpty?: boolean; placeholder?: string }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const valid = isHexColor(text) || (allowEmpty && text === '');
  return (
    <div className="color-input">
      <label className="color-swatch" style={{ background: isHexColor(value) ? value : 'transparent' }}>
        <input
          type="color"
          value={isHexColor(value) ? value : '#000000'}
          onChange={(e) => {
            setText(e.target.value);
            onChange(e.target.value);
          }}
        />
      </label>
      <TextInput
        mono
        value={text}
        placeholder={placeholder ?? '#rrggbb'}
        invalid={!valid}
        maxLength={7}
        onChange={(e) => {
          const next = e.target.value.trim();
          setText(next);
          if (isHexColor(next) || (allowEmpty && next === '')) onChange(next);
        }}
      />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Layout helpers                                                       */
/* ------------------------------------------------------------------ */

export function Field({ label, hint, error, children, className }: { label?: ReactNode; hint?: ReactNode; error?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={cx('field', className)}>
      {label && <div className="field-label">{label}</div>}
      {children}
      {error ? <div className="field-error">{error}</div> : hint ? <div className="field-hint">{hint}</div> : null}
    </div>
  );
}

/** A settings line: text on the left, the control on the right. */
export function Row({ title, description, children, stacked }: { title: ReactNode; description?: ReactNode; children?: ReactNode; stacked?: boolean }) {
  return (
    <div className={cx('row', stacked && 'row-stacked')}>
      <div className="row-text">
        <div className="row-title">{title}</div>
        {description && <div className="row-description">{description}</div>}
      </div>
      {children != null && <div className="row-control">{children}</div>}
    </div>
  );
}

export function Section({ title, description, children, actions }: { title?: ReactNode; description?: ReactNode; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="section">
      {(title || actions) && (
        <header className="section-header">
          <div>
            {title && <h3>{title}</h3>}
            {description && <p>{description}</p>}
          </div>
          {actions && <div className="section-actions">{actions}</div>}
        </header>
      )}
      <div className="section-body">{children}</div>
    </section>
  );
}

export function Spinner({ size = 16 }: { size?: number }) {
  return <Loader2 className="spin" size={size} />;
}

export function Badge({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'accent' | 'success' | 'warn' | 'danger' }) {
  return <span className={cx('badge', `badge-${tone}`)}>{children}</span>;
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="kbd">{children}</kbd>;
}

export function EmptyState({ icon, title, children, action }: { icon?: ReactNode; title: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      {icon && <div className="empty-icon">{icon}</div>}
      <div className="empty-title">{title}</div>
      {children && <div className="empty-text">{children}</div>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}

export function Notice({ tone = 'info', children, title }: { tone?: 'info' | 'warn' | 'danger' | 'success'; children: ReactNode; title?: ReactNode }) {
  const icon = tone === 'warn' ? <AlertTriangle size={16} /> : tone === 'danger' ? <XCircle size={16} /> : tone === 'success' ? <CheckCircle2 size={16} /> : <Info size={16} />;
  return (
    <div className={cx('notice', `notice-${tone}`)}>
      <span className="notice-icon">{icon}</span>
      <div>
        {title && <div className="notice-title">{title}</div>}
        <div>{children}</div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Modal                                                                */
/* ------------------------------------------------------------------ */

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

interface ModalProps {
  title: ReactNode;
  icon?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  width?: number;
  /** Fill most of the window (editors). */
  large?: boolean;
  bodyClassName?: string;
  /** Called when Enter is pressed in a single-line input. */
  onSubmit?: () => void;
  dismissable?: boolean;
}

export function Modal({ title, icon, children, footer, onClose, width = 520, large, bodyClassName, onSubmit, dismissable = true }: ModalProps) {
  const ref = useRef<HTMLDivElement>(null);
  const previous = useRef<Element | null>(null);
  const latest = useRef({ onClose, dismissable });
  latest.current = { onClose, dismissable };

  useEffect(() => {
    previous.current = document.activeElement;
    const node = ref.current;
    if (!node) return undefined;
    const usable = ':not([disabled]):not([readonly])';
    const target =
      node.querySelector<HTMLElement>('[data-autofocus]:not([disabled])') ??
      node.querySelector<HTMLElement>(`.modal-body input${usable}, .modal-body textarea${usable}, .modal-body select${usable}`) ??
      node.querySelector<HTMLElement>('.modal-footer .btn-primary:not([disabled])') ??
      node;
    target.focus();
    if (!node.contains(document.activeElement)) node.focus();
    if (target instanceof HTMLInputElement && target.type !== 'checkbox') target.select();

    // Keystrokes must never reach what is behind a dialog (a terminal, for example): the
    // keyboard focus stays inside the topmost dialog, and Escape closes it wherever the focus is.
    const isTop = () => {
      const all = document.querySelectorAll('.modal');
      return all[all.length - 1] === node;
    };
    const floating = (element: Element | null) => !!element?.closest('.menu, .toasts');
    const onFocusIn = (event: FocusEvent) => {
      const to = event.target instanceof Element ? event.target : null;
      if (!isTop() || !to || node.contains(to) || floating(to)) return;
      node.focus();
    };
    const onDocumentKey = (event: KeyboardEvent) => {
      const active = document.activeElement;
      if (!isTop() || node.contains(active) || floating(active)) return;
      if (event.key === 'Escape' && latest.current.dismissable) {
        event.preventDefault();
        event.stopPropagation();
        latest.current.onClose();
        return;
      }
      if (event.key === 'Tab') {
        event.preventDefault();
        node.focus();
      }
    };
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('keydown', onDocumentKey, true);
    return () => {
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('keydown', onDocumentKey, true);
      if (previous.current instanceof HTMLElement && document.contains(previous.current)) previous.current.focus();
    };
  }, []);

  const onKeyDown = (event: ReactKeyboardEvent) => {
    event.stopPropagation();
    if (event.key === 'Escape' && dismissable) {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key === 'Enter' && onSubmit && event.target instanceof HTMLInputElement && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      onSubmit();
      return;
    }
    if (event.key === 'Tab' && ref.current) {
      const items = [...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null);
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  };

  return (
    <div className="modal-overlay" onKeyDown={onKeyDown}>
      <div ref={ref} className={cx('modal', large && 'modal-large')} style={large ? undefined : { width }} role="dialog" aria-modal="true" tabIndex={-1}>
        <header className="modal-header">
          {icon && <span className="modal-icon">{icon}</span>}
          <h2>{title}</h2>
          {dismissable && <IconButton icon={<X size={16} />} label="Close" size="sm" onClick={onClose} />}
        </header>
        <div className={cx('modal-body', bodyClassName)}>{children}</div>
        {footer && <footer className="modal-footer">{footer}</footer>}
      </div>
    </div>
  );
}

export function ModalHost() {
  const modals = useApp((s) => s.modals);
  const closeModal = useApp((s) => s.closeModal);
  return (
    <>
      {modals.map((modal) => (
        <div key={modal.id} className="modal-layer">
          {modal.render(() => closeModal(modal.id))}
        </div>
      ))}
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Context menu                                                         */
/* ------------------------------------------------------------------ */

export function showMenu(event: ReactMouseEvent | MouseEvent | { clientX: number; clientY: number }, items: (MenuItem | false | null | undefined)[]): void {
  if ('preventDefault' in event) {
    event.preventDefault();
    event.stopPropagation();
  }
  const list = items.filter(Boolean) as MenuItem[];
  // Drop separators at the edges and doubled ones.
  const cleaned = list.filter((item, index) => !item.separator || (index > 0 && index < list.length - 1 && !list[index - 1].separator));
  if (cleaned.length) useApp.getState().showMenu({ x: event.clientX, y: event.clientY, items: cleaned });
}

/** Opens a menu below (or above) a button. */
export function showMenuAt(element: HTMLElement, items: (MenuItem | false | null | undefined)[]): void {
  const rect = element.getBoundingClientRect();
  showMenu({ clientX: rect.left, clientY: rect.bottom + 4 }, items);
}

export function MenuHost() {
  const menu = useApp((s) => s.menu);
  const close = () => useApp.getState().showMenu(null);
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const [index, setIndex] = useState(-1);

  useLayoutEffect(() => {
    if (!menu || !ref.current) {
      setPosition(null);
      return;
    }
    const rect = ref.current.getBoundingClientRect();
    const left = Math.max(6, Math.min(menu.x, window.innerWidth - rect.width - 6));
    const top = menu.y + rect.height > window.innerHeight - 6 ? Math.max(6, menu.y - rect.height) : menu.y;
    setPosition({ left, top });
    setIndex(-1);
  }, [menu]);

  // The menu is hidden until it has its place, and a hidden element cannot take the focus:
  // the keyboard reaches it only once it is shown.
  useLayoutEffect(() => {
    if (position) ref.current?.focus();
  }, [position]);

  useEffect(() => {
    if (!menu) return;
    const onDown = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) close();
    };
    // Escape closes the menu wherever the focus is.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('blur', close);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('blur', close);
      window.removeEventListener('resize', close);
    };
  }, [menu]);

  if (!menu) return null;
  const usable = menu.items.map((item, i) => (!item.separator && !item.disabled ? i : -1)).filter((i) => i >= 0);
  const run = (item: MenuItem) => {
    if (item.disabled || item.separator) return;
    close();
    item.onClick?.();
  };
  const onKeyDown = (event: ReactKeyboardEvent) => {
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!usable.length) return;
      const at = usable.indexOf(index);
      const next = event.key === 'ArrowDown' ? (at + 1) % usable.length : (at - 1 + usable.length) % usable.length;
      setIndex(usable[at < 0 && event.key === 'ArrowUp' ? usable.length - 1 : next]);
    } else if (event.key === 'Enter' && index >= 0) {
      event.preventDefault();
      run(menu.items[index]);
    }
  };

  return (
    <div ref={ref} className="menu" tabIndex={-1} style={{ left: position?.left ?? menu.x, top: position?.top ?? menu.y, visibility: position ? 'visible' : 'hidden' }} onKeyDown={onKeyDown} onContextMenu={(e) => e.preventDefault()}>
      {menu.items.map((item, i) =>
        item.separator ? (
          <div key={i} className="menu-separator" />
        ) : (
          <button key={i} type="button" className={cx('menu-item', item.danger && 'is-danger', i === index && 'is-focused')} disabled={item.disabled} onMouseEnter={() => setIndex(i)} onClick={() => run(item)}>
            <span className="menu-icon">{item.checked ? <Check size={14} /> : item.icon}</span>
            <span className="menu-label">{item.label}</span>
            {item.shortcut && <span className="menu-shortcut">{item.shortcut}</span>}
          </button>
        ),
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Toasts                                                               */
/* ------------------------------------------------------------------ */

export function ToastHost() {
  const toasts = useApp((s) => s.toasts);
  const dismiss = useApp((s) => s.dismissToast);
  if (!toasts.length) return null;
  return (
    <div className="toasts">
      {toasts.map((toast) => (
        <div key={toast.id} className={cx('toast', `toast-${toast.kind}`)} role="status">
          <span className="toast-icon">
            {toast.kind === 'success' ? <CheckCircle2 size={16} /> : toast.kind === 'error' ? <XCircle size={16} /> : toast.kind === 'warn' ? <AlertTriangle size={16} /> : <Info size={16} />}
          </span>
          <span className="toast-text">{toast.message}</span>
          {toast.action && (
            <button
              type="button"
              className="toast-action"
              onClick={() => {
                dismiss(toast.id);
                toast.action?.run();
              }}
            >
              {toast.action.label}
            </button>
          )}
          <button type="button" className="toast-close" onClick={() => dismiss(toast.id)} aria-label="Dismiss">
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Brand                                                                */
/* ------------------------------------------------------------------ */

/** The Mailfish mark: a fish whose body is an envelope. */
export function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg className="logo" width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <rect x="2" y="2" width="60" height="60" rx="15" fill="var(--logo-bg, #0d1117)" stroke="var(--accent)" strokeOpacity="0.55" strokeWidth="2" />
      <g fill="none" stroke="var(--accent)" strokeWidth="4.5" strokeLinecap="round" strokeLinejoin="round">
        <polyline points="9,22 19,32 9,42" />
        <rect x="19" y="20" width="36" height="24" rx="4" />
        <polyline points="21,23 37,34.5 53,23" />
      </g>
    </svg>
  );
}

/** A round picture for a person: the contact photo, else the initials on a colour of their own. */
export function Avatar({ name, address, size = 32, photo }: { name: string; address?: string; size?: number; photo?: string | null }) {
  const label = name.trim() || address || '?';
  if (photo) return <img className="avatar" src={photo} width={size} height={size} alt="" draggable={false} />;
  return (
    <span className="avatar" style={{ width: size, height: size, fontSize: Math.round(size * 0.4), background: colorFor((address || label).toLowerCase()) }} aria-hidden="true">
      {initials(label)}
    </span>
  );
}
