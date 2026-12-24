import { CloudOff, Contact, type LucideIcon, MessageSquareText, Plug, Settings, Star } from 'lucide-react';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { APP_NAME } from '../shared/brand.ts';
import { ChatView } from './chat/ChatView.tsx';
import { Avatar } from './components/ui.tsx';
import { showUnread } from './lib/announce.ts';
import { PHONE, useMedia, WIDE } from './lib/device.ts';
import { useOverlays } from './lib/overlays.ts';
import { closeChat, getRoute, goBack, isReturning, navigate, type Route, switchTo, useRoute } from './lib/router.ts';
import { useApp } from './lib/state.ts';
import { ChatsPanel, isUnread } from './panels/Chats.tsx';
import { ContactForm, NewContactPanel } from './panels/ContactForm.tsx';
import { ContactsPanel } from './panels/Contacts.tsx';
import { NewGroupPanel } from './panels/GroupForm.tsx';
import { AddServicePanel, ConnectPanel, ServicePanel, ServicesPanel } from './panels/Services.tsx';
import {
  AboutPanel,
  AppearancePanel,
  DevicesPanel,
  NotificationsPanel,
  PasswordPanel,
  ProfilePanel,
  SettingsPanel,
  StarredPanel,
} from './panels/Settings.tsx';
import { SidePanel } from './panels/Side.tsx';
import { Welcome } from './panels/Welcome.tsx';

const PANELS: Record<string, () => ReactNode> = {
  contacts: () => <ContactsPanel />,
  'new-contact': () => <NewContactPanel />,
  'new-group': () => <NewGroupPanel />,
  archived: () => <ChatsPanel archived />,
  starred: () => <StarredPanel />,
  settings: () => <SettingsPanel />,
  profile: () => <ProfilePanel />,
  appearance: () => <AppearancePanel />,
  notifications: () => <NotificationsPanel />,
  password: () => <PasswordPanel />,
  devices: () => <DevicesPanel />,
  about: () => <AboutPanel />,
  services: () => <ServicesPanel />,
  'add-service': () => <AddServicePanel />,
};

/** The screen that belongs to the name in the address, or nothing when there is no such screen. */
function panelFor(name: string): ReactNode {
  if (Object.hasOwn(PANELS, name)) return PANELS[name]!();
  const [, kind, id] = /^(connect|service|contact)-(.+)$/.exec(name) ?? [];
  if (kind === 'connect') return <ConnectPanel presetId={id!} />;
  if (kind === 'service') return <ServicePanel id={id!} />;
  if (kind === 'contact') return <EditContactPanel id={id!} />;
  return null;
}

function EditContactPanel({ id }: { id: string }) {
  const bot = useApp((state) => state.bots[id]);
  const back = (): void => goBack({ panel: 'contacts' });
  useEffect(() => {
    if (!bot) navigate({ panel: 'contacts' }, { replace: true });
  }, [bot]);
  return bot ? <ContactForm bot={bot} onBack={back} onDone={back} /> : null;
}

/** The whole app once you are signed in. */
export function Shell() {
  const route = useRoute();
  const phone = useMedia(PHONE);
  const wide = useMedia(WIDE);
  const chat = useApp((state) => (route.chat ? state.chats[route.chat] : undefined));
  const banner = useBanner();
  const panel = route.panel ? panelFor(route.panel) : null;
  const side = chat && route.side ? <SidePanel key={`${chat.id} ${route.side}`} chat={chat} side={route.side} /> : null;
  const isMain = route.panel === null || route.panel === 'contacts' || route.panel === 'settings';

  // The chat was deleted, maybe on another device, or the address is wrong.
  useEffect(() => {
    if (route.chat && !chat) closeChat();
    else if (route.panel && !panel) navigate({ panel: null }, { replace: true });
  });
  useUnreadCount();
  useShortcuts();

  // On a phone, a chat covers the list, and its details cover the chat. What is covered can't be reached.
  return (
    <div className={banner ? 'app has-banner' : 'app'}>
      {banner}
      <div className="columns">
        {!phone && <Rail route={route} />}
        <div className="left" role={phone && !chat ? 'main' : 'region'} aria-label="Chats and settings" inert={phone && chat !== undefined}>
          <div className="layer" inert={panel !== null}>
            <ChatsPanel />
          </div>
          {panel && (
            <Layer key={route.panel} name={route.panel!}>
              {panel}
            </Layer>
          )}
          {phone && isMain && <Tabs panel={route.panel} />}
        </div>
        {(!phone || chat) && (
          <Main phone={phone} covered={side !== null && !wide}>
            {chat ? <ChatView key={chat.id} chat={chat} /> : <Welcome />}
          </Main>
        )}
        {side && <Right>{side}</Right>}
      </div>
    </div>
  );
}

/** Nothing slides in while the page is opening. */
let settled = false;
setTimeout(() => (settled = true), 1500);

function useSlide(): string {
  const [slides] = useState(() => settled && !isReturning());
  return slides ? ' slides' : '';
}

const scrolled = new Map<string, number>();

