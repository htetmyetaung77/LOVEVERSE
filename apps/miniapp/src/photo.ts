import { useEffect, useState } from 'react';
import { isDirectPhotoSrc, type ApiClient } from './api';

/**
 * Resolve a profile photo value to an <img>-loadable src.
 *
 * External URLs render immediately; protected `/profile/photos/<key>` paths
 * are fetched with auth (ApiClient.resolvePhotoSrc) and
 * swapped in as object URLs once loaded. Returns null while loading or when
 * there is no photo, so callers show their placeholder.
 */
export function usePhotoSrc(api: ApiClient, photoUrl: string | null | undefined): string | null {
  const [src, setSrc] = useState<string | null>(() =>
    photoUrl && isDirectPhotoSrc(photoUrl) ? photoUrl.trim() : null,
  );

  useEffect(() => {
    let cancelled = false;
    if (!photoUrl?.trim()) {
      setSrc(null);
      return;
    }
    if (isDirectPhotoSrc(photoUrl)) {
      setSrc(photoUrl.trim());
      return;
    }
    setSrc(null);
    void api
      .resolvePhotoSrc(photoUrl)
      .then((resolved) => {
        if (!cancelled) setSrc(resolved);
      })
      .catch(() => {
        if (!cancelled) setSrc(null);
      });
    return () => {
      cancelled = true;
    };
  }, [api, photoUrl]);

  return src;
}
