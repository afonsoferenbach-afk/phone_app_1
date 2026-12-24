import type { ModelInfo } from '../../shared/types.ts';
import { describeError, networkError, ProviderError } from './errors.ts';
import { joinUrl, parseJson, readSse, request, requestJson } from './http.ts';
import { type Adapter, bareModel, type Connection, type GenerateRequest, type StreamEvent, type Turn } from './types.ts';

/** Models in the list that can't hold a written conversation through this API. */
const NOT_CHAT =
  /embedding|tts|whisper|transcri|audio|realtime|live|image|dall-e|moderation|sora|babbage|davinci|instruct|search-(?:preview|api)|computer-use|deep-research/i;
const REASONING = /^(?:ft:)?(?:o\d|gpt-(?:[5-9]|\d{2,}))(?!.*chat-latest)/i;

interface OpenAiModel {
  id: string;
  created?: number;
}

function headers(connection: Connection): Record<string, string> {
  return connection.apiKey ? { authorization: `Bearer ${connection.apiKey}` } : {};
}

/** "gpt-6.1-mini-2026-08-07" reads better as "GPT-6.1 mini (2026-08-07)". */
export function prettyOpenAiName(id: string): string {
  const dated = /^(.*?)-(\d{4}-\d{2}-\d{2})$/.exec(id);
  const base = dated ? dated[1]! : id;
  const named = /^(chatgpt|gpt)-([\w.]+)(?:-(.+))?$/i.exec(base);
  const name = named
    ? `${named[1]!.toLowerCase() === 'gpt' ? 'GPT' : 'ChatGPT'}-${named[2]}${named[3] ? ` ${named[3].replace(/-/g, ' ')}` : ''}`
    : base;
  return dated ? `${name} (${dated[2]})` : name;
}

function toModelInfo(model: OpenAiModel): ModelInfo {
  const reasoning = REASONING.test(model.id);
  return {
    ...bareModel(model.id, prettyOpenAiName(model.id)),
    pdfs: true,
    thinking: reasoning ? true : null,
    efforts: reasoning ? ['low', 'medium', 'high'] : [],
    createdAt: model.created ?? null,
  };
}

function toInput(turn: Turn): unknown {
  if (turn.role === 'assistant') {
    return {
      role: 'assistant',
      content: turn.parts.map((part) => (part.type === 'text' ? part.text : '')).join('\n\n'),
    };
  }
  return {
    role: 'user',
    content: turn.parts.map((part) => {
      switch (part.type) {
        case 'text':
          return { type: 'input_text', text: part.text };
        case 'image':
          return {
            type: 'input_image',
            detail: 'auto',
            image_url: `data:${part.mime};base64,${part.data.toString('base64')}`,
          };
        case 'pdf':
          return {
            type: 'input_file',
            filename: part.name,
            file_data: `data:application/pdf;base64,${part.data.toString('base64')}`,
          };
      }
    }),
  };
}

interface ResponsesEvent {
  type: string;
  delta?: string;
  code?: string | null;
  message?: string;
  response?: {
    error?: { code?: string; message?: string } | null;
    incomplete_details?: { reason?: string } | null;
    usage?: { input_tokens?: number; output_tokens?: number } | null;
  };
}

/** OpenAI's own Responses API. */
export const openai: Adapter = {
  async listModels(connection, signal) {
    const { data } = await requestJson<{ data?: OpenAiModel[] }>(connection, joinUrl(connection.baseUrl, '/models'), {
      headers: headers(connection),
      signal,
      idleTimeout: 30_000,
    });
    return (data ?? [])
      .filter((model) => !NOT_CHAT.test(model.id))
      .sort((a, b) => (b.created ?? 0) - (a.created ?? 0) || a.id.localeCompare(b.id))
      .map(toModelInfo);
  },

  describeModel: async (_connection, id) => toModelInfo({ id }),

  async *stream(connection, input: GenerateRequest): AsyncGenerator<StreamEvent> {
    const { signal, model } = input;
    const reasoning = {
      ...(input.effort ? { effort: input.effort } : {}),
      ...(input.showThinking && input.info?.thinking ? { summary: 'auto' } : {}),
    };
    const send = (withReasoning: boolean) =>
      request(
        connection,
        joinUrl(connection.baseUrl, '/responses'),
        {
          method: 'POST',
          headers: headers(connection),
          signal,
          body: {
            model,
            instructions: input.system,
            input: input.turns.map(toInput),
            stream: true,
            // Chats stay in your own database only.
            store: false,
            ...(withReasoning && Object.keys(reasoning).length ? { reasoning } : {}),
          },
        },
        model,
      );

    let response;
    try {
      response = await send(true);
    } catch (error) {
      // Not every model or account may set the effort or see summaries. Answer without them.
      const optional = error instanceof ProviderError && error.status === 400 && /reasoning|effort|summar/i.test(error.detail ?? '');
      if (!optional || !Object.keys(reasoning).length) throw error;
      response = await send(false);
    }
    yield { type: 'accepted' };

    let summaries = 0;
    let refusal = '';
    for await (const { data } of readSse(connection, response, signal)) {
      const event = parseJson<ResponsesEvent>(data);
      switch (event?.type) {
        case 'response.output_text.delta':
          if (event.delta) yield { type: 'text', text: event.delta };
          break;
        case 'response.refusal.delta':
          refusal += event.delta ?? '';
          break;
        case 'response.reasoning_summary_part.added':
          if (summaries++) yield { type: 'thinking', text: '\n\n' };
          break;
        case 'response.reasoning_summary_text.delta':
          if (event.delta) yield { type: 'thinking', text: event.delta };
          break;
        case 'response.completed':
        case 'response.incomplete': {
          const usage = event.response?.usage;
          const cause = event.response?.incomplete_details?.reason;
          yield {
            type: 'finish',
            reason: refusal ? 'refusal' : cause === 'max_output_tokens' ? 'length' : cause ? 'filtered' : 'stop',
            detail: refusal || null,
            usage: { inputTokens: usage?.input_tokens, outputTokens: usage?.output_tokens },
          };
          return;
        }
        case 'response.failed':
        case 'error': {
          const error = event.response?.error ?? event;
          throw describeError(connection, {
            status: null,
            message: error.message ?? null,
            code: error.code ?? null,
            model,
          });
        }
      }
    }
    throw networkError(connection, new Error('The reply ended before it was complete.'));
  },
};
