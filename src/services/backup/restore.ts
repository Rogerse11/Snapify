import { getDB } from '../../db/db';
import type { FieldValues, InspectionArea, Photo, Project, StoredBlob, TemplateSnapshot } from '../../db/types';
import { nowIso, uuid } from '../../lib/ids';
import { sha256Hex } from '../../lib/hash';
import { errorInfo, log } from '../../lib/logger';
import { StorageFullError, ValidationError, isQuotaError } from '../../lib/errors';
import { setStorageFull } from '../../state/saveStatus';
import { emptyBackupState, emptyTemplate, trashProject } from '../projects';
import { finishOperation, startOperation } from '../operations';
import { assertSpaceFor } from '../storageHealth';
import { AnnotationFileSchema, TemplatesFileSchema, type ProjectEntry } from './manifest';
import type { ValidationResult } from './validate';

export type RestoreDecision = 'restore' | 'copy' | 'replace' | 'skip';

export interface RestorePreviewProject {
  id: string;
  name: string;
  projectNumber: string;
  inspectionDate: string;
  photoCountTotal: number;
  photosInPackage: number;
  originalBytes: number;
  annotations: number;
  /** Existing local project with the same id, or one previously restored from it. */
  existing: Pick<Project, 'id' | 'name' | 'status' | 'updatedAt' | 'changeSeq'> | null;
  existingNewerThanBackup: boolean;
  defaultDecision: RestoreDecision;
}

export interface RestorePreview {
  exportId: string;
  exportedAt: string;
  generator: string;
  projects: RestorePreviewProject[];
  warnings: string[];
}

function collectProject(parts: ValidationResult[], projectId: string): { meta: ProjectEntry; photos: ProjectEntry['photos'] } {
  let meta: ProjectEntry | undefined;
  const photos: ProjectEntry['photos'] = [];
  for (const part of parts) {
    const pe = part.manifest!.projects.find((p) => p.id === projectId);
    if (!pe) continue;
    meta ??= pe;
    photos.push(...pe.photos);
  }
  if (!meta) throw new ValidationError(`Project ${projectId} not in package`);
  photos.sort((a, b) => a.order - b.order);
  return { meta, photos };
}

/** Build a preview without writing anything. Parts must all be valid and from one export. */
export async function previewRestore(parts: ValidationResult[]): Promise<RestorePreview> {
  if (!parts.length || parts.some((p) => !p.ok || !p.manifest)) throw new ValidationError('Only valid packages can be restored.');
  const m0 = parts[0]!.manifest!;
  if (parts.some((p) => p.manifest!.exportId !== m0.exportId)) throw new ValidationError('Packages are from different exports.');
  if (new Set(parts.map((p) => p.manifest!.part.index)).size !== m0.part.count) {
    throw new ValidationError(`This backup has ${m0.part.count} parts; select all of them together.`);
  }
  const db = getDB();
  const allLocal = await db.projects.toArray();
  const projects: RestorePreviewProject[] = [];
  for (const pe of m0.projects) {
    const { meta, photos } = collectProject(parts, pe.id);
    // Prefer the project with the same UUID; otherwise the most recently updated
    // project that was itself restored from this backup's project.
    const existing =
      allLocal.find((l) => l.id === meta.id) ??
      allLocal
        .filter((l) => l.restoredFrom?.projectId === meta.id)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] ??
      null;
    const newer = !!existing && existing.id === meta.id && existing.changeSeq > meta.changeSeq;
    projects.push({
      id: meta.id,
      name: meta.name,
      projectNumber: meta.projectNumber,
      inspectionDate: meta.inspectionDate,
      photoCountTotal: meta.photoCountTotal,
      photosInPackage: photos.length,
      originalBytes: photos.reduce((s, p) => s + (p.files.original ? p.bytes : 0), 0),
      annotations: photos.filter((p) => p.files.annotations).length,
      existing: existing && {
        id: existing.id,
        name: existing.name,
        status: existing.status,
        updatedAt: existing.updatedAt,
        changeSeq: existing.changeSeq,
      },
      existingNewerThanBackup: newer,
      defaultDecision: existing ? 'skip' : 'restore',
    });
  }
  return {
    exportId: m0.exportId,
    exportedAt: m0.exportedAt,
    generator: `${m0.generator.app} ${m0.generator.version}`,
    projects,
    warnings: parts.flatMap((p) => p.warnings),
  };
}

