import type { Effort, ModelInfo } from '../../shared/types.ts';
import { describeError, networkError, ProviderError } from './errors.ts';
import { joinUrl, parseJson, readSse, request, requestJson } from './http.ts';
import type { Adapter, Connection, FinishReason, GenerateRequest, StreamEvent, Turn } from './types.ts';

const NOT_CHAT = /embedding|aqa|imagen|veo|lyria|tts|image|audio|live|robotics|computer-use|deep-research/i;
/** Gemini 3 and later take a thinking level. Older ones take a token budget, which this app doesn't set. */
const HAS_LEVELS = /^gemini-(?:[3-9]|\d{2,})/i;

interface GeminiModel {
  name: string;
  displayName?: string;
  inputTokenLimit?: number;
  outputTokenLimit?: number;
  supportedGenerationMethods?: string[];
  thinking?: boolean;
}

interface GeminiChunk {
  candidates?: {
    content?: { parts?: { text?: string; thought?: boolean }[] };
    finishReason?: string;
    finishMessage?: string;
  }[];
  promptFeedback?: { blockReason?: string; blockReasonMessage?: string };
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
  error?: { code?: number; message?: string; status?: string };
}

function headers(connection: Connection): Record<string, string> {
  return connection.apiKey ? { 'x-goog-api-key': connection.apiKey } : {};
}

function isGemma(id: string): boolean {
  return id.startsWith('gemma');
}

function toModelInfo(model: GeminiModel): ModelInfo {
  const id = model.name.replace(/^models\//, '');
  return {
    id,
    name: model.displayName || id,
    contextLength: model.inputTokenLimit ?? null,
    maxOutput: model.outputTokenLimit ?? null,
    images: isGemma(id) ? null : true,
    pdfs: !isGemma(id),
    thinking: Boolean(model.thinking),
    efforts: model.thinking && HAS_LEVELS.test(id) ? ['low', 'medium', 'high'] : [],
  };
}

function toContent(turn: Turn): { role: string; parts: unknown[] } {
  return {
    role: turn.role === 'assistant' ? 'model' : 'user',
    parts: turn.parts.map((part) => {
      if (part.type === 'text') return { text: part.text };
      const mimeType = part.type === 'pdf' ? 'application/pdf' : part.mime;
      return { inlineData: { mimeType, data: part.data.toString('base64') } };
    }),
  };
}

function thinkingLevel(effort: Effort): string {
  return effort === 'none' ? 'MINIMAL' : effort === 'max' ? 'XHIGH' : effort.toUpperCase();
}

const FILTERED = new Set(['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'LANGUAGE']);

export const gemini: Adapter = {
  async listModels(connection, signal) {
    const models: GeminiModel[] = [];
    let pageToken = '';
    do {
      const query = `?pageSize=1000${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
      const page = await requestJson<{ models?: GeminiModel[]; nextPageToken?: string }>(
        connection,
        joinUrl(connection.baseUrl, `/models${query}`),
        { headers: headers(connection), signal, idleTimeout: 30_000 },
      );
      models.push(...(page.models ?? []));
      pageToken = page.nextPageToken ?? '';
    } while (pageToken && models.length < 5000);

    const seen = new Set<string>();
    return models
      .filter((model) => model.supportedGenerationMethods?.includes('generateContent') && !NOT_CHAT.test(model.name))
      .map(toModelInfo)
      .filter((model) => !seen.has(model.id) && seen.add(model.id))
      .sort((a, b) => newestFirst(a.id, b.id));
  },

  async describeModel(connection, id, signal) {
    const model = await requestJson<GeminiModel>(
      connection,
      joinUrl(connection.baseUrl, `/models/${encodeURIComponent(id)}`),
      { headers: headers(connection), signal, idleTimeout: 30_000 },
      id,
    );
    return toModelInfo(model);
  },

  async *stream(connection, input: GenerateRequest): AsyncGenerator<StreamEvent> {
    const { signal, model } = input;
    const contents = input.turns.map(toContent);
    // Gemma models have no place for instructions, so those go in front of the first message.
    if (isGemma(model)) contents[0]?.parts.unshift({ text: `${input.system}\n\n---\n` });

    const thinkingConfig = {
      ...(input.effort ? { thinkingLevel: thinkingLevel(input.effort) } : {}),
      ...(input.showThinking && input.info?.thinking ? { includeThoughts: true } : {}),
    };
    const send = (withThinking: boolean) =>
      request(
        connection,
        joinUrl(connection.baseUrl, `/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`),
        {
          method: 'POST',
          headers: headers(connection),
          signal,
          body: {
            contents,
            ...(isGemma(model) ? {} : { systemInstruction: { parts: [{ text: input.system }] } }),
            generationConfig: {
              ...(input.temperature === null ? {} : { temperature: input.temperature }),
              ...(withThinking && Object.keys(thinkingConfig).length ? { thinkingConfig } : {}),
            },
          },
        },
        model,
      );

    let response;
    try {
      response = await send(true);
    } catch (error) {
      const optional = error instanceof ProviderError && error.status === 400 && /thinking|thought/i.test(error.detail ?? '');
      if (!optional || !Object.keys(thinkingConfig).length) throw error;
      response = await send(false);
    }
    yield { type: 'accepted' };

    let usage: GeminiChunk['usageMetadata'];
    let reason: FinishReason | null = null;
    let detail: string | null = null;
    for await (const { data } of readSse(connection, response, signal)) {
      const chunk = parseJson<GeminiChunk>(data);
      if (!chunk) continue;
      if (chunk.error) {
        throw describeError(connection, {
          status: chunk.error.code ?? null,
          message: chunk.error.message ?? null,
          code: chunk.error.status ?? null,
          model,
        });
      }
      usage = chunk.usageMetadata ?? usage;
      if (chunk.promptFeedback?.blockReason) {
        reason = 'filtered';
        detail = chunk.promptFeedback.blockReasonMessage ?? null;
      }
      const candidate = chunk.candidates?.[0];
      for (const part of candidate?.content?.parts ?? []) {
        if (part.text) yield { type: part.thought ? 'thinking' : 'text', text: part.text };
      }
      if (candidate?.finishReason) {
        reason = candidate.finishReason === 'MAX_TOKENS' ? 'length' : FILTERED.has(candidate.finishReason) ? 'filtered' : 'stop';
        detail = candidate.finishMessage ?? null;
      }
    }
    if (!reason) throw networkError(connection, new Error('The reply ended before it was complete.'));
    yield {
      type: 'finish',
      reason,
      detail,
      usage: {
        inputTokens: usage?.promptTokenCount,
        outputTokens: usage && (usage.candidatesTokenCount ?? 0) + (usage.thoughtsTokenCount ?? 0),
      },
    };
  },
};

/** The list has no dates, but the version number is in the name. */
function newestFirst(a: string, b: string): number {
  const version = (id: string): number => {
    const match = /^gemini-(\d+(?:\.\d+)?)/.exec(id);
    return match ? Number(match[1]) : id.startsWith('gemini-') ? 0.5 : 0;
  };
  return version(b) - version(a) || a.localeCompare(b);
}
