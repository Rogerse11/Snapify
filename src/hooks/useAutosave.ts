import { useCallback, useEffect, useRef, useState } from 'react';
import { clearDirty, markDirty, trackWrite } from '../state/saveStatus';

export const AUTOSAVE_DEBOUNCE_MS = 300;

/**
 * Local text state with debounced persistence.
 *  - Writes 300 ms after the last keystroke, on blur, and on unmount/navigation.
 *  - pagehide/visibilitychange flush too, but only as a bonus: iOS can kill the
 *    app without firing them, so the debounce is the primary mechanism.
 *  - Maximum unsaved window while typing = 300 ms debounce + IndexedDB commit
 *    time (see docs/TESTING.md for measurement).
 *
 * IMPORTANT: one hook instance = one record field. When the record changes,
 * remount the editor with a React `key` (e.g. key={photo.id}). The hook
 * deliberately does not support switching records in place, so a pending
 * save can never be written to the wrong record.
 */
export function useAutosaveText(dirtyId: string, initial: string, save: (value: string) => Promise<void>) {
  const [value, setValue] = useState(initial);
  const latest = useRef(initial);
  const saved = useRef(initial);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveRef = useRef(save);
  saveRef.current = save;
  const dirtyKey = useRef(`text:${dirtyId}`).current;

  const flush = useCallback(async () => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    const v = latest.current;
    if (v === saved.current) {
      clearDirty(dirtyKey);
      return;
    }
    try {
      await trackWrite(() => saveRef.current(v));
      saved.current = v;
      if (latest.current === v) clearDirty(dirtyKey);
    } catch {
      // trackWrite recorded the error; the field stays dirty so the UI shows
      // "Save failed" and the next keystroke or blur retries.
    }
  }, [dirtyKey]);

  const onChange = useCallback(
    (v: string) => {
      setValue(v);
      latest.current = v;
      markDirty(dirtyKey);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), AUTOSAVE_DEBOUNCE_MS);
    },
    [dirtyKey, flush],
  );

  useEffect(() => {
    const onHide = () => void flush();
    const onVis = () => {
      if (document.visibilityState === 'hidden') void flush();
    };
    window.addEventListener('pagehide', onHide);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.removeEventListener('pagehide', onHide);
      document.removeEventListener('visibilitychange', onVis);
      void flush(); // navigation away / unmount
    };
  }, [flush]);

  return { value, onChange, onBlur: () => void flush(), flush };
}
