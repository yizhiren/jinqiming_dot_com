import type { UIMessage } from './types';

export type ModeHistoryStore = Record<string, UIMessage[]>;

export function resolveModeKey(mode: string): string {
  return mode || 'default';
}

export function getModeMessages(store: ModeHistoryStore, mode: string): UIMessage[] {
  return store[resolveModeKey(mode)] ?? [];
}

export function updateModeMessages(
  store: ModeHistoryStore,
  mode: string,
  updater: (prev: UIMessage[]) => UIMessage[]
): ModeHistoryStore {
  const key = resolveModeKey(mode);
  return {
    ...store,
    [key]: updater(store[key] ?? []),
  };
}

export function clearModeMessages(store: ModeHistoryStore, mode: string): ModeHistoryStore {
  const key = resolveModeKey(mode);
  return {
    ...store,
    [key]: [],
  };
}

export function buildModeHistoryPayload(
  store: ModeHistoryStore,
  mode: string,
  maxItems = 10
): Array<{ role: 'user' | 'assistant'; content: string }> {
  return getModeMessages(store, mode)
    .filter((m) => !m.error && m.content.trim().length > 0)
    .slice(-maxItems)
    .map((m) => ({ role: m.role, content: m.content }));
}
