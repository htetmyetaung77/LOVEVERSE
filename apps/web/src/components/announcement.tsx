'use client';

import { useEffect, useState } from 'react';
import {
  announcementDismissKey,
  announcementText,
  fetchCurrentAnnouncement,
  shouldShowAnnouncement,
  type Announcement,
} from '../lib/announcement';
import type { Locale } from '@loveverse/shared';

/**
 * Site-wide announcement banner, rendered by SiteShell (in the root layout)
 * under the header. Client-side fetch of GET /announcements/current,
 * language-aware, dismissible per announcement id (localStorage).
 */
export function AnnouncementBanner({
  locale,
  dismissLabel,
}: {
  locale: Locale;
  dismissLabel: string;
}) {
  const [announcement, setAnnouncement] = useState<Announcement | null>(null);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void fetchCurrentAnnouncement().then((ann) => {
      if (cancelled || !ann) return;
      let wasDismissed = false;
      try {
        wasDismissed = window.localStorage.getItem(announcementDismissKey(ann.id)) === '1';
      } catch {
        // Storage unavailable: show it; dismissal lasts for this page view.
      }
      if (shouldShowAnnouncement(ann, wasDismissed ? [ann.id] : [])) {
        setAnnouncement(ann);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!announcement || dismissed) return null;
  const { title, body } = announcementText(announcement, locale);
  if (!title && !body) return null;

  const dismiss = () => {
    setDismissed(true);
    try {
      window.localStorage.setItem(announcementDismissKey(announcement.id), '1');
    } catch {
      // Page-view-only dismissal is fine.
    }
  };

  return (
    <div className="announcement-banner" role="status">
      <div className="container announcement-inner">
        <span className="announcement-icon" aria-hidden="true">
          📣
        </span>
        <p className="announcement-text">
          {title ? <strong>{title}</strong> : null}
          {title && body ? ' ' : null}
          {body ? <span>{body}</span> : null}
        </p>
        <button
          type="button"
          className="announcement-dismiss"
          aria-label={dismissLabel}
          onClick={dismiss}
        >
          ✕
        </button>
      </div>
    </div>
  );
}
