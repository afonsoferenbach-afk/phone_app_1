import { Check, UserPlus, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { colorFor, foldText, initials } from '../../shared/text.ts';
import type { Avatar as AvatarData, Bot, Chat } from '../../shared/types.ts';
import { AvatarEditor } from '../components/AvatarEditor.tsx';
import { Avatar, Button, Choices, Empty, Field, Panel, Section, Switch, TextArea, TextInput } from '../components/ui.tsx';
import { attempt, patchChat } from '../lib/actions.ts';
import { api } from '../lib/api.ts';
import { plural } from '../lib/format.ts';
import { goBack, navigate, switchTo } from '../lib/router.ts';
import { putChat, useApp } from '../lib/state.ts';
import { byName } from './Contacts.tsx';
import { SearchField } from './ModelList.tsx';

const MAX_MEMBERS = 20;

/** Picking contacts, with the chosen ones on top. */
export function MemberPicker({ picked, onChange, without = [] }: { picked: string[]; onChange: (ids: string[]) => void; without?: string[] }) {
  const bots = useApp((state) => state.bots);
  const [query, setQuery] = useState('');
  const wanted = foldText(query.trim());
  const list = useMemo(
    () => Object.values(bots).filter((bot) => !without.includes(bot.id) && foldText(bot.name).includes(wanted)).sort(byName),
    [bots, wanted, without],
  );
  const toggle = (bot: Bot): void => {
    if (picked.includes(bot.id)) onChange(picked.filter((id) => id !== bot.id));
    else if (picked.length + without.length < MAX_MEMBERS) onChange([...picked, bot.id]);
  };
  return (
    <>
      <SearchField value={query} onChange={setQuery} label="Search contacts" />
      {picked.length > 0 && (
        <div className="picked">
          {picked.map((id) => {
            const bot = bots[id];
            return (
              bot && (
                <button key={id} type="button" onClick={() => toggle(bot)} aria-label={`Remove ${bot.name}`}>
                  <Avatar avatar={bot.avatar} size={46} badge={<span className="avatar-check remove"><X size={11} strokeWidth={3} /></span>} />
                  <span>{bot.name}</span>
                </button>
              )
            );
          })}
        </div>
      )}
      {list.map((bot) => {
        const on = picked.includes(bot.id);
        return (
          <label key={bot.id} className="row">
            <Avatar avatar={bot.avatar} size={46} badge={on && <span className="avatar-check"><Check size={12} strokeWidth={3} /></span>} />
            <span className="row-main">
              <span className="row-title">{bot.name}</span>
              <span className="row-text">{bot.about || bot.modelInfo?.name || bot.model}</span>
            </span>
            <input type="checkbox" checked={on} onChange={() => toggle(bot)} />
          </label>
        );
      })}
      {!list.length && (
        <Empty icon={UserPlus} title={wanted ? 'No contact found' : 'No contacts yet'}>
          {!wanted && (
            <>
              <p>A group needs contacts first.</p>
              <Button onClick={() => switchTo({ panel: 'contacts' })}>Add contacts</Button>
            </>
          )}
        </Empty>
      )}
    </>
  );
}

/** How a group behaves. Used when making a group, and later in its info. */
export function GroupRules({ value, onChange }: { value: Pick<Chat, 'respond' | 'turns' | 'botsCanMention'>; onChange: (patch: Partial<Chat>) => void }) {
  return (
    <>
      <Section title="Who answers">
        <Choices
          label="Who answers"
          value={value.respond}
          options={[
            { value: 'everyone', label: 'Everyone', text: 'Every message is answered by all members, unless you mention someone with @.' },
            { value: 'mentions', label: 'Only who I mention', text: 'Write @name to ask someone, or reply to their message.' },
          ]}
          onChange={(respond) => onChange({ respond })}
        />
      </Section>
      <Section title="When several answer">
        <Choices
          label="When several answer"
          value={value.turns}
          options={[
            { value: 'one-by-one', label: 'One after another', text: 'Each one has read what the others said before.' },
            { value: 'together', label: 'All at once', text: 'Faster, and good for comparing. Nobody sees the other answers first.' },
          ]}
          onChange={(turns) => onChange({ turns })}
        />
      </Section>
      <Section hint="They stop by themselves after five answers in a row.">
        <Switch
          label="Members can call on each other"
          text="When one writes @name, the other one answers too."
          checked={value.botsCanMention}
          onChange={(botsCanMention) => onChange({ botsCanMention })}
        />
      </Section>
    </>
  );
}

const newAvatar = (name: string, avatar: AvatarData): AvatarData =>
  avatar.text || avatar.fileId ? avatar : { text: initials(name), color: avatar.color === START.color ? colorFor(name) : avatar.color, fileId: null };

const START: AvatarData = { text: '', color: 8, fileId: null };

export function NewGroupPanel() {
  const [step, setStep] = useState<'members' | 'details'>('members');
  const [picked, setPicked] = useState<string[]>([]);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [avatar, setAvatar] = useState(START);
  const [rules, setRules] = useState<Pick<Chat, 'respond' | 'turns' | 'botsCanMention'>>({ respond: 'everyone', turns: 'one-by-one', botsCanMention: false });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (step === 'members') {
    return (
      <Panel
        title="New group"
        back={{ panel: 'contacts' }}
        footer={
          <Button disabled={!picked.length} onClick={() => setStep('details')}>
            {picked.length ? `Next (${plural(picked.length, 'member')})` : 'Pick at least one'}
          </Button>
        }
      >
        <MemberPicker picked={picked} onChange={setPicked} />
      </Panel>
    );
  }

  const create = async (): Promise<void> => {
    const trimmed = name.trim();
    if (!trimmed) return setError('Give the group a name.');
    setBusy(true);
    const chat = await attempt(() =>
      api<Chat>('POST', '/chats', { name: trimmed, description: description.trim(), avatar: newAvatar(trimmed, avatar), botIds: picked, ...rules }),
    );
    setBusy(false);
    if (!chat) return;
    putChat(chat);
    navigate({ chat: chat.id, panel: null, side: null }, { replace: true });
  };

  return (
    <Panel
      title="New group"
      onBack={() => setStep('members')}
      footer={
        <Button busy={busy} onClick={() => void create()}>
          Create group
        </Button>
      }
    >
      <AvatarEditor value={avatar} name={name} onChange={setAvatar} />
      <div className="form">
        <Field label="Name" error={error}>
          <TextInput
            value={name}
            maxLength={100}
            placeholder="Trip to Japan"
            onChange={(event) => {
              setName(event.target.value);
              setError(null);
            }}
          />
        </Field>
        <Field label="What is this group about?" hint="Every member reads this before answering.">
          <TextArea value={description} maxLength={10_000} onChange={(event) => setDescription(event.target.value)} />
        </Field>
      </div>
      <GroupRules value={rules} onChange={(patch) => setRules((before) => ({ ...before, ...patch }))} />
    </Panel>
  );
}

export function EditGroup({ chat }: { chat: Chat }) {
  const [name, setName] = useState(chat.name);
  const [description, setDescription] = useState(chat.description);
  const [avatar, setAvatar] = useState(chat.avatar ?? START);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async (): Promise<void> => {
    const trimmed = name.trim();
    if (!trimmed) return setError('Give the group a name.');
    setBusy(true);
    const done = await patchChat(chat.id, { name: trimmed, description: description.trim(), avatar: newAvatar(trimmed, avatar) });
    setBusy(false);
    if (done) goBack({ side: 'info' });
  };
  return (
    <Panel
      title="Edit group"
      back={{ side: 'info' }}
      footer={
        <Button busy={busy} onClick={() => void save()}>
          Save
        </Button>
      }
    >
      <AvatarEditor value={avatar} name={name} onChange={setAvatar} />
      <div className="form">
        <Field label="Name" error={error}>
          <TextInput value={name} maxLength={100} onChange={(event) => (setName(event.target.value), setError(null))} />
        </Field>
        <Field label="What is this group about?" hint="Every member reads this before answering.">
          <TextArea value={description} maxLength={10_000} onChange={(event) => setDescription(event.target.value)} />
        </Field>
      </div>
    </Panel>
  );
}

export function AddMembers({ chat }: { chat: Chat }) {
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  return (
    <Panel
      title="Add members"
      back={{ side: 'info' }}
      footer={
        <Button
          busy={busy}
          disabled={!picked.length}
          onClick={async () => {
            setBusy(true);
            const done = await patchChat(chat.id, { botIds: [...chat.botIds, ...picked] });
            setBusy(false);
            if (done) goBack({ side: 'info' });
          }}
        >
          Add
        </Button>
      }
    >
      <MemberPicker picked={picked} onChange={setPicked} without={chat.botIds} />
    </Panel>
  );
}
