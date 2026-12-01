import JSZip from 'jszip';
import { getDB } from '../../db/db';
import type { Annotation, AnnotationShape, BackupRecord, FieldValues, Photo, Project, TemplateSnapshot } from '../../db/types';
import { APP_CONFIG } from '../../config/app';
import { nowIso, uuid } from '../../lib/ids';
import { sha256Hex } from '../../lib/hash';
import { errorInfo, log } from '../../lib/logger';
import { ValidationError } from '../../lib/errors';
import { extensionFor } from '../photos';
import { finishOperation, startOperation } from '../operations';
import { FORMAT_ID, SCHEMA_VERSION, type FileEntry, type Manifest, type PhotoEntry, type ProjectEntry } from './manifest';

/** Renders an annotated / Windows-compatible JPEG. Installed by browser code (canvas). */
export type Renderer = (
  original: ArrayBuffer,
  mimeType: string,
  shapes: AnnotationShape[],
) => Promise<ArrayBuffer | null>;

let renderer: Renderer | null = null;
export function setRenderer(r: Renderer | null) {
  renderer = r;
}

export interface ExportOptions {
  projectIds: string[];
  /** Split into multiple packages when the original image bytes exceed this. */
  maxPartBytes?: number;
  /** 'blob' in the browser, 'uint8array' in tests/Node. */
  output?: 'blob' | 'uint8array';
  onProgress?: (stage: string, done: number, total: number) => void;
}

export interface ExportPart {
  fileName: string;
  partIndex: number;
  partCount: number;
  data: Blob | Uint8Array;
  bytes: number;
  photoCount: number;
  backupRecordId: string;
}

export interface ExportResult {
  exportId: string;
  parts: ExportPart[];
  warnings: string[];
}

export const DEFAULT_MAX_PART_BYTES = 400 * 1024 * 1024;

function customFieldArray(values: FieldValues, template: TemplateSnapshot) {
  const defs = new Map(template.fields.map((f) => [f.id, f]));
  return Object.entries(values).map(([fieldId, value]) => {
    const d = defs.get(fieldId);
    return { fieldId, key: d?.key ?? fieldId, label: d?.label ?? fieldId, type: d?.type ?? 'unknown', value: value ?? null };
  });
}

function safeFilePart(s: string): string {
  return (
    s
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'project'
  );
}

export function backupFileName(projects: Project[], exportedAt: string, part: number, count: number): string {
  const base = projects.length === 1 ? safeFilePart(projects[0]!.name) : `all-projects-${projects.length}`;
  const stamp = exportedAt.slice(0, 16).replace(/[:T]/g, '-');
  const suffix = count > 1 ? `-part${part}of${count}` : '';
  return `${base}-${stamp}${suffix}${APP_CONFIG.packageExtension}`;
}

/**
 * Build one or more .photolog packages. Generating a package does NOT mean it
 * is backed up: the caller must hand it to download/share/save and should ask
 * the user to verify it (see verify.ts).
 *
 * Memory: each part's originals are held in memory while zipping (STORE, no
 * compression - JPEG/HEIC don't compress). Parts bound peak memory on phones.
 */
