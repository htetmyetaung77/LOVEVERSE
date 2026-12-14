import { describe, expect, it, vi } from 'vitest';
import {
  announcementDismissKey,
  announcementText,
  fetchCurrentAnnouncement,
  normalizeCurrentAnnouncement,
  shouldShowAnnouncement,
} from '../src/lib/announcement';

const ANN = {
  id: 'a1',
  titleMy: 'မြန်မာ ခေါင်းစဉ်',
  bodyMy: 'မြန်မာ အကြောင်းအရာ',
  titleEn: 'Hello',
  bodyEn: 'Body',
  published: true,
};

describe('announcement normalizer + banner logic', () => {
  it('handles contract, null, bare and empty shapes', () => {
    expect(normalizeCurrentAnnouncement({ announcement: ANN })).toMatchObject({ id: 'a1' });
    expect(normalizeCurrentAnnouncement({ announcement: null })).toBeNull();
    expect(normalizeCurrentAnnouncement(ANN)).toMatchObject({ id: 'a1', published: true });
    expect(normalizeCurrentAnnouncement({ data: ANN })).toMatchObject({ id: 'a1' });
    expect(normalizeCurrentAnnouncement({ announcement: { id: 'x' } })).toBeNull();
    expect(normalizeCurrentAnnouncement(null)).toBeNull();
    expect(normalizeCurrentAnnouncement({})).toBeNull();
  });

  it('shows only published, non-dismissed announcements', () => {
    const ann = normalizeCurrentAnnouncement({ announcement: ANN })!;
    expect(shouldShowAnnouncement(ann, [])).toBe(true);
    expect(shouldShowAnnouncement(ann, ['a1'])).toBe(false);
    expect(shouldShowAnnouncement(ann, new Set(['a1']))).toBe(false);
    expect(shouldShowAnnouncement({ ...ann, published: false }, [])).toBe(false);
    expect(shouldShowAnnouncement(null, [])).toBe(false);
    expect(announcementDismissKey('a1')).toBe('loveverse.announcement.dismissed.a1');
  });

  it('picks language-aware text with fallback to the other language', () => {
    const ann = normalizeCurrentAnnouncement({ announcement: ANN })!;
    expect(announcementText(ann, 'my').title).toBe('မြန်မာ ခေါင်းစဉ်');
    expect(announcementText(ann, 'en')).toEqual({ title: 'Hello', body: 'Body' });
    expect(announcementText({ ...ann, titleMy: null, bodyMy: null }, 'my')).toEqual({
      title: 'Hello',
      body: 'Body',
    });
  });

  it('fetches /announcements/current and resolves null on 404/offline', async () => {
    const ok = vi.fn(
      async () =>
        new Response(JSON.stringify({ announcement: ANN }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    );
    expect((await fetchCurrentAnnouncement(ok))?.id).toBe('a1');
    expect(ok).toHaveBeenCalledWith('/announcements/current');

    const missing = vi.fn(async () => new Response('{}', { status: 404 }));
    expect(await fetchCurrentAnnouncement(missing)).toBeNull();

    const offline = vi.fn(async () => {
      throw new Error('offline');
    });
    expect(await fetchCurrentAnnouncement(offline)).toBeNull();
  });
});
