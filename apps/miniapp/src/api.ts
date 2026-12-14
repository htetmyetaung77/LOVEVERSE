export interface SessionUser {
  id: string;
  email: string | null;
  role: string;
  emailVerified: string | null;
  onboardingCompleted?: boolean;
}

export interface Tokens {
  accessToken: string;
  refreshToken: string;
  accessExpiresInSeconds?: number;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

const REFRESH_KEY = 'loveverse.refreshToken';

// ---- Phase 5 domain types (API contract; shapes normalized defensively) ----

export interface Profile {
  id?: string;
  displayName: string | null;
  bio: string | null;
  gender: string | null;
  lookingFor: string | null;
  interests: string[];
  city: string | null;
  countryCode: string | null;
  photoUrl: string | null;
  photos: string[];
  /** 0-100, or null when the API does not send it (UI computes locally). */
  completion: number | null;
}

export type ProfilePatch = Partial<
  Pick<
    Profile,
    | 'displayName'
    | 'bio'
    | 'gender'
    | 'lookingFor'
    | 'interests'
    | 'city'
    | 'countryCode'
    | 'photoUrl'
    | 'photos'
  >
>;

export interface DiscoverProfile {
  id: string;
  displayName: string | null;
  age: number | null;
  bio: string | null;
  gender: string | null;
  city: string | null;
  countryCode: string | null;
  interests: string[];
  photoUrl: string | null;
  photos: string[];
}

export type SwipeAction = 'PASS' | 'LIKE' | 'SUPERLIKE';

export interface SwipeResult {
  matched: boolean;
  matchId: string | null;
  conversationId: string | null;
}

export interface PublicUser {
  id: string;
  displayName: string | null;
  photoUrl: string | null;
}

export interface Match {
  id: string;
  user: PublicUser;
  conversationId: string | null;
  createdAt: string | null;
}

export interface Conversation {
  id: string;
  otherUser: PublicUser;
  lastMessage: string | null;
  updatedAt: string | null;
}

export interface Message {
  id: string;
  senderId: string;
  body: string;
  createdAt: string | null;
}

type Raw = Record<string, unknown>;

const asRecord = (v: unknown): Raw => (v && typeof v === 'object' ? (v as Raw) : {});
const asString = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() ? v : typeof v === 'number' ? String(v) : null;
const asStringArray = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && Boolean(x.trim())) : [];

/** Accept a bare array or a wrapped {items|data|results|<key>: [...]} payload. */
export function asArray(payload: unknown, ...keys: string[]): unknown[] {
  if (Array.isArray(payload)) return payload;
  const rec = asRecord(payload);
  for (const key of [...keys, 'items', 'data', 'results']) {
    if (Array.isArray(rec[key])) return rec[key] as unknown[];
  }
  return [];
}

/** Accept the object itself or a wrapped {profile|data: {...}} payload. */
export function unwrap(payload: unknown, ...keys: string[]): Raw {
  const rec = asRecord(payload);
  for (const key of [...keys, 'data']) {
    const inner = rec[key];
    if (inner && typeof inner === 'object' && !Array.isArray(inner)) return inner as Raw;
  }
  return rec;
}

/** completion may arrive as 0-1 fraction or 0-100 percent. */
export function normalizeCompletion(v: unknown): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  const pct = v > 0 && v <= 1 ? v * 100 : v;
  return Math.max(0, Math.min(100, Math.round(pct)));
}

export function normalizeProfile(payload: unknown): Profile {
  const r = unwrap(payload, 'profile');
  const photos = asStringArray(r.photos);
  const photoUrl = asString(r.photoUrl) ?? photos[0] ?? null;
  return {
    id: asString(r.id) ?? asString(r.userId) ?? undefined,
    displayName: asString(r.displayName),
    bio: asString(r.bio),
    gender: asString(r.gender),
    lookingFor: asString(r.lookingFor),
    interests: asStringArray(r.interests),
    city: asString(r.city),
    countryCode: asString(r.countryCode),
    photoUrl,
    photos: photos.length ? photos : photoUrl ? [photoUrl] : [],
    completion: normalizeCompletion(r.completion ?? r.completionPercent ?? r.completeness),
  };
}

export function normalizeDiscover(payload: unknown): DiscoverProfile[] {
  return asArray(payload, 'profiles', 'candidates', 'discover')
    .map((item) => {
      const r = asRecord(item);
      const photos = asStringArray(r.photos);
      const photoUrl = asString(r.photoUrl) ?? photos[0] ?? null;
      return {
        id: asString(r.id) ?? asString(r.userId) ?? '',
        displayName: asString(r.displayName),
        age: typeof r.age === 'number' && r.age > 0 ? r.age : null,
        bio: asString(r.bio),
        gender: asString(r.gender),
        city: asString(r.city),
        countryCode: asString(r.countryCode),
        interests: asStringArray(r.interests),
        photoUrl,
        photos: photos.length ? photos : photoUrl ? [photoUrl] : [],
      };
    })
    .filter((p) => p.id);
}

