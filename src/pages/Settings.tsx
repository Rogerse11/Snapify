import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { getDB, CURRENT_DB_VERSION } from '../db/db';
import type { Project } from '../db/types';
import { APP_CONFIG } from '../config/app';
import { getSettings, updateSettings, type AppSettings } from '../services/settings';
import { purgeProject, restoreProjectFromTrash } from '../services/projects';
import { recoverOrphans, runStartupIntegrityCheck } from '../services/recovery';
import { keepPartialRestore } from '../services/backup/restore';
import { acknowledgeOperation } from '../services/operations';
import { getPosition } from '../lib/gps';
import { recentLogs } from '../lib/logger';
import { applyTheme } from '../lib/theme';
import { trackWrite } from '../state/saveStatus';
import { useAppState } from '../state/appState';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { AutoField } from '../components/AutoField';

export function Settings() {
  const [s, setS] = useState<AppSettings | null>(null);
  const toast = useAppState((x) => x.showToast);
  const report = useAppState((x) => x.integrity);
  const setIntegrity = useAppState((x) => x.setIntegrity);
  const trashed = useLiveQuery(() => getDB().projects.where('status').equals('trashed').toArray(), []);
  const restoring = useLiveQuery(() => getDB().projects.where('status').equals('restoring').toArray(), []);
  const interrupted = useLiveQuery(() => getDB().operations.where('status').equals('interrupted').toArray(), []);
  const [purge, setPurge] = useState<Project | null>(null);
  const [showLogs, setShowLogs] = useState(false);

  useEffect(() => {
    void getSettings().then(setS);
    if (location.hash === '#health') setTimeout(() => document.getElementById('health')?.scrollIntoView(), 50);
  }, []);
  if (!s) return null;

  const set = async (patch: Partial<AppSettings>) => {
    const next = await trackWrite(() => updateSettings(patch));
    setS(next);
    if (patch.theme) applyTheme(next.theme);
  };

  return (
    <div className="mx-auto max-w-3xl space-y-4 p-4">
      <h1 className="h1">Settings</h1>

      <section className="card space-y-4">
        <h2 className="h2">General</h2>
        <AutoField dirtyId="settings:inspector" label="Default inspector name for new projects" initial={s.inspectorName} save={(v) => updateSettings({ inspectorName: v }).then(() => undefined)} />
        <Select label="Appearance" value={s.theme} onChange={(v) => set({ theme: v as AppSettings['theme'] })} options={[['system', 'Match device'], ['light', 'Light'], ['dark', 'Dark']]} />
      </section>

      <section className="card space-y-4">
        <h2 className="h2">Backup reminders</h2>
        <p className="muted">Reminders appear while the app is open. iOS does not run web apps in the background, so they cannot notify you when the app is closed.</p>
        <Select
          label="Remind after new photos"
          value={String(s.reminderPhotoThreshold)}
          onChange={(v) => set({ reminderPhotoThreshold: Number(v) as AppSettings['reminderPhotoThreshold'] })}
          options={[['10', '10 photos'], ['20', '20 photos'], ['50', '50 photos'], ['0', 'Off']]}
        />
        <Select
          label="Remind after unbacked changes for"
          value={String(s.reminderMinutesThreshold)}
          onChange={(v) => set({ reminderMinutesThreshold: Number(v) as AppSettings['reminderMinutesThreshold'] })}
          options={[['15', '15 minutes'], ['30', '30 minutes'], ['60', '60 minutes'], ['0', 'Off']]}
        />
        <Select
          label="Maximum backup file size (larger projects are split into parts)"
          value={String(s.maxPartMB)}
          onChange={(v) => set({ maxPartMB: Number(v) })}
          options={[['100', '100 MB (older iPhones)'], ['250', '250 MB'], ['400', '400 MB (default)'], ['1000', '1 GB (desktop)']]}
        />
      </section>

      <section className="card space-y-3">
        <h2 className="h2">Location</h2>
        <label className="flex min-h-11 items-center gap-3 font-semibold">
          <input
            type="checkbox"
            className="h-6 w-6"
            checked={s.captureGps}
            onChange={async (e) => {
              const on = e.target.checked;
              await set({ captureGps: on });
              if (on) {
                const r = await getPosition(10000); // prompts for permission now, not mid-capture
                if (r.status === 'denied') toast('Location permission denied. Photos will still be saved without GPS.', 'error');
              }
            }}
          />
          Record GPS with camera photos
        </label>
        <p className="muted">Capture never waits for GPS. Imported library photos never get the current location. Accuracy is shown with every fix.</p>
      </section>

      <section id="health" className="card space-y-3">
        <h2 className="h2">Storage health & recovery</h2>
        <button
          className="btn-secondary"
          onClick={async () => {
            setIntegrity(await runStartupIntegrityCheck());
            toast('Check complete', 'success');
          }}
        >
          Run integrity check
        </button>
        {report && (
          <ul className="list-disc space-y-1 pl-5 text-sm">
            <li>
              Last check {new Date(report.checkedAt).toLocaleString()}: {report.projects} projects, {report.photos} photo records.
            </li>
            {report.photosMissingOriginal.length > 0 && <li className="text-red-700 dark:text-red-300">{report.photosMissingOriginal.length} photo(s) have no original image on this device (records kept; restore from backup).</li>}
            {report.thumbnailsRepaired > 0 && <li>{report.thumbnailsRepaired} thumbnail(s) regenerated.</li>}
            {report.orphanOriginalBlobIds.length + report.photosWithMissingProject.length > 0 && (
              <li>
                {report.orphanOriginalBlobIds.length + report.photosWithMissingProject.length} unlinked photo(s) found.{' '}
                <button
                  className="font-semibold text-brand-600 underline"
                  onClick={async () => {
                    const r = await trackWrite(() => recoverOrphans(report));
                    toast(r ? `Recovered ${r.recovered} photo(s) into a new project` : 'Nothing to recover', 'success');
                    setIntegrity(await runStartupIntegrityCheck());
                  }}
                >
                  Recover them into a project
                </button>
              </li>
            )}
            {report.problems === 0 && <li className="text-emerald-700 dark:text-emerald-400">No problems found.</li>}
          </ul>
        )}
        {restoring?.map((p) => (
          <div key={p.id} className="rounded-xl border border-amber-300 p-3 text-sm">
            Restore of “{p.name}” did not finish.
            <div className="mt-2 flex gap-2">
              <button className="btn-secondary min-h-9" onClick={() => trackWrite(() => keepPartialRestore(p.id))}>
                Keep what was restored
              </button>
              <button className="btn-ghost min-h-9 text-red-600" onClick={() => setPurge(p)}>
                Delete partial restore
              </button>
            </div>
          </div>
        ))}
        {interrupted?.map((op) => (
          <div key={op.id} className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 p-2 text-sm dark:border-navy-700">
            <span>
              Interrupted {op.type.replace('_', ' ')} ({op.detail}) — {new Date(op.startedAt).toLocaleString()}. Everything committed before the interruption is kept.
            </span>
            <button className="btn-ghost min-h-9" onClick={() => acknowledgeOperation(op.id)}>
              Dismiss
            </button>
          </div>
        ))}
      </section>

      <section className="card space-y-3">
        <h2 className="h2">Trash</h2>
        {trashed?.length === 0 && <p className="muted">Trash is empty.</p>}
        {trashed?.map((p) => (
          <div key={p.id} className="flex flex-wrap items-center gap-2">
            <span className="flex-1 font-semibold">{p.name}</span>
            <button className="btn-secondary min-h-9" onClick={() => trackWrite(() => restoreProjectFromTrash(p.id))}>
              Restore
            </button>
            <button className="btn-ghost min-h-9 text-red-600" onClick={() => setPurge(p)}>
              Delete forever
            </button>
          </div>
        ))}
      </section>

      <section className="card space-y-2 text-sm">
        <h2 className="h2">About data storage</h2>
        <p>
          {APP_CONFIG.name} saves everything in this browser’s storage on this device, immediately, without internet. Browser storage can still be removed by
          the operating system or by you (for example by clearing website data or deleting the home-screen app). Independent exported backups are required to
          protect against this.
        </p>
        <p className="muted">
          {APP_CONFIG.name} {APP_CONFIG.version} · database v{CURRENT_DB_VERSION} · package format {APP_CONFIG.packageFormat} {APP_CONFIG.packageSchemaVersion}
        </p>
        <button className="btn-ghost px-0" onClick={() => setShowLogs((x) => !x)}>
          {showLogs ? 'Hide' : 'Show'} diagnostics log
        </button>
        {showLogs && (
          <pre className="max-h-64 overflow-auto rounded-lg bg-slate-900 p-2 text-xs text-slate-100">
            {recentLogs()
              .map((l) => `${l.at} ${l.level} ${l.event} ${l.data ? JSON.stringify(l.data) : ''}`)
              .join('\n') || '(empty)'}
          </pre>
        )}
      </section>

      <ConfirmDialog
        open={!!purge}
        title="Delete permanently?"
        body={<>All photos and notes in “{purge?.name}” will be erased from this device. This cannot be undone.</>}
        confirmLabel="Delete forever"
        danger
        typeToConfirm={purge?.name}
        onCancel={() => setPurge(null)}
        onConfirm={async () => {
          await trackWrite(() => purgeProject(purge!.id));
          setPurge(null);
        }}
      />
    </div>
  );
}

function Select({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: [string, string][] }) {
  return (
    <div>
      <label className="label">{label}</label>
      <select className="input" value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </div>
  );
}

