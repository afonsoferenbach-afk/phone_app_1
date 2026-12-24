import { CircleAlert, CircleCheck, CircleDashed, Download, ExternalLink, Eye, EyeOff, Plug, Plus, Radar, RefreshCw, Trash2, X } from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useMemo, useState } from 'react';
import { isLocalAddress } from '../../shared/address.ts';
import { type Preset, presetById, PRESETS } from '../../shared/presets.ts';
import { formatBytes } from '../../shared/text.ts';
import type { FoundServer, Provider, PullProgress } from '../../shared/types.ts';
import { Button, Empty, Field, IconButton, Panel, Row, Section, Spinner, TextInput } from '../components/ui.tsx';
import { attempt } from '../lib/actions.ts';
import { ApiError, api, errorText } from '../lib/api.ts';
import { plural } from '../lib/format.ts';
import { loadModels } from '../lib/models.ts';
import { ask, toast } from '../lib/overlays.ts';
import { goBack, navigate } from '../lib/router.ts';
import { putProvider, useApp } from '../lib/state.ts';
import { startWithModel } from './Contacts.tsx';
import { SearchField, ServiceBadge, ServiceModels } from './ModelList.tsx';

function StatusIcon({ status }: { status: Provider['status'] }) {
  if (status === 'ok') return <CircleCheck size={20} className="status-ok" aria-label="Works" />;
  if (status === 'error') return <CircleAlert size={20} className="status-error" aria-label="Has a problem" />;
  return <CircleDashed size={20} className="status-unknown" aria-label="Not checked yet" />;
}

const hostOf = (url: string): string => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

export function ServicesPanel() {
  const providers = useApp((state) => state.providers);
  const list = useMemo(() => Object.values(providers).sort((a, b) => a.createdAt - b.createdAt), [providers]);
  return (
    <Panel title="AI services" back={{ panel: 'settings' }}>
      {list.length > 0 ? (
        <Section title="Connected">
          {list.map((provider) => (
            <Row
              key={provider.id}
              picture={<ServiceBadge provider={provider} />}
              title={provider.name}
              text={provider.status === 'error' ? provider.statusMessage : hostOf(provider.baseUrl)}
              end={<StatusIcon status={provider.status} />}
              onClick={() => navigate({ panel: `service-${provider.id}` })}
              arrow
            />
          ))}
        </Section>
      ) : (
        <Empty icon={Plug} title="No service connected yet">
          <p>Services are where the answers come from. Each one brings its own models.</p>
        </Empty>
      )}
      <Section>
        <Row picture={<span className="round-icon"><Plus size={22} aria-hidden /></span>} title="Connect a service" onClick={() => navigate({ panel: 'add-service' })} />
      </Section>
    </Panel>
  );
}

export function AddServicePanel() {
  const card = (preset: Preset): ReactNode => (
    <Row
      key={preset.id}
      picture={<ServiceBadge provider={{ presetId: preset.id, name: preset.initials }} />}
      title={preset.name}
      text={preset.tagline}
      onClick={() => navigate({ panel: `connect-${preset.id}` })}
      arrow
    />
  );
  return (
    <Panel title="Connect an AI" back={{ panel: 'services' }}>
      <Section title="On the internet" hint="You need a key from the service. Most of them charge for what you use.">
        {PRESETS.filter((preset) => preset.where === 'cloud').map(card)}
      </Section>
      <FindLocal />
      <Section title="On your own computer" hint="Free and private. These programs run on the computer that runs this app, or on another one in your network.">
        {PRESETS.filter((preset) => preset.where === 'local').map(card)}
      </Section>
      <Section title="Something else">{PRESETS.filter((preset) => preset.where === 'custom').map(card)}</Section>
    </Panel>
  );
}

