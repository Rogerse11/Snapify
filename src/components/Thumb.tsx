import type { Photo } from '../db/types';
import { useBlobUrl } from '../hooks/useBlobUrl';

export function Thumb({ photo, className = '' }: { photo: Photo; className?: string }) {
  const { url, ref } = useBlobUrl(photo.thumbnailBlobId, { lazy: true });
  return (
    <div ref={ref as React.Ref<HTMLDivElement>} className={`relative overflow-hidden bg-slate-200 dark:bg-navy-800 ${className}`}>
      {url ? (
        <img src={url} alt={photo.description || `Photo ${photo.order}`} className="h-full w-full object-cover" loading="lazy" decoding="async" />
      ) : (
        <div className="flex h-full w-full items-center justify-center text-xs font-semibold text-slate-500">
          {photo.integrity === 'missing_original' ? 'Missing' : photo.mimeType.replace('image/', '').toUpperCase()}
        </div>
      )}
      {photo.integrity !== 'ok' && <span className="badge absolute left-1 top-1 bg-red-600 text-white">!</span>}
      {photo.annotationId && <span className="badge absolute right-1 top-1 bg-brand-600 text-white">A</span>}
    </div>
  );
}
