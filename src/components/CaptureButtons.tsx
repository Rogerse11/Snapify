import { useRef, useState } from 'react';
import { importPhotos } from '../services/photos';
import { setPhotoGps } from '../services/photos';
import { getSettings } from '../services/settings';
import { requestPersistentStorage } from '../services/storageHealth';
import { getPosition } from '../lib/gps';
import { trackWrite, useSaveStatus } from '../state/saveStatus';
import { useAppState } from '../state/appState';
import { IconCamera, IconImport } from './Icons';
import type { GpsInfo, GpsStatus } from '../db/types';

/**
 * Camera + import. Photos are saved one at a time; each is committed to
 * IndexedDB before it appears in the gallery. GPS is attached only to camera
 * captures (position at the moment of the tap), never to library imports,
 * where the current location would be wrong.
 */
export function CaptureButtons({ projectId, areaId, compact }: { projectId: string; areaId?: string | null; compact?: boolean }) {
  const cameraRef = useRef<HTMLInputElement>(null);
  const importRef = useRef<HTMLInputElement>(null);
  const gpsPromise = useRef<Promise<{ status: GpsStatus; gps: GpsInfo | null }> | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const storageFull = useSaveStatus((s) => s.storageFull);
  const toast = useAppState((s) => s.showToast);

  async function beforeCapture(camera: boolean) {
    void requestPersistentStorage(); // user gesture; browser decides
    const settings = await getSettings();
    gpsPromise.current = camera && settings.captureGps ? getPosition() : null;
  }

  async function onFiles(e: React.ChangeEvent<HTMLInputElement>, source: 'camera' | 'library') {
    const files = Array.from(e.target.files ?? []);
    e.target.value = ''; // allow selecting the same file again
    if (!files.length) return;
    setProgress({ done: 0, total: files.length });
    try {
      const res = await trackWrite(() =>
        importPhotos(projectId, files, source, (done, total) => setProgress({ done, total }), areaId ?? null),
      );
      if (res.failed.length) {
        const first = res.failed[0]!;
        toast(
          res.failed.length === 1 ? `Not saved: ${first.name} — ${first.error.message}` : `${res.failed.length} photos were not saved. ${first.error.message}`,
          'error',
        );
      } else {
        toast(`${res.saved.length} photo${res.saved.length === 1 ? '' : 's'} saved on this device`, 'success');
      }
      if (gpsPromise.current && res.saved.length) {
        const pending = gpsPromise.current;
        gpsPromise.current = null;
        void pending.then(({ status, gps }) =>
          Promise.all(res.saved.map((p) => trackWrite(() => setPhotoGps(p.id, status, gps)))).catch(() => undefined),
        );
      }
    } catch (err) {
      toast(`Photos could not be saved: ${(err as Error).message}`, 'error');
    } finally {
      setProgress(null);
    }
  }

  const busy = progress !== null;
  return (
    <div className="flex flex-col gap-2">
      <div className={`flex gap-2 ${compact ? '' : 'w-full'}`}>
        <button
          className="btn-primary flex-1 min-h-14 text-lg"
          disabled={busy || storageFull}
          onClick={() => {
            // Open the picker synchronously: iOS drops the user gesture after an await.
            cameraRef.current?.click();
            void beforeCapture(true);
          }}
        >
          <IconCamera /> Take photo
        </button>
        <button
          className="btn-secondary flex-1 min-h-14"
          disabled={busy || storageFull}
          onClick={() => {
            importRef.current?.click();
            void beforeCapture(false);
          }}
        >
          <IconImport /> Import
        </button>
      </div>
      <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => onFiles(e, 'camera')} />
      <input ref={importRef} type="file" accept="image/*,.heic,.heif" multiple className="hidden" onChange={(e) => onFiles(e, 'library')} />
      {busy && (
        <p className="muted" role="status">
          Saving photo {Math.min(progress.done + 1, progress.total)} of {progress.total}… keep the app open.
        </p>
      )}
      {storageFull && (
        <p className="text-sm font-semibold text-red-600 dark:text-red-400">
          New photos are paused: device storage is full. Existing photos are safe. Back up, then free space.
        </p>
      )}
    </div>
  );
}
