import { describe, expect, it, vi } from 'vitest';
import { catalogs, t } from '@loveverse/i18n';
import {
  ApiClient,
  ApiError,
  asArray,
  betaRegistrationErrorKind,
  normalizeCompletion,
  normalizeConversations,
  normalizeDiscover,
  normalizeMatches,
  announcementDismissKey,
  announcementText,
  normalizeAdminFeedback,
  normalizeAdminHealth,
  normalizeAnnouncements,
  normalizeAuditLogs,
  normalizeBetaSettings,
  normalizeBetaStats,
  normalizeCurrentAnnouncement,
  normalizeModerationFlags,
  normalizeModerationQueue,
  normalizeRateLimits,
  profileCompletionPercent,
  shouldShowAnnouncement,
  isMaintenanceError,
  maintenanceMessagesFromError,
  normalizeInvite,
  normalizeMaintenanceStatus,
  normalizeMessages,
  normalizeProfile,
  normalizeReferrals,
  dailyPicksRefreshDeadline,
  normalizeDailyPickAction,
  normalizeDailyPickActionResult,
  normalizeDailyPicks,
  normalizeDailyPicksStats,
  splitCountdown,
  MAX_PROFILE_PHOTO_BYTES,
  PROFILE_PHOTO_ACCEPT,
  bytesToBase64,
  fileToBase64,
  isDirectPhotoSrc,
  isProtectedPhotoPath,
  validateProfilePhotoFile,
  STORY_BG_COLORS,
  STORY_VIEW_MS,
  normalizeStoriesFeed,
  normalizeStoriesStats,
  normalizeStoryReaction,
  normalizeStoryViewers,
  storyMediaPath,
  storyTimeLabel,
  QUIZ_CATEGORIES,
  buildAdminQuizQuestionInput,
  cleanQuizAnswers,
  firstUnansweredQuizIndex,
  isQuizComplete,
  normalizeCompatibilityScore,
  normalizeQuizCompatibility,
  normalizeQuizMe,
  normalizeQuizQuestions,
  normalizeQuizStats,
  quizAnsweredCount,
  quizProgressPercent,
  toggleQuizAnswer,
  VOICE_FILE_ACCEPT,
  VOICE_MAX_DURATION_SEC,
  adminVoiceIntroAudioPath,
  formatVoiceBytes,
  formatVoiceTime,
  isSupportedVoiceFile,
  normalizeAdminVoiceIntroReports,
  normalizeMyVoiceIntro,
  normalizeVoiceIntroStats,
  pickRecordingMimeType,
  validateVoiceDuration,
  voiceDurationForUpload,
  voicePlaybackPath,
} from '../src/api';
import { countdownLabel, scorePercent } from '../src/DailyPicks';
import {
  initTelegram,
  referralCodeFromStartParam,
  telegramLanguage,
  telegramStartParam,
  type TelegramWebApp,
} from '../src/telegram';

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

describe('Beta growth API methods (mocked fetch)', () => {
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

  it('telegramLogin passes referralCode and surfaces onboardingCompleted', async () => {
    const { api, calls } = recordingApi(() =>
      json(200, {
        user: {
          id: 'u1',
          email: null,
          role: 'USER',
          emailVerified: null,
          onboardingCompleted: false,
        },
        tokens: { accessToken: 'acc', refreshToken: 'ref' },
      }),
    );
    const user = await api.telegramLogin('init-data', undefined, 'ref_ABC123');
    expect(user.onboardingCompleted).toBe(false);
    expect(calls[0]).toMatchObject({
      url: 'https://api.example/auth/telegram',
      method: 'POST',
      body: { initData: 'init-data', referralCode: 'ref_ABC123' },
    });
    await api.telegramLogin('init-data');
    expect(calls[1].body).toEqual({ initData: 'init-data' });
  });

  it('invite, share, referrals and onboarding hit growth endpoints', async () => {
    const { api, calls } = recordingApi((url) => {
      if (url.endsWith('/growth/invite/share')) {
        return json(200, {
          code: 'ABC123',
          link: 'https://t.me/loveverse_app_bot?startapp=ref_ABC123',
          clicks: 4,
          shares: 3,
          successfulRegistrations: 1,
        });
      }
      if (url.endsWith('/growth/invite')) {
        return json(200, {
          code: 'ABC123',
          link: 'https://t.me/loveverse_app_bot?startapp=ref_ABC123',
          clicks: 4,
          shares: 2,
          successfulRegistrations: 1,
        });
      }
      if (url.endsWith('/growth/referrals')) {
        return json(200, {
          invitesSent: 2,
          clicks: 4,
          successfulRegistrations: 1,
          conversionRate: 0.25,
          history: [
            { id: 'r1', displayName: 'Thiri', status: 'registered', createdAt: '2026-12-14' },
          ],
        });
      }
      return json(200, { onboardingCompleted: true, onboardingCompletedAt: '2026-12-14' });
    });
    expect((await api.invite()).link).toContain('startapp=ref_ABC123');
    expect((await api.recordInviteShare()).shares).toBe(3);
    const refs = await api.referrals();
    expect(refs).toMatchObject({ invitesSent: 2, clicks: 4, conversionRate: 0.25 });
    expect(refs.history[0].displayName).toBe('Thiri');
    expect(await api.completeOnboarding()).toBe(true);
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'GET https://api.example/growth/invite',
      'POST https://api.example/growth/invite/share',
      'GET https://api.example/growth/referrals',
      'POST https://api.example/growth/onboarding/complete',
    ]);
  });

  it('feedback submit trims message and omits empty rating', async () => {
    const { api, calls } = recordingApi(() =>
      json(201, {
        feedback: {
          id: 'f1',
          rating: 5,
          category: 'bug',
          message: 'chat lag',
          status: 'NEW',
          createdAt: '2026-12-14',
        },
      }),
    );
    const sent = await api.submitFeedback({ rating: 5, category: 'bug', message: '  chat lag  ' });
    expect(sent).toMatchObject({ id: 'f1', rating: 5, status: 'NEW' });
    expect(calls[0]).toMatchObject({
      url: 'https://api.example/growth/feedback',
      method: 'POST',
      body: { rating: 5, category: 'bug', message: 'chat lag' },
    });
    await api.submitFeedback({ category: 'general', message: 'hi' });
    expect(calls[1].body).toEqual({ category: 'general', message: 'hi' });
  });

  it('admin feedback, mark-read and beta stats use admin endpoints', async () => {
    const { api, calls } = recordingApi((url) => {
      if (url.endsWith('/growth/admin/beta-stats')) {
        return json(200, {
          totalUsers: 120,
          dau: 30,
          wau: 80,
          profileCompletionRate: 62.5,
          inviteConversion: 0.2,
          totalClicks: 50,
          totalShares: 40,
          successfulReferrals: 10,
          reportsOpen: 2,
          feedbackNew: 3,
          feedbackTotal: 9,
        });
      }
      if (url.includes('/read')) {
        return json(200, {
          feedback: { id: 'f 1', category: 'general', message: 'hi', status: 'READ' },
        });
      }
      return json(200, {
        feedback: [
          {
            id: 'f1',
            displayName: 'Aung',
            rating: 4,
            category: 'feature',
            message: 'dark mode',
            status: 'NEW',
            createdAt: '2026-12-14',
          },
        ],
        summary: { total: 9, new: 3, read: 6, averageRating: 4.2, ratingsCount: 5 },
      });
    });
    const admin = await api.adminFeedback();
    expect(admin.feedback[0]).toMatchObject({ displayName: 'Aung', status: 'NEW' });
    expect(admin.summary).toMatchObject({ total: 9, new: 3, averageRating: 4.2 });
    expect((await api.markFeedbackRead('f 1')).status).toBe('READ');
    expect(calls.at(-1)?.url).toBe('https://api.example/growth/admin/feedback/f%201/read');
    const stats = await api.adminBetaStats();
    expect(stats).toMatchObject({ totalUsers: 120, dau: 30, wau: 80, reportsOpen: 2 });
  });

  it('growth normalizers default missing numbers and drop id-less rows', () => {
    expect(normalizeInvite({ code: 'X' })).toMatchObject({ code: 'X', clicks: 0, shares: 0 });
    expect(normalizeReferrals({ history: [{ displayName: 'no id' }] }).history).toEqual([]);
    expect(normalizeAdminFeedback({}).summary.averageRating).toBeNull();
    expect(normalizeBetaStats(null).totalUsers).toBe(0);
  });

  it('start_param referral extraction accepts only ref_CODE', () => {
    const webApp = {
      initDataUnsafe: { start_param: 'ref_ABC123' },
    } as unknown as TelegramWebApp;
    expect(telegramStartParam(webApp)).toBe('ref_ABC123');
    expect(referralCodeFromStartParam('ref_ABC123')).toBe('ref_ABC123');
    expect(referralCodeFromStartParam('campaign_x')).toBeNull();
    expect(referralCodeFromStartParam('ref_')).toBeNull();
    expect(referralCodeFromStartParam(null)).toBeNull();
    expect(telegramStartParam(null)).toBeNull();
  });

  it('growth UI strings exist in Myanmar and English', () => {
    const keys = [
      'app.nav.invite',
      'app.onboard.welcome.title',
      'app.onboard.discover.body',
      'app.onboard.match.body',
      'app.onboard.safety.body',
      'app.onboard.profile.body',
      'app.onboard.ageNote',
      'app.invite.title',
      'app.invite.share',
      'app.invite.history',
      'app.invite.noCash',
      'app.feedback.title',
      'app.feedback.successTitle',
      'app.admin.title',
      'app.admin.totalUsers',
      'app.admin.markRead',
    ];
    for (const key of keys) {
      expect(t('en', key), key).not.toBe(key);
      expect(t('my', key), key).not.toBe(key);
      expect(t('my', key), key).not.toBe(t('en', key));
    }
    expect(t('en', 'app.onboard.ageNote')).toContain('18');
  });
});

