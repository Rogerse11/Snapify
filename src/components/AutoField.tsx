import { useId } from 'react';
import { useAutosaveText } from '../hooks/useAutosave';

interface Props {
  dirtyId: string;
  label: string;
  initial: string;
  save: (v: string) => Promise<void>;
  multiline?: boolean;
  type?: 'text' | 'date' | 'number';
  placeholder?: string;
  rows?: number;
  autoFocus?: boolean;
}

/** Text input that autosaves (debounced + on blur). Remount with a key when the record changes. */
export function AutoField({ dirtyId, label, initial, save, multiline, type = 'text', placeholder, rows = 4, autoFocus }: Props) {
  const id = useId();
  const f = useAutosaveText(dirtyId, initial, save);
  return (
    <div>
      <label htmlFor={id} className="label">
        {label}
      </label>
      {multiline ? (
        <textarea
          id={id}
          className="input"
          rows={rows}
          value={f.value}
          placeholder={placeholder}
          onChange={(e) => f.onChange(e.target.value)}
          onBlur={f.onBlur}
          autoFocus={autoFocus}
        />
      ) : (
        <input
          id={id}
          className="input"
          type={type}
          value={f.value}
          placeholder={placeholder}
          onChange={(e) => f.onChange(e.target.value)}
          onBlur={f.onBlur}
          autoFocus={autoFocus}
          enterKeyHint="done"
        />
      )}
    </div>
  );
}
