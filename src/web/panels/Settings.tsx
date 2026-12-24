import {
  Bell,
  Info,
  KeyRound,
  LogOut,
  MonitorSmartphone,
  Palette,
  Plug,
  RefreshCw,
  Share,
  Smartphone,
  Star,
  StarOff,
  Trash2,
} from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { renderSVG } from 'uqr';
import { APP_NAME, APP_VERSION } from '../../shared/brand.ts';
import { initials, plainPreview } from '../../shared/text.ts';
import type { Device, Message, Settings } from '../../shared/types.ts';
import { AvatarEditor } from '../components/AvatarEditor.tsx';
import { Avatar, Button, Choices, Empty, Field, IconButton, Loading, Panel, Row, Section, Switch, TextArea, TextInput } from '../components/ui.tsx';
import { attempt, jumpTo } from '../lib/actions.ts';
import { canNotify, playSound } from '../lib/announce.ts';
import { api, errorText } from '../lib/api.ts';
import { copyText, isIos, isStandalone, PHONE, useMedia } from '../lib/device.ts';
import { chatName, formatMoment, formatWhen } from '../lib/format.ts';
import { checkGate } from '../lib/live.ts';
import { ask, toast } from '../lib/overlays.ts';
import { type Preferences, setPreference, usePreferences } from '../lib/preferences.ts';
import { goBack, navigate } from '../lib/router.ts';
import { putSettings, useApp } from '../lib/state.ts';

export function SettingsPanel() {
  const phone = useMedia(PHONE);
  const settings = useApp((state) => state.settings);
  const providers = useApp((state) => state.providers);
  const broken = Object.values(providers).filter((provider) => provider.status === 'error').length;
  return (
    <Panel title="Settings" {...(phone ? {} : { back: { panel: null } })}>
      <Section>
        <Row
          picture={<Avatar avatar={settings.profileAvatar} size={58} />}
          title={<span className="big">{settings.profileName || 'Add your name'}</span>}
          text={settings.profileAbout ? plainPreview(settings.profileAbout, 80) : 'What your contacts know about you'}
          onClick={() => navigate({ panel: 'profile' })}
          arrow
        />
      </Section>
      <Section>
        <Row
          icon={Plug}
          title="AI services"
          text={broken ? `${broken} with a problem` : Object.values(providers).map((provider) => provider.name).join(', ') || 'Connect Claude, OpenAI, Ollama…'}
          onClick={() => navigate({ panel: 'services' })}
          arrow
        />
        <Row icon={MonitorSmartphone} title="Linked devices" text="Use this on your phone, iPad or another computer" onClick={() => navigate({ panel: 'devices' })} arrow />
        <Row icon={Star} title="Starred messages" onClick={() => navigate({ panel: 'starred' })} arrow />
      </Section>
      <Section>
        <Row icon={Palette} title="Appearance" text="Theme, text size, wallpaper" onClick={() => navigate({ panel: 'appearance' })} arrow />
        <Row icon={Bell} title="Notifications" text="Sounds and messages" onClick={() => navigate({ panel: 'notifications' })} arrow />
        <Row icon={KeyRound} title="Password" onClick={() => navigate({ panel: 'password' })} arrow />
        <Row icon={Info} title={`About ${APP_NAME}`} onClick={() => navigate({ panel: 'about' })} arrow />
      </Section>
      <Section>
        <Row icon={LogOut} title="Sign out on this device" onClick={() => void signOut()} danger />
      </Section>
    </Panel>
  );
}

async function signOut(): Promise<void> {
  const yes = await ask({
    title: 'Sign out on this device?',
    text: 'Your chats stay on the computer that runs this app. You need your password to come back.',
    confirm: 'Sign out',
  });
  if (!yes || !(await attempt(() => api('POST', '/auth/logout')))) return;
  navigate({ chat: null, panel: null, side: null }, { replace: true });
  await checkGate();
}

