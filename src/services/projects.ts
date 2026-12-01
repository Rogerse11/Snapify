import type { Transaction } from 'dexie';
import { getDB } from '../db/db';
import type { BackupState, FieldValues, InspectionArea, Project, ProjectStatus, TemplateSnapshot } from '../db/types';
import { nowIso, uuid } from '../lib/ids';
import { log } from '../lib/logger';
import { ValidationError } from '../lib/errors';

export type ProjectInput = Partial<
  Pick<
    Project,
    | 'name'
    | 'projectNumber'
    | 'client'
    | 'inspector'
    | 'inspectionDate'
    | 'structureId'
    | 'corridor'
    | 'taskOrder'
    | 'notes'
    | 'customFields'
  >
> & { template?: TemplateSnapshot };

export type EditableProjectFields = Omit<ProjectInput, 'template'>;

export function emptyBackupState(): BackupState {
  return {
    lastGeneratedAt: null,
    lastHandedOffAt: null,
    lastVerifiedAt: null,
    changeSeqAtHandOff: 0,
    changeSeqAtVerified: 0,
    photosSinceHandOff: 0,
    firstUnbackedChangeAt: null,
    lastExportId: null,
  };
}

export function emptyTemplate(): TemplateSnapshot {
  return { templateId: null, templateName: 'None', version: 0, fields: [] };
}

/**
 * Record that a project changed. MUST be called inside the same transaction as
 * the change so the change counter can never disagree with the data.
 */
export async function bumpProjectInTx(
  tx: Transaction,
  projectId: string,
  opts: { photosAdded?: number } = {},
): Promise<void> {
  const table = tx.table<Project, string>('projects');
  const p = await table.get(projectId);
  if (!p) throw new ValidationError(`Project ${projectId} not found`);
  const now = nowIso();
  const backup = { ...p.backup };
  if (!backup.firstUnbackedChangeAt) backup.firstUnbackedChangeAt = now;
  backup.photosSinceHandOff += opts.photosAdded ?? 0;
  await table.update(projectId, { changeSeq: p.changeSeq + 1, updatedAt: now, backup });
}

export async function createProject(input: ProjectInput): Promise<Project> {
  const db = getDB();
  const now = nowIso();
  const name = (input.name ?? '').trim() || 'Untitled project';
  const project: Project = {
    id: uuid(),
    name,
    projectNumber: input.projectNumber ?? '',
    client: input.client ?? '',
    inspector: input.inspector ?? '',
    inspectionDate: input.inspectionDate ?? now.slice(0, 10),
    structureId: input.structureId ?? '',
    corridor: input.corridor ?? '',
    taskOrder: input.taskOrder ?? '',
    notes: input.notes ?? '',
    status: 'active',
    template: input.template ?? emptyTemplate(),
    customFields: input.customFields ?? {},
    createdAt: now,
    updatedAt: now,
    lastOpenedAt: now,
    changeSeq: 1,
    backup: { ...emptyBackupState(), firstUnbackedChangeAt: now },
    trashedAt: null,
  };
  await db.projects.add(project);
  log('info', 'project.created', { projectId: project.id });
  return project;
}

export async function getProject(id: string): Promise<Project | undefined> {
  return getDB().projects.get(id);
}

/** Update editable project fields. Atomic with the change counter. */
export async function updateProject(id: string, patch: EditableProjectFields): Promise<void> {
  const db = getDB();
  await db.transaction('rw', db.projects, async (tx) => {
    const p = await db.projects.get(id);
    if (!p) throw new ValidationError('Project not found');
    const clean: Partial<Project> = { ...patch };
    if (clean.name !== undefined && !clean.name.trim()) clean.name = 'Untitled project';
    await db.projects.update(id, clean);
    await bumpProjectInTx(tx, id);
  });
}

export async function setProjectCustomField(id: string, fieldId: string, value: FieldValues[string]) {
  const db = getDB();
  await db.transaction('rw', db.projects, async (tx) => {
    const p = await db.projects.get(id);
    if (!p) throw new ValidationError('Project not found');
    await db.projects.update(id, { customFields: { ...p.customFields, [fieldId]: value } });
    await bumpProjectInTx(tx, id);
  });
}

