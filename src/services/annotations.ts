import { getDB } from '../db/db';
import type { Annotation, AnnotationShape } from '../db/types';
import { nowIso, uuid } from '../lib/ids';
import { ValidationError } from '../lib/errors';
import { bumpProjectInTx } from './projects';

/**
 * Annotations are vector data stored separately from the photo. The original
 * image bytes are never modified. Every completed operation (shape added,
 * undo, redo, clear) saves the full shape list in one transaction.
 */
export async function getAnnotation(photoId: string): Promise<Annotation | undefined> {
  return getDB().annotations.where('photoId').equals(photoId).first();
}

export async function saveAnnotationShapes(photoId: string, shapes: AnnotationShape[]): Promise<Annotation> {
  const db = getDB();
  return db.transaction('rw', [db.annotations, db.photos, db.projects], async (tx) => {
    const photo = await db.photos.get(photoId);
    if (!photo) throw new ValidationError('Photo not found');
    const existing = photo.annotationId ? await db.annotations.get(photo.annotationId) : undefined;
    const ann: Annotation = existing
      ? { ...existing, shapes, revision: existing.revision + 1, updatedAt: nowIso() }
      : { id: uuid(), photoId, projectId: photo.projectId, shapes, revision: 1, updatedAt: nowIso() };
    await db.annotations.put(ann);
    if (photo.annotationId !== ann.id) await db.photos.update(photoId, { annotationId: ann.id, updatedAt: nowIso() });
    await bumpProjectInTx(tx, photo.projectId);
    return ann;
  });
}
