import { ChevronDown, Cpu } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { colorFor, initials } from '../../shared/text.ts';
import type { Avatar as AvatarData, Bot, Effort } from '../../shared/types.ts';
import { AvatarEditor } from '../components/AvatarEditor.tsx';
import { Button, Field, Panel, Row, Switch, TextArea, TextInput } from '../components/ui.tsx';
import { attempt, createBot } from '../lib/actions.ts';
import { api } from '../lib/api.ts';
import { formatTokens } from '../lib/format.ts';
import { type Idea, IDEAS } from '../lib/ideas.ts';
import { toast } from '../lib/overlays.ts';
import { goBack, navigate } from '../lib/router.ts';
import { putBot, useApp } from '../lib/state.ts';
import { ModelPicker, ServiceBadge } from './ModelList.tsx';

type Form = Pick<
  Bot,
  'name' | 'about' | 'avatar' | 'providerId' | 'model' | 'modelInfo' | 'instructions' | 'memory' | 'effort' | 'showThinking' | 'temperature' | 'contextLimit'
>;

const BLANK: Form = {
  name: '',
  about: '',
  avatar: { text: '', color: 5, fileId: null },
  providerId: null,
  model: '',
  modelInfo: null,
  instructions: '',
  memory: '',
  effort: null,
  showThinking: true,
  temperature: null,
  contextLimit: null,
};

const FIELDS = Object.keys(BLANK) as (keyof Form)[];

const formOf = (bot: Bot): Form => Object.fromEntries(FIELDS.map((key) => [key, bot[key]])) as unknown as Form;

/** What you typed but didn't save. It's still there when you come back, also after an accidental swipe. */
const unsaved = new Map<string, Form>();

const EFFORT_NAMES: Record<Effort, string> = {
  none: 'Off',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Very high',
  max: 'Maximum',
};

const SIZES = [4000, 8000, 16_000, 32_000, 64_000, 128_000, 200_000, 400_000, 1_000_000];
const MOODS: [number, string][] = [
  [0.2, 'Precise'],
  [0.7, 'Balanced'],
  [1.1, 'Creative'],
];

