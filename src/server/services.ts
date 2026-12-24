import { PRESETS, presetById } from '../shared/presets.ts';
import type { FoundServer, ModelInfo, Provider, ProviderKind, PullProgress } from '../shared/types.ts';
import { newId } from './crypto.ts';
import { ProviderError } from './providers/errors.ts';
import { adapterFor, connectionFor, describeModel } from './providers/index.ts';
import { pullModel } from './providers/ollama.ts';
import type { Connection } from './providers/types.ts';
import type { Store } from './store.ts';

const LIST_LIFETIME = 10 * 60_000;
const LIST_TIMEOUT = 45_000;

export interface ProviderInput {
  presetId: string;
  name?: string;
  baseUrl?: string;
  apiKey?: string;
}

/** Looks after the AI services: their keys, their model lists and whether they answer. */
export class Services {
  readonly #store: Store;
  readonly #lists = new Map<string, { at: number; models: ModelInfo[] }>();
  readonly #loading = new Map<string, Promise<ModelInfo[]>>();
  readonly #details = new Map<string, { at: number; info: ModelInfo | null }>();
  readonly #pulls = new Map<string, { progress: PullProgress; controller: AbortController }>();

  constructor(store: Store) {
    this.#store = store;
  }

  connection(provider: Provider): Connection {
    const key = this.#store.providerKey(provider.id);
    if (key === undefined) {
      throw new ProviderError(
        'auth',
        `The saved ${provider.name} key can’t be read any more. Enter it again in Settings, under AI services.`,
      );
    }
    return connectionFor(provider, key);
  }

