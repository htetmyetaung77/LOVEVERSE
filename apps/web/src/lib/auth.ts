/**
 * Same-origin API client for the public website.
 *
 * The Nest API serves this static export at `/`, the Mini App at `/app`, and
 * the API on the same origin, so every call uses a relative path.
 *
 * Session pattern matches the Mini App: the access token lives in memory
 * only, the rotating refresh token in sessionStorage. On page load the
 * session is restored via POST /auth/refresh (rotation) + GET /auth/me.
 *
 * Verified API shapes (services/api):
 * - POST /auth/login | /auth/register -> { user, tokens: { accessToken, refreshToken, ... } }
 * - POST /auth/refresh { refreshToken } -> bare tokens { accessToken, refreshToken, ... }
 * - GET  /auth/me (Bearer) -> { user }
 * - POST /auth/logout { refreshToken } -> revokes that session
 * - POST /growth/feedback (Bearer) { category, message, rating? } -> 429 after 5/day
 */

export interface AuthUser {
  id: string;
  email: string | null;
  role: string;
  emailVerified?: boolean;
  onboardingCompleted?: boolean;
}

export interface Tokens {
  accessToken: string;
  refreshToken: string;
  tokenType?: string;
  expiresIn?: number;
}

export type AuthErrorCode =
  | 'invalidCredentials'
  | 'emailTaken'
  | 'underage'
  | 'betaFull'
  | 'inviteOnly'
  | 'registrationClosed'
  | 'disposableEmail'
  | 'tooMany'
  | 'feedbackLimit'
  | 'network'
  | 'generic';

/** Error carrying only a safe, mappable code — raw API messages never leak to the UI. */
export class AuthError extends Error {
  constructor(
    public status: number,
    public code: AuthErrorCode,
  ) {
    super(code);
    this.name = 'AuthError';
  }
}

export const REFRESH_KEY = 'loveverse.refreshToken';

export const FEEDBACK_CATEGORIES = ['general', 'bug', 'feature', 'other'] as const;
export type FeedbackCategory = (typeof FEEDBACK_CATEGORIES)[number];

export interface FeedbackInput {
  category: FeedbackCategory;
  message: string;
  rating?: number;
}

// ---- Daily Picks (GET /daily-picks, POST /daily-picks/:id/action) -----------

export type DailyPickAction = 'LIKE' | 'SUPER_LIKE' | 'PASS';

export interface DailyPickCandidate {
  userId: string;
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

export interface DailyPick {
  id: string;
  candidate: DailyPickCandidate;
  score: number | null;
  action: DailyPickAction | null;
}

export interface DailyPicks {
  dateKey: string | null;
  refreshAt: string | null;
  secondsUntilRefresh: number | null;
  limit: number | null;
  picks: DailyPick[];
}

export interface DailyPickActionResult {
  pick: DailyPick | null;
  action: DailyPickAction | null;
  matched: boolean;
  matchId: string | null;
  conversationId: string | null;
}

type Raw = Record<string, unknown>;
const asRecord = (v: unknown): Raw => (v && typeof v === 'object' ? (v as Raw) : {});
const asString = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() ? v : typeof v === 'number' ? String(v) : null;
const asStringArray = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && Boolean(x.trim())) : [];

export function normalizeDailyPickAction(v: unknown): DailyPickAction | null {
  if (typeof v !== 'string') return null;
  const key = v
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '_');
  if (key === 'LIKE') return 'LIKE';
  if (key === 'SUPER_LIKE' || key === 'SUPERLIKE') return 'SUPER_LIKE';
  if (key === 'PASS') return 'PASS';
  return null;
}

function normalizeDailyPick(v: unknown): DailyPick | null {
  const r = asRecord(v);
  const c = asRecord(r.candidate ?? r.profile ?? r.user ?? r);
  const photos = asStringArray(c.photos);
  const photoUrl = asString(c.photoUrl) ?? photos[0] ?? null;
  const candidate: DailyPickCandidate = {
    userId: asString(c.userId) ?? asString(c.id) ?? '',
    displayName: asString(c.displayName),
    age: typeof c.age === 'number' && c.age > 0 ? c.age : null,
    bio: asString(c.bio),
    gender: asString(c.gender),
    city: asString(c.city),
    countryCode: asString(c.countryCode),
    interests: asStringArray(c.interests),
    photoUrl,
    photos: photos.length ? photos : photoUrl ? [photoUrl] : [],
  };
  const id = asString(r.id) ?? asString(r.pickId) ?? '';
  if (!id && !candidate.userId) return null;
  return {
    id: id || candidate.userId,
    candidate,
    score: typeof r.score === 'number' && Number.isFinite(r.score) ? r.score : null,
    action: normalizeDailyPickAction(r.action ?? r.status),
  };
}

