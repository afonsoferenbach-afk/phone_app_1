import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export type Wire = 'anthropic' | 'openai' | 'gemini' | 'ollama' | 'compatible';

export interface MockRequest {
  wire: Wire;
  model: string;
  headers: IncomingMessage['headers'];
  // The tests look into request bodies freely.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
  /** Set once the app hung up before the reply was finished. */
  aborted: boolean;
}

export interface Step {
  thinking?: string;
  text?: string;
  /** Milliseconds to wait before this step. */
  wait?: number;
  /** Ends the reply with an error in the middle of the stream. */
  error?: { type: string; message: string };
  /** Cuts the connection without a word. */
  hangUp?: boolean;
  /** Claude only: another model takes over from here. */
  fallbackTo?: string;
}

export interface MockReply {
  steps?: Step[];
  finish?: 'stop' | 'length' | 'refusal' | 'filtered';
  explanation?: string;
  /** Answers with an HTTP error instead. */
  status?: number;
  error?: unknown;
  headers?: Record<string, string>;
  usage?: { input: number; output: number };
  /** Answers with one JSON document, like servers that can't stream. */
  plainJson?: boolean;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Cuts text into small pieces, the way models send it. */
export function pieces(text: string, size = 7, wait = 0): Step[] {
  const steps: Step[] = [];
  for (let i = 0; i < text.length; i += size) steps.push({ text: text.slice(i, i + size), wait });
  return steps;
}

/** One server that pretends to be every AI service, speaking the format each of them really uses. */
export class MockAi {
  readonly requests: MockRequest[] = [];
  respond: (request: MockRequest) => MockReply | Promise<MockReply> = () => ({ steps: [{ text: 'Hello!' }] });
  apiKey: string | null = null;
  /** Extra fields for the model lists. */
  models: Record<Wire, Record<string, unknown>[]> = {
    anthropic: [
      claudeModel('claude-test-large', 'Claude Test Large', { fallbacks: ['claude-test-old'] }),
      claudeModel('claude-test-small', 'Claude Test Small', { thinking: false, effort: false }),
      claudeModel('claude-test-gone', 'Claude Test Gone', { lifecycle: 'retired' }),
    ],
    openai: [
      { id: 'gpt-9', created: 1_780_000_000, object: 'model', owned_by: 'openai' },
      { id: 'gpt-9-mini-2026-05-01', created: 1_770_000_000, object: 'model', owned_by: 'openai' },
      { id: 'text-embedding-9', created: 1_790_000_000, object: 'model', owned_by: 'openai' },
      { id: 'gpt-image-9', created: 1_790_000_000, object: 'model', owned_by: 'openai' },
    ],
    gemini: [
      geminiModel('gemini-9-pro', 'Gemini 9 Pro', true),
      geminiModel('gemini-2.5-flash', 'Gemini 2.5 Flash', true),
      geminiModel('gemma-9-27b-it', 'Gemma 9 27B', false),
      { ...geminiModel('gemini-embedding-9', 'Gemini Embedding', false), supportedGenerationMethods: ['embedContent'] },
    ],
    ollama: [
      { name: 'tinyllama:latest', model: 'tinyllama:latest', size: 637_700_138, details: { family: 'llama', parameter_size: '1B' } },
      { name: 'deep-thinker:8b', model: 'deep-thinker:8b', size: 5_200_000_000, details: { family: 'qwen3', parameter_size: '8B' } },
      { name: 'nomic-embed-text:latest', model: 'nomic-embed-text:latest', size: 270_000_000, details: { family: 'nomic-bert' } },
    ],
    compatible: [
      { id: 'maker/chat-model', object: 'model', created: 1_780_000_000 },
      { id: 'whisper-large', object: 'model', created: 1_780_000_000 },
    ],
  };
  pull: (model: string) => object[] = () => [
    { status: 'pulling manifest' },
    { status: 'pulling abc', digest: 'sha256:abc', total: 100, completed: 40 },
    { status: 'pulling abc', digest: 'sha256:abc', total: 100, completed: 100 },
    { status: 'verifying sha256 digest' },
    { status: 'success' },
  ];
  #server: Server | null = null;

