import type { FieldDefinition, FieldValue } from '../db/types';
import { trackWrite } from '../state/saveStatus';
import { AutoField } from './AutoField';

/** Renders one custom field from a project's frozen template snapshot. */
export function CustomFieldInput({
  def,
  value,
  save,
  ownerKey,
}: {
  def: FieldDefinition;
  value: FieldValue;
  save: (v: FieldValue) => Promise<void>;
  ownerKey: string;
}) {
  const now = (v: FieldValue) => void trackWrite(() => save(v)).catch(() => undefined);
  switch (def.type) {
    case 'short_text':
    case 'long_text':
    case 'number':
    case 'date':
      return (
        <AutoField
          dirtyId={`${ownerKey}:cf:${def.id}`}
          label={def.label}
          multiline={def.type === 'long_text'}
          type={def.type === 'number' ? 'number' : def.type === 'date' ? 'date' : 'text'}
          initial={value === null || value === undefined ? '' : String(value)}
          save={(v) => save(def.type === 'number' ? (v === '' ? null : Number(v)) : v)}
        />
      );
    case 'checkbox':
      return (
        <label className="flex min-h-11 items-center gap-3 font-semibold">
          <input type="checkbox" className="h-6 w-6" checked={value === true} onChange={(e) => now(e.target.checked)} />
          {def.label}
        </label>
      );
    case 'select':
      return (
        <div>
          <label className="label">{def.label}</label>
          <select className="input" value={typeof value === 'string' ? value : ''} onChange={(e) => now(e.target.value || null)}>
            <option value="">—</option>
            {def.options?.map((o) => (
              <option key={o}>{o}</option>
            ))}
          </select>
        </div>
      );
    case 'multi_select': {
      const sel = Array.isArray(value) ? value : [];
      return (
        <fieldset>
          <legend className="label">{def.label}</legend>
          <div className="flex flex-wrap gap-2">
            {def.options?.map((o) => {
              const on = sel.includes(o);
              return (
                <button
                  type="button"
                  key={o}
                  className={on ? 'btn-primary min-h-10 px-3' : 'btn-secondary min-h-10 px-3'}
                  aria-pressed={on}
                  onClick={() => now(on ? sel.filter((x) => x !== o) : [...sel, o])}
                >
                  {o}
                </button>
              );
            })}
          </div>
        </fieldset>
      );
    }
  }
}