describe('Beta launch prep (settings, health, export, delete, gating errors)', () => {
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
    const storage = fakeStorage();
    return {
      api: new ApiClient('https://api.example', fetchFn as never, storage),
      calls,
      storage,
    };
  }

  it('extended beta stats normalize when present and stay null when absent', async () => {
    const { api } = recordingApi(() =>
      json(200, {
        totalUsers: 500,
        registrationsToday: 12,
        registrationsThisWeek: 80,
        totalSwipes: 9000,
        totalLikes: 3000,
        totalMatches: 400,
        totalMessages: 5200,
      }),
    );
    expect(await api.adminBetaStats()).toMatchObject({
      registrationsToday: 12,
      registrationsThisWeek: 80,
      totalSwipes: 9000,
      totalLikes: 3000,
      totalMatches: 400,
      totalMessages: 5200,
    });
    const legacy = normalizeBetaStats({ totalUsers: 10 });
    expect(legacy.registrationsToday).toBeNull();
    expect(legacy.totalSwipes).toBeNull();
    expect(legacy.totalMessages).toBeNull();
    const nested = normalizeBetaStats({
      registrations: { today: 3, thisWeek: 21 },
      activity: { swipes: 100, likes: 40, matches: 9, messages: 55 },
    });
    expect(nested).toMatchObject({
      registrationsToday: 3,
      registrationsThisWeek: 21,
      totalSwipes: 100,
      totalLikes: 40,
      totalMatches: 9,
      totalMessages: 55,
    });
  });

  it('beta settings GET/PUT use the contract path and body', async () => {
    const { api, calls } = recordingApi((url, init) =>
      init.method === 'PUT'
        ? json(200, { maxUsers: 1000, inviteOnly: true })
        : json(200, { settings: { maxUsers: null, inviteOnly: false } }),
    );
    expect(await api.adminBetaSettings()).toEqual({
      maxUsers: null,
      inviteOnly: false,
      registrationOpen: true,
      dailyPicksLimit: null,
      maintenanceMode: false,
      maintenanceMessageMy: '',
      maintenanceMessageEn: '',
      currentUsers: null,
      spotsRemaining: null,
    });
    expect(await api.updateAdminBetaSettings({ maxUsers: 1000, inviteOnly: true })).toEqual({
      maxUsers: 1000,
      inviteOnly: true,
      registrationOpen: true,
      dailyPicksLimit: null,
      maintenanceMode: false,
      maintenanceMessageMy: '',
      maintenanceMessageEn: '',
      currentUsers: null,
      spotsRemaining: null,
    });
    expect(calls[0]).toMatchObject({
      url: 'https://api.example/admin/beta-settings',
      method: 'GET',
    });
    expect(calls[1]).toMatchObject({
      url: 'https://api.example/admin/beta-settings',
      method: 'PUT',
      body: { maxUsers: 1000, inviteOnly: true },
    });
    // Unlimited is sent as maxUsers: 0 (API convention).
    await api.updateAdminBetaSettings({ maxUsers: null, inviteOnly: false });
    expect(calls[2].body).toEqual({ maxUsers: 0, inviteOnly: false });
  });

  it('admin health normalizes checks maps, arrays and top-level components', async () => {
    const { api, calls } = recordingApi(() =>
      json(200, {
        status: 'ok',
        uptimeSeconds: 7200,
        timestamp: '2026-12-15T00:00:00Z',
        checks: { database: { status: 'ok' }, bot: 'up' },
      }),
    );
    const health = await api.adminHealth();
    expect(calls[0].url).toBe('https://api.example/admin/health');
    expect(health.status).toBe('ok');
    expect(health.uptimeSeconds).toBe(7200);
    expect(health.checks).toEqual([
      { name: 'database', status: 'ok', detail: null },
      { name: 'bot', status: 'up', detail: null },
    ]);
    expect(normalizeAdminHealth({ status: 'degraded', database: false }).checks).toEqual([
      { name: 'database', status: 'down', detail: null },
    ]);
    expect(normalizeAdminHealth(null)).toMatchObject({ status: 'unknown', checks: [] });
    expect(normalizeBetaSettings({})).toEqual({
      maxUsers: null,
      inviteOnly: false,
      registrationOpen: true,
      dailyPicksLimit: null,
      maintenanceMode: false,
      maintenanceMessageMy: '',
      maintenanceMessageEn: '',
      currentUsers: null,
      spotsRemaining: null,
    });
    // API view shape: maxUsers 0 = unlimited, with live counts.
    expect(
      normalizeBetaSettings({
        maxUsers: 0,
        inviteOnly: true,
        currentUsers: 42,
        spotsRemaining: null,
      }),
    ).toEqual({
      maxUsers: null,
      inviteOnly: true,
      registrationOpen: true,
      dailyPicksLimit: null,
      maintenanceMode: false,
      maintenanceMessageMy: '',
      maintenanceMessageEn: '',
      currentUsers: 42,
      spotsRemaining: null,
    });
    expect(normalizeAdminHealth({ status: 'degraded', database: 'down' }).checks).toEqual([
      { name: 'database', status: 'down', detail: null },
    ]);
  });

  it('export downloads data and delete sends confirmation then clears session', async () => {
    const { api, calls, storage } = recordingApi((url) =>
      url.endsWith('/auth/me/export')
        ? json(200, { user: { id: 'u1' }, profile: { displayName: 'Thiri' } })
        : json(200, { deleted: true }),
    );
    storage.setItem('loveverse.refreshToken', 'ref');
    expect(await api.exportMyData()).toMatchObject({ user: { id: 'u1' } });
    await api.deleteMyAccount();
    expect(calls[0]).toMatchObject({ url: 'https://api.example/auth/me/export', method: 'GET' });
    expect(calls[1]).toMatchObject({
      url: 'https://api.example/auth/me',
      method: 'DELETE',
      body: { confirmation: 'DELETE' },
    });
    expect(storage.getItem('loveverse.refreshToken')).toBeNull();
    expect(api.hasSession).toBe(false);
  });

  it('beta gating errors classify by code or message, others stay null', () => {
    expect(betaRegistrationErrorKind(new ApiError(403, 'Beta is full'))).toBe('betaFull');
    expect(betaRegistrationErrorKind(new ApiError(403, 'x', 'BETA_FULL'))).toBe('betaFull');
    expect(betaRegistrationErrorKind(new ApiError(403, 'Registration is invite-only'))).toBe(
      'inviteOnly',
    );
    expect(betaRegistrationErrorKind(new ApiError(403, 'x', 'INVITE_ONLY'))).toBe('inviteOnly');
    expect(betaRegistrationErrorKind(new ApiError(401, 'Unauthorized'))).toBeNull();
    expect(betaRegistrationErrorKind(new Error('Beta is full'))).toBeNull();
  });

  it('beta launch UI strings exist in Myanmar and English', () => {
    const keys = [
      'app.discover.inviteFriends',
      'app.discover.inviteFriendsBody',
      'app.discover.completeProfileBody',
      'app.discover.broadenTitle',
      'app.discover.broadenBody',
      'app.profile.dangerTitle',
      'app.profile.deleteAccount',
      'app.profile.deleteTitle',
      'app.profile.deleteBody',
      'app.profile.deleteTypeHint',
      'app.profile.deleteConfirm',
      'app.profile.deletedTitle',
      'app.admin.registrationsToday',
      'app.admin.registrationsWeek',
      'app.admin.swipes',
      'app.admin.likes',
      'app.admin.matches',
      'app.admin.messages',
      'app.admin.settingsTitle',
      'app.admin.maxUsers',
      'app.admin.inviteOnly',
      'app.admin.saveSettings',
      'app.admin.healthTitle',
      'app.admin.healthOk',
      'app.error.betaFull',
      'app.error.inviteOnly',
      'web.auth.error.betaFull',
      'web.auth.error.inviteOnly',
    ];
    for (const key of keys) {
      expect(t('en', key), key).not.toBe(key);
      expect(t('my', key), key).not.toBe(key);
      expect(t('my', key), key).not.toBe(t('en', key));
    }
  });
});

