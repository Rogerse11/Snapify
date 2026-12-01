import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { getDB } from '../src/db/db';
import { addArea, createProject, getProject, listProjects, setProjectCustomField } from '../src/services/projects';
import { addPhoto, listPhotos, setPhotoCustomField, setPhotoGps, updatePhoto } from '../src/services/photos';
import { saveAnnotationShapes, getAnnotation } from '../src/services/annotations';
import { exportProjects } from '../src/services/backup/exporter';
import { groupParts, validatePackage } from '../src/services/backup/validate';
import { previewRestore, restoreFromParts } from '../src/services/backup/restore';
import { markHandedOff, projectBackupStatus, verifyBackupFile } from '../src/services/backup/status';
import { sha256Hex } from '../src/lib/hash';
import { fakeFile, fakeHeicBytes, fakeJpegBytes, freshDB, installFakeImaging, uninstallImaging } from './helpers';

beforeEach(() => {
  freshDB();
  installFakeImaging();
});
afterEach(() => uninstallImaging());

async function seedProject(name = 'I-35 Bridge 0412', photoCount = 3) {
  const p = await createProject({
    name,
    projectNumber: 'TX-0412',
    client: 'TxDOT',
    inspector: 'E. Rogers',
    structureId: 'NBI 0412',
    corridor: 'I-35',
    taskOrder: 'TO-7',
    template: {
      templateId: 't1',
      templateName: 'Bridge',
      version: 3,
      fields: [{ id: 'f-sev', key: 'severity', label: 'Severity', type: 'select', options: ['Minor', 'Severe'], appliesTo: 'photo' }],
    },
  });
  const area = await addArea(p.id, 'Span 2');
  await setProjectCustomField(p.id, 'f-sev', 'Minor');
  const photos = [];
  for (let i = 0; i < photoCount; i++) {
    const ph = await addPhoto({ projectId: p.id, file: fakeFile(fakeJpegBytes(3000 + i * 10, i + 1), `IMG_${i}.JPG`), source: 'camera', areaId: area.id });
    await updatePhoto(ph.id, { description: `Photo ${i}: girder 4 spall`, locationDescription: 'Span 2, Girder 4' });
    photos.push(ph);
  }
  const heic = await addPhoto({ projectId: p.id, file: fakeFile(fakeHeicBytes(), 'IMG_H.HEIC', ''), source: 'library' });
  photos.push(heic);
  await setPhotoCustomField(photos[0]!.id, 'f-sev', 'Severe');
  await setPhotoGps(photos[0]!.id, 'acquired', {
    latitude: 32.78,
    longitude: -96.8,
    altitude: 140,
    accuracy: 6,
    altitudeAccuracy: null,
    timestamp: new Date().toISOString(),
    source: 'device',
  });
  await saveAnnotationShapes(photos[1]!.id, [
    { id: 'a', type: 'rect', from: { x: 0.1, y: 0.2 }, to: { x: 0.4, y: 0.6 }, color: '#ff3b30', width: 0.006 },
  ]);
  return { project: (await getProject(p.id))!, photos };
}

async function exportOne(projectIds: string[], maxPartBytes?: number) {
  const res = await exportProjects({ projectIds, output: 'uint8array', maxPartBytes });
  return res;
}

async function mutateZip(data: Uint8Array, fn: (zip: JSZip) => Promise<void> | void): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(data);
  await fn(zip);
  return zip.generateAsync({ type: 'uint8array' });
}

describe('Export integrity', () => {
  it('exports a valid package with originals, rendered JPEGs, annotations, GPS and custom fields', async () => {
    const { project, photos } = await seedProject();
    const { parts } = await exportOne([project.id]);
    expect(parts).toHaveLength(1);
    const v = await validatePackage(parts[0]!.data as Uint8Array);
    expect(v.errors).toEqual([]);
    expect(v.ok).toBe(true);
    const m = v.manifest!;
    const pe = m.projects[0]!;
    expect(pe.photos).toHaveLength(4);
    expect(pe.photoCountTotal).toBe(4);
    expect(pe.photos[0]!.gps!.accuracy).toBe(6);
    expect(pe.photos[0]!.customFields[0]).toMatchObject({ key: 'severity', value: 'Severe' });
    expect(pe.photos[1]!.files.annotations).toBe(`annotations/${photos[1]!.id}.json`);
    expect(pe.photos[1]!.files.rendered).toBeTruthy(); // annotated
    expect(pe.photos[0]!.files.rendered).toBeNull(); // plain JPEG needs no render
    expect(pe.photos[3]!.mimeType).toBe('image/heic');
    expect(pe.photos[3]!.files.original).toMatch(/\.heic$/); // HEIC preserved
    expect(pe.photos[3]!.files.rendered).toBeTruthy(); // plus a JPEG for Windows
    // Original bytes in the zip are identical to what was captured.
    const zip = await JSZip.loadAsync(parts[0]!.data as Uint8Array);
    const orig = await zip.file(pe.photos[0]!.files.original!)!.async('uint8array');
    expect(await sha256Hex(orig)).toBe(photos[0]!.sha256);
    // All paths relative
    for (const f of m.files) expect(f.path.startsWith('/')).toBe(false);
  });

  it('generating a package does not mark the project as backed up', async () => {
    const { project } = await seedProject();
    await exportOne([project.id]);
    const st = projectBackupStatus((await getProject(project.id))!);
    expect(st.level).toBe('generated');
    expect(st.changedSinceLastBackup).toBe(true);
  });
});

