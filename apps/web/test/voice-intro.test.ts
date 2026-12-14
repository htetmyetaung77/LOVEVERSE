import { catalogs, t } from '@loveverse/i18n';
import { describe, expect, it, vi } from 'vitest';
import {
  VOICE_FILE_ACCEPT,
  VOICE_MAX_DURATION_SEC,
  createAuthClient,
  formatVoiceTime,
  isSupportedVoiceFile,
  normalizeDailyPicks,
  normalizeMyVoiceIntro,
  normalizeProfile,
  pickRecordingMimeType,
  validateVoiceDuration,
  voiceDurationForUpload,
  voicePlaybackPath,
} from '../src/lib/auth';

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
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

const USER = { id: 'u1', email: 'thiri@example.com', role: 'USER', emailVerified: false };
const TOKENS = { accessToken: 'access-1', refreshToken: 'refresh-1', tokenType: 'Bearer' };

describe('voice intro helpers', () => {
  it('prefers audio/mp4, then ogg, and never falls back to webm', () => {
    expect(pickRecordingMimeType(() => true)).toBe('audio/mp4');
    expect(pickRecordingMimeType((m) => m.startsWith('audio/ogg'))).toBe('audio/ogg;codecs=opus');
    expect(pickRecordingMimeType((m) => m === 'audio/ogg')).toBe('audio/ogg');
    // Chrome-style webm-only support must report unsupported, not record webm.
    expect(pickRecordingMimeType((m) => m.includes('webm'))).toBeNull();
    expect(pickRecordingMimeType(() => false)).toBeNull();
  });

  it('accepts only M4A/MP3/AAC/OGG files', () => {
    expect(VOICE_FILE_ACCEPT).toBe('.m4a,.mp3,.aac,.ogg');
    for (const name of ['a.m4a', 'a.mp3', 'a.aac', 'a.ogg', 'A.M4A']) {
      expect(isSupportedVoiceFile({ name, type: '' }), name).toBe(true);
    }
    for (const type of ['audio/mp4', 'audio/mpeg', 'audio/aac', 'audio/ogg']) {
      expect(isSupportedVoiceFile({ name: 'a', type }), type).toBe(true);
    }
    expect(isSupportedVoiceFile({ name: 'a.webm', type: 'audio/webm' })).toBe(false);
    expect(isSupportedVoiceFile({ name: 'a.wav', type: 'audio/wav' })).toBe(false);
    expect(isSupportedVoiceFile({ name: 'a', type: '' })).toBe(false);
  });

  it('validates and clamps durations to the 30s contract', () => {
    expect(VOICE_MAX_DURATION_SEC).toBe(30);
    expect(validateVoiceDuration(12)).toBeNull();
    expect(validateVoiceDuration(30)).toBeNull();
    expect(validateVoiceDuration(31)).toBe('tooLong');
    expect(validateVoiceDuration(0)).toBe('invalid');
    expect(validateVoiceDuration(Number.NaN)).toBe('invalid');
    expect(voiceDurationForUpload(12.4)).toBe(12);
    expect(voiceDurationForUpload(0.2)).toBe(1);
    expect(voiceDurationForUpload(30.4)).toBe(30);
  });

  it('formats times and builds playback paths', () => {
    expect(formatVoiceTime(0)).toBe('0:00');
    expect(formatVoiceTime(9)).toBe('0:09');
    expect(formatVoiceTime(75)).toBe('1:15');
    expect(formatVoiceTime(null)).toBe('0:00');
    expect(voicePlaybackPath('u 1')).toBe('/profile/voice-intro/u%201/audio');
    expect(voicePlaybackPath('u1', '/profile/voice-intro/u1/audio')).toBe(
      '/profile/voice-intro/u1/audio',
    );
    expect(voicePlaybackPath(null)).toBeNull();
  });
});

describe('voice intro normalizers', () => {
  it('normalizes GET /profile/voice-intro/me shapes', () => {
    expect(
      normalizeMyVoiceIntro({
        hasVoiceIntro: true,
        durationSec: 14,
        playbackPath: '/profile/voice-intro/u1/audio',
      }),
    ).toEqual({
      hasVoiceIntro: true,
      durationSec: 14,
      playbackPath: '/profile/voice-intro/u1/audio',
    });
    expect(normalizeMyVoiceIntro({ hasVoiceIntro: false })).toEqual({
      hasVoiceIntro: false,
      durationSec: null,
      playbackPath: null,
    });
    expect(normalizeMyVoiceIntro(null).hasVoiceIntro).toBe(false);
    expect(
      normalizeMyVoiceIntro({
        hasVoiceIntro: true,
        voiceIntro: { durationSec: 9, playbackPath: '/profile/voice-intro/u1/audio' },
      }).durationSec,
    ).toBe(9);
  });

  it('carries hasVoiceIntro + voiceIntro on profile and daily-pick candidates', () => {
    const profile = normalizeProfile({
      displayName: 'Thiri',
      hasVoiceIntro: true,
      voiceIntro: { durationSec: 11, playbackPath: '/profile/voice-intro/u1/audio' },
    });
    expect(profile.hasVoiceIntro).toBe(true);
    expect(profile.voiceIntro?.durationSec).toBe(11);
    expect(normalizeProfile({ displayName: 'Aung', voiceIntro: null }).hasVoiceIntro).toBe(false);
    expect(normalizeProfile(null).voiceIntro).toBeNull();

    const picks = normalizeDailyPicks({
      picks: [
        {
          id: 'p1',
          candidate: {
            userId: 'u2',
            displayName: 'Thiri',
            hasVoiceIntro: true,
            voiceIntro: { durationSec: 8, playbackPath: '/profile/voice-intro/u2/audio' },
          },
        },
        {
          id: 'p2',
          hasVoiceIntro: true,
          voiceIntro: { durationSec: 7, playbackPath: '/profile/voice-intro/u3/audio' },
          candidate: { userId: 'u3', displayName: 'Aung' },
        },
        { id: 'p3', candidate: { userId: 'u4', displayName: 'May' } },
      ],
    });
    expect(picks.picks[0].candidate.hasVoiceIntro).toBe(true);
    expect(picks.picks[0].candidate.voiceIntro?.playbackPath).toBe('/profile/voice-intro/u2/audio');
    expect(picks.picks[1].candidate.hasVoiceIntro).toBe(true);
    expect(picks.picks[2].candidate.hasVoiceIntro).toBe(false);
    expect(picks.picks[2].candidate.voiceIntro).toBeNull();
  });
});