describe('Admin ops + announcements (moderation, audit, rate, banner)', () => {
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

  const ANN = {
    id: 'a1',
    titleMy: 'မြန်မာ ခေါင်းစဉ်',
    bodyMy: 'မြန်မာ အကြောင်းအရာ',
    titleEn: 'Hello',
    bodyEn: 'Body',
    published: true,
  };

  it('announcement normalizer handles contract, null, bare and empty shapes', () => {
    expect(normalizeCurrentAnnouncement({ announcement: ANN })).toMatchObject({ id: 'a1' });
    expect(normalizeCurrentAnnouncement({ announcement: null })).toBeNull();
    expect(normalizeCurrentAnnouncement(ANN)).toMatchObject({ id: 'a1', published: true });
    expect(normalizeCurrentAnnouncement({ announcement: { id: 'x' } })).toBeNull();
    expect(normalizeCurrentAnnouncement(null)).toBeNull();
    expect(normalizeCurrentAnnouncement({})).toBeNull();
    expect(normalizeAnnouncements({ announcements: [ANN, { id: 'bad' }] })).toHaveLength(1);
    expect(normalizeAnnouncements([ANN])).toHaveLength(1);
    expect(normalizeAnnouncements(null)).toEqual([]);
  });

  it('banner logic: published + not dismissed, language-aware with fallback', () => {
    const ann = normalizeCurrentAnnouncement({ announcement: ANN })!;
    expect(shouldShowAnnouncement(ann, [])).toBe(true);
    expect(shouldShowAnnouncement(ann, ['a1'])).toBe(false);
    expect(shouldShowAnnouncement(ann, new Set(['a1']))).toBe(false);
    expect(shouldShowAnnouncement({ ...ann, published: false }, [])).toBe(false);
    expect(shouldShowAnnouncement(null, [])).toBe(false);
    expect(announcementDismissKey('a1')).toBe('loveverse.announcement.dismissed.a1');
    expect(announcementText(ann, 'my').title).toBe('မြန်မာ ခေါင်းစဉ်');
    expect(announcementText(ann, 'en').title).toBe('Hello');
    const enOnly = { ...ann, titleMy: null, bodyMy: null };
    expect(announcementText(enOnly, 'my')).toEqual({ title: 'Hello', body: 'Body' });
  });

  it('announcement + moderation + admin endpoints hit contract paths', async () => {
    const { api, calls } = recordingApi((url, init) => {
      if (url.endsWith('/announcements/current')) return json(200, { announcement: ANN });
      if (url.endsWith('/admin/announcements') && init.method === 'POST')
        return json(201, { announcement: ANN });
      if (url.endsWith('/admin/announcements/a1') && init.method === 'PUT') return json(200, ANN);
      if (url.endsWith('/admin/announcements/a1') && init.method === 'DELETE')
        return json(200, { deleted: true });
      if (url.endsWith('/admin/announcements')) return json(200, { announcements: [ANN] });
      if (url.endsWith('/admin/moderation/queue')) return json(200, { reports: [] });
      if (url.includes('/dismiss')) return json(200, { dismissed: true });
      if (url.includes('/ban') || url.includes('/unban')) return json(200, { user: { id: 'u9' } });
      if (url.endsWith('/admin/moderation/flags')) return json(200, { flaggedUsers: [] });
      if (url.endsWith('/admin/audit-logs')) return json(200, []);
      if (url.endsWith('/admin/rate-limits')) return json(200, { total429: 0, byRoute: [] });
      return json(404, { message: 'nope' });
    });
    expect((await api.currentAnnouncement())?.id).toBe('a1');
    expect(await api.adminAnnouncements()).toHaveLength(1);
    const input = { titleMy: 't', bodyMy: 'b', titleEn: '', bodyEn: '', published: true };
    await api.createAnnouncement(input);
    await api.updateAnnouncement('a1', input);
    await api.deleteAnnouncement('a1');
    await api.adminModerationQueue();
    await api.dismissReport('r1');
    await api.banUser('u9');
    await api.unbanUser('u9');
    await api.adminModerationFlags();
    await api.adminAuditLogs();
    await api.adminRateLimits();
    expect(calls.map((c) => `${c.method} ${c.url.replace('https://api.example', '')}`)).toEqual([
      'GET /announcements/current',
      'GET /admin/announcements',
      'POST /admin/announcements',
      'PUT /admin/announcements/a1',
      'DELETE /admin/announcements/a1',
      'GET /admin/moderation/queue',
      'POST /admin/moderation/reports/r1/dismiss',
      'POST /admin/users/u9/ban',
      'POST /admin/users/u9/unban',
      'GET /admin/moderation/flags',
      'GET /admin/audit-logs',
      'GET /admin/rate-limits',
    ]);
    expect(calls[2].body).toEqual(input);
  });

  it('moderation queue normalizes wrapped and bare arrays, drops id-less rows', () => {
    const report = {
      id: 'r1',
      reason: 'spam',
      createdAt: '2026-12-15T00:00:00Z',
      reporter: { id: 'u1', displayName: 'Thiri' },
      reported: { id: 'u2', displayName: 'Ko', isBanned: false },
      reportedReportCount: 3,
    };
    for (const payload of [{ reports: [report] }, [report]]) {
      expect(normalizeModerationQueue(payload)).toEqual([
        expect.objectContaining({
          id: 'r1',
          reason: 'spam',
          reporter: { id: 'u1', displayName: 'Thiri' },
          reported: { id: 'u2', displayName: 'Ko', isBanned: false },
          reportedReportCount: 3,
        }),
      ]);
    }
    expect(normalizeModerationQueue([{ reason: 'spam' }])).toEqual([]);
    expect(normalizeModerationQueue(null)).toEqual([]);
  });

  it('flags, audit and rate-limit normalizers tolerate shape variations', () => {
    expect(
      normalizeModerationFlags({
        flaggedUsers: [{ id: 'u2', displayName: 'Ko', reportCount: 4, reasons: ['spam', 7] }],
        rapidRegistrations: [{ id: 'x' }, { id: 'y' }],
        newAccountsNoProfile: 5,
      }),
    ).toEqual({
      flaggedUsers: [
        { id: 'u2', displayName: 'Ko', reportCount: 4, reasons: ['spam'], isBanned: false },
      ],
      rapidRegistrations: 2,
      newAccountsNoProfile: 5,
    });
    expect(normalizeModerationFlags(null)).toEqual({
      flaggedUsers: [],
      rapidRegistrations: null,
      newAccountsNoProfile: null,
    });

    const log = {
      id: 'l1',
      action: 'USER_BANNED',
      targetType: 'user',
      targetId: 'u2',
      admin: { id: 'admin1', displayName: 'Boss' },
      createdAt: '2026-12-15T00:00:00Z',
    };
    expect(normalizeAuditLogs({ logs: [log] })[0]).toMatchObject({
      action: 'USER_BANNED',
      adminLabel: 'Boss',
    });
    expect(normalizeAuditLogs([{ ...log, admin: 'boss@example.com' }])[0].adminLabel).toBe(
      'boss@example.com',
    );
    expect(normalizeAuditLogs(null)).toEqual([]);

    expect(
      normalizeRateLimits({
        total429: 9,
        byRoute: [
          { route: '/auth/login', count: 2 },
          { route: '/discover', count: 7 },
        ],
        since: '2026-12-15T00:00:00Z',
      }),
    ).toEqual({
      total429: 9,
      byRoute: [
        { route: '/discover', count: 7 },
        { route: '/auth/login', count: 2 },
      ],
      since: '2026-12-15T00:00:00Z',
    });
    expect(normalizeRateLimits({ byRoute: { '/auth/login': 3 } })).toMatchObject({
      total429: 3,
      byRoute: [{ route: '/auth/login', count: 3 }],
    });
    expect(normalizeRateLimits(null)).toEqual({ total429: 0, byRoute: [], since: null });
  });

  it('beta stats: MAU, retention (ratio + percent) and trend; absent stays null/empty', () => {
    const stats = normalizeBetaStats({
      totalUsers: 100,
      mau: 80,
      retention: {
        d1: { cohort: 50, retained: 20, rate: 0.4 },
        d7: { cohort: 40, retained: 10, rate: 25 },
      },
      registrationsTrend: [
        { date: '2026-12-14', count: 5 },
        { date: '2026-12-15', count: 8 },
        { count: 1 },
      ],
    });
    expect(stats.mau).toBe(80);
    expect(stats.retention).toEqual({
      d1: { cohort: 50, retained: 20, rate: 0.4 },
      d7: { cohort: 40, retained: 10, rate: 0.25 },
    });
    expect(stats.registrationsTrend).toEqual([
      { date: '2026-12-14', count: 5 },
      { date: '2026-12-15', count: 8 },
    ]);
    const legacy = normalizeBetaStats({ totalUsers: 10 });
    expect(legacy.mau).toBeNull();
    expect(legacy.retention).toBeNull();
    expect(legacy.registrationsTrend).toEqual([]);
    // Rate derived from cohort/retained when the API omits it.
    expect(
      normalizeBetaStats({ retention: { d1: { cohort: 10, retained: 3 } } }).retention?.d1?.rate,
    ).toBe(0.3);
  });

  it('beta settings registrationOpen defaults open and round-trips on save', async () => {
    expect(normalizeBetaSettings({}).registrationOpen).toBe(true);
    expect(normalizeBetaSettings({ registrationOpen: false }).registrationOpen).toBe(false);
    const { api, calls } = recordingApi(() =>
      json(200, { maxUsers: 0, inviteOnly: false, registrationOpen: false }),
    );
    const saved = await api.updateAdminBetaSettings({
      maxUsers: null,
      inviteOnly: false,
      registrationOpen: false,
    });
    expect(saved.registrationOpen).toBe(false);
    expect(calls[0].body).toEqual({ maxUsers: 0, inviteOnly: false, registrationOpen: false });
  });

  it('registration-closed and disposable-email errors classify distinctly', () => {
    expect(betaRegistrationErrorKind(new ApiError(403, 'x', 'REGISTRATION_CLOSED'))).toBe(
      'registrationClosed',
    );
    expect(betaRegistrationErrorKind(new ApiError(403, 'Registration is closed'))).toBe(
      'registrationClosed',
    );
    expect(betaRegistrationErrorKind(new ApiError(400, 'x', 'DISPOSABLE_EMAIL'))).toBe(
      'disposableEmail',
    );
    expect(
      betaRegistrationErrorKind(new ApiError(400, 'Disposable email addresses are not allowed')),
    ).toBe('disposableEmail');
    // Beta cap still wins when the code says so, even if wording mentions closed.
    expect(betaRegistrationErrorKind(new ApiError(403, 'Registration closed', 'BETA_FULL'))).toBe(
      'betaFull',
    );
  });

  it('profile completion: server value wins, else 8-field local calc', () => {
    const base = {
      displayName: 'Thiri',
      bio: null,
      gender: 'FEMALE',
      lookingFor: null,
      interests: ['Music'],
      city: null,
      countryCode: 'MM',
      photoUrl: null,
      completion: null,
    };
    expect(profileCompletionPercent(base)).toBe(50);
    expect(profileCompletionPercent({ ...base, completion: 90 })).toBe(90);
    expect(
      profileCompletionPercent({
        ...base,
        bio: 'hi',
        lookingFor: 'MALE',
        city: 'Yangon',
        photoUrl: 'https://x/y.jpg',
      }),
    ).toBe(100);
  });

  it('admin ops UI strings exist in Myanmar and English', () => {
    const keys = [
      'app.announcement.dismiss',
      'app.profile.reminderTitle',
      'app.profile.reminderBody',
      'app.profile.reminderCta',
      'app.error.registrationClosed',
      'app.error.disposableEmail',
      'app.admin.mau',
      'app.admin.retentionD1',
      'app.admin.retentionD7',
      'app.admin.trendTitle',
      'app.admin.registrationOpen',
      'app.admin.moderationTitle',
      'app.admin.dismissReport',
      'app.admin.banUser',
      'app.admin.flagsTitle',
      'app.admin.auditTitle',
      'app.admin.rateTitle',
      'app.admin.announceTitle',
      'app.admin.announceTitleMy',
      'app.admin.announceBodyEn',
      'app.admin.announceCreate',
      'app.admin.announceDelete',
      'web.announcement.dismiss',
      'web.auth.error.registrationClosed',
      'web.auth.error.disposableEmail',
    ];
    for (const key of keys) {
      expect(t('en', key), key).not.toBe(key);
      expect(t('my', key), key).not.toBe(key);
      expect(t('my', key), key).not.toBe(t('en', key));
    }
  });
});

