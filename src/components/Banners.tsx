import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { getDB } from '../db/db';
import { dueReminder, snoozeMinutes, type BackupReminder } from '../services/reminders';
import { getSettings } from '../services/settings';
import { getStorageHealth, type StorageHealth } from '../services/storageHealth';
import { hasUnsavedWork, useSaveStatus } from '../state/saveStatus';
import { useAppState } from '../state/appState';
import { BackupDialog } from './BackupDialog';

const bar = 'flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-sm font-semibold';

/** Checked every 30 s and whenever project data changes - only while the app is open. */
export function ReminderBanner() {
  const projects = useLiveQuery(() => getDB().projects.where('status').equals('active').toArray(), []);
  const [tick, setTick] = useState(0);
  const [reminder, setReminder] = useState<BackupReminder | null>(null);
  const [backupFor, setBackupFor] = useState<BackupReminder | null>(null);

  useEffect(() => {
    const t = setInterval(() => setTick((x) => x + 1), 30_000);
    const onVis = () => document.visibilityState === 'visible' && setTick((x) => x + 1);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, []);

  useEffect(() => {
    if (!projects) return;
    let cancelled = false;
    (async () => {
      const settings = await getSettings();
      const now = new Date();
      let found: BackupReminder | null = null;
      for (const p of projects.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) {
        const snooze = (await getDB().settings.get(`snooze:${p.id}`))?.value as string | undefined;
        found = dueReminder(p, settings, now, snooze ?? null);
        if (found) break;
      }
      if (!cancelled) setReminder(found);
    })();
    return () => {
      cancelled = true;
    };
  }, [projects, tick]);

  if (!reminder) return null;
  return (
    <>
      <div className={`${bar} bg-amber-400 text-navy-950`} role="alert">
        <span className="flex-1">{reminder.message}</span>
        <button className="rounded-lg bg-navy-900 px-3 py-1.5 text-white" onClick={() => setBackupFor(reminder)}>
          Back up now
        </button>
        <button
          className="rounded-lg px-2 py-1.5 underline"
          onClick={async () => {
            const s = await getSettings();
            const until = new Date(Date.now() + snoozeMinutes(s) * 60000).toISOString();
            await getDB().settings.put({ key: `snooze:${reminder.projectId}`, value: until });
            setReminder(null);
          }}
        >
          Later
        </button>
      </div>
      {backupFor && (
        <BackupDialog projectIds={[backupFor.projectId]} title={backupFor.projectName} onClose={() => setBackupFor(null)} />
      )}
    </>
  );
}

export function StorageBanner() {
  const storageFull = useSaveStatus((s) => s.storageFull);
  const [health, setHealth] = useState<StorageHealth | null>(null);
  useEffect(() => {
    const check = () => void getStorageHealth().then(setHealth).catch(() => undefined);
    check();
    const t = setInterval(check, 120_000);
    return () => clearInterval(t);
  }, [storageFull]);
  if (storageFull || health?.level === 'critical')
    return (
      <div className={`${bar} bg-red-600 text-white`} role="alert">
        <span className="flex-1">Storage is full. Existing photos are safe, but new photos cannot be saved. Back up your project now.</span>
        <Link to="/backup" className="rounded-lg bg-white px-3 py-1.5 text-red-700">
          Backup Center
        </Link>
      </div>
    );
  if (health?.level === 'low')
    return (
      <div className={`${bar} bg-amber-300 text-navy-950`} role="alert">
        <span className="flex-1">Storage is almost full. Back up your project before continuing.</span>
        <Link to="/backup" className="underline">
          Backup Center
        </Link>
      </div>
    );
  return null;
}

export function RecoveryBanner() {
  const report = useAppState((s) => s.integrity);
  if (!report || report.problems === 0) return null;
  return (
    <div className={`${bar} bg-sky-700 text-white`} role="alert">
      <span className="flex-1">The startup check found {report.problems} item(s) that need attention. No data was deleted.</span>
      <Link to="/settings#health" className="rounded-lg bg-white px-3 py-1.5 text-sky-800">
        Review
      </Link>
    </div>
  );
}

/**
 * Service worker updates never apply themselves. The user taps "Update", and
 * only when nothing is being saved.
 */
export function UpdateBanner() {
  const {
    needRefresh: [needRefresh],
    offlineReady: [offlineReady, setOfflineReady],
    updateServiceWorker,
  } = useRegisterSW({ immediate: true });
  const pending = useSaveStatus((s) => s.pending > 0 || Object.keys(s.dirty).length > 0);
  if (offlineReady)
    return (
      <div className={`${bar} bg-emerald-600 text-white`}>
        <span className="flex-1">Ready to work offline.</span>
        <button className="underline" onClick={() => setOfflineReady(false)}>
          OK
        </button>
      </div>
    );
  if (!needRefresh) return null;
  return (
    <div className={`${bar} bg-brand-600 text-white`}>
      <span className="flex-1">An app update is available. Your data is not affected.</span>
      <button
        className="rounded-lg bg-white px-3 py-1.5 text-brand-700 disabled:opacity-60"
        disabled={pending}
        onClick={() => {
          if (hasUnsavedWork()) return;
          void updateServiceWorker(true);
        }}
      >
        {pending ? 'Saving… update after' : 'Update now'}
      </button>
    </div>
  );
}

export function Toast() {
  const toast = useAppState((s) => s.toast);
  const clear = useAppState((s) => s.clearToast);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(clear, toast.tone === 'error' ? 9000 : 3500);
    return () => clearTimeout(t);
  }, [toast, clear]);
  if (!toast) return null;
  const tone = { info: 'bg-navy-800', success: 'bg-emerald-700', error: 'bg-red-700' }[toast.tone];
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-24 z-50 flex justify-center px-4 md:bottom-6">
      <div className={`pointer-events-auto max-w-lg rounded-xl px-4 py-3 text-sm font-semibold text-white shadow-lg ${tone}`} role="status" onClick={clear}>
        {toast.text}
      </div>
    </div>
  );
}
