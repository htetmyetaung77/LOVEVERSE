import { catalogs, t } from '@loveverse/i18n';
import { describe, expect, it, vi } from 'vitest';
import {
  createAuthClient,
  normalizeDailyPickActionResult,
  normalizeDailyPicks,
  splitCountdown,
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

const CONTRACT = {
  dateKey: '2026-12-15',
  refreshAt: '2026-12-16T00:00:00.000Z',
  secondsUntilRefresh: 7200,
  limit: 5,
  picks: [
    {
      id: 'pick1',
      candidate: {
        userId: 'u2',
        displayName: 'Thiri',
        age: 26,
        city: 'Yangon',
        bio: 'Coffee and books',
        photos: ['https://x/1.jpg'],
        interests: ['music'],
      },
      score: 0.92,
      action: null,
    },
  ],
};

describe('web Daily Picks normalizers', () => {
  it('normalizes the contract shape', () => {
    const picks = normalizeDailyPicks(CONTRACT);
    expect(picks.dateKey).toBe('2026-12-15');
    expect(picks.secondsUntilRefresh).toBe(7200);
    expect(picks.limit).toBe(5);
    expect(picks.picks[0].candidate.userId).toBe('u2');
    expect(picks.picks[0].candidate.photoUrl).toBe('https://x/1.jpg');
    expect(picks.picks[0].action).toBeNull();
  });

  it('tolerates wrapped variants and drops id-less picks', () => {
    const picks = normalizeDailyPicks({
      data: {
        picks: [
          { id: 'p1', userId: 'u9', displayName: 'Flat', action: 'SUPERLIKE' },
          { candidate: { displayName: 'No ids' } },
        ],
      },
    });
    expect(picks.picks).toHaveLength(1);
    expect(picks.picks[0].action).toBe('SUPER_LIKE');
    expect(normalizeDailyPicks(null).picks).toEqual([]);
  });

  it('action result surfaces match info defensively', () => {
    const result = normalizeDailyPickActionResult(
      { pick: { ...CONTRACT.picks[0], action: 'LIKE' }, matched: true, matchId: 'm1' },
      'LIKE',
    );
    expect(result.matched).toBe(true);
    expect(result.matchId).toBe('m1');
    expect(result.pick?.action).toBe('LIKE');
    expect(normalizeDailyPickActionResult({}, 'PASS').action).toBe('PASS');
  });

  it('splitCountdown clamps and splits', () => {
    expect(splitCountdown(3661)).toEqual({ hours: 1, minutes: 1, seconds: 1 });
    expect(splitCountdown(-1)).toEqual({ hours: 0, minutes: 0, seconds: 0 });
  });
});

describe('web Daily Picks client (mocked fetch)', () => {
  it('dailyPicks + action send bearer and contract body after login', async () => {
    const calls: { url: string; method?: string; auth?: string; body?: string }[] = [];
    const fetchFn = vi.fn(async (url: string, init: RequestInit = {}) => {
      calls.push({
        url,
        method: init.method,
        auth: (init.headers as Record<string, string>)?.Authorization,
        body: init.body as string,
      });
      if (url === '/auth/login') {
        return json(200, {
          user: { id: 'u1', email: 'a@b.co', role: 'USER' },
          tokens: { accessToken: 'acc', refreshToken: 'ref' },
        });
      }
      if (url === '/daily-picks') return json(200, CONTRACT);
      if (url === '/daily-picks/pick1/action') {
        return json(200, { matched: true, matchId: 'm1', conversationId: 'c1' });
      }
      return json(404, { message: 'nope' });
    });
    const client = createAuthClient({ fetchFn: fetchFn as never, storage: memoryStorage() });
    await client.login('a@b.co', 'password123');
    expect((await client.dailyPicks()).picks).toHaveLength(1);
    const result = await client.dailyPickAction('pick1', 'SUPER_LIKE');
    expect(result.matched).toBe(true);
    expect(calls[1].auth).toBe('Bearer acc');
    expect(calls[2].method).toBe('POST');
    expect(JSON.parse(calls[2].body!)).toEqual({ action: 'SUPER_LIKE' });
  });

  it('401 rotates the refresh token once then retries', async () => {
    let pickCalls = 0;
    const storage = memoryStorage({ 'loveverse.refreshToken': 'old-ref' });
    const fetchFn = vi.fn(async (url: string) => {
      if (url === '/auth/refresh') {
        return json(200, { accessToken: 'acc2', refreshToken: 'ref2' });
      }
      pickCalls++;
      return pickCalls === 1 ? json(401, { message: 'Unauthorized' }) : json(200, CONTRACT);
    });
    const client = createAuthClient({ fetchFn: fetchFn as never, storage });
    // Seed an access token via restore-like refresh, then expire it server-side.
    await client.refresh();
    expect((await client.dailyPicks()).picks).toHaveLength(1);
    expect(pickCalls).toBe(2);
  });
});

describe('web Daily Picks i18n', () => {
  it('dailyPicks.* keys have en/my parity and are non-empty', () => {
    const keys = (locale: 'en' | 'my') =>
      Object.keys(catalogs[locale])
        .filter((k) => k.startsWith('dailyPicks.'))
        .sort();
    expect(keys('en').length).toBeGreaterThanOrEqual(35);
    expect(keys('my')).toEqual(keys('en'));
    for (const key of keys('en')) {
      expect(t('en', key).trim(), key).not.toBe('');
      expect(t('my', key).trim(), key).not.toBe('');
    }
    expect(t('my', 'dailyPicks.nav')).not.toBe(t('en', 'dailyPicks.nav'));
    expect(t('en', 'dailyPicks.refreshIn')).toContain('{hours}');
  });
});
