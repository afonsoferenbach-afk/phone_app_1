import { useEffect } from 'react';
import { create } from 'zustand';
import type { ModelInfo } from '../../shared/types.ts';
import { api, errorText } from './api.ts';
import { useApp } from './state.ts';

/** The models of each service, always read live from the service itself. */

interface Entry {
  models: ModelInfo[] | null;
  error: string | null;
  busy: boolean;
}

const EMPTY: Entry = { models: null, error: null, busy: false };

const useModelStore = create<Record<string, Entry>>(() => ({}));

function update(providerId: string, patch: Partial<Entry>): void {
  useModelStore.setState((state) => ({ [providerId]: { ...(state[providerId] ?? EMPTY), ...patch } }));
}

export function setModels(providerId: string, models: ModelInfo[]): void {
  update(providerId, { models, error: null, busy: false });
}

export async function loadModels(providerId: string, refresh = false): Promise<void> {
  if (useModelStore.getState()[providerId]?.busy) return;
  update(providerId, { busy: true });
  try {
    setModels(providerId, await api<ModelInfo[]>('GET', `/providers/${providerId}/models${refresh ? '?refresh=1' : ''}`));
  } catch (error) {
    update(providerId, { error: errorText(error), busy: false });
  }
}

/** The models of one service. Asks again every time a screen that needs them opens. */
export function useModels(providerId: string | null): Entry {
  const entry = useModelStore((state) => (providerId ? state[providerId] : undefined));
  // A new key or address can bring other models.
  const checkedAt = useApp((state) => (providerId ? `${state.providers[providerId]?.baseUrl} ${state.providers[providerId]?.keyTail}` : ''));
  useEffect(() => {
    if (providerId) void loadModels(providerId);
  }, [providerId, checkedAt]);
  return entry ?? { ...EMPTY, busy: Boolean(providerId) };
}