describe('Daily Picks (contract, normalizers, admin, i18n)', () => {
  const contract = {
    dateKey: '2026-12-15',
    refreshAt: '2026-12-16T00:00:00.000Z',
    secondsUntilRefresh: 3600,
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
          interests: ['music', 'books'],
        },
        score: 0.92,
        action: null,
      },
      {
        id: 'pick2',
        candidate: { userId: 'u3', displayName: 'Aye', age: 24, city: 'Mandalay', photos: [] },
        score: 81,
        action: 'SUPER_LIKE',
      },
    ],
  };

  it('normalizes the GET /daily-picks contract shape', () => {
    const picks = normalizeDailyPicks(contract);
    expect(picks.dateKey).toBe('2026-12-15');
    expect(picks.refreshAt).toBe('2026-12-16T00:00:00.000Z');
    expect(picks.secondsUntilRefresh).toBe(3600);
    expect(picks.limit).toBe(5);
    expect(picks.picks).toHaveLength(2);
    expect(picks.picks[0].candidate.id).toBe('u2');
    expect(picks.picks[0].candidate.photoUrl).toBe('https://x/1.jpg');
    expect(picks.picks[0].action).toBeNull();
    expect(picks.picks[1].action).toBe('SUPER_LIKE');
  });

  it('tolerates wrapped/flattened variants and drops id-less picks', () => {
    const picks = normalizeDailyPicks({
      data: {
        date: '2026-12-15',
        nextRefreshAt: '2026-12-16T00:00:00.000Z',
        refreshInSeconds: -5,
        dailyPicksLimit: 3,
        picks: [
          { id: 'p1', userId: 'u9', displayName: 'Flat', action: 'superlike' },
          { candidate: { displayName: 'No ids' } },
        ],
      },
    });
    expect(picks.dateKey).toBe('2026-12-15');
    expect(picks.secondsUntilRefresh).toBe(0);
    expect(picks.limit).toBe(3);
    expect(picks.picks).toHaveLength(1);
    expect(picks.picks[0].candidate.displayName).toBe('Flat');
    expect(picks.picks[0].action).toBe('SUPER_LIKE');
    expect(normalizeDailyPicks(null).picks).toEqual([]);
    expect(normalizeDailyPickAction('super-like')).toBe('SUPER_LIKE');
    expect(normalizeDailyPickAction('NOPE')).toBeNull();
    expect(normalizeDailyPickAction(null)).toBeNull();
  });

  it('action result: updated pick, match info, and bare shapes', () => {
    const withMatch = normalizeDailyPickActionResult(
      {
        pick: { ...contract.picks[0], action: 'LIKE' },
        matched: true,
        match: { id: 'm1', conversationId: 'c1' },
      },
      'LIKE',
    );
    expect(withMatch.matched).toBe(true);
    expect(withMatch.matchId).toBe('m1');
    expect(withMatch.conversationId).toBe('c1');
    expect(withMatch.pick?.action).toBe('LIKE');

    const bare = normalizeDailyPickActionResult({ id: 'pick1', action: 'PASS' }, 'PASS');
    expect(bare.matched).toBe(false);
    expect(bare.action).toBe('PASS');

    const matchOnly = normalizeDailyPickActionResult({ matchId: 'm2' }, 'SUPER_LIKE');
    expect(matchOnly.matched).toBe(true);
    expect(matchOnly.action).toBe('SUPER_LIKE');
    expect(matchOnly.pick).toBeNull();
  });

  it('dailyPicks + action + admin stats hit contract paths and bodies', async () => {
    const calls: { url: string; method?: string; body?: string }[] = [];
    const fetchFn = vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, method: init.method, body: init.body as string });
      if (url.endsWith('/daily-picks')) return json(200, contract);
      if (url.includes('/daily-picks/pick1/action')) {
        return json(200, {
          pick: { ...contract.picks[0], action: 'LIKE' },
          matched: true,
          matchId: 'm1',
          conversationId: 'c1',
        });
      }
      if (url.endsWith('/admin/daily-picks/stats')) {
        return json(200, {
          generatedToday: 120,
          usersWithPicks: 30,
          likes: 40,
          superLikes: 5,
          passes: 20,
          matches: 8,
          actionRate: 54,
          limit: 5,
        });
      }
      return json(404, { message: 'nope' });
    });
    const api = new ApiClient('https://api.example', fetchFn as never, fakeStorage());
    expect((await api.dailyPicks()).picks).toHaveLength(2);
    const result = await api.dailyPickAction('pick1', 'LIKE');
    expect(result.matched).toBe(true);
    expect(calls[1].method).toBe('POST');
    expect(JSON.parse(calls[1].body!)).toEqual({ action: 'LIKE' });
    const stats = await api.adminDailyPicksStats();
    expect(stats.generatedToday).toBe(120);
    expect(stats.actionRate).toBeCloseTo(0.54);
    expect(stats.limit).toBe(5);
    expect(calls.map((c) => c.url)).toEqual([
      'https://api.example/daily-picks',
      'https://api.example/daily-picks/pick1/action',
      'https://api.example/admin/daily-picks/stats',
    ]);
  });

  it('admin stats absent fields stay null; beta settings round-trip dailyPicksLimit', async () => {
    expect(normalizeDailyPicksStats({})).toEqual({
      generatedToday: null,
      totalPicks: null,
      usersWithPicks: null,
      acted: null,
      likes: null,
      superLikes: null,
      passes: null,
      matches: null,
      actionRate: null,
      matchRate: null,
      limit: null,
    });
    // Live API stats shape (actionsToday breakdown, matchRateToday ratio).
    const live = normalizeDailyPicksStats({
      dateKey: '2026-12-15',
      limit: 5,
      totalPicksToday: 120,
      totalPicks: 900,
      uniqueUsersToday: 30,
      actionsToday: { LIKE: 40, SUPER_LIKE: 5, PASS: 20, pending: 55 },
      matchesFromPicksToday: 8,
      matchRateToday: 8 / 45,
    });
    expect(live.generatedToday).toBe(120);
    expect(live.usersWithPicks).toBe(30);
    expect(live.acted).toBe(65);
    expect(live.likes).toBe(40);
    expect(live.matches).toBe(8);
    expect(live.matchRate).toBeCloseTo(8 / 45);
    expect(normalizeBetaSettings({ maxUsers: 0 }).dailyPicksLimit).toBeNull();
    expect(normalizeBetaSettings({ dailyPicksLimit: 7 }).dailyPicksLimit).toBe(7);

    const bodies: string[] = [];
    const fetchFn = vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(init.body as string);
      return json(200, { maxUsers: 0, inviteOnly: false, dailyPicksLimit: 7 });
    });
    const api = new ApiClient('https://api.example', fetchFn as never, fakeStorage());
    const saved = await api.updateAdminBetaSettings({
      maxUsers: null,
      inviteOnly: false,
      dailyPicksLimit: 7,
    });
    expect(saved.dailyPicksLimit).toBe(7);
    expect(JSON.parse(bodies[0]).dailyPicksLimit).toBe(7);
    // Omitted limit is not sent (older APIs never see the field).
    await api.updateAdminBetaSettings({ maxUsers: null, inviteOnly: false });
    expect(JSON.parse(bodies[1])).not.toHaveProperty('dailyPicksLimit');
  });

  it('countdown helpers: split, deadline preference, labels, score', () => {
    expect(splitCountdown(3661)).toEqual({ hours: 1, minutes: 1, seconds: 1 });
    expect(splitCountdown(-10)).toEqual({ hours: 0, minutes: 0, seconds: 0 });
    expect(
      dailyPicksRefreshDeadline(
        { refreshAt: '2026-12-16T00:00:00.000Z', secondsUntilRefresh: 10 },
        1000,
      ),
    ).toBe(Date.parse('2026-12-16T00:00:00.000Z'));
    expect(dailyPicksRefreshDeadline({ refreshAt: 'junk', secondsUntilRefresh: 90 }, 1000)).toBe(
      91000,
    );
    expect(dailyPicksRefreshDeadline({ refreshAt: null, secondsUntilRefresh: null }, 0)).toBeNull();
    expect(countdownLabel('en', 7 * 3600 + 12 * 60)).toBe('7h 12m');
    expect(countdownLabel('en', 12 * 60 + 30)).toBe('12m 30s');
    expect(countdownLabel('my', 3600)).toContain('နာရီ');
    expect(scorePercent(0.92)).toBe(92);
    expect(scorePercent(81)).toBe(81);
  });

  it('dailyPicks.* strings exist in Myanmar and English with key parity', () => {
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
    for (const key of [
      'dailyPicks.nav',
      'dailyPicks.title',
      'dailyPicks.subtitle',
      'dailyPicks.countdown',
      'dailyPicks.refreshIn',
      'dailyPicks.emptyTitle',
      'dailyPicks.emptyBody',
      'dailyPicks.like',
      'dailyPicks.pass',
      'dailyPicks.doneTitle',
      'dailyPicks.doneBody',
    ]) {
      expect(t('my', key), key).not.toBe(t('en', key));
    }
    expect(t('en', 'dailyPicks.refreshIn')).toContain('{hours}');
    expect(t('en', 'dailyPicks.refreshIn')).toContain('{minutes}');
  });
});

