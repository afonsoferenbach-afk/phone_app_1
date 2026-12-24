import { EFFORTS, type Effort, type ModelInfo } from '../../shared/types.ts';
import { describeError, networkError, ProviderError } from './errors.ts';
import { joinUrl, parseJson, readSse, request, requestJson } from './http.ts';
import { ThinkSplitter } from './think.ts';
import {
  type Adapter,
  type Connection,
  type FinishReason,
  type GenerateRequest,
  type StreamEvent,
  type Turn,
  type Usage,
} from './types.ts';

/** Names of models that make pictures, sound or numbers instead of conversation. */
const NOT_CHAT =
  /embed|whisper|tts|rerank|moderation|guard|stable-diffusion|sdxl|flux|dall-e|imagen|\bveo\b|sora|transcri|speech|ocr|\bbge-|\bclip\b|\bvoxtral.*transcribe/i;

type Json = Record<string, unknown>;

function headers(connection: Connection): Record<string, string> {
  return connection.apiKey ? { authorization: `Bearer ${connection.apiKey}` } : {};
}

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const asNumber = (...values: unknown[]): number | null => {
  for (const value of values) if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  return null;
};
const asBoolean = (...values: unknown[]): boolean | null => {
  for (const value of values) if (typeof value === 'boolean') return value;
  return null;
};
const asStrings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

function asEfforts(value: unknown): Effort[] {
  const listed = asStrings(value);
  return EFFORTS.filter((effort) => listed.includes(effort));
}

/** Services describe their models in different ways. This reads what each one offers. */
function toModelInfo(raw: Json): ModelInfo | null {
  const id = typeof raw['id'] === 'string' ? raw['id'] : '';
  if (!id) return null;
  const capabilities = isObject(raw['capabilities']) ? raw['capabilities'] : {};
  const architecture = isObject(raw['architecture']) ? raw['architecture'] : {};
  const topProvider = isObject(raw['top_provider']) ? raw['top_provider'] : {};
  const reasoning = isObject(raw['reasoning']) ? raw['reasoning'] : null;
  const pricing = isObject(raw['pricing']) ? raw['pricing'] : {};
  const inputs = asStrings(architecture['input_modalities'] ?? raw['input_modalities']);
  const outputs = asStrings(architecture['output_modalities'] ?? raw['output_modalities']);
  const parameters = asStrings(raw['supported_parameters']);

  const type = typeof raw['type'] === 'string' ? raw['type'].toLowerCase() : '';
  const chat = asBoolean(capabilities['completion_chat'], raw['supports_chat']);
  if (chat === false || raw['active'] === false) return null;
  if (outputs.length && !outputs.includes('text')) return null;
  if (['embedding', 'embeddings', 'image', 'audio', 'moderation', 'rerank', 'video', 'transcribe'].includes(type)) return null;
  if (chat === null && !outputs.length && NOT_CHAT.test(id)) return null;

  // "Anthropic: Claude Opus" and "meta-llama/Llama" both name the maker first.
  let name = [raw['display_name'], raw['name']].find((v): v is string => typeof v === 'string' && v !== '') ?? id;
  let family: string | undefined;
  const colon = /^([^:/]{2,30}): (.+)$/.exec(name);
  if (colon) [family, name] = [colon[1], colon[2]!];
  else if (id.includes('/')) {
    const parts = id.split('/');
    family = parts[0] === 'accounts' ? undefined : parts[0];
    if (name === id) name = parts[parts.length - 1]!;
  }

  // Hugging Face lists the companies that run each model, every one with its own limit.
  const hosts = Array.isArray(raw['providers']) ? raw['providers'].filter(isObject) : [];
  const hostContexts = hosts.map((host) => asNumber(host['context_length'])).filter((n) => n !== null);

  const thinks = parameters.length ? parameters.includes('reasoning') : asBoolean(capabilities['reasoning'], raw['supports_reasoning']);
  const listedEfforts = asEfforts(reasoning?.['supported_efforts'] ?? raw['reasoning_efforts']);
  const prices = [pricing['prompt'], pricing['completion']];
  return {
    id,
    name,
    ...(family ? { family } : {}),
    contextLength: asNumber(
      raw['context_length'],
      raw['context_window'],
      raw['max_context_length'],
      raw['max_model_len'],
      topProvider['context_length'],
      hostContexts.length ? Math.max(...hostContexts) : null,
      isObject(raw['meta']) ? raw['meta']['n_ctx'] : null,
      isObject(raw['meta']) ? raw['meta']['n_ctx_train'] : null,
    ),
    maxOutput: asNumber(topProvider['max_completion_tokens'], raw['max_completion_tokens'], raw['max_output_tokens']),
    images: inputs.length
      ? inputs.includes('image')
      : asBoolean(capabilities['vision'], raw['supports_image_in'], raw['supports_image_input'], raw['supports_vision']),
    pdfs: false,
    thinking: thinks,
    efforts: listedEfforts.length ? listedEfforts : thinks && parameters.length ? ['low', 'medium', 'high'] : [],
    ...(id.endsWith(':free') || (prices[0] === '0' && prices[1] === '0') ? { free: true } : {}),
    ...(raw['deprecation'] || raw['expiration_date'] ? { deprecated: true } : {}),
    createdAt: asNumber(raw['created']),
  };
}