export async function exportProjects(opts: ExportOptions): Promise<ExportResult> {
  const db = getDB();
  const output = opts.output ?? 'blob';
  const maxPart = opts.maxPartBytes ?? DEFAULT_MAX_PART_BYTES;
  const op = await startOperation('export', opts.projectIds.length === 1 ? opts.projectIds[0]! : null, `${opts.projectIds.length} project(s)`);

  try {
    const projects: Project[] = [];
    for (const id of opts.projectIds) {
      const p = await db.projects.get(id);
      if (!p) throw new ValidationError(`Project ${id} not found`);
      projects.push(p);
    }
    const exportId = uuid();
    const exportedAt = nowIso();
    const warnings: string[] = [];

    // Gather photo metadata (no bytes yet) and plan parts by original size.
    type Item = { project: Project; photo: Photo };
    const items: Item[] = [];
    const photosByProject = new Map<string, Photo[]>();
    for (const p of projects) {
      const photos = (
        await db.photos.where('[projectId+order]').between([p.id, -Infinity], [p.id, Infinity]).toArray()
      ).filter((x) => !x.deletedAt);
      photosByProject.set(p.id, photos);
      for (const photo of photos) items.push({ project: p, photo });
    }
    const missing = items.filter((i) => i.photo.integrity === 'missing_original');
    if (missing.length) {
      warnings.push(`${missing.length} photo record(s) have no original image on this device and are exported as metadata only.`);
    }

    const plan: Item[][] = [[]];
    let current = 0;
    for (const it of items) {
      if (current > 0 && current + it.photo.bytes > maxPart) {
        plan.push([]);
        current = 0;
      }
      plan[plan.length - 1]!.push(it);
      current += it.photo.bytes;
    }
    const partCount = plan.length;

    const templatesJson = JSON.stringify(
      { projects: Object.fromEntries(projects.map((p) => [p.id, p.template])) },
      null,
      2,
    );
    const templatesBytes = new TextEncoder().encode(templatesJson);
    const templatesSha = await sha256Hex(templatesBytes);

    const areasByProject = new Map(
      await Promise.all(projects.map(async (p) => [p.id, await db.areas.where('projectId').equals(p.id).toArray()] as const)),
    );

    const parts: ExportPart[] = [];
    let done = 0;
    for (let pi = 0; pi < partCount; pi++) {
      const zip = new JSZip();
      const files: FileEntry[] = [];
      const partWarnings = pi === 0 ? [...warnings] : [];
      const entriesByProject = new Map<string, PhotoEntry[]>();

      const add = async (path: string, data: Uint8Array | ArrayBuffer, mimeType: string, role: FileEntry['role'], knownSha?: string) => {
        const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
        const sha256 = knownSha ?? (await sha256Hex(u8));
        zip.file(path, u8, { binary: true, compression: 'STORE', createFolders: false });
        files.push({ path, sha256, bytes: u8.byteLength, mimeType, role });
        return sha256;
      };

      await add('templates/fields.json', templatesBytes, 'application/json', 'templates', templatesSha);

      for (const { project, photo } of plan[pi]!) {
        const original = await db.blobs.get(photo.originalBlobId);
        const ext = extensionFor(photo.mimeType);
        const originalPath = `photos/${photo.id}-original.${ext}`;
        let renderedPath: string | null = null;
        let thumbPath: string | null = null;
        let annPath: string | null = null;
        let annotation: Annotation | undefined;
        if (photo.annotationId) annotation = await db.annotations.get(photo.annotationId);

        if (original) {
          // Verify bytes against the hash recorded at capture before exporting.
          const actual = await sha256Hex(original.data);
          if (photo.sha256 && actual !== photo.sha256) {
            partWarnings.push(`Photo ${photo.id}: stored bytes do not match the hash recorded at capture.`);
          }
          await add(originalPath, original.data, photo.mimeType, 'original', actual);

          const needsRender = (annotation?.shapes.length ?? 0) > 0 || photo.mimeType !== 'image/jpeg';
          if (needsRender) {
            if (renderer) {
              try {
                const rendered = await renderer(original.data, photo.mimeType, annotation?.shapes ?? []);
                if (rendered) {
                  renderedPath = `photos/${photo.id}-rendered.jpg`;
                  await add(renderedPath, rendered, 'image/jpeg', 'rendered');
                } else {
                  partWarnings.push(`Photo ${photo.id}: rendered JPEG could not be produced on this browser.`);
                }
              } catch (err) {
                partWarnings.push(`Photo ${photo.id}: rendering failed (${errorInfo(err).errorName}).`);
              }
            } else {
              partWarnings.push(`Photo ${photo.id}: no renderer available; rendered JPEG omitted.`);
            }
          }
        }
        if (photo.thumbnailBlobId) {
          const t = await db.blobs.get(photo.thumbnailBlobId);
          if (t) {
            thumbPath = `thumbnails/${photo.id}.jpg`;
            await add(thumbPath, t.data, t.mimeType, 'thumbnail');
          }
        }
        if (annotation) {
          annPath = `annotations/${photo.id}.json`;
          const annJson = JSON.stringify(
            { photoId: photo.id, revision: annotation.revision, coordinateSpace: 'normalized-oriented', shapes: annotation.shapes },
            null,
            2,
          );
          await add(annPath, new TextEncoder().encode(annJson), 'application/json', 'annotation');
        }

        const entry: PhotoEntry = {
          id: photo.id,
          areaId: photo.areaId,
          order: photo.order,
          description: photo.description,
          component: photo.component,
          locationDescription: photo.locationDescription,
          capturedAt: photo.capturedAt,
          importedAt: photo.importedAt,
          source: photo.source,
          originalFileName: photo.fileName,
          mimeType: photo.mimeType,
          bytes: photo.bytes,
          sha256: photo.sha256,
          width: photo.width,
          height: photo.height,
          gps: photo.gps,
          gpsStatus: photo.gpsStatus,
          customFields: customFieldArray(photo.customFields, project.template),
          annotationRevision: annotation?.revision ?? null,
          files: { original: original ? originalPath : null, rendered: renderedPath, thumbnail: thumbPath, annotations: annPath },
        };
        const list = entriesByProject.get(project.id) ?? [];
        list.push(entry);
        entriesByProject.set(project.id, list);
        opts.onProgress?.('photos', ++done, items.length);
      }

      const projectEntries: ProjectEntry[] = projects.map((p) => ({
        id: p.id,
        name: p.name,
        projectNumber: p.projectNumber,
        client: p.client,
        inspector: p.inspector,
        inspectionDate: p.inspectionDate,
        structureId: p.structureId,
        corridor: p.corridor,
        taskOrder: p.taskOrder,
        notes: p.notes,
        status: p.status === 'archived' ? 'archived' : 'active',
        createdAt: p.createdAt,
        updatedAt: p.updatedAt,
        changeSeq: p.changeSeq,
        customFields: customFieldArray(p.customFields, p.template),
        areas: (areasByProject.get(p.id) ?? []).map((a) => ({ id: a.id, name: a.name, order: a.order })),
        photoCountTotal: photosByProject.get(p.id)?.length ?? 0,
        photos: entriesByProject.get(p.id) ?? [],
      }));

      const manifest: Manifest = {
        format: FORMAT_ID,
        schemaVersion: SCHEMA_VERSION,
        exportId,
        exportedAt,
        generator: { app: APP_CONFIG.name, version: APP_CONFIG.version },
        part: { index: pi + 1, count: partCount },
        projects: projectEntries,
        templates: 'templates/fields.json',
        files,
        warnings: partWarnings,
      };
      zip.file('manifest.json', JSON.stringify(manifest, null, 2), { compression: 'DEFLATE' });

      opts.onProgress?.('zip', pi + 1, partCount);
      const data =
        output === 'blob'
          ? await zip.generateAsync({ type: 'blob', mimeType: 'application/zip', streamFiles: true })
          : await zip.generateAsync({ type: 'uint8array', streamFiles: true });
      const bytes = data instanceof Uint8Array ? data.byteLength : data.size;

      const fileName = backupFileName(projects, exportedAt, pi + 1, partCount);
      const record: BackupRecord = {
        id: uuid(),
        exportId,
        projectIds: projects.map((p) => p.id),
        fileName,
        bytes,
        photoCount: plan[pi]!.length,
        partIndex: pi + 1,
        partCount,
        method: 'none',
        status: 'generated',
        createdAt: exportedAt,
        handedOffAt: null,
        verifiedAt: null,
        changeSeqs: Object.fromEntries(projects.map((p) => [p.id, p.changeSeq])),
        note: '',
      };
      await db.backups.add(record);
      parts.push({ fileName, partIndex: pi + 1, partCount, data, bytes, photoCount: plan[pi]!.length, backupRecordId: record.id });
      warnings.push(...partWarnings.filter((w) => !warnings.includes(w)));
    }

    await db.transaction('rw', db.projects, async () => {
      for (const p of projects) {
        const cur = await db.projects.get(p.id);
        if (cur) await db.projects.update(p.id, { backup: { ...cur.backup, lastGeneratedAt: exportedAt, lastExportId: exportId } });
      }
    });
    await finishOperation(op.id, 'done');
    log('info', 'backup.generated', { exportId, parts: partCount, photos: items.length });
    return { exportId, parts, warnings };
  } catch (err) {
    await finishOperation(op.id, 'failed', errorInfo(err).errorName);
    log('error', 'backup.generate_failed', errorInfo(err));
    throw err;
  }
}
