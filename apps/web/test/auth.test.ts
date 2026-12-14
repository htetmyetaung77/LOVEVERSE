import { describe, expect, it, vi } from 'vitest';
import {
  AuthError,
  REFRESH_KEY,
  createAuthClient,
  isAdult,
  validateFeedback,
  validateLogin,
  validateRegister,
} from '../src/lib/auth';

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
    map,
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  } as Response;
}

const USER = { id: 'u1', email: 'thiri@example.com', role: 'USER', emailVerified: false };
const TOKENS = { accessToken: 'access-1', refreshToken: 'refresh-1', tokenType: 'Bearer' };

describe('isAdult', () => {
  const now = new Date(2026, 11, 14); // 2026-12-14 local

  it('accepts someone who turns 18 today', () => {
    expect(isAdult('2008-12-14', now)).toBe(true);
  });

  it('rejects someone who turns 18 tomorrow', () => {
    expect(isAdult('2008-12-15', now)).toBe(false);
  });

  it('accepts clearly adult and rejects clearly underage dates', () => {
    expect(isAdult('2000-01-01', now)).toBe(true);
    expect(isAdult('2015-06-01', now)).toBe(false);
  });

  it('rejects invalid, overflow and future dates', () => {
    expect(isAdult('', now)).toBe(false);
    expect(isAdult('not-a-date', now)).toBe(false);
    expect(isAdult('2000-02-30', now)).toBe(false);
    expect(isAdult('2999-01-01', now)).toBe(false);
  });
});

describe('validation', () => {
  it('validates login input', () => {
    expect(validateLogin('thiri@example.com', 'secret')).toEqual([]);
    expect(validateLogin('nope', '')).toEqual(['email', 'password']);
  });

  it('validates register input including password length and 18+', () => {
    const now = new Date(2026, 11, 14);
    expect(
      validateRegister({ email: 'a@b.co', password: 'longenough', dateOfBirth: '2008-12-14' }, now),
    ).toEqual([]);
    expect(
      validateRegister({ email: 'bad', password: 'short', dateOfBirth: '2012-01-01' }, now),
    ).toEqual(['email', 'passwordShort', 'underage']);
    expect(
      validateRegister({ email: 'a@b.co', password: 'longenough', dateOfBirth: '' }, now),
    ).toEqual(['dob']);
  });

  it('validates feedback message length', () => {
    expect(validateFeedback('  ')).toBe('required');
    expect(validateFeedback('x'.repeat(1001))).toBe('tooLong');
    expect(validateFeedback('Great app')).toBeNull();
  });
});