  async start(port = 0): Promise<this> {
    this.#server = createServer((request, response) => {
      this.#handle(request, response).catch((error: unknown) => {
        console.error('Mock problem:', error);
        response.destroy();
      });
    });
    await new Promise<void>((resolve) => this.#server!.listen(port, '127.0.0.1', resolve));
    return this;
  }

  get origin(): string {
    return `http://127.0.0.1:${(this.#server!.address() as AddressInfo).port}`;
  }

  /** The base address to use for one kind of service. */
  url(wire: Wire): string {
    return this.origin + { anthropic: '', openai: '/openai/v1', gemini: '/v1beta', ollama: '', compatible: '/v1' }[wire];
  }

  get last(): MockRequest {
    return this.requests[this.requests.length - 1]!;
  }

  async stop(): Promise<void> {
    this.#server?.closeAllConnections();
    await new Promise<void>((resolve) => (this.#server ? this.#server.close(() => resolve()) : resolve()));
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://mock');
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const body = raw ? JSON.parse(raw) : null;
    const json = (status: number, value: unknown, headers: Record<string, string> = {}): void => {
      response.writeHead(status, { 'content-type': 'application/json', ...headers });
      response.end(JSON.stringify(value));
    };
    const path = url.pathname;
    const wire: Wire = path.startsWith('/v1/messages') || (path.startsWith('/v1/models') && request.headers['anthropic-version'])
      ? 'anthropic'
      : path.startsWith('/openai/')
        ? 'openai'
        : path.startsWith('/v1beta')
          ? 'gemini'
          : path.startsWith('/api/')
            ? 'ollama'
            : 'compatible';

    if (this.apiKey && !this.#hasKey(request, wire)) {
      return json(...unauthorized(wire));
    }

    // Lists of models
    if (wire === 'anthropic' && request.method === 'GET') {
      const id = path.split('/')[3];
      if (!id) return json(200, { data: this.models.anthropic, has_more: false, first_id: null, last_id: null });
      const model = this.models.anthropic.find((entry) => entry['id'] === id);
      return model
        ? json(200, model)
        : json(404, { type: 'error', error: { type: 'not_found_error', message: `model: ${id}` } });
    }
    if (path === '/openai/v1/models') return json(200, { object: 'list', data: this.models.openai });
    if (path === '/v1/models') return json(200, { object: 'list', data: this.models.compatible });
    if (path === '/v1/key') return json(200, { data: { label: 'test' } });
    if (path === '/v1beta/models') return json(200, { models: this.models.gemini });
    if (path === '/api/tags') return json(200, { models: this.models.ollama });
    if (path === '/api/version') return json(200, { version: '1.0.0' });
    if (path === '/api/show') {
      const thinker = String(body.model).startsWith('deep-thinker');
      return json(200, {
        capabilities: thinker ? ['completion', 'thinking', 'tools'] : ['completion'],
        model_info: { 'general.architecture': 'llama', 'llama.context_length': thinker ? 40960 : 2048 },
      });
    }
    if (path === '/api/pull') {
      response.writeHead(200, { 'content-type': 'application/x-ndjson' });
      for (const line of this.pull(body.model)) {
        response.write(JSON.stringify(line) + '\n');
        await sleep(20);
      }
      return void response.end();
    }

    // Conversations
    if (request.method !== 'POST' || !/(?:messages|responses|completions|chat|:streamGenerateContent)$/.test(path)) {
      return json(404, { error: { message: 'Not found' } });
    }
    const model = wire === 'gemini' ? decodeURIComponent(/models\/([^:]+):/.exec(path)?.[1] ?? '') : body?.model;
    const entry: MockRequest = { wire, model, headers: request.headers, body, aborted: false };
    this.requests.push(entry);
    response.on('close', () => {
      if (!response.writableFinished) entry.aborted = true;
    });
    const reply = await this.respond(entry);
    if (reply.status && reply.status >= 400) return json(reply.status, reply.error, reply.headers);
    await writers[wire](response, entry, reply);
  }

  #hasKey(request: IncomingMessage, wire: Wire): boolean {
    if (wire === 'gemini') return request.headers['x-goog-api-key'] === this.apiKey;
    return request.headers.authorization === `Bearer ${this.apiKey}` || request.headers['x-api-key'] === this.apiKey;
  }
}

function unauthorized(wire: Wire): [number, unknown] {
  switch (wire) {
    case 'anthropic':
      return [401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }];
    case 'gemini':
      return [
        400,
        {
          error: {
            code: 400,
            message: 'API key not valid. Please pass a valid API key.',
            status: 'INVALID_ARGUMENT',
            details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID' }],
          },
        },
      ];
    case 'ollama':
      return [401, { error: 'unauthorized' }];
    default:
      return [401, { error: { message: 'Incorrect API key provided', type: 'invalid_request_error', code: 'invalid_api_key' } }];
  }
}

