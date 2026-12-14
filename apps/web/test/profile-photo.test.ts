import { catalogs, t } from '@loveverse/i18n';
import { describe, expect, it, vi } from 'vitest';
import {
  MAX_PROFILE_PHOTO_BYTES,
  PROFILE_PHOTO_ACCEPT,
  bytesToBase64,
  createAuthClient,
  fileToBase64,
  isDirectPhotoSrc,
  isProtectedPhotoPath,
  normalizeProfile,
  validateProfilePhotoFile,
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
    blob: () => Promise.resolve(new Blob([JSON.stringify(body)])),
  } as Response;
}

function blobResponse(status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve({}),
    blob: () => Promise.resolve(new Blob(['jpeg-bytes'], { type: 'image/jpeg' })),
  } as Response;
}

const USER = { id: 'u1', email: 'thiri@example.com', role: 'USER', emailVerified: false };
const TOKENS = { accessToken: 'access-1', refreshToken: 'refresh-1', tokenType: 'Bearer' };

describe('profile photo validation + base64', () => {
  it('accepts jpeg/png/webp up to 5 MB and rejects the rest', () => {
    expect(PROFILE_PHOTO_ACCEPT).toBe('image/jpeg,image/png,image/webp');
    for (const type of ['image/jpeg', 'image/png', 'image/webp']) {
      expect(validateProfilePhotoFile({ type, size: 1024 })).toBeNull();
    }
    expect(validateProfilePhotoFile({ type: 'image/gif', size: 1024 })).toBe('type');
    expect(validateProfilePhotoFile({ type: '', size: 1024 })).toBe('type');
    expect(validateProfilePhotoFile({ type: 'image/jpeg', size: 0 })).toBe('empty');
    expect(
      validateProfilePhotoFile({ type: 'image/jpeg', size: MAX_PROFILE_PHOTO_BYTES }),
    ).toBeNull();
    expect(
      validateProfilePhotoFile({ type: 'image/jpeg', size: MAX_PROFILE_PHOTO_BYTES + 1 }),
    ).toBe('tooLarge');
  });

  it('base64-encodes bytes and files (raw base64, no data: prefix)', async () => {
    expect(bytesToBase64(new Uint8Array([104, 105]))).toBe('aGk=');
    expect(bytesToBase64(new Uint8Array([]))).toBe('');
    const blob = new Blob([new Uint8Array([255, 216, 255])], { type: 'image/jpeg' });
    expect(await fileToBase64(blob)).toBe('/9j/');
  });

  it('classifies protected paths vs direct srcs', () => {
    expect(isProtectedPhotoPath('/profile/photos/abc123')).toBe(true);
    expect(isProtectedPhotoPath('profile/photos/abc123')).toBe(true);
    expect(isProtectedPhotoPath('https://img.example/a.jpg')).toBe(false);
    expect(isProtectedPhotoPath(null)).toBe(false);
    expect(isDirectPhotoSrc('https://img.example/a.jpg')).toBe(true);
    expect(isDirectPhotoSrc('blob:https://x/1')).toBe(true);
    expect(isDirectPhotoSrc('/profile/photos/abc123')).toBe(false);
  });

  it('normalizes bare and wrapped profile payloads', () => {
    const bare = normalizeProfile({
      displayName: 'Thiri',
      city: 'Yangon',
      photos: ['/profile/photos/k1'],
      completion: 0.75,
    });
    expect(bare.photoUrl).toBe('/profile/photos/k1');
    expect(bare.completion).toBe(75);
    const wrapped = normalizeProfile({
      profile: { displayName: 'Aung', photoUrl: 'https://img.example/a.jpg', photos: [] },
    });
    expect(wrapped.photos).toEqual(['https://img.example/a.jpg']);
    expect(normalizeProfile(null).photoUrl).toBeNull();
  });
});

