import type { Project } from '../db/types';
import type { AppSettings } from './settings';

export interface BackupReminder {
  projectId: string;
  projectName: string;
  reason: 'photos' | 'time';
  message: string;
}

/**
 * Pure function: decide whether a reminder is due. Called on a timer and after
 * every capture WHILE THE APP IS OPEN. No background execution is used or
 * assumed; iOS does not run PWA code in the background.
 */
export function dueReminder(
  project: Project,
  settings: Pick<AppSettings, 'reminderPhotoThreshold' | 'reminderMinutesThreshold'>,
  now: Date,
  snoozedUntil: string | null,
): BackupReminder | null {
  if (project.status !== 'active') return null;
  if (snoozedUntil && Date.parse(snoozedUntil) > now.getTime()) return null;
  const b = project.backup;
  if (project.changeSeq <= b.changeSeqAtHandOff && b.lastHandedOffAt) return null;

  const n = b.photosSinceHandOff;
  if (settings.reminderPhotoThreshold > 0 && n >= settings.reminderPhotoThreshold) {
    return {
      projectId: project.id,
      projectName: project.name,
      reason: 'photos',
      message: `${n} new photos in "${project.name}" are only stored on this device. Back up now.`,
    };
  }
  if (settings.reminderMinutesThreshold > 0 && b.firstUnbackedChangeAt) {
    const mins = (now.getTime() - Date.parse(b.firstUnbackedChangeAt)) / 60000;
    if (mins >= settings.reminderMinutesThreshold) {
      return {
        projectId: project.id,
        projectName: project.name,
        reason: 'time',
        message: `"${project.name}" has had unbacked changes for ${Math.floor(mins)} minutes. Back up now.`,
      };
    }
  }
  return null;
}

/** Snooze length: half the time threshold (min 10 min) so reminders recur but don't nag. */
export function snoozeMinutes(settings: Pick<AppSettings, 'reminderMinutesThreshold'>): number {
  return Math.max(10, Math.round((settings.reminderMinutesThreshold || 30) / 2));
}
