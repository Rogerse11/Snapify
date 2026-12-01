import { clearSaveError, deriveSaveState, useSaveStatus } from '../state/saveStatus';

/** Never says "saved" until IndexedDB has committed every pending write. */
export function SaveIndicator() {
  const state = useSaveStatus(deriveSaveState);
  const err = useSaveStatus((s) => s.lastError);
  const map = {
    saved: { text: 'All changes saved locally', cls: 'text-emerald-300', dot: 'bg-emerald-400' },
    saving: { text: 'Saving…', cls: 'text-sky-200', dot: 'bg-sky-300 animate-pulse' },
    unsaved: { text: 'Unsaved changes', cls: 'text-amber-200', dot: 'bg-amber-300' },
    error: { text: 'Save failed', cls: 'text-red-200', dot: 'bg-red-400' },
  }[state];
  return (
    <div className={`flex items-center gap-2 text-xs font-semibold ${map.cls}`} role="status" aria-live="polite" title={err ?? undefined}>
      <span className={`h-2.5 w-2.5 rounded-full ${map.dot}`} />
      <span>{map.text}</span>
      {state === 'error' && (
        <button className="underline" onClick={clearSaveError}>
          dismiss
        </button>
      )}
    </div>
  );
}
