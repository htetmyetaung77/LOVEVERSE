import { catalogs, t } from '@loveverse/i18n';
import { describe, expect, it, vi } from 'vitest';
import {
  createAuthClient,
  isProtectedPhotoPath,
  normalizeStoriesFeed,
  normalizeStoryReaction,
  normalizeStoryViewers,
  storyMediaPath,
  storyTimeLabel,
} from '../src/lib/auth';

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  };
}

const json = (status: number, body: unknown): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  }) as Response;

const FEED = {
  groups: [
    {
      author: { id: 'u1', displayName: 'Me', photoUrl: '/profile/photos/me' },
      isOwn: true,
      hasUnviewed: false,
      stories: [
        {
          id: 's1',
          type: 'TEXT',
          text: 'Hello Yangon',
          bgColor: '#8b5cf6',
          photoUrl: null,
          createdAt: '2026-12-15T00:00:00.000Z',
          expiresAt: '2026-12-16T00:00:00.000Z',
          viewCount: 3,
          reactionCount: 1,
          reactedByMe: false,
          viewedByMe: true,
          author: { id: 'u1', displayName: 'Me', photoUrl: '/profile/photos/me' },
        },
      ],
    },
    {
      author: { id: 'u2', displayName: 'Thiri', photoUrl: null },
      isOwn: false,
      hasUnviewed: true,
      stories: [
        {
          id: 's2',
          type: 'PHOTO',
          text: 'Sunset',
          bgColor: null,
          photoUrl: '/stories/media/key2',
          createdAt: '2026-12-15T01:00:00.000Z',
          expiresAt: '2026-12-16T01:00:00.000Z',
          viewCount: 0,
          reactionCount: 2,
          reactedByMe: true,
          viewedByMe: false,
          author: { id: 'u2', displayName: 'Thiri', photoUrl: null },
        },
      ],
    },
  ],
  nextCursor: null,
};

describe('web Stories normalizers', () => {
  it('normalizes the feed contract', () => {
    const feed = normalizeStoriesFeed(FEED);
    expect(feed.groups).toHaveLength(2);
    expect(feed.groups[0].isOwn).toBe(true);
    expect(feed.groups[1].stories[0]).toMatchObject({
      type: 'PHOTO',
      photoUrl: '/stories/media/key2',
      text: 'Sunset',
      reactedByMe: true,
    });
    expect(normalizeStoriesFeed(null)).toEqual({ groups: [], nextCursor: null });
  });

  it('tolerates caption/mediaKey variants; media path is auth-protected', () => {
    const feed = normalizeStoriesFeed({
      groups: [
        {
          author: { id: 'u3', displayName: 'Aye' },
          stories: [{ id: 's3', type: 'PHOTO', caption: 'Hi', mediaKey: 'k3' }],
        },
      ],
    });
    expect(feed.groups[0].stories[0].photoUrl).toBe('/stories/media/k3');
    expect(feed.groups[0].hasUnviewed).toBe(true);
    expect(storyMediaPath('bare-key')).toBe('/stories/media/bare-key');
    expect(isProtectedPhotoPath('/stories/media/key2')).toBe(true);
    expect(isProtectedPhotoPath('/profile/photos/me')).toBe(true);
  });

  it('normalizes viewers/reaction and time labels', () => {
    expect(
      normalizeStoryViewers({
        viewCount: 1,
        viewers: [
          { id: 'u2', displayName: 'Thiri', viewedAt: '2026-12-15T02:00:00Z', reacted: true },
        ],
      }).viewers[0],
    ).toMatchObject({ id: 'u2', reacted: true });
    expect(normalizeStoryReaction({ reacted: false, reactionCount: 0 })).toEqual({
      reacted: false,
      reactionCount: 0,
    });
    const now = Date.parse('2026-12-15T12:00:00Z');
    expect(storyTimeLabel((k) => t('en', k), '2026-12-15T11:00:00Z', now)).toBe('1h ago');
  });
});

