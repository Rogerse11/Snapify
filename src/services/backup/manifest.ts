import { z } from 'zod';

/**
 * .photolog manifest, schema version 1.0.0.
 * Human-readable spec: docs/PHOTOLOG_FORMAT.md
 * JSON Schema:        docs/schema/photolog-manifest.schema.json
 * Keep all three in sync. Bump MINOR for additive fields, MAJOR for breaking changes.
 */
export const FORMAT_ID = 'photolog';
export const SCHEMA_VERSION = '1.0.0';
export const SUPPORTED_MAJOR = 1;

const isoDate = z.string().refine((s) => !Number.isNaN(Date.parse(s)), 'ISO 8601 timestamp expected');
const relPath = z
  .string()
  .min(1)
  .refine((p) => !p.startsWith('/') && !p.includes('\\') && !p.split('/').includes('..') && !/^[a-zA-Z]:/.test(p), {
    message: 'File paths must be relative, forward-slash, and must not contain ".."',
  });
const sha = z.string().regex(/^[0-9a-f]{64}$/, 'lowercase hex SHA-256 expected');

export const FileEntrySchema = z.object({
  path: relPath,
  sha256: sha,
  bytes: z.number().int().nonnegative(),
  mimeType: z.string(),
  role: z.enum(['original', 'rendered', 'thumbnail', 'annotation', 'templates']),
});
export type FileEntry = z.infer<typeof FileEntrySchema>;

export const GpsSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  altitude: z.number().nullable(),
  accuracy: z.number().nonnegative(),
  altitudeAccuracy: z.number().nullable(),
  timestamp: isoDate,
  source: z.literal('device'),
});

const FieldValueSchema = z.union([z.string(), z.number(), z.boolean(), z.array(z.string()), z.null()]);

export const CustomFieldValueSchema = z.object({
  fieldId: z.string(),
  key: z.string(),
  label: z.string(),
  type: z.string(),
  value: FieldValueSchema,
});

export const PhotoEntrySchema = z.object({
  id: z.string().uuid(),
  areaId: z.string().uuid().nullable(),
  order: z.number().int(),
  description: z.string(),
  component: z.string(),
  locationDescription: z.string(),
  capturedAt: isoDate.nullable(),
  importedAt: isoDate,
  source: z.enum(['camera', 'library', 'restore', 'recovered']),
  originalFileName: z.string(),
  mimeType: z.string(),
  bytes: z.number().int().nonnegative(),
  sha256: sha,
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  gps: GpsSchema.nullable(),
  gpsStatus: z.string(),
  customFields: z.array(CustomFieldValueSchema),
  annotationRevision: z.number().int().nullable(),
  files: z.object({
    /** null only when the original was already missing on the exporting device (see warnings) */
    original: relPath.nullable(),
    rendered: relPath.nullable(),
    thumbnail: relPath.nullable(),
    annotations: relPath.nullable(),
  }),
});
export type PhotoEntry = z.infer<typeof PhotoEntrySchema>;

export const AreaEntrySchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  order: z.number().int(),
});

export const ProjectEntrySchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  projectNumber: z.string(),
  client: z.string(),
  inspector: z.string(),
  inspectionDate: z.string(),
  structureId: z.string(),
  corridor: z.string(),
  taskOrder: z.string(),
  notes: z.string(),
  status: z.enum(['active', 'archived']),
  createdAt: isoDate,
  updatedAt: isoDate,
  changeSeq: z.number().int(),
  customFields: z.array(CustomFieldValueSchema),
  areas: z.array(AreaEntrySchema),
  /** Total live photos in the project across ALL parts of this export. */
  photoCountTotal: z.number().int().nonnegative(),
  /** Photos contained in THIS part, in display order. */
  photos: z.array(PhotoEntrySchema),
});
export type ProjectEntry = z.infer<typeof ProjectEntrySchema>;

export const ManifestSchema = z.object({
  format: z.literal(FORMAT_ID),
  schemaVersion: z.string().regex(/^\d+\.\d+\.\d+$/),
  exportId: z.string().uuid(),
  exportedAt: isoDate,
  generator: z.object({ app: z.string(), version: z.string() }),
  part: z.object({ index: z.number().int().min(1), count: z.number().int().min(1) }),
  projects: z.array(ProjectEntrySchema).min(1),
  templates: relPath,
  files: z.array(FileEntrySchema),
  warnings: z.array(z.string()),
});
export type Manifest = z.infer<typeof ManifestSchema>;

export const AnnotationFileSchema = z.object({
  photoId: z.string().uuid(),
  revision: z.number().int(),
  coordinateSpace: z.literal('normalized-oriented'),
  shapes: z.array(z.record(z.unknown())),
});

export const TemplatesFileSchema = z.object({
  projects: z.record(
    z.object({
      templateId: z.string().nullable(),
      templateName: z.string(),
      version: z.number().int(),
      fields: z.array(z.record(z.unknown())),
    }),
  ),
});