function textOf(turn: Turn): string {
  return turn.parts
    .map((part) => (part.type === 'text' ? part.text : ''))
    .filter(Boolean)
    .join('\n\n');
}

function toMessage(turn: Turn): Json {
  if (turn.role === 'assistant' || turn.parts.every((part) => part.type === 'text')) {
    return { role: turn.role, content: textOf(turn) };
  }
  return {
    role: 'user',
    content: turn.parts.flatMap((part): Json[] => {
      if (part.type === 'text') return [{ type: 'text', text: part.text }];
      if (part.type === 'image') {
        return [{ type: 'image_url', image_url: { url: `data:${part.mime};base64,${part.data.toString('base64')}` } }];
      }
      return [];
    }),
  };
}

/** Request fields that some services or models refuse. The request is repeated without the one they name. */
type Extra = 'stream_options' | 'reasoning' | 'temperature' | 'system' | 'budget';
const REFUSED: [Extra, RegExp][] = [
  ['stream_options', /stream_options|include_usage/i],
  ['reasoning', /reasoning|effort/i],
  ['temperature', /temperature/i],
  ['system', /system (?:role|message|prompt)|role.{0,20}system|developer instruction|roles must alternate|jinja|chat template/i],
];

function buildBody(connection: Connection, input: GenerateRequest, extras: Set<Extra>, budget: number | null): Json {
  const messages = input.turns.map(toMessage);
  if (extras.has('system')) messages.unshift({ role: 'system', content: input.system });
  else foldSystem(messages, input.system);

  const { effort } = input;
  const openRouter = connection.presetId === 'openrouter';
  const wantsReasoning = extras.has('reasoning') && (effort || (openRouter && input.showThinking && input.info?.thinking));
  return {
    model: input.model,
    messages,
    stream: true,
    ...(extras.has('stream_options') ? { stream_options: { include_usage: true } } : {}),
    ...(extras.has('temperature') && input.temperature !== null ? { temperature: input.temperature } : {}),
    ...(wantsReasoning ? (openRouter ? { reasoning: effort ? { effort } : { enabled: true } } : { reasoning_effort: effort }) : {}),
    ...(budget ? { max_tokens: budget } : {}),
  };
}

/** Puts the instructions in front of the first message, for models without a place for them. */
function foldSystem(messages: Json[], system: string): void {
  const first = messages[0];
  if (!first) return;
  const lead = `${system}\n\n---\n\n`;
  first['content'] = Array.isArray(first['content'])
    ? [{ type: 'text', text: lead }, ...first['content']]
    : lead + String(first['content']);
}

interface ChatChunk {
  choices?: {
    delta?: { content?: unknown; reasoning_content?: unknown; reasoning?: unknown };
    message?: { content?: unknown; reasoning_content?: unknown; reasoning?: unknown };
    finish_reason?: string | null;
    error?: unknown;
  }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
  x_groq?: { usage?: { prompt_tokens?: number; completion_tokens?: number }; error?: unknown };
  error?: unknown;
}

