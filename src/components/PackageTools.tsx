import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { groupParts, validatePackage, type ValidationResult } from '../services/backup/validate';
import { previewRestore, restoreFromParts, type RestoreDecision, type RestorePreview } from '../services/backup/restore';
import { verifyBackupFile } from '../services/backup/status';
import { formatBytes } from '../services/storageHealth';
import { trackWrite } from '../state/saveStatus';
import { useAppState } from '../state/appState';

type Mode = 'restore' | 'validate' | 'verify';

/** Restore / Validate / Verify a .photolog file chosen by the user. Works offline. */
export function PackageTools() {
  const input = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<Mode>('restore');
  const [busy, setBusy] = useState<string | null>(null);
  const [results, setResults] = useState<ValidationResult[]>([]);
  const [preview, setPreview] = useState<RestorePreview | null>(null);
  const [decisions, setDecisions] = useState<Record<string, RestoreDecision>>({});
  const [summary, setSummary] = useState<React.ReactNode>(null);
  const toast = useAppState((s) => s.showToast);

  function pick(m: Mode) {
    setMode(m);
    setResults([]);
    setPreview(null);
    setSummary(null);
    input.current?.click();
  }

  async function onFiles(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (!files.length) return;
    try {
      if (mode === 'verify') {
        const msgs: string[] = [];
        for (const f of files) {
          setBusy(`Verifying ${f.name}…`);
          msgs.push(`${f.name}: ${(await verifyBackupFile(f, f.name)).message}`);
        }
        setSummary(
          <ul className="list-disc pl-5">
            {msgs.map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>,
        );
        return;
      }
      const rs: ValidationResult[] = [];
      for (const f of files) {
        setBusy(`Checking ${f.name}…`);
        rs.push(await validatePackage(f, f.name, (d, t) => setBusy(`Checking ${f.name}: ${d}/${t} files`)));
      }
      setResults(rs);
      if (mode === 'validate' || rs.some((r) => !r.ok)) return;
      const g = groupParts(rs);
      if (g.exports.length !== 1) {
        setSummary('Select the files of one backup at a time.');
        return;
      }
      if (!g.exports[0]!.complete) {
        setSummary(`This backup has missing parts: ${g.exports[0]!.missingParts.join(', ')}. Select all parts together.`);
        return;
      }
      const pv = await previewRestore(g.exports[0]!.parts);
      setPreview(pv);
      setDecisions(Object.fromEntries(pv.projects.map((p) => [p.id, p.defaultDecision])));
    } catch (err) {
      setSummary(`Error: ${(err as Error).message}`);
    } finally {
      setBusy(null);
    }
  }

  async function doRestore() {
    if (!preview) return;
    const parts = groupParts(results).exports[0]!.parts;
    setBusy('Restoring…');
    try {
      const out = await trackWrite(() => restoreFromParts(parts, decisions, (d, t) => setBusy(`Restoring photo ${d} of ${t}… keep the app open.`)));
      const restored = out.filter((o) => o.newProjectId);
      setSummary(
        <ul className="list-disc pl-5">
          {restored.map((o) => (
            <li key={o.projectId}>
              Restored {o.photosRestored} photos —{' '}
              <Link className="text-brand-600 underline" to={`/projects/${o.newProjectId}`}>
                open project
              </Link>
              {o.replacedProjectMovedToTrash && ' (previous version moved to Trash, not deleted)'}
            </li>
          ))}
          {!restored.length && <li>Nothing was restored (all projects skipped).</li>}
        </ul>,
      );
      setPreview(null);
      toast('Restore complete', 'success');
    } catch (err) {
      setSummary(`Restore stopped: ${(err as Error).message}. Anything already restored is kept and marked incomplete.`);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <button className="btn-secondary" disabled={!!busy} onClick={() => pick('restore')}>
          Restore backup…
        </button>
        <button className="btn-secondary" disabled={!!busy} onClick={() => pick('validate')}>
          Validate backup…
        </button>
        <button className="btn-secondary" disabled={!!busy} onClick={() => pick('verify')}>
          Verify saved backup…
        </button>
        <input ref={input} type="file" multiple className="hidden" onChange={onFiles} />
      </div>
      {busy && (
        <p className="muted" role="status">
          {busy}
        </p>
      )}
      {results.map((r) => (
        <div key={r.sourceName} className={`rounded-xl border p-3 text-sm ${r.ok ? 'border-emerald-300 dark:border-emerald-800' : 'border-red-300 dark:border-red-800'}`}>
          <div className="font-semibold">
            {r.sourceName}: {r.ok ? `valid — ${r.verifiedFiles} files hash-checked` : 'INVALID'}
          </div>
          {r.manifest && (
            <div className="muted">
              Exported {new Date(r.manifest.exportedAt).toLocaleString()} · part {r.manifest.part.index}/{r.manifest.part.count} ·{' '}
              {r.manifest.projects.map((p) => `${p.name} (${p.photos.length} photos)`).join(', ')}
            </div>
          )}
          {r.errors.slice(0, 8).map((e) => (
            <div key={e} className="text-red-700 dark:text-red-300">
              • {e}
            </div>
          ))}
          {r.errors.length > 8 && <div>…and {r.errors.length - 8} more</div>}
          {r.warnings.slice(0, 5).map((w) => (
            <div key={w} className="text-amber-700 dark:text-amber-300">
              • {w}
            </div>
          ))}
        </div>
      ))}
      {preview && (
        <div className="space-y-3 rounded-xl border border-slate-200 p-3 dark:border-navy-700">
          <div className="font-semibold">Restore preview — exported {new Date(preview.exportedAt).toLocaleString()}</div>
          {preview.projects.map((p) => (
            <div key={p.id} className="space-y-1 border-t border-slate-200 pt-2 dark:border-navy-700">
              <div className="font-semibold">{p.name}</div>
              <div className="muted">
                {p.photosInPackage} photos · {p.annotations} annotated · {formatBytes(p.originalBytes)}
              </div>
              {p.existing && (
                <div className="text-sm text-amber-700 dark:text-amber-300">
                  Already on this device as “{p.existing.name}” ({p.existing.status}).
                  {p.existingNewerThanBackup && ' The copy on this device has newer changes than this backup.'}
                </div>
              )}
              <select
                className="input"
                value={decisions[p.id]}
                onChange={(e) => setDecisions((d) => ({ ...d, [p.id]: e.target.value as RestoreDecision }))}
              >
                {!p.existing && <option value="restore">Restore</option>}
                {p.existing && <option value="skip">Skip (keep the version on this device)</option>}
                <option value="copy">Restore as a separate copy</option>
                {p.existing && <option value="replace">Replace (current version moves to Trash)</option>}
              </select>
            </div>
          ))}
          <button className="btn-primary" disabled={!!busy || Object.values(decisions).every((d) => d === 'skip')} onClick={doRestore}>
            Restore selected
          </button>
        </div>
      )}
      {summary && <div className="rounded-xl bg-slate-100 p-3 text-sm dark:bg-navy-800">{summary}</div>}
    </div>
  );
}
