/**
 * Central branding/config. Change the product name here before launch;
 * every UI string, the PWA manifest and the export metadata read from it.
 */
export const APP_CONFIG = {
  name: 'FieldLog',
  shortName: 'FieldLog',
  description: 'Offline inspection photo documentation',
  version: '0.1.0',
  themeColor: '#0B1F3A', // navy
  backgroundColor: '#0B1F3A',
  /** File extension and format id of exported packages. Not tied to the app name. */
  packageExtension: '.photolog',
  packageFormat: 'photolog',
  packageSchemaVersion: '1.0.0',
  databaseName: 'fieldlog-db',
} as const;

export const BRAND = {
  navy: '#0B1F3A',
  navy2: '#13305A',
  blue: '#1E88FF',
  white: '#FFFFFF',
} as const;