describe('web Stories client (mocked fetch)', () => {
  it('feed/create/view/react/viewers/report/delete send bearer + contract bodies', async () => {
    const calls: { url: string; method?: string; auth?: string; body?: string }[] = [];
    const fetchFn = vi.fn(async (url: string, init: RequestInit = {}) => {
      calls.push({
        url,
        method: init.method ?? 'GET',
        auth: (init.headers as Record<string, string>)?.Authorization,
        body: init.body as string | undefined,
      });
      if (url === '/auth/login') {
        return json(200, {
          user: { id: 'u1', email: 'a@b.co', role: 'USER' },
          tokens: { accessToken: 'acc', refreshToken: 'ref' },
        });
      }
      if (url === '/stories/feed') return json(200, FEED);
      if (url === '/stories') return json(201, { story: FEED.groups[0].stories[0] });
      if (url.endsWith('/react')) return json(200, { reacted: true, reactionCount: 3 });
      if (url.endsWith('/viewers')) return json(200, { viewCount: 1, viewers: [] });
      return json(200, {});
    });
    const client = createAuthClient({ fetchFn: fetchFn as never, storage: memoryStorage() });
    await client.login('a@b.co', 'password123');

    expect((await client.storiesFeed()).groups).toHaveLength(2);
    expect((await client.createStory({ type: 'TEXT', text: 'Hi', bgColor: '#ff4d8d' }))?.id).toBe(
      's1',
    );
    const file = new Blob([new Uint8Array([104, 105])], { type: 'image/png' });
    await client.createPhotoStory(file, 'Caption');
    await client.viewStory('s2');
    expect(await client.reactStory('s2')).toEqual({ reacted: true, reactionCount: 3 });
    expect((await client.storyViewers('s1')).viewCount).toBe(1);
    await client.reportStory('s2', 'inappropriate');
    await client.deleteStory('s1');

    expect(calls.slice(1).map((c) => `${c.method} ${c.url}`)).toEqual([
      'GET /stories/feed',
      'POST /stories',
      'POST /stories',
      'POST /stories/s2/view',
      'POST /stories/s2/react',
      'GET /stories/s1/viewers',
      'POST /stories/s2/report',
      'DELETE /stories/s1',
    ]);
    expect(JSON.parse(calls[2].body!)).toEqual({ type: 'TEXT', text: 'Hi', bgColor: '#ff4d8d' });
    expect(JSON.parse(calls[3].body!)).toEqual({
      type: 'PHOTO',
      imageBase64: 'aGk=',
      caption: 'Caption',
    });
    expect(JSON.parse(calls[7].body!)).toEqual({ reason: 'inappropriate' });
    expect(
      calls.slice(1).every((c) => c.auth === calls[1].auth && c.auth?.startsWith('Bearer ')),
    ).toBe(true);
  });

  it('story media resolves via auth blob fetch, cached', async () => {
    const createObjectURL = vi.fn(() => 'blob:story-media');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() }));
    try {
      let mediaCalls = 0;
      const fetchFn = vi.fn(async (url: string) => {
        if (url === '/auth/login') {
          return json(200, {
            user: { id: 'u1', email: 'a@b.co', role: 'USER' },
            tokens: { accessToken: 'acc', refreshToken: 'ref' },
          });
        }
        mediaCalls++;
        return {
          ok: true,
          status: 200,
          json: () => Promise.resolve({}),
          blob: () => Promise.resolve(new Blob(['jpeg'], { type: 'image/jpeg' })),
        } as Response;
      });
      const client = createAuthClient({ fetchFn: fetchFn as never, storage: memoryStorage() });
      await client.login('a@b.co', 'password123');
      expect(await client.resolvePhotoSrc('/stories/media/key2')).toBe('blob:story-media');
      expect(await client.resolvePhotoSrc('/stories/media/key2')).toBe('blob:story-media');
      expect(mediaCalls).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('web Stories i18n', () => {
  it('stories.* keys have en/my parity and are non-empty', () => {
    const keys = (locale: 'en' | 'my') =>
      Object.keys(catalogs[locale])
        .filter((k) => k.startsWith('stories.'))
        .sort();
    expect(keys('en').length).toBeGreaterThanOrEqual(60);
    expect(keys('my')).toEqual(keys('en'));
    for (const key of keys('en')) {
      expect(t('en', key).trim(), key).not.toBe('');
      expect(t('my', key).trim(), key).not.toBe('');
    }
    expect(t('my', 'stories.title')).toBe('Stories');
    expect(t('en', 'stories.viewStory')).toContain('{name}');
  });
});
