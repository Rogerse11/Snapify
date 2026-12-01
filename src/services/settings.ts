import { getDB } from '../db/db';

export interface AppSettings {
  reminderPhotoThreshold: 0 | 10 | 20 | 50; // 0 = off
  reminderMinutesThreshold: 0 | 15 | 30 | 60; // 0 = off
  captureGps: boolean;
  inspectorName: string;
  maxPartMB: number;
  theme: 'system' | 'light' | 'dark';
}

export const DEFAULT_SETTINGS: AppSettings = {
  reminderPhotoThreshold: 20,
  reminderMinutesThreshold: 30,
  captureGps: false, // location permission is requested only when the user turns this on
  inspectorName: '',
  maxPartMB: 400,
  theme: 'system',
};

export async function getSettings(): Promise<AppSettings> {
  const row = await getDB().settings.get('app');
  return { ...DEFAULT_SETTINGS, ...((row?.value as Partial<AppSettings>) ?? {}) };
}

export async function updateSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
  const db = getDB();
  return db.transaction('rw', db.settings, async () => {
    const next = { ...(await getSettings()), ...patch };
    await db.settings.put({ key: 'app', value: next });
    return next;
  });
}
