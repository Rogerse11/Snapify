import { getDB } from '../db/db';
import type { Operation, Photo, Project } from '../db/types';
import { nowIso, uuid } from '../lib/ids';
import { sha256Hex } from '../lib/hash';
import { log } from '../lib/logger';
import { createProject, bumpProjectInTx } from './projects';
import { ensureThumbnail } from './photos';

export interface IntegrityReport {
  checkedAt: string;
  projects: number;
  photos: number;
  interruptedOperations: Operation[];
  photosMissingOriginal: string[];
  thumbnailsRepaired: number;
  thumbnailsMissing: number;
  orphanOriginalBlobIds: string[];
  orphanThumbnailsRemoved: number;
  photosWithMissingProject: string[];
  areaRefsCleared: number;
  annotationRefsCleared: number;
  orphanAnnotations: number;
  incompleteRestores: Project[];
  problems: number;
}

/**
 * Startup integrity check.
 *
 * What it changes (all non-destructive):
 *  - pending operations from a previous session -> 'interrupted'
 *  - photos whose original bytes are missing -> integrity 'missing_original' (record kept)
 *  - dangling area / annotation references -> cleared (the referenced data doesn't exist)
 *  - missing thumbnails -> regenerated from the original
 *  - thumbnails no photo references -> removed (derived data, regenerable)
 *
 * What it never does: delete an original image, a photo record, a project, an
 * annotation, or a backup record. Orphaned originals are REPORTED and can be
 * recovered into a "Recovered photos" project by the user.
 */
export async function runStartupIntegrityCheck(): Promise<IntegrityReport> {
  const db = getDB();
  const report: IntegrityReport = {
    checkedAt: nowIso(),
    projects: 0,
    photos: 0,
    interruptedOperations: [],
    photosMissingOriginal: [],
    thumbnailsRepaired: 0,
    thumbnailsMissing: 0,
    orphanOriginalBlobIds: [],
    orphanThumbnailsRemoved: 0,
    photosWithMissingProject: [],
    areaRefsCleared: 0,
    annotationRefsCleared: 0,
    orphanAnnotations: 0,
    incompleteRestores: [],
    problems: 0,
  };

  // 1. Interrupted operations
  const pending = await db.operations.where('status').equals('pending').toArray();
  for (const op of pending) {
    await db.operations.update(op.id, { status: 'interrupted', finishedAt: nowIso() });
    report.interruptedOperations.push({ ...op, status: 'interrupted' });
  }

  // 2. Reference checks. Keys only, so we never load image bytes here.
  const projects = await db.projects.toArray();
  const projectIds = new Set(projects.map((p) => p.id));
  report.projects = projects.length;
  report.incompleteRestores = projects.filter((p) => p.status === 'restoring');

  const blobKeys = new Set((await db.blobs.toCollection().primaryKeys()) as string[]);
  const areaIds = new Set((await db.areas.toCollection().primaryKeys()) as string[]);
  const annotationIds = new Set((await db.annotations.toCollection().primaryKeys()) as string[]);
  const photos = await db.photos.toArray();
  report.photos = photos.length;

  const referencedBlobs = new Set<string>();
  const photoIds = new Set<string>();
  for (const p of photos) {
    photoIds.add(p.id);
    referencedBlobs.add(p.originalBlobId);
    if (p.thumbnailBlobId) referencedBlobs.add(p.thumbnailBlobId);
    const patch: Partial<Photo> = {};
    if (!blobKeys.has(p.originalBlobId)) {
      if (p.integrity !== 'missing_original') patch.integrity = 'missing_original';
      report.photosMissingOriginal.push(p.id);
    }
    if (p.thumbnailBlobId && !blobKeys.has(p.thumbnailBlobId)) patch.thumbnailBlobId = null;
    if (p.areaId && !areaIds.has(p.areaId)) {
      patch.areaId = null;
      report.areaRefsCleared++;
    }
    if (p.annotationId && !annotationIds.has(p.annotationId)) {
      patch.annotationId = null;
      report.annotationRefsCleared++;
    }
    if (!projectIds.has(p.projectId)) report.photosWithMissingProject.push(p.id);
    if (Object.keys(patch).length) await db.photos.update(p.id, patch);
  }

  // 3. Orphans
  // Primary keys via the 'kind' index, so no image bytes are loaded.
  const thumbnailKeys = new Set((await db.blobs.where('kind').equals('thumbnail').primaryKeys()) as string[]);
  for (const key of blobKeys) {
    if (referencedBlobs.has(key)) continue;
    if (thumbnailKeys.has(key)) {
      await db.blobs.delete(key);
      report.orphanThumbnailsRemoved++;
    } else {
      report.orphanOriginalBlobIds.push(key);
    }
  }
  report.orphanAnnotations = (await db.annotations.toArray()).filter((a) => !photoIds.has(a.photoId)).length;

  // 4. Thumbnails (best effort; requires the browser thumbnailer)
  for (const p of photos) {
    if (!p.thumbnailBlobId || !blobKeys.has(p.thumbnailBlobId)) {
      if (!blobKeys.has(p.originalBlobId)) continue;
      try {
        if (await ensureThumbnail(p.id)) report.thumbnailsRepaired++;
        else report.thumbnailsMissing++;
      } catch {
        report.thumbnailsMissing++;
      }
    }
  }

  report.problems =
    report.interruptedOperations.length +
    report.photosMissingOriginal.length +
    report.orphanOriginalBlobIds.length +
    report.photosWithMissingProject.length +
    report.incompleteRestores.length;

  log(report.problems ? 'warn' : 'info', 'integrity.checked', {
    projects: report.projects,
    photos: report.photos,
    interrupted: report.interruptedOperations.length,
    missingOriginal: report.photosMissingOriginal.length,
    orphanOriginals: report.orphanOriginalBlobIds.length,
    thumbsRepaired: report.thumbnailsRepaired,
  });
  await db.settings.put({ key: 'lastIntegrityReport', value: report });
  return report;
}