/** Makes a new contact, or changes one. */
export function ContactForm({ bot, onDone, onBack }: { bot?: Bot; onDone: (chatId?: string) => void; onBack: () => void }) {
  const key = bot?.id ?? 'new';
  const providers = useApp((state) => state.providers);
  const [form, setForm] = useState<Form>(() => unsaved.get(key) ?? (bot ? formOf(bot) : BLANK));
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const original = bot ? formOf(bot) : BLANK;
  const changed = FIELDS.filter((field) => field !== 'modelInfo' && JSON.stringify(form[field]) !== JSON.stringify(original[field]));

  useEffect(() => {
    if (changed.length) unsaved.set(key, form);
    else unsaved.delete(key);
  });

  const set = (patch: Partial<Form>): void => {
    setError(null);
    setForm((before) => ({ ...before, ...patch }));
  };
  const provider = providers[form.providerId ?? ''];
  const info = form.modelInfo;

  // An idea only replaces another idea, never something you wrote yourself.
  const [idea, setIdea] = useState<Idea | null>(null);
  const useIdea = (next: Idea): void => {
    const own = (field: 'name' | 'about' | 'instructions'): boolean => form[field] !== '' && form[field] !== idea?.[field];
    setIdea(next);
    set({
      ...(own('name') ? {} : { name: next.name }),
      ...(own('about') ? {} : { about: next.about }),
      ...(own('instructions') ? {} : { instructions: next.instructions }),
      ...(form.avatar.fileId ? {} : { avatar: { text: next.emoji, color: next.color, fileId: null } }),
    });
  };

  const save = async (): Promise<void> => {
    const name = form.name.trim();
    if (!name) {
      setError('Give the contact a name.');
      nameField.current?.focus();
      return;
    }
    const avatar: AvatarData = form.avatar.text || form.avatar.fileId ? form.avatar : { ...form.avatar, text: initials(name), color: bot ? form.avatar.color : colorFor(name) };
    setBusy(true);
    if (bot) {
      const patch = Object.fromEntries([...changed, 'avatar' as const].map((field) => [field, field === 'avatar' ? avatar : form[field]]));
      const saved = await attempt(() => api<Bot>('PATCH', `/bots/${bot.id}`, patch));
      setBusy(false);
      if (!saved) return;
      putBot(saved);
      unsaved.delete(key);
      toast('Saved');
      onDone();
      return;
    }
    const { modelInfo: _info, ...input } = form;
    const chat = await createBot({ ...input, name, avatar });
    setBusy(false);
    if (!chat) return;
    unsaved.delete(key);
    onDone(chat.id);
  };

  if (picking) {
    return (
      <ModelPicker
        current={form}
        onBack={() => setPicking(false)}
        onPick={(from, model, modelInfo) => {
          const effort = form.effort && modelInfo?.efforts.includes(form.effort) ? form.effort : null;
          set({ providerId: from.id, model, modelInfo, effort });
          setPicking(false);
        }}
      />
    );
  }

  const select = <T extends string | number>(label: string, value: T | null, options: [T, string][], onChange: (value: T | null) => void, hint?: ReactNode) => (
    <Field label={label} hint={hint}>
      <select
        className="input"
        value={value === null ? '' : String(value)}
        onChange={(event) => onChange(options.find(([option]) => String(option) === event.target.value)?.[0] ?? null)}
      >
        <option value="">Automatic</option>
        {value !== null && !options.some(([option]) => option === value) && <option value={String(value)}>{String(value)}</option>}
        {options.map(([option, text]) => (
          <option key={option} value={String(option)}>
            {text}
          </option>
        ))}
      </select>
    </Field>
  );

  const canChangeMood = provider && ['ollama', 'compatible', 'gemini'].includes(provider.kind);
  const limit = info?.contextLength ?? Infinity;

  return (
    <Panel
      title={bot ? 'Edit contact' : 'New contact'}
      onBack={onBack}
      footer={
        <Button busy={busy} disabled={bot ? !changed.length : false} onClick={() => void save()}>
          {bot ? 'Save' : 'Create contact'}
        </Button>
      }
    >
      <AvatarEditor value={form.avatar} name={form.name} onChange={(avatar) => set({ avatar })} />
      {!bot && (
        <div className="ideas">
          <h2>Start with an idea</h2>
          <div className="idea-list">
            {IDEAS.map((option) => (
              <button key={option.name} type="button" aria-pressed={idea === option} onClick={() => useIdea(option)}>
                <span aria-hidden>{option.emoji}</span> {option.name}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="form">
        <Field label="Name" error={error}>
          <TextInput ref={nameField} value={form.name} maxLength={60} placeholder="Luna" onChange={(event) => set({ name: event.target.value })} />
        </Field>
        <Field label="About" hint="A short line under the name.">
          <TextInput value={form.about} maxLength={140} placeholder="Knows everything about plants" onChange={(event) => set({ about: event.target.value })} />
        </Field>
        <div className="field">
          <span className="field-label">Model</span>
          <div className="boxed">
            <Row
              {...(provider ? { picture: <ServiceBadge provider={provider} size={36} /> } : { icon: Cpu })}
              title={form.model ? (info?.name ?? form.model) : 'Choose a model'}
              text={form.model ? (provider?.name ?? 'This service was removed') : 'The AI that writes the answers'}
              onClick={() => setPicking(true)}
              arrow
            />
          </div>
        </div>
        <Field label="Instructions" hint="Who is this contact, and how should it answer you?">
          <TextArea
            value={form.instructions}
            minRows={5}
            maxLength={40_000}
            placeholder="You are a friendly gardener. Give short, practical answers…"
            onChange={(event) => set({ instructions: event.target.value })}
          />
        </Field>
        <Field label="Memory" hint="Things this contact should always know, also in new topics. You can also hold a message and choose “Remember this”.">
          <TextArea value={form.memory} maxLength={40_000} placeholder="- I live near the sea&#10;- My dog is called Bruno" onChange={(event) => set({ memory: event.target.value })} />
        </Field>

        <button type="button" className="disclosure" aria-expanded={more} onClick={() => setMore(!more)}>
          More options <ChevronDown size={18} aria-hidden />
        </button>
        {more && (
          <>
            {(info?.efforts.length ?? 0) > 0 &&
              select(
                'Thinking effort',
                form.effort,
                info!.efforts.map((effort): [Effort, string] => [effort, EFFORT_NAMES[effort]]),
                (effort) => set({ effort }),
                'More thinking helps with hard questions, but takes longer and costs more.',
              )}
            {info?.thinking !== false && (
              <div className="boxed">
                <Switch
                  label="Show thinking"
                  text="Adds a line you can open to see how it came to its answer, when the model shares that."
                  checked={form.showThinking}
                  onChange={(showThinking) => set({ showThinking })}
                />
              </div>
            )}
            {select(
              'How much of the chat it reads',
              form.contextLimit,
              SIZES.filter((size) => size <= limit).map((size): [number, string] => [size, `${formatTokens(size)} tokens (about ${Math.round((size * 0.75) / 1000).toLocaleString()},000 words)`]),
              (contextLimit) => set({ contextLimit }),
              provider?.kind === 'ollama'
                ? 'Ollama often reads only about 4,000 tokens unless you choose more here. More needs more memory on that computer.'
                : 'Long chats cost more, because the whole chat is read again for every answer. Older messages are left out first.',
            )}
            {canChangeMood &&
              select('Style', form.temperature, MOODS, (temperature) => set({ temperature }), 'Precise answers vary less. Creative ones surprise more.')}
          </>
        )}
      </div>
    </Panel>
  );
}

/** Creating a contact from the left column. */
export function NewContactPanel() {
  return (
    <ContactForm
      onBack={() => goBack({ panel: 'contacts' })}
      onDone={(chatId) => navigate({ chat: chatId ?? null, panel: null, side: null }, { replace: true })}
    />
  );
}
