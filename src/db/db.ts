import Dexie, { type Table } from 'dexie';
import { APP_CONFIG } from '../config/app';
import type {
  Annotation,
  BackupRecord,
  FieldTemplate,
  InspectionArea,
  Operation,
  Photo,
  Project,
  SettingRecord,
  StoredBlob,
} from './types';

/**
 * IndexedDB schema (via Dexie).
 *
 * RULES FOR CHANGING THIS FILE
 *  - Never edit an existing version() block once it has shipped. Add a new one.
 *  - Every new version that changes record shape needs an upgrade() that
 *    migrates existing data in place. Upgrades must never drop user data.
 *  - Add a migration test in tests/migrations.test.ts for each new version.
 *
 * Version history
 *  v1  initial schema
 *  v2  adds `backups` journal; backfills Photo.integrity and Project.backup fields
 */
export class FieldLogDB extends Dexie {
  projects!: Table<Project, string>;
  areas!: Table<InspectionArea, string>;
  photos!: Table<Photo, string>;
  blobs!: Table<StoredBlob, string>;
  annotations!: Table<Annotation, string>;
  templates!: Table<FieldTemplate, string>;
  operations!: Table<Operation, string>;
  backups!: Table<BackupRecord, string>;
  settings!: Table<SettingRecord, string>;

  constructor(name: string = APP_CONFIG.databaseName) {
    super(name);
    applySchemaV1(this);

    this.version(2)
      .stores({
        backups: 'id, exportId, createdAt, status',
      })
      .upgrade(async (tx) => {
        await tx
          .table('photos')
          .toCollection()
          .modify((p: Partial<Photo>) => {
            if (!p.integrity) p.integrity = 'ok';
          });
        await tx
          .table('projects')
          .toCollection()
          .modify((p: Partial<Project> & { lastBackupAt?: string | null }) => {
            if (!p.backup) {
              p.backup = {
                lastGeneratedAt: null,
                lastHandedOffAt: p.lastBackupAt ?? null,
                lastVerifiedAt: null,
                changeSeqAtHandOff: 0,
                changeSeqAtVerified: 0,
                photosSinceHandOff: 0,
                firstUnbackedChangeAt: null,
                lastExportId: null,
              };
            }
            delete p.lastBackupAt;
            if (typeof p.changeSeq !== 'number') p.changeSeq = 1;
          });
      });
  }
}

/** Exported separately so migration tests can build a genuine v1 database. */
export function applySchemaV1(db: Dexie) {
  db.version(1).stores({
    projects: 'id, status, updatedAt, lastOpenedAt',
    areas: 'id, projectId, [projectId+order]',
    photos: 'id, projectId, areaId, originalBlobId, thumbnailBlobId, [projectId+order]',
    blobs: 'id, kind',
    annotations: 'id, photoId, projectId',
    templates: 'id, name',
    operations: 'id, status, type',
    settings: 'key',
  });
}

export const CURRENT_DB_VERSION = 2;

let instance: FieldLogDB | null = null;

export function getDB(): FieldLogDB {
  if (!instance) instance = new FieldLogDB();
  return instance;
}

/** Tests only: swap in a fresh database. */
export function setDBForTesting(db: FieldLogDB | null) {
  instance = db;
}
