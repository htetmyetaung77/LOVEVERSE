import { describe, expect, it, vi } from 'vitest';
import { catalogs, t } from '@loveverse/i18n';
import {
  ApiClient,
  ApiError,
  asArray,
  normalizeCompletion,
  normalizeConversations,
  normalizeDiscover,
  normalizeMatches,
  normalizeMessages,
  normalizeProfile,
} from '../src/api';
import { initTelegram, telegramLanguage, type TelegramWebApp } from '../src/telegram';

function fakeStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('ApiClient (mocked fetch)', () => {
  it('telegramLogin stores tokens and me() sends bearer', async () => {
    const calls: { url: string; auth?: string }[] = [];
    const fetchFn = vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, auth: (init.headers as Record<string, string>).authorization });
      if (url.endsWith('/auth/telegram')) {
        return json(200, {
          user: { id: 'u1', email: null, role: 'USER', emailVerified: null },
          tokens: { accessToken: 'acc', refreshToken: 'ref' },
        });
      }
      return json(200, { user: { id: 'u1', email: null, role: 'USER', emailVerified: null } });
    });
    const api = new ApiClient('https://api.example', fetchFn as never, fakeStorage());
    const user = await api.telegramLogin('init-data');
    expect(user.id).toBe('u1');
    await api.me();
    expect(calls[1].auth).toBe('Bearer acc');
  });

  it('401 triggers one refresh rotation then retries', async () => {
    let meCalls = 0;
    const storage = fakeStorage();
    storage.setItem('loveverse.refreshToken', 'old-ref');
    const fetchFn = vi.fn(async (url: string) => {
      if (url.endsWith('/auth/refresh')) {
        return json(200, { tokens: { accessToken: 'acc2', refreshToken: 'ref2' } });
      }
      meCalls++;
      return meCalls === 1
        ? json(401, { message: 'Unauthorized' })
        : json(200, { user: { id: 'u1', email: null, role: 'USER', emailVerified: null } });
    });
    const api = new ApiClient('https://api.example', fetchFn as never, storage);
    expect((await api.me()).id).toBe('u1');
    expect(storage.getItem('loveverse.refreshToken')).toBe('ref2');
  });

  it('default fetchFn calls global fetch (no Illegal invocation)', async () => {
    // Simulate browser fetch which throws when called unbound.
    const browserFetch = vi.fn(function (this: unknown, url: string) {
      if (this !== undefined && this !== globalThis) {
        throw new TypeError('Illegal invocation');
      }
      return Promise.resolve(
        json(200, { user: { id: 'u1', email: null, role: 'USER', emailVerified: null } }),
      );
    });
    vi.stubGlobal('fetch', browserFetch);
    try {
      const api = new ApiClient('https://api.example', undefined, fakeStorage());
      expect((await api.me()).id).toBe('u1');
      expect(browserFetch).toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('network failure and DOB-required surface as ApiError', async () => {
    const down = new ApiClient(
      'https://api.example',
      vi.fn(async () => {
        throw new Error('down');
      }) as never,
      fakeStorage(),
    );
    await expect(down.me()).rejects.toMatchObject({ status: 0 });
    const dob = new ApiClient(
      'https://api.example',
      vi.fn(async () => json(400, { message: 'dateOfBirth is required (18+ only)' })) as never,
      fakeStorage(),
    );
    await expect(dob.telegramLogin('x')).rejects.toBeInstanceOf(ApiError);
    await expect(dob.telegramLogin('x')).rejects.toMatchObject({ status: 400 });
  });
});

describe('Telegram init + i18n', () => {
  it('initTelegram calls ready/expand and returns initData', () => {
    const ready = vi.fn();
    const expand = vi.fn();
    const webApp = {
      initData: 'signed-data',
      initDataUnsafe: { user: { language_code: 'my' } },
      safeAreaInset: { top: 10, bottom: 20, left: 0, right: 0 },
      ready,
      expand,
      onEvent: vi.fn(),
      offEvent: vi.fn(),
    } as unknown as TelegramWebApp;
    const style = { setProperty: vi.fn() };
    const win = {
      Telegram: { WebApp: webApp },
      document: { documentElement: { style } },
    } as unknown as Window;
    const { initData } = initTelegram(win);
    expect(ready).toHaveBeenCalled();
    expect(expand).toHaveBeenCalled();
    expect(initData).toBe('signed-data');
    expect(style.setProperty).toHaveBeenCalledWith('--safe-top', '10px');
    expect(telegramLanguage(webApp)).toBe('my');
  });

  it('no Telegram -> empty initData; language switching my/en', () => {
    expect(initTelegram({} as Window).initData).toBe('');
    expect(t('my', 'app.nav.home')).toBe('ပင်မ');
    expect(t('en', 'app.nav.home')).toBe('Home');
    expect(t('my', 'bot.welcome')).toContain('LOVEVERSE');
    expect(t('en', 'bot.welcome')).toContain('Welcome');
  });
});

describe('Phase 5 API methods (mocked fetch)', () => {
  function recordingApi(handler: (url: string, init: RequestInit) => Response) {
    const calls: { url: string; method: string; body: unknown }[] = [];
    const fetchFn = vi.fn(async (url: string, init: RequestInit = {}) => {
      calls.push({
        url,
        method: init.method ?? 'GET',
        body: init.body ? JSON.parse(init.body as string) : undefined,
      });
      return handler(url, init);
    });
    return { api: new ApiClient('https://api.example', fetchFn as never, fakeStorage()), calls };
  }

  it('profile GET/PATCH hit /profile/me and normalize completion + photos', async () => {
    const { api, calls } = recordingApi(() =>
      json(200, {
        profile: {
          displayName: 'Thiri',
          bio: 'hi',
          gender: 'FEMALE',
          lookingFor: 'MALE',
          interests: ['Music'],
          city: 'Yangon',
          countryCode: 'MM',
          photos: ['https://img.example/a.jpg'],
          completion: 0.75,
        },
      }),
    );
    const profile = await api.getProfile();
    expect(profile.displayName).toBe('Thiri');
    expect(profile.photoUrl).toBe('https://img.example/a.jpg');
    expect(profile.completion).toBe(75);
    await api.updateProfile({ displayName: 'Thiri', city: 'Mandalay' });
    expect(calls[0]).toMatchObject({ url: 'https://api.example/profile/me', method: 'GET' });
    expect(calls[1]).toMatchObject({
      method: 'PATCH',
      body: { displayName: 'Thiri', city: 'Mandalay' },
    });
  });

  it('discover + swipe send contract bodies and surface a match', async () => {
    const { api, calls } = recordingApi((url) =>
      url.endsWith('/discover')
        ? json(200, {
            items: [
              { id: 'u2', displayName: 'Aung', age: 26, city: 'Yangon', interests: ['Travel'] },
              { displayName: 'No id — dropped' },
            ],
          })
        : json(200, { matched: true, matchId: 'm1', conversationId: 'c1' }),
    );
    const found = await api.discover();
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ id: 'u2', age: 26, photoUrl: null, photos: [] });
    const result = await api.swipe('u2', 'SUPERLIKE');
    expect(result).toEqual({ matched: true, matchId: 'm1', conversationId: 'c1' });
    expect(calls[1]).toMatchObject({
      url: 'https://api.example/swipes',
      method: 'POST',
      body: { targetId: 'u2', action: 'SUPERLIKE' },
    });
  });

  it('matches, conversations, messages and send use contract paths', async () => {
    const { api, calls } = recordingApi((url, init) => {
      if (url.endsWith('/matches')) {
        return json(200, [
          {
            id: 'm1',
            user: { id: 'u2', displayName: 'Aung', photoUrl: null },
            conversationId: 'c1',
            createdAt: '2026-12-14T00:00:00Z',
          },
        ]);
      }
      if (url.endsWith('/conversations')) {
        return json(200, {
          items: [
            {
              id: 'c1',
              otherUser: { id: 'u2', displayName: 'Aung' },
              lastMessage: { body: 'hello', createdAt: '2026-12-14T01:00:00Z' },
              updatedAt: '2026-12-14T01:00:00Z',
            },
          ],
        });
      }
      if (init.method === 'POST') {
        return json(201, {
          id: 'msg2',
          senderId: 'me',
          body: 'hi back',
          createdAt: '2026-12-14T02:00:00Z',
        });
      }
      return json(200, { items: [{ id: 'msg1', senderId: 'u2', body: 'hello', createdAt: null }] });
    });
    expect((await api.matches())[0].conversationId).toBe('c1');
    const convs = await api.conversations();
    expect(convs[0].lastMessage).toBe('hello');
    expect((await api.messages('c 1'))[0].body).toBe('hello');
    expect(calls.at(-1)?.url).toBe('https://api.example/conversations/c%201/messages');
    const sent = await api.sendMessage('c1', 'hi back');
    expect(sent?.id).toBe('msg2');
    expect(calls.at(-1)).toMatchObject({ method: 'POST', body: { body: 'hi back' } });
  });

  it('block and report post contract bodies (details omitted when blank)', async () => {
    const { api, calls } = recordingApi(() => json(201, {}));
    await api.block('u2');
    await api.report('u3', 'spam');
    await api.report('u4', 'fake', '  stolen photos  ');
    expect(calls[0]).toMatchObject({ url: 'https://api.example/blocks', body: { userId: 'u2' } });
    expect(calls[1]).toMatchObject({
      url: 'https://api.example/reports',
      body: { userId: 'u3', reason: 'spam' },
    });
    expect(calls[2].body).toEqual({ userId: 'u4', reason: 'fake', details: 'stolen photos' });
  });

  it('normalizers tolerate array and wrapped shape variations', () => {
    expect(asArray([1, 2])).toEqual([1, 2]);
    expect(asArray({ items: [1] })).toEqual([1]);
    expect(asArray({ data: [2] })).toEqual([2]);
    expect(asArray(null)).toEqual([]);
    expect(normalizeCompletion(0.5)).toBe(50);
    expect(normalizeCompletion(80)).toBe(80);
    expect(normalizeCompletion(140)).toBe(100);
    expect(normalizeCompletion(undefined)).toBeNull();
    expect(normalizeProfile({ displayName: 'X', completion: 40 }).completion).toBe(40);
    expect(normalizeDiscover([{ userId: 'u9', displayName: 'Y' }])[0].id).toBe('u9');
    expect(normalizeMatches({ matches: [{ id: 'm', otherUser: { id: 'u' } }] })[0].user.id).toBe(
      'u',
    );
    expect(
      normalizeConversations([{ id: 'c', user: { id: 'u' }, lastMessage: 'hey' }])[0],
    ).toMatchObject({
      lastMessage: 'hey',
      otherUser: { id: 'u' },
    });
    expect(
      normalizeMessages({ messages: [{ id: '1', sender: { id: 'u' }, body: 'yo' }] })[0].senderId,
    ).toBe('u');
  });
});

describe('Phase 5 i18n', () => {
  it('en and my catalogs have identical, non-empty keys', () => {
    expect(Object.keys(catalogs.my).sort()).toEqual(Object.keys(catalogs.en).sort());
    for (const locale of ['en', 'my'] as const) {
      for (const [key, value] of Object.entries(catalogs[locale])) {
        expect(value.trim(), `${locale}:${key}`).not.toBe('');
        expect(value, `${locale}:${key}`).not.toBe(key);
      }
    }
  });

  it('Phase 5 UI strings exist in Myanmar and English', () => {
    const keys = [
      'app.nav.discover',
      'app.nav.matches',
      'app.chat.subtitle',
      'app.profile.title',
      'app.discover.emptyTitle',
      'app.discover.matchTitle',
      'app.matches.emptyTitle',
      'app.chat.placeholder',
      'app.profile.save',
      'app.profile.completion',
      'app.premium.betaNote',
      'app.safety.report',
      'app.safety.block',
    ];
    for (const key of keys) {
      expect(t('en', key)).not.toBe(key);
      expect(t('my', key)).not.toBe(key);
      expect(t('my', key)).not.toBe(t('en', key));
    }
    expect(t('en', 'app.premium.betaNote')).toContain('free beta');
  });
});
