import type { Effort, ModelInfo, PullProgress } from '../../shared/types.ts';
import { describeError, networkError, ProviderError } from './errors.ts';
import { joinUrl, readJsonLines, request, requestJson } from './http.ts';
import { ThinkSplitter } from './think.ts';
import { type Adapter, bareModel, type Connection, type GenerateRequest, type StreamEvent, type Turn } from './types.ts';

const NOT_CHAT = /embed|bge-|minilm|rerank/i;

interface OllamaTag {
  name?: string;
  model?: string;
  size?: number;
  /** Set for models that run in Ollama's cloud. */
  remote_host?: string;
  details?: { family?: string; parameter_size?: string };
}

interface OllamaShow {
  capabilities?: string[];
  model_info?: Record<string, unknown>;
  remote_host?: string;
}

interface OllamaChunk {
  message?: { content?: string; thinking?: string };
  done?: boolean;
  done_reason?: string;
  prompt_eval_count?: number;
  eval_count?: number;
  error?: string;
}

function headers(connection: Connection): Record<string, string> {
  return connection.apiKey ? { authorization: `Bearer ${connection.apiKey}` } : {};
}

function toMessage(turn: Turn): Record<string, unknown> {
  const images = turn.parts.filter((part) => part.type === 'image');
  return {
    role: turn.role,
    content: turn.parts
      .map((part) => (part.type === 'text' ? part.text : ''))
      .filter(Boolean)
      .join('\n\n'),
    ...(images.length ? { images: images.map((part) => part.data.toString('base64')) } : {}),
  };
}

/** `think` is on or off for most models. Only gpt-oss takes levels. */
function thinkValue(effort: Effort | null): boolean | string | undefined {
  if (!effort) return undefined;
  if (effort === 'none') return false;
  return effort === 'minimal' ? 'low' : effort === 'xhigh' ? 'max' : effort;
}

/** The Ollama on your computer can pass some models on to Ollama's cloud. Their names usually end in "cloud" too. */
const isRemote = (id: string, host: string | undefined): boolean => Boolean(host) || /[-:]cloud$/i.test(id);

/** Ollama's own API, on your computer or in its cloud. */
export const ollama: Adapter = {
  async listModels(connection, signal) {
    const { models } = await requestJson<{ models?: OllamaTag[] }>(connection, joinUrl(connection.baseUrl, '/api/tags'), {
      headers: headers(connection),
      signal,
      idleTimeout: 30_000,
      connectTimeout: connection.local ? 4000 : undefined,
    });
    return (models ?? []).flatMap((tag): ModelInfo[] => {
      const id = tag.model ?? tag.name ?? '';
      if (!id || NOT_CHAT.test(id) || /bert/i.test(tag.details?.family ?? '')) return [];
      const size = tag.details?.parameter_size;
      const remote = connection.local && isRemote(id, tag.remote_host);
      return [
        {
          ...bareModel(id, id.replace(/:latest$/, '')),
          sizeBytes: connection.local && !remote ? (tag.size ?? null) : null,
          ...(size ? { detail: `${size} parameters` } : {}),
          ...(remote ? { remote } : {}),
        },
      ];
    });
  },

  async describeModel(connection, id, signal) {
    const show = await requestJson<OllamaShow>(
      connection,
      joinUrl(connection.baseUrl, '/api/show'),
      { method: 'POST', headers: headers(connection), body: { model: id }, signal, idleTimeout: 30_000 },
      id,
    );
    const contextKey = Object.keys(show.model_info ?? {}).find((key) => key.endsWith('.context_length'));
    const contextLength = contextKey ? Number(show.model_info![contextKey]) : NaN;
    const can = show.capabilities;
    const thinking = can ? can.includes('thinking') : null;
    return {
      ...bareModel(id, id.replace(/:latest$/, '')),
      contextLength: Number.isFinite(contextLength) ? contextLength : null,
      images: can ? can.includes('vision') : null,
      pdfs: false,
      thinking,
      ...(connection.local && isRemote(id, show.remote_host) ? { remote: true } : {}),
      efforts: !thinking ? [] : /gpt-oss/i.test(id) ? ['low', 'medium', 'high'] : ['none'],
    };
  },

  async *stream(connection, input: GenerateRequest): AsyncGenerator<StreamEvent> {
    const { signal, model } = input;
    const options = {
      ...(input.temperature === null ? {} : { temperature: input.temperature }),
      ...(input.contextLimit ? { num_ctx: input.contextLimit } : {}),
    };
    const think = thinkValue(input.effort);
    const send = (withThink: boolean) =>
      request(
        connection,
        joinUrl(connection.baseUrl, '/api/chat'),
        {
          method: 'POST',
          headers: headers(connection),
          signal,
          body: {
            model,
            messages: [{ role: 'system', content: input.system }, ...input.turns.map(toMessage)],
            stream: true,
            ...(withThink && think !== undefined ? { think } : {}),
            ...(Object.keys(options).length ? { options } : {}),
          },
        },
        model,
      );

    let response;
    try {
      response = await send(true);
    } catch (error) {
      const optional = error instanceof ProviderError && error.status === 400 && /think/i.test(error.detail ?? '');
      if (!optional || think === undefined) throw error;
      response = await send(false);
    }
    yield { type: 'accepted' };

    const splitter = new ThinkSplitter();
    for await (const chunk of readJsonLines<OllamaChunk>(connection, response, signal)) {
      if (chunk.error) throw describeError(connection, { status: null, message: chunk.error, code: null, model });
      if (chunk.message?.thinking) yield { type: 'thinking', text: chunk.message.thinking };
      if (chunk.message?.content) yield* splitter.push(chunk.message.content);
      if (chunk.done) {
        yield* splitter.end();
        yield {
          type: 'finish',
          reason: chunk.done_reason === 'length' ? 'length' : 'stop',
          usage: { inputTokens: chunk.prompt_eval_count, outputTokens: chunk.eval_count },
        };
        return;
      }
    }
    throw networkError(connection, new Error('The reply ended before it was complete.'));
  },
};

/** Downloads a model into Ollama, reporting progress as it goes. */
export async function* pullModel(
  connection: Connection,
  model: string,
  signal: AbortSignal,
): AsyncGenerator<Pick<PullProgress, 'status' | 'completed' | 'total'>> {
  const response = await request(
    connection,
    joinUrl(connection.baseUrl, '/api/pull'),
    { method: 'POST', headers: headers(connection), body: { model, stream: true }, signal },
    model,
  );
  // A model comes in several files. Adding them up gives one bar that only moves forward.
  const parts = new Map<string, { completed: number; total: number }>();
  let finished = false;
  for await (const line of readJsonLines<{
    status?: string;
    digest?: string;
    completed?: number;
    total?: number;
    error?: string;
  }>(connection, response, signal)) {
    if (line.error) {
      const missing = /not found|does not exist|file does not exist/i.test(line.error);
      throw new ProviderError(
        missing ? 'not_found' : 'server',
        missing ? `Ollama has no model called “${model}”.` : `The download of ${model} failed.`,
        { detail: line.error },
      );
    }
    if (line.digest && line.total) {
      parts.set(line.digest, { completed: line.completed ?? 0, total: line.total });
    }
    if (line.status === 'success') finished = true;
    let completed = 0;
    let total = 0;
    for (const part of parts.values()) {
      completed += part.completed;
      total += part.total;
    }
    yield { status: line.status ?? '', completed, total };
  }
  if (!finished) throw networkError(connection, new Error('The download ended before it was complete.'));
}
