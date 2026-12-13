import { describe, expect, it, vi } from 'vitest';
import { t } from '@loveverse/i18n';
import { ApiClient, ApiError } from '../src/api';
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