describe('auth client requests', () => {
  it('logs in with the exact request shape and stores only the refresh token', async () => {
    const fetchFn = vi.fn(async () => jsonResponse(200, { user: USER, tokens: TOKENS }));
    const storage = memoryStorage();
    const client = createAuthClient({ fetchFn, storage });

    const user = await client.login('  thiri@example.com ', 'secret123');

    expect(user).toEqual(USER);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/auth/login');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({
      email: 'thiri@example.com',
      password: 'secret123',
    });
    expect(client.getAccessToken()).toBe('access-1');
    expect(storage.map.get(REFRESH_KEY)).toBe('refresh-1');
    expect([...storage.map.values()]).not.toContain('access-1');
  });

  it('registers, omitting a blank displayName and including a real one', async () => {
    const fetchFn = vi.fn(async () => jsonResponse(201, { user: USER, tokens: TOKENS }));
    const client = createAuthClient({ fetchFn, storage: memoryStorage() });

    await client.register({
      email: 'a@b.co',
      password: 'longenough',
      dateOfBirth: '2000-05-01',
      displayName: '  ',
    });
    await client.register({
      email: 'a@b.co',
      password: 'longenough',
      dateOfBirth: '2000-05-01',
      displayName: ' Thiri ',
    });

    const bodies = fetchFn.mock.calls.map((call) =>
      JSON.parse((call as unknown as [string, RequestInit])[1].body as string),
    );
    expect(bodies[0]).toEqual({
      email: 'a@b.co',
      password: 'longenough',
      dateOfBirth: '2000-05-01',
    });
    expect(bodies[1]).toEqual({
      email: 'a@b.co',
      password: 'longenough',
      dateOfBirth: '2000-05-01',
      displayName: 'Thiri',
    });
    expect((fetchFn.mock.calls[0] as unknown as [string])[0]).toBe('/auth/register');
  });

  it('restores a session via refresh rotation then /auth/me with Bearer', async () => {
    const rotated = { accessToken: 'access-2', refreshToken: 'refresh-2' };
    const fetchFn = vi.fn(async (url: string) =>
      url === '/auth/refresh' ? jsonResponse(200, rotated) : jsonResponse(200, { user: USER }),
    );
    const storage = memoryStorage({ [REFRESH_KEY]: 'refresh-1' });
    const client = createAuthClient({ fetchFn, storage });

    const [first, second] = await Promise.all([client.restore(), client.restore()]);

    expect(first).toEqual(USER);
    expect(second).toEqual(USER);
    // Concurrent restores share a single rotation (reuse revokes all sessions).
    expect(fetchFn).toHaveBeenCalledTimes(2);
    const refreshInit = (fetchFn.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(JSON.parse(refreshInit.body as string)).toEqual({ refreshToken: 'refresh-1' });
    const meCall = fetchFn.mock.calls[1] as unknown as [string, RequestInit];
    expect(meCall[0]).toBe('/auth/me');
    expect((meCall[1].headers as Record<string, string>).Authorization).toBe('Bearer access-2');
    expect(storage.map.get(REFRESH_KEY)).toBe('refresh-2');
    expect(client.getAccessToken()).toBe('access-2');
  });

  it('restore resolves null and clears storage when refresh is rejected', async () => {
    const fetchFn = vi.fn(async () => jsonResponse(401, { message: 'Invalid refresh token' }));
    const storage = memoryStorage({ [REFRESH_KEY]: 'stale' });
    const client = createAuthClient({ fetchFn, storage });

    await expect(client.restore()).resolves.toBeNull();
    expect(storage.map.has(REFRESH_KEY)).toBe(false);
    expect(client.getUser()).toBeNull();
  });

  it('logout revokes the refresh token and clears local state', async () => {
    const fetchFn = vi.fn(async (url: string) =>
      url === '/auth/login'
        ? jsonResponse(200, { user: USER, tokens: TOKENS })
        : jsonResponse(200, { message: 'Signed out.' }),
    );
    const storage = memoryStorage();
    const client = createAuthClient({ fetchFn, storage });
    await client.login('thiri@example.com', 'secret123');

    await client.logout();

    const logoutCall = fetchFn.mock.calls[1] as unknown as [string, RequestInit];
    expect(logoutCall[0]).toBe('/auth/logout');
    expect(JSON.parse(logoutCall[1].body as string)).toEqual({ refreshToken: 'refresh-1' });
    expect(client.getAccessToken()).toBeNull();
    expect(client.getUser()).toBeNull();
    expect(storage.map.has(REFRESH_KEY)).toBe(false);
  });

  it('maps API errors to safe codes without leaking raw messages', async () => {
    const cases: Array<[number, unknown, string]> = [
      [401, { message: 'Invalid email or password.' }, 'invalidCredentials'],
      [409, { message: 'This email is already registered.' }, 'emailTaken'],
      [400, { message: 'You must be 18 or older to use LOVEVERSE.' }, 'underage'],
      [429, { message: 'ThrottlerException: Too Many Requests' }, 'tooMany'],
      [500, { message: 'Prisma connection failed at db.internal:5432' }, 'generic'],
    ];
    for (const [status, body, code] of cases) {
      const client = createAuthClient({
        fetchFn: vi.fn(async () => jsonResponse(status, body)),
        storage: memoryStorage(),
      });
      const error = await client.login('a@b.co', 'whatever').catch((e: unknown) => e);
      expect(error).toBeInstanceOf(AuthError);
      expect((error as AuthError).code).toBe(code);
      expect((error as AuthError).status).toBe(status);
      expect((error as Error).message).not.toContain('db.internal');
    }
  });

  it('maps network failures to the network code', async () => {
    const client = createAuthClient({
      fetchFn: vi.fn(async () => {
        throw new Error('offline');
      }),
      storage: memoryStorage(),
    });
    const error = await client.login('a@b.co', 'whatever').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AuthError);
    expect((error as AuthError).code).toBe('network');
  });
});

