import { useEffect, useRef, useState } from 'react';
import { exportProjects, type ExportPart } from '../services/backup/exporter';
import { markHandedOff, verifyBackupFile, type VerifyOutcome } from '../services/backup/status';
import { getSettings } from '../services/settings';
import { canShareFiles, downloadFile, hasSavePicker, saveWithPicker, shareFile } from '../lib/deliver';
import { formatBytes } from '../services/storageHealth';
import { useAppState } from '../state/appState';

type PartState = 'ready' | 'handed_off' | 'verified' | 'failed';

/**
 * Backup flow:
 *  1. Generate (in memory)             -> "Backup generated"
 *  2. Hand off (share / download / save picker) -> "Not verified"
 *  3. Verify (read the saved file back) -> "Verified"
 * Never claims step 2 means the file exists.
 */
export function BackupDialog({ projectIds, title, onClose }: { projectIds: string[]; title: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const verifyInput = useRef<HTMLInputElement>(null);
  const [stage, setStage] = useState<'generating' | 'ready' | 'error'>('generating');
  const [progress, setProgress] = useState('Preparing…');
  const [parts, setParts] = useState<ExportPart[]>([]);
  const [states, setStates] = useState<Record<number, PartState>>({});
  const [warnings, setWarnings] = useState<string[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [verifyResults, setVerifyResults] = useState<VerifyOutcome[]>([]);
  const [busy, setBusy] = useState(false);
  const toast = useAppState((s) => s.showToast);

  useEffect(() => {
    ref.current?.showModal();
    let cancelled = false;
    (async () => {
      try {
        const settings = await getSettings();
        const res = await exportProjects({
          projectIds,
          maxPartBytes: settings.maxPartMB * 1024 * 1024,
          onProgress: (stage, done, total) =>
            !cancelled && setProgress(stage === 'photos' ? `Packaging photo ${done} of ${total}…` : `Building file ${done} of ${total}…`),
        });
        if (cancelled) return;
        setParts(res.parts);
        setWarnings(res.warnings);
        setStates(Object.fromEntries(res.parts.map((p) => [p.partIndex, 'ready'])));
        setStage('ready');
      } catch (err) {
        if (cancelled) return;
        setStage('error');
        setMessage(`Backup could not be generated: ${(err as Error).message}. Try splitting into smaller parts in Settings.`);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectIds]);

  const setPart = (i: number, s: PartState) => setStates((m) => ({ ...m, [i]: s }));

  async function handOff(part: ExportPart, how: 'share' | 'download' | 'picker') {
    setBusy(true);
    try {
      if (how === 'share') {
        const r = await shareFile(part);
        if (r === 'cancelled') return setMessage('Share cancelled. The backup was not saved anywhere.');
        await markHandedOff(part.backupRecordId, 'share');
        setPart(part.partIndex, 'handed_off');
        setMessage(
          'Handed to the share sheet. FieldLog cannot see whether or where the file was saved. To confirm it, tap “Verify saved backup” and pick the file from where you saved it.',
        );
      } else if (how === 'download') {
        downloadFile(part);
        await markHandedOff(part.backupRecordId, 'download');
        setPart(part.partIndex, 'handed_off');
        setMessage('Download started. Check that it finished, then tap “Verify saved backup” and select the downloaded file.');
      } else {
        const file = await saveWithPicker(part);
        if (file === 'cancelled') return setMessage('Save cancelled.');
        await markHandedOff(part.backupRecordId, 'save_picker');
        setPart(part.partIndex, 'handed_off');
        setMessage('Saved. Reading the file back from disk to verify it…');
        const out = await verifyBackupFile(file, part.fileName);
        setVerifyResults((v) => [...v, out]);
        setPart(part.partIndex, out.validation.ok ? 'verified' : 'failed');
        setMessage(out.message);
      }
    } catch (err) {
      setMessage(`That did not work: ${(err as Error).message}. Try another option.`);
    } finally {
      setBusy(false);
    }
  }

  async function onVerifyFiles(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (!files.length) return;
    setBusy(true);
    setMessage('Reading the saved file back and checking every hash…');
    try {
      for (const f of files) {
        const out = await verifyBackupFile(f, f.name);
        setVerifyResults((v) => [...v, out]);
        const m = out.validation.manifest;
        const ours = m && parts.find((p) => p.partIndex === m.part.index && out.matchedRecord?.id === p.backupRecordId);
        if (ours) setPart(ours.partIndex, out.validation.ok ? 'verified' : 'failed');
        setMessage(out.message);
        if (out.exportComplete) toast('Backup verified', 'success');
      }
    } finally {
      setBusy(false);
    }
  }

  const close = () => {
    ref.current?.close();
    onClose();
  };
  const share = parts[0] ? canShareFiles(parts[0]) : false;
  const picker = hasSavePicker();

  return (
    <dialog ref={ref} onCancel={(e) => (busy ? e.preventDefault() : close())} className="m-auto w-[min(94vw,36rem)] rounded-2xl p-0 backdrop:bg-black/60 dark:bg-navy-900 dark:text-white">
      <div className="space-y-4 p-5">
        <h2 className="h2">Back up: {title}</h2>
        {stage === 'generating' && (
          <p className="muted text-base" role="status">
            {progress} Keep the app open.
          </p>
        )}
        {stage === 'ready' && (
          <>
            <p className="muted text-base">
              Backup generated ({parts.length} file{parts.length > 1 ? 's' : ''}). It is <b>not</b> saved yet — save each file outside this app.
            </p>
            <ul className="space-y-3">
              {parts.map((p) => (
                <li key={p.partIndex} className="rounded-xl border border-slate-200 p-3 dark:border-navy-700">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate font-semibold">{p.fileName}</div>
                      <div className="muted">
                        {p.photoCount} photos · {formatBytes(p.bytes)}
                      </div>
                    </div>
                    <PartBadge s={states[p.partIndex] ?? 'ready'} />
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {share && (
                      <button className="btn-primary" disabled={busy} onClick={() => handOff(p, 'share')}>
                        Save to Files…
                      </button>
                    )}
                    {picker && (
                      <button className="btn-primary" disabled={busy} onClick={() => handOff(p, 'picker')}>
                        Save to folder…
                      </button>
                    )}
                    <button className={share || picker ? 'btn-secondary' : 'btn-primary'} disabled={busy} onClick={() => handOff(p, 'download')}>
                      Download
                    </button>
                  </div>
                </li>
              ))}
            </ul>
            <div className="rounded-xl bg-slate-100 p-3 dark:bg-navy-800">
              <p className="text-sm">
                <b>Verify saved backup:</b> pick the file from where you saved it (Files, iCloud Drive, USB…). FieldLog reads it back and checks every
                photo’s SHA-256 hash.
              </p>
              <button className="btn-secondary mt-2" disabled={busy} onClick={() => verifyInput.current?.click()}>
                Verify saved backup…
              </button>
              {/* No accept filter: iOS greys out unknown extensions like .photolog. Content is validated instead. */}
              <input ref={verifyInput} type="file" multiple className="hidden" onChange={onVerifyFiles} />
            </div>
          </>
        )}
        {message && (
          <p className="rounded-xl border border-sky-300 bg-sky-50 p-3 text-sm text-sky-900 dark:border-sky-800 dark:bg-sky-950 dark:text-sky-100" role="status">
            {message}
          </p>
        )}
        {verifyResults.some((r) => !r.validation.ok) && (
          <ul className="text-sm text-red-700 dark:text-red-300">
            {verifyResults
              .filter((r) => !r.validation.ok)
              .flatMap((r) => r.validation.errors.slice(0, 5).map((e, i) => <li key={r.fileName + i}>{r.fileName}: {e}</li>))}
          </ul>
        )}
        {warnings.length > 0 && (
          <details className="text-sm">
            <summary className="cursor-pointer font-semibold text-amber-700 dark:text-amber-300">{warnings.length} warning(s)</summary>
            <ul className="mt-1 list-disc pl-5">
              {warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          </details>
        )}
        <div className="flex justify-end">
          <button className="btn-secondary" disabled={busy || stage === 'generating'} onClick={close}>
            Done
          </button>
        </div>
      </div>
    </dialog>
  );
}

function PartBadge({ s }: { s: PartState }) {
  const m = {
    ready: ['Generated — not saved', 'bg-amber-100 text-amber-900'],
    handed_off: ['Saved? Not verified', 'bg-sky-100 text-sky-900'],
    verified: ['Verified', 'bg-emerald-100 text-emerald-900'],
    failed: ['Verification failed', 'bg-red-100 text-red-900'],
  }[s];
  return <span className={`badge shrink-0 ${m[1]}`}>{m[0]}</span>;
}