describe('Maintenance mode (status, error, settings round-trip)', () => {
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

  it('maintenance mode: status normalize, error classify, settings round-trip', async () => {
    expect(normalizeMaintenanceStatus({})).toEqual({
      maintenanceMode: false,
      messageMy: '',
      messageEn: '',
    });
    expect(
      normalizeMaintenanceStatus({ maintenanceMode: true, messageMy: 'MY', messageEn: 'EN' }),
    ).toEqual({ maintenanceMode: true, messageMy: 'MY', messageEn: 'EN' });
    const err = new ApiError(503, 'EN', 'MAINTENANCE', {
      code: 'MAINTENANCE',
      messageMy: 'MY',
      messageEn: 'EN',
    });
    expect(isMaintenanceError(err)).toBe(true);
    expect(isMaintenanceError(new ApiError(503, 'x', 'OTHER'))).toBe(false);
    expect(maintenanceMessagesFromError(err)).toEqual({ messageMy: 'MY', messageEn: 'EN' });
    expect(normalizeBetaSettings({ maintenanceMode: true }).maintenanceMode).toBe(true);
    const { api, calls } = recordingApi((url) =>
      url.endsWith('/maintenance/status')
        ? json(200, { maintenanceMode: true, messageMy: 'MY', messageEn: 'EN' })
        : json(200, {
            maxUsers: 0,
            inviteOnly: false,
            maintenanceMode: true,
            maintenanceMessageMy: 'MY',
            maintenanceMessageEn: 'EN',
          }),
    );
    expect(await api.maintenanceStatus()).toEqual({
      maintenanceMode: true,
      messageMy: 'MY',
      messageEn: 'EN',
    });
    expect(calls[0].url).toBe('https://api.example/maintenance/status');
    const saved = await api.updateAdminBetaSettings({
      maxUsers: null,
      inviteOnly: false,
      maintenanceMode: true,
      maintenanceMessageMy: 'MY',
      maintenanceMessageEn: 'EN',
    });
    expect(saved.maintenanceMode).toBe(true);
    expect(saved.maintenanceMessageMy).toBe('MY');
    expect(calls[1].body).toEqual({
      maxUsers: 0,
      inviteOnly: false,
      maintenanceMode: true,
      maintenanceMessageMy: 'MY',
      maintenanceMessageEn: 'EN',
    });
    for (const key of [
      'app.admin.maintenance',
      'app.admin.maintenanceBody',
      'app.admin.maintenanceMessageMy',
      'app.admin.maintenanceMessageEn',
      'app.maintenance.title',
      'app.maintenance.body',
    ]) {
      expect(t('en', key).trim(), key).not.toBe('');
      expect(t('my', key).trim(), key).not.toBe('');
      expect(t('my', key), key).not.toBe(t('en', key));
    }
  });
});

describe('Profile photo upload + authenticated display', () => {
  it('validates type and the 5 MB limit', () => {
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

  function photoApi(handler: (url: string, init: RequestInit) => Response) {
    const calls: { url: string; method: string; body: unknown; auth?: string }[] = [];
    const fetchFn = vi.fn(async (url: string, init: RequestInit = {}) => {
      calls.push({
        url,
        method: init.method ?? 'GET',
        body: init.body ? JSON.parse(init.body as string) : undefined,
        auth: (init.headers as Record<string, string> | undefined)?.authorization,
      });
      if (url.endsWith('/auth/telegram')) {
        return json(200, {
          user: { id: 'u1', email: null, role: 'USER', emailVerified: null },
          tokens: { accessToken: 'acc', refreshToken: 'ref' },
        });
      }
      return handler(url, init);
    });
    return {
      api: new ApiClient('https://api.example', fetchFn as never, fakeStorage()),
      calls,
    };
  }

  it('upload POSTs {imageBase64} to /profile/photo and returns the profile', async () => {
    const { api, calls } = photoApi(() =>
      json(200, {
        displayName: 'Thiri',
        photoUrl: '/profile/photos/k1',
        photos: ['/profile/photos/k1'],
      }),
    );
    await api.telegramLogin('init-data');
    const file = new Blob([new Uint8Array([104, 105])], { type: 'image/png' });
    const profile = await api.uploadProfilePhoto(file);
    expect(profile.photoUrl).toBe('/profile/photos/k1');
    expect(calls[1]).toMatchObject({
      url: 'https://api.example/profile/photo',
      method: 'POST',
      body: { imageBase64: 'aGk=' },
      auth: 'Bearer acc',
    });
  });

  it('upload rejects invalid files before any request', async () => {
    const { api, calls } = photoApi(() => json(200, {}));
    await expect(
      api.uploadProfilePhoto(new Blob(['x'], { type: 'image/gif' })),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      api.uploadProfilePhoto(
        new Blob([new Uint8Array(MAX_PROFILE_PHOTO_BYTES + 1)], { type: 'image/jpeg' }),
      ),
    ).rejects.toMatchObject({ status: 400 });
    expect(calls).toHaveLength(0);
  });

  it('remove DELETEs /profile/photo and returns the profile without a photo', async () => {
    const { api, calls } = photoApi(() =>
      json(200, { displayName: 'Thiri', photoUrl: null, photos: [] }),
    );
    await api.telegramLogin('init-data');
    const profile = await api.deleteProfilePhoto();
    expect(profile.photoUrl).toBeNull();
    expect(calls[1]).toMatchObject({
      url: 'https://api.example/profile/photo',
      method: 'DELETE',
      auth: 'Bearer acc',
    });
  });

  it('saving the profile form sends no photoUrl/photos', async () => {
    const { api, calls } = photoApi(() => json(200, { displayName: 'Thiri' }));
    await api.updateProfile({ displayName: 'Thiri', city: 'Yangon' });
    expect(calls[0].body).toEqual({ displayName: 'Thiri', city: 'Yangon' });
    expect(calls[0].body).not.toHaveProperty('photoUrl');
    expect(calls[0].body).not.toHaveProperty('photos');
  });

  it('resolvePhotoSrc passes external URLs through and fetches protected paths with auth, cached', async () => {
    const createObjectURL = vi.fn(() => 'blob:mock-photo');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL }));
    try {
      let photoCalls = 0;
      const { api, calls } = photoApi(() => {
        photoCalls++;
        return new Response(new Blob(['jpeg-bytes'], { type: 'image/jpeg' }), { status: 200 });
      });
      await api.telegramLogin('init-data');

      expect(await api.resolvePhotoSrc('https://img.example/a.jpg')).toBe(
        'https://img.example/a.jpg',
      );
      expect(await api.resolvePhotoSrc(null)).toBeNull();
      expect(photoCalls).toBe(0);

      expect(await api.resolvePhotoSrc('/profile/photos/k1')).toBe('blob:mock-photo');
      expect(await api.resolvePhotoSrc('/profile/photos/k1')).toBe('blob:mock-photo');
      expect(photoCalls).toBe(1);
      expect(calls[1]).toMatchObject({
        url: 'https://api.example/profile/photos/k1',
        method: 'GET',
        auth: 'Bearer acc',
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
      const { api } = photoApi(() => {
        attempts++;
        return attempts === 1
          ? json(404, { message: 'not found' })
          : new Response(new Blob(['x'], { type: 'image/jpeg' }), { status: 200 });
      });
      await api.telegramLogin('init-data');
      expect(await api.resolvePhotoSrc('/profile/photos/k2')).toBeNull();
      expect(await api.resolvePhotoSrc('/profile/photos/k2')).toBe('blob:retry-photo');
      expect(attempts).toBe(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('photo upload strings exist in Myanmar and English; Photo URL label is gone', () => {
    const keys = [
      'app.profile.photo',
      'app.profile.photoHint',
      'app.profile.photoNone',
      'app.profile.photoUpload',
      'app.profile.photoChange',
      'app.profile.photoRemove',
      'app.profile.photoPreview',
      'app.profile.photoUploading',
      'app.profile.photoRemoving',
      'app.profile.photoUploaded',
      'app.profile.photoRemoved',
      'app.profile.photoErrorType',
      'app.profile.photoErrorTooLarge',
      'app.profile.photoErrorFailed',
      'app.profile.photoRemoveFailed',
    ];
    for (const key of keys) {
      expect(t('en', key).trim(), key).not.toBe('');
      expect(t('my', key).trim(), key).not.toBe('');
      expect(t('my', key), key).not.toBe(t('en', key));
    }
    expect(catalogs.en).not.toHaveProperty('app.profile.photoUrl');
    expect(catalogs.my).not.toHaveProperty('app.profile.photoUrl');
    expect(catalogs.en).not.toHaveProperty('app.profile.photoUrlPh');
    expect(catalogs.my).not.toHaveProperty('app.profile.photoUrlPh');
  });
});

describe('Stories (contract, normalizers, client, admin, i18n)', () => {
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
            bgColor: '#ff4d8d',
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
        author: { id: 'u2', displayName: 'Thiri', photoUrl: 'https://img.example/t.jpg' },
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
            author: { id: 'u2', displayName: 'Thiri', photoUrl: 'https://img.example/t.jpg' },
          },
        ],
      },
    ],
    nextCursor: 'cursor-2',
  };

  it('normalizes the feed contract', () => {
    const feed = normalizeStoriesFeed(FEED);
    expect(feed.nextCursor).toBe('cursor-2');
    expect(feed.groups).toHaveLength(2);
    expect(feed.groups[0].isOwn).toBe(true);
    expect(feed.groups[0].stories[0]).toMatchObject({
      type: 'TEXT',
      text: 'Hello Yangon',
      bgColor: '#ff4d8d',
      photoUrl: null,
      viewCount: 3,
    });
    expect(feed.groups[1].hasUnviewed).toBe(true);
    expect(feed.groups[1].stories[0]).toMatchObject({
      type: 'PHOTO',
      photoUrl: '/stories/media/key2',
      reactedByMe: true,
      viewedByMe: false,
    });
    expect(normalizeStoriesFeed(null)).toEqual({ groups: [], nextCursor: null });
  });

  it('tolerates caption/mediaKey variants and drops id-less stories', () => {
    const feed = normalizeStoriesFeed({
      groups: [
        {
          author: { id: 'u3', displayName: 'Aye' },
          stories: [
            { id: 's3', type: 'PHOTO', caption: 'Hi', mediaKey: 'k3' },
            { type: 'TEXT', text: 'no id' },
          ],
        },
      ],
    });
    expect(feed.groups[0].stories).toHaveLength(1);
    expect(feed.groups[0].stories[0].text).toBe('Hi');
    expect(feed.groups[0].stories[0].photoUrl).toBe('/stories/media/k3');
    // hasUnviewed derived when the API omits it
    expect(feed.groups[0].hasUnviewed).toBe(true);
    expect(storyMediaPath('bare-key')).toBe('/stories/media/bare-key');
    expect(storyMediaPath('https://img.example/a.jpg')).toBe('https://img.example/a.jpg');
    expect(isProtectedPhotoPath('/stories/media/key2')).toBe(true);
  });

  it('normalizes viewers, reaction and admin stats defensively', () => {
    expect(
      normalizeStoryViewers({
        viewCount: 2,
        viewers: [
          {
            id: 'u2',
            displayName: 'Thiri',
            photoUrl: null,
            viewedAt: '2026-12-15T02:00:00Z',
            reacted: true,
          },
          { displayName: 'No id' },
        ],
      }),
    ).toEqual({
      viewCount: 2,
      viewers: [
        {
          id: 'u2',
          displayName: 'Thiri',
          photoUrl: null,
          viewedAt: '2026-12-15T02:00:00Z',
          reacted: true,
        },
      ],
    });
    expect(normalizeStoryReaction({ reacted: true, reactionCount: 4 })).toEqual({
      reacted: true,
      reactionCount: 4,
    });
    expect(normalizeStoriesStats({})).toEqual({
      active: null,
      today: null,
      total: null,
      photo: null,
      text: null,
      views: null,
      reactions: null,
      authors: null,
      reports: null,
    });
    expect(
      normalizeStoriesStats({
        activeStories: 5,
        storiesToday: 7,
        totalViews: 42,
        uniqueAuthors: 3,
      }),
    ).toMatchObject({ active: 5, today: 7, views: 42, authors: 3 });
  });

  it('storyTimeLabel buckets minutes/hours', () => {
    const tr = (key: string) => t('en', key);
    const now = Date.parse('2026-12-15T12:00:00Z');
    expect(storyTimeLabel(tr, '2026-12-15T11:59:30Z', now)).toBe('Just now');
    expect(storyTimeLabel(tr, '2026-12-15T11:30:00Z', now)).toBe('30m ago');
    expect(storyTimeLabel(tr, '2026-12-15T09:00:00Z', now)).toBe('3h ago');
    expect(storyTimeLabel(tr, null, now)).toBe('');
    expect(STORY_VIEW_MS).toBe(5000);
    expect(STORY_BG_COLORS.length).toBeGreaterThanOrEqual(6);
  });

  it('client hits every contract path/body with bearer auth', async () => {
    const calls: { url: string; method: string; body: unknown; auth?: string }[] = [];
    const fetchFn = vi.fn(async (url: string, init: RequestInit = {}) => {
      calls.push({
        url,
        method: init.method ?? 'GET',
        body: init.body ? JSON.parse(init.body as string) : undefined,
        auth: (init.headers as Record<string, string> | undefined)?.authorization,
      });
      if (url.endsWith('/auth/telegram')) {
        return json(200, {
          user: { id: 'u1', email: null, role: 'USER', emailVerified: null },
          tokens: { accessToken: 'acc', refreshToken: 'ref' },
        });
      }
      if (url.includes('/stories/feed')) return json(200, FEED);
      if (url.endsWith('/stories') && init.method === 'POST') {
        return json(201, { story: FEED.groups[0].stories[0] });
      }
      if (url.endsWith('/react')) return json(200, { reacted: true, reactionCount: 3 });
      if (url.endsWith('/viewers')) return json(200, { viewCount: 1, viewers: [] });
      if (url.endsWith('/admin/stories/stats')) return json(200, { activeStories: 5 });
      return json(200, {});
    });
    const api = new ApiClient('https://api.example', fetchFn as never, fakeStorage());
    await api.telegramLogin('init-data');

    expect((await api.storiesFeed()).groups).toHaveLength(2);
    await api.storiesFeed('cursor-2');
    const created = await api.createStory({ type: 'TEXT', text: 'Hi', bgColor: '#ff4d8d' });
    expect(created?.id).toBe('s1');
    const file = new Blob([new Uint8Array([104, 105])], { type: 'image/png' });
    await api.createPhotoStory(file, 'Caption');
    await api.viewStory('s2');
    expect(await api.reactStory('s2')).toEqual({ reacted: true, reactionCount: 3 });
    expect((await api.storyViewers('s1')).viewCount).toBe(1);
    await api.reportStory('s2', 'spam');
    await api.deleteStory('s1');
    expect((await api.adminStoriesStats()).active).toBe(5);

    const byPath = calls
      .slice(1)
      .map((c) => `${c.method} ${c.url.replace('https://api.example', '')}`);
    expect(byPath).toEqual([
      'GET /stories/feed',
      'GET /stories/feed?cursor=cursor-2',
      'POST /stories',
      'POST /stories',
      'POST /stories/s2/view',
      'POST /stories/s2/react',
      'GET /stories/s1/viewers',
      'POST /stories/s2/report',
      'DELETE /stories/s1',
      'GET /admin/stories/stats',
    ]);
    expect(calls[3].body).toEqual({ type: 'TEXT', text: 'Hi', bgColor: '#ff4d8d' });
    expect(calls[4].body).toEqual({ type: 'PHOTO', imageBase64: 'aGk=', caption: 'Caption' });
    expect(calls[8].body).toEqual({ reason: 'spam' });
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
        if (url.endsWith('/auth/telegram')) {
          return json(200, {
            user: { id: 'u1', email: null, role: 'USER', emailVerified: null },
            tokens: { accessToken: 'acc', refreshToken: 'ref' },
          });
        }
        mediaCalls++;
        return new Response(new Blob(['jpeg'], { type: 'image/jpeg' }), { status: 200 });
      });
      const api = new ApiClient('https://api.example', fetchFn as never, fakeStorage());
      await api.telegramLogin('init-data');
      expect(await api.resolvePhotoSrc('/stories/media/key2')).toBe('blob:story-media');
      expect(await api.resolvePhotoSrc('/stories/media/key2')).toBe('blob:story-media');
      expect(mediaCalls).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('stories.* strings exist in Myanmar and English with key parity', () => {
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
    expect(t('en', 'stories.uploading')).toContain('{percent}');
    expect(t('en', 'stories.views')).toContain('{count}');
    expect(t('my', 'stories.addStory')).not.toBe(t('en', 'stories.addStory'));
  });
});

