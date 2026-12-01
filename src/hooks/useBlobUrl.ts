import { useEffect, useRef, useState } from 'react';
import { getBlob } from '../services/photos';

/**
 * Object URL for a stored blob, created only when the element is visible and
 * revoked on unmount. Object URLs are for rendering only - never storage.
 */
export function useBlobUrl(blobId: string | null | undefined, opts: { lazy?: boolean } = {}) {
  const [url, setUrl] = useState<string | null>(null);
  const [visible, setVisible] = useState(!opts.lazy);
  const ref = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!opts.lazy || visible || !ref.current) return;
    const el = ref.current;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          io.disconnect();
        }
      },
      { rootMargin: '400px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [opts.lazy, visible]);

  useEffect(() => {
    if (!visible || !blobId) return;
    let cancelled = false;
    let created: string | null = null;
    void getBlob(blobId).then((b) => {
      if (cancelled || !b) return;
      created = URL.createObjectURL(new Blob([b.data], { type: b.mimeType }));
      setUrl(created);
    });
    return () => {
      cancelled = true;
      if (created) URL.revokeObjectURL(created);
      setUrl(null);
    };
  }, [blobId, visible]);

  return { url, ref };
}
