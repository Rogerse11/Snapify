import { useEffect, useRef, useState } from 'react';

interface Props {
  open: boolean;
  title: string;
  body: React.ReactNode;
  confirmLabel: string;
  danger?: boolean;
  /** If set, the user must type this text to enable the confirm button. */
  typeToConfirm?: string;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
}

export function ConfirmDialog({ open, title, body, confirmLabel, danger, typeToConfirm, onConfirm, onCancel }: Props) {
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      setTyped('');
      d.showModal();
    }
    if (!open && d.open) d.close();
  }, [open]);
  const ok = !typeToConfirm || typed.trim() === typeToConfirm.trim();
  return (
    <dialog ref={ref} onCancel={onCancel} className="m-auto w-[min(92vw,30rem)] rounded-2xl p-0 backdrop:bg-black/60 dark:bg-navy-900 dark:text-white">
      <div className="space-y-4 p-5">
        <h2 className="h2">{title}</h2>
        <div className="muted text-base">{body}</div>
        {typeToConfirm && (
          <div>
            <label className="label">
              Type <span className="font-mono">{typeToConfirm}</span> to confirm
            </label>
            <input className="input" value={typed} onChange={(e) => setTyped(e.target.value)} autoCapitalize="off" autoCorrect="off" />
          </div>
        )}
        <div className="flex justify-end gap-2">
          <button className="btn-secondary" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button
            className={danger ? 'btn-danger' : 'btn-primary'}
            disabled={!ok || busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onConfirm();
              } finally {
                setBusy(false);
              }
            }}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </dialog>
  );
}