/** Looks for programs such as Ollama that are already running. */
function FindLocal() {
  const [state, setState] = useState<'idle' | 'busy' | FoundServer[]>('idle');
  const [adding, setAdding] = useState<string | null>(null);
  const providers = useApp((app) => app.providers);
  const look = async (): Promise<void> => {
    setState('busy');
    setState((await attempt(() => api<FoundServer[]>('POST', '/providers/detect'))) ?? 'idle');
  };
  const add = async (found: FoundServer): Promise<void> => {
    setAdding(found.baseUrl);
    const added = await attempt(() => api<{ provider: Provider }>('POST', '/providers', { presetId: found.presetId, baseUrl: found.baseUrl }));
    setAdding(null);
    if (!added) return;
    putProvider(added.provider);
    navigate({ panel: `service-${added.provider.id}` }, { replace: true });
  };
  const found = Array.isArray(state) ? state : [];
  return (
    <Section>
      <Row
        picture={<span className="round-icon">{state === 'busy' ? <Spinner size={20} /> : <Radar size={22} aria-hidden />}</span>}
        title="Look for AI programs on this computer"
        text={Array.isArray(state) && !found.length ? 'Nothing found. Open Ollama or LM Studio there and try again.' : 'Finds Ollama, LM Studio and similar programs'}
        onClick={() => void look()}
        disabled={state === 'busy'}
      />
      {found.map((server) => {
        const known = Object.values(providers).find((provider) => provider.baseUrl === server.baseUrl);
        return (
          <Row
            key={server.baseUrl}
            picture={<ServiceBadge provider={{ presetId: server.presetId, name: '' }} />}
            title={presetById(server.presetId)?.name ?? server.presetId}
            text={`${hostOf(server.baseUrl)} · ${plural(server.models, 'model')}`}
            end={known ? 'Connected' : adding === server.baseUrl ? <Spinner size={18} /> : <span className="link">Connect</span>}
            onClick={() => (known ? navigate({ panel: `service-${known.id}` }) : void add(server))}
          />
        );
      })}
    </Section>
  );
}

function KeyInput({ value, onChange, placeholder }: { value: string; onChange: (value: string) => void; placeholder: string }) {
  const [visible, setVisible] = useState(false);
  return (
    <span className="key-input">
      {/* A plain text field, so that browsers don't offer to save the key as a password. */}
      <TextInput
        value={value}
        placeholder={placeholder}
        className={visible ? 'input' : 'input hidden-text'}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        data-1p-ignore
        data-lpignore="true"
        onChange={(event) => onChange(event.target.value)}
      />
      <IconButton icon={visible ? EyeOff : Eye} label={visible ? 'Hide' : 'Show'} size={18} onClick={() => setVisible(!visible)} />
    </span>
  );
}

const looksWrong = (preset: Preset, key: string): string | null => {
  const trimmed = key.trim();
  if (!trimmed) return null;
  if (/\s/.test(trimmed)) return 'A key has no spaces. Copy only the key itself.';
  if (trimmed.includes('…') || trimmed.includes('***')) return 'This looks like the shortened version. Keys are only shown in full once, when they are made.';
  if (preset.id === 'anthropic' && trimmed.startsWith('sk-ant-admin')) return 'This is an admin key. Make a normal API key instead.';
  return null;
};

interface Problem {
  text: string;
  /** The service may just be switched off right now, so it can be saved without checking it. */
  canForce: boolean;
}

function problemOf(error: unknown, name: string): Problem {
  const refused = error instanceof ApiError && error.status === 422;
  if (refused && error.code === 'auth') {
    return { text: `${name} didn’t accept this key. Copy it again, all of it, and check that it’s still active.`, canForce: false };
  }
  return { text: errorText(error), canForce: refused };
}

