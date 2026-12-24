import Anthropic, {
  APIConnectionError,
  APIConnectionTimeoutError,
  APIError,
  APIUserAbortError,
  CredentialsError,
} from '@anthropic-ai/sdk';
import type { Effort, ModelInfo } from '../../shared/types.ts';
import { describeError, networkError, ProviderError } from './errors.ts';
import type { Adapter, Connection, FinishReason, GenerateRequest, StreamEvent, Turn } from './types.ts';

/** Lets the API answer with another Claude model when the chosen one declines a request. */
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
/** Used only when the API didn't tell us the model's own limit. */
const SAFE_MAX_TOKENS = 8192;
const MAX_TOKENS = 64_000;

function createClient(connection: Connection): Anthropic {
  // Without a key the SDK looks for ANTHROPIC_API_KEY, or a sign-in made with `ant auth login`.
  return new Anthropic({
    ...(connection.apiKey ? { apiKey: connection.apiKey, authToken: null } : {}),
    baseURL: connection.baseUrl,
    maxRetries: 2,
  });
}

type BetaModel = Awaited<ReturnType<Anthropic['beta']['models']['list']>>['data'][number];

function toModelInfo(model: BetaModel): ModelInfo {
  const capabilities = model.capabilities;
  const effort = capabilities?.effort;
  const efforts: Effort[] = [];
  if (effort?.supported) {
    for (const level of ['low', 'medium', 'high', 'xhigh', 'max'] as const) {
      if (effort[level]?.supported) efforts.push(level);
    }
  }
  const created = Date.parse(model.created_at);
  return {
    id: model.id,
    name: model.display_name,
    contextLength: model.max_input_tokens || null,
    maxOutput: model.max_tokens || null,
    images: capabilities ? capabilities.image_input.supported : null,
    pdfs: capabilities ? capabilities.pdf_input.supported : null,
    thinking: capabilities ? capabilities.thinking.types.adaptive.supported : null,
    efforts,
    deprecated: model.lifecycle === 'deprecated',
    createdAt: created > 0 ? Math.round(created / 1000) : null,
    refusalFallback: Boolean(model.allowed_fallback_models?.length),
  };
}

type BetaMessageParam = Anthropic.Beta.BetaMessageParam;
type BetaBlockParam = Anthropic.Beta.BetaContentBlockParam;

function toMessage(turn: Turn): BetaMessageParam {
  if (turn.role === 'assistant') {
    return {
      role: 'assistant',
      content: turn.parts.map((part) => (part.type === 'text' ? part.text : '')).join('\n\n'),
    };
  }
  const content = turn.parts.map((part): BetaBlockParam => {
    switch (part.type) {
      case 'text':
        return { type: 'text', text: part.text };
      case 'image':
        return {
          type: 'image',
          source: {
            type: 'base64',
            media_type: part.mime as 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp',
            data: part.data.toString('base64'),
          },
        };
      case 'pdf':
        return {
          type: 'document',
          title: part.name,
          source: { type: 'base64', media_type: 'application/pdf', data: part.data.toString('base64') },
        };
    }
  });
  return { role: 'user', content };
}

function toProviderError(connection: Connection, error: unknown, model: string | null): unknown {
  if (error instanceof ProviderError || error instanceof APIUserAbortError) return error;
  if (error instanceof CredentialsError) {
    return new ProviderError('auth', `Add your ${connection.name} API key in Settings, under AI services.`, {
      detail: error.message,
      cause: error,
    });
  }
  if (error instanceof APIConnectionTimeoutError) {
    return new ProviderError('timeout', `${connection.name} took too long to answer. Try again.`, { cause: error });
  }
  if (error instanceof APIConnectionError) return networkError(connection, error.cause ?? error);
  if (error instanceof APIError) {
    // An error in the middle of a stream has no useful status, so its type decides.
    const byType: Record<string, number> = {
      invalid_request_error: 400,
      authentication_error: 401,
      billing_error: 402,
      permission_error: 403,
      not_found_error: 404,
      request_too_large: 413,
      rate_limit_error: 429,
      api_error: 500,
      timeout_error: 504,
      overloaded_error: 529,
    };
    const status = error.status && error.status >= 400 ? error.status : (byType[error.type ?? ''] ?? null);
    const body = error.error as { error?: { message?: string } } | undefined;
    return describeError(connection, {
      status,
      message: body?.error?.message ?? error.message,
      code: error.type ?? null,
      model,
      cause: error,
    });
  }
  return error;
}

export const anthropic: Adapter = {
  async listModels(connection, signal) {
    try {
      const client = createClient(connection);
      const models: ModelInfo[] = [];
      for await (const model of client.beta.models.list({ limit: 1000, betas: [FALLBACK_BETA] }, { signal })) {
        if (model.lifecycle !== 'retired') models.push(toModelInfo(model));
      }
      return models;
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      throw toProviderError(connection, error, null);
    }
  },

  async describeModel(connection, id, signal) {
    try {
      const client = createClient(connection);
      return toModelInfo(await client.beta.models.retrieve(id, { betas: [FALLBACK_BETA] }, { signal }));
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      throw toProviderError(connection, error, id);
    }
  },

  async *stream(connection, request: GenerateRequest): AsyncGenerator<StreamEvent> {
    const { info, signal } = request;
    try {
      const client = createClient(connection);
      const useFallback = Boolean(info?.refusalFallback);
      const stream = client.beta.messages.stream(
        {
          model: request.model,
          max_tokens: Math.min(MAX_TOKENS, info?.maxOutput ?? SAFE_MAX_TOKENS),
          system: request.system,
          messages: request.turns.map(toMessage),
          // Reuses the part of the chat that was already sent, which costs a fraction of the price.
          cache_control: { type: 'ephemeral' },
          ...(info?.thinking
            ? { thinking: { type: 'adaptive', display: request.showThinking ? 'summarized' : 'omitted' } }
            : {}),
          ...(request.effort && request.effort !== 'none' && request.effort !== 'minimal' && info?.efforts.includes(request.effort)
            ? { output_config: { effort: request.effort } }
            : {}),
          ...(useFallback ? { betas: [FALLBACK_BETA], fallbacks: 'default' as const } : {}),
        },
        { signal },
      );

      let accepted = false;
      for await (const event of stream) {
        if (!accepted) {
          accepted = true;
          yield { type: 'accepted' };
        }
        if (event.type !== 'content_block_delta') continue;
        if (event.delta.type === 'text_delta') yield { type: 'text', text: event.delta.text };
        else if (event.delta.type === 'thinking_delta') yield { type: 'thinking', text: event.delta.thinking };
      }

      const message = await stream.finalMessage();
      const reasons: Partial<Record<NonNullable<typeof message.stop_reason>, FinishReason>> = {
        max_tokens: 'length',
        refusal: 'refusal',
        model_context_window_exceeded: 'context',
      };
      const { usage } = message;
      const switched = (usage.iterations ?? []).some((entry) => entry.type === 'fallback_message');
      yield {
        type: 'finish',
        reason: (message.stop_reason && reasons[message.stop_reason]) || 'stop',
        usage: {
          inputTokens:
            usage.input_tokens + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0),
          outputTokens: usage.output_tokens,
        },
        detail: message.stop_details?.type === 'refusal' ? message.stop_details.explanation : null,
        ...(switched ? { answeredBy: message.model } : {}),
      };
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      throw toProviderError(connection, error, request.model);
    }
  },
};
