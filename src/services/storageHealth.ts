import { log } from '../lib/logger';
import { StorageFullError } from '../lib/errors';
import { setStorageFull } from '../state/saveStatus';

export interface StorageHealth {
  supported: boolean;
  usage: number | null;
  quota: number | null;
  persisted: boolean | null; // null = API not available
  level: 'ok' | 'low' | 'critical' | 'unknown';
}

/** Below this much free quota new photos are refused (a preflight; real failures are also caught). */
export const MIN_FREE_BYTES = 50 * 1024 * 1024;
export const LOW_FREE_BYTES = 300 * 1024 * 1024;

export async function getStorageHealth(): Promise<StorageHealth> {
  const sm = typeof navigator !== 'undefined' ? navigator.storage : undefined;
  if (!sm?.estimate) {
    return { supported: false, usage: null, quota: null, persisted: null, level: 'unknown' };
  }
  const est = await sm.estimate();
  const persisted = sm.persisted ? await sm.persisted() : null;
  const usage = est.usage ?? null;
  const quota = est.quota ?? null;
  let level: StorageHealth['level'] = 'unknown';
  if (usage !== null && quota !== null) {
    const free = quota - usage;
    level = free < MIN_FREE_BYTES ? 'critical' : free < LOW_FREE_BYTES || usage / quota > 0.85 ? 'low' : 'ok';
  }
  return { supported: true, usage, quota, persisted, level };
}

/**
 * Ask the browser to make storage persistent. Must be called from a user
 * gesture on some browsers. Granting is entirely up to the browser; Safari may
 * grant it silently for installed home-screen apps, or not at all. A grant
 * reduces, but does not eliminate, the risk of the OS/browser evicting data.
 */
export async function requestPersistentStorage(): Promise<boolean | null> {
  const sm = typeof navigator !== 'undefined' ? navigator.storage : undefined;
  if (!sm?.persist) return null;
  try {
    const granted = await sm.persist();
    log('info', 'storage.persist', { granted });
    return granted;
  } catch (err) {
    log('warn', 'storage.persist_failed', { errorName: (err as Error).name });
    return false;
  }
}

/**
 * Preflight before accepting a new photo. Throws StorageFullError when the
 * browser reports insufficient space. When the estimate is unavailable the
 * write proceeds and any real QuotaExceededError is caught at commit time.
 */
export async function assertSpaceFor(bytes: number): Promise<void> {
  const sm = typeof navigator !== 'undefined' ? navigator.storage : undefined;
  if (!sm?.estimate) return;
  try {
    const { usage, quota } = await sm.estimate();
    if (usage === undefined || quota === undefined) return;
    // Need room for the original, its thumbnail and IndexedDB overhead.
    if (quota - usage < bytes * 2 + MIN_FREE_BYTES) {
      setStorageFull(true);
      throw new StorageFullError();
    }
  } catch (err) {
    if (err instanceof StorageFullError) throw err;
    // estimate() itself failing is not a reason to block capture
  }
}

export function formatBytes(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—';
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`;
}
