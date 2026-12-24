import type { Effort, ModelInfo, ProviderKind } from '../../shared/types.ts';

/** Where to send requests, and how to sign in there. */
export interface Connection {
  kind: ProviderKind;
  presetId: string;
  /** The service's name in messages to the user. */
  name: string;
  baseUrl: string;
  apiKey: string | null;
  /** Runs on the user's own computer or network. */
  local: boolean;
}

export type TurnPart =
  | { type: 'text'; text: string }
  | { type: 'image'; name: string; mime: string; data: Buffer }
  | { type: 'pdf'; name: string; data: Buffer };

export interface Turn {
  role: 'user' | 'assistant';
  parts: TurnPart[];
}

export interface GenerateRequest {
  model: string;
  info: ModelInfo | null;
  system: string;
  turns: Turn[];
  effort: Effort | null;
  showThinking: boolean;
  temperature: number | null;
  /** Context size the user asked for. Only Ollama can change it per request. */
  contextLimit: number | null;
  signal: AbortSignal;
}

export type FinishReason = 'stop' | 'length' | 'refusal' | 'filtered' | 'context';

export interface Usage {
  inputTokens?: number;
  outputTokens?: number;
}

export type StreamEvent =
  /** The service took the request and is working on it. */
  | { type: 'accepted' }
  | { type: 'text'; text: string }
  | { type: 'thinking'; text: string }
  /** Everything sent as text so far turned out to be thinking. */
  | { type: 'text-was-thinking' }
  | {
      type: 'finish';
      reason: FinishReason;
      usage: Usage;
      /** What the service said about a refusal. */
      detail?: string | null;
      /** Set when a different model finished the reply. */
      answeredBy?: string;
    };

export interface Adapter {
  listModels(connection: Connection, signal: AbortSignal): Promise<ModelInfo[]>;
  /** Looks up one model in more detail than the list has. */
  describeModel?(connection: Connection, id: string, signal: AbortSignal): Promise<ModelInfo | null>;
  /** Checks the key where listing the models doesn't. Throws when it is wrong. */
  verifyKey?(connection: Connection, signal: AbortSignal): Promise<void>;
  stream(connection: Connection, request: GenerateRequest): AsyncGenerator<StreamEvent>;
}

/** A model we know nothing about beyond its id. */
export function bareModel(id: string, name = id): ModelInfo {
  return {
    id,
    name,
    contextLength: null,
    maxOutput: null,
    images: null,
    pdfs: null,
    thinking: null,
    efforts: [],
  };
}