/** The form for one kind of service. */
export function ConnectPanel({ presetId }: { presetId: string }) {
  const preset = presetById(presetId);
  const [name, setName] = useState('');
  const [address, setAddress] = useState(preset?.baseUrl ?? '');
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  if (!preset) return <AddServicePanel />;
  const ownAddress = preset.where !== 'cloud';

  const connect = async (force: boolean): Promise<void> => {
    if (preset.key === 'required' && !key.trim()) return setProblem({ text: `Enter your ${preset.name} API key.`, canForce: false });
    if (ownAddress && !address.trim()) return setProblem({ text: 'Enter the address of the service.', canForce: false });
    setBusy(true);
    setProblem(null);
    try {
      const { provider, models } = await api<{ provider: Provider; models: number }>('POST', '/providers', {
        presetId: preset.id,
        ...(name.trim() ? { name } : {}),
        ...(ownAddress ? { baseUrl: address } : {}),
        ...(key.trim() ? { apiKey: key } : {}),
        force,
      });
      putProvider(provider);
      toast(provider.status === 'ok' ? `${provider.name} is connected. ${plural(models, 'model')} found.` : `${provider.name} was saved.`);
      navigate({ panel: `service-${provider.id}` }, { replace: true });
    } catch (error) {
      setProblem(problemOf(error, name.trim() || preset.name));
      setBusy(false);
    }
  };

  const warning = looksWrong(preset, key);
  return (
    <Panel title={preset.name} back={{ panel: 'add-service' }}>
      <form
        className="form"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          void connect(false);
        }}
      >
        <div className="service-top">
          <ServiceBadge provider={{ presetId: preset.id, name: preset.initials }} size={64} />
          <p>{preset.tagline}</p>
        </div>
        {preset.id === 'custom' && (
          <Field label="Name">
            <TextInput value={name} maxLength={60} placeholder="My service" onChange={(event) => setName(event.target.value)} />
          </Field>
        )}
        {ownAddress && (
          <Field label="Address" hint={preset.where === 'local' ? '“localhost” is the computer that runs this app. For another computer, use its address in your network.' : undefined}>
            <TextInput
              value={address}
              inputMode="url"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              placeholder={preset.baseUrl || 'https://api.example.com/v1'}
              onChange={(event) => setAddress(event.target.value)}
            />
          </Field>
        )}
        {preset.key !== 'none' && (
          <Field
            label={preset.key === 'optional' ? 'API key (if it needs one)' : 'API key'}
            error={warning}
            hint="Stored encrypted on the computer that runs this app. It’s never shown again or sent anywhere else."
          >
            <KeyInput value={key} placeholder="Paste your key here" onChange={setKey} />
          </Field>
        )}
        {preset.keyUrl && (
          <a className="outside" href={preset.keyUrl} target="_blank" rel="noopener noreferrer">
            Get a key from {preset.name} <ExternalLink size={15} aria-hidden />
          </a>
        )}
        {preset.help && <p className="hint">{preset.help}</p>}
        {problem && (
          <div className="form-problem" role="alert">
            <CircleAlert size={18} aria-hidden />
            <div>
              <p>{problem.text}</p>
              {problem.canForce && (
                <button type="button" onClick={() => void connect(true)}>
                  Save it anyway
                </button>
              )}
            </div>
          </div>
        )}
        <button type="submit" className="button primary" disabled={busy}>
          {busy && <Spinner size={18} />} Connect
        </button>
      </form>
    </Panel>
  );
}

/** One connected service: its models, its key and its state. */
export function ServicePanel({ id }: { id: string }) {
  const provider = useApp((state) => state.providers[id]);
  const [checking, setChecking] = useState(false);
  const [query, setQuery] = useState('');
  if (!provider) {
    return (
      <Panel title="AI service" back={{ panel: 'services' }}>
        <Empty icon={Plug} title="This service was removed" />
      </Panel>
    );
  }
  const preset = presetById(provider.presetId);
  const check = async (): Promise<void> => {
    setChecking(true);
    await loadModels(provider.id, true);
    setChecking(false);
  };
  const remove = async (): Promise<void> => {
    const users = Object.values(useApp.getState().bots).filter((bot) => bot.providerId === provider.id).length;
    const yes = await ask({
      title: `Remove ${provider.name}?`,
      text: `The saved key is deleted.${users ? ` ${plural(users, 'contact uses', 'contacts use')} it and can’t answer until you choose another model.` : ''}`,
      confirm: 'Remove',
      danger: true,
    });
    if (!yes) return;
    if (await attempt(() => api('DELETE', `/providers/${provider.id}`))) goBack({ panel: 'services' });
  };
  return (
    <Panel title={provider.name} back={{ panel: 'services' }}>
      <div className="service-top">
        <ServiceBadge provider={provider} size={64} />
        <p className={provider.status === 'error' ? 'service-status problem-text' : 'service-status'}>
          <StatusIcon status={provider.status} />
          {provider.status === 'ok' ? 'Connected and working' : provider.status === 'error' ? provider.statusMessage : 'Not checked yet'}
        </p>
        <Button kind="quiet" icon={RefreshCw} busy={checking} onClick={() => void check()}>
          Check again
        </Button>
      </div>
      <h2 className="list-title">Tap a model to chat with it</h2>
      <SearchField value={query} onChange={setQuery} label="Search models" />
      <ServiceModels provider={provider} query={query} heading={false} first={10} onPick={(from, model, info) => void startWithModel(from, model, info)} />
      {provider.kind === 'ollama' && isLocalAddress(provider.baseUrl) && <Pulls provider={provider} />}
      <EditService key={provider.rev} provider={provider} preset={preset} />
      <Section>
        <Row icon={Trash2} title={`Remove ${provider.name}`} onClick={() => void remove()} danger />
      </Section>
    </Panel>
  );
}

