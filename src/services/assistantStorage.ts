import { type AssistantMessage } from '../types/assistant.ts';

const STORAGE_PREFIX = 'smartsales_assistant_v1_';
const MAX_MESSAGES = 40;

const memoryFallbackStore = new Map<string, AssistantMessage[]>();

function getStorageKey(companyId: string, viewerUid: string): string {
  return `${STORAGE_PREFIX}${companyId}_${viewerUid}`;
}

function hasBrowserLocalStorage(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
  } catch {
    return false;
  }
}

export function loadAssistantHistory(
  companyId: string,
  viewerUid: string
): AssistantMessage[] {
  if (!companyId || !viewerUid) return [];

  const key = getStorageKey(companyId, viewerUid);

  if (!hasBrowserLocalStorage()) {
    return memoryFallbackStore.get(key) ?? [];
  }

  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (m): m is AssistantMessage =>
          Boolean(m) &&
          typeof m === 'object' &&
          typeof (m as AssistantMessage).id === 'string' &&
          ((m as AssistantMessage).role === 'user' ||
            (m as AssistantMessage).role === 'assistant') &&
          typeof (m as AssistantMessage).content === 'string'
      )
      .slice(-MAX_MESSAGES);
  } catch {
    return [];
  }
}

export function saveAssistantHistory(
  companyId: string,
  viewerUid: string,
  messages: AssistantMessage[]
): AssistantMessage[] {
  if (!companyId || !viewerUid) return [];

  const key = getStorageKey(companyId, viewerUid);
  const trimmed = messages.slice(-MAX_MESSAGES);

  if (!hasBrowserLocalStorage()) {
    memoryFallbackStore.set(key, trimmed);
    return trimmed;
  }

  try {
    window.localStorage.setItem(key, JSON.stringify(trimmed));
  } catch {
    memoryFallbackStore.set(key, trimmed);
  }
  return trimmed;
}

export function clearAssistantHistory(
  companyId: string,
  viewerUid: string
): void {
  if (!companyId || !viewerUid) return;
  const key = getStorageKey(companyId, viewerUid);

  if (!hasBrowserLocalStorage()) {
    memoryFallbackStore.delete(key);
    return;
  }

  try {
    window.localStorage.removeItem(key);
  } catch {
    memoryFallbackStore.delete(key);
  }
}

export function clearMemoryAssistantStoresForTest(): void {
  memoryFallbackStore.clear();
}
