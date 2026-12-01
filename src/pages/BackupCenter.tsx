import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { getDB } from '../db/db';
import type { Project } from '../db/types';
import { projectBackupStatus } from '../services/backup/status';
import { runStartupIntegrityCheck, verifyProjectHashes } from '../services/recovery';
import { formatBytes, getStorageHealth, requestPersistentStorage, type StorageHealth } from '../services/storageHealth';
import { useAppState } from '../state/appState';
import { BackupBadge } from '../components/BackupBadge';
import { BackupDialog } from '../components/BackupDialog';
import { PackageTools } from '../components/PackageTools';

export function BackupCenter() {
  const projects = useLiveQuery(() => getDB().projects.where('status').anyOf(['active', 'archived']).toArray(), []);
  const photoCount = useLiveQuery(() => getDB().photos.filter((p) => !p.deletedAt).count(), []);
  const records = useLiveQuery(() => getDB().backups.orderBy('createdAt').reverse().limit(15).toArray(), []);
  const [health, setHealth] = useState<StorageHealth | null>(null);
  const [backup, setBackup] = useState<{ ids: string[]; title: string } | null>(null);
  const [check, setCheck] = useState<string | null>(null);
  const setIntegrity = useAppState((s) => s.setIntegrity);

  const refresh = () => void getStorageHealth().then(setHealth);
  useEffect(refresh, []);

  const list = (projects ?? []).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const needing = list.filter((p) => projectBackupStatus(p).changedSinceLastBackup);
  const lastExport = maxDate(list.map((p) => p.backup.lastHandedOffAt));
  const lastVerified = maxDate(list.map((p) => p.backup.lastVerifiedAt));

  async function healthCheck() {
    setCheck('Checking database references…');
    const r = await runStartupIntegrityCheck();
    setIntegrity(r);
    let mism = 0;
    let missing = 0;
    let checked = 0;
    for (const p of list) {
      const res = await verifyProjectHashes(p.id, (d, t) => setCheck(`Re-hashing “${p.name}”: ${d}/${t}`));
      mism += res.mismatched.length;
      missing += res.missing.length;
      checked += res.checked;
    }
    refresh();
    setCheck(
      mism || missing || r.problems
        ? `Checked ${checked} photos: ${mism} corrupted, ${missing} missing originals, ${r.problems} other issue(s). See Settings → Storage health.`
        : `Checked ${checked} photos. Every original matches the SHA-256 recorded when it was captured.`,
    );
  }

  return (
    <div className="mx-auto max-w-5xl space-y-4 p-4">
      <h1 className="h1">Backup Center</h1>
      <div className="rounded-2xl border-2 border-amber-400 bg-amber-50 p-4 text-navy-950 dark:bg-amber-950/40 dark:text-amber-50">
        <p className="font-semibold">Your photos are stored on this device. Export a backup to protect against browser storage deletion.</p>
        <p className="mt-1 text-sm">
          The browser or iOS can remove website data (for example when storage runs low, after long disuse, or if “Clear History and Website Data” is
          used). Only a backup file saved outside this app protects against that.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Projects on device" value={projects?.length ?? '…'} />
        <Stat label="Photos on device" value={photoCount ?? '…'} />
        <Stat label="Storage used" value={health?.usage != null ? `${formatBytes(health.usage)}${health.quota ? ` of ~${formatBytes(health.quota)}` : ''}` : 'Unknown'} />
        <Stat label="Need backup" value={needing.length} tone={needing.length ? 'warn' : 'ok'} />
        <Stat label="Last export" value={lastExport ? new Date(lastExport).toLocaleString() : 'Never'} />
        <Stat label="Last verified" value={lastVerified ? new Date(lastVerified).toLocaleString() : 'Never'} />
        <div className="card col-span-2">
          <div className="muted">Persistent storage</div>
          <div className="font-bold">
            {health?.persisted === true ? 'Granted' : health?.persisted === false ? 'Not granted' : 'Not supported by this browser'}
          </div>
          <p className="muted mt-1">Persistence lowers the chance the browser evicts data. It is not a backup and does not prevent deletion by the user or OS.</p>
          {health?.persisted === false && (
            <button className="btn-secondary mt-2" onClick={async () => (await requestPersistentStorage(), refresh())}>
              Request persistent storage
            </button>
          )}
        </div>
      </div>

      <section className="card space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="h2">Projects</h2>
          <button className="btn-primary" disabled={!list.length} onClick={() => setBackup({ ids: list.map((p) => p.id), title: 'All projects' })}>
            Export all projects
          </button>
        </div>
        {list.length === 0 && <p className="muted">No projects yet.</p>}
        <ul className="divide-y divide-slate-200 dark:divide-navy-800">
          {list.map((p) => (
            <ProjectRow key={p.id} p={p} onBackup={() => setBackup({ ids: [p.id], title: p.name })} />
          ))}
        </ul>
      </section>

      <section className="card space-y-3">
        <h2 className="h2">Restore & check backups</h2>
        <p className="muted">
          Restoring never overwrites a project unless you choose “Replace”, and even then the current version goes to Trash. Works offline.
        </p>
        <PackageTools />
      </section>

      <section className="card space-y-3">
        <h2 className="h2">Storage health</h2>
        <button className="btn-secondary" disabled={!!check && check.includes('…')} onClick={healthCheck}>
          Check storage health
        </button>
        {check && <p className="text-sm">{check}</p>}
      </section>

      <section className="card space-y-2">
        <h2 className="h2">Recent backup files</h2>
        {records?.length === 0 && <p className="muted">No backups generated yet.</p>}
        <ul className="space-y-1 text-sm">
          {records?.map((r) => (
            <li key={r.id} className="flex flex-wrap justify-between gap-2 border-b border-slate-100 py-1 dark:border-navy-800">
              <span className="truncate font-mono text-xs">{r.fileName}</span>
              <span className="muted">
                {new Date(r.createdAt).toLocaleString()} · {formatBytes(r.bytes)} ·{' '}
                {{ generated: 'generated, not saved', handed_off: `handed to ${r.method.replace('_', ' ')} (not verified)`, verified: 'verified', failed: 'failed' }[r.status]}
              </span>
            </li>
          ))}
        </ul>
      </section>

      {backup && <BackupDialog projectIds={backup.ids} title={backup.title} onClose={() => setBackup(null)} />}
    </div>
  );
}