/** GET /daily-picks -> {dateKey, refreshAt, secondsUntilRefresh, limit, picks}. */
export function normalizeDailyPicks(payload: unknown): DailyPicks {
  const root = asRecord(payload);
  const r =
    root.dailyPicks && typeof root.dailyPicks === 'object'
      ? asRecord(root.dailyPicks)
      : root.data && typeof root.data === 'object' && !Array.isArray(root.data)
        ? asRecord(root.data)
        : root;
  const rawPicks = Array.isArray(r.picks)
    ? r.picks
    : Array.isArray(payload)
      ? payload
      : Array.isArray(r.items)
        ? r.items
        : [];
  const seconds = r.secondsUntilRefresh ?? r.refreshInSeconds ?? r.secondsToRefresh;
  const limit = r.limit ?? r.dailyLimit ?? r.dailyPicksLimit;
  return {
    dateKey: asString(r.dateKey) ?? asString(r.date),
    refreshAt: asString(r.refreshAt) ?? asString(r.nextRefreshAt) ?? asString(r.refreshesAt),
    secondsUntilRefresh:
      typeof seconds === 'number' && Number.isFinite(seconds) ? Math.max(0, seconds) : null,
    limit: typeof limit === 'number' && Number.isFinite(limit) && limit > 0 ? limit : null,
    picks: rawPicks.map(normalizeDailyPick).filter((p): p is DailyPick => p !== null),
  };
}

/** POST action response, defensively: updated pick and/or match info. */
export function normalizeDailyPickActionResult(
  payload: unknown,
  fallbackAction?: DailyPickAction,
): DailyPickActionResult {
  const root = asRecord(payload);
  const r =
    root.result && typeof root.result === 'object'
      ? asRecord(root.result)
      : root.data && typeof root.data === 'object' && !Array.isArray(root.data)
        ? asRecord(root.data)
        : root;
  const pick = normalizeDailyPick(r.pick ?? r);
  const match = asRecord(r.match);
  const matchId = asString(r.matchId) ?? asString(match.id);
  return {
    pick: pick && (r.pick || pick.candidate.userId || pick.action) ? pick : null,
    action: normalizeDailyPickAction(r.action) ?? pick?.action ?? fallbackAction ?? null,
    matched: r.matched === true || r.isMatch === true || Boolean(matchId),
    matchId,
    conversationId:
      asString(r.conversationId) ??
      asString(match.conversationId) ??
      asString(asRecord(r.conversation).id),
  };
}

/** Split a countdown into whole hours/minutes/seconds (clamped at zero). */
export function splitCountdown(totalSeconds: number): {
  hours: number;
  minutes: number;
  seconds: number;
} {
  const s = Math.max(0, Math.floor(Number.isFinite(totalSeconds) ? totalSeconds : 0));
  return { hours: Math.floor(s / 3600), minutes: Math.floor((s % 3600) / 60), seconds: s % 60 };
}

export interface RegisterInput {
  email: string;
  password: string;
  dateOfBirth: string;
  displayName?: string;
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface AuthClientDeps {
  fetchFn?: FetchLike;
  storage?: StorageLike | null;
}

// ---- validation helpers -----------------------------------------------------

export function isValidEmail(email: string): boolean {
  const value = email.trim();
  return value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

/**
 * True when `dateOfBirth` (YYYY-MM-DD) makes the person 18 or older on `now`.
 * Turning 18 today counts as adult; invalid or future dates are not adult.
 */
export function isAdult(dateOfBirth: string, now: Date = new Date()): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateOfBirth.trim());
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dob = new Date(year, month - 1, day);
  // Reject overflow dates such as 2000-02-30.
  if (dob.getFullYear() !== year || dob.getMonth() !== month - 1 || dob.getDate() !== day) {
    return false;
  }
  let age = now.getFullYear() - year;
  const birthdayReached =
    now.getMonth() > month - 1 || (now.getMonth() === month - 1 && now.getDate() >= day);
  if (!birthdayReached) age -= 1;
  return age >= 18;
}

export type ValidationCode =
  'email' | 'password' | 'passwordShort' | 'dob' | 'underage' | 'displayName';

export function validateLogin(email: string, password: string): ValidationCode[] {
  const errors: ValidationCode[] = [];
  if (!isValidEmail(email)) errors.push('email');
  if (!password) errors.push('password');
  return errors;
}

