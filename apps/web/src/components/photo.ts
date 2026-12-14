'use client';

import { useEffect, useState } from 'react';
import { authClient, isDirectPhotoSrc } from '../lib/auth';

/**
 * Resolve a profile photo value to an <img>-loadable src.
 *
 * External URLs render immediately; protected `/profile/photos/<key>` paths
 * are fetched with auth (authClient.resolvePhotoSrc) and swapped in as
 * object URLs once loaded. Returns null while loading or when there is no
 * photo, so callers show their placeholder.
 */
export function usePhotoSrc(photoUrl: string | null | undefined): string | null {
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
    void authClient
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
  }, [photoUrl]);

  return src;
}
