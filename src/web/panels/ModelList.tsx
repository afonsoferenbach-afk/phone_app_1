import { CircleX, CloudOff, Cpu, Eye, Lightbulb, RefreshCw, Search } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { foldText, formatBytes } from '../../shared/text.ts';
import { isLocalAddress } from '../../shared/address.ts';
import { presetById } from '../../shared/presets.ts';
import type { ModelInfo, Provider } from '../../shared/types.ts';
import { Panel, Row, Spinner } from '../components/ui.tsx';
import { isTouch } from '../lib/device.ts';
import { formatTokens, plural } from '../lib/format.ts';
import { loadModels, useModels } from '../lib/models.ts';
import { navigate } from '../lib/router.ts';
import { useApp } from '../lib/state.ts';

export type PickModel = (provider: Provider, model: string, info: ModelInfo | null) => void;

/** The coloured letters that stand for a service. */
export function ServiceBadge({ provider, size = 40 }: { provider: Pick<Provider, 'presetId' | 'name'>; size?: number }) {
  const preset = presetById(provider.presetId);
  return (
    <span className="service-badge" data-color={preset?.color ?? 10} style={{ width: size, height: size, fontSize: size * 0.36 }} aria-hidden>
      {provider.presetId === 'custom' ? provider.name.slice(0, 2).toUpperCase() : (preset?.initials ?? '?')}
    </span>
  );
}

export function modelFacts(model: ModelInfo): string {
  return [
    model.family,
    model.detail,
    model.remote ? 'runs in the cloud' : null,
    model.free ? 'free' : null,
    model.contextLength ? `reads up to ${formatTokens(model.contextLength)} tokens` : null,
    model.sizeBytes ? formatBytes(model.sizeBytes) : null,
    model.deprecated ? 'going away soon' : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

const matches = (model: ModelInfo, words: string[]): boolean => {
  const text = foldText(`${model.name} ${model.id} ${model.family ?? ''}${model.free ? ' free' : ''}`);
  return words.every((word) => text.includes(word));
};

/** The models of one service: the newest first, and all of them on request. */
export function ServiceModels({
  provider,
  query = '',
  current,
  onPick,
  first = 5,
  heading = true,
}: {
  provider: Provider;
  query?: string;
  current?: string;
  onPick: PickModel;
  /** How many to show before "Show all". */
  first?: number;
  heading?: boolean;
}) {
  const { models, error, busy } = useModels(provider.id);
  const [all, setAll] = useState(false);
  const words = useMemo(() => foldText(query).split(/\s+/).filter(Boolean), [query]);
  const found = useMemo(() => (models ?? []).filter((model) => matches(model, words)), [models, words]);
  if (words.length && models && !found.length) return null;
  const limit = words.length ? 60 : first;
  const shown = all ? found : found.slice(0, limit);
  return (
    <div className="section">
      {heading && (
        <h2 className="service-heading">
          <ServiceBadge provider={provider} size={22} /> {provider.name}
          {busy && <Spinner size={14} />}
        </h2>
      )}
      <div className="section-body">
        {error && (
          <Row
            icon={CloudOff}
            title={models ? 'The list may be out of date' : 'The models couldn’t be loaded'}
            text={error}
            onClick={() => void loadModels(provider.id, true)}
            end={<RefreshCw size={18} aria-hidden />}
          />
        )}
        {!models && busy && <Row picture={<Spinner size={22} />} title="Loading models…" />}
        {models && !found.length && !busy && !error && (
          <Row
            icon={Cpu}
            title="No models yet"
            text={provider.kind === 'ollama' && isLocalAddress(provider.baseUrl) ? 'Tap to download one.' : 'This service doesn’t list any chat models.'}
            onClick={provider.kind === 'ollama' ? () => navigate({ panel: `service-${provider.id}` }) : undefined}
          />
        )}
        {shown.map((model) => (
          <Row
            key={model.id}
            title={
              <>
                {model.name}
                {model.images && <Eye size={14} className="fact-icon" aria-label="Can see pictures" />}
                {model.thinking && <Lightbulb size={14} className="fact-icon" aria-label="Can think before it answers" />}
              </>
            }
            text={modelFacts(model) || (model.name === model.id ? undefined : model.id)}
            current={model.id === current}
            onClick={() => onPick(provider, model.id, model)}
          />
        ))}
        {found.length > shown.length && (
          <button type="button" className="show-all" onClick={() => setAll(true)}>
            Show all {plural(found.length, 'model')}
          </button>
        )}
      </div>
    </div>
  );
}

/** Choosing the model of a contact. */
export function ModelPicker({ current, onPick, onBack }: { current: { providerId: string | null; model: string }; onPick: PickModel; onBack: () => void }) {
  const providers = useApp((state) => state.providers);
  const [query, setQuery] = useState('');
  const list = useMemo(() => Object.values(providers).sort((a, b) => a.createdAt - b.createdAt), [providers]);
  const typed = query.trim();
  return (
    <Panel title="Choose a model" onBack={onBack}>
      <SearchField value={query} onChange={setQuery} label="Search models" />
      {list.map((provider) => (
        <ServiceModels
          key={provider.id}
          provider={provider}
          query={query}
          onPick={onPick}
          first={list.length === 1 ? 30 : 6}
          {...(provider.id === current.providerId ? { current: current.model } : {})}
        />
      ))}
      {typed && list.length > 0 && !/\s/.test(typed) && (
        <div className="section">
          <h2>Use exactly this name</h2>
          <div className="section-body">
            {list.map((provider) => (
              <Row
                key={provider.id}
                picture={<ServiceBadge provider={provider} size={34} />}
                title={typed}
                text={`From ${provider.name}, even if it isn’t in the list`}
                onClick={() => onPick(provider, typed, null)}
              />
            ))}
          </div>
        </div>
      )}
      <div className="section">
        <div className="section-body">
          <Row title="Connect another AI service" onClick={() => navigate({ panel: 'add-service' })} arrow />
        </div>
      </div>
    </Panel>
  );
}

export function SearchField({
  value,
  onChange,
  label,
  autoFocus = false,
}: {
  value: string;
  onChange: (value: string) => void;
  /** What is searched. Screen readers say it. */
  label: string;
  autoFocus?: boolean;
}) {
  const field = useRef<HTMLInputElement>(null);
  const first = autoFocus && !isTouch();
  return (
    <label className="search">
      <Search size={18} aria-hidden />
      <input
        ref={field}
        type="search"
        placeholder="Search"
        aria-label={label}
        value={value}
        autoFocus={first}
        data-first={first || undefined}
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="search"
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && value) {
            event.preventDefault();
            event.stopPropagation();
            onChange('');
          } else if (event.key === 'Enter') event.currentTarget.blur();
        }}
      />
      {value && (
        <button
          type="button"
          className="search-clear"
          aria-label="Clear"
          onClick={() => {
            onChange('');
            field.current?.focus();
          }}
        >
          <CircleX size={18} aria-hidden />
        </button>
      )}
    </label>
  );
}