export function validateRegister(input: RegisterInput, now: Date = new Date()): ValidationCode[] {
  const errors: ValidationCode[] = [];
  if (!isValidEmail(input.email)) errors.push('email');
  if (input.password.length < 8) errors.push('passwordShort');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.dateOfBirth.trim())) errors.push('dob');
  else if (!isAdult(input.dateOfBirth, now)) errors.push('underage');
  if ((input.displayName ?? '').trim().length > 80) errors.push('displayName');
  return errors;
}

export function validateFeedback(message: string): 'required' | 'tooLong' | null {
  const value = message.trim();
  if (!value) return 'required';
  if (value.length > 1000) return 'tooLong';
  return null;
}

// ---- client -----------------------------------------------------------------

const INVITE_ONLY_RE =
  /invite[-_ ]?only|invitation (is )?required|invite (is )?required|referral (code )?(is )?required|INVITE_ONLY|INVITATION_REQUIRED|INVALID_REFERRAL/i;
// "registration closed" is deliberately NOT beta-full: the API distinguishes
// REGISTRATION_CLOSED (admin closed sign-ups) from the beta cap, and a
// BETA_FULL code still classifies as betaFull via the code in the haystack.
const BETA_FULL_RE =
  /beta[^.]*\b(full|cap|capacity|limit|closed)\b|max(imum)?[^.]*users|user (cap|limit)|registration[^.]*\b(full|limit|cap)\b|capacity (reached|full)|waitlist|BETA_FULL|BETA_CAP/i;
const REGISTRATION_CLOSED_RE =
  /REGISTRATION_CLOSED|registration(s)? (is|are) (currently )?closed|sign[-_ ]?ups? (is|are) (currently )?closed/i;
const DISPOSABLE_EMAIL_RE =
  /DISPOSABLE_EMAIL|disposable|temporary e-?mail|throwaway e-?mail|temp[-_ ]?mail/i;

function mapError(status: number, body: unknown, feedback: boolean): AuthError {
  const raw = (body as { message?: unknown } | null)?.message;
  const message = Array.isArray(raw) ? raw.join(' ') : typeof raw === 'string' ? raw : '';
  const code = (body as { code?: unknown; error?: unknown } | null)?.code;
  const errorField = (body as { error?: unknown } | null)?.error;
  const haystack = `${typeof code === 'string' ? code : ''} ${
    typeof errorField === 'string' ? errorField : ''
  } ${message}`;
  if (status === 429) return new AuthError(status, feedback ? 'feedbackLimit' : 'tooMany');
  // Exact contract codes win over message heuristics.
  if (code === 'REGISTRATION_CLOSED') return new AuthError(status, 'registrationClosed');
  if (code === 'DISPOSABLE_EMAIL') return new AuthError(status, 'disposableEmail');
  if (DISPOSABLE_EMAIL_RE.test(haystack)) return new AuthError(status, 'disposableEmail');
  // Beta gating: a turned-away registration is not a user mistake, so it
  // gets its own friendly bilingual message (checked before generic codes).
  if (INVITE_ONLY_RE.test(haystack)) return new AuthError(status, 'inviteOnly');
  if (BETA_FULL_RE.test(haystack)) return new AuthError(status, 'betaFull');
  if (REGISTRATION_CLOSED_RE.test(haystack)) return new AuthError(status, 'registrationClosed');
  if (status === 409 || /already registered|email.*taken/i.test(message)) {
    return new AuthError(status, 'emailTaken');
  }
  if (/\b18\b|underage|older/i.test(message)) return new AuthError(status, 'underage');
  if (status === 401) return new AuthError(status, 'invalidCredentials');
  return new AuthError(status, 'generic');
}