export function ProfilePanel() {
  const settings = useApp((state) => state.settings);
  const [name, setName] = useState(settings.profileName);
  const [about, setAbout] = useState(settings.profileAbout);
  const [avatar, setAvatar] = useState(settings.profileAvatar);
  const [busy, setBusy] = useState(false);
  const changed = name !== settings.profileName || about !== settings.profileAbout || JSON.stringify(avatar) !== JSON.stringify(settings.profileAvatar);
  const save = async (): Promise<void> => {
    setBusy(true);
    const letters = !avatar.fileId && (!avatar.text || avatar.text === initials(settings.profileName));
    const saved = await attempt(() =>
      api<Settings>('PATCH', '/settings', {
        profileName: name.trim(),
        profileAbout: about.trim(),
        profileAvatar: letters ? { ...avatar, text: initials(name) } : avatar,
      }),
    );
    setBusy(false);
    if (!saved) return;
    putSettings(saved);
    toast('Saved');
    goBack({ panel: 'settings' });
  };
  return (
    <Panel
      title="Your profile"
      back={{ panel: 'settings' }}
      footer={
        <Button busy={busy} disabled={!changed} onClick={() => void save()}>
          Save
        </Button>
      }
    >
      <AvatarEditor value={avatar} name={name || '?'} onChange={setAvatar} />
      <div className="form">
        <Field label="Your name" hint="Your contacts call you by this name.">
          <TextInput value={name} maxLength={60} autoComplete="given-name" onChange={(event) => setName(event.target.value)} />
        </Field>
        <Field label="About you" hint="Every contact reads this, so you don’t have to explain it each time. Leave it empty if you prefer.">
          <TextArea value={about} maxLength={2000} minRows={4} placeholder="I’m a nurse and I live in Lisbon. I prefer short answers." onChange={(event) => setAbout(event.target.value)} />
        </Field>
      </div>
    </Panel>
  );
}

export function AppearancePanel() {
  const { theme, textSize, wallpaper, enterSends } = usePreferences();
  const phone = useMedia(PHONE);
  return (
    <Panel title="Appearance" back={{ panel: 'settings' }}>
      <Section title="Theme">
        <Choices<Preferences['theme']>
          label="Theme"
          value={theme}
          options={[
            { value: 'system', label: 'Like this device' },
            { value: 'light', label: 'Light' },
            { value: 'dark', label: 'Dark' },
          ]}
          onChange={(value) => setPreference('theme', value)}
        />
      </Section>
      <Section title="Text size in chats">
        <Choices<Preferences['textSize']>
          label="Text size"
          value={textSize}
          options={[
            { value: 'small', label: 'Small' },
            { value: 'normal', label: 'Normal' },
            { value: 'large', label: 'Large' },
          ]}
          onChange={(value) => setPreference('textSize', value)}
        />
      </Section>
      <Section title="Chats" hint="These choices are saved on this device only.">
        <Switch label="Wallpaper" text="Little drawings behind your chats" checked={wallpaper} onChange={(value) => setPreference('wallpaper', value)} />
        {!phone && (
          <Switch label="Enter sends" text="Shift + Enter makes a new line" checked={enterSends} onChange={(value) => setPreference('enterSends', value)} />
        )}
      </Section>
    </Panel>
  );
}

export function NotificationsPanel() {
  const { sounds, notifications } = usePreferences();
  const change = async (on: boolean): Promise<void> => {
    if (on && Notification.permission !== 'granted') {
      const answer = await Notification.requestPermission();
      if (answer !== 'granted') return toast('Your browser doesn’t allow notifications for this page. You can change that in the browser’s settings.');
    }
    setPreference('notifications', on);
  };
  return (
    <Panel title="Notifications" back={{ panel: 'settings' }}>
      <Section hint="Muted chats stay silent. These choices are saved on this device only.">
        <Switch
          label="Sound"
          text="A soft sound when an answer is ready and you’re somewhere else"
          checked={sounds}
          onChange={(value) => {
            setPreference('sounds', value);
            if (value) playSound();
          }}
        />
        {canNotify() && (
          <Switch label="Messages on the screen" text="While this page is open in the background" checked={notifications} onChange={(value) => void change(value)} />
        )}
      </Section>
      {!canNotify() && (
        <p className="hint pad">
          {isIos
            ? 'An iPhone or iPad pauses web apps in the background, so they can’t show messages on the lock screen. Answers are still written, and are there when you come back.'
            : 'Messages on the screen need a secure address (https). On the computer that runs the app, http://localhost works too.'}
        </p>
      )}
    </Panel>
  );
}

