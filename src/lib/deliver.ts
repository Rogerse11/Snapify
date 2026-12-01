import type { ExportPart } from '../services/backup/exporter';

/**
 * Ways to get a package OUT of the browser origin. None of these tell us where
 * the file ended up except the save picker (which we can read back).
 */

function asFile(part: ExportPart): File {
  const blob = part.data instanceof Blob ? part.data : new Blob([part.data as BlobPart]);
  return new File([blob], part.fileName, { type: 'application/zip' });
}

export function canShareFiles(part: ExportPart): boolean {
  try {
    return typeof navigator.share === 'function' && !!navigator.canShare?.({ files: [asFile(part)] });
  } catch {
    return false;
  }
}

/** iOS: opens the share sheet ("Save to Files" -> On My iPhone / iCloud Drive). Must run in a tap handler. */
export async function shareFile(part: ExportPart): Promise<'shared' | 'cancelled'> {
  try {
    await navigator.share({ files: [asFile(part)], title: part.fileName });
    return 'shared';
  } catch (err) {
    if ((err as Error).name === 'AbortError') return 'cancelled';
    throw err;
  }
}

export function downloadFile(part: ExportPart): void {
  const url = URL.createObjectURL(part.data instanceof Blob ? part.data : new Blob([part.data as BlobPart]));
  const a = document.createElement('a');
  a.href = url;
  a.download = part.fileName;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Keep the URL alive long enough for slow devices to start the download.
  setTimeout(() => URL.revokeObjectURL(url), 120_000);
}

type SaveHandle = { createWritable(): Promise<{ write(d: Blob): Promise<void>; close(): Promise<void> }>; getFile(): Promise<File> };

export function hasSavePicker(): boolean {
  return typeof (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker === 'function';
}

/**
 * Desktop Chromium: write to a user-chosen location, then READ IT BACK from
 * disk so the caller can verify the bytes independently.
 */
export async function saveWithPicker(part: ExportPart): Promise<File | 'cancelled'> {
  const picker = (window as unknown as { showSaveFilePicker: (o: unknown) => Promise<SaveHandle> }).showSaveFilePicker;
  let handle: SaveHandle;
  try {
    handle = await picker({
      suggestedName: part.fileName,
      types: [{ description: 'Photo log backup', accept: { 'application/zip': ['.photolog'] } }],
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') return 'cancelled';
    throw err;
  }
  const w = await handle.createWritable();
  await w.write(part.data instanceof Blob ? part.data : new Blob([part.data as BlobPart]));
  await w.close();
  return handle.getFile();
}
