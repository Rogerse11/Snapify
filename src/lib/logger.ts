/**
 * Structured logger. Never log user content (descriptions, notes, names, GPS):
 * pass only ids, counts, sizes and error names. A ring buffer is kept in memory
 * so Settings can show recent diagnostics.
 */
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export interface LogEntry {
  at: string;
  level: LogLevel;
  event: string;
  data?: Record<string, string | number | boolean | null | undefined>;
}

const MAX = 300;
const buffer: LogEntry[] = [];

export function log(level: LogLevel, event: string, data?: LogEntry['data']) {
  const entry: LogEntry = { at: new Date().toISOString(), level, event, data };
  buffer.push(entry);
  if (buffer.length > MAX) buffer.shift();
  const fn = level === 'error' ? console.error : level === 'warn' ? console.warn : console.info;
  if (level !== 'debug') fn(`[fieldlog] ${event}`, data ?? '');
}

export function recentLogs(): LogEntry[] {
  return [...buffer];
}

export function errorInfo(err: unknown): { errorName: string; errorMessage: string } {
  if (err instanceof Error) return { errorName: err.name, errorMessage: err.message.slice(0, 200) };
  return { errorName: 'Unknown', errorMessage: String(err).slice(0, 200) };
}
