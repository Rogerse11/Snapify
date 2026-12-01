import type { Project } from '../db/types';
import { projectBackupStatus } from '../services/backup/status';

export function BackupBadge({ project }: { project: Project }) {
  const s = projectBackupStatus(project);
  if (s.level === 'verified' && !s.changedSinceLastBackup)
    return <span className="badge bg-emerald-100 text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-200">Backup verified</span>;
  if (s.level === 'unverified' && !s.changedSinceLastBackup)
    return <span className="badge bg-sky-100 text-sky-800 dark:bg-sky-900/50 dark:text-sky-200">Backup not verified</span>;
  if (s.level === 'local_only' || s.level === 'generated')
    return <span className="badge bg-amber-100 text-amber-900 dark:bg-amber-900/50 dark:text-amber-200">Not backed up</span>;
  return <span className="badge bg-amber-100 text-amber-900 dark:bg-amber-900/50 dark:text-amber-200">Changes not backed up</span>;
}