describe('Hand-off and verification states', () => {
  it('local_only -> generated -> unverified -> verified; edits make it stale again', async () => {
    const { project } = await seedProject();
    expect(projectBackupStatus(project).level).toBe('local_only');
    const { parts } = await exportOne([project.id]);
    await markHandedOff(parts[0]!.backupRecordId, 'share');
    let p = (await getProject(project.id))!;
    expect(projectBackupStatus(p).level).toBe('unverified');
    expect(projectBackupStatus(p).changedSinceLastBackup).toBe(false);
    expect(p.backup.photosSinceHandOff).toBe(0);

    const out = await verifyBackupFile(parts[0]!.data as Uint8Array, parts[0]!.fileName);
    expect(out.exportComplete).toBe(true);
    p = (await getProject(project.id))!;
    expect(projectBackupStatus(p).level).toBe('verified');

    await updatePhoto((await listPhotos(project.id))[0]!.id, { description: 'changed after backup' });
    p = (await getProject(project.id))!;
    expect(projectBackupStatus(p).changedSinceLastBackup).toBe(true);
  });

  it('a tampered file is never marked verified', async () => {
    const { project } = await seedProject();
    const { parts } = await exportOne([project.id]);
    const bad = await mutateZip(parts[0]!.data as Uint8Array, async (zip) => {
      const name = Object.keys(zip.files).find((n) => n.endsWith('-original.jpg'))!;
      const b = await zip.file(name)!.async('uint8array');
      b[100] = b[100]! ^ 0xff;
      zip.file(name, b);
    });
    const out = await verifyBackupFile(bad, 'x.photolog');
    expect(out.validation.ok).toBe(false);
    expect(projectBackupStatus((await getProject(project.id))!).level).toBe('generated');
  });

  it('changes made between generating and handing off stay flagged as unbacked', async () => {
    const { project } = await seedProject();
    const { parts } = await exportOne([project.id]);
    await addPhoto({ projectId: project.id, file: fakeFile(fakeJpegBytes(1200, 77)), source: 'camera' });
    await markHandedOff(parts[0]!.backupRecordId, 'download');
    const p = (await getProject(project.id))!;
    expect(projectBackupStatus(p).changedSinceLastBackup).toBe(true);
    expect(p.backup.photosSinceHandOff).toBe(1);
  });
});

describe('Corrupted packages', () => {
  it('detects a flipped byte (hash mismatch)', async () => {
    const { project } = await seedProject();
    const { parts } = await exportOne([project.id]);
    const bad = await mutateZip(parts[0]!.data as Uint8Array, async (zip) => {
      const name = Object.keys(zip.files).find((n) => n.endsWith('-original.jpg'))!;
      const b = await zip.file(name)!.async('uint8array');
      b[50] = b[50]! ^ 1;
      zip.file(name, b);
    });
    const v = await validatePackage(bad);
    expect(v.ok).toBe(false);
    expect(v.errors.join(' ')).toMatch(/Hash mismatch/);
  });

  it('detects a missing file, missing manifest, invalid JSON, truncation, path traversal', async () => {
    const { project } = await seedProject();
    const data = (await exportOne([project.id])).parts[0]!.data as Uint8Array;

    const missing = await mutateZip(data, (zip) => {
      zip.remove(Object.keys(zip.files).find((n) => n.startsWith('photos/'))!);
    });
    expect((await validatePackage(missing)).errors.join(' ')).toMatch(/Missing file/);

    const noManifest = await mutateZip(data, (zip) => void zip.remove('manifest.json'));
    expect((await validatePackage(noManifest)).errors).toContain('manifest.json is missing.');

    const badJson = await mutateZip(data, (zip) => void zip.file('manifest.json', '{not json'));
    expect((await validatePackage(badJson)).errors).toContain('manifest.json is not valid JSON.');

    const truncated = data.slice(0, Math.floor(data.length / 2));
    expect((await validatePackage(truncated)).ok).toBe(false);

    const traversal = await mutateZip(data, async (zip) => {
      const m = JSON.parse(await zip.file('manifest.json')!.async('string'));
      m.files[0].path = '../evil.json';
      zip.file('manifest.json', JSON.stringify(m));
    });
    expect((await validatePackage(traversal)).errors.join(' ')).toMatch(/relative/);

    const future = await mutateZip(data, async (zip) => {
      const m = JSON.parse(await zip.file('manifest.json')!.async('string'));
      m.schemaVersion = '9.0.0';
      zip.file('manifest.json', JSON.stringify(m));
    });
    expect((await validatePackage(future)).errors.join(' ')).toMatch(/newer than this app supports/);
  });
});