export function claudeModel(
  id: string,
  name: string,
  options: { fallbacks?: string[]; thinking?: boolean; effort?: boolean; lifecycle?: string } = {},
): Record<string, unknown> {
  const yes = { supported: true };
  const on = (value: boolean | undefined) => ({ supported: value !== false });
  return {
    type: 'model',
    id,
    display_name: name,
    created_at: '2026-10-01T00:00:00Z',
    lifecycle: options.lifecycle ?? 'active',
    line: 'test',
    max_input_tokens: 200_000,
    max_tokens: 32_000,
    allowed_fallback_models: options.fallbacks ?? [],
    capabilities: {
      image_input: yes,
      pdf_input: yes,
      thinking: { supported: options.thinking !== false, types: { adaptive: on(options.thinking), enabled: on(options.thinking) } },
      effort: { ...on(options.effort), low: on(options.effort), medium: on(options.effort), high: on(options.effort), xhigh: null, max: on(options.effort) },
    },
  };
}

function geminiModel(id: string, displayName: string, thinking: boolean): Record<string, unknown> {
  return {
    name: `models/${id}`,
    displayName,
    inputTokenLimit: 1_048_576,
    outputTokenLimit: 65_536,
    supportedGenerationMethods: ['generateContent', 'countTokens'],
    thinking,
  };
}

type Writer = (response: ServerResponse, request: MockRequest, reply: MockReply) => Promise<void>;

function sse(response: ServerResponse): (data: unknown, event?: string) => void {
  response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' });
  return (data, event) => {
    if (event) response.write(`event: ${event}\n`);
    response.write(`data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`);
  };
}

const usageOf = (reply: MockReply) => reply.usage ?? { input: 11, output: 22 };