describe('Compatibility Quiz (contract, helpers, admin, i18n)', () => {
  const questionsPayload = {
    questions: [
      {
        id: 'q2',
        category: 'INTERESTS',
        textMy: 'စိတ်ဝင်စားမှု?',
        textEn: 'Interests?',
        type: 'MULTI',
        options: [
          { id: 'music', labelMy: 'ဂီတ', labelEn: 'Music' },
          { id: 'travel', labelMy: 'ခရီး', labelEn: 'Travel' },
        ],
        sortOrder: 2,
      },
      {
        id: 'q1',
        category: 'PERSONALITY',
        textMy: 'ကိုယ်ရည်ကိုယ်သွေး?',
        textEn: 'Personality?',
        type: 'SINGLE',
        options: [
          { id: 'calm', labelMy: 'အေးဆေး', labelEn: 'Calm' },
          { id: 'bold', labelMy: 'ရဲရင့်', labelEn: 'Bold' },
        ],
        sortOrder: 1,
      },
      { category: 'VALUES', textEn: 'No id — dropped', options: [{ id: 'x', labelEn: 'X' }] },
    ],
  };

  it('normalizes questions (sorted), me, compatibility and stats defensively', () => {
    const questions = normalizeQuizQuestions(questionsPayload);
    expect(questions.map((q) => q.id)).toEqual(['q1', 'q2']);
    expect(questions[0].isActive).toBe(true);
    expect(normalizeQuizQuestions(null)).toEqual([]);

    const me = normalizeQuizMe({
      answers: { q1: ['calm', 'calm'], q2: 'music' },
      completedAt: null,
      answeredCount: 2,
      totalQuestions: 4,
      progressPercent: 50,
    });
    expect(me.answers).toEqual({ q1: ['calm'], q2: ['music'] });
    expect(me.progressPercent).toBe(50);
    expect(normalizeQuizMe({ answers: { q1: ['calm'] } }).answeredCount).toBe(1);

    expect(normalizeQuizCompatibility({ available: false, reason: 'INCOMPLETE' })).toEqual({
      available: false,
      reason: 'INCOMPLETE',
    });
    // Unavailable never invents a score, even if one sneaks into the payload.
    expect(normalizeQuizCompatibility({ score: 99 })).toEqual({
      available: false,
      reason: 'INCOMPLETE',
    });
    const compat = normalizeQuizCompatibility({
      available: true,
      score: 87.6,
      categories: [
        { category: 'VALUES', score: 92 },
        { category: 'INTERESTS', score: 0.7 },
        { score: 50 },
      ],
      strengths: ['values'],
      differences: ['lifestyle'],
    });
    expect(compat).toEqual({
      available: true,
      score: 88,
      categories: [
        { category: 'VALUES', score: 92 },
        { category: 'INTERESTS', score: 70 },
      ],
      strengths: ['VALUES'],
      differences: ['LIFESTYLE'],
    });

    expect(
      normalizeQuizStats({
        totalQuestions: 12,
        activeQuestions: 10,
        submissions: 40,
        completed: 25,
        completionRate: 0.625,
        avgCompatibilityScore: 74,
      }),
    ).toEqual({
      totalQuestions: 12,
      activeQuestions: 10,
      submissions: 40,
      completed: 25,
      completionRate: 63,
      avgCompatibilityScore: 74,
    });
    expect(normalizeQuizStats({}).totalQuestions).toBeNull();
    expect(normalizeCompatibilityScore(null)).toBeNull();
    expect(normalizeCompatibilityScore(0)).toBe(0);
  });

  it('answer helpers: toggle single/multi, clean, progress, resume, complete', () => {
    const questions = normalizeQuizQuestions(questionsPayload);
    let answers = toggleQuizAnswer({}, questions[0], 'calm');
    answers = toggleQuizAnswer(answers, questions[0], 'bold');
    expect(answers).toEqual({ q1: ['bold'] }); // SINGLE replaces
    answers = toggleQuizAnswer(answers, questions[1], 'music');
    answers = toggleQuizAnswer(answers, questions[1], 'travel');
    answers = toggleQuizAnswer(answers, questions[1], 'music');
    expect(answers.q2).toEqual(['travel']); // MULTI toggles off
    expect(quizAnsweredCount(questions, answers)).toBe(2);
    expect(quizProgressPercent(questions, answers)).toBe(100);
    expect(isQuizComplete(questions, answers)).toBe(true);
    expect(firstUnansweredQuizIndex(questions, { q1: ['calm'] })).toBe(1);
    expect(firstUnansweredQuizIndex(questions, answers)).toBe(-1);
    expect(quizProgressPercent([], {})).toBe(0);
    expect(isQuizComplete([], {})).toBe(false);
    expect(
      cleanQuizAnswers(questions, {
        q1: ['calm', 'bold', 'nope'],
        q2: ['music', 'music'],
        zz: ['x'],
      }),
    ).toEqual({ q1: ['calm'], q2: ['music'] });
  });

  it('discover + daily-pick profiles carry compatibilityScore (null when absent)', () => {
    expect(normalizeDiscover([{ id: 'u2', compatibilityScore: 87 }])[0].compatibilityScore).toBe(
      87,
    );
    expect(normalizeDiscover([{ id: 'u2' }])[0].compatibilityScore).toBeNull();
    const picks = normalizeDailyPicks({
      picks: [
        { id: 'p1', candidate: { userId: 'u2', compatibilityScore: 0.91 } },
        { id: 'p2', candidate: { userId: 'u3' }, compatibilityScore: 66 },
        { id: 'p3', candidate: { userId: 'u4' } },
      ],
    });
    expect(picks.picks.map((p) => p.candidate.compatibilityScore)).toEqual([91, 66, null]);
  });

  it('admin question form builder validates lines and preserves option ids', () => {
    const base = {
      category: 'VALUES',
      type: 'SINGLE' as const,
      textMy: 'မေးခွန်း',
      textEn: 'Question',
      optionsMy: 'တစ်ခု\nနှစ်ခု',
      optionsEn: 'One\nTwo',
      sortOrder: '3',
      isActive: true,
      optionIds: ['o1', undefined],
    };
    expect(buildAdminQuizQuestionInput(base)).toEqual({
      input: {
        category: 'VALUES',
        type: 'SINGLE',
        textMy: 'မေးခွန်း',
        textEn: 'Question',
        options: [
          { id: 'o1', labelMy: 'တစ်ခု', labelEn: 'One' },
          { labelMy: 'နှစ်ခု', labelEn: 'Two' },
        ],
        sortOrder: 3,
        active: true,
      },
    });
    expect(buildAdminQuizQuestionInput({ ...base, optionsEn: 'One' })).toEqual({
      error: 'invalid',
    });
    expect(buildAdminQuizQuestionInput({ ...base, optionsEn: 'One\nTwo\nThree' })).toEqual({
      error: 'mismatch',
    });
    expect(buildAdminQuizQuestionInput({ ...base, textEn: ' ' })).toEqual({ error: 'invalid' });
  });

  it('quiz + admin endpoints hit contract paths, methods and bodies', async () => {
    const calls: { url: string; method: string; body: unknown }[] = [];
    const fetchFn = vi.fn(async (url: string, init: RequestInit = {}) => {
      calls.push({
        url,
        method: init.method ?? 'GET',
        body: init.body ? JSON.parse(init.body as string) : undefined,
      });
      if (url.endsWith('/quiz/questions') && !url.includes('/admin/'))
        return json(200, questionsPayload);
      if (url.endsWith('/quiz/me')) {
        return json(200, {
          answers: { q1: ['calm'] },
          completedAt: null,
          answeredCount: 1,
          totalQuestions: 2,
          progressPercent: 50,
        });
      }
      if (url.includes('/quiz/compatibility/')) {
        return json(200, {
          available: true,
          score: 80,
          categories: [],
          strengths: [],
          differences: [],
        });
      }
      if (url.endsWith('/admin/quiz/stats')) return json(200, { totalQuestions: 2 });
      if (url.includes('/admin/quiz/questions')) {
        return (init.method ?? 'GET') === 'GET'
          ? json(200, {
              questions: [{ ...questionsPayload.questions[1], isActive: false }],
            })
          : json(200, { question: { ...questionsPayload.questions[1], isActive: false } });
      }
      return json(200, { answers: {}, completedAt: '2026-12-15T00:00:00Z' });
    });
    const api = new ApiClient('https://api.example', fetchFn as never, fakeStorage());
    expect((await api.quizQuestions()).map((q) => q.id)).toEqual(['q1', 'q2']);
    expect((await api.quizMe()).progressPercent).toBe(50);
    await api.saveQuizProgress({ q1: ['calm'] });
    await api.submitQuiz({ q1: ['calm'], q2: ['music'] });
    await api.deleteQuizAnswers();
    const compat = await api.quizCompatibility('u 2');
    expect(compat.available && compat.score).toBe(80);
    expect((await api.adminQuizQuestions())[0].isActive).toBe(false);
    const input = {
      category: 'VALUES',
      type: 'SINGLE' as const,
      textMy: 'မေး',
      textEn: 'Q',
      options: [
        { labelMy: 'က', labelEn: 'A' },
        { labelMy: 'ခ', labelEn: 'B' },
      ],
      sortOrder: 1,
      active: true,
    };
    await api.createAdminQuizQuestion(input);
    await api.updateAdminQuizQuestion('q1', { ...input, active: false });
    await api.deleteAdminQuizQuestion('q1');
    expect((await api.adminQuizStats()).totalQuestions).toBe(2);
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'GET https://api.example/quiz/questions',
      'GET https://api.example/quiz/me',
      'PUT https://api.example/quiz/me/progress',
      'POST https://api.example/quiz/me/submit',
      'DELETE https://api.example/quiz/me',
      'GET https://api.example/quiz/compatibility/u%202',
      'GET https://api.example/admin/quiz/questions',
      'POST https://api.example/admin/quiz/questions',
      'PUT https://api.example/admin/quiz/questions/q1',
      'DELETE https://api.example/admin/quiz/questions/q1',
      'GET https://api.example/admin/quiz/stats',
    ]);
    expect(calls[2].body).toEqual({ answers: { q1: ['calm'] } });
    expect(calls[3].body).toEqual({ answers: { q1: ['calm'], q2: ['music'] } });
    expect(calls[8].body).toMatchObject({ active: false, category: 'VALUES' });
  });

  it('quiz.* strings exist in Myanmar and English with key parity', () => {
    const keys = (locale: 'en' | 'my') =>
      Object.keys(catalogs[locale])
        .filter((k) => k.startsWith('quiz.'))
        .sort();
    expect(keys('en').length).toBeGreaterThanOrEqual(90);
    expect(keys('my')).toEqual(keys('en'));
    for (const key of keys('en')) {
      expect(t('en', key).trim(), key).not.toBe('');
      expect(t('my', key).trim(), key).not.toBe('');
    }
    for (const category of QUIZ_CATEGORIES) {
      expect(t('my', `quiz.category.${category}`)).not.toBe(t('en', `quiz.category.${category}`));
    }
    expect(t('en', 'quiz.disclaimer')).toContain('not a guarantee');
    expect(t('my', 'quiz.title')).not.toBe(t('en', 'quiz.title'));
    expect(t('en', 'quiz.compatibility.badge')).toContain('{score}');
    expect(t('en', 'quiz.questionOf')).toContain('{current}');
  });
});

