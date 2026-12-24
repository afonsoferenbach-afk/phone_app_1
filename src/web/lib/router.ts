import { useSyncExternalStore } from 'react';
import { isPhone } from './device.ts';

/** Where you are in the app. Lives in the address bar, so "back" works, also by swiping on an iPhone. */
export interface Route {
  chat: string | null;
  /** What the left column shows instead of the chat list, for example "settings" or "service-<id>". */
  panel: string | null;
  /** What the right column shows: "info", "search", "edit" and "add" for groups, or "edit-<contact id>". */
  side: string | null;
}

function parse(url: string): Route {
  const { pathname, search } = new URL(url, location.origin);
  const match = /^\/chat\/([\w-]+)$/.exec(pathname);
  const query = new URLSearchParams(search);
  return { chat: match?.[1] ?? null, panel: query.get('panel'), side: match ? query.get('side') : null };
}

function toUrl(route: Route): string {
  const query = new URLSearchParams();
  if (route.panel) query.set('panel', route.panel);
  if (route.chat && route.side) query.set('side', route.side);
  const text = query.toString();
  return (route.chat ? `/chat/${route.chat}` : '/') + (text ? `?${text}` : '');
}

let current = parse(location.href);
const listeners = new Set<() => void>();

function update(): void {
  const next = parse(location.href);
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

/** The screens before this one, the latest at the end. Empty when the app was opened right here. */
function trail(): Route[] {
  return ((history.state as { trail?: string[] } | null)?.trail ?? []).map(parse);
}

export function getRoute(): Route {
  return current;
}

export function navigate(patch: Partial<Route>, options: { replace?: boolean } = {}): void {
  const next = { ...current, ...patch };
  // A phone shows one thing at a time. A chat would hide the screen that is opened here.
  if (patch.panel && patch.chat === undefined && isPhone()) next.chat = next.side = null;
  const url = toUrl(next);
  if (url === toUrl(current)) return;
  cameBack = false;
  if (options.replace) history.replaceState(history.state, '', url);
  else history.pushState({ trail: [...trail(), current].slice(-30).map(toUrl) }, '', url);
  update();
}

/**
 * Goes back one step. Larger screens show several columns, and there the last step may have been in another one.
 * Then only this column changes, to `fallback`, which is also used when the app was opened right here.
 */
export function goBack(fallback: Partial<Route>): void {
  const before = trail().at(-1);
  const others = (Object.keys(current) as (keyof Route)[]).filter((key) => !(key in fallback));
  if (before && (isPhone() || others.every((key) => before[key] === current[key]))) history.back();
  else navigate(fallback, { replace: true });
}

/** The arrow above a chat on a phone. Skips what you opened inside the chat, such as its details or a search. */
export function leaveChat(): void {
  const steps = trail();
  const before = steps.findLastIndex((step) => step.chat !== current.chat);
  if (before >= 0) history.go(before - steps.length);
  else closeChat();
}

/** Closes the chat for good, for example because it was deleted. */
export function closeChat(): void {
  navigate({ chat: null, side: null }, { replace: true });
}

/** Switches to a main screen. If you just came from there, this is a step back, so the way back doesn't get longer. */
export function switchTo(place: Partial<Route>): void {
  const before = trail().at(-1);
  if (before && toUrl(before) === toUrl({ ...current, ...place })) history.back();
  else navigate(place, { replace: true });
}

export function useRoute(): Route {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, getRoute);
}