function EditService({ provider, preset }: { provider: Provider; preset: Preset | undefined }) {
  const [name, setName] = useState(provider.name);
  const [address, setAddress] = useState(provider.baseUrl);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const showAddress = preset?.where !== 'cloud' || provider.baseUrl !== preset.baseUrl;
  const changed = name.trim() !== provider.name || address.trim() !== provider.baseUrl || key.trim() !== '';

  const save = async (force: boolean): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      putProvider(
        await api<Provider>('PATCH', `/providers/${provider.id}`, {
          ...(name.trim() && name.trim() !== provider.name ? { name } : {}),
          ...(address.trim() !== provider.baseUrl ? { baseUrl: address } : {}),
          ...(key.trim() ? { apiKey: key } : {}),
          force,
        }),
      );
      toast('Saved');
      void loadModels(provider.id);
    } catch (error) {
      setProblem(problemOf(error, provider.name));
      setBusy(false);
    }
  };

  return (
    <form
      className="form boxed-form"
      onSubmit={(event) => {
        event.preventDefault();
        void save(false);
      }}
    >
      <h2>Details</h2>
      <Field label="Name">
        <TextInput value={name} maxLength={60} onChange={(event) => setName(event.target.value)} />
      </Field>
      {showAddress && (
        <Field label="Address">
          <TextInput value={address} inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false} onChange={(event) => setAddress(event.target.value)} />
        </Field>
      )}
      {preset?.key !== 'none' && (
        <Field label="API key" hint={provider.hasKey ? `Saved. It ends in “${provider.keyTail}”.` : 'No key saved.'}>
          <KeyInput value={key} placeholder={provider.hasKey ? 'Paste a new key to replace it' : 'Paste your key here'} onChange={setKey} />
        </Field>
      )}
      {preset?.keyUrl && (
        <a className="outside" href={preset.keyUrl} target="_blank" rel="noopener noreferrer">
          Manage your keys <ExternalLink size={15} aria-hidden />
        </a>
      )}
      {problem && (
        <div className="form-problem" role="alert">
          <CircleAlert size={18} aria-hidden />
          <div>
            <p>{problem.text}</p>
            {problem.canForce && (
              <button type="button" onClick={() => void save(true)}>
                Save it anyway
              </button>
            )}
          </div>
        </div>
      )}
      <button type="submit" className="button primary" disabled={!changed || busy}>
        {busy && <Spinner size={18} />} Save
      </button>
    </form>
  );
}

/** Downloading models with Ollama. */
function Pulls({ provider }: { provider: Provider }) {
  const pulls = useApp((state) => state.pulls);
  const [model, setModel] = useState('');
  const own = Object.values(pulls).filter((pull) => pull.providerId === provider.id);
  const finished = own.filter((pull) => pull.state === 'done').length;
  // A finished download brings a new model.
  useEffect(() => {
    if (finished) void loadModels(provider.id, true);
  }, [finished, provider.id]);
  const start = async (): Promise<void> => {
    const name = model.trim().replace(/^ollama\s+(?:run|pull)\s+/, '');
    if (!name) return;
    if (await attempt(() => api('POST', `/providers/${provider.id}/pull`, { model: name }))) setModel('');
  };
  return (
    <form
      className="form boxed-form"
      onSubmit={(event) => {
        event.preventDefault();
        void start();
      }}
    >
      <h2>Download a model</h2>
      <Field label="Name of the model" hint="Small models, around 2 to 5 GB, run on most computers.">
        <span className="key-input">
          <TextInput value={model} placeholder="gemma3:4b" autoCapitalize="off" autoCorrect="off" spellCheck={false} onChange={(event) => setModel(event.target.value)} />
          <button type="submit" className="button primary small" disabled={!model.trim()}>
            <Download size={16} aria-hidden /> Get
          </button>
        </span>
      </Field>
      <a className="outside" href="https://ollama.com/search" target="_blank" rel="noopener noreferrer">
        See all models on ollama.com <ExternalLink size={15} aria-hidden />
      </a>
      {own.map((pull) => (
        <PullRow key={pull.id} pull={pull} />
      ))}
    </form>
  );
}

function PullRow({ pull }: { pull: PullProgress }) {
  const part = pull.total ? pull.completed / pull.total : 0;
  return (
    <div className="pull">
      <div className="pull-top">
        <b>{pull.model}</b>
        <span className={pull.state === 'error' ? 'problem-text' : undefined}>
          {pull.state === 'done'
            ? 'Ready'
            : pull.state === 'error'
              ? pull.error
              : pull.total
                ? `${formatBytes(pull.completed)} of ${formatBytes(pull.total)}`
                : pull.status}
        </span>
        {pull.state === 'running' && (
          <IconButton icon={X} label="Cancel the download" size={16} onClick={() => void attempt(() => api('DELETE', `/pulls/${pull.id}`))} />
        )}
      </div>
      {pull.state === 'running' && <progress value={pull.total ? part : undefined} max={1} />}
    </div>
  );
}