export interface RestoreOutcome {
  projectId: string; // id in the backup
  newProjectId: string | null;
  decision: RestoreDecision;
  photosRestored: number;
  replacedProjectMovedToTrash: string | null;
}

/**
 * Restore projects from validated parts.
 *
 *  restore  - no local conflict; original UUIDs are kept.
 *  copy     - restore alongside the existing project with NEW UUIDs.
 *  replace  - restore with new UUIDs, then move the existing project to Trash.
 *             Nothing is deleted; the user can recover it from Trash.
 *  skip     - do nothing.
 *
 * Each photo is written in its own transaction (bounded memory). The project is
 * marked 'restoring' until every photo is in, so an interrupted restore is
 * detected at the next launch and is never shown as a normal project.
 */
export async function restoreFromParts(
  parts: ValidationResult[],
  decisions: Record<string, RestoreDecision>,
  onProgress?: (done: number, total: number) => void,
): Promise<RestoreOutcome[]> {
  const preview = await previewRestore(parts);
  const db = getDB();
  const m0 = parts[0]!.manifest!;
  const tplRaw = await parts[0]!.zip!.file(m0.templates)?.async('string');
  const templates = tplRaw ? TemplatesFileSchema.parse(JSON.parse(tplRaw)).projects : {};

  const outcomes: RestoreOutcome[] = [];
  const totalPhotos = preview.projects
    .filter((p) => (decisions[p.id] ?? p.defaultDecision) !== 'skip')
    .reduce((s, p) => s + p.photosInPackage, 0);
  await assertSpaceFor(
    preview.projects.filter((p) => (decisions[p.id] ?? p.defaultDecision) !== 'skip').reduce((s, p) => s + p.originalBytes, 0),
  );
  let done = 0;

  for (const pp of preview.projects) {
    const decision = decisions[pp.id] ?? pp.defaultDecision;
    if (decision === 'skip') {
      outcomes.push({ projectId: pp.id, newProjectId: null, decision, photosRestored: 0, replacedProjectMovedToTrash: null });
      continue;
    }
    if (decision === 'restore' && pp.existing) {
      throw new ValidationError(`"${pp.name}" already exists on this device. Choose copy, replace, or skip.`);
    }
    const keepIds = decision === 'restore';
    const { meta, photos } = collectProject(parts, pp.id);
    const op = await startOperation('restore', null, `${meta.name}: 0/${photos.length}`);
    const now = nowIso();
    const newProjectId = keepIds ? meta.id : uuid();
    const tplRec = templates[meta.id];
    const template: TemplateSnapshot = tplRec ? (tplRec as unknown as TemplateSnapshot) : emptyTemplate();
    const toMap = (arr: { fieldId: string; value: FieldValues[string] }[]): FieldValues =>
      Object.fromEntries(arr.map((c) => [c.fieldId, c.value]));

    try {
      const areaMap = new Map<string, string>();
      await db.transaction('rw', db.projects, db.areas, async () => {
        const project: Project = {
          id: newProjectId,
          name: decision === 'copy' ? `${meta.name} (restored ${now.slice(0, 10)})` : meta.name,
          projectNumber: meta.projectNumber,
          client: meta.client,
          inspector: meta.inspector,
          inspectionDate: meta.inspectionDate,
          structureId: meta.structureId,
          corridor: meta.corridor,
          taskOrder: meta.taskOrder,
          notes: meta.notes,
          status: 'restoring',
          template,
          customFields: toMap(meta.customFields),
          createdAt: meta.createdAt,
          updatedAt: now,
          lastOpenedAt: null,
          changeSeq: meta.changeSeq,
          backup: {
            ...emptyBackupState(),
            // The restored contents are identical to a backup file that exists.
            lastHandedOffAt: m0.exportedAt,
            changeSeqAtHandOff: meta.changeSeq,
          },
          trashedAt: null,
          restoredFrom: { projectId: meta.id, exportId: m0.exportId, restoredAt: now },
        };
        await db.projects.add(project);
        for (const a of meta.areas) {
          const id = keepIds && !(await db.areas.get(a.id)) ? a.id : uuid();
          areaMap.set(a.id, id);
          const area: InspectionArea = { id, projectId: newProjectId, name: a.name, order: a.order, createdAt: now, updatedAt: now };
          await db.areas.add(area);
        }
      });

      const blobBySha = new Map<string, string>();
      let restored = 0;
      for (const ph of photos) {
        const part = parts.find((p) => p.manifest!.projects.some((x) => x.id === meta.id && x.photos.some((y) => y.id === ph.id)))!;
        const zip = part.zip!;
        let originalBlobId: string | null = null;
        let newBlob: StoredBlob | null = null;
        if (ph.files.original) {
          const data = await zip.file(ph.files.original)!.async('uint8array');
          const sha = await sha256Hex(data);
          if (sha !== ph.sha256) throw new ValidationError(`Photo ${ph.id} failed its integrity check during restore.`);
          originalBlobId = blobBySha.get(sha) ?? null;
          if (!originalBlobId) {
            originalBlobId = uuid();
            blobBySha.set(sha, originalBlobId);
            newBlob = {
              id: originalBlobId,
              kind: 'original',
              mimeType: ph.mimeType,
              bytes: data.byteLength,
              sha256: sha,
              data: data.slice().buffer as ArrayBuffer,
              createdAt: now,
            };
          }
        }
        let thumb: StoredBlob | null = null;
        if (ph.files.thumbnail) {
          const t = await zip.file(ph.files.thumbnail)!.async('uint8array');
          thumb = { id: uuid(), kind: 'thumbnail', mimeType: 'image/jpeg', bytes: t.byteLength, sha256: null, data: t.slice().buffer as ArrayBuffer, createdAt: now };
        }
        const photoId = keepIds && !(await db.photos.get(ph.id)) ? ph.id : uuid();
        let annotationId: string | null = null;
        let annotationRecord = null;
        if (ph.files.annotations) {
          const a = AnnotationFileSchema.parse(JSON.parse(await zip.file(ph.files.annotations)!.async('string')));
          annotationId = uuid();
          annotationRecord = {
            id: annotationId,
            photoId,
            projectId: newProjectId,
            shapes: a.shapes as never,
            revision: a.revision,
            updatedAt: now,
          };
        }
        const photo: Photo = {
          id: photoId,
          projectId: newProjectId,
          areaId: ph.areaId ? (areaMap.get(ph.areaId) ?? null) : null,
          order: ph.order,
          description: ph.description,
          component: ph.component,
          locationDescription: ph.locationDescription,
          capturedAt: ph.capturedAt,
          importedAt: ph.importedAt,
          source: ph.source,
          originalBlobId: originalBlobId ?? uuid(), // dangling id -> integrity check flags it
          thumbnailBlobId: thumb?.id ?? null,
          fileName: ph.originalFileName,
          mimeType: ph.mimeType,
          bytes: ph.bytes,
          sha256: ph.sha256,
          width: ph.width,
          height: ph.height,
          gps: ph.gps,
          gpsStatus: ph.gpsStatus as Photo['gpsStatus'],
          customFields: toMap(ph.customFields),
          annotationId,
          integrity: originalBlobId ? 'ok' : 'missing_original',
          createdAt: now,
          updatedAt: now,
          deletedAt: null,
        };
        await db.transaction('rw', [db.blobs, db.photos, db.annotations], async () => {
          if (newBlob) await db.blobs.add(newBlob);
          if (thumb) await db.blobs.add(thumb);
          if (annotationRecord) await db.annotations.add(annotationRecord);
          await db.photos.add(photo);
        });
        restored++;
        onProgress?.(++done, totalPhotos);
        if (restored % 10 === 0) await db.operations.update(op.id, { detail: `${meta.name}: ${restored}/${photos.length}` });
      }

      await db.projects.update(newProjectId, { status: meta.status });
      let trashed: string | null = null;
      if (decision === 'replace' && pp.existing) {
        await trashProject(pp.existing.id);
        trashed = pp.existing.id;
      }
      await finishOperation(op.id, 'done');
      log('info', 'restore.project_done', { projectId: newProjectId, photos: restored, decision });
      outcomes.push({ projectId: meta.id, newProjectId, decision, photosRestored: restored, replacedProjectMovedToTrash: trashed });
    } catch (err) {
      await finishOperation(op.id, 'failed', errorInfo(err).errorName);
      log('error', 'restore.failed', { projectId: newProjectId, ...errorInfo(err) });
      if (isQuotaError(err)) {
        setStorageFull(true);
        throw new StorageFullError('Storage filled up during restore. The partial restore is kept and marked incomplete.');
      }
      throw err;
    }
  }
  return outcomes;
}

/** User-initiated: finish an interrupted restore by keeping what arrived. */
export async function keepPartialRestore(projectId: string) {
  await getDB().projects.update(projectId, { status: 'active', name: `${(await getDB().projects.get(projectId))?.name ?? 'Project'} (partial restore)` });
}
