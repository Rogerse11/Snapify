/**
 * Writes tests/out/sample.photolog so the Python validator can be run against a
 * real package produced by the app's exporter:
 *   npm run make-fixture && npm run validate-fixture
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createProject, addArea } from '../src/services/projects';
import { addPhoto, updatePhoto, setPhotoGps } from '../src/services/photos';
import { saveAnnotationShapes } from '../src/services/annotations';
import { exportProjects } from '../src/services/backup/exporter';
import { fakeFile, fakeHeicBytes, fakeJpegBytes, freshDB, installFakeImaging, uninstallImaging } from './helpers';

beforeAll(() => {
  freshDB();
  installFakeImaging();
});
afterAll(() => uninstallImaging());

it('writes a sample package for the Python validator', async () => {
  const p = await createProject({ name: 'Sample Bridge', projectNumber: 'S-1', client: 'Demo', inspector: 'Inspector' });
  const area = await addArea(p.id, 'Span 1');
  const a = await addPhoto({ projectId: p.id, file: fakeFile(fakeJpegBytes(5000, 1)), source: 'camera', areaId: area.id });
  const b = await addPhoto({ projectId: p.id, file: fakeFile(fakeHeicBytes(4000, 2), 'IMG_2.HEIC', ''), source: 'library' });
  await updatePhoto(a.id, { description: 'Spall at girder 4', locationDescription: 'Span 1, Girder 4' });
  await setPhotoGps(a.id, 'acquired', { latitude: 35.47, longitude: -97.52, altitude: null, accuracy: 12, altitudeAccuracy: null, timestamp: new Date().toISOString(), source: 'device' });
  await saveAnnotationShapes(b.id, [{ id: 's', type: 'ellipse', from: { x: 0.2, y: 0.2 }, to: { x: 0.6, y: 0.5 }, color: '#ff3b30', width: 0.006 }]);
  const res = await exportProjects({ projectIds: [p.id], output: 'uint8array' });
  mkdirSync('tests/out', { recursive: true });
  writeFileSync('tests/out/sample.photolog', res.parts[0]!.data as Uint8Array);
  // A corrupted copy for negative testing of the validator
  const bad = new Uint8Array(res.parts[0]!.data as Uint8Array);
  const idx = Buffer.from(bad).indexOf(Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
  bad[idx + 200] = bad[idx + 200]! ^ 0xff;
  writeFileSync('tests/out/corrupted.photolog', bad);
  expect(res.parts).toHaveLength(1);
});
