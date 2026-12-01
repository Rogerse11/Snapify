import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDB } from '../src/db/db';
import {
  addArea,
  createProject,
  duplicateProject,
  getLastProjectId,
  getProject,
  listProjects,
  markProjectOpened,
  purgeProject,
  setProjectCustomField,
  trashProject,
  updateProject,
} from '../src/services/projects';
import {
  addPhoto,
  duplicatePhoto,
  importPhotos,
  listDeletedPhotos,
  listPhotos,
  purgePhoto,
  reorderPhotos,
  restoreDeletedPhoto,
  setPhotoCustomField,
  softDeletePhoto,
  updatePhoto,
} from '../src/services/photos';
import { saveAnnotationShapes, getAnnotation } from '../src/services/annotations';
import { sha256Hex } from '../src/lib/hash';
import { StorageFullError, ValidationError } from '../src/lib/errors';
import { saveStatusStore, trackWrite } from '../src/state/saveStatus';
import { fakeFile, fakeHeicBytes, fakeJpegBytes, freshDB, installFakeImaging, restart, uninstallImaging } from './helpers';

let dbName = '';
beforeEach(() => {
  dbName = freshDB().name;
  installFakeImaging();
});
afterEach(() => {
  uninstallImaging();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('IndexedDB transactions & photo blob persistence', () => {
  it('stores original bytes, record and change counter atomically, and survives restart', async () => {
    const p = await createProject({ name: 'Bridge 12' });
    const bytes = fakeJpegBytes(4096, 3);
    const photo = await addPhoto({ projectId: p.id, file: fakeFile(bytes), source: 'camera' });

    expect(photo.sha256).toBe(await sha256Hex(bytes));
    expect(photo.thumbnailBlobId).toBeTruthy();
    expect((await getProject(p.id))!.changeSeq).toBe(2);
    expect((await getProject(p.id))!.backup.photosSinceHandOff).toBe(1);

    const db = await restart(dbName);
    const again = await db.photos.get(photo.id);
    const blob = await db.blobs.get(again!.originalBlobId);
    expect(new Uint8Array(blob!.data)).toEqual(bytes);
    expect(await sha256Hex(blob!.data)).toBe(photo.sha256);
  });

  it('rolls back the blob when the record cannot be written (no orphaned bytes)', async () => {
    await expect(
      addPhoto({ projectId: '00000000-0000-4000-8000-000000000000', file: fakeFile(fakeJpegBytes()), source: 'camera' }),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(await getDB().blobs.count()).toBe(0);
    expect(await getDB().photos.count()).toBe(0);
  });

  it('rejects non-image and empty files without writing anything', async () => {
    const p = await createProject({ name: 'X' });
    const txt = new TextEncoder().encode('hello world, not an image at all');
    await expect(addPhoto({ projectId: p.id, file: fakeFile(txt, 'a.txt', 'text/plain'), source: 'library' })).rejects.toThrow(
      /not a recognised image/,
    );
    await expect(addPhoto({ projectId: p.id, file: fakeFile(new Uint8Array(0)), source: 'library' })).rejects.toThrow(/empty/);
    expect(await getDB().photos.count()).toBe(0);
  });

  it('detects HEIC by magic bytes even when the browser gives no MIME type', async () => {
    const p = await createProject({ name: 'H' });
    const photo = await addPhoto({ projectId: p.id, file: fakeFile(fakeHeicBytes(), 'IMG_1.HEIC', ''), source: 'library' });
    expect(photo.mimeType).toBe('image/heic');
  });

  it('batch import continues past a bad file and journals the operation', async () => {
    const p = await createProject({ name: 'Batch' });
    const files = [fakeFile(fakeJpegBytes(1000, 1)), fakeFile(new TextEncoder().encode('garbage-garbage-garbage'), 'x.jpg'), fakeFile(fakeJpegBytes(1000, 2))];
    const res = await importPhotos(p.id, files, 'library');
    expect(res.saved).toHaveLength(2);
    expect(res.failed).toHaveLength(1);
    const ops = await getDB().operations.toArray();
    expect(ops[0]!.status).toBe('failed');
    expect((await listPhotos(p.id)).map((x) => x.order)).toEqual([1, 2]);
  });
});

describe('Insufficient storage', () => {
  it('refuses new photos when the quota preflight fails, keeping existing data', async () => {
    const p = await createProject({ name: 'Full' });
    await addPhoto({ projectId: p.id, file: fakeFile(fakeJpegBytes(1000, 1)), source: 'camera' });
    vi.stubGlobal('navigator', { storage: { estimate: async () => ({ usage: 999_000_000, quota: 1_000_000_000 }) } });
    await expect(addPhoto({ projectId: p.id, file: fakeFile(fakeJpegBytes(1000, 2)), source: 'camera' })).rejects.toBeInstanceOf(
      StorageFullError,
    );
    expect(saveStatusStore.getState().storageFull).toBe(true);
    expect(await listPhotos(p.id)).toHaveLength(1);
  });

  it('maps a real QuotaExceededError at commit to StorageFullError and rolls back', async () => {
    const p = await createProject({ name: 'Quota' });
    const db = getDB();
    vi.spyOn(db.blobs, 'add').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError');
    });
    await expect(addPhoto({ projectId: p.id, file: fakeFile(fakeJpegBytes()), source: 'camera' })).rejects.toBeInstanceOf(StorageFullError);
    expect(await db.photos.count()).toBe(0);
    expect((await getProject(p.id))!.changeSeq).toBe(1);
  });

  it('stops a batch import at the first storage-full error instead of trying every file', async () => {
    const p = await createProject({ name: 'Q2' });
    vi.stubGlobal('navigator', { storage: { estimate: async () => ({ usage: 10, quota: 20 }) } });
    const res = await importPhotos(p.id, [1, 2, 3].map((i) => fakeFile(fakeJpegBytes(1000, i))), 'library');
    expect(res.saved).toHaveLength(0);
    expect(res.failed).toHaveLength(3);
  });
});

describe('Project restoration after restart', () => {
  it('reopens the most recent project and keeps text edits', async () => {
    const p = await createProject({ name: 'Span 3' });
    await updateProject(p.id, { notes: 'Deck cracking at joint 4', inspector: 'E. R.' });
    await markProjectOpened(p.id);
    await restart(dbName);
    expect(await getLastProjectId()).toBe(p.id);
    const again = await getProject(p.id);
    expect(again!.notes).toBe('Deck cracking at joint 4');
    expect(again!.inspector).toBe('E. R.');
  });

  it('save-status tracker reports saved only after the write resolves, and surfaces errors', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const w = trackWrite(() => gate);
    expect(saveStatusStore.getState().pending).toBe(1);
    release();
    await w;
    expect(saveStatusStore.getState().pending).toBe(0);
    expect(saveStatusStore.getState().lastSavedAt).not.toBeNull();
    await expect(trackWrite(() => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(saveStatusStore.getState().lastError).toBe('boom');
  });
});

describe('Annotations, custom fields, ordering', () => {
  it('annotation shapes persist across restart and never touch the original bytes', async () => {
    const p = await createProject({ name: 'A' });
    const bytes = fakeJpegBytes(3000, 5);
    const photo = await addPhoto({ projectId: p.id, file: fakeFile(bytes), source: 'camera' });
    await saveAnnotationShapes(photo.id, [
      { id: 's1', type: 'arrow', from: { x: 0.1, y: 0.1 }, to: { x: 0.5, y: 0.5 }, color: '#ff0000', width: 0.01 },
    ]);
    await saveAnnotationShapes(photo.id, [
      { id: 's1', type: 'arrow', from: { x: 0.1, y: 0.1 }, to: { x: 0.5, y: 0.5 }, color: '#ff0000', width: 0.01 },
      { id: 's2', type: 'text', at: { x: 0.2, y: 0.8 }, text: 'Spall', color: '#ffff00', size: 0.04 },
    ]);
    const db = await restart(dbName);
    const ann = await getAnnotation(photo.id);
    expect(ann!.shapes).toHaveLength(2);
    expect(ann!.revision).toBe(2);
    const blob = await db.blobs.get(photo.originalBlobId);
    expect(new Uint8Array(blob!.data)).toEqual(bytes);
  });

  it('custom field values persist on projects and photos', async () => {
    const p = await createProject({ name: 'CF' });
    const photo = await addPhoto({ projectId: p.id, file: fakeFile(fakeJpegBytes()), source: 'camera' });
    await setProjectCustomField(p.id, 'f-proj', 'Routine');
    await setPhotoCustomField(photo.id, 'f-sev', 'Severe');
    await setPhotoCustomField(photo.id, 'f-multi', ['Crack', 'Spall']);
    const db = await restart(dbName);
    expect((await db.projects.get(p.id))!.customFields['f-proj']).toBe('Routine');
    expect((await db.photos.get(photo.id))!.customFields).toEqual({ 'f-sev': 'Severe', 'f-multi': ['Crack', 'Spall'] });
  });

  it('reorder is persisted and validated', async () => {
    const p = await createProject({ name: 'Ord' });
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push((await addPhoto({ projectId: p.id, file: fakeFile(fakeJpegBytes(900, i)), source: 'camera' })).id);
    await reorderPhotos(p.id, [ids[2]!, ids[0]!, ids[1]!]);
    expect((await listPhotos(p.id)).map((x) => x.id)).toEqual([ids[2], ids[0], ids[1]]);
    await expect(reorderPhotos(p.id, [ids[0]!])).rejects.toBeInstanceOf(ValidationError);
  });
});

describe('Deletion never loses shared originals', () => {
  it('soft delete -> restore -> purge, and a duplicate keeps the shared original alive', async () => {
    const p = await createProject({ name: 'Del' });
    const ph = await addPhoto({ projectId: p.id, file: fakeFile(fakeJpegBytes()), source: 'camera' });
    const dup = await duplicatePhoto(ph.id);
    expect(dup.originalBlobId).toBe(ph.originalBlobId);
    expect(await getDB().blobs.where('kind').equals('original').count()).toBe(1);

    await softDeletePhoto(ph.id);
    expect(await listPhotos(p.id)).toHaveLength(1);
    expect(await listDeletedPhotos(p.id)).toHaveLength(1);
    await restoreDeletedPhoto(ph.id);
    expect(await listPhotos(p.id)).toHaveLength(2);

    await softDeletePhoto(ph.id);
    await purgePhoto(ph.id);
    expect(await getDB().blobs.get(ph.originalBlobId)).toBeDefined(); // still used by duplicate
    await softDeletePhoto(dup.id);
    await purgePhoto(dup.id);
    expect(await getDB().blobs.get(ph.originalBlobId)).toBeUndefined();
  });

  it('cannot purge a photo that was not deleted first', async () => {
    const p = await createProject({ name: 'Guard' });
    const ph = await addPhoto({ projectId: p.id, file: fakeFile(fakeJpegBytes()), source: 'camera' });
    await expect(purgePhoto(ph.id)).rejects.toBeInstanceOf(ValidationError);
  });

  it('duplicated project shares originals; purging one project keeps the other intact', async () => {
    const p = await createProject({ name: 'Orig' });
    await addArea(p.id, 'Span 1');
    const ph = await addPhoto({ projectId: p.id, file: fakeFile(fakeJpegBytes()), source: 'camera' });
    await updatePhoto(ph.id, { description: 'Bearing' });
    const copy = await duplicateProject(p.id);
    await trashProject(p.id);
    expect((await listProjects()).map((x) => x.id)).toEqual([copy.id]);
    await purgeProject(p.id);
    const copyPhotos = await listPhotos(copy.id);
    expect(copyPhotos[0]!.description).toBe('Bearing');
    expect(await getDB().blobs.get(copyPhotos[0]!.originalBlobId)).toBeDefined();
  });
});