function normalizePublicUser(v: unknown): PublicUser {
  const r = asRecord(v);
  const photos = asStringArray(r.photos);
  return {
    id: asString(r.id) ?? asString(r.userId) ?? '',
    displayName: asString(r.displayName),
    photoUrl: asString(r.photoUrl) ?? photos[0] ?? null,
  };
}

export function normalizeMatches(payload: unknown): Match[] {
  return asArray(payload, 'matches')
    .map((item) => {
      const r = asRecord(item);
      return {
        id: asString(r.id) ?? '',
        user: normalizePublicUser(r.user ?? r.otherUser),
        conversationId: asString(r.conversationId),
        createdAt: asString(r.createdAt),
      };
    })
    .filter((m) => m.id || m.user.id);
}

export function normalizeConversations(payload: unknown): Conversation[] {
  return asArray(payload, 'conversations')
    .map((item) => {
      const r = asRecord(item);
      const last = r.lastMessage;
      return {
        id: asString(r.id) ?? '',
        otherUser: normalizePublicUser(r.otherUser ?? r.user),
        lastMessage:
          typeof last === 'string'
            ? last
            : (asString(asRecord(last).body) ?? asString(r.lastMessageBody)),
        updatedAt: asString(r.updatedAt) ?? asString(asRecord(last).createdAt),
      };
    })
    .filter((c) => c.id);
}

export function normalizeMessages(payload: unknown): Message[] {
  return asArray(payload, 'messages')
    .map((item) => {
      const r = asRecord(item);
      return {
        id: asString(r.id) ?? '',
        senderId: asString(r.senderId) ?? asString(asRecord(r.sender).id) ?? '',
        body: typeof r.body === 'string' ? r.body : '',
        createdAt: asString(r.createdAt),
      };
    })
    .filter((m) => m.id && m.body);
}

// ---- Beta growth: invite / referrals / onboarding / feedback / admin ----

export interface InviteInfo {
  code: string;
  link: string;
  clicks: number;
  shares: number;
  successfulRegistrations: number;
}

export interface ReferralEntry {
  id: string;
  displayName: string | null;
  status: string;
  createdAt: string | null;
}

export interface ReferralStats {
  invitesSent: number;
  clicks: number;
  successfulRegistrations: number;
  /** Ratio of registrations per click (0-1). */
  conversionRate: number;
  history: ReferralEntry[];
}

export type FeedbackCategory = 'general' | 'bug' | 'feature' | 'other';

export interface FeedbackItem {
  id: string;
  displayName: string | null;
  rating: number | null;
  category: string;
  message: string;
  status: string;
  createdAt: string | null;
}

export interface AdminFeedback {
  feedback: FeedbackItem[];
  summary: {
    total: number;
    new: number;
    read: number;
    averageRating: number | null;
    ratingsCount: number;
  };
}

export interface BetaStats {
  totalUsers: number;
  dau: number;
  wau: number;
  /** Percent 0-100. */
  profileCompletionRate: number;
  /** Ratio of successful referrals per invite click (0-1). */
  inviteConversion: number;
  totalClicks: number;
  totalShares: number;
  successfulReferrals: number;
  reportsOpen: number;
  feedbackNew: number;
  feedbackTotal: number;
}

const asNumber = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

export function normalizeInvite(payload: unknown): InviteInfo {
  const r = unwrap(payload, 'invite');
  return {
    code: asString(r.code) ?? '',
    link: asString(r.link) ?? '',
    clicks: asNumber(r.clicks),
    shares: asNumber(r.shares),
    successfulRegistrations: asNumber(r.successfulRegistrations),
  };
}

export function normalizeReferrals(payload: unknown): ReferralStats {
  const r = unwrap(payload, 'referrals');
  return {
    invitesSent: asNumber(r.invitesSent ?? r.shares),
    clicks: asNumber(r.clicks),
    successfulRegistrations: asNumber(r.successfulRegistrations),
    conversionRate: asNumber(r.conversionRate),
    history: asArray(r.history, 'history')
      .map((item) => {
        const e = asRecord(item);
        return {
          id: asString(e.id) ?? '',
          displayName: asString(e.displayName),
          status: asString(e.status) ?? 'registered',
          createdAt: asString(e.createdAt),
        };
      })
      .filter((e) => e.id),
  };
}

