import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { getDB } from '../db/db';
import { duplicatePhoto, listPhotos, movePhoto, setPhotoCustomField, setPhotoGps, softDeletePhoto, updatePhoto } from '../services/photos';
import { formatBytes } from '../services/storageHealth';
import { accuracyLabel, getPosition } from '../lib/gps';
import { useBlobUrl } from '../hooks/useBlobUrl';
import { trackWrite } from '../state/saveStatus';
import { useAppState } from '../state/appState';
import { AutoField } from '../components/AutoField';
import { CustomFieldInput } from '../components/CustomFieldInput';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { IconBack, IconDown, IconPin, IconUp } from '../components/Icons';

/** Rendered with key={photoId} so autosave state can never leak between photos. */
export function PhotoDetail({ projectId, photoId, onClose }: { projectId: string; photoId: string; onClose: () => void }) {
  const nav = useNavigate();
  const toast = useAppState((s) => s.showToast);
  const photo = useLiveQuery(() => getDB().photos.get(photoId).then((p) => p ?? null), [photoId]);
  const project = useLiveQuery(() => getDB().projects.get(projectId).then((p) => p ?? null), [projectId]);
  const areas = useLiveQuery(() => getDB().areas.where('projectId').equals(projectId).sortBy('order'), [projectId]);
  const ids = useLiveQuery(async () => (await listPhotos(projectId)).map((p) => p.id), [projectId]);
  const annotation = useLiveQuery(() => (photo?.annotationId ? getDB().annotations.get(photo.annotationId) : undefined), [photo?.annotationId]);
  const { url: originalUrl } = useBlobUrl(photo?.originalBlobId);
  const { url: thumbUrl } = useBlobUrl(photo?.thumbnailBlobId);
  const [imgFailed, setImgFailed] = useState(false);
  const [full, setFull] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [gpsBusy, setGpsBusy] = useState(false);

  if (photo === undefined || project === undefined) return null;
  if (!photo || photo.deletedAt) return <p className="p-4">Photo not found or deleted.</p>;

  const idx = ids?.indexOf(photo.id) ?? -1;
  const prev = idx > 0 ? ids![idx - 1] : null;
  const next = ids && idx >= 0 && idx < ids.length - 1 ? ids[idx + 1] : null;
  const go = (id: string) => nav(`/projects/${projectId}/photos/${id}`, { replace: true });
  const imgSrc = !imgFailed && originalUrl ? originalUrl : thumbUrl;
  const photoFields = project?.template.fields.filter((f) => f.appliesTo === 'photo') ?? [];

  async function recordLocation() {
    setGpsBusy(true);
    await trackWrite(() => setPhotoGps(photo!.id, 'pending', photo!.gps));
    const r = await getPosition();
    await trackWrite(() => setPhotoGps(photo!.id, r.status, r.gps ?? photo!.gps));
    setGpsBusy(false);
    if (r.status === 'denied') toast('Location permission was denied. Enable it in Settings > Safari > Location to record GPS.', 'error');
    else if (r.status !== 'acquired') toast('Location unavailable right now. Enter the location description manually.', 'error');
  }

  return (
    <div className="w-full space-y-4 p-4">
      <div className="flex items-center gap-2">
        <button className="btn-ghost -ml-2 px-2" onClick={onClose} aria-label="Back to gallery">
          <IconBack />
        </button>
        <h2 className="h2 flex-1">
          Photo {idx + 1} of {ids?.length ?? '…'}
        </h2>
        <button className="btn-secondary min-h-10 px-3" disabled={!prev} onClick={() => prev && go(prev)}>
          Prev
        </button>
        <button className="btn-secondary min-h-10 px-3" disabled={!next} onClick={() => next && go(next)}>
          Next
        </button>
      </div>

      <button className="block w-full overflow-hidden rounded-2xl bg-black" onClick={() => setFull(true)} aria-label="View full size">
        {imgSrc ? (
          <img src={imgSrc} alt="" className="mx-auto max-h-[55vh] w-auto object-contain" onError={() => setImgFailed(true)} />
        ) : (
          <div className="flex h-56 items-center justify-center text-slate-400">
            {photo.integrity === 'missing_original' ? 'Original image is missing on this device' : 'Loading…'}
          </div>
        )}
      </button>
      {imgFailed && <p className="muted">This browser cannot display {photo.mimeType}. The original is preserved and included in backups.</p>}
      {photo.integrity !== 'ok' && (
        <p className="rounded-xl bg-red-50 p-3 text-sm font-semibold text-red-800 dark:bg-red-950 dark:text-red-200">
          Integrity problem: {photo.integrity.replace('_', ' ')}. Restore this photo from a backup if you have one.
        </p>
      )}

      <div className="card space-y-4">
        <AutoField
          dirtyId={`photo:${photo.id}:description`}
          label="Description"
          multiline
          rows={3}
          initial={photo.description}
          placeholder="What does this photo show?"
          save={(v) => updatePhoto(photo.id, { description: v })}
        />
        <div className="grid gap-4 md:grid-cols-2">
          <AutoField
            dirtyId={`photo:${photo.id}:component`}
            label="Component"
            initial={photo.component}
            placeholder="e.g. Girder, Bearing, Deck"
            save={(v) => updatePhoto(photo.id, { component: v })}
          />
          <AutoField
            dirtyId={`photo:${photo.id}:location`}
            label="Location on structure"
            initial={photo.locationDescription}
            placeholder="e.g. Span 2, Girder 4"
            save={(v) => updatePhoto(photo.id, { locationDescription: v })}
          />
        </div>
        <div>
          <label className="label">Inspection area</label>
          <select
            className="input"
            value={photo.areaId ?? ''}
            onChange={(e) => void trackWrite(() => updatePhoto(photo.id, { areaId: e.target.value || null })).catch(() => undefined)}
          >
            <option value="">Unassigned</option>
            {areas?.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </div>
        {photoFields.map((def) => (
          <CustomFieldInput
            key={def.id}
            def={def}
            ownerKey={`photo:${photo.id}`}
            value={photo.customFields[def.id] ?? null}
            save={(v) => setPhotoCustomField(photo.id, def.id, v)}
          />
        ))}
      </div>

      <div className="card space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="font-bold">GPS</h3>
          <button className="btn-secondary min-h-10 px-3" disabled={gpsBusy} onClick={recordLocation}>
            <IconPin className="h-5 w-5" /> {gpsBusy ? 'Locating…' : photo.gps ? 'Update location' : 'Record location'}
          </button>
        </div>
        {photo.gps ? (
          <div className="text-sm">
            <div className="font-mono">
              {photo.gps.latitude.toFixed(6)}, {photo.gps.longitude.toFixed(6)}
              {photo.gps.altitude !== null && ` · alt ${Math.round(photo.gps.altitude)} m`}
            </div>
            <GpsAccuracy m={photo.gps.accuracy} />
            <div className="muted">Fix at {new Date(photo.gps.timestamp).toLocaleString()}</div>
          </div>
        ) : (
          <p className="muted">
            {
              {
                not_requested: 'No location recorded.',
                pending: 'Getting location…',
                acquired: '',
                denied: 'Location permission denied. Use the location description above.',
                unavailable: 'Location unavailable.',
                timeout: 'Location timed out (weak GPS signal).',
              }[photo.gpsStatus]
            }
          </p>
        )}
      </div>

      <div className="card space-y-1 text-sm">
        <h3 className="font-bold">File</h3>
        <div>
          {photo.fileName} · {photo.mimeType} · {formatBytes(photo.bytes)}
          {photo.width && ` · ${photo.width}×${photo.height}`}
        </div>
        <div className="muted">
          Captured {photo.capturedAt ? new Date(photo.capturedAt).toLocaleString() : 'unknown'} · Added {new Date(photo.importedAt).toLocaleString()}
        </div>
        <div className="muted break-all font-mono text-xs">SHA-256 {photo.sha256}</div>
        {annotation && <div className="muted">Annotations: {annotation.shapes.length} shape(s), stored separately from the original.</div>}
      </div>

      <div className="flex flex-wrap gap-2">
        <button className="btn-secondary" disabled={idx <= 0} onClick={() => trackWrite(() => movePhoto(projectId, photo.id, -1))}>
          <IconUp className="h-5 w-5" /> Move earlier
        </button>
        <button className="btn-secondary" disabled={!next} onClick={() => trackWrite(() => movePhoto(projectId, photo.id, 1))}>
          <IconDown className="h-5 w-5" /> Move later
        </button>
        <button
          className="btn-secondary"
          onClick={async () => {
            const c = await trackWrite(() => duplicatePhoto(photo.id));
            go(c.id);
            toast('Photo record duplicated (the image itself is shared, not copied)', 'success');
          }}
        >
          Duplicate
        </button>
        <button className="btn-ghost text-red-600" onClick={() => setConfirmDelete(true)}>
          Delete
        </button>
        <Link className="btn-ghost" to={`/projects/${projectId}`}>
          Done
        </Link>
      </div>

      {full && imgSrc && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black" onClick={() => setFull(false)}>
          <img src={imgSrc} alt="" className="max-h-full max-w-full object-contain" style={{ touchAction: 'pinch-zoom' }} />
          <button className="safe-top absolute right-3 top-3 rounded-full bg-white/20 px-4 py-2 font-semibold text-white">Close</button>
        </div>
      )}
      <ConfirmDialog
        open={confirmDelete}
        title="Delete this photo?"
        body="It moves to “Recently deleted” in this project and can be restored."
        confirmLabel="Delete"
        danger
        onCancel={() => setConfirmDelete(false)}
        onConfirm={async () => {
          await trackWrite(() => softDeletePhoto(photo.id));
          setConfirmDelete(false);
          if (next) go(next);
          else onClose();
        }}
      />
    </div>
  );
}

function GpsAccuracy({ m }: { m: number }) {
  const a = accuracyLabel(m);
  const cls = { good: 'text-emerald-700 dark:text-emerald-400', fair: 'text-amber-700 dark:text-amber-400', poor: 'text-red-700 dark:text-red-400' }[a.tone];
  return <div className={`font-semibold ${cls}`}>Accuracy {a.label}</div>;
}