describe('profile photo client requests', () => {
  function recordingClient(handler: (url: string, init: RequestInit) => Response) {
    const calls: { url: string; method: string; body: unknown; auth?: string }[] = [];
    const fetchFn = vi.fn(async (url: string, init: RequestInit = {}) => {
      calls.push({
        url,
        method: init.method ?? 'GET',
        body: init.body ? JSON.parse(init.body as string) : undefined,
        auth: (init.headers as Record<string, string> | undefined)?.Authorization,
      });
      if (url === '/auth/login') return jsonResponse(200, { user: USER, tokens: TOKENS });
      return handler(url, init);
    });
    return { client: createAuthClient({ fetchFn, storage: memoryStorage() }), calls };
  }

  it('getProfile GETs /profile/me with the bearer token', async () => {
    const { client, calls } = recordingClient(() =>
      jsonResponse(200, { displayName: 'Thiri', photoUrl: '/profile/photos/k1', photos: [] }),
    );
    await client.login('thiri@example.com', 'secret123');
    const profile = await client.getProfile();
    expect(profile.photoUrl).toBe('/profile/photos/k1');
    expect(calls[1]).toMatchObject({
      url: '/profile/me',
      method: 'GET',
      auth: 'Bearer access-1',
    });
  });

  it('upload POSTs {imageBase64} to /profile/photo and returns the profile', async () => {
    const { client, calls } = recordingClient(() =>
      jsonResponse(200, {
        displayName: 'Thiri',
        photoUrl: '/profile/photos/k2',
        photos: ['/profile/photos/k2'],
      }),
    );
    await client.login('thiri@example.com', 'secret123');
    const file = new Blob([new Uint8Array([104, 105])], { type: 'image/png' });
    const profile = await client.uploadProfilePhoto(file);
    expect(profile.photoUrl).toBe('/profile/photos/k2');
    expect(calls[1]).toMatchObject({
      url: '/profile/photo',
      method: 'POST',
      body: { imageBase64: 'aGk=' },
      auth: 'Bearer access-1',
    });
  });

  it('upload rejects invalid files before any request', async () => {
    const { client, calls } = recordingClient(() => jsonResponse(200, {}));
    await expect(
      client.uploadProfilePhoto(new Blob(['x'], { type: 'image/gif' })),
    ).rejects.toMatchObject({ status: 400, code: 'photoInvalid' });
    await expect(
      client.uploadProfilePhoto(
        new Blob([new Uint8Array(MAX_PROFILE_PHOTO_BYTES + 1)], { type: 'image/jpeg' }),
      ),
    ).rejects.toMatchObject({ status: 400, code: 'photoInvalid' });
    expect(calls).toHaveLength(0);
  });

  it('remove DELETEs /profile/photo and returns the profile without a photo', async () => {
    const { client, calls } = recordingClient(() =>
      jsonResponse(200, { displayName: 'Thiri', photoUrl: null, photos: [] }),
    );
    await client.login('thiri@example.com', 'secret123');
    const profile = await client.deleteProfilePhoto();
    expect(profile.photoUrl).toBeNull();
    expect(calls[1]).toMatchObject({
      url: '/profile/photo',
      method: 'DELETE',
      auth: 'Bearer access-1',
    });
  });

  it('resolvePhotoSrc passes external URLs through and fetches protected paths with auth, cached', async () => {
    const createObjectURL = vi.fn(() => 'blob:mock-photo');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() }));
    try {
      let photoCalls = 0;
      const { client, calls } = recordingClient(() => {
        photoCalls++;
        return blobResponse();
      });
      await client.login('thiri@example.com', 'secret123');

      expect(await client.resolvePhotoSrc('https://img.example/a.jpg')).toBe(
        'https://img.example/a.jpg',
      );
      expect(await client.resolvePhotoSrc(null)).toBeNull();
      expect(photoCalls).toBe(0);

      expect(await client.resolvePhotoSrc('/profile/photos/k1')).toBe('blob:mock-photo');
      expect(await client.resolvePhotoSrc('/profile/photos/k1')).toBe('blob:mock-photo');
      expect(photoCalls).toBe(1);
      expect(calls[1]).toMatchObject({
        url: '/profile/photos/k1',
        method: 'GET',
        auth: 'Bearer access-1',
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('resolvePhotoSrc returns null on failure and retries on the next call', async () => {
    const createObjectURL = vi.fn(() => 'blob:retry-photo');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() }));
    try {
      let attempts = 0;
      const { client } = recordingClient(() => {
        attempts++;
        return attempts === 1 ? jsonResponse(404, { message: 'not found' }) : blobResponse();
      });
      await client.login('thiri@example.com', 'secret123');
      expect(await client.resolvePhotoSrc('/profile/photos/k2')).toBeNull();
      expect(await client.resolvePhotoSrc('/profile/photos/k2')).toBe('blob:retry-photo');
      expect(attempts).toBe(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('profile photo i18n', () => {
  it('web profile + shared photo strings exist in Myanmar and English', () => {
    const keys = [
      'web.nav.profile',
      'web.profile.title',
      'web.profile.subtitle',
      'web.profile.metaTitle',
      'web.profile.metaDescription',
      'web.profile.loginTitle',
      'web.profile.loginBody',
      'web.profile.loginCta',
      'web.profile.registerCta',
      'web.profile.loadFailed',
      'web.profile.editInApp',
      'app.profile.photo',
      'app.profile.photoHint',
      'app.profile.photoUpload',
      'app.profile.photoChange',
      'app.profile.photoRemove',
      'app.profile.photoPreview',
      'app.profile.photoErrorType',
      'app.profile.photoErrorTooLarge',
    ];
    for (const key of keys) {
      expect(t('en', key).trim(), key).not.toBe('');
      expect(t('my', key).trim(), key).not.toBe('');
    }
    expect(catalogs.en).not.toHaveProperty('app.profile.photoUrl');
    expect(catalogs.my).not.toHaveProperty('app.profile.photoUrl');
  });
});