const writers: Record<Wire, Writer> = {
  async anthropic(response, request, reply) {
    const send = sse(response);
    const emit = (value: { type: string } & Record<string, unknown>): void => send(value, value.type);
    let servedBy = request.model;
    emit({
      type: 'message_start',
      message: {
        id: 'msg_mock',
        type: 'message',
        role: 'assistant',
        model: request.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        stop_details: null,
        usage: { input_tokens: usageOf(reply).input, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      },
    });
    send({ type: 'ping' }, 'ping');
    let index = -1;
    let open: 'thinking' | 'text' | null = null;
    const close = (): void => {
      if (open) emit({ type: 'content_block_stop', index });
      open = null;
    };
    const begin = (kind: 'thinking' | 'text'): void => {
      if (open === kind) return;
      close();
      index++;
      open = kind;
      const block = kind === 'text' ? { type: 'text', text: '' } : { type: 'thinking', thinking: '', signature: '' };
      emit({ type: 'content_block_start', index, content_block: block });
    };
    for (const step of reply.steps ?? []) {
      if (step.wait) await sleep(step.wait);
      if (step.hangUp) return void response.destroy();
      if (step.error) return void (send({ type: 'error', error: step.error }, 'error'), response.end());
      if (step.fallbackTo) {
        close();
        index++;
        const block = { type: 'fallback', from: { model: servedBy }, to: { model: step.fallbackTo }, trigger: { type: 'refusal', category: null } };
        servedBy = step.fallbackTo;
        emit({ type: 'content_block_start', index, content_block: block });
        emit({ type: 'content_block_stop', index });
      }
      if (step.thinking) {
        begin('thinking');
        emit({ type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: step.thinking } });
      }
      if (step.text) {
        begin('text');
        emit({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: step.text } });
      }
    }
    close();
    const stop = { stop: 'end_turn', length: 'max_tokens', refusal: 'refusal', filtered: 'refusal' }[reply.finish ?? 'stop'];
    emit({
      type: 'message_delta',
      delta: {
        stop_reason: stop,
        stop_sequence: null,
        stop_details: stop === 'refusal' ? { type: 'refusal', category: null, explanation: reply.explanation ?? null } : null,
      },
      usage: {
        output_tokens: usageOf(reply).output,
        ...(servedBy === request.model
          ? {}
          : { iterations: [{ type: 'message', model: request.model, input_tokens: 1, output_tokens: 1 }, { type: 'fallback_message', model: servedBy, input_tokens: 1, output_tokens: 1 }] }),
      },
    });
    emit({ type: 'message_stop' });
    response.end();
  },

  async openai(response, _request, reply) {
    const send = sse(response);
    const emit = (value: { type: string } & Record<string, unknown>): void => send(value, value.type);
    emit({ type: 'response.created', response: { id: 'resp_mock', status: 'in_progress' } });
    let summary = false;
    for (const step of reply.steps ?? []) {
      if (step.wait) await sleep(step.wait);
      if (step.hangUp) return void response.destroy();
      if (step.error) {
        emit({ type: 'response.failed', response: { status: 'failed', error: { code: step.error.type, message: step.error.message } } });
        return void response.end();
      }
      if (step.thinking) {
        if (!summary) emit({ type: 'response.reasoning_summary_part.added', summary_index: 0 });
        summary = true;
        emit({ type: 'response.reasoning_summary_text.delta', delta: step.thinking });
      }
      if (step.text) {
        emit({ type: reply.finish === 'refusal' ? 'response.refusal.delta' : 'response.output_text.delta', delta: step.text });
      }
    }
    const usage = { input_tokens: usageOf(reply).input, output_tokens: usageOf(reply).output };
    if (reply.finish === 'length' || reply.finish === 'filtered') {
      const reason = reply.finish === 'length' ? 'max_output_tokens' : 'content_filter';
      emit({ type: 'response.incomplete', response: { status: 'incomplete', incomplete_details: { reason }, usage } });
    } else {
      emit({ type: 'response.completed', response: { status: 'completed', usage } });
    }
    response.end();
  },

  async gemini(response, _request, reply) {
    const send = sse(response);
    for (const step of reply.steps ?? []) {
      if (step.wait) await sleep(step.wait);
      if (step.hangUp) return void response.destroy();
      if (step.error) {
        send({ error: { code: 503, message: step.error.message, status: step.error.type } });
        return void response.end();
      }
      const parts = [
        ...(step.thinking ? [{ text: step.thinking, thought: true }] : []),
        ...(step.text ? [{ text: step.text }] : []),
      ];
      send({ candidates: [{ index: 0, content: { role: 'model', parts } }] });
    }
    const finishReason = { stop: 'STOP', length: 'MAX_TOKENS', refusal: 'SAFETY', filtered: 'SAFETY' }[reply.finish ?? 'stop'];
    send({
      candidates: [{ index: 0, content: { role: 'model', parts: [{ text: '' }] }, finishReason }],
      usageMetadata: { promptTokenCount: usageOf(reply).input, candidatesTokenCount: usageOf(reply).output },
    });
    response.end();
  },

  async ollama(response, request, reply) {
    response.writeHead(200, { 'content-type': 'application/x-ndjson' });
    const send = (value: object): void => void response.write(JSON.stringify({ model: request.model, ...value }) + '\n');
    for (const step of reply.steps ?? []) {
      if (step.wait) await sleep(step.wait);
      if (step.hangUp) return void response.destroy();
      if (step.error) return void (send({ error: step.error.message }), response.end());
      send({ message: { role: 'assistant', content: step.text ?? '', ...(step.thinking ? { thinking: step.thinking } : {}) }, done: false });
    }
    send({
      message: { role: 'assistant', content: '' },
      done: true,
      done_reason: reply.finish === 'length' ? 'length' : 'stop',
      prompt_eval_count: usageOf(reply).input,
      eval_count: usageOf(reply).output,
    });
    response.end();
  },

  async compatible(response, request, reply) {
    const base = { id: 'chatcmpl-mock', object: 'chat.completion.chunk', model: request.model };
    const usage = { prompt_tokens: usageOf(reply).input, completion_tokens: usageOf(reply).output };
    const finish = { stop: 'stop', length: 'length', refusal: 'content_filter', filtered: 'content_filter' }[reply.finish ?? 'stop'];
    if (reply.plainJson) {
      const content = (reply.steps ?? []).map((step) => step.text ?? '').join('');
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ...base, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: finish }], usage }));
      return;
    }
    const send = sse(response);
    response.write(': OPENROUTER PROCESSING\n\n');
    send({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] });
    for (const step of reply.steps ?? []) {
      if (step.wait) await sleep(step.wait);
      if (step.hangUp) return void response.destroy();
      if (step.error) {
        send({ ...base, error: { code: 502, message: step.error.message }, choices: [{ index: 0, delta: { content: '' }, finish_reason: 'error' }] });
        return void response.end();
      }
      const delta = { ...(step.thinking ? { reasoning_content: step.thinking } : {}), ...(step.text ? { content: step.text } : {}) };
      send({ ...base, choices: [{ index: 0, delta, finish_reason: null }] });
    }
    send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: finish }] });
    if (request.body.stream_options?.include_usage) send({ ...base, choices: [], usage });
    send('[DONE]');
    response.end();
  },
};
