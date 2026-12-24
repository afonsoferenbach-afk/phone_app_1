import { type KeyboardEvent, type MouseEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { TOUCH, useMedia } from '../lib/device.ts';
import { closeDialog, closeMenu, closeToast, type MenuRequest, type Question, type Toast, useOverlays } from '../lib/overlays.ts';
import { Button } from './ui.tsx';

/** Everything that appears on top of the app. */
export function Overlays() {
  const { menu, question, toast, dialog } = useOverlays();
  return (
    <>
      {dialog}
      {menu && <Menu request={menu} />}
      {question && <Ask question={question} />}
      <div className="toast-place" role="status" aria-live="polite">
        {toast && <ToastBox key={toast.id} toast={toast} />}
      </div>
    </>
  );
}

/**
 * A window on top of the page. Uses the browser's own dialog, which takes care of focus and the Escape key.
 * The part marked with `data-first` gets the focus. React's own `autoFocus` comes too early, before the window is open.
 */
export function Modal({ className = '', label, onClose, children }: { className?: string; label: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.showModal();
    dialog.querySelector<HTMLElement>('[data-first]')?.focus();
    return () => dialog.close();
  }, []);
  const onClick = (event: MouseEvent): void => {
    if (event.target === ref.current) onClose();
  };
  return (
    <dialog
      ref={ref}
      className={`modal ${className}`}
      aria-label={label}
      onClick={onClick}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      {children}
    </dialog>
  );
}

function Ask({ question }: { question: Question }) {
  return (
    <Modal className="ask" label={question.title} onClose={() => question.answer(false)}>
      <div className="modal-box">
        <h2>{question.title}</h2>
        {question.text && <p>{question.text}</p>}
        <div className="modal-buttons">
          {/* Pressing Enter once too often must not delete anything. */}
          <Button kind="quiet" onClick={() => question.answer(false)} data-first={question.danger || undefined}>
            {question.cancel ?? 'Cancel'}
          </Button>
          <Button kind={question.danger ? 'danger' : 'primary'} onClick={() => question.answer(true)} data-first={!question.danger || undefined}>
            {question.confirm}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function Menu({ request }: { request: MenuRequest }) {
  const touch = useMedia(TOUCH);
  const ref = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  const opener = useRef(document.activeElement as HTMLElement | null);
  const openedAt = useRef(Date.now());
  /** A new touch began after the menu had opened. */
  const touched = useRef(false);

  useLayoutEffect(() => {
    const menu = ref.current;
    if (!menu) return;
    if (!touch) {
      const { width, height } = menu.getBoundingClientRect();
      const left = Math.max(8, Math.min(request.at.x, window.innerWidth - width - 8));
      const below = request.at.y + height <= window.innerHeight - 8;
      const top = below ? request.at.y : Math.max(8, request.at.y - height);
      setPlace({ left, top });
    }
  }, [request, touch]);

  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true });
    const before = opener.current;
    return () => {
      if (!touch && before?.isConnected) before.focus({ preventScroll: true });
    };
  }, [request, touch]);

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      event.stopPropagation();
      closeMenu();
      return;
    }
    const step = ['ArrowDown', 'ArrowRight'].includes(event.key) ? 1 : ['ArrowUp', 'ArrowLeft'].includes(event.key) ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const items = [...(ref.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    items[(at + step + items.length) % items.length]?.focus();
  };

  // The finger that opened the menu with a long press is still down. Lifting it must not choose or close anything.
  // A click without any finger comes from a keyboard or a screen reader.
  const isStray = (event: MouseEvent): boolean => touch && !touched.current && event.detail > 0 && Date.now() - openedAt.current < 1000;

  return (
    <div
      className={touch ? 'menu-layer sheet' : 'menu-layer'}
      onPointerDownCapture={() => (touched.current = true)}
      onClick={(event) => !isStray(event) && closeMenu()}
      onContextMenu={(event) => {
        event.preventDefault();
        if (!touch) closeMenu();
      }}
    >
      <div
        ref={ref}
        className="menu"
        role="menu"
        // Invisible until its place is known. With `visibility`, it couldn't take the focus.
        style={touch ? undefined : (place ?? { opacity: 0, left: 0, top: 0 })}
        onKeyDown={onKeyDown}
        onClick={(event) => event.stopPropagation()}
      >
        {request.header}
        {request.items.map((item) => (
          <button
            key={item.label}
            type="button"
            role="menuitem"
            className={item.danger ? 'menu-item danger' : 'menu-item'}
            onClick={(event) => {
              if (isStray(event)) return;
              closeMenu();
              item.onSelect();
            }}
          >
            {item.icon && <item.icon size={20} strokeWidth={1.8} aria-hidden />}
            {item.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function ToastBox({ toast }: { toast: Toast }) {
  useEffect(() => {
    const timer = setTimeout(() => closeToast(toast.id), 3500 + Math.min(6000, toast.text.length * 45));
    return () => clearTimeout(timer);
  }, [toast]);
  return (
    <div className="toast">
      <span>{toast.text}</span>
      {toast.action && (
        <button
          type="button"
          onClick={() => {
            closeToast(toast.id);
            toast.action?.run();
          }}
        >
          {toast.action.label}
        </button>
      )}
    </div>
  );
}

/** A window for a dialog opened with `openDialog`. */
export function DialogBox({ title, className = '', children, footer }: { title: string; className?: string; children: ReactNode; footer?: ReactNode }) {
  return (
    <Modal label={title} onClose={closeDialog} className={className}>
      <div className="modal-box">
        <h2>{title}</h2>
        <div className="modal-scroll">{children}</div>
        <div className="modal-buttons">{footer ?? <Button onClick={closeDialog}>Close</Button>}</div>
      </div>
    </Modal>
  );
}
