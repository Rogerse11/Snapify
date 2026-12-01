import { FieldLogDB, setDBForTesting } from '../src/db/db';
import type { IncomingFile } from '../src/services/photos';
import { setThumbnailer } from '../src/services/photos';
import { setRenderer } from '../src/services/backup/exporter';
import { saveStatusStore } from '../src/state/saveStatus';

let counter = 0;

/** Fresh, isolated database per test. Returns the db name so tests can "restart" it. */
export function freshDB(): { db: FieldLogDB; name: string } {
  const name = `test-${Date.now()}-${++counter}-${Math.random().toString(36).slice(2)}`;
  const db = new FieldLogDB(name);
  setDBForTesting(db);
  saveStatusStore.setState({ pending: 0, dirty: {}, lastSavedAt: null, lastError: null, storageFull: false });
  return { db, name };
}

/** Simulate an app restart: close the connection and open a brand new one on the same database. */
export async function restart(name: string): Promise<FieldLogDB> {
  const { getDB } = await import('../src/db/db');
  getDB().close();
  const db = new FieldLogDB(name);
  await db.open();
  setDBForTesting(db);
  return db;
}

/** A byte buffer that sniffs as JPEG. `seed` makes contents unique. */
export function fakeJpegBytes(size = 2048, seed = 1): Uint8Array {
  const b = new Uint8Array(size);
  b[0] = 0xff;
  b[1] = 0xd8;
  b[2] = 0xff;
  b[3] = 0xe0;
  let x = seed * 2654435761;
  for (let i = 4; i < size; i++) {
    x = (x * 1103515245 + 12345) >>> 0;
    b[i] = x & 0xff;
  }
  return b;
}

export function fakeHeicBytes(size = 1024, seed = 7): Uint8Array {
  const b = fakeJpegBytes(size, seed);
  const hdr = [0, 0, 0, 0x18, ...'ftypheic'.split('').map((c) => c.charCodeAt(0))];
  hdr.forEach((v, i) => (b[i] = v));
  return b;
}

export function fakeFile(bytes: Uint8Array, name = 'IMG_0001.JPG', type = 'image/jpeg'): IncomingFile {
  return {
    name,
    type,
    size: bytes.byteLength,
    lastModified: Date.UTC(2026, 10, 1, 15, 0, 0),
    arrayBuffer: async () => bytes.slice().buffer as ArrayBuffer,
  };
}

/** Deterministic stand-ins for the browser canvas thumbnailer/renderer. */
export function installFakeImaging() {
  setThumbnailer(async () => ({ data: fakeJpegBytes(256, 99).buffer as ArrayBuffer, mimeType: 'image/jpeg', width: 4032, height: 3024 }));
  setRenderer(async (_d, _m, shapes) => fakeJpegBytes(512, 100 + shapes.length).buffer as ArrayBuffer);
}

export function uninstallImaging() {
  setThumbnailer(null);
  setRenderer(null);
}
