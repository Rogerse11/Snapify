import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Dexie from 'dexie';
import { applySchemaV1, CURRENT_DB_VERSION, FieldLogDB, getDB, setDBForTesting } from '../src/db/db';
import { createProject, getProject } from '../src/services/projects';
import { addPhoto, listPhotos } from '../src/services/photos';
import { startOperation } from '../src/services/operations';
import { recoverOrphans, runStartupIntegrityCheck, verifyProjectHashes } from '../src/services/recovery';
import { dueReminder } from '../src/services/reminders';
import { DEFAULT_SETTINGS } from '../src/services/settings';
import { fakeFile, fakeJpegBytes, freshDB, installFakeImaging, restart, uninstallImaging } from './helpers';

let dbName = '';
beforeEach(() => {
  dbName = freshDB().name;
  installFakeImaging();
});
afterEach(() => uninstallImaging());

describe('Interrupted operations & crash recovery', () => {
  it('marks operations left pending by a killed session as interrupted', async () => {
    await startOperation('import_photo', null, '3/10');
    await restart(dbName);
    const r = await runStartupIntegrityCheck();
    expect(r.interruptedOperations).toHaveLength(1);
    expect((await getDB().operations.toArray())[0]!.status).toBe('interrupted');
  });

  it('flags a photo whose original is missing but keeps the record', async () => {
    const p = await createProject({ name: 'M' });
    const ph = await addPhoto({ projectId: p.id, file: fakeFile(fakeJpegBytes()), source: 'camera' });
    await getDB().blobs.delete(ph.originalBlobId); // simulate storage damage
    const r = await runStartupIntegrityCheck();
    expect(r.photosMissingOriginal).toEqual([ph.id]);
    const again = (await listPhotos(p.id))[0]!;
    expect(again.integrity).toBe('missing_original');
    expect(again.description).toBe('');
  });

  it('never deletes orphaned originals; recovers them into a project on request', async () => {
    const db = getDB();
    await db.blobs.add({
      id: 'orphan-1',
      kind: 'original',
      mimeType: 'image/jpeg',
      bytes: 10,
      sha256: null,
      data: fakeJpegBytes(10).buffer as ArrayBuffer,
      createdAt: new Date().toISOString(),
    });
    await db.blobs.add({
      id: 'orphan-thumb',
      kind: 'thumbnail',
      mimeType: 'image/jpeg',
      bytes: 10,
      sha256: null,
      data: fakeJpegBytes(10).buffer as ArrayBuffer,
      createdAt: new Date().toISOString(),
    });
    const r = await runStartupIntegrityCheck();
    expect(r.orphanOriginalBlobIds).toEqual(['orphan-1']);
    expect(r.orphanThumbnailsRemoved).toBe(1);
    expect(await db.blobs.get('orphan-1')).toBeDefined();
    const rec = await recoverOrphans(r);
    expect(rec!.recovered).toBe(1);
    expect((await listPhotos(rec!.projectId))[0]!.originalBlobId).toBe('orphan-1');
  });

  it('repairs a missing thumbnail from the original', async () => {
    const p = await createProject({ name: 'T' });
    const ph = await addPhoto({ projectId: p.id, file: fakeFile(fakeJpegBytes()), source: 'camera' });
    await getDB().blobs.delete(ph.thumbnailBlobId!);
    const r = await runStartupIntegrityCheck();
    expect(r.thumbnailsRepaired).toBe(1);
  });

  it('reports a restore that was interrupted', async () => {
    const p = await createProject({ name: 'R' });
    await getDB().projects.update(p.id, { status: 'restoring' });
    const r = await runStartupIntegrityCheck();
    expect(r.incompleteRestores.map((x) => x.id)).toEqual([p.id]);
    expect(await getProject(p.id)).toBeDefined();
  });

  it('deep hash check detects silent corruption', async () => {
    const p = await createProject({ name: 'H' });
    const ph = await addPhoto({ projectId: p.id, file: fakeFile(fakeJpegBytes()), source: 'camera' });
    const blob = (await getDB().blobs.get(ph.originalBlobId))!;
    const bytes = new Uint8Array(blob.data);
    bytes[20] = bytes[20]! ^ 0xff;
    await getDB().blobs.put({ ...blob, data: bytes.buffer as ArrayBuffer });
    const res = await verifyProjectHashes(p.id);
    expect(res.mismatched).toEqual([ph.id]);
  });
});

describe('Database migrations', () => {
  it('upgrades a v1 database in place without losing records', async () => {
    const name = `migrate-${Math.random()}`;
    const v1 = new Dexie(name);
    applySchemaV1(v1);
    await v1.open();
    await v1.table('projects').add({ id: 'p1', name: 'Legacy', status: 'active', updatedAt: '2026-01-01T00:00:00Z', lastBackupAt: '2026-01-02T00:00:00Z' });
    await v1.table('photos').add({ id: 'ph1', projectId: 'p1', order: 1, originalBlobId: 'b1', description: 'old note' });
    await v1.table('blobs').add({ id: 'b1', kind: 'original', data: new ArrayBuffer(4) });
    v1.close();

    const db = new FieldLogDB(name);
    await db.open();
    setDBForTesting(db);
    expect(db.verno).toBe(CURRENT_DB_VERSION);
    const p = (await db.projects.get('p1'))!;
    expect(p.backup.lastHandedOffAt).toBe('2026-01-02T00:00:00Z');
    expect(p.changeSeq).toBe(1);
    expect((p as unknown as Record<string, unknown>).lastBackupAt).toBeUndefined();
    const ph = (await db.photos.get('ph1'))!;
    expect(ph.integrity).toBe('ok');
    expect(ph.description).toBe('old note');
    expect(await db.blobs.get('b1')).toBeDefined();
    expect(await db.backups.count()).toBe(0);
  });
});

describe('Backup reminders', () => {
  it('fires on photo count and on elapsed time, respects snooze and off settings', async () => {
    const p = (await createProject({ name: 'Rem' }))!;
    const now = new Date();
    const withPhotos = { ...p, backup: { ...p.backup, photosSinceHandOff: 20 } };
    expect(dueReminder(withPhotos, DEFAULT_SETTINGS, now, null)?.reason).toBe('photos');
    expect(dueReminder(withPhotos, { reminderPhotoThreshold: 50, reminderMinutesThreshold: 0 }, now, null)).toBeNull();

    const old = new Date(now.getTime() - 31 * 60000).toISOString();
    const stale = { ...p, backup: { ...p.backup, firstUnbackedChangeAt: old } };
    expect(dueReminder(stale, DEFAULT_SETTINGS, now, null)?.reason).toBe('time');
    expect(dueReminder(stale, { ...DEFAULT_SETTINGS, reminderMinutesThreshold: 60 }, now, null)).toBeNull();
    const snooze = new Date(now.getTime() + 60000).toISOString();
    expect(dueReminder(stale, DEFAULT_SETTINGS, now, snooze)).toBeNull();

    const backedUp = { ...stale, changeSeq: 5, backup: { ...stale.backup, changeSeqAtHandOff: 5, lastHandedOffAt: now.toISOString() } };
    expect(dueReminder(backedUp, DEFAULT_SETTINGS, now, null)).toBeNull();
  });
});