function normalizeFeedbackItem(v: unknown): FeedbackItem {
  const r = asRecord(v);
  return {
    id: asString(r.id) ?? '',
    displayName: asString(r.displayName),
    rating: typeof r.rating === 'number' ? r.rating : null,
    category: asString(r.category) ?? 'general',
    message: typeof r.message === 'string' ? r.message : '',
    status: asString(r.status) ?? 'NEW',
    createdAt: asString(r.createdAt),
  };
}

export function normalizeAdminFeedback(payload: unknown): AdminFeedback {
  const r = asRecord(payload);
  const summary = asRecord(r.summary);
  return {
    feedback: asArray(r.feedback, 'feedback')
      .map(normalizeFeedbackItem)
      .filter((f) => f.id),
    summary: {
      total: asNumber(summary.total),
      new: asNumber(summary.new),
      read: asNumber(summary.read),
      averageRating: typeof summary.averageRating === 'number' ? summary.averageRating : null,
      ratingsCount: asNumber(summary.ratingsCount),
    },
  };
}

export function normalizeBetaStats(payload: unknown): BetaStats {
  const r = unwrap(payload, 'stats');
  return {
    totalUsers: asNumber(r.totalUsers),
    dau: asNumber(r.dau),
    wau: asNumber(r.wau),
    profileCompletionRate: asNumber(r.profileCompletionRate),
    inviteConversion: asNumber(r.inviteConversion),
    totalClicks: asNumber(r.totalClicks),
    totalShares: asNumber(r.totalShares),
    successfulReferrals: asNumber(r.successfulReferrals),
    reportsOpen: asNumber(r.reportsOpen),
    feedbackNew: asNumber(r.feedbackNew),
    feedbackTotal: asNumber(r.feedbackTotal),
  };
}

/**
 * Authenticated API client for the M3 auth system.
 * Access token stays in memory; refresh token in sessionStorage
 * (cleared when the Mini App session ends). On 401 it rotates the
 * refresh token once, then surfaces a session-expired error.
 */
export class ApiClient {
  private accessToken: string | null = null;

  constructor(
    private readonly baseUrl: string,
    // Arrow wrapper: bare `fetch` loses its window binding when stored
    // and called as this.fetchFn() ("Illegal invocation" in browsers).
    private readonly fetchFn: typeof fetch = (input, init) => fetch(input, init),
    private readonly storage: Pick<
      Storage,
      'getItem' | 'setItem' | 'removeItem'
    > | null = typeof sessionStorage !== 'undefined' ? sessionStorage : null,
  ) {}