/** Text comes as a string, or from Mistral as a list of thinking and text pieces. */
function* readContent(content: unknown): Generator<{ thinking: boolean; text: string }> {
  if (typeof content === 'string') {
    if (content) yield { thinking: false, text: content };
    return;
  }
  if (!Array.isArray(content)) return;
  for (const part of content.filter(isObject)) {
    if (part['type'] === 'thinking') {
      const inner = part['thinking'];
      if (typeof inner === 'string') yield { thinking: true, text: inner };
      else for (const piece of readContent(inner)) yield { thinking: true, text: piece.text };
    } else if (typeof part['text'] === 'string' && part['text']) {
      yield { thinking: false, text: part['text'] };
    }
  }
}

function finishReason(value: string): FinishReason {
  if (value === 'length' || value === 'max_tokens') return 'length';
  if (value === 'content_filter' || value === 'refusal') return 'filtered';
  return 'stop';
}

/** The Chat Completions format, which most services and local programs understand. */
export const compatible: Adapter = {
  async listModels(connection, signal) {
    const options = {
      headers: headers(connection),
      signal,
      idleTimeout: 30_000,
      connectTimeout: connection.local ? 4000 : undefined,
    };
    const body = await requestJson<unknown>(connection, joinUrl(connection.baseUrl, '/models'), options);
    // Together answers with a plain list, everyone else wraps it.
    const list = Array.isArray(body) ? body : isObject(body) ? (body['data'] ?? body['models']) : null;
    if (!Array.isArray(list)) {
      throw new ProviderError(
        'bad_request',
        `The address of ${connection.name} answered, but not with a list of models. Check that it ends in “/v1”.`,
      );
    }
    const seen = new Set<string>();
    const models = list
      .filter(isObject)
      .map(toModelInfo)
      .filter((model) => model !== null)
      .filter((model) => !seen.has(model.id) && seen.add(model.id))
      .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0) || a.name.localeCompare(b.name));
    if (connection.presetId === 'lmstudio') return enrichLmStudio(connection, models, options);
    if (connection.presetId === 'llamacpp') return enrichLlamaCpp(connection, models, options);
    return models;
  },

  async verifyKey(connection, signal) {
    // These two show their model list to anyone, so a wrong key would go unnoticed until the first message.
    const url =
      connection.presetId === 'openrouter'
        ? joinUrl(connection.baseUrl, '/key')
        : connection.presetId === 'huggingface' && connection.baseUrl.startsWith('https://router.huggingface.co')
          ? 'https://huggingface.co/api/whoami-v2'
          : null;
    if (!url || !connection.apiKey) return;
    try {
      await requestJson(connection, url, { headers: headers(connection), signal, idleTimeout: 30_000 });
    } catch (error) {
      if (error instanceof ProviderError && error.code === 'auth') throw error;
    }
  },

  async *stream(connection, input: GenerateRequest): AsyncGenerator<StreamEvent> {
    const { signal, model } = input;
    const extras = new Set<Extra>(['stream_options', 'reasoning', 'temperature', 'system', 'budget']);
    // Mistral has no such field, and sends the token count without being asked.
    if (connection.presetId === 'mistral') extras.delete('stream_options');
    let budget: number | null = null;

    let response;
    for (;;) {
      try {
        response = await request(
          connection,
          joinUrl(connection.baseUrl, '/chat/completions'),
          { method: 'POST', headers: headers(connection), signal, body: buildBody(connection, input, extras, budget) },
          model,
        );
        break;
      } catch (error) {
        if (!(error instanceof ProviderError)) throw error;
        const detail = error.detail ?? '';
        // OpenRouter reserves credit for the longest possible reply. Ask for no more than the credit allows.
        const afford = error.code === 'billing' ? /can only afford (\d+)/i.exec(detail) : null;
        if (afford && extras.has('budget') && Number(afford[1]) >= 256) {
          extras.delete('budget');
          budget = Number(afford[1]);
          continue;
        }
        const refused = [400, 422, 500].includes(error.status ?? 0) && error.code !== 'context_length'
          ? REFUSED.find(([extra, pattern]) => extras.has(extra) && pattern.test(detail))
          : undefined;
        if (!refused) throw error;
        extras.delete(refused[0]);
      }
    }
    yield { type: 'accepted' };

    const splitter = new ThinkSplitter();
    const usage: Usage = {};
    let reason: FinishReason | null = null;
    let done = false;

    const read = function* (chunk: ChatChunk): Generator<StreamEvent> {
      const problem = chunk.error ?? chunk.x_groq?.error ?? chunk.choices?.[0]?.error;
      if (problem) {
        const body = isObject(problem) ? problem : { message: problem };
        const status = Number(body['code'] ?? body['status_code'] ?? body['status']);
        throw describeError(connection, {
          status: status >= 400 && status < 600 ? status : null,
          message: typeof body['message'] === 'string' ? body['message'] : null,
          code: typeof body['code'] === 'string' ? body['code'] : typeof body['type'] === 'string' ? body['type'] : null,
          model,
        });
      }
      const counted = chunk.usage ?? chunk.x_groq?.usage;
      if (counted) {
        usage.inputTokens = counted.prompt_tokens;
        usage.outputTokens = counted.completion_tokens;
      }
      const choice = chunk.choices?.[0];
      if (!choice) return;
      const delta = choice.delta ?? choice.message ?? {};
      for (const { text } of readContent(delta.reasoning_content ?? delta.reasoning)) yield { type: 'thinking', text };
      for (const piece of readContent(delta.content)) {
        if (piece.thinking) yield { type: 'thinking', text: piece.text };
        else yield* splitter.push(piece.text);
      }
      if (choice.finish_reason === 'error') {
        throw describeError(connection, { status: null, message: null, code: null, model });
      }
      if (choice.finish_reason) reason = finishReason(choice.finish_reason);
    };

    if (/application\/json/i.test(response.headers['content-type'] ?? '')) {
      // A server that doesn't stream sends the whole reply at once.
      let body = '';
      for await (const piece of response as AsyncIterable<Buffer>) body += piece.toString('utf8');
      const chunk = parseJson<ChatChunk>(body);
      if (chunk) yield* read(chunk);
      done = Boolean(chunk);
    } else {
      for await (const { data } of readSse(connection, response, signal)) {
        if (data.trim() === '[DONE]') {
          done = true;
          break;
        }
        const chunk = parseJson<ChatChunk>(data);
        if (chunk) yield* read(chunk);
      }
    }
    yield* splitter.end();
    if (!reason && !done) throw networkError(connection, new Error('The reply ended before it was complete.'));
    yield { type: 'finish', reason: reason ?? 'stop', usage };
  },
};