/**
 * Turn orphaned originals and photos whose project vanished into photo records
 * in a "Recovered photos" project. Nothing is deleted.
 */
export async function recoverOrphans(report: IntegrityReport): Promise<{ projectId: string; recovered: number } | null> {
  if (!report.orphanOriginalBlobIds.length && !report.photosWithMissingProject.length) return null;
  const db = getDB();
  const project = await createProject({ name: `Recovered photos ${new Date().toLocaleDateString()}` });
  let recovered = 0;
  await db.transaction('rw', [db.photos, db.blobs, db.projects], async (tx) => {
    let order = 0;
    for (const blobId of report.orphanOriginalBlobIds) {
      const b = await db.blobs.get(blobId);
      if (!b) continue;
      const now = nowIso();
      await db.photos.add({
        id: uuid(),
        projectId: project.id,
        areaId: null,
        order: ++order,
        description: '',
        component: '',
        locationDescription: '',
        capturedAt: null,
        importedAt: b.createdAt,
        source: 'recovered',
        originalBlobId: b.id,
        thumbnailBlobId: null,
        fileName: `recovered-${b.id}`,
        mimeType: b.mimeType,
        bytes: b.bytes,
        sha256: b.sha256 ?? '',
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
      });
      recovered++;
    }
    for (const id of report.photosWithMissingProject) {
      await db.photos.update(id, { projectId: project.id, order: ++order, areaId: null });
      recovered++;
    }
    await bumpProjectInTx(tx, project.id, { photosAdded: recovered });
  });
  log('warn', 'integrity.recovered_orphans', { projectId: project.id, recovered });
  return { projectId: project.id, recovered };
}

/** Deep check: re-hash every original in a project. Slow; user-initiated only. */
export async function verifyProjectHashes(
  projectId: string,
  onProgress?: (done: number, total: number) => void,
): Promise<{ checked: number; mismatched: string[]; missing: string[] }> {
  const db = getDB();
  const photos = (await db.photos.where('projectId').equals(projectId).toArray()).filter((p) => !p.deletedAt);
  const mismatched: string[] = [];
  const missing: string[] = [];
  let i = 0;
  for (const p of photos) {
    const b = await db.blobs.get(p.originalBlobId);
    if (!b) {
      missing.push(p.id);
      await db.photos.update(p.id, { integrity: 'missing_original' });
    } else {
      const h = await sha256Hex(b.data);
      if (p.sha256 && h !== p.sha256) {
        mismatched.push(p.id);
        await db.photos.update(p.id, { integrity: 'hash_mismatch' });
      } else if (p.integrity !== 'ok') {
        await db.photos.update(p.id, { integrity: 'ok' });
      }
    }
    onProgress?.(++i, photos.length);
  }
  return { checked: photos.length, mismatched, missing };
}
