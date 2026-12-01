import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { getDB } from '../db/db';
import type { Project } from '../db/types';
import { createProject, duplicateProject, setProjectStatus, trashProject } from '../services/projects';
import { getSettings } from '../services/settings';
import { requestPersistentStorage } from '../services/storageHealth';
import { trackWrite } from '../state/saveStatus';
import { useAppState } from '../state/appState';
import { BackupBadge } from '../components/BackupBadge';
import { BackupDialog } from '../components/BackupDialog';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { IconPlus } from '../components/Icons';

type Sort = 'updated' | 'name' | 'date';

export function Dashboard() {
  const nav = useNavigate();
  const toast = useAppState((s) => s.showToast);
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<Sort>('updated');
  const [showArchived, setShowArchived] = useState(false);
  const [backup, setBackup] = useState<Project | null>(null);
  const [trash, setTrash] = useState<Project | null>(null);

  const projects = useLiveQuery(
    () => getDB().projects.where('status').anyOf(showArchived ? ['active', 'archived'] : ['active']).toArray(),
    [showArchived],
  );
  const counts = useLiveQuery(async () => {
    const m: Record<string, number> = {};
    await getDB().photos.each((p) => {
      if (!p.deletedAt) m[p.projectId] = (m[p.projectId] ?? 0) + 1;
    });
    return m;
  }, []);

  const list = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const filtered = (projects ?? []).filter(
      (p) =>
        !needle ||
        [p.name, p.projectNumber, p.client, p.structureId, p.corridor, p.inspector].some((s) => s.toLowerCase().includes(needle)),
    );
    return filtered.sort((a, b) =>
      sort === 'name' ? a.name.localeCompare(b.name) : sort === 'date' ? b.inspectionDate.localeCompare(a.inspectionDate) : b.updatedAt.localeCompare(a.updatedAt),
    );
  }, [projects, q, sort]);

  async function newProject() {
    void requestPersistentStorage();
    try {
      const s = await getSettings();
      const p = await trackWrite(() => createProject({ name: 'New project', inspector: s.inspectorName }));
      nav(`/projects/${p.id}/edit?new=1`);
    } catch (err) {
      toast(`Could not create project: ${(err as Error).message}`, 'error');
    }
  }

  return (
    <div className="mx-auto max-w-5xl space-y-4 p-4">
      <div className="flex items-center justify-between gap-3">
        <h1 className="h1">Projects</h1>
        <button className="btn-primary" onClick={newProject}>
          <IconPlus /> New project
        </button>
      </div>
      <div className="flex flex-wrap gap-2">
        <input className="input flex-1 min-w-48" placeholder="Search name, number, client, structure…" value={q} onChange={(e) => setQ(e.target.value)} type="search" />
        <select className="input w-auto" value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="Sort">
          <option value="updated">Recently updated</option>
          <option value="name">Name</option>
          <option value="date">Inspection date</option>
        </select>
        <label className="flex min-h-11 items-center gap-2 text-sm font-semibold">
          <input type="checkbox" className="h-5 w-5" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> Archived
        </label>
      </div>

      {projects && list.length === 0 && (
        <div className="card text-center">
          <p className="h2">{q ? 'No matching projects' : 'No projects yet'}</p>
          <p className="muted mt-1">Projects and photos are stored on this device and work without internet.</p>
        </div>
      )}

      <ul className="grid gap-3 md:grid-cols-2">
        {list.map((p) => (
          <li key={p.id} className="card flex flex-col gap-3">
            <Link to={`/projects/${p.id}`} className="block min-w-0">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate text-lg font-bold">{p.name}</div>
                  <div className="muted truncate">{[p.projectNumber, p.structureId, p.client].filter(Boolean).join(' · ') || 'No details yet'}</div>
                </div>
                {p.status === 'archived' && <span className="badge bg-slate-200 text-slate-700">Archived</span>}
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
                <span className="font-semibold">{counts?.[p.id] ?? 0} photos</span>
                <span className="muted">· {p.inspectionDate}</span>
                <BackupBadge project={p} />
              </div>
            </Link>
            <div className="flex flex-wrap gap-2">
              <button className="btn-primary flex-1" onClick={() => setBackup(p)}>
                Back up project
              </button>
              <Link className="btn-secondary" to={`/projects/${p.id}/edit`}>
                Edit
              </Link>
              <ProjectMenu
                project={p}
                onDuplicate={async () => {
                  const c = await trackWrite(() => duplicateProject(p.id));
                  toast(`Duplicated as “${c.name}”`, 'success');
                }}
                onArchive={() => trackWrite(() => setProjectStatus(p.id, p.status === 'archived' ? 'active' : 'archived'))}
                onTrash={() => setTrash(p)}
              />
            </div>
          </li>
        ))}
      </ul>

      {backup && <BackupDialog projectIds={[backup.id]} title={backup.name} onClose={() => setBackup(null)} />}
      <ConfirmDialog
        open={!!trash}
        title="Move project to Trash?"
        body={
          <>
            “{trash?.name}” and its photos move to Trash on this device. Nothing is deleted until you empty it from Settings → Trash. Back up first if
            you haven’t.
          </>
        }
        confirmLabel="Move to Trash"
        danger
        onCancel={() => setTrash(null)}
        onConfirm={async () => {
          await trackWrite(() => trashProject(trash!.id));
          setTrash(null);
        }}
      />
    </div>
  );
}

function ProjectMenu({ project, onDuplicate, onArchive, onTrash }: { project: Project; onDuplicate: () => void; onArchive: () => void; onTrash: () => void }) {
  return (
    <select
      className="input w-auto"
      aria-label="More actions"
      value=""
      onChange={(e) => {
        const v = e.target.value;
        e.target.value = '';
        if (v === 'dup') onDuplicate();
        if (v === 'arch') onArchive();
        if (v === 'trash') onTrash();
      }}
    >
      <option value="" disabled>
        More…
      </option>
      <option value="dup">Duplicate</option>
      <option value="arch">{project.status === 'archived' ? 'Unarchive' : 'Archive'}</option>
      <option value="trash">Move to Trash…</option>
    </select>
  );
}