  private async request<T>(path: string, init: RequestInit = {}, retry = true): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchFn(`${this.baseUrl}${path}`, {
        ...init,
        headers: {
          'content-type': 'application/json',
          ...(this.accessToken ? { authorization: `Bearer ${this.accessToken}` } : {}),
          ...(init.headers ?? {}),
        },
      });
    } catch {
      throw new ApiError(0, 'network');
    }
    if (res.status === 401 && retry && this.storage?.getItem(REFRESH_KEY)) {
      const refreshed = await this.refresh().catch(() => false);
      if (refreshed) return this.request<T>(path, init, false);
    }
    const body = (await res.json().catch(() => ({}))) as { message?: string | string[] };
    if (!res.ok) {
      const message = Array.isArray(body.message) ? body.message[0] : body.message;
      throw new ApiError(res.status, message ?? `HTTP ${res.status}`);
    }
    return body as T;
  }

  private storeTokens(tokens: Tokens): void {
    this.accessToken = tokens.accessToken;
    this.storage?.setItem(REFRESH_KEY, tokens.refreshToken);
  }

  /** Sign in with Telegram initData (verified server-side). */
  async telegramLogin(
    initData: string,
    dateOfBirth?: string,
    referralCode?: string,
  ): Promise<SessionUser> {
    const res = await this.request<{ user: SessionUser; tokens: Tokens }>('/auth/telegram', {
      method: 'POST',
      body: JSON.stringify({
        initData,
        ...(dateOfBirth ? { dateOfBirth } : {}),
        ...(referralCode ? { referralCode } : {}),
      }),
    });
    this.storeTokens(res.tokens);
    return res.user;
  }

  async refresh(): Promise<boolean> {
    const refreshToken = this.storage?.getItem(REFRESH_KEY);
    if (!refreshToken) return false;
    const res = await this.request<{ tokens: Tokens }>(
      '/auth/refresh',
      { method: 'POST', body: JSON.stringify({ refreshToken }) },
      false,
    );
    this.storeTokens(res.tokens);
    return true;
  }

  async me(): Promise<SessionUser> {
    const res = await this.request<{ user: SessionUser }>('/auth/me');
    return res.user;
  }

  async logout(): Promise<void> {
    const refreshToken = this.storage?.getItem(REFRESH_KEY);
    this.accessToken = null;
    this.storage?.removeItem(REFRESH_KEY);
    if (refreshToken) {
      await this.request('/auth/logout', {
        method: 'POST',
        body: JSON.stringify({ refreshToken }),
      }).catch(() => undefined);
    }
  }

  // ---- Phase 5: profile / discover / matches / chat / safety ----

  async getProfile(): Promise<Profile> {
    return normalizeProfile(await this.request<unknown>('/profile/me'));
  }

  async updateProfile(patch: ProfilePatch): Promise<Profile> {
    return normalizeProfile(
      await this.request<unknown>('/profile/me', {
        method: 'PATCH',
        body: JSON.stringify(patch),
      }),
    );
  }

  async discover(): Promise<DiscoverProfile[]> {
    return normalizeDiscover(await this.request<unknown>('/discover'));
  }

  async swipe(targetId: string, action: SwipeAction): Promise<SwipeResult> {
    const r = unwrap(
      await this.request<unknown>('/swipes', {
        method: 'POST',
        body: JSON.stringify({ targetId, action }),
      }),
      'result',
    );
    const match = asRecord(r.match);
    return {
      matched: r.matched === true || Boolean(asString(r.matchId) ?? asString(match.id)),
      matchId: asString(r.matchId) ?? asString(match.id),
      conversationId:
        asString(r.conversationId) ??
        asString(match.conversationId) ??
        asString(asRecord(r.conversation).id),
    };
  }

  async matches(): Promise<Match[]> {
    return normalizeMatches(await this.request<unknown>('/matches'));
  }

  async conversations(): Promise<Conversation[]> {
    return normalizeConversations(await this.request<unknown>('/conversations'));
  }

  async messages(conversationId: string): Promise<Message[]> {
    return normalizeMessages(
      await this.request<unknown>(`/conversations/${encodeURIComponent(conversationId)}/messages`),
    );
  }

  async sendMessage(conversationId: string, body: string): Promise<Message | null> {
    const res = await this.request<unknown>(
      `/conversations/${encodeURIComponent(conversationId)}/messages`,
      { method: 'POST', body: JSON.stringify({ body }) },
    );
    const [message] = normalizeMessages([unwrap(res, 'message')]);
    return message ?? null;
  }

  async block(userId: string): Promise<void> {
    await this.request<unknown>('/blocks', {
      method: 'POST',
      body: JSON.stringify({ userId }),
    });
  }

  async report(userId: string, reason: string, details?: string): Promise<void> {
    await this.request<unknown>('/reports', {
      method: 'POST',
      body: JSON.stringify({
        userId,
        reason,
        ...(details?.trim() ? { details: details.trim() } : {}),
      }),
    });
  }

  // ---- Beta growth ----

  async invite(): Promise<InviteInfo> {
    return normalizeInvite(await this.request<unknown>('/growth/invite'));
  }

  async recordInviteShare(): Promise<InviteInfo> {
    return normalizeInvite(await this.request<unknown>('/growth/invite/share', { method: 'POST' }));
  }

  async referrals(): Promise<ReferralStats> {
    return normalizeReferrals(await this.request<unknown>('/growth/referrals'));
  }

  async completeOnboarding(): Promise<boolean> {
    const r = unwrap(
      await this.request<unknown>('/growth/onboarding/complete', { method: 'POST' }),
    );
    return r.onboardingCompleted === true;
  }

  async submitFeedback(input: {
    rating?: number;
    category: FeedbackCategory;
    message: string;
  }): Promise<FeedbackItem> {
    const res = await this.request<unknown>('/growth/feedback', {
      method: 'POST',
      body: JSON.stringify({
        ...(input.rating ? { rating: input.rating } : {}),
        category: input.category,
        message: input.message.trim(),
      }),
    });
    return normalizeFeedbackItem(unwrap(res, 'feedback'));
  }

  async adminFeedback(): Promise<AdminFeedback> {
    return normalizeAdminFeedback(await this.request<unknown>('/growth/admin/feedback'));
  }

  async markFeedbackRead(id: string): Promise<FeedbackItem> {
    const res = await this.request<unknown>(
      `/growth/admin/feedback/${encodeURIComponent(id)}/read`,
      { method: 'POST' },
    );
    return normalizeFeedbackItem(unwrap(res, 'feedback'));
  }

  async adminBetaStats(): Promise<BetaStats> {
    return normalizeBetaStats(await this.request<unknown>('/growth/admin/beta-stats'));
  }

  get hasSession(): boolean {
    return Boolean(this.accessToken || this.storage?.getItem(REFRESH_KEY));
  }
}

export const apiBaseUrl = (): string => (import.meta.env?.VITE_API_URL as string | undefined) ?? '';
