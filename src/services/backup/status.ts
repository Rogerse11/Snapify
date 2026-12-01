import { getDB } from '../../db/db';
import type { BackupRecord, Project } from '../../db/types';
import { nowIso } from '../../lib/ids';
import { log } from '../../lib/logger';
import { validatePackage, type PackageInput, type ValidationResult } from './validate';

/**
 * Backup states, from weakest to strongest:
 *
 *  local_only   - data is only in this browser's storage
 *  generated    - a package was built in memory; nothing has left the app
 *  unverified   - the package was handed to download / share sheet / save picker
 *                 without an error, but the app cannot see where (or whether) it landed
 *  verified     - the saved file was read back and every hash validated
 *
 * Each state is reported per project, and is "stale" if the project changed after it.
 */
export type ProjectBackupLevel = 'local_only' | 'generated' | 'unverified' | 'verified';

export interface ProjectBackupStatus {
  level: ProjectBackupLevel;
  changedSinceLastBackup: boolean;
  changesSinceHandOff: number;
  lastHandedOffAt: string | null;
  lastVerifiedAt: string | null;
}

export function projectBackupStatus(p: Project): ProjectBackupStatus {
  const b = p.backup;
  let level: ProjectBackupLevel = 'local_only';
  if (b.lastGeneratedAt) level = 'generated';
  if (b.lastHandedOffAt) level = 'unverified';
  if (b.lastVerifiedAt && b.changeSeqAtVerified >= b.changeSeqAtHandOff) level = 'verified';
  const ref = level === 'verified' ? b.changeSeqAtVerified : b.changeSeqAtHandOff;
  return {
    level,
    changedSinceLastBackup: p.changeSeq > ref,
    changesSinceHandOff: Math.max(0, p.changeSeq - b.changeSeqAtHandOff),
    lastHandedOffAt: b.lastHandedOffAt,
    lastVerifiedAt: b.lastVerifiedAt,
  };
}

/**
 * Record that a package was handed to the OS (download started, share sheet
 * completed, or save picker write finished). This is NOT proof the file exists.
 * Project backup counters only advance once ALL parts of the export are handed off.
 */
export async function markHandedOff(backupRecordId: string, method: BackupRecord['method']): Promise<void> {
  const db = getDB();
  await db.transaction('rw', db.backups, db.projects, db.photos, async () => {
    const rec = await db.backups.get(backupRecordId);
    if (!rec) return;
    const now = nowIso();
    if (rec.status !== 'verified') await db.backups.update(rec.id, { status: 'handed_off', method, handedOffAt: now });
    const siblings = await db.backups.where('exportId').equals(rec.exportId).toArray();
    const allOut = siblings.every((s) => s.id === rec.id || s.status === 'handed_off' || s.status === 'verified');
    if (!allOut || siblings.length < rec.partCount) return;
    for (const pid of rec.projectIds) {
      const p = await db.projects.get(pid);
      if (!p) continue;
      const seqAtBuild = rec.changeSeqs[pid] ?? 0;
      if (seqAtBuild < p.backup.changeSeqAtHandOff) continue; // an even newer backup already counted
      const addedSinceBuild = await db.photos
        .where('projectId')
        .equals(pid)
        .filter((ph) => ph.createdAt > rec.createdAt && !ph.deletedAt)
        .count();
      await db.projects.update(pid, {
        backup: {
          ...p.backup,
          lastHandedOffAt: now,
          changeSeqAtHandOff: seqAtBuild,
          photosSinceHandOff: addedSinceBuild,
          firstUnbackedChangeAt: p.changeSeq > seqAtBuild ? now : null,
        },
      });
    }
  });
  log('info', 'backup.handed_off', { backupRecordId, method });
}

export interface VerifyOutcome {
  fileName: string;
  validation: ValidationResult;
  matchedRecord: BackupRecord | null;
  exportComplete: boolean;
  projectsVerified: string[];
  message: string;
}

/**
 * Independent verification: the user re-selects the file from where they saved
 * it (Files app, iCloud Drive, USB, ...). We read it back from that destination
 * and validate every hash. Only then is the backup marked verified.
 */
export async function verifyBackupFile(input: PackageInput, fileName: string): Promise<VerifyOutcome> {
  const db = getDB();
  const validation = await validatePackage(input, fileName);
  if (!validation.ok || !validation.manifest) {
    return {
      fileName,
      validation,
      matchedRecord: null,
      exportComplete: false,
      projectsVerified: [],
      message: 'This file failed validation. It is not a usable backup.',
    };
  }
  const m = validation.manifest;
  const rec = await db.backups.where('exportId').equals(m.exportId).filter((r) => r.partIndex === m.part.index).first();
  if (!rec) {
    return {
      fileName,
      validation,
      matchedRecord: null,
      exportComplete: false,
      projectsVerified: [],
      message: 'The file is a valid backup, but it was not created on this device, so it cannot confirm this device\'s backup status.',
    };
  }
  const now = nowIso();
  const projectsVerified: string[] = [];
  let exportComplete = false;
  await db.transaction('rw', db.backups, db.projects, async () => {
    await db.backups.update(rec.id, { status: 'verified', verifiedAt: now, handedOffAt: rec.handedOffAt ?? now });
    const siblings = await db.backups.where('exportId').equals(m.exportId).toArray();
    exportComplete = siblings.length >= rec.partCount && siblings.every((s) => s.status === 'verified');
    if (!exportComplete) return;
    for (const pid of rec.projectIds) {
      const p = await db.projects.get(pid);
      if (!p) continue;
      const seq = rec.changeSeqs[pid] ?? 0;
      if (seq < p.backup.changeSeqAtVerified) continue;
      await db.projects.update(pid, {
        backup: {
          ...p.backup,
          lastVerifiedAt: now,
          changeSeqAtVerified: seq,
          lastHandedOffAt: p.backup.lastHandedOffAt ?? now,
          changeSeqAtHandOff: Math.max(p.backup.changeSeqAtHandOff, seq),
        },
      });
      projectsVerified.push(pid);
    }
  });
  log('info', 'backup.verified', { exportId: m.exportId, part: m.part.index, complete: exportComplete });
  return {
    fileName,
    validation,
    matchedRecord: rec,
    exportComplete,
    projectsVerified,
    message: exportComplete
      ? `Verified: ${validation.verifiedFiles} files read back and matched their SHA-256 hashes.`
      : `Part ${m.part.index} of ${m.part.count} verified. Verify the remaining parts to complete.`,
  };
}

export async function listBackupRecords(limit = 50): Promise<BackupRecord[]> {
  return getDB().backups.orderBy('createdAt').reverse().limit(limit).toArray();
}
