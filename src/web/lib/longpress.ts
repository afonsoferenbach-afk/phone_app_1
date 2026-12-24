import { type MouseEvent, type PointerEvent, useEffect, useRef } from 'react';

interface Point {
  x: number;
  y: number;
}

/**
 * Opens a menu with a right click, or by holding a finger down. iPhones never send a "context menu" event,
 * so the long press is measured here.
 */
export function useLongPress(open: (at: Point) => void) {
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const start = useRef<Point | null>(null);
  /** The click that follows a long press must not also open what is under the finger. */
  const swallow = useRef(false);
  const latest = useRef(open);
  latest.current = open;

  const cancel = (): void => {
    clearTimeout(timer.current);
    start.current = null;
  };
  useEffect(() => cancel, []);

  return {
    onPointerDown: (event: PointerEvent): void => {
      swallow.current = false;
      if (event.pointerType === 'mouse' || !event.isPrimary) return;
      const at = { x: event.clientX, y: event.clientY };
      start.current = at;
      clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        start.current = null;
        swallow.current = true;
        latest.current(at);
      }, 450);
    },
    onPointerMove: (event: PointerEvent): void => {
      if (start.current && Math.hypot(event.clientX - start.current.x, event.clientY - start.current.y) > 10) cancel();
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onContextMenu: (event: MouseEvent): void => {
      event.preventDefault();
      if (swallow.current) return;
      // Android sends this event itself, a moment before the timer would.
      if (start.current) swallow.current = true;
      cancel();
      latest.current({ x: event.clientX, y: event.clientY });
    },
    onClickCapture: (event: MouseEvent): void => {
      if (!swallow.current) return;
      swallow.current = false;
      event.preventDefault();
      event.stopPropagation();
    },
  };
}
