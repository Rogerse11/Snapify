import type { GpsInfo, GpsStatus } from '../db/types';

/** One-shot position. Never blocks capture; caller attaches the result afterwards. */
export function getPosition(timeoutMs = 15000): Promise<{ status: GpsStatus; gps: GpsInfo | null }> {
  return new Promise((resolve) => {
    if (!('geolocation' in navigator)) return resolve({ status: 'unavailable', gps: null });
    navigator.geolocation.getCurrentPosition(
      (pos) =>
        resolve({
          status: 'acquired',
          gps: {
            latitude: pos.coords.latitude,
            longitude: pos.coords.longitude,
            altitude: pos.coords.altitude,
            accuracy: pos.coords.accuracy,
            altitudeAccuracy: pos.coords.altitudeAccuracy,
            timestamp: new Date(pos.timestamp).toISOString(),
            source: 'device',
          },
        }),
      (err) =>
        resolve({
          status: err.code === err.PERMISSION_DENIED ? 'denied' : err.code === err.TIMEOUT ? 'timeout' : 'unavailable',
          gps: null,
        }),
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 30000 },
    );
  });
}

export function accuracyLabel(m: number): { label: string; tone: 'good' | 'fair' | 'poor' } {
  if (m <= 15) return { label: `±${Math.round(m)} m`, tone: 'good' };
  if (m <= 50) return { label: `±${Math.round(m)} m (fair)`, tone: 'fair' };
  return { label: `±${Math.round(m)} m — poor, do not rely on this position`, tone: 'poor' };
}
