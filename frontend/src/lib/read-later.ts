import { useEffect, useSyncExternalStore } from "react";

import { api } from "./api";
import type { ReadLaterInput, ReadLaterItem } from "../types";

export type ReadLaterState = {
  items: ReadLaterItem[];
  loaded: boolean;
  loading: boolean;
  error: string | null;
  pending: Record<string, boolean>;
};

let state: ReadLaterState = {
  items: [],
  loaded: false,
  loading: false,
  error: null,
  pending: {},
};

let loadPromise: Promise<void> | null = null;
let mutatedIds = new Set<string>();
const listeners = new Set<() => void>();

function emit(patch: Partial<ReadLaterState>): void {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
}

function subscribeReadLater(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getReadLaterSnapshot(): ReadLaterState {
  return state;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function sortItems(items: ReadLaterItem[]): ReadLaterItem[] {
  return items
    .slice()
    .sort((a, b) => b.saved_at - a.saved_at || a.id.localeCompare(b.id));
}

function optimisticItem(input: ReadLaterInput): ReadLaterItem {
  return {
    ...input,
    kind: input.kind ?? "news",
    meta: input.meta ?? [],
    symbols: input.symbols ?? [],
    saved_at: Date.now(),
  };
}

export function ensureReadLaterLoaded(force = false): Promise<void> {
  if (loadPromise) return loadPromise;
  if (state.loaded && !force) return Promise.resolve();
  emit({ loading: true, error: null });
  loadPromise = api
    .readLater()
    .then((payload) => {
      const server = Array.isArray(payload.items) ? payload.items : [];
      const mutated = mutatedIds;
      const localMutated = state.items.filter((item) => mutated.has(item.id));
      const merged = [
        ...server.filter((item) => !mutated.has(item.id)),
        ...localMutated,
      ];
      mutatedIds = new Set();
      emit({
        items: sortItems(merged),
        loaded: true,
        loading: false,
        error: null,
      });
    })
    .catch((error: unknown) => {
      emit({ loading: false, error: errorText(error) });
    })
    .finally(() => {
      loadPromise = null;
    });
  return loadPromise;
}

async function deleteSaved(item: ReadLaterItem): Promise<string | null> {
  const id = item.id;
  if (state.pending[id]) return null;
  mutatedIds.add(id);
  emit({
    items: state.items.filter((row) => row.id !== id),
    pending: { ...state.pending, [id]: true },
    error: null,
  });
  try {
    await api.deleteReadLater(id);
    emit({ pending: { ...state.pending, [id]: false } });
    return null;
  } catch (error) {
    const detail = errorText(error);
    const current = state.items.filter((row) => row.id !== id);
    emit({
      items: sortItems([...current, item]),
      pending: { ...state.pending, [id]: false },
      error: detail,
    });
    return detail;
  }
}

export async function toggleReadLater(input: ReadLaterInput): Promise<string | null> {
  const id = input.id;
  if (state.pending[id]) return null;
  const existing = state.items.find((item) => item.id === id);
  if (existing) return deleteSaved(existing);

  mutatedIds.add(id);
  const optimistic = optimisticItem(input);
  emit({
    items: [optimistic, ...state.items],
    pending: { ...state.pending, [id]: true },
    error: null,
  });
  try {
    const response = await api.saveReadLater(input);
    const saved = response.item ?? optimistic;
    const current = state.items.some((item) => item.id === id)
      ? state.items.map((item) => (item.id === id ? saved : item))
      : [saved, ...state.items];
    emit({
      items: sortItems(current),
      pending: { ...state.pending, [id]: false },
    });
    return null;
  } catch (error) {
    const detail = errorText(error);
    emit({
      items: state.items.filter((item) => item.id !== id),
      pending: { ...state.pending, [id]: false },
      error: detail,
    });
    return detail;
  }
}

export async function removeReadLater(id: string): Promise<string | null> {
  const existing = state.items.find((item) => item.id === id);
  if (!existing) return null;
  return deleteSaved(existing);
}

export function useReadLater(): ReadLaterState {
  const snapshot = useSyncExternalStore(
    subscribeReadLater,
    getReadLaterSnapshot,
    getReadLaterSnapshot,
  );
  useEffect(() => {
    void ensureReadLaterLoaded();
  }, []);
  return snapshot;
}
