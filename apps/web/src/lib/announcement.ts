/**
 * Public announcement banner data (GET /announcements/current, same origin).
 * Shapes are normalized defensively: { announcement: {...} | null } is the
 * contract, but a bare object / { data: ... } is tolerated so a backend
 * shape tweak never breaks the site chrome.
 */

export interface Announcement {
  id: string;
  titleMy: string | null;
  bodyMy: string | null;
  titleEn: string | null;
  bodyEn: string | null;
  published: boolean;
}

type Raw = Record<string, unknown>;

const asRecord = (v: unknown): Raw => (v && typeof v === 'object' ? (v as Raw) : {});
const asString = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() ? v : typeof v === 'number' ? String(v) : null;

function normalizeItem(v: unknown): Announcement | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const r = asRecord(v);
  const ann: Announcement = {
    id: asString(r.id) ?? '',
    titleMy: asString(r.titleMy),
    bodyMy: asString(r.bodyMy),
    titleEn: asString(r.titleEn),
    bodyEn: asString(r.bodyEn),
    published: r.published === true || r.published === 'true',
  };
  if (!ann.titleMy && !ann.bodyMy && !ann.titleEn && !ann.bodyEn) return null;
  return ann;
}

export function normalizeCurrentAnnouncement(payload: unknown): Announcement | null {
  if (!payload || typeof payload !== 'object') return null;
  const r = asRecord(payload);
  if ('announcement' in r) return normalizeItem(r.announcement);
  const inner = r.data ?? r.current;
  return normalizeItem(inner && typeof inner === 'object' ? inner : r);
}

/** Language-aware text, falling back to the other language. */
export function announcementText(
  ann: Announcement,
  locale: 'my' | 'en',
): { title: string; body: string } {
  const primary =
    locale === 'my'
      ? { title: ann.titleMy, body: ann.bodyMy }
      : { title: ann.titleEn, body: ann.bodyEn };
  const fallback =
    locale === 'my'
      ? { title: ann.titleEn, body: ann.bodyEn }
      : { title: ann.titleMy, body: ann.bodyMy };
  return {
    title: primary.title ?? fallback.title ?? '',
    body: primary.body ?? fallback.body ?? '',
  };
}

export const announcementDismissKey = (id: string): string =>
  `loveverse.announcement.dismissed.${id}`;

/** Banner logic: show only a published announcement not dismissed by id. */
export function shouldShowAnnouncement(
  ann: Announcement | null,
  dismissedIds: ReadonlySet<string> | readonly string[],
): ann is Announcement {
  if (!ann || !ann.published) return false;
  const dismissed = Array.isArray(dismissedIds)
    ? (dismissedIds as readonly string[]).includes(ann.id)
    : (dismissedIds as ReadonlySet<string>).has(ann.id);
  return !dismissed;
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** Fetch the current announcement; resolves null on 404/offline/bad shape. */
export async function fetchCurrentAnnouncement(
  fetchFn: FetchLike = (input, init) => fetch(input, init),
): Promise<Announcement | null> {
  try {
    const res = await fetchFn('/announcements/current');
    if (!res.ok) return null;
    return normalizeCurrentAnnouncement(await res.json().catch(() => null));
  } catch {
    return null;
  }
}
