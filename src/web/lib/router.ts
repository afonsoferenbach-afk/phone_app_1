import { useSyncExternalStore } from 'react';

/** Where you are in the app. Lives in the address bar, so "back" works, also by swiping on an iPhone. */
export interface Route {
  chat: string | null;
  /** What the left column shows instead of the chat list, for example "settings" or "service-<id>". */
  panel: string | null;
  /** What the right column shows: "info", "search", "edit" and "add" for groups, or "edit-<contact id>". */
  side: string | null;
}

const HOME: Route = { chat: null, panel: null, side: null };

function parse(): Route {
  const match = /^\/chat\/([\w-]+)$/.exec(location.pathname);
  const query = new URLSearchParams(location.search);
  return { chat: match?.[1] ?? null, panel: query.get('panel'), side: match ? query.get('side') : null };
}

function toUrl(route: Route): string {
  const query = new URLSearchParams();
  if (route.panel) query.set('panel', route.panel);
  if (route.chat && route.side) query.set('side', route.side);
  const text = query.toString();
  return (route.chat ? `/chat/${route.chat}` : '/') + (text ? `?${text}` : '');
}

let current = parse();
const listeners = new Set<() => void>();

function update(): void {
  const next = parse();
  if (next.chat === current.chat && next.panel === current.panel && next.side === current.side) return;
  current = next;
  for (const listener of listeners) listener();
}

let cameBack = false;

/** The current screen was reached with "back" (or "forward"), so it should look the way you left it. */
export const isReturning = (): boolean => cameBack;

window.addEventListener('popstate', () => {
  cameBack = true;
  update();
});

/** How many steps inside the app lead back from here. */
function depth(): number {
  return Number((history.state as { depth?: number } | null)?.depth ?? 0);
}

export function getRoute(): Route {
  return current;
}

export function navigate(patch: Partial<Route>, options: { replace?: boolean } = {}): void {
  const next = { ...current, ...patch };
  const url = toUrl(next);
  if (url === toUrl(current)) return;
  cameBack = false;
  if (options.replace) history.replaceState({ depth: depth() }, '', url);
  else history.pushState({ depth: depth() + 1 }, '', url);
  update();
}

/** Goes back one step, or to `fallback` when the app was opened right here. */
export function goBack(fallback: Partial<Route>): void {
  if (depth() > 0) history.back();
  else navigate(fallback, { replace: true });
}

export function goHome(): void {
  navigate(HOME, { replace: true });
}

export function useRoute(): Route {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, getRoute);
}
