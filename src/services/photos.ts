import { getDB } from '../db/db';
import type { FieldValues, GpsInfo, GpsStatus, Photo, StoredBlob } from '../db/types';
import { nowIso, uuid } from '../lib/ids';
import { sha256Hex } from '../lib/hash';
import { errorInfo, log } from '../lib/logger';
import { StorageFullError, ValidationError, isQuotaError } from '../lib/errors';
import { setStorageFull } from '../state/saveStatus';
import { assertSpaceFor } from './storageHealth';
import { bumpProjectInTx } from './projects';
import { finishOperation, startOperation } from './operations';

/** Minimal file shape so the service works with browser File objects and test fixtures. */
export interface IncomingFile {
  name: string;
  type: string;
  size: number;
  lastModified?: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface ThumbnailResult {
  data: ArrayBuffer;
  mimeType: string;
  width: number; // of the ORIGINAL, orientation-corrected
  height: number;
}
export type Thumbnailer = (data: ArrayBuffer, mimeType: string) => Promise<ThumbnailResult | null>;

let thumbnailer: Thumbnailer | null = null;
/** Browser code installs a canvas-based thumbnailer at startup (see lib/image.ts). */
export function setThumbnailer(t: Thumbnailer | null) {
  thumbnailer = t;
}

export const MAX_PHOTO_BYTES = 80 * 1024 * 1024;

/** Identify an image by its magic bytes. The declared MIME type on iOS is often empty for HEIC. */
export function sniffImageType(bytes: Uint8Array): string | null {
  const b = bytes;
  if (b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'image/gif';
  const ascii = (s: number, e: number) => String.fromCharCode(...b.slice(s, e));
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  if (ascii(4, 8) === 'ftyp') {
    const brand = ascii(8, 12);
    if (['heic', 'heix', 'hevc', 'heim', 'heis'].includes(brand)) return 'image/heic';
    if (['mif1', 'msf1', 'heif'].includes(brand)) return 'image/heif';
    if (brand === 'avif') return 'image/avif';
  }
  return null;
}

export function extensionFor(mime: string): string {
  return (
    { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'image/heic': 'heic', 'image/heif': 'heif', 'image/avif': 'avif' }[
      mime
    ] ?? 'bin'
  );
}

export interface AddPhotoOptions {
  projectId: string;
  file: IncomingFile;
  source: Photo['source'];
  areaId?: string | null;
  description?: string;
}

/**
 * Persist one photograph.
 *
 * Durability contract:
 *  1. File is validated and its bytes copied into an ArrayBuffer.
 *  2. SHA-256 is computed.
 *  3. The original bytes AND the photo record AND the project change counter
 *     are written in ONE IndexedDB transaction. Either all commit or none do.
 *  4. The returned promise resolves only after that transaction commits.
 *  5. The thumbnail is generated afterwards in a separate transaction; a missing
 *     thumbnail is repaired at startup and never blocks the original.
 */
export async function addPhoto(opts: AddPhotoOptions): Promise<Photo> {
  const { projectId, file, source } = opts;
  if (!file.size) throw new ValidationError(`"${file.name}" is empty.`);
  if (file.size > MAX_PHOTO_BYTES) throw new ValidationError(`"${file.name}" is larger than 80 MB.`);

  await assertSpaceFor(file.size);

  const data = await file.arrayBuffer();
  const sniffed = sniffImageType(new Uint8Array(data, 0, Math.min(32, data.byteLength)));
  if (!sniffed) throw new ValidationError(`"${file.name}" is not a recognised image file.`);
  const sha256 = await sha256Hex(data);

  const db = getDB();
  const now = nowIso();
  const blobId = uuid();
  const photoId = uuid();
  const blob: StoredBlob = {
    id: blobId,
    kind: 'original',
    mimeType: sniffed,
    bytes: data.byteLength,
    sha256,
    data,
    createdAt: now,
  };

  let photo: Photo;
  try {
    photo = await db.transaction('rw', [db.blobs, db.photos, db.projects], async (tx) => {
      const project = await db.projects.get(projectId);
      if (!project) throw new ValidationError('Project not found');
      const last = await db.photos
        .where('[projectId+order]')
        .between([projectId, -Infinity], [projectId, Infinity])
        .last();
      const record: Photo = {
        id: photoId,
        projectId,
        areaId: opts.areaId ?? null,
        order: (last?.order ?? 0) + 1,
        description: opts.description ?? '',
        component: '',
        locationDescription: '',
        capturedAt: file.lastModified ? new Date(file.lastModified).toISOString() : null,
        importedAt: now,
        source,
        originalBlobId: blobId,
        thumbnailBlobId: null,
        fileName: file.name || `${photoId}.${extensionFor(sniffed)}`,
        mimeType: sniffed,
        bytes: data.byteLength,
        sha256,
        width: null,
        height: null,
        gps: null,
        gpsStatus: 'not_requested',
        customFields: {},
        annotationId: null,
        integrity: 'ok',
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      };
      await db.blobs.add(blob);
      await db.photos.add(record);
      await bumpProjectInTx(tx, projectId, { photosAdded: 1 });
      return record;
    });
  } catch (err) {
    if (isQuotaError(err)) {
      setStorageFull(true);
      log('error', 'photo.save_quota', { projectId, bytes: data.byteLength });
      throw new StorageFullError();
    }
    log('error', 'photo.save_failed', { projectId, ...errorInfo(err) });
    throw err;
  }
  log('info', 'photo.saved', { projectId, photoId, bytes: data.byteLength });

  // Thumbnail: best effort, after the original is safe.
  try {
    await ensureThumbnail(photo.id);
  } catch (err) {
    log('warn', 'photo.thumbnail_failed', { photoId, ...errorInfo(err) });
  }
  return (await db.photos.get(photo.id)) ?? photo;
}

/** Import several files, journaled so an interrupted batch is reported on next launch. */
export async function importPhotos(
  projectId: string,
  files: IncomingFile[],
  source: Photo['source'],
  onProgress?: (done: number, total: number, error?: Error) => void,
  areaId?: string | null,
): Promise<{ saved: Photo[]; failed: { name: string; error: Error }[] }> {
  const op = await startOperation('import_photo', projectId, `0/${files.length}`);
  const saved: Photo[] = [];
  const failed: { name: string; error: Error }[] = [];
  for (let i = 0; i < files.length; i++) {
    const f = files[i]!;
    try {
      saved.push(await addPhoto({ projectId, file: f, source, areaId }));
      await getDB().operations.update(op.id, { detail: `${i + 1}/${files.length}` });
      onProgress?.(i + 1, files.length);
    } catch (err) {
      failed.push({ name: f.name, error: err as Error });
      onProgress?.(i + 1, files.length, err as Error);
      if (err instanceof StorageFullError) {
        // Stop: do not keep trying to write photos we cannot store.
        for (const rest of files.slice(i + 1)) failed.push({ name: rest.name, error: err });
        break;
      }
    }
  }
  await finishOperation(op.id, failed.length ? 'failed' : 'done', failed.length ? `${failed.length} failed` : null);
  return { saved, failed };
}

export async function ensureThumbnail(photoId: string): Promise<boolean> {
  if (!thumbnailer) return false;
  const db = getDB();
  const photo = await db.photos.get(photoId);
  if (!photo || photo.thumbnailBlobId) return !!photo?.thumbnailBlobId;
  const original = await db.blobs.get(photo.originalBlobId);
  if (!original) return false;
  const result = await thumbnailer(original.data, original.mimeType);
  if (!result) return false;
  const thumbId = uuid();
  await db.transaction('rw', db.blobs, db.photos, async () => {
    await db.blobs.add({
      id: thumbId,
      kind: 'thumbnail',
      mimeType: result.mimeType,
      bytes: result.data.byteLength,
      sha256: null,
      data: result.data,
      createdAt: nowIso(),
    });
    // Share the thumbnail with any duplicate records of the same original.
    await db.photos
      .where('originalBlobId')
      .equals(photo.originalBlobId)
      .filter((p) => !p.thumbnailBlobId)
      .modify({ thumbnailBlobId: thumbId, width: result.width, height: result.height });
  });
  return true;
}

export async function listPhotos(projectId: string, opts: { includeDeleted?: boolean } = {}): Promise<Photo[]> {
  const rows = await getDB()
    .photos.where('[projectId+order]')
    .between([projectId, -Infinity], [projectId, Infinity])
    .toArray();
  return opts.includeDeleted ? rows : rows.filter((p) => !p.deletedAt);
}

export async function listDeletedPhotos(projectId: string): Promise<Photo[]> {
  return (await getDB().photos.where('projectId').equals(projectId).toArray()).filter((p) => !!p.deletedAt);
}

export async function getPhoto(id: string): Promise<Photo | undefined> {
  return getDB().photos.get(id);
}

export type EditablePhotoFields = Partial<
  Pick<Photo, 'description' | 'component' | 'locationDescription' | 'areaId'>
>;

export async function updatePhoto(id: string, patch: EditablePhotoFields): Promise<void> {
  const db = getDB();
  await db.transaction('rw', db.photos, db.projects, async (tx) => {
    const p = await db.photos.get(id);
    if (!p) throw new ValidationError('Photo not found');
    await db.photos.update(id, { ...patch, updatedAt: nowIso() });
    await bumpProjectInTx(tx, p.projectId);
  });
}

export async function setPhotoCustomField(id: string, fieldId: string, value: FieldValues[string]) {
  const db = getDB();
  await db.transaction('rw', db.photos, db.projects, async (tx) => {
    const p = await db.photos.get(id);
    if (!p) throw new ValidationError('Photo not found');
    await db.photos.update(id, { customFields: { ...p.customFields, [fieldId]: value }, updatedAt: nowIso() });
    await bumpProjectInTx(tx, p.projectId);
  });
}

export async function setPhotoGps(id: string, status: GpsStatus, gps: GpsInfo | null): Promise<void> {
  const db = getDB();
  await db.transaction('rw', db.photos, db.projects, async (tx) => {
    const p = await db.photos.get(id);
    if (!p) return;
    await db.photos.update(id, { gps, gpsStatus: status, updatedAt: nowIso() });
    await bumpProjectInTx(tx, p.projectId);
  });
}

/** Persist a new order. `orderedIds` must be the full list of live photos in the project. */
export async function reorderPhotos(projectId: string, orderedIds: string[]): Promise<void> {
  const db = getDB();
  await db.transaction('rw', db.photos, db.projects, async (tx) => {
    const live = (await db.photos.where('projectId').equals(projectId).toArray()).filter((p) => !p.deletedAt);
    const liveIds = new Set(live.map((p) => p.id));
    if (orderedIds.length !== liveIds.size || !orderedIds.every((id) => liveIds.has(id))) {
      throw new ValidationError('Reorder list does not match project photos');
    }
    for (let i = 0; i < orderedIds.length; i++) await db.photos.update(orderedIds[i]!, { order: i + 1 });
    await bumpProjectInTx(tx, projectId);
  });
}

export async function movePhoto(projectId: string, photoId: string, delta: -1 | 1): Promise<void> {
  const ids = (await listPhotos(projectId)).map((p) => p.id);
  const i = ids.indexOf(photoId);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= ids.length) return;
  [ids[i], ids[j]] = [ids[j]!, ids[i]!];
  await reorderPhotos(projectId, ids);
}

/** New record, same original bytes (no copy). Annotation is deep-copied. */
export async function duplicatePhoto(id: string): Promise<Photo> {
  const db = getDB();
  return db.transaction('rw', [db.photos, db.annotations, db.projects], async (tx) => {
    const src = await db.photos.get(id);
    if (!src) throw new ValidationError('Photo not found');
    const now = nowIso();
    const newId = uuid();
    let annotationId: string | null = null;
    if (src.annotationId) {
      const ann = await db.annotations.get(src.annotationId);
      if (ann) {
        annotationId = uuid();
        await db.annotations.add({ ...structuredClone(ann), id: annotationId, photoId: newId });
      }
    }
    // Insert directly after the source; shift later photos.
    const later = (await db.photos.where('projectId').equals(src.projectId).toArray()).filter(
      (p) => p.order > src.order,
    );
    for (const p of later) await db.photos.update(p.id, { order: p.order + 1 });
    const copy: Photo = {
      ...structuredClone(src),
      id: newId,
      order: src.order + 1,
      annotationId,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
    await db.photos.add(copy);
    await bumpProjectInTx(tx, src.projectId);
    return copy;
  });
}

/** Soft delete. The photo moves to "Recently deleted" and keeps its original bytes. */
export async function softDeletePhoto(id: string): Promise<void> {
  const db = getDB();
  await db.transaction('rw', db.photos, db.projects, async (tx) => {
    const p = await db.photos.get(id);
    if (!p) return;
    await db.photos.update(id, { deletedAt: nowIso() });
    await bumpProjectInTx(tx, p.projectId);
  });
  log('info', 'photo.soft_deleted', { photoId: id });
}

export async function restoreDeletedPhoto(id: string): Promise<void> {
  const db = getDB();
  await db.transaction('rw', db.photos, db.projects, async (tx) => {
    const p = await db.photos.get(id);
    if (!p) return;
    await db.photos.update(id, { deletedAt: null });
    await bumpProjectInTx(tx, p.projectId);
  });
}

/** Permanent removal. Only called from "Recently deleted" after explicit confirmation. */
export async function purgePhoto(id: string): Promise<void> {
  const db = getDB();
  await db.transaction('rw', [db.photos, db.blobs, db.annotations], async () => {
    const p = await db.photos.get(id);
    if (!p) return;
    if (!p.deletedAt) throw new ValidationError('Only deleted photos can be permanently removed');
    await db.photos.delete(id);
    if (p.annotationId) await db.annotations.delete(p.annotationId);
    for (const [field, blobId] of [
      ['originalBlobId', p.originalBlobId],
      ['thumbnailBlobId', p.thumbnailBlobId],
    ] as const) {
      if (!blobId) continue;
      const users = await db.photos.where(field).equals(blobId).count();
      if (users === 0) await db.blobs.delete(blobId);
    }
  });
  log('warn', 'photo.purged', { photoId: id });
}

export async function getBlob(id: string | null | undefined): Promise<StoredBlob | undefined> {
  if (!id) return undefined;
  return getDB().blobs.get(id);
}