describe('Voice Intro (helpers, normalizers, client, i18n)', () => {
  it('prefers audio/mp4, then ogg, and never falls back to webm', () => {
    expect(pickRecordingMimeType(() => true)).toBe('audio/mp4');
    expect(pickRecordingMimeType((m) => m.startsWith('audio/ogg'))).toBe('audio/ogg;codecs=opus');
    expect(pickRecordingMimeType((m) => m === 'audio/ogg')).toBe('audio/ogg');
    // Chrome-style webm-only support must report unsupported, not record webm.
    expect(pickRecordingMimeType((m) => m.includes('webm'))).toBeNull();
    expect(pickRecordingMimeType(() => false)).toBeNull();
  });

  it('accepts only M4A/MP3/AAC/OGG files and validates duration', () => {
    expect(VOICE_FILE_ACCEPT).toBe('.m4a,.mp3,.aac,.ogg');
    expect(VOICE_MAX_DURATION_SEC).toBe(30);
    for (const name of ['a.m4a', 'a.mp3', 'a.aac', 'a.ogg', 'A.M4A']) {
      expect(isSupportedVoiceFile({ name, type: '' }), name).toBe(true);
    }
    expect(isSupportedVoiceFile({ name: 'a.webm', type: 'audio/webm' })).toBe(false);
    expect(isSupportedVoiceFile({ name: 'a.wav', type: 'audio/wav' })).toBe(false);
    expect(validateVoiceDuration(30)).toBeNull();
    expect(validateVoiceDuration(31)).toBe('tooLong');
    expect(validateVoiceDuration(0)).toBe('invalid');
    expect(voiceDurationForUpload(12.4)).toBe(12);
    expect(voiceDurationForUpload(0.2)).toBe(1);
    expect(formatVoiceTime(75)).toBe('1:15');
    expect(formatVoiceTime(null)).toBe('0:00');
    expect(voicePlaybackPath('u 1')).toBe('/profile/voice-intro/u%201/audio');
    expect(voicePlaybackPath(null)).toBeNull();
  });

  it('normalizes me / profile / discover / daily-picks voice fields', () => {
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
    expect(normalizeMyVoiceIntro({ hasVoiceIntro: false }).hasVoiceIntro).toBe(false);
    expect(normalizeMyVoiceIntro(null).hasVoiceIntro).toBe(false);

    const profile = normalizeProfile({
      displayName: 'Thiri',
      hasVoiceIntro: true,
      voiceIntro: { durationSec: 11, playbackPath: '/profile/voice-intro/u1/audio' },
    });
    expect(profile.hasVoiceIntro).toBe(true);
    expect(profile.voiceIntro?.durationSec).toBe(11);
    expect(normalizeProfile({ displayName: 'Aung', voiceIntro: null }).hasVoiceIntro).toBe(false);

    const discover = normalizeDiscover([
      {
        id: 'u2',
        displayName: 'Thiri',
        hasVoiceIntro: true,
        voiceIntro: { durationSec: 8, playbackPath: '/profile/voice-intro/u2/audio' },
      },
      { id: 'u3', displayName: 'Aung' },
    ]);
    expect(discover[0].hasVoiceIntro).toBe(true);
    expect(discover[0].voiceIntro?.playbackPath).toBe('/profile/voice-intro/u2/audio');
    expect(discover[1].hasVoiceIntro).toBe(false);
    expect(discover[1].voiceIntro).toBeNull();

    const picks = normalizeDailyPicks({
      picks: [
        {
          id: 'p1',
          candidate: {
            userId: 'u2',
            hasVoiceIntro: true,
            voiceIntro: { durationSec: 8, playbackPath: '/profile/voice-intro/u2/audio' },
          },
        },
        {
          id: 'p2',
          hasVoiceIntro: true,
          voiceIntro: { durationSec: 7, playbackPath: '/profile/voice-intro/u3/audio' },
          candidate: { userId: 'u3' },
        },
      ],
    });
    expect(picks.picks[0].candidate.hasVoiceIntro).toBe(true);
    expect(picks.picks[1].candidate.voiceIntro?.durationSec).toBe(7);
  });

  function voiceApi(handler: (url: string, init: RequestInit) => Response) {
    const calls: { url: string; method: string; body: unknown; auth?: string }[] = [];
    const fetchFn = vi.fn(async (url: string, init: RequestInit = {}) => {
      calls.push({
        url,
        method: init.method ?? 'GET',
        body: init.body ? JSON.parse(init.body as string) : undefined,
        auth: (init.headers as Record<string, string> | undefined)?.authorization,
      });
      if (url.endsWith('/auth/telegram')) {
        return json(200, {
          user: { id: 'u1', email: null, role: 'USER', emailVerified: null },
          tokens: { accessToken: 'acc', refreshToken: 'ref' },
        });
      }
      return handler(url, init);
    });
    return { api: new ApiClient('https://api.example', fetchFn as never, fakeStorage()), calls };
  }

  it('me / upload / delete / report hit the contract routes with auth', async () => {
    const { api, calls } = voiceApi((url) =>
      url.endsWith('/profile/voice-intro/me')
        ? json(200, {
            hasVoiceIntro: true,
            durationSec: 14,
            playbackPath: '/profile/voice-intro/u1/audio',
          })
        : json(200, { ok: true }),
    );
    await api.telegramLogin('init-data');
    expect((await api.getMyVoiceIntro()).durationSec).toBe(14);
    const uploaded = await api.uploadVoiceIntro(
      new Blob([new Uint8Array([104, 105])], { type: 'audio/mp4' }),
      12.4,
    );
    expect(uploaded.hasVoiceIntro).toBe(true);
    expect(uploaded.durationSec).toBe(12);
    expect((await api.deleteVoiceIntro()).hasVoiceIntro).toBe(false);
    await api.reportVoiceIntro('u2', 'inappropriate');

    expect(calls[1]).toMatchObject({
      url: 'https://api.example/profile/voice-intro/me',
      method: 'GET',
      auth: 'Bearer acc',
    });
    expect(calls[2]).toMatchObject({
      url: 'https://api.example/profile/voice-intro',
      method: 'POST',
      body: { audioBase64: 'aGk=', durationSec: 12 },
      auth: 'Bearer acc',
    });
    expect(calls[3]).toMatchObject({
      url: 'https://api.example/profile/voice-intro',
      method: 'DELETE',
    });
    expect(calls[4]).toMatchObject({
      url: 'https://api.example/profile/voice-intro/u2/report',
      method: 'POST',
      body: { reason: 'inappropriate' },
    });
  });

  it('upload rejects empty / over-long audio before any request', async () => {
    const { api, calls } = voiceApi(() => json(200, {}));
    await expect(
      api.uploadVoiceIntro(new Blob([], { type: 'audio/mp4' }), 5),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      api.uploadVoiceIntro(new Blob(['x'], { type: 'audio/mp4' }), 45),
    ).rejects.toMatchObject({ status: 400 });
    expect(calls).toHaveLength(0);
  });

  it('fetchVoiceIntroObjectUrl sends auth and returns a blob URL (uncached)', async () => {
    let n = 0;
    const createObjectURL = vi.fn(() => `blob:voice-${++n}`);
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() }));
    try {
      const { api, calls } = voiceApi(
        () => new Response(new Blob(['m4a-bytes'], { type: 'audio/mp4' }), { status: 200 }),
      );
      await api.telegramLogin('init-data');
      expect(await api.fetchVoiceIntroObjectUrl('/profile/voice-intro/u2/audio')).toBe(
        'blob:voice-1',
      );
      // A replaced intro reuses the path, so playback must re-fetch.
      expect(await api.fetchVoiceIntroObjectUrl('/profile/voice-intro/u2/audio')).toBe(
        'blob:voice-2',
      );
      expect(calls[1]).toMatchObject({
        url: 'https://api.example/profile/voice-intro/u2/audio',
        method: 'GET',
        auth: 'Bearer acc',
      });
      expect(await api.fetchVoiceIntroObjectUrl('https://cdn.example/a.m4a')).toBe(
        'https://cdn.example/a.m4a',
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('normalizes admin voice stats / reports (incl. replaced intro)', () => {
    expect(
      normalizeVoiceIntroStats({
        totalVoiceIntros: 12,
        usersWithVoiceIntro: 12,
        totalSizeBytes: 1234567,
        averageDurationSec: 14.25,
        byContentType: { 'audio/ogg': 3, 'audio/mp4': 9, junk: 'x' },
        uploadsLast24h: 2,
        voiceIntroReports: 4,
        openVoiceIntroReports: 1,
        maxBytes: 6291456,
      }),
    ).toEqual({
      total: 12,
      users: 12,
      totalSizeBytes: 1234567,
      averageDurationSec: 14.25,
      byContentType: [
        { contentType: 'audio/mp4', count: 9 },
        { contentType: 'audio/ogg', count: 3 },
      ],
      uploadsLast24h: 2,
      reports: 4,
      openReports: 1,
      maxBytes: 6291456,
    });
    expect(normalizeVoiceIntroStats(null).total).toBeNull();
    expect(formatVoiceBytes(512)).toBe('512 B');
    expect(formatVoiceBytes(1536)).toBe('1.5 KB');
    expect(formatVoiceBytes(1234567)).toBe('1.2 MB');
    expect(formatVoiceBytes(null)).toBe('—');
    expect(adminVoiceIntroAudioPath('u 1')).toBe('/admin/voice-intros/u%201/audio');

    const reports = normalizeAdminVoiceIntroReports({
      reports: [
        {
          id: 'r1',
          voiceIntroId: 'v1',
          voiceIntro: { id: 'v1', durationSec: 9, contentType: 'audio/mp4' },
          reason: 'inappropriate',
          details: 'bad words',
          status: 'OPEN',
          createdAt: '2026-12-15T00:00:00.000Z',
          reporter: { id: 'u9', displayName: 'Reporter' },
          reported: { id: 'u2', displayName: 'Reported', hasVoiceIntro: true },
        },
        {
          // Reported recording replaced: voiceIntro null, user has a new one.
          id: 'r2',
          voiceIntroId: null,
          voiceIntro: null,
          reason: 'spam',
          details: null,
          status: 'REVIEWED',
          createdAt: '2026-12-14T00:00:00.000Z',
          reporter: { id: 'u9', displayName: 'Reporter' },
          reported: { id: 'u3', displayName: 'Replaced', hasVoiceIntro: true },
        },
        { id: '', reported: { id: 'u4' } },
      ],
    });
    expect(reports).toHaveLength(2);
    expect(reports[0]).toMatchObject({
      isCurrentIntro: true,
      durationSec: 9,
      contentType: 'audio/mp4',
      status: 'OPEN',
      reported: { id: 'u2', displayName: 'Reported', hasVoiceIntro: true },
    });
    expect(reports[1]).toMatchObject({
      isCurrentIntro: false,
      voiceIntroId: null,
      durationSec: null,
      reported: { id: 'u3', hasVoiceIntro: true },
    });
    expect(normalizeAdminVoiceIntroReports(null)).toEqual([]);
  });

  it('admin voice stats / reports / delete / audio hit the contract routes', async () => {
    const createObjectURL = vi.fn(() => 'blob:admin-voice');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() }));
    try {
      const { api, calls } = voiceApi((url) =>
        url.includes('/admin/voice-intros/stats')
          ? json(200, { totalVoiceIntros: 3, openVoiceIntroReports: 1 })
          : url.includes('/admin/voice-intros/reports')
            ? json(200, { reports: [] })
            : url.endsWith('/audio')
              ? new Response(new Blob(['m4a'], { type: 'audio/mp4' }), { status: 200 })
              : json(200, { deleted: true }),
      );
      await api.telegramLogin('init-data');
      expect((await api.adminVoiceIntroStats()).total).toBe(3);
      expect(await api.adminVoiceIntroReports('OPEN')).toEqual([]);
      expect(await api.adminVoiceIntroReports()).toEqual([]);
      await api.adminDeleteVoiceIntro('u2');
      expect(await api.adminVoiceIntroAudioObjectUrl('u2')).toBe('blob:admin-voice');

      expect(calls[1]).toMatchObject({
        url: 'https://api.example/admin/voice-intros/stats',
        method: 'GET',
      });
      expect(calls[2].url).toBe('https://api.example/admin/voice-intros/reports?status=OPEN');
      expect(calls[3].url).toBe('https://api.example/admin/voice-intros/reports');
      expect(calls[4]).toMatchObject({
        url: 'https://api.example/admin/voice-intros/u2',
        method: 'DELETE',
      });
      expect(calls[5]).toMatchObject({
        url: 'https://api.example/admin/voice-intros/u2/audio',
        method: 'GET',
      });
      for (const call of calls.slice(1)) expect(call.auth).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('voice.* i18n keys exist in Myanmar and English with parity', () => {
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
