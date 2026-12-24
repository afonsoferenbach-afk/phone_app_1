import { ArrowLeft, ChevronRight, LoaderCircle, type LucideIcon, X } from 'lucide-react';
import {
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type Ref,
  type TextareaHTMLAttributes,
  useId,
  useLayoutEffect,
  useRef,
} from 'react';
import { AVATAR_COLORS } from '../../shared/text.ts';
import type { Avatar as AvatarData } from '../../shared/types.ts';
import { goBack, type Route } from '../lib/router.ts';

/** Small building blocks used all over the app. */

export function Avatar({ avatar, size = 48, badge }: { avatar: AvatarData | null; size?: number; badge?: ReactNode }) {
  const color = (avatar?.color ?? 10) % AVATAR_COLORS;
  const text = avatar?.text ?? '';
  // One emoji can be larger than two letters.
  const letters = /^[\p{L}\p{N}+]+$/u.test(text);
  return (
    <span className="avatar" data-color={color} style={{ width: size, height: size, fontSize: size * (letters ? 0.4 : 0.52) }} aria-hidden>
      {avatar?.fileId ? <img src={`/api/files/${avatar.fileId}`} alt="" draggable={false} /> : text}
      {badge}
    </span>
  );
}

export function IconButton({
  icon: Icon,
  label,
  size = 22,
  className = '',
  ...rest
}: { icon: LucideIcon; label: string; size?: number } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className={`icon-button ${className}`} aria-label={label} title={label} {...rest}>
      <Icon size={size} strokeWidth={1.9} aria-hidden />
    </button>
  );
}

export function Button({
  kind = 'primary',
  busy = false,
  icon: Icon,
  children,
  className = '',
  disabled,
  ...rest
}: { kind?: 'primary' | 'quiet' | 'danger'; busy?: boolean; icon?: LucideIcon } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className={`button ${kind} ${className}`} disabled={disabled || busy} aria-busy={busy} {...rest}>
      {busy ? <Spinner size={18} /> : Icon && <Icon size={18} aria-hidden />}
      {children}
    </button>
  );
}

export function Spinner({ size = 24 }: { size?: number }) {
  return <LoaderCircle size={size} className="spinner" aria-hidden />;
}

export function Loading({ label = 'Loading…' }: { label?: string }) {
  return (
    <div className="loading" role="status">
      <Spinner />
      <span>{label}</span>
    </div>
  );
}

/** A screen in the left column, or the whole screen on a phone. */
export function Panel({
  title,
  back,
  actions,
  footer,
  children,
  className = '',
  onBack,
  close = false,
}: {
  title: ReactNode;
  /** Where "back" leads when there is nothing to go back to. Leave it out for main screens. */
  back?: Partial<Route>;
  onBack?: () => void;
  /** Shows a cross instead of an arrow. */
  close?: boolean;
  actions?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const canGoBack = back !== undefined || onBack !== undefined;
  return (
    <section className={`panel ${className}`}>
      <header className={canGoBack ? 'panel-head with-back' : 'panel-head'}>
        {canGoBack && (
          <IconButton icon={close ? X : ArrowLeft} label={close ? 'Close' : 'Back'} onClick={() => (onBack ? onBack() : goBack(back ?? {}))} />
        )}
        <h1>{title}</h1>
        {actions && <div className="panel-actions">{actions}</div>}
      </header>
      <div className="panel-body">{children}</div>
      {footer && <footer className="panel-foot">{footer}</footer>}
    </section>
  );
}

/** One line in a list: picture or icon, text, and something on the right. */
export function Row({
  icon: Icon,
  picture,
  title,
  text,
  end,
  onClick,
  danger = false,
  arrow = false,
  disabled = false,
  current = false,
}: {
  icon?: LucideIcon;
  picture?: ReactNode;
  title: ReactNode;
  text?: ReactNode;
  end?: ReactNode;
  onClick?: () => void;
  danger?: boolean;
  arrow?: boolean;
  disabled?: boolean;
  current?: boolean;
}) {
  const content = (
    <>
      {Icon && (
        <span className="row-icon">
          <Icon size={22} strokeWidth={1.8} aria-hidden />
        </span>
      )}
      {picture}
      <span className="row-main">
        <span className="row-title">{title}</span>
        {text !== undefined && text !== '' && <span className="row-text">{text}</span>}
      </span>
      {end !== undefined && <span className="row-end">{end}</span>}
      {arrow && <ChevronRight size={18} className="row-arrow" aria-hidden />}
    </>
  );
  const className = `row${danger ? ' danger' : ''}${current ? ' current' : ''}`;
  return onClick ? (
    <button type="button" className={className} onClick={onClick} disabled={disabled}>
      {content}
    </button>
  ) : (
    <div className={className}>{content}</div>
  );
}

export function Section({ title, hint, children }: { title?: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="section">
      {title && <h2>{title}</h2>}
      <div className="section-body">{children}</div>
      {hint && <p className="hint">{hint}</p>}
    </div>
  );
}

export function Switch({ label, text, checked, onChange }: { label: string; text?: ReactNode; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="row switch-row">
      <span className="row-main">
        <span className="row-title">{label}</span>
        {text && <span className="row-text">{text}</span>}
      </span>
      <input type="checkbox" role="switch" className="switch" checked={checked} onChange={(event) => onChange(event.target.checked)} />
    </label>
  );
}

export function Choices<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string; text?: string }[];
  onChange: (value: T) => void;
}) {
  const name = useId();
  return (
    <div className="choices" role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <label key={option.value} className="row choice">
          <input type="radio" name={name} checked={option.value === value} onChange={() => onChange(option.value)} />
          <span className="row-main">
            <span className="row-title">{option.label}</span>
            {option.text && <span className="row-text">{option.text}</span>}
          </span>
        </label>
      ))}
    </div>
  );
}

export function Field({ label, hint, error, children }: { label: ReactNode; hint?: ReactNode; error?: string | null; children: ReactNode }) {
  return (
    <div className="field">
      <label>
        <span className="field-label">{label}</span>
        {children}
      </label>
      {error ? <p className="field-error">{error}</p> : hint && <p className="hint">{hint}</p>}
    </div>
  );
}

export function TextInput(props: InputHTMLAttributes<HTMLInputElement> & { ref?: Ref<HTMLInputElement> }) {
  return <input type="text" autoComplete="off" className="input" {...props} />;
}

/** A text box that grows with its contents. */
export function TextArea({ value, minRows = 3, ...rest }: { value: string; minRows?: number } & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const area = ref.current;
    if (!area) return;
    area.style.height = 'auto';
    area.style.height = `${area.scrollHeight + 2}px`;
  }, [value]);
  return <textarea ref={ref} className="input" rows={minRows} value={value} {...rest} />;
}

export function Empty({ icon: Icon, title, children }: { icon?: LucideIcon; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      {Icon && <Icon size={44} strokeWidth={1.3} aria-hidden />}
      <h2>{title}</h2>
      {children && <div className="empty-text">{children}</div>}
    </div>
  );
}
