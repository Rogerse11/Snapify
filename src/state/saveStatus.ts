import { createStore } from 'zustand/vanilla';
import { useStore } from 'zustand';

/**
 * Transient save-status state for the UI. This is NOT a data store: it only
 * reflects whether IndexedDB writes are in flight, done, or failed.
 *
 * "Saved" is only reported after a write's promise resolves, i.e. after the
 * IndexedDB transaction's complete event (Dexie resolves on commit).
 */
export type SaveState = 'saved' | 'saving' | 'unsaved' | 'error';

interface SaveStatusState {
  pending: number;
  dirty: Record<string, true>; // edits typed but not yet written (debounce window)
  lastSavedAt: string | null;
  lastError: string | null;
  storageFull: boolean;
}

export const saveStatusStore = createStore<SaveStatusState>(() => ({
  pending: 0,
  dirty: {},
  lastSavedAt: null,
  lastError: null,
  storageFull: false,
}));

export function deriveSaveState(s: SaveStatusState): SaveState {
  if (s.lastError) return 'error';
  if (s.pending > 0) return 'saving';
  if (Object.keys(s.dirty).length > 0) return 'unsaved';
  return 'saved';
}

export function markDirty(key: string) {
  saveStatusStore.setState((s) => ({ dirty: { ...s.dirty, [key]: true } }));
}

export function clearDirty(key: string) {
  saveStatusStore.setState((s) => {
    if (!s.dirty[key]) return s;
    const dirty = { ...s.dirty };
    delete dirty[key];
    return { dirty };
  });
}

export function hasUnsavedWork(): boolean {
  const s = saveStatusStore.getState();
  return s.pending > 0 || Object.keys(s.dirty).length > 0;
}

/** Wrap every user-data write. Errors are recorded AND re-thrown — never swallowed. */
export async function trackWrite<T>(work: () => Promise<T>): Promise<T> {
  saveStatusStore.setState((s) => ({ pending: s.pending + 1 }));
  try {
    const result = await work();
    saveStatusStore.setState((s) => ({
      pending: s.pending - 1,
      lastSavedAt: new Date().toISOString(),
      lastError: null,
    }));
    return result;
  } catch (err) {
    const name = (err as Error)?.name ?? 'Error';
    saveStatusStore.setState((s) => ({
      pending: s.pending - 1,
      lastError: (err as Error)?.message ?? String(err),
      storageFull: s.storageFull || name === 'StorageFullError' || name === 'QuotaExceededError',
    }));
    throw err;
  }
}

export function setStorageFull(full: boolean) {
  saveStatusStore.setState({ storageFull: full });
}

export function clearSaveError() {
  saveStatusStore.setState({ lastError: null });
}

export function useSaveStatus<T>(selector: (s: SaveStatusState) => T): T {
  return useStore(saveStatusStore, selector);
}