export function createAuthClient(deps: AuthClientDeps = {}) {
  let accessToken: string | null = null;
  let user: AuthUser | null = null;
  let restorePromise: Promise<AuthUser | null> | null = null;

  const storage = (): StorageLike | null =>
    deps.storage !== undefined
      ? deps.storage
      : typeof sessionStorage !== 'undefined'
        ? sessionStorage
        : null;

  const fetchFn = (): FetchLike => deps.fetchFn ?? ((input, init) => fetch(input, init));

  async function request<T>(
    path: string,
    init: RequestInit = {},
    options: { auth?: boolean; feedback?: boolean } = {},
  ): Promise<T> {
    const headers: Record<string, string> = { ...(init.headers as Record<string, string>) };
    if (init.body) headers['Content-Type'] = 'application/json';
    if (options.auth) {
      if (!accessToken) throw new AuthError(401, 'invalidCredentials');
      headers.Authorization = `Bearer ${accessToken}`;
    }
    let res: Response;
    try {
      res = await fetchFn()(path, { ...init, headers });
    } catch {
      throw new AuthError(0, 'network');
    }
    const body: unknown = await res.json().catch(() => null);
    if (!res.ok) throw mapError(res.status, body, Boolean(options.feedback));
    return body as T;
  }

  function setSession(nextUser: AuthUser | null, tokens: Tokens): void {
    accessToken = tokens.accessToken;
    if (nextUser) user = nextUser;
    storage()?.setItem(REFRESH_KEY, tokens.refreshToken);
  }

  function clearSession(): void {
    accessToken = null;
    user = null;
    storage()?.removeItem(REFRESH_KEY);
  }

  async function login(email: string, password: string): Promise<AuthUser> {
    const data = await request<{ user: AuthUser; tokens: Tokens }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: email.trim(), password }),
    });
    setSession(data.user, data.tokens);
    return data.user;
  }

  async function register(input: RegisterInput): Promise<AuthUser> {
    const displayName = input.displayName?.trim();
    const data = await request<{ user: AuthUser; tokens: Tokens }>('/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        email: input.email.trim(),
        password: input.password,
        dateOfBirth: input.dateOfBirth,
        ...(displayName ? { displayName } : {}),
      }),
    });
    setSession(data.user, data.tokens);
    return data.user;
  }

  async function me(): Promise<AuthUser> {
    const data = await request<{ user: AuthUser } | AuthUser>('/auth/me', {}, { auth: true });
    user = 'user' in data ? data.user : data;
    return user;
  }

  /** Rotate the stored refresh token; the API returns bare tokens (no user). */
  async function refresh(): Promise<Tokens> {
    const refreshToken = storage()?.getItem(REFRESH_KEY);
    if (!refreshToken) throw new AuthError(401, 'invalidCredentials');
    const data = await request<Tokens | { tokens: Tokens }>('/auth/refresh', {
      method: 'POST',
      body: JSON.stringify({ refreshToken }),
    });
    const tokens = 'tokens' in data ? data.tokens : data;
    setSession(null, tokens);
    return tokens;
  }

  /**
   * Restore a session on page load. Concurrent calls share one rotation
   * (refresh-token reuse revokes every session server-side, so never race it).
   * Resolves to null instead of throwing when there is no valid session.
   */
  function restore(): Promise<AuthUser | null> {
    if (user && accessToken) return Promise.resolve(user);
    if (!storage()?.getItem(REFRESH_KEY)) return Promise.resolve(null);
    if (!restorePromise) {
      restorePromise = (async () => {
        try {
          await refresh();
          return await me();
        } catch {
          clearSession();
          return null;
        } finally {
          restorePromise = null;
        }
      })();
    }
    return restorePromise;
  }

  /** Revoke the refresh session server-side; local state is always cleared. */
  async function logout(): Promise<void> {
    const refreshToken = storage()?.getItem(REFRESH_KEY);
    clearSession();
    if (!refreshToken) return;
    try {
      await request('/auth/logout', {
        method: 'POST',
        body: JSON.stringify({ refreshToken }),
      });
    } catch {
      // Best effort: the local session is already gone.
    }
  }

  async function submitFeedback(input: FeedbackInput): Promise<void> {
    await request(
      '/growth/feedback',
      {
        method: 'POST',
        body: JSON.stringify({
          category: input.category,
          message: input.message.trim(),
          ...(input.rating !== undefined ? { rating: input.rating } : {}),
        }),
      },
      { auth: true, feedback: true },
    );
  }

  /** Authenticated request with one refresh-rotation retry on 401. */
  async function authedRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
    try {
      return await request<T>(path, init, { auth: true });
    } catch (err) {
      if (err instanceof AuthError && err.status === 401 && storage()?.getItem(REFRESH_KEY)) {
        await refresh();
        return request<T>(path, init, { auth: true });
      }
      throw err;
    }
  }

  async function dailyPicks(): Promise<DailyPicks> {
    return normalizeDailyPicks(await authedRequest<unknown>('/daily-picks'));
  }

  async function dailyPickAction(
    pickId: string,
    action: DailyPickAction,
  ): Promise<DailyPickActionResult> {
    const res = await authedRequest<unknown>(`/daily-picks/${encodeURIComponent(pickId)}/action`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    });
    return normalizeDailyPickActionResult(res, action);
  }

  return {
    login,
    register,
    me,
    refresh,
    restore,
    logout,
    submitFeedback,
    dailyPicks,
    dailyPickAction,
    clearSession,
    getAccessToken: () => accessToken,
    getUser: () => user,
    hasStoredSession: () => Boolean(storage()?.getItem(REFRESH_KEY)),
  };
}

export type AuthClient = ReturnType<typeof createAuthClient>;

/** Browser singleton (access token in memory, refresh token in sessionStorage). */
export const authClient = createAuthClient();