export function PasswordPanel() {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setBusy(true);
    setProblem(null);
    try {
      await api('POST', '/auth/password', { current, next });
      toast('Password changed. Your other devices were signed out.');
      goBack({ panel: 'settings' });
    } catch (error) {
      setProblem(errorText(error));
    }
    setBusy(false);
  };
  return (
    <Panel title="Password" back={{ panel: 'settings' }}>
      <form className="form" onSubmit={(event) => void save(event)}>
        <Field label="Current password">
          <TextInput type="password" autoComplete="current-password" value={current} onChange={(event) => setCurrent(event.target.value)} />
        </Field>
        <Field label="New password" hint="At least 8 characters." error={problem}>
          <TextInput type="password" autoComplete="new-password" value={next} onChange={(event) => setNext(event.target.value)} />
        </Field>
        <button type="submit" className="button primary" disabled={busy || !current || next.length < 8}>
          Change password
        </button>
        <p className="hint">Forgot it? Stop the app where it runs, and start it once with “npm run reset-password”.</p>
      </form>
    </Panel>
  );
}

export function DevicesPanel() {
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setDevices(await api<Device[]>('GET', '/devices'));
      setError(null);
    } catch (problem) {
      setError(errorText(problem));
    }
  }, []);
  // A phone that has just scanned the code shows up by itself.
  useEffect(() => {
    void load();
    const timer = setInterval(() => document.visibilityState === 'visible' && void load(), 4000);
    return () => clearInterval(timer);
  }, [load]);
  const remove = async (device: Device): Promise<void> => {
    const yes = await ask({ title: `Sign out ${device.name}?`, text: 'It needs the password to come back.', confirm: 'Sign out', danger: true });
    if (yes && (await attempt(() => api('DELETE', `/devices/${device.id}`)))) void load();
  };
  return (
    <Panel title="Linked devices" back={{ panel: 'settings' }}>
      <LinkCode />
      <Section title="Signed in">
        {error && <p className="hint pad">{error}</p>}
        {!devices && !error && <Loading />}
        {devices?.map((device) => (
          <Row
            key={device.id}
            icon={/iPhone|Android phone/.test(device.name) ? Smartphone : MonitorSmartphone}
            title={device.name || 'Unknown device'}
            text={device.current ? 'This device' : `Last used: ${formatMoment(device.lastSeenAt)}`}
            {...(device.current ? {} : { end: <IconButton icon={Trash2} size={18} label={`Sign out ${device.name}`} onClick={() => void remove(device)} /> })}
          />
        ))}
      </Section>
      <Section title="On an iPhone or iPad">
        <ol className="steps">
          <li>Connect it to the same Wi-Fi as the computer that runs this app.</li>
          <li>Open the camera, point it at the code above, and tap the link.</li>
          <li>
            In Safari, tap <Share size={15} aria-label="Share" /> and then “Add to Home Screen”. Open {APP_NAME} from there and sign in once more.
          </li>
        </ol>
      </Section>
    </Panel>
  );
}

const isHere = (url: string): boolean => /^https?:\/\/(?:localhost|127\.|\[::1\])/.test(url);

