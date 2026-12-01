/**
 * Persistent record types. Every record stored in IndexedDB has a permanent UUID.
 * These shapes are the source of truth; React/Zustand only hold transient UI state.
 */

export type UUID = string;
export type ISODate = string; // ISO 8601 timestamp

// ---------- Custom fields ----------

export type FieldType =
  | 'short_text'
  | 'long_text'
  | 'number'
  | 'date'
  | 'checkbox'
  | 'select'
  | 'multi_select';

export interface FieldDefinition {
  id: UUID;
  key: string; // stable machine key, e.g. "defect_type"
  label: string;
  type: FieldType;
  options?: string[];
  required?: boolean;
  appliesTo: 'project' | 'photo';
}

export type FieldValue = string | number | boolean | string[] | null;
export type FieldValues = Record<string /* field id */, FieldValue>;

export interface FieldTemplate {
  id: UUID;
  name: string;
  version: number;
  fields: FieldDefinition[];
  createdAt: ISODate;
  updatedAt: ISODate;
}

/** A frozen copy of a template stored on the project, so template edits never alter existing records. */
export interface TemplateSnapshot {
  templateId: UUID | null;
  templateName: string;
  version: number;
  fields: FieldDefinition[];
}

// ---------- Projects ----------

export type ProjectStatus = 'active' | 'archived' | 'trashed' | 'restoring';

export interface BackupState {
  /** Last time a backup package was generated (in memory). */
  lastGeneratedAt: ISODate | null;
  /** Last time a package was handed to download/share/save-picker without an error. */
  lastHandedOffAt: ISODate | null;
  /** Last time a saved package was read back and validated. */
  lastVerifiedAt: ISODate | null;
  /** changeSeq at the moment of the last hand-off. */
  changeSeqAtHandOff: number;
  /** changeSeq at the moment of the last verified backup. */
  changeSeqAtVerified: number;
  /** Photos added since the last hand-off (drives the photo-count reminder). */
  photosSinceHandOff: number;
  /** First change since the last hand-off (drives the time reminder). */
  firstUnbackedChangeAt: ISODate | null;
  lastExportId: UUID | null;
}

export interface Project {
  id: UUID;
  name: string;
  projectNumber: string;
  client: string;
  inspector: string;
  inspectionDate: string; // YYYY-MM-DD
  structureId: string;
  corridor: string;
  taskOrder: string;
  notes: string;
  status: ProjectStatus;
  template: TemplateSnapshot;
  customFields: FieldValues;
  createdAt: ISODate;
  updatedAt: ISODate;
  lastOpenedAt: ISODate | null;
  /** Monotonic counter bumped on every committed change in this project. */
  changeSeq: number;
  backup: BackupState;
  trashedAt: ISODate | null;
  /** Set when this project was created by restoring a backup. Used for duplicate detection. */
  restoredFrom?: { projectId: UUID; exportId: UUID; restoredAt: ISODate } | null;
}

export interface InspectionArea {
  id: UUID;
  projectId: UUID;
  name: string;
  order: number;
  createdAt: ISODate;
  updatedAt: ISODate;
}

// ---------- Photos ----------

export interface GpsInfo {
  latitude: number;
  longitude: number;
  altitude: number | null;
  accuracy: number; // metres, horizontal
  altitudeAccuracy: number | null;
  timestamp: ISODate;
  source: 'device';
}

export type GpsStatus = 'not_requested' | 'pending' | 'acquired' | 'denied' | 'unavailable' | 'timeout';

export type PhotoIntegrity = 'ok' | 'missing_original' | 'hash_mismatch';

export interface Photo {
  id: UUID;
  projectId: UUID;
  areaId: UUID | null;
  order: number;
  description: string;
  component: string;
  locationDescription: string;
  capturedAt: ISODate | null; // from file lastModified / camera; best available
  importedAt: ISODate;
  source: 'camera' | 'library' | 'restore' | 'recovered';
  originalBlobId: UUID;
  thumbnailBlobId: UUID | null;
  /** Several photo records may share one original (duplicate without copying). */
  fileName: string;
  mimeType: string;
  bytes: number;
  sha256: string;
  width: number | null;
  height: number | null;
  gps: GpsInfo | null;
  gpsStatus: GpsStatus;
  customFields: FieldValues;
  annotationId: UUID | null;
  integrity: PhotoIntegrity;
  createdAt: ISODate;
  updatedAt: ISODate;
  deletedAt: ISODate | null; // soft delete -> "Recently deleted"
}

/**
 * Binary storage. Stored as ArrayBuffer, not Blob/File: WebKit has a history of
 * File/Blob objects in IndexedDB becoming unreadable after the originating
 * <input> is gone or after app relaunch. An ArrayBuffer is copied into the
 * database at write time and has no such dependency.
 */
export interface StoredBlob {
  id: UUID;
  kind: 'original' | 'thumbnail';
  mimeType: string;
  bytes: number;
  sha256: string | null;
  data: ArrayBuffer;
  createdAt: ISODate;
}

// ---------- Annotations ----------

export type Point = { x: number; y: number }; // normalised 0..1, orientation-corrected image

export type AnnotationShape =
  | { id: UUID; type: 'arrow' | 'line'; from: Point; to: Point; color: string; width: number }
  | { id: UUID; type: 'rect' | 'ellipse'; from: Point; to: Point; color: string; width: number }
  | { id: UUID; type: 'freehand'; points: Point[]; color: string; width: number }
  | { id: UUID; type: 'text'; at: Point; text: string; color: string; size: number };

export interface Annotation {
  id: UUID;
  photoId: UUID;
  projectId: UUID;
  /** width is a fraction of the image's shorter side, so it scales with resolution */
  shapes: AnnotationShape[];
  revision: number;
  updatedAt: ISODate;
}

// ---------- Operations journal (crash recovery) ----------

export type OperationType = 'import_photo' | 'export' | 'restore' | 'thumbnail';
export type OperationStatus = 'pending' | 'done' | 'failed' | 'interrupted';

export interface Operation {
  id: UUID;
  type: OperationType;
  status: OperationStatus;
  projectId: UUID | null;
  detail: string;
  startedAt: ISODate;
  finishedAt: ISODate | null;
  error: string | null;
}

// ---------- Backups ----------

export type BackupRecordStatus = 'generated' | 'handed_off' | 'verified' | 'failed';

export interface BackupRecord {
  id: UUID;
  exportId: UUID;
  projectIds: UUID[];
  fileName: string;
  bytes: number;
  photoCount: number;
  partIndex: number;
  partCount: number;
  method: 'download' | 'share' | 'save_picker' | 'none';
  status: BackupRecordStatus;
  createdAt: ISODate;
  handedOffAt: ISODate | null;
  verifiedAt: ISODate | null;
  /** changeSeq per project when the package was built */
  changeSeqs: Record<UUID, number>;
  note: string;
}

// ---------- Settings ----------

export interface SettingRecord {
  key: string;
  value: unknown;
}