  /** Checks a new service, then saves it. `force` saves it even when nothing answers yet. */
  async add(input: ProviderInput, force: boolean): Promise<{ provider: Provider; models: number }> {
    const preset = presetById(input.presetId);
    if (!preset) throw new ProviderError('bad_request', 'Pick a service from the list.');
    const apiKey = cleanKey(input.apiKey);
    if (preset.key === 'required' && !apiKey) throw new ProviderError('auth', `Enter your ${preset.name} API key.`);
    const draft: Omit<Provider, 'rev'> = {
      id: newId(),
      presetId: preset.id,
      kind: preset.kind,
      name: input.name?.trim() || preset.name,
      baseUrl: cleanUrl(input.baseUrl || preset.baseUrl, preset.kind),
      hasKey: false,
      keyTail: null,
      status: 'unknown',
      statusMessage: null,
      checkedAt: null,
      createdAt: Date.now(),
    };
    let models: ModelInfo[] = [];
    try {
      const found = await this.#reach(draft, apiKey);
      models = found.models;
      Object.assign(draft, { baseUrl: found.baseUrl, status: 'ok', checkedAt: Date.now() });
      this.#lists.set(draft.id, { at: Date.now(), models });
    } catch (error) {
      if (!force) throw error;
      Object.assign(draft, { status: 'error', statusMessage: messageOf(error), checkedAt: Date.now() });
    }
    return { provider: this.#store.saveProvider(draft, apiKey), models: models.length };
  }

  async update(
    provider: Provider,
    patch: { name?: string; baseUrl?: string; apiKey?: string | null },
    force: boolean,
  ): Promise<Provider> {
    const next = { ...provider };
    if (patch.name !== undefined) next.name = patch.name.trim() || provider.name;
    if (patch.baseUrl !== undefined) next.baseUrl = cleanUrl(patch.baseUrl, provider.kind);
    const apiKey = patch.apiKey === undefined ? undefined : patch.apiKey === null ? null : cleanKey(patch.apiKey);
    const changed = next.baseUrl !== provider.baseUrl || apiKey !== undefined;
    if (changed) {
      try {
        const key = apiKey === undefined ? (this.#store.providerKey(provider.id) ?? null) : apiKey;
        const { baseUrl, models } = await this.#reach(next, key);
        this.#lists.set(provider.id, { at: Date.now(), models });
        Object.assign(next, { baseUrl, status: 'ok', statusMessage: null, checkedAt: Date.now() });
      } catch (error) {
        if (!force) throw error;
        this.#lists.delete(provider.id);
        Object.assign(next, { status: 'error', statusMessage: messageOf(error), checkedAt: Date.now() });
      }
      for (const key of this.#details.keys()) if (key.startsWith(`${provider.id} `)) this.#details.delete(key);
    }
    return this.#store.saveProvider(next, apiKey);
  }

  remove(id: string): void {
    this.#lists.delete(id);
    for (const [pullId, pull] of this.#pulls) {
      if (pull.progress.providerId === id) this.cancelPull(pullId);
    }
    this.#store.deleteProvider(id);
  }

  async models(provider: Provider, refresh: boolean): Promise<ModelInfo[]> {
    const saved = this.#lists.get(provider.id);
    if (saved && !refresh && Date.now() - saved.at < LIST_LIFETIME) return saved.models;
    const running = this.#loading.get(provider.id);
    if (running) return running;
    const task = this.#loadModels(provider).finally(() => this.#loading.delete(provider.id));
    this.#loading.set(provider.id, task);
    return task;
  }

  async #loadModels(provider: Provider): Promise<ModelInfo[]> {
    try {
      const models = await this.#fetchModels(this.connection(provider));
      this.#lists.set(provider.id, { at: Date.now(), models });
      this.setStatus(provider.id, null);
      return models;
    } catch (error) {
      this.setStatus(provider.id, error);
      throw error;
    }
  }

  /** Tries the address as given, and with "/v1" behind it when that part was forgotten. */
  async #reach(
    provider: Pick<Provider, 'kind' | 'presetId' | 'name' | 'baseUrl'>,
    apiKey: string | null,
  ): Promise<{ baseUrl: string; models: ModelInfo[] }> {
    const { baseUrl } = provider;
    try {
      return { baseUrl, models: await this.#fetchModels(connectionFor(provider, apiKey)) };
    } catch (error) {
      const noPath = provider.kind === 'compatible' && new URL(baseUrl).pathname === '/';
      if (!noPath || !(error instanceof ProviderError) || !['not_found', 'bad_request'].includes(error.code)) throw error;
      const longer = `${baseUrl}/v1`;
      try {
        return { baseUrl: longer, models: await this.#fetchModels(connectionFor({ ...provider, baseUrl: longer }, apiKey)) };
      } catch (second) {
        // A key problem there means the longer address was right.
        throw second instanceof ProviderError && second.code === 'auth' ? second : error;
      }
    }
  }

  async #fetchModels(connection: Connection): Promise<ModelInfo[]> {
    const signal = AbortSignal.timeout(LIST_TIMEOUT);
    const adapter = adapterFor(connection.kind);
    try {
      const [models] = await Promise.all([
        adapter.listModels(connection, signal),
        adapter.verifyKey?.(connection, signal),
      ]);
      return models;
    } catch (error) {
      if (signal.aborted) throw new ProviderError('timeout', `${connection.name} took too long to answer. Try again.`);
      throw error;
    }
  }

  /** What a model can do. Falls back to what we knew before when the service doesn't answer. */
  async info(provider: Provider, model: string, known: ModelInfo | null = null): Promise<ModelInfo | null> {
    const key = `${provider.id} ${model}`;
    const saved = this.#details.get(key);
    if (saved && Date.now() - saved.at < LIST_LIFETIME) return saved.info ?? known;
    const listed = this.#lists.get(provider.id)?.models.find((item) => item.id === model);
    let info: ModelInfo | null = null;
    try {
      // Ollama's list says nothing about abilities. The others tell everything at once.
      info =
        listed && provider.kind !== 'ollama'
          ? listed
          : await describeModel(this.connection(provider), model, AbortSignal.timeout(15_000));
    } catch {
      return listed ?? known;
    }
    if (info && listed) info = { ...listed, ...info, name: listed.name };
    this.#details.set(key, { at: Date.now(), info });
    return info ?? known;
  }

  /** Records whether a service works, and tells the devices only when that changes. */
  setStatus(id: string, error: unknown): void {
    const provider = this.#store.providers.get(id);
    if (!provider) return;
    const status = error ? 'error' : 'ok';
    const statusMessage = error ? messageOf(error) : null;
    if (provider.status === status && provider.statusMessage === statusMessage) return;
    this.#store.saveProvider({ ...provider, status, statusMessage, checkedAt: Date.now() });
  }

  /** Asks the services on your own computers whether they are up. */
  async pingLocal(): Promise<void> {
    const local = [...this.#store.providers.values()].filter(
      (provider) => connectionFor(provider, null).local && !this.#loading.has(provider.id),
    );
    await Promise.all(local.map((provider) => this.#loadModels(provider).catch(() => {})));
  }

  /** Looks for AI programs that are already running on this computer. */
  async detect(): Promise<FoundServer[]> {
    const known = new Set([...this.#store.providers.values()].map((provider) => provider.baseUrl));
    const hosts = ['localhost', 'host.docker.internal'];
    const tries = PRESETS.filter((preset) => preset.where === 'local').flatMap((preset) =>
      hosts.map(async (host): Promise<FoundServer | null> => {
        const baseUrl = preset.baseUrl.replace('localhost', host);
        if (known.has(baseUrl)) return null;
        try {
          const connection = connectionFor({ ...preset, presetId: preset.id, baseUrl }, null);
          const models = await adapterFor(preset.kind).listModels(connection, AbortSignal.timeout(3000));
          return { presetId: preset.id, baseUrl, models: models.length };
        } catch {
          return null;
        }
      }),
    );
    const found = (await Promise.all(tries)).filter((item) => item !== null);
    // Inside Docker both names can lead to the same program.
    return found.filter((item, i) => found.findIndex((other) => other.presetId === item.presetId) === i);
  }

  pulls(): PullProgress[] {
    return [...this.#pulls.values()].map((pull) => pull.progress);
  }

  startPull(provider: Provider, model: string): PullProgress {
    for (const { progress } of this.#pulls.values()) {
      if (progress.providerId === provider.id && progress.model === model && progress.state === 'running') return progress;
    }
    const controller = new AbortController();
    const pull = {
      controller,
      progress: {
        id: newId(),
        providerId: provider.id,
        model,
        status: 'starting',
        completed: 0,
        total: 0,
        state: 'running',
        error: null,
      } as PullProgress,
    };
    this.#pulls.set(pull.progress.id, pull);
    void this.#pull(provider, pull);
    return pull.progress;
  }

  async #pull(provider: Provider, pull: { progress: PullProgress; controller: AbortController }): Promise<void> {
    const { signal } = pull.controller;
    const report = (patch: Partial<PullProgress>): void => {
      pull.progress = { ...pull.progress, ...patch };
      this.#store.onEvent({ type: 'pull', pull: pull.progress });
    };
    report({});
    let last = 0;
    try {
      for await (const step of pullModel(this.connection(provider), pull.progress.model, signal)) {
        if (Date.now() - last < 250 && step.status === pull.progress.status) continue;
        last = Date.now();
        report(step);
      }
      await this.models(provider, true).catch(() => {});
      report({ state: 'done', status: 'success' });
    } catch (error) {
      report({ state: 'error', error: signal.aborted ? 'The download was cancelled.' : messageOf(error) });
    }
    setTimeout(() => this.#pulls.delete(pull.progress.id), 60_000).unref();
  }

  cancelPull(id: string): void {
    this.#pulls.get(id)?.controller.abort(new Error('Cancelled'));
  }

  stop(): void {
    for (const pull of this.#pulls.values()) pull.controller.abort(new Error('Stopping'));
  }
}

export function messageOf(error: unknown): string {
  if (error instanceof ProviderError) return error.message;
  return 'Something went wrong. Try again.';
}

function cleanKey(key: string | undefined): string | null {
  const cleaned = (key ?? '').trim().replace(/^Bearer\s+/i, '');
  if (!cleaned) return null;
  // Keys are sent in a header, which can only hold plain characters.
  if (!/^[\x21-\x7e]+$/.test(cleaned)) {
    throw new ProviderError('auth', 'That key contains a space or an unusual character. Copy it again.');
  }
  return cleaned;
}

function cleanUrl(value: string, kind: ProviderKind): string {
  let text = value.trim().replace(/\/+$/, '');
  if (!text) throw new ProviderError('bad_request', 'Enter the address of the service.');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `http://${text}`;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new ProviderError('bad_request', `“${value.trim()}” isn’t a valid address.`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ProviderError('bad_request', 'The address must start with http:// or https://.');
  }
  // People often paste the full address of a request.
  url.pathname = url.pathname.replace(/\/(?:chat\/completions|completions|models|api\/chat|api\/generate)\/?$/, '');
  if (kind === 'ollama') url.pathname = url.pathname.replace(/\/(?:v1|api)\/?$/, '');
  url.search = '';
  url.hash = '';
  return url.href.replace(/\/+$/, '');
}
