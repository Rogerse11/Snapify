import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { getDB } from '../db/db';
import { addArea, markProjectOpened } from '../services/projects';
import { listDeletedPhotos, listPhotos, purgePhoto, restoreDeletedPhoto } from '../services/photos';
import { trackWrite } from '../state/saveStatus';
import { BackupBadge } from '../components/BackupBadge';
import { BackupDialog } from '../components/BackupDialog';
import { CaptureButtons } from '../components/CaptureButtons';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { Thumb } from '../components/Thumb';
import { IconBack } from '../components/Icons';
import { PhotoDetail } from './PhotoDetail';
import type { Photo } from '../db/types';

/**
 * Project workspace. Phone: gallery, or full-screen photo editor when a photo
 * is selected. iPad/desktop: gallery and editor side by side.
 */
export function Workspace() {
  const { projectId = '', photoId } = useParams();
  const nav = useNavigate();
  const [view, setView] = useState<'grid' | 'list'>('grid');
  const [areaFilter, setAreaFilter] = useState<string>('all');
  const [showBackup, setShowBackup] = useState(false);
  const [showDeleted, setShowDeleted] = useState(false);
  const [purge, setPurge] = useState<Photo | null>(null);

  const project = useLiveQuery(() => getDB().projects.get(projectId).then((p) => p ?? null), [projectId]);
  const photos = useLiveQuery(() => listPhotos(projectId), [projectId]);
  const areas = useLiveQuery(() => getDB().areas.where('projectId').equals(projectId).sortBy('order'), [projectId]);
  const deleted = useLiveQuery(() => (showDeleted ? listDeletedPhotos(projectId) : Promise.resolve([] as Photo[])), [projectId, showDeleted]);

  useEffect(() => {
    if (projectId) void markProjectOpened(projectId).catch(() => undefined);
  }, [projectId]);

  if (project === undefined) return null;
  if (!project || project.status === 'trashed') return <p className="p-4">This project is not available. It may be in Trash (Settings).</p>;
  if (project.status === 'restoring')
    return <p className="p-4">This project’s restore did not finish. Review it under Settings → Storage health.</p>;

  const shown = (photos ?? []).filter((p) => areaFilter === 'all' || (areaFilter === 'none' ? !p.areaId : p.areaId === areaFilter));
  const areaName = (id: string | null) => areas?.find((a) => a.id === id)?.name;

  return (
    <div className="md:flex md:h-[calc(100dvh-3rem)] md:overflow-hidden xl:h-dvh">
      <section className={`${photoId ? 'hidden md:block' : ''} min-w-0 space-y-4 p-4 md:w-80 md:shrink-0 md:overflow-y-auto xl:w-[28rem]`}>
        <div className="flex items-start gap-2">
          <Link to="/" className="btn-ghost -ml-2 px-2" aria-label="All projects">
            <IconBack />
          </Link>
          <div className="min-w-0 flex-1">
            <h1 className="h1 truncate">{project.name}</h1>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <span className="muted">{photos?.length ?? 0} photos</span>
              <BackupBadge project={project} />
            </div>
          </div>
        </div>
        <div className="flex gap-2">
          <button className="btn-primary flex-1" onClick={() => setShowBackup(true)}>
            Back up project
          </button>
          <Link className="btn-secondary" to={`/projects/${project.id}/edit`}>
            Details
          </Link>
        </div>

        <CaptureButtons projectId={project.id} areaId={areaFilter !== 'all' && areaFilter !== 'none' ? areaFilter : null} />

        <div className="flex gap-2 overflow-x-auto pb-1">
          {[{ id: 'all', name: 'All' }, ...(areas ?? []), { id: 'none', name: 'Unassigned' }].map((a) => (
            <button
              key={a.id}
              className={`badge min-h-9 shrink-0 px-3 text-sm ${areaFilter === a.id ? 'bg-brand-600 text-white' : 'bg-white text-navy-900 ring-1 ring-slate-300 dark:bg-navy-800 dark:text-white dark:ring-navy-700'}`}
              onClick={() => setAreaFilter(a.id)}
            >
              {a.name}
            </button>
          ))}
          <button
            className="badge min-h-9 shrink-0 px-3 text-sm text-brand-600 ring-1 ring-brand-500"
            onClick={async () => {
              const name = prompt('Inspection area name (e.g. "Span 2", "Abutment 1")');
              if (name?.trim()) {
                const a = await trackWrite(() => addArea(project.id, name));
                setAreaFilter(a.id);
              }
            }}
          >
            + Area
          </button>
        </div>
        {areaFilter !== 'all' && areaFilter !== 'none' && <p className="muted -mt-2">New photos go into “{areaName(areaFilter)}”.</p>}

        <div className="flex items-center justify-between">
          <h2 className="h2">Photos</h2>
          <div className="flex gap-1">
            <button className={`btn-ghost min-h-9 px-3 ${view === 'grid' ? 'bg-brand-500/10' : ''}`} onClick={() => setView('grid')}>
              Grid
            </button>
            <button className={`btn-ghost min-h-9 px-3 ${view === 'list' ? 'bg-brand-500/10' : ''}`} onClick={() => setView('list')}>
              List
            </button>
          </div>
        </div>

        {photos && shown.length === 0 && <p className="muted">No photos here yet.</p>}
        {view === 'grid' ? (
          <ul className="grid grid-cols-3 gap-1.5 sm:grid-cols-4 md:grid-cols-2 xl:grid-cols-3">
            {shown.map((p) => (
              <li key={p.id}>
                <Link to={`/projects/${project.id}/photos/${p.id}`} className={`block rounded-lg ${p.id === photoId ? 'ring-4 ring-brand-500' : ''}`}>
                  <Thumb photo={p} className="aspect-square rounded-lg" />
                  <div className="truncate px-0.5 pt-0.5 text-xs">
                    <b>{p.order}.</b> {p.description || <span className="text-slate-400">No description</span>}
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <ul className="space-y-2">
            {shown.map((p) => (
              <li key={p.id}>
                <Link
                  to={`/projects/${project.id}/photos/${p.id}`}
                  className={`card flex gap-3 p-2 ${p.id === photoId ? 'ring-2 ring-brand-500' : ''}`}
                >
                  <Thumb photo={p} className="h-20 w-20 shrink-0 rounded-lg" />
                  <div className="min-w-0">
                    <div className="font-semibold">
                      {p.order}. {p.component || areaName(p.areaId) || 'Photo'}
                    </div>
                    <div className="muted line-clamp-2">{p.description || 'No description'}</div>
                    {p.locationDescription && <div className="text-xs text-slate-500">{p.locationDescription}</div>}
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )}

        <div>
          <button className="btn-ghost px-0" onClick={() => setShowDeleted((s) => !s)}>
            {showDeleted ? 'Hide' : 'Show'} recently deleted
          </button>
          {showDeleted && (
            <ul className="mt-2 space-y-2">
              {deleted?.length === 0 && <li className="muted">Nothing deleted.</li>}
              {deleted?.map((p) => (
                <li key={p.id} className="card flex items-center gap-3 p-2">
                  <Thumb photo={p} className="h-14 w-14 shrink-0 rounded-lg" />
                  <div className="min-w-0 flex-1 truncate text-sm">{p.description || p.fileName}</div>
                  <button className="btn-secondary min-h-9 px-3" onClick={() => trackWrite(() => restoreDeletedPhoto(p.id))}>
                    Restore
                  </button>
                  <button className="btn-ghost min-h-9 px-2 text-red-600" onClick={() => setPurge(p)}>
                    Delete forever
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <section className={`${photoId ? '' : 'hidden md:flex'} min-w-0 flex-1 md:overflow-y-auto md:border-l md:border-slate-200 dark:md:border-navy-800`}>
        {photoId ? (
          <PhotoDetail key={photoId} projectId={project.id} photoId={photoId} onClose={() => nav(`/projects/${project.id}`)} />
        ) : (
          <div className="m-auto p-8 text-center muted">Select a photo to edit its description, location and fields.</div>
        )}
      </section>

      {showBackup && <BackupDialog projectIds={[project.id]} title={project.name} onClose={() => setShowBackup(false)} />}
      <ConfirmDialog
        open={!!purge}
        title="Delete photo permanently?"
        body="The original image will be removed from this device. This cannot be undone. Make sure it is in a backup."
        confirmLabel="Delete forever"
        danger
        typeToConfirm="DELETE"
        onCancel={() => setPurge(null)}
        onConfirm={async () => {
          await trackWrite(() => purgePhoto(purge!.id));
          setPurge(null);
        }}
      />
    </div>
  );
}
