export class StorageFullError extends Error {
  constructor(message = 'Device storage is full. Existing data is safe, but new photos cannot be saved.') {
    super(message);
    this.name = 'StorageFullError';
  }
}

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

/** Dexie wraps native errors; look through inner errors for quota failures. */
export function isQuotaError(err: unknown): boolean {
  let e: unknown = err;
  for (let i = 0; i < 5 && e; i++) {
    const name = (e as { name?: string }).name ?? '';
    if (name === 'QuotaExceededError' || name === 'StorageFullError') return true;
    if (/quota/i.test((e as { message?: string }).message ?? '')) return true;
    e = (e as { inner?: unknown }).inner;
  }
  return false;
}