describe('voice intro client requests', () => {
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

  it('me / upload / delete / report hit the contract routes with auth', async () => {
    const { client, calls } = recordingClient((url) => {
      if (url === '/profile/voice-intro/me') {
        return jsonResponse(200, {
          hasVoiceIntro: true,
          durationSec: 14,
          playbackPath: '/profile/voice-intro/u1/audio',
        });
      }
      return jsonResponse(200, { ok: true });
    });
    await client.login('thiri@example.com', 'secret123');

    const mine = await client.getMyVoiceIntro();
    expect(mine).toEqual({
      hasVoiceIntro: true,
      durationSec: 14,
      playbackPath: '/profile/voice-intro/u1/audio',
    });

    const blob = new Blob([new Uint8Array([104, 105])], { type: 'audio/mp4' });
    const uploaded = await client.uploadVoiceIntro(blob, 12.4);
    expect(uploaded.hasVoiceIntro).toBe(true);
    expect(uploaded.durationSec).toBe(12);

    expect((await client.deleteVoiceIntro()).hasVoiceIntro).toBe(false);
    await client.reportVoiceIntro('u2', 'inappropriate');

    expect(calls[1]).toMatchObject({
      url: '/profile/voice-intro/me',
      method: 'GET',
      auth: 'Bearer access-1',
    });
    expect(calls[2]).toMatchObject({
      url: '/profile/voice-intro',
      method: 'POST',
      body: { audioBase64: 'aGk=', durationSec: 12 },
      auth: 'Bearer access-1',
    });
    expect(calls[3]).toMatchObject({ url: '/profile/voice-intro', method: 'DELETE' });
    expect(calls[4]).toMatchObject({
      url: '/profile/voice-intro/u2/report',
      method: 'POST',
      body: { reason: 'inappropriate' },
    });
  });

  it('upload rejects empty / over-long audio before any request', async () => {
    const { client, calls } = recordingClient(() => jsonResponse(200, {}));
    await expect(
      client.uploadVoiceIntro(new Blob([], { type: 'audio/mp4' }), 5),
    ).rejects.toMatchObject({ status: 400, code: 'voiceInvalid' });
    await expect(
      client.uploadVoiceIntro(new Blob(['x'], { type: 'audio/mp4' }), 45),
    ).rejects.toMatchObject({ status: 400, code: 'voiceInvalid' });
    expect(calls).toHaveLength(0);
  });

  it('fetchVoiceIntroObjectUrl sends auth and returns a blob URL', async () => {
    const createObjectURL = vi.fn(() => 'blob:voice-1');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() }));
    try {
      const { client, calls } = recordingClient(
        () =>
          ({
            ok: true,
            status: 200,
            json: () => Promise.resolve({}),
            blob: () => Promise.resolve(new Blob(['m4a-bytes'], { type: 'audio/mp4' })),
          }) as Response,
      );
      await client.login('thiri@example.com', 'secret123');
      expect(await client.fetchVoiceIntroObjectUrl('/profile/voice-intro/u2/audio')).toBe(
        'blob:voice-1',
      );
      expect(calls[1]).toMatchObject({
        url: '/profile/voice-intro/u2/audio',
        method: 'GET',
        auth: 'Bearer access-1',
      });
      // Direct URLs pass through without a request.
      expect(await client.fetchVoiceIntroObjectUrl('https://cdn.example/a.m4a')).toBe(
        'https://cdn.example/a.m4a',
      );
      expect(calls).toHaveLength(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('voice intro i18n', () => {
  it('keeps en/my voice.* key parity with no empty values', () => {
    const keys = (locale: 'en' | 'my') =>
      Object.keys(catalogs[locale])
        .filter((key) => key.startsWith('voice.'))
        .sort();
    expect(keys('en').length).toBeGreaterThanOrEqual(40);
    expect(keys('my')).toEqual(keys('en'));
    for (const key of keys('en')) {
      expect(t('en', key).trim(), key).not.toBe('');
      expect(t('my', key).trim(), key).not.toBe('');
      expect(t('my', key), key).not.toBe(t('en', key));
    }
  });
});