function ProjectRow({ p, onBackup }: { p: Project; onBackup: () => void }) {
  const st = projectBackupStatus(p);
  return (
    <li className="flex flex-wrap items-center gap-3 py-3">
      <div className="min-w-0 flex-1">
        <Link to={`/projects/${p.id}`} className="font-semibold hover:underline">
          {p.name}
        </Link>
        <div className="mt-1 flex flex-wrap items-center gap-2 text-sm">
          <BackupBadge project={p} />
          {st.level === 'local_only' && <span className="muted">This project has not been backed up.</span>}
          {st.changedSinceLastBackup && st.level !== 'local_only' && <span className="muted">{st.changesSinceHandOff} change(s) since last export</span>}
          {st.lastHandedOffAt && <span className="muted">· exported {new Date(st.lastHandedOffAt).toLocaleDateString()}</span>}
        </div>
      </div>
      <button className="btn-primary" onClick={onBackup}>
        Back up
      </button>
    </li>
  );
}

function Stat({ label, value, tone }: { label: string; value: React.ReactNode; tone?: 'ok' | 'warn' }) {
  return (
    <div className="card">
      <div className="muted">{label}</div>
      <div className={`text-lg font-bold ${tone === 'warn' ? 'text-amber-600' : ''}`}>{value}</div>
    </div>
  );
}

function maxDate(xs: (string | null)[]): string | null {
  return xs.filter((x): x is string => !!x).sort().at(-1) ?? null;
}