describe('feedback requests', () => {
  async function loggedInClient(fetchFn: ReturnType<typeof vi.fn>) {
    const client = createAuthClient({ fetchFn, storage: memoryStorage() });
    return client;
  }

  it('posts feedback with Bearer auth, category, message and optional rating', async () => {
    const fetchFn = vi.fn(async (url: string) =>
      url === '/auth/login'
        ? jsonResponse(200, { user: USER, tokens: TOKENS })
        : jsonResponse(201, { feedback: { id: 'f1' } }),
    );
    const client = await loggedInClient(fetchFn);
    await client.login('thiri@example.com', 'secret123');

    await client.submitFeedback({ category: 'bug', message: '  Chat froze  ', rating: 4 });
    await client.submitFeedback({ category: 'general', message: 'Love it' });

    const first = fetchFn.mock.calls[1] as unknown as [string, RequestInit];
    expect(first[0]).toBe('/growth/feedback');
    expect(first[1].method).toBe('POST');
    expect((first[1].headers as Record<string, string>).Authorization).toBe('Bearer access-1');
    expect(JSON.parse(first[1].body as string)).toEqual({
      category: 'bug',
      message: 'Chat froze',
      rating: 4,
    });
    const second = fetchFn.mock.calls[2] as unknown as [string, RequestInit];
    expect(JSON.parse(second[1].body as string)).toEqual({
      category: 'general',
      message: 'Love it',
    });
  });

  it('maps the 5-per-day feedback limit (429) to feedbackLimit', async () => {
    const fetchFn = vi.fn(async (url: string) =>
      url === '/auth/login'
        ? jsonResponse(200, { user: USER, tokens: TOKENS })
        : jsonResponse(429, { message: 'Feedback limit reached (5 per day)' }),
    );
    const client = await loggedInClient(fetchFn);
    await client.login('thiri@example.com', 'secret123');

    const error = await client
      .submitFeedback({ category: 'other', message: 'hello' })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AuthError);
    expect((error as AuthError).code).toBe('feedbackLimit');
    expect((error as AuthError).status).toBe(429);
  });
});

describe('beta gating registration errors', () => {
  const input = { email: 'a@b.co', password: 'longenough', dateOfBirth: '2000-05-01' };

  it('maps beta-cap rejections to betaFull (message or code)', async () => {
    for (const body of [
      { message: 'The beta is full. Please try again later.' },
      { message: 'Registration closed', code: 'BETA_FULL' },
      { message: 'Maximum beta users reached' },
    ]) {
      const client = createAuthClient({
        fetchFn: vi.fn(async () => jsonResponse(403, body)),
        storage: memoryStorage(),
      });
      const error = await client.register(input).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(AuthError);
      expect((error as AuthError).code).toBe('betaFull');
    }
  });

  it('maps invite-only rejections to inviteOnly (message or code)', async () => {
    for (const body of [
      { message: 'Registration is invite-only during beta.' },
      { message: 'Forbidden', code: 'INVITE_ONLY' },
      { message: 'An invitation is required to join.' },
    ]) {
      const client = createAuthClient({
        fetchFn: vi.fn(async () => jsonResponse(403, body)),
        storage: memoryStorage(),
      });
      const error = await client.register(input).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(AuthError);
      expect((error as AuthError).code).toBe('inviteOnly');
    }
  });

  it('does not misclassify ordinary auth errors as beta gating', async () => {
    const client = createAuthClient({
      fetchFn: vi.fn(async () => jsonResponse(401, { message: 'Invalid email or password.' })),
      storage: memoryStorage(),
    });
    const error = await client.login('a@b.co', 'whatever').catch((e: unknown) => e);
    expect((error as AuthError).code).toBe('invalidCredentials');
  });
});

describe('registration closed / disposable email errors', () => {
  const input = { email: 'a@b.co', password: 'longenough', dateOfBirth: '2000-05-01' };

  it('maps REGISTRATION_CLOSED distinctly from the beta cap', async () => {
    for (const body of [
      { message: 'Registration is closed', code: 'REGISTRATION_CLOSED' },
      { message: 'Registration is currently closed.' },
    ]) {
      const client = createAuthClient({
        fetchFn: vi.fn(async () => jsonResponse(403, body)),
        storage: memoryStorage(),
      });
      const error = await client.register(input).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(AuthError);
      expect((error as AuthError).code).toBe('registrationClosed');
    }
    // Beta cap still wins when the code says so.
    const client = createAuthClient({
      fetchFn: vi.fn(async () =>
        jsonResponse(403, { message: 'Registration closed', code: 'BETA_FULL' }),
      ),
      storage: memoryStorage(),
    });
    const error = await client.register(input).catch((e: unknown) => e);
    expect((error as AuthError).code).toBe('betaFull');
  });

  it('maps DISPOSABLE_EMAIL by code or message', async () => {
    for (const body of [
      { message: 'Use a real email', code: 'DISPOSABLE_EMAIL' },
      { message: 'Disposable email addresses are not allowed.' },
      { message: 'Temporary email addresses are not accepted.' },
    ]) {
      const client = createAuthClient({
        fetchFn: vi.fn(async () => jsonResponse(400, body)),
        storage: memoryStorage(),
      });
      const error = await client.register(input).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(AuthError);
      expect((error as AuthError).code).toBe('disposableEmail');
    }
  });
});