/** A code that signs a phone in without typing the password. Works once, for five minutes. */
function LinkCode() {
  const [link, setLink] = useState<{ urls: string[]; expiresAt: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [choice, setChoice] = useState(0);
  const [expired, setExpired] = useState(false);
  const load = useCallback(async () => {
    setExpired(false);
    try {
      setLink(await api('POST', '/devices/link'));
      setError(null);
    } catch (problem) {
      setError(errorText(problem));
    }
  }, []);
  useEffect(() => void load(), [load]);
  useEffect(() => {
    if (!link) return;
    const timer = setTimeout(() => setExpired(true), Math.max(0, link.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [link]);
  if (error) {
    return (
      <Empty title="The code couldn’t be made">
        <p>{error}</p>
        <Button kind="quiet" onClick={() => void load()}>
          Try again
        </Button>
      </Empty>
    );
  }
  if (!link) return <Loading />;
  const url = link.urls[Math.min(choice, link.urls.length - 1)] ?? '';
  const address = url.replace(/\/link#.*$/, '');
  return (
    <div className="link-code">
      <p>Scan this with the camera of your phone or iPad.</p>
      {isHere(url) ? (
        <p className="form-problem">This computer isn’t connected to a network right now, so other devices can’t reach it.</p>
      ) : (
        <div className={expired ? 'qr expired' : 'qr'}>
          <div aria-label="Code to scan" role="img" dangerouslySetInnerHTML={{ __html: renderSVG(url, { border: 2, ecc: 'M' }) }} />
          {expired && (
            <Button icon={RefreshCw} onClick={() => void load()}>
              New code
            </Button>
          )}
        </div>
      )}
      {link.urls.length > 1 && (
        <div className="chips center" role="group" aria-label="Address">
          {link.urls.map((option, i) => (
            <button key={option} type="button" aria-pressed={i === choice} onClick={() => setChoice(i)}>
              {option.replace(/^https?:\/\//, '').replace(/\/link#.*$/, '')}
            </button>
          ))}
        </div>
      )}
      <p className="hint">
        Or type <b className="address">{address}</b> in the browser there and sign in with your password.{' '}
        <button
          type="button"
          className="link"
          onClick={async () => toast((await copyText(url)) ? 'Copied. This link works once, for five minutes.' : 'This browser didn’t allow copying.')}
        >
          Copy sign-in link
        </button>
      </p>
      {link.urls.length > 1 && <p className="hint">If the first address doesn’t open, try another one.</p>}
    </div>
  );
}

export function StarredPanel() {
  const chats = useApp((state) => state.chats);
  const bots = useApp((state) => state.bots);
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<Message[]>('GET', '/starred').then(setMessages, (problem: unknown) => setError(errorText(problem)));
  }, []);
  return (
    <Panel title="Starred messages" back={{ panel: null }}>
      {error && <p className="hint pad">{error}</p>}
      {!messages && !error && <Loading />}
      {messages?.length === 0 && (
        <Empty icon={StarOff} title="Nothing starred yet">
          Open the menu of a message and choose “Star” to find it here again.
        </Empty>
      )}
      {messages?.map((message) => {
        const chat = chats[message.chatId];
        if (!chat) return null;
        return (
          <button key={message.id} type="button" className="chat-row hit" onClick={() => jumpTo(chat.id, message.id, { side: null })}>
            <span className="chat-row-main">
              <span className="chat-row-top">
                <span className="chat-row-name">
                  {message.role === 'user' ? 'You' : message.authorName} · {chatName(chat, bots)}
                </span>
                <time>{formatWhen(message.createdAt)}</time>
              </span>
              <span className="chat-row-text two-lines" dir="auto">
                {plainPreview(message.text, 300) || message.attachments.map((file) => file.name).join(', ')}
              </span>
            </span>
          </button>
        );
      })}
    </Panel>
  );
}

export function AboutPanel() {
  return (
    <Panel title={`About ${APP_NAME}`} back={{ panel: 'settings' }}>
      <div className="about">
        <img src="/icon-192.png" width="96" height="96" alt="" />
        <h2>{APP_NAME}</h2>
        <p>Version {APP_VERSION}</p>
        <p>
          Your own messenger for AI. Chats, contacts and keys are stored on the computer that runs this app. A message only goes to the service of the contact
          you write to.
        </p>
        <p>AI can be wrong. Check important answers.</p>
        {isIos && !isStandalone() && <p>To use it like an app, tap Share in Safari and choose “Add to Home Screen”.</p>}
      </div>
    </Panel>
  );
}
