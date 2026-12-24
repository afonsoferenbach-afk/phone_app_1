import { useSyncExternalStore } from 'react';

const agent = navigator.userAgent;

/** iPads say they are Macs. Only their touch screen gives them away. */
const isIpad = /iPad/.test(agent) || (/Macintosh/.test(agent) && navigator.maxTouchPoints > 1);
export const isIos = isIpad || /iPhone|iPod/.test(agent);

/** The name this device gets in the list of linked devices. */
export function deviceName(): string {
  const device = isIpad
    ? 'iPad'
    : /iPhone|iPod/.test(agent)
      ? 'iPhone'
      : /Android/.test(agent)
        ? /Mobile/.test(agent)
          ? 'Android phone'
          : 'Android tablet'
        : /Macintosh/.test(agent)
          ? 'Mac'
          : /Windows/.test(agent)
            ? 'Windows PC'
            : /CrOS/.test(agent)
              ? 'Chromebook'
              : /Linux/.test(agent)
                ? 'Linux computer'
                : 'Device';
  const browser = /Edg(?:e|A|iOS)?\//.test(agent)
    ? 'Edge'
    : /OPR\//.test(agent)
      ? 'Opera'
      : /Firefox|FxiOS/.test(agent)
        ? 'Firefox'
        : /Chrome|CriOS/.test(agent)
          ? 'Chrome'
          : /Safari/.test(agent)
            ? 'Safari'
            : '';
  const app = isStandalone() ? 'app' : browser;
  return app ? `${device} (${app})` : device;
}

/** Opened from the Home Screen instead of in a browser tab. */
export function isStandalone(): boolean {
  return matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
}

const queries = new Map<string, MediaQueryList>();

function media(query: string): MediaQueryList {
  let list = queries.get(query);
  if (!list) queries.set(query, (list = matchMedia(query)));
  return list;
}

export function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (listener) => {
      const list = media(query);
      list.addEventListener('change', listener);
      return () => list.removeEventListener('change', listener);
    },
    () => media(query).matches,
  );
}

/** Same limits as in layout.css. */
export const PHONE = '(max-width: 767px)';
export const WIDE = '(min-width: 1000px)';
export const TOUCH = '(hover: none) and (pointer: coarse)';

export const isPhone = (): boolean => media(PHONE).matches;
export const isTouch = (): boolean => media(TOUCH).matches;

/**
 * Keeps the app exactly as tall as the part of the screen you can see. On an iPhone the keyboard slides
 * over the page and pushes it up, which would hide the header and leave a gap under the text field.
 */
export function followKeyboard(): void {
  const view = window.visualViewport;
  if (!view) return;
  const root = document.documentElement;
  let wasOpen = false;
  const update = (): void => {
    // A pinch zoom also shrinks the visible part. That is not a keyboard.
    const zoomed = view.scale > 1.05;
    const open = !zoomed && window.innerHeight - view.height > 120;
    if (open) {
      root.style.setProperty('--app-height', `${view.height}px`);
      root.style.setProperty('--app-top', `${Math.max(0, view.offsetTop)}px`);
    } else {
      root.style.removeProperty('--app-height');
      root.style.removeProperty('--app-top');
      if (wasOpen) window.scrollTo(0, 0);
    }
    root.classList.toggle('keyboard-open', open);
    wasOpen = open;
  };
  view.addEventListener('resize', update);
  view.addEventListener('scroll', update);
  // Some versions of iOS forget to report that the keyboard is gone.
  window.addEventListener('focusout', () => setTimeout(update, 120));
  update();
}

/** Copies text, also on addresses without https, where the modern way is switched off. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back to the old way.
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.readOnly = true;
  area.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;font-size:16px';
  const focused = document.activeElement as HTMLElement | null;
  // While a window is open, nothing outside of it can be selected.
  (document.querySelector('dialog[open]') ?? document.body).append(area);
  area.select();
  area.setSelectionRange(0, text.length);
  let done = false;
  try {
    done = document.execCommand('copy');
  } catch {
    // Nothing else left to try.
  }
  area.remove();
  focused?.focus({ preventScroll: true });
  return done;
}

/** Works without https too, unlike `crypto.randomUUID`. */
export function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}