describe('Import integrity & duplicate handling', () => {
  it('restores into an empty device with identical ids, hashes, annotations and fields', async () => {
    const { project, photos } = await seedProject();
    const data = (await exportOne([project.id])).parts[0]!.data as Uint8Array;

    freshDB(); // a different "device"
    const v = await validatePackage(data);
    const preview = await previewRestore([v]);
    expect(preview.projects[0]!.existing).toBeNull();
    expect(preview.projects[0]!.defaultDecision).toBe('restore');
    const out = await restoreFromParts([v], {});
    expect(out[0]!.newProjectId).toBe(project.id);

    const restored = (await getProject(project.id))!;
    expect(restored.status).toBe('active');
    expect(restored.name).toBe(project.name);
    expect(restored.customFields['f-sev']).toBe('Minor');
    expect(restored.template.version).toBe(3);
    const rPhotos = await listPhotos(project.id);
    expect(rPhotos.map((p) => p.id)).toEqual(photos.map((p) => p.id));
    for (const rp of rPhotos) {
      const blob = await getDB().blobs.get(rp.originalBlobId);
      expect(await sha256Hex(blob!.data)).toBe(rp.sha256);
    }
    expect(rPhotos[0]!.customFields['f-sev']).toBe('Severe');
    expect(rPhotos[0]!.gps!.latitude).toBe(32.78);
    expect(rPhotos[0]!.areaId).toBeTruthy();
    expect((await getAnnotation(photos[1]!.id))!.shapes).toHaveLength(1);
  });

  it('detects the duplicate; refuses silent overwrite; copy and replace never delete data', async () => {
    const { project } = await seedProject();
    const data = (await exportOne([project.id])).parts[0]!.data as Uint8Array;
    const v = await validatePackage(data);

    const preview = await previewRestore([v]);
    expect(preview.projects[0]!.existing!.id).toBe(project.id);
    expect(preview.projects[0]!.defaultDecision).toBe('skip');
    await expect(restoreFromParts([v], { [project.id]: 'restore' })).rejects.toThrow(/already exists/);

    const copy = await restoreFromParts([v], { [project.id]: 'copy' });
    expect(copy[0]!.newProjectId).not.toBe(project.id);
    expect(await listProjects()).toHaveLength(2);

    const replaced = await restoreFromParts([v], { [project.id]: 'replace' });
    expect(replaced[0]!.replacedProjectMovedToTrash).toBe(project.id);
    expect((await getProject(project.id))!.status).toBe('trashed'); // still on device
    expect(await listPhotos(project.id)).toHaveLength(4);
  });

  it('splits large exports into parts, each independently valid, and restores only when all parts are given', async () => {
    const { project } = await seedProject('Big', 6);
    const res = await exportOne([project.id], 7000);
    expect(res.parts.length).toBeGreaterThan(1);
    const validated = [];
    for (const part of res.parts) {
      const v = await validatePackage(part.data as Uint8Array);
      expect(v.errors).toEqual([]);
      validated.push(v);
    }
    const g = groupParts(validated);
    expect(g.exports[0]!.complete).toBe(true);
    expect(groupParts(validated.slice(1)).exports[0]!.missingParts).toEqual([1]);
    await expect(previewRestore(validated.slice(1))).rejects.toThrow(/select all of them/);

    freshDB();
    await restoreFromParts(validated, {});
    expect(await listPhotos(project.id)).toHaveLength(7);
  });

  it('exports all projects in one package', async () => {
    const a = await seedProject('A', 1);
    const b = await seedProject('B', 2);
    const res = await exportOne([a.project.id, b.project.id]);
    const v = await validatePackage(res.parts[0]!.data as Uint8Array);
    expect(v.ok).toBe(true);
    expect(v.manifest!.projects.map((p) => p.photos.length)).toEqual([2, 3]);
  });
});