export async function listProjects(statuses: ProjectStatus[] = ['active']): Promise<Project[]> {
  const all = await getDB().projects.where('status').anyOf(statuses).toArray();
  return all.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function markProjectOpened(id: string): Promise<void> {
  const db = getDB();
  await db.projects.update(id, { lastOpenedAt: nowIso() });
  await db.settings.put({ key: 'lastProjectId', value: id });
}

export async function setProjectStatus(id: string, status: 'active' | 'archived'): Promise<void> {
  const db = getDB();
  await db.transaction('rw', db.projects, async (tx) => {
    await db.projects.update(id, { status, trashedAt: null });
    await bumpProjectInTx(tx, id);
  });
}

/** Move to trash. Nothing is deleted; the project can be restored from Settings > Trash. */
export async function trashProject(id: string): Promise<void> {
  await getDB().projects.update(id, { status: 'trashed', trashedAt: nowIso() });
  log('info', 'project.trashed', { projectId: id });
}

export async function restoreProjectFromTrash(id: string): Promise<void> {
  await getDB().projects.update(id, { status: 'active', trashedAt: null });
}

/**
 * Permanently delete a project and everything in it. Only ever called after an
 * explicit, typed user confirmation. Blobs shared with other projects (through
 * duplication) are kept.
 */
export async function purgeProject(id: string): Promise<{ photos: number; blobsDeleted: number }> {
  const db = getDB();
  return db.transaction('rw', [db.projects, db.photos, db.blobs, db.annotations, db.areas], async () => {
    const photos = await db.photos.where('projectId').equals(id).toArray();
    const blobIds = new Set<string>();
    photos.forEach((p) => {
      blobIds.add(p.originalBlobId);
      if (p.thumbnailBlobId) blobIds.add(p.thumbnailBlobId);
    });
    await db.photos.where('projectId').equals(id).delete();
    await db.annotations.where('projectId').equals(id).delete();
    await db.areas.where('projectId').equals(id).delete();
    await db.projects.delete(id);
    let blobsDeleted = 0;
    for (const blobId of blobIds) {
      const stillUsed =
        (await db.photos.where('originalBlobId').equals(blobId).count()) +
        (await db.photos.where('thumbnailBlobId').equals(blobId).count());
      if (stillUsed === 0) {
        await db.blobs.delete(blobId);
        blobsDeleted++;
      }
    }
    log('warn', 'project.purged', { projectId: id, photos: photos.length, blobsDeleted });
    return { photos: photos.length, blobsDeleted };
  });
}

/**
 * Duplicate a project. Photo records are copied but original image bytes are
 * shared (no second copy of each image), annotations are deep-copied.
 */
export async function duplicateProject(id: string): Promise<Project> {
  const db = getDB();
  return db.transaction('rw', [db.projects, db.photos, db.annotations, db.areas], async () => {
    const src = await db.projects.get(id);
    if (!src) throw new ValidationError('Project not found');
    const now = nowIso();
    const copy: Project = {
      ...structuredClone(src),
      id: uuid(),
      name: `${src.name} (copy)`,
      status: 'active',
      createdAt: now,
      updatedAt: now,
      lastOpenedAt: null,
      changeSeq: 1,
      backup: { ...emptyBackupState(), firstUnbackedChangeAt: now },
      trashedAt: null,
    };
    await db.projects.add(copy);
    const areaMap = new Map<string, string>();
    for (const a of await db.areas.where('projectId').equals(id).toArray()) {
      const na: InspectionArea = { ...a, id: uuid(), projectId: copy.id, createdAt: now, updatedAt: now };
      areaMap.set(a.id, na.id);
      await db.areas.add(na);
    }
    const photos = await db.photos.where('projectId').equals(id).toArray();
    for (const p of photos.filter((x) => !x.deletedAt)) {
      const newPhotoId = uuid();
      let annotationId: string | null = null;
      if (p.annotationId) {
        const ann = await db.annotations.get(p.annotationId);
        if (ann) {
          annotationId = uuid();
          await db.annotations.add({ ...structuredClone(ann), id: annotationId, photoId: newPhotoId, projectId: copy.id });
        }
      }
      await db.photos.add({
        ...structuredClone(p),
        id: newPhotoId,
        projectId: copy.id,
        areaId: p.areaId ? (areaMap.get(p.areaId) ?? null) : null,
        annotationId,
        createdAt: now,
        updatedAt: now,
      });
    }
    log('info', 'project.duplicated', { from: id, to: copy.id, photos: photos.length });
    return copy;
  });
}

// ---------- Inspection areas ----------

export async function listAreas(projectId: string): Promise<InspectionArea[]> {
  return getDB().areas.where('[projectId+order]').between([projectId, -Infinity], [projectId, Infinity]).toArray();
}

export async function addArea(projectId: string, name: string): Promise<InspectionArea> {
  const db = getDB();
  return db.transaction('rw', db.areas, db.projects, async (tx) => {
    const existing = await db.areas.where('projectId').equals(projectId).toArray();
    const now = nowIso();
    const area: InspectionArea = {
      id: uuid(),
      projectId,
      name: name.trim() || 'Area',
      order: existing.reduce((m, a) => Math.max(m, a.order), 0) + 1,
      createdAt: now,
      updatedAt: now,
    };
    await db.areas.add(area);
    await bumpProjectInTx(tx, projectId);
    return area;
  });
}

export async function renameArea(areaId: string, name: string): Promise<void> {
  const db = getDB();
  await db.transaction('rw', db.areas, db.projects, async (tx) => {
    const a = await db.areas.get(areaId);
    if (!a) throw new ValidationError('Area not found');
    await db.areas.update(areaId, { name: name.trim() || 'Area', updatedAt: nowIso() });
    await bumpProjectInTx(tx, a.projectId);
  });
}

/** Removing an area never removes photos; they become unassigned. */
export async function removeArea(areaId: string): Promise<void> {
  const db = getDB();
  await db.transaction('rw', db.areas, db.photos, db.projects, async (tx) => {
    const a = await db.areas.get(areaId);
    if (!a) return;
    await db.photos.where('areaId').equals(areaId).modify({ areaId: null });
    await db.areas.delete(areaId);
    await bumpProjectInTx(tx, a.projectId);
  });
}

// ---------- Statistics ----------

export interface ProjectStats {
  photoCount: number;
  deletedCount: number;
  originalBytes: number;
  changedSinceHandOff: boolean;
  changedSinceVerified: boolean;
}

export async function getProjectStats(project: Project): Promise<ProjectStats> {
  const photos = await getDB().photos.where('projectId').equals(project.id).toArray();
  const live = photos.filter((p) => !p.deletedAt);
  return {
    photoCount: live.length,
    deletedCount: photos.length - live.length,
    originalBytes: live.reduce((s, p) => s + p.bytes, 0),
    changedSinceHandOff: project.changeSeq > project.backup.changeSeqAtHandOff,
    changedSinceVerified: project.changeSeq > project.backup.changeSeqAtVerified,
  };
}

export async function getLastProjectId(): Promise<string | null> {
  const s = await getDB().settings.get('lastProjectId');
  return typeof s?.value === 'string' ? s.value : null;
}
