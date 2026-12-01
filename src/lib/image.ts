import type { Thumbnailer } from '../services/photos';
import type { Renderer } from '../services/backup/exporter';
import { drawShapes } from '../annotations/render';

/**
 * Browser imaging (canvas). Decoding honours EXIF orientation, so stored
 * width/height and annotation coordinates refer to the orientation-corrected image.
 * HEIC decodes only where the browser supports it (Safari); elsewhere these
 * return null and the caller degrades gracefully.
 */

const THUMB_MAX = 480;
// iOS Safari canvas limit is ~16.7 MP; stay under it.
const MAX_RENDER_PIXELS = 16_000_000;

async function decode(data: ArrayBuffer, mimeType: string): Promise<ImageBitmap | HTMLImageElement | null> {
  const blob = new Blob([data], { type: mimeType });
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(blob, { imageOrientation: 'from-image' } as ImageBitmapOptions);
    } catch {
      /* fall through to <img> decode */
    }
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    return img;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function dims(src: ImageBitmap | HTMLImageElement) {
  return src instanceof HTMLImageElement ? { w: src.naturalWidth, h: src.naturalHeight } : { w: src.width, h: src.height };
}

function makeCanvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function toJpeg(c: HTMLCanvasElement, quality: number): Promise<ArrayBuffer | null> {
  return new Promise((resolve) => {
    c.toBlob(
      async (b) => {
        resolve(b ? await b.arrayBuffer() : null);
        // free canvas memory promptly on iOS
        c.width = 0;
        c.height = 0;
      },
      'image/jpeg',
      quality,
    );
  });
}

export const browserThumbnailer: Thumbnailer = async (data, mimeType) => {
  const src = await decode(data, mimeType);
  if (!src) return null;
  const { w, h } = dims(src);
  const scale = Math.min(1, THUMB_MAX / Math.max(w, h));
  const c = makeCanvas(Math.round(w * scale), Math.round(h * scale));
  c.getContext('2d')!.drawImage(src, 0, 0, c.width, c.height);
  if ('close' in src) src.close();
  const out = await toJpeg(c, 0.8);
  return out ? { data: out, mimeType: 'image/jpeg', width: w, height: h } : null;
};

export const browserRenderer: Renderer = async (data, mimeType, shapes) => {
  const src = await decode(data, mimeType);
  if (!src) return null;
  const { w, h } = dims(src);
  const scale = Math.min(1, Math.sqrt(MAX_RENDER_PIXELS / (w * h)));
  const c = makeCanvas(Math.round(w * scale), Math.round(h * scale));
  const ctx = c.getContext('2d')!;
  ctx.drawImage(src, 0, 0, c.width, c.height);
  if ('close' in src) src.close();
  drawShapes(ctx, shapes, c.width, c.height);
  return toJpeg(c, 0.92);
};
