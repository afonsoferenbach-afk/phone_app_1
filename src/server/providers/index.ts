import { presetById } from '../../shared/presets.ts';
import type { ModelInfo, Provider, ProviderKind } from '../../shared/types.ts';
import { anthropic } from './anthropic.ts';
import { compatible } from './compatible.ts';
import { gemini } from './gemini.ts';
import { ollama } from './ollama.ts';
import { openai } from './openai.ts';
import type { Adapter, Connection } from './types.ts';

const ADAPTERS: Record<ProviderKind, Adapter> = { anthropic, openai, gemini, ollama, compatible };

export function adapterFor(kind: ProviderKind): Adapter {
  return ADAPTERS[kind];
}

/** Whether an address is on this computer or in the home network. */
export function isLocalAddress(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase();
  } catch {
    return false;
  }
  return (
    host === 'localhost' ||
    host === 'host.docker.internal' ||
    host === '::1' ||
    /\.(?:local|lan|home|internal|localhost|ts\.net)$/.test(host) ||
    /^(?:127|10)\.\d+\.\d+\.\d+$/.test(host) ||
    /^192\.168\.\d+\.\d+$/.test(host) ||
    /^172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(host) ||
    /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+$/.test(host) ||
    /^f[cd][0-9a-f]{2}:/.test(host) ||
    !host.includes('.')
  );
}

export function connectionFor(provider: Pick<Provider, 'kind' | 'presetId' | 'name' | 'baseUrl'>, apiKey: string | null): Connection {
  return {
    kind: provider.kind,
    presetId: provider.presetId,
    name: provider.name || presetById(provider.presetId)?.name || 'This service',
    baseUrl: provider.baseUrl,
    apiKey,
    local: isLocalAddress(provider.baseUrl),
  };
}

/** Everything the service says about one model, or `null` when it doesn't know it. */
export async function describeModel(connection: Connection, id: string, signal: AbortSignal): Promise<ModelInfo | null> {
  const adapter = adapterFor(connection.kind);
  if (adapter.describeModel) return adapter.describeModel(connection, id, signal);
  const models = await adapter.listModels(connection, signal);
  return models.find((model) => model.id === id) ?? null;
}
