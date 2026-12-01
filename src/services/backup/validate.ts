import JSZip from 'jszip';
import { sha256Hex } from '../../lib/hash';
import {
  AnnotationFileSchema,
  FORMAT_ID,
  ManifestSchema,
  SUPPORTED_MAJOR,
  TemplatesFileSchema,
  type Manifest,
} from './manifest';

export interface ValidationResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  manifest: Manifest | null;
  zip: JSZip | null;
  sourceName: string;
  /** Bytes hashed and confirmed */
  verifiedFiles: number;
}

export type PackageInput = ArrayBuffer | Uint8Array | Blob;

/**
 * Full validation of a .photolog package: structure, schema, every referenced
 * file present, every file's size and SHA-256 matching the manifest.
 * Used for restore, for "Validate backup", and for backup verification.
 */
export async function validatePackage(
  input: PackageInput,
  sourceName = 'package',
  onProgress?: (done: number, total: number) => void,
): Promise<ValidationResult> {
  const result: ValidationResult = { ok: false, errors: [], warnings: [], manifest: null, zip: null, sourceName, verifiedFiles: 0 };
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(input as ArrayBuffer);
  } catch {
    result.errors.push('The file is not a readable ZIP archive. It may be incomplete or corrupted.');
    return result;
  }
  result.zip = zip;

  const manifestFile = zip.file('manifest.json');
  if (!manifestFile) {
    result.errors.push('manifest.json is missing.');
    return result;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(await manifestFile.async('string'));
  } catch {
    result.errors.push('manifest.json is not valid JSON.');
    return result;
  }
  const fmt = (raw as { format?: unknown })?.format;
  if (fmt !== FORMAT_ID) {
    result.errors.push(`Unrecognised format "${String(fmt)}". Expected "${FORMAT_ID}".`);
    return result;
  }
  const ver = String((raw as { schemaVersion?: unknown }).schemaVersion ?? '');
  const major = Number(ver.split('.')[0]);
  if (!Number.isFinite(major) || major > SUPPORTED_MAJOR) {
    result.errors.push(`Schema version ${ver} is newer than this app supports (${SUPPORTED_MAJOR}.x). Update the app.`);
    return result;
  }
  const parsed = ManifestSchema.safeParse(raw);
  if (!parsed.success) {
    for (const issue of parsed.error.issues.slice(0, 20)) {
      result.errors.push(`manifest.json: ${issue.path.join('.') || '(root)'} - ${issue.message}`);
    }
    return result;
  }
  const manifest = parsed.data;
  result.manifest = manifest;
  result.warnings.push(...manifest.warnings);

  // Every listed file must exist with matching size and hash.
  const listed = new Map(manifest.files.map((f) => [f.path, f]));
  if (listed.size !== manifest.files.length) result.errors.push('manifest.json lists the same file more than once.');
  let i = 0;
  for (const f of manifest.files) {
    const entry = zip.file(f.path);
    if (!entry) {
      result.errors.push(`Missing file: ${f.path}`);
    } else {
      const data = await entry.async('uint8array');
      if (data.byteLength !== f.bytes) result.errors.push(`Size mismatch: ${f.path}`);
      else if ((await sha256Hex(data)) !== f.sha256) result.errors.push(`Hash mismatch (corrupted): ${f.path}`);
      else result.verifiedFiles++;
    }
    onProgress?.(++i, manifest.files.length);
  }

  // Every reference from photos must be a listed file.
  const ids = new Set<string>();
  for (const p of manifest.projects) {
    if (ids.has(p.id)) result.errors.push(`Duplicate project id ${p.id}`);
    ids.add(p.id);
    const areaIds = new Set(p.areas.map((a) => a.id));
    for (const ph of p.photos) {
      if (ids.has(ph.id)) result.errors.push(`Duplicate photo id ${ph.id}`);
      ids.add(ph.id);
      if (ph.areaId && !areaIds.has(ph.areaId)) result.warnings.push(`Photo ${ph.id} references an unknown area; it will be unassigned.`);
      for (const [role, path] of Object.entries(ph.files)) {
        if (path && !listed.has(path)) result.errors.push(`Photo ${ph.id} references ${role} file ${path}, which is not listed.`);
      }
      if (!ph.files.original) result.warnings.push(`Photo ${ph.id} has no original image (metadata only).`);
      else {
        const orig = listed.get(ph.files.original);
        if (orig && orig.sha256 !== ph.sha256) result.errors.push(`Photo ${ph.id}: original hash differs from photo record.`);
      }
    }
    const partPhotos = p.photos.length;
    if (manifest.part.count === 1 && partPhotos !== p.photoCountTotal) {
      result.errors.push(`Project "${p.name}" should contain ${p.photoCountTotal} photos but has ${partPhotos}.`);
    }
  }

  // Structured JSON files must parse.
  const tplEntry = zip.file(manifest.templates);
  if (tplEntry) {
    try {
      if (!TemplatesFileSchema.safeParse(JSON.parse(await tplEntry.async('string'))).success) {
        result.errors.push('templates/fields.json does not match the expected structure.');
      }
    } catch {
      result.errors.push('templates/fields.json is not valid JSON.');
    }
  }
  for (const f of manifest.files.filter((x) => x.role === 'annotation')) {
    const e = zip.file(f.path);
    if (!e) continue;
    try {
      if (!AnnotationFileSchema.safeParse(JSON.parse(await e.async('string'))).success) {
        result.errors.push(`${f.path} does not match the annotation schema.`);
      }
    } catch {
      result.errors.push(`${f.path} is not valid JSON.`);
    }
  }

  const extra = Object.keys(zip.files).filter((n) => !zip.files[n]!.dir && n !== 'manifest.json' && !listed.has(n));
  if (extra.length) result.warnings.push(`${extra.length} unlisted file(s) in the archive will be ignored.`);

  result.ok = result.errors.length === 0;
  return result;
}

/** Group validated parts by exportId and check each export is complete. */
export function groupParts(results: ValidationResult[]): {
  exports: { exportId: string; parts: ValidationResult[]; complete: boolean; missingParts: number[] }[];
} {
  const map = new Map<string, ValidationResult[]>();
  for (const r of results) {
    if (!r.manifest) continue;
    const list = map.get(r.manifest.exportId) ?? [];
    list.push(r);
    map.set(r.manifest.exportId, list);
  }
  return {
    exports: [...map.entries()].map(([exportId, parts]) => {
      const count = parts[0]!.manifest!.part.count;
      const have = new Set(parts.map((p) => p.manifest!.part.index));
      const missingParts: number[] = [];
      for (let i = 1; i <= count; i++) if (!have.has(i)) missingParts.push(i);
      parts.sort((a, b) => a.manifest!.part.index - b.manifest!.part.index);
      return { exportId, parts, complete: missingParts.length === 0, missingParts };
    }),
  };
}