type ListOptions = Parameters<typeof requestJson>[2];

/** LM Studio's own API knows more about each model than the common format has room for. */
async function enrichLmStudio(connection: Connection, models: ModelInfo[], options: ListOptions): Promise<ModelInfo[]> {
  try {
    const url = new URL('/api/v1/models', connection.baseUrl).href;
    const body = await requestJson<{ models?: Json[] }>(connection, url, options);
    const byKey = new Map((body.models ?? []).map((entry) => [String(entry['key']), entry]));
    return models
      .filter((model) => byKey.get(model.id)?.['type'] !== 'embedding')
      .map((model) => {
        const entry = byKey.get(model.id);
        if (!entry) return model;
        const capabilities = isObject(entry['capabilities']) ? entry['capabilities'] : {};
        const instances = Array.isArray(entry['loaded_instances']) ? entry['loaded_instances'].filter(isObject) : [];
        const loaded = instances.map((instance) =>
          isObject(instance['config']) ? asNumber(instance['config']['context_length']) : null,
        );
        return {
          ...model,
          name: typeof entry['display_name'] === 'string' ? entry['display_name'] : model.name,
          contextLength: asNumber(...loaded, entry['max_context_length'], model.contextLength),
          images: asBoolean(capabilities['vision'], model.images),
          sizeBytes: asNumber(entry['size_bytes']),
        };
      });
  } catch {
    // Older versions don't have it. The basic list is enough to chat.
    return models;
  }
}

async function enrichLlamaCpp(connection: Connection, models: ModelInfo[], options: ListOptions): Promise<ModelInfo[]> {
  try {
    const props = await requestJson<Json>(connection, new URL('/props', connection.baseUrl).href, options);
    const settings = isObject(props['default_generation_settings']) ? props['default_generation_settings'] : {};
    const modalities = isObject(props['modalities']) ? props['modalities'] : {};
    return models.map((model) => ({
      ...model,
      name: model.name.replace(/^.*[\\/]/, '').replace(/\.gguf$/i, ''),
      contextLength: asNumber(settings['n_ctx'], model.contextLength),
      images: asBoolean(modalities['vision'], model.images),
    }));
  } catch {
    return models;
  }
}