/** A screen on top of the chat list. Remembers how far you had scrolled for when you come back to it. */
function Layer({ name, children }: { name: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const slide = useSlide();
  useLayoutEffect(() => {
    const body = (): Element | null | undefined => ref.current?.querySelector('.panel-body');
    if (isReturning()) body()?.scrollTo(0, scrolled.get(name) ?? 0);
    return () => void scrolled.set(name, body()?.scrollTop ?? 0);
  }, [name]);
  return (
    <div ref={ref} className={`layer over${slide}`}>
      {children}
    </div>
  );
}

function Main({ phone, covered, children }: { phone: boolean; covered: boolean; children: ReactNode }) {
  const slide = useSlide();
  return (
    <main className={`middle${phone ? slide : ''}`} inert={covered}>
      {children}
    </main>
  );
}

function Right({ children }: { children: ReactNode }) {
  const slide = useSlide();
  return <aside className={`right${slide}`}>{children}</aside>;
}

function useUnread(): number {
  const { chat: open } = useRoute();
  return useApp((state) => {
    const waiting = Object.values(state.chats).filter((chat) => isUnread(chat) && !chat.muted && !chat.archived);
    return waiting.filter((chat) => chat.id !== open || !document.hasFocus()).length;
  });
}

function useUnreadCount(): void {
  const count = useUnread();
  useEffect(() => showUnread(count), [count]);
}

interface Place {
  icon: LucideIcon;
  label: string;
  panel: string | null;
  /** The screens that belong to it. */
  own: RegExp;
}

const CHATS: Place = { icon: MessageSquareText, label: 'Chats', panel: null, own: /^archived$/ };
const CONTACTS: Place = { icon: Contact, label: 'Contacts', panel: 'contacts', own: /^(?:contacts|new-|contact-)/ };
const STARRED: Place = { icon: Star, label: 'Starred messages', panel: 'starred', own: /^starred$/ };
const SERVICES: Place = { icon: Plug, label: 'AI services', panel: 'services', own: /^(?:services|add-service|connect-|service-)/ };
const SETTINGS: Place = { icon: Settings, label: 'Settings', panel: 'settings', own: /^(?:settings|appearance|notifications|password|devices|about)$/ };

const isAt = (place: Place, panel: string | null): boolean => (panel === null ? place.panel === null : place.own.test(panel));

/** The narrow column of icons on larger screens. */
function Rail({ route }: { route: Route }) {
  const profile = useApp((state) => state.settings.profileAvatar);
  const unread = useUnread();
  const button = (place: Place): ReactNode => (
    <button
      key={place.label}
      type="button"
      className="rail-button"
      aria-label={place === CHATS && unread ? `${place.label}, ${unread} unread` : place.label}
      title={place.label}
      aria-current={isAt(place, route.panel) ? 'page' : undefined}
      onClick={() => navigate({ panel: place.panel })}
    >
      <place.icon size={24} strokeWidth={1.7} aria-hidden />
      {place === CHATS && unread > 0 && <span className="badge">{unread}</span>}
    </button>
  );
  return (
    <nav className="rail" aria-label="Main">
      {[CHATS, CONTACTS, STARRED, SERVICES].map(button)}
      <span className="rail-space" />
      {button(SETTINGS)}
      <button
        type="button"
        className="rail-button"
        aria-label="Your profile"
        title="Your profile"
        aria-current={route.panel === 'profile' ? 'page' : undefined}
        onClick={() => navigate({ panel: 'profile' })}
      >
        <Avatar avatar={profile} size={30} />
      </button>
    </nav>
  );
}

/** The bar at the bottom of a phone. */
function Tabs({ panel }: { panel: string | null }) {
  const unread = useUnread();
  const open = (place: Place): void => {
    if (place.panel === panel) document.querySelector('.layer:not([inert]) .panel-body')?.scrollTo({ top: 0, behavior: 'smooth' });
    else if (place.panel === null) switchTo({ panel: null });
    // From one tab to the next is not a step you would want to take back.
    else navigate({ panel: place.panel }, { replace: panel !== null });
  };
  return (
    <nav className="tabs" aria-label="Main">
      {[CHATS, CONTACTS, SETTINGS].map((place) => (
        <button key={place.label} type="button" aria-current={place.panel === panel ? 'page' : undefined} onClick={() => open(place)}>
          <span className="tab-icon">
            <place.icon size={25} strokeWidth={1.7} aria-hidden />
            {place === CHATS && unread > 0 && <span className="badge">{unread}</span>}
          </span>
          {place.label}
        </button>
      ))}
    </nav>
  );
}

/** Tells you when the connection is gone. Short interruptions are not worth mentioning. */
function useBanner(): ReactNode {
  const link = useApp((state) => state.link);
  const outdated = useApp((state) => state.outdated);
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (link === 'online') return setLate(false);
    const timer = setTimeout(() => setLate(true), 1500);
    return () => clearTimeout(timer);
  }, [link]);

  if (late && link !== 'online') {
    return (
      <div className="banner" role="status">
        <CloudOff size={17} aria-hidden />
        <span>
          {link === 'offline'
            ? `Can’t reach ${APP_NAME}. Is the computer that runs it on, and this device on the same network? Trying again…`
            : link === 'blocked'
              ? 'New messages can’t come in by themselves. Something between this device and the app, such as a proxy, blocks WebSocket connections.'
              : 'Connecting…'}
        </span>
      </div>
    );
  }
  if (outdated) {
    return (
      <div className="banner good" role="status">
        <span>{APP_NAME} was updated.</span>
        <button type="button" onClick={() => location.reload()}>
          Reload
        </button>
      </div>
    );
  }
  return null;
}

/** Escape closes one thing after the other. Ctrl or Command + K jumps to the search field. */
function useShortcuts(): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const { menu, question, dialog } = useOverlays.getState();
      if (menu || question || dialog || event.defaultPrevented || event.isComposing) return;
      if (event.key === 'Escape') {
        const { chat, panel, side } = getRoute();
        if (side) goBack({ side: null });
        else if (panel) goBack({ panel: null });
        else if (chat) closeChat();
      } else if (event.key.toLowerCase() === 'k' && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
        event.preventDefault();
        if (getRoute().panel) navigate({ panel: null });
        requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.left .search input')?.focus());
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}
