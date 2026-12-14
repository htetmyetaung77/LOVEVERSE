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
 * - GET  /profile/me (Bearer) -> profile shape
 * - POST /profile/photo (Bearer) { imageBase64 } -> updated profile
 * - DELETE /profile/photo (Bearer) -> updated profile
 * - GET  /profile/photos/<key> (Bearer) -> photo bytes (img tags cannot
 *   send Authorization, so resolvePhotoSrc fetches a blob object URL)
 * - POST /profile/voice-intro (Bearer) {audioBase64, durationSec}
 * - GET  /profile/voice-intro/me (Bearer) -> {hasVoiceIntro, durationSec?, playbackPath?}
 * - DELETE /profile/voice-intro (Bearer)
 * - GET  /profile/voice-intro/:userId/audio (Bearer) -> audio bytes (blob)
 * - POST /profile/voice-intro/:userId/report (Bearer) {reason}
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
  | 'photoInvalid'
  | 'voiceInvalid'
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
  /** Quiz compatibility 0-100; null/absent until both users complete the quiz. */
  compatibilityScore: number | null;
  hasVoiceIntro: boolean;
  voiceIntro: VoiceIntro | null;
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
    compatibilityScore: normalizeCompatibilityScore(c.compatibilityScore ?? r.compatibilityScore),
    ...voiceIntroFields(c),
  };
  if (!candidate.hasVoiceIntro) {
    const pickVoice = voiceIntroFields(r);
    candidate.hasVoiceIntro = pickVoice.hasVoiceIntro;
    candidate.voiceIntro = pickVoice.voiceIntro;
  }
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

// ---- Compatibility Quiz (/quiz/*) ----

export const QUIZ_CATEGORIES = [
  'PERSONALITY',
  'INTERESTS',
  'LIFESTYLE',
  'COMMUNICATION',
  'RELATIONSHIP_GOALS',
  'VALUES',
] as const;
export type QuizCategory = (typeof QUIZ_CATEGORIES)[number];
export type QuizQuestionType = 'SINGLE' | 'MULTI';
export type QuizAnswers = Record<string, string[]>;

export interface QuizOption {
  id: string;
  labelMy: string;
  labelEn: string;
}

export interface QuizQuestion {
  id: string;
  category: string;
  textMy: string;
  textEn: string;
  type: QuizQuestionType;
  options: QuizOption[];
  sortOrder: number;
  /** Admin list only; user questions are active by definition. */
  isActive: boolean;
}

export interface QuizMe {
  answers: QuizAnswers;
  completedAt: string | null;
  answeredCount: number;
  totalQuestions: number;
  progressPercent: number;
}

export type QuizCompatibility =
  | { available: false; reason: string }
  | {
      available: true;
      score: number;
      categories: { category: string; score: number }[];
      strengths: string[];
      differences: string[];
    };

const unwrapQuiz = (payload: unknown, ...keys: string[]): Raw => {
  const rec = asRecord(payload);
  for (const key of [...keys, 'data']) {
    const inner = rec[key];
    if (inner && typeof inner === 'object' && !Array.isArray(inner)) return inner as Raw;
  }
  return rec;
};
const quizArray = (payload: unknown, key: string): unknown[] => {
  if (Array.isArray(payload)) return payload;
  const rec = asRecord(payload);
  for (const k of [key, 'items', 'data', 'results']) {
    if (Array.isArray(rec[k])) return rec[k] as unknown[];
  }
  return [];
};

/** Compatibility score as whole percent 0-100 (accepts 0-1 ratio), else null. */
export function normalizeCompatibilityScore(v: unknown): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  const pct = v > 0 && v <= 1 ? v * 100 : v;
  return Math.max(0, Math.min(100, Math.round(pct)));
}

export function normalizeQuizQuestion(v: unknown): QuizQuestion | null {
  const r = asRecord(v);
  const id = asString(r.id) ?? asString(r.questionId) ?? '';
  if (!id) return null;
  const options = (Array.isArray(r.options) ? r.options : [])
    .map((item, index) => {
      const o = asRecord(item);
      const labelMy = asString(o.labelMy) ?? asString(o.textMy) ?? '';
      const labelEn = asString(o.labelEn) ?? asString(o.textEn) ?? '';
      return {
        id: asString(o.id) ?? asString(o.optionId) ?? `option-${index}`,
        labelMy: labelMy || labelEn,
        labelEn: labelEn || labelMy,
      };
    })
    .filter((o) => o.labelMy || o.labelEn);
  const textMy = asString(r.textMy) ?? asString(r.questionMy) ?? '';
  const textEn = asString(r.textEn) ?? asString(r.questionEn) ?? '';
  const active = r.isActive ?? r.active ?? r.enabled;
  return {
    id,
    category: (asString(r.category) ?? 'PERSONALITY').toUpperCase(),
    textMy: textMy || textEn,
    textEn: textEn || textMy,
    type: String(r.type ?? 'SINGLE').toUpperCase() === 'MULTI' ? 'MULTI' : 'SINGLE',
    options,
    sortOrder: typeof r.sortOrder === 'number' && Number.isFinite(r.sortOrder) ? r.sortOrder : 0,
    isActive: active === undefined ? true : active === true,
  };
}

/** GET /quiz/questions (or admin list) -> sorted questions, id-less dropped. */
export function normalizeQuizQuestions(payload: unknown): QuizQuestion[] {
  return quizArray(payload, 'questions')
    .map(normalizeQuizQuestion)
    .filter((q): q is QuizQuestion => q !== null && q.options.length > 0)
    .sort((a, b) => a.sortOrder - b.sortOrder);
}

export function normalizeQuizAnswers(v: unknown): QuizAnswers {
  const answers: QuizAnswers = {};
  for (const [questionId, value] of Object.entries(asRecord(v))) {
    const ids = (Array.isArray(value) ? value : [value])
      .map((x) => (typeof x === 'string' || typeof x === 'number' ? String(x) : ''))
      .filter(Boolean);
    const unique = [...new Set(ids)];
    if (unique.length) answers[questionId] = unique;
  }
  return answers;
}

/** GET /quiz/me; absent counts are derived from the answers themselves. */
export function normalizeQuizMe(payload: unknown): QuizMe {
  const r = unwrapQuiz(payload, 'quiz', 'me');
  const answers = normalizeQuizAnswers(r.answers);
  const answeredCount =
    typeof r.answeredCount === 'number' && Number.isFinite(r.answeredCount)
      ? Math.max(0, Math.round(r.answeredCount))
      : Object.keys(answers).length;
  const totalQuestions =
    typeof r.totalQuestions === 'number' && Number.isFinite(r.totalQuestions)
      ? Math.max(0, Math.round(r.totalQuestions))
      : 0;
  const progressPercent =
    normalizeCompatibilityScore(r.progressPercent) ??
    (totalQuestions > 0 ? Math.round((answeredCount / totalQuestions) * 100) : 0);
  return {
    answers,
    completedAt: asString(r.completedAt),
    answeredCount,
    totalQuestions,
    progressPercent,
  };
}

/** GET /quiz/compatibility/:userId — unavailable never carries a score. */
export function normalizeQuizCompatibility(payload: unknown): QuizCompatibility {
  const r = unwrapQuiz(payload, 'compatibility');
  if (r.available !== true) {
    return { available: false, reason: asString(r.reason) ?? 'INCOMPLETE' };
  }
  const categories = (Array.isArray(r.categories) ? r.categories : [])
    .map((item) => {
      const c = asRecord(item);
      const category = (asString(c.category) ?? '').toUpperCase();
      const score = normalizeCompatibilityScore(c.score);
      return category && score !== null ? { category, score } : null;
    })
    .filter((c): c is { category: string; score: number } => c !== null);
  return {
    available: true,
    score: normalizeCompatibilityScore(r.score) ?? 0,
    categories,
    strengths: asStringArray(r.strengths).map((s) => s.toUpperCase()),
    differences: asStringArray(r.differences).map((s) => s.toUpperCase()),
  };
}

/** Keep only known question/option ids; SINGLE keeps its first choice. */
export function cleanQuizAnswers(questions: QuizQuestion[], answers: QuizAnswers): QuizAnswers {
  const cleaned: QuizAnswers = {};
  for (const question of questions) {
    const valid = new Set(question.options.map((o) => o.id));
    const chosen = [...new Set(answers[question.id] ?? [])].filter((id) => valid.has(id));
    if (chosen.length) {
      cleaned[question.id] = question.type === 'SINGLE' ? chosen.slice(0, 1) : chosen;
    }
  }
  return cleaned;
}

export function quizAnsweredCount(questions: QuizQuestion[], answers: QuizAnswers): number {
  return questions.filter((q) => (answers[q.id]?.length ?? 0) > 0).length;
}

export function quizProgressPercent(questions: QuizQuestion[], answers: QuizAnswers): number {
  if (!questions.length) return 0;
  return Math.round((quizAnsweredCount(questions, answers) / questions.length) * 100);
}

export function isQuizComplete(questions: QuizQuestion[], answers: QuizAnswers): boolean {
  return questions.length > 0 && quizAnsweredCount(questions, answers) === questions.length;
}

/** Index of the first unanswered question (resume point), or -1. */
export function firstUnansweredQuizIndex(questions: QuizQuestion[], answers: QuizAnswers): number {
  return questions.findIndex((q) => !(answers[q.id]?.length > 0));
}

/** SINGLE replaces the choice; MULTI toggles it. Returns a new answers map. */
export function toggleQuizAnswer(
  answers: QuizAnswers,
  question: Pick<QuizQuestion, 'id' | 'type'>,
  optionId: string,
): QuizAnswers {
  const current = answers[question.id] ?? [];
  const next =
    question.type === 'SINGLE'
      ? [optionId]
      : current.includes(optionId)
        ? current.filter((id) => id !== optionId)
        : [...current, optionId];
  const result = { ...answers };
  if (next.length) result[question.id] = next;
  else delete result[question.id];
  return result;
}

// ---- Profile + profile photo (GET /profile/me, /profile/photo) --------------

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
  completion: number | null;
  hasVoiceIntro: boolean;
  voiceIntro: VoiceIntro | null;
}

/** Accept the profile itself or a wrapped {profile|data: {...}} payload. */
export function normalizeProfile(payload: unknown): Profile {
  const root = asRecord(payload);
  const r =
    root.profile && typeof root.profile === 'object'
      ? asRecord(root.profile)
      : root.data && typeof root.data === 'object' && !Array.isArray(root.data)
        ? asRecord(root.data)
        : root;
  const photos = asStringArray(r.photos);
  const photoUrl = asString(r.photoUrl) ?? photos[0] ?? null;
  const rawCompletion = r.completion ?? r.completionPercent ?? r.completeness;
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
    completion:
      typeof rawCompletion === 'number' && Number.isFinite(rawCompletion)
        ? Math.max(
            0,
            Math.min(
              100,
              Math.round(
                rawCompletion > 0 && rawCompletion <= 1 ? rawCompletion * 100 : rawCompletion,
              ),
            ),
          )
        : null,
    ...voiceIntroFields(r),
  };
}

// ---- Voice Intro (POST/GET/DELETE /profile/voice-intro) ----

/** Voice intro as embedded in profile / discover / daily-picks payloads. */
export interface VoiceIntro {
  durationSec: number | null;
  /** Authenticated playback path, e.g. /profile/voice-intro/<userId>/audio. */
  playbackPath: string | null;
}

/** GET /profile/voice-intro/me -> {hasVoiceIntro, durationSec?, playbackPath?}. */
export interface MyVoiceIntro {
  hasVoiceIntro: boolean;
  durationSec: number | null;
  playbackPath: string | null;
}

export const VOICE_MAX_DURATION_SEC = 30;
/** Hard upload ceiling (the API's base64 length cap); server may set less. */
export const VOICE_MAX_BYTES = 6 * 1024 * 1024;
/** File-picker accept list: the only formats the API accepts. */
export const VOICE_FILE_ACCEPT = '.m4a,.mp3,.aac,.ogg';
export const VOICE_FILE_EXTENSIONS: readonly string[] = ['m4a', 'mp3', 'aac', 'ogg'];
export const VOICE_FILE_TYPES: readonly string[] = [
  'audio/mp4',
  'audio/x-m4a',
  'audio/mpeg',
  'audio/mp3',
  'audio/aac',
  'audio/x-aac',
  'audio/ogg',
];
/**
 * MediaRecorder formats in preference order. The API accepts M4A/MP3/AAC/OGG
 * only, so WebM (Chrome's default) is deliberately absent: when none of these
 * is supported the UI must say so and offer the file-upload fallback.
 */
export const VOICE_RECORDING_MIME_TYPES: readonly string[] = [
  'audio/mp4',
  'audio/ogg;codecs=opus',
  'audio/ogg',
];

/** First supported recording mime type, or null when recording is unsupported. */
export function pickRecordingMimeType(
  isTypeSupported: (mimeType: string) => boolean,
): string | null {
  for (const mimeType of VOICE_RECORDING_MIME_TYPES) {
    try {
      if (isTypeSupported(mimeType)) return mimeType;
    } catch {
      // A throwing isTypeSupported counts as unsupported for that type.
    }
  }
  return null;
}

/** True for M4A/MP3/AAC/OGG by extension or mime type (WebM is rejected). */
export function isSupportedVoiceFile(file: { name?: string; type?: string }): boolean {
  const type = (file.type ?? '').split(';')[0].trim().toLowerCase();
  if (type === 'audio/webm' || type === 'video/webm') return false;
  if (VOICE_FILE_TYPES.includes(type)) return true;
  const ext = (file.name ?? '').split('.').pop()?.trim().toLowerCase();
  return Boolean(ext && VOICE_FILE_EXTENSIONS.includes(ext));
}

export type VoiceDurationError = 'invalid' | 'tooLong';

/**
 * Validate a voice-intro duration. A half-second tolerance covers container
 * metadata rounding on a file that is really 30s; uploads send whole seconds.
 */
export function validateVoiceDuration(durationSec: number): VoiceDurationError | null {
  if (!Number.isFinite(durationSec) || durationSec <= 0) return 'invalid';
  if (durationSec > VOICE_MAX_DURATION_SEC + 0.5) return 'tooLong';
  return null;
}

/** Whole seconds sent to the API (clamped to the 1-30s contract). */
export function voiceDurationForUpload(durationSec: number): number {
  return Math.max(1, Math.min(VOICE_MAX_DURATION_SEC, Math.round(durationSec)));
}

/** Seconds -> "m:ss" for player / recorder labels. */
export function formatVoiceTime(totalSeconds: number | null | undefined): string {
  const s =
    typeof totalSeconds === 'number' && Number.isFinite(totalSeconds) && totalSeconds > 0
      ? Math.floor(totalSeconds)
      : 0;
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Playback path from the payload, else the contract path for the user. */
export function voicePlaybackPath(
  userId: string | null | undefined,
  playbackPath?: string | null,
): string | null {
  const path = playbackPath?.trim();
  if (path) return path;
  const id = userId?.trim();
  return id ? `/profile/voice-intro/${encodeURIComponent(id)}/audio` : null;
}

const asDurationSec = (v: unknown): number | null => {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null;
};

/** A voiceIntro object ({durationSec, playbackPath}) or null. */
export function normalizeVoiceIntro(payload: unknown): VoiceIntro | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const r = payload as Raw;
  return {
    durationSec: asDurationSec(r.durationSec ?? r.duration),
    playbackPath: asString(r.playbackPath ?? r.playbackUrl ?? r.audioPath),
  };
}

/**
 * hasVoiceIntro + voiceIntro from a profile/discover/candidate record.
 * A present voiceIntro object wins over a missing/false flag; a true flag
 * without the object synthesizes one from any flat duration/path fields.
 */
export function voiceIntroFields(r: Raw): {
  hasVoiceIntro: boolean;
  voiceIntro: VoiceIntro | null;
} {
  const inner = normalizeVoiceIntro(r.voiceIntro);
  const hasVoiceIntro = r.hasVoiceIntro === true || inner !== null;
  if (!hasVoiceIntro) return { hasVoiceIntro: false, voiceIntro: null };
  return {
    hasVoiceIntro: true,
    voiceIntro: inner ?? {
      durationSec: asDurationSec(r.voiceIntroDurationSec ?? r.durationSec),
      playbackPath: asString(r.voiceIntroPlaybackPath ?? r.playbackPath),
    },
  };
}

/** GET /profile/voice-intro/me (also the POST/DELETE response, defensively). */
export function normalizeMyVoiceIntro(payload: unknown): MyVoiceIntro {
  const root = asRecord(payload);
  const r =
    root.data && typeof root.data === 'object' && !Array.isArray(root.data)
      ? asRecord(root.data)
      : root;
  const { hasVoiceIntro, voiceIntro } = voiceIntroFields(r);
  return {
    hasVoiceIntro,
    durationSec: asDurationSec(r.durationSec) ?? voiceIntro?.durationSec ?? null,
    playbackPath: asString(r.playbackPath) ?? voiceIntro?.playbackPath ?? null,
  };
}

/** Client-side upload limits (mirrors the API contract). */
export const MAX_PROFILE_PHOTO_BYTES = 5 * 1024 * 1024;
export const PROFILE_PHOTO_ACCEPT = 'image/jpeg,image/png,image/webp';
export const PROFILE_PHOTO_TYPES: readonly string[] = ['image/jpeg', 'image/png', 'image/webp'];

export type ProfilePhotoValidationError = 'type' | 'tooLarge' | 'empty';

/** Validate a picked file before preview/upload. Null = acceptable. */
export function validateProfilePhotoFile(file: {
  type: string;
  size: number;
}): ProfilePhotoValidationError | null {
  if (!PROFILE_PHOTO_TYPES.includes(file.type)) return 'type';
  if (!file.size) return 'empty';
  if (file.size > MAX_PROFILE_PHOTO_BYTES) return 'tooLarge';
  return null;
}

/** Base64-encode raw bytes (chunked so large photos do not overflow the stack). */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** Read a picked file/blob as the raw base64 string POST /profile/photo expects. */
export async function fileToBase64(file: Pick<Blob, 'arrayBuffer'>): Promise<string> {
  return bytesToBase64(new Uint8Array(await file.arrayBuffer()));
}

/**
 * Uploaded photos come back as a relative `/profile/photos/<key>` path whose
 * GET requires the Authorization header — an <img> tag cannot send one, so
 * those bytes must be fetched with auth and shown via an object URL.
 * External http(s)/data/blob URLs are used directly.
 */
export function isProtectedPhotoPath(path: string | null | undefined): boolean {
  return typeof path === 'string' && /^\/?(profile\/photos|stories\/media)\//.test(path.trim());
}

/** True for values an <img> can load as-is (external URL, data:, blob:). */
export function isDirectPhotoSrc(path: string | null | undefined): boolean {
  return typeof path === 'string' && /^(https?:|data:|blob:)/i.test(path.trim());
}

// ---- Stories (24h photo/text; contract shapes normalized defensively) ----

/** Accept the object itself or a wrapped {<key>|data: {...}} payload. */
function unwrapStory(payload: unknown, ...keys: string[]): Raw {
  const rec = asRecord(payload);
  for (const key of [...keys, 'data']) {
    const inner = rec[key];
    if (inner && typeof inner === 'object' && !Array.isArray(inner)) return inner as Raw;
  }
  return rec;
}

/** Accept a bare array or a wrapped {<key>|items|data: [...]} payload. */
function asArrayStory(payload: unknown, ...keys: string[]): unknown[] {
  if (Array.isArray(payload)) return payload;
  const rec = asRecord(payload);
  for (const key of [...keys, 'items', 'data', 'results']) {
    if (Array.isArray(rec[key])) return rec[key] as unknown[];
  }
  return [];
}

export type StoryType = 'PHOTO' | 'TEXT';

export interface StoryAuthor {
  id: string;
  displayName: string | null;
  photoUrl: string | null;
}

export interface Story {
  id: string;
  type: StoryType;
  /** Text-story body, or the photo caption (API may send it as `caption`). */
  text: string | null;
  bgColor: string | null;
  /** `/stories/media/<key>` (auth blob), external URL, or null for TEXT. */
  photoUrl: string | null;
  createdAt: string | null;
  expiresAt: string | null;
  viewCount: number;
  reactionCount: number;
  reactedByMe: boolean;
  viewedByMe: boolean;
  author: StoryAuthor;
}

export interface StoryGroup {
  author: StoryAuthor;
  isOwn: boolean;
  hasUnviewed: boolean;
  stories: Story[];
}

export interface StoriesFeed {
  groups: StoryGroup[];
  nextCursor: string | null;
}

export type CreateStoryInput =
  | { type: 'PHOTO'; imageBase64: string; caption?: string }
  | { type: 'TEXT'; text: string; bgColor: string };

export interface StoryReactionResult {
  reacted: boolean;
  reactionCount: number;
}

export interface StoryViewer {
  id: string;
  displayName: string | null;
  photoUrl: string | null;
  viewedAt: string | null;
  reacted: boolean;
}

export interface StoryViewers {
  viewCount: number;
  viewers: StoryViewer[];
}

const asBool = (v: unknown): boolean => v === true || v === 'true';
const asCountNum = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(0, v) : 0;

export function normalizeStoryAuthor(v: unknown): StoryAuthor {
  const r = asRecord(v);
  const photos = asStringArray(r.photos);
  return {
    id: asString(r.id) ?? asString(r.userId) ?? '',
    displayName: asString(r.displayName),
    photoUrl: asString(r.photoUrl) ?? photos[0] ?? null,
  };
}

/** Bare media key -> auth path; paths/URLs pass through unchanged. */
export function storyMediaPath(photoUrl: string | null, mediaKey?: unknown): string | null {
  const key = asString(mediaKey);
  if (key && !photoUrl) return `/stories/media/${key.replace(/^\//, '')}`;
  if (!photoUrl) return null;
  const value = photoUrl.trim();
  if (!value.includes('/') && !isDirectPhotoSrc(value)) return `/stories/media/${value}`;
  return value;
}

export function normalizeStory(v: unknown, fallbackAuthor?: StoryAuthor): Story | null {
  const r = asRecord(v);
  const id = asString(r.id) ?? asString(r.storyId) ?? '';
  if (!id) return null;
  const rawType = typeof r.type === 'string' ? r.type.trim().toUpperCase() : '';
  const photoUrl = storyMediaPath(
    asString(r.photoUrl) ?? asString(r.imageUrl) ?? asString(r.mediaUrl),
    r.mediaKey ?? r.photoKey ?? r.key,
  );
  const type: StoryType =
    rawType === 'TEXT' || (!photoUrl && rawType !== 'PHOTO') ? 'TEXT' : 'PHOTO';
  const author = r.author
    ? normalizeStoryAuthor(r.author)
    : (fallbackAuthor ?? normalizeStoryAuthor(null));
  return {
    id,
    type,
    text: typeof r.text === 'string' && r.text.trim() ? r.text : asString(r.caption),
    bgColor: asString(r.bgColor) ?? asString(r.backgroundColor),
    photoUrl: type === 'PHOTO' ? photoUrl : null,
    createdAt: asString(r.createdAt),
    expiresAt: asString(r.expiresAt),
    viewCount: asCountNum(r.viewCount ?? r.views),
    reactionCount: asCountNum(r.reactionCount ?? r.reactions),
    reactedByMe: asBool(r.reactedByMe ?? r.reacted),
    viewedByMe: asBool(r.viewedByMe ?? r.viewed),
    author,
  };
}

/** GET /stories/feed -> {groups:[{author,isOwn,hasUnviewed,stories}],nextCursor}. */
export function normalizeStoriesFeed(payload: unknown): StoriesFeed {
  const r = unwrapStory(payload, 'feed');
  const groups = asArrayStory(r.groups ?? payload, 'groups')
    .map((item): StoryGroup | null => {
      const g = asRecord(item);
      const author = normalizeStoryAuthor(g.author ?? g.user ?? g);
      const stories = asArrayStory(g.stories, 'stories')
        .map((s) => normalizeStory(s, author))
        .filter((s): s is Story => s !== null);
      if (!author.id && stories.length === 0) return null;
      const isOwn = asBool(g.isOwn ?? g.own ?? g.mine);
      return {
        author: author.id ? author : (stories[0]?.author ?? author),
        isOwn,
        hasUnviewed:
          g.hasUnviewed !== undefined
            ? asBool(g.hasUnviewed)
            : !isOwn && stories.some((s) => !s.viewedByMe),
        stories,
      };
    })
    .filter((g): g is StoryGroup => g !== null);
  return { groups, nextCursor: asString(r.nextCursor) ?? asString(r.cursor) };
}

/** POST /stories response: the created story (bare or wrapped), else null. */
export function normalizeCreatedStory(payload: unknown): Story | null {
  return normalizeStory(unwrapStory(payload, 'story'));
}

/** POST /stories/:id/react -> {reacted, reactionCount}. */
export function normalizeStoryReaction(payload: unknown): StoryReactionResult {
  const r = unwrapStory(payload, 'reaction', 'story');
  return {
    reacted: asBool(r.reacted ?? r.reactedByMe),
    reactionCount: asCountNum(r.reactionCount ?? r.reactions),
  };
}

/** GET /stories/:id/viewers -> {viewCount, viewers:[...]}. */
export function normalizeStoryViewers(payload: unknown): StoryViewers {
  const r = unwrapStory(payload, 'viewers');
  const viewers = asArrayStory(r.viewers ?? payload, 'viewers')
    .map((item): StoryViewer | null => {
      const v = asRecord(item);
      const user = asRecord(v.user ?? v.viewer);
      const id = asString(v.id) ?? asString(v.userId) ?? asString(user.id) ?? '';
      if (!id) return null;
      return {
        id,
        displayName: asString(v.displayName) ?? asString(user.displayName),
        photoUrl: asString(v.photoUrl) ?? asString(user.photoUrl),
        viewedAt: asString(v.viewedAt) ?? asString(v.createdAt),
        reacted: asBool(v.reacted ?? v.reactedByMe),
      };
    })
    .filter((v): v is StoryViewer => v !== null);
  return {
    viewCount: typeof r.viewCount === 'number' ? asCountNum(r.viewCount) : viewers.length,
    viewers,
  };
}

/** Text-story background choices offered by the composer. */
export const STORY_BG_COLORS: readonly string[] = [
  '#ff4d8d',
  '#8b5cf6',
  '#2563eb',
  '#059669',
  '#d97706',
  '#dc2626',
  '#0f766e',
  '#1f2937',
];

export const STORY_TEXT_MAX = 280;
export const STORY_CAPTION_MAX = 200;
export const STORY_VIEW_MS = 5000;

/** "Just now / 5m ago / 3h ago" label via stories.time* templates. */
export function storyTimeLabel(
  tr: (key: string) => string,
  iso: string | null,
  nowMs: number = Date.now(),
): string {
  if (!iso) return '';
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return '';
  const mins = Math.max(0, Math.floor((nowMs - at) / 60000));
  if (mins < 1) return tr('stories.timeNow');
  if (mins < 60) return tr('stories.timeMinutes').replace('{count}', String(mins));
  const hours = Math.floor(mins / 60);
  if (hours < 24) return tr('stories.timeHours').replace('{count}', String(hours));
  return tr('stories.timeDays').replace('{count}', String(Math.floor(hours / 24)));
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
  /** Object URLs for authenticated /profile/photos/* paths, by path. */
  const photoCache = new Map<string, Promise<string | null>>();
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

  function clearPhotoCache(): void {
    for (const cached of photoCache.values()) {
      void cached.then((src) => {
        if (src?.startsWith('blob:')) URL.revokeObjectURL(src);
      });
    }
    photoCache.clear();
  }

  function clearSession(): void {
    accessToken = null;
    user = null;
    storage()?.removeItem(REFRESH_KEY);
    clearPhotoCache();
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

  // ---- Compatibility Quiz ----

  async function quizQuestions(): Promise<QuizQuestion[]> {
    return normalizeQuizQuestions(await authedRequest<unknown>('/quiz/questions'));
  }

  async function quizMe(): Promise<QuizMe> {
    return normalizeQuizMe(await authedRequest<unknown>('/quiz/me'));
  }

  async function saveQuizProgress(answers: QuizAnswers): Promise<QuizMe> {
    return normalizeQuizMe(
      await authedRequest<unknown>('/quiz/me/progress', {
        method: 'PUT',
        body: JSON.stringify({ answers }),
      }),
    );
  }

  async function submitQuiz(answers: QuizAnswers): Promise<QuizMe> {
    return normalizeQuizMe(
      await authedRequest<unknown>('/quiz/me/submit', {
        method: 'POST',
        body: JSON.stringify({ answers }),
      }),
    );
  }

  async function deleteQuizAnswers(): Promise<void> {
    await authedRequest<unknown>('/quiz/me', { method: 'DELETE' });
  }

  async function quizCompatibility(userId: string): Promise<QuizCompatibility> {
    return normalizeQuizCompatibility(
      await authedRequest<unknown>(`/quiz/compatibility/${encodeURIComponent(userId)}`),
    );
  }

  // ---- Stories ----

  async function storiesFeed(cursor?: string): Promise<StoriesFeed> {
    const qs = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
    return normalizeStoriesFeed(await authedRequest<unknown>(`/stories/feed${qs}`));
  }

  /** POST /stories {type:'PHOTO',imageBase64,caption?} | {type:'TEXT',text,bgColor}. */
  async function createStory(input: CreateStoryInput): Promise<Story | null> {
    return normalizeCreatedStory(
      await authedRequest<unknown>('/stories', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    );
  }

  /** Photo story from a picked file (validated like the profile photo). */
  async function createPhotoStory(file: Blob, caption?: string): Promise<Story | null> {
    if (validateProfilePhotoFile(file)) throw new AuthError(400, 'photoInvalid');
    const imageBase64 = await fileToBase64(file);
    const trimmed = caption?.trim();
    return createStory({
      type: 'PHOTO',
      imageBase64,
      ...(trimmed ? { caption: trimmed } : {}),
    });
  }

  async function viewStory(id: string): Promise<void> {
    await authedRequest<unknown>(`/stories/${encodeURIComponent(id)}/view`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }

  async function reactStory(id: string): Promise<StoryReactionResult> {
    return normalizeStoryReaction(
      await authedRequest<unknown>(`/stories/${encodeURIComponent(id)}/react`, {
        method: 'POST',
        body: JSON.stringify({}),
      }),
    );
  }

  async function deleteStory(id: string): Promise<void> {
    await authedRequest<unknown>(`/stories/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  async function storyViewers(id: string): Promise<StoryViewers> {
    return normalizeStoryViewers(
      await authedRequest<unknown>(`/stories/${encodeURIComponent(id)}/viewers`),
    );
  }

  async function reportStory(id: string, reason: string): Promise<void> {
    await authedRequest<unknown>(`/stories/${encodeURIComponent(id)}/report`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  }

  async function getProfile(): Promise<Profile> {
    return normalizeProfile(await authedRequest<unknown>('/profile/me'));
  }

  /**
   * Upload/replace the profile photo (POST /profile/photo {imageBase64}).
   * Returns the updated profile, same shape as GET /profile/me.
   */
  async function uploadProfilePhoto(file: Blob): Promise<Profile> {
    if (validateProfilePhotoFile(file)) throw new AuthError(400, 'photoInvalid');
    const imageBase64 = await fileToBase64(file);
    const profile = normalizeProfile(
      await authedRequest<unknown>('/profile/photo', {
        method: 'POST',
        body: JSON.stringify({ imageBase64 }),
      }),
    );
    evictPhotoCache(profile);
    return profile;
  }

  /** Remove the profile photo (DELETE /profile/photo). Returns the profile. */
  async function deleteProfilePhoto(): Promise<Profile> {
    const profile = normalizeProfile(
      await authedRequest<unknown>('/profile/photo', { method: 'DELETE' }),
    );
    evictPhotoCache(profile);
    return profile;
  }

  // ---- Voice Intro ----

  /** GET /profile/voice-intro/me -> {hasVoiceIntro, durationSec?, playbackPath?}. */
  async function getMyVoiceIntro(): Promise<MyVoiceIntro> {
    return normalizeMyVoiceIntro(await authedRequest<unknown>('/profile/voice-intro/me'));
  }

  /**
   * Upload/replace the voice intro (POST /profile/voice-intro
   * {audioBase64, durationSec}). The blob must already be M4A/MP3/AAC/OGG;
   * duration is sent as whole seconds within the 1-30s contract.
   */
  async function uploadVoiceIntro(audio: Blob, durationSec: number): Promise<MyVoiceIntro> {
    if (!audio.size || audio.size > VOICE_MAX_BYTES || validateVoiceDuration(durationSec)) {
      throw new AuthError(400, 'voiceInvalid');
    }
    const audioBase64 = await fileToBase64(audio);
    const sentDuration = voiceDurationForUpload(durationSec);
    const result = normalizeMyVoiceIntro(
      await authedRequest<unknown>('/profile/voice-intro', {
        method: 'POST',
        body: JSON.stringify({ audioBase64, durationSec: sentDuration }),
      }),
    );
    // A bare/empty 200 still means the upload landed.
    return {
      hasVoiceIntro: true,
      durationSec: result.durationSec ?? sentDuration,
      playbackPath: result.playbackPath,
    };
  }

  /** DELETE /profile/voice-intro. */
  async function deleteVoiceIntro(): Promise<MyVoiceIntro> {
    await authedRequest<unknown>('/profile/voice-intro', { method: 'DELETE' });
    return { hasVoiceIntro: false, durationSec: null, playbackPath: null };
  }

  /** POST /profile/voice-intro/:userId/report {reason}. */
  async function reportVoiceIntro(userId: string, reason: string): Promise<void> {
    await authedRequest<unknown>(`/profile/voice-intro/${encodeURIComponent(userId)}/report`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  }

  /**
   * Fetch voice-intro audio with auth and return an object URL for <audio>
   * (an <audio> tag cannot send the Authorization header, same as photos).
   * Deliberately uncached: a replaced intro reuses the same playback path,
   * so caching would serve the previous recording. Caller revokes the URL.
   */
  function fetchVoiceIntroObjectUrl(path: string): Promise<string> {
    const value = path.trim();
    if (isDirectPhotoSrc(value)) return Promise.resolve(value);
    return fetchAuthedObjectUrl(value);
  }

  /**
   * Resolve a photo value to an <img>-loadable src. External URLs pass
   * through; `/profile/photos/<key>` is fetched with the auth header and
   * cached as an object URL. Null when there is no photo or it fails to
   * load (callers show their placeholder).
   */
  function resolvePhotoSrc(path: string | null | undefined): Promise<string | null> {
    const value = path?.trim();
    if (!value) return Promise.resolve(null);
    if (isDirectPhotoSrc(value)) return Promise.resolve(value);
    if (!isProtectedPhotoPath(value)) {
      return Promise.resolve(value.startsWith('/') ? value : `/${value}`);
    }
    let cached = photoCache.get(value);
    if (!cached) {
      cached = fetchAuthedObjectUrl(value).catch(() => null);
      photoCache.set(value, cached);
      // Do not cache failures forever: a later render may retry (e.g. the
      // session was restored after the first attempt).
      void cached.then((src) => {
        if (!src && photoCache.get(value) === cached) photoCache.delete(value);
      });
    }
    return cached;
  }

  async function fetchAuthedObjectUrl(path: string, retry = true): Promise<string> {
    if (!accessToken) throw new AuthError(401, 'invalidCredentials');
    const normalized = path.startsWith('/') ? path : `/${path}`;
    let res: Response;
    try {
      res = await fetchFn()(normalized, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
    } catch {
      throw new AuthError(0, 'network');
    }
    if (res.status === 401 && retry && storage()?.getItem(REFRESH_KEY)) {
      await refresh();
      return fetchAuthedObjectUrl(path, false);
    }
    if (!res.ok) throw new AuthError(res.status, 'generic');
    return URL.createObjectURL(await res.blob());
  }

  /**
   * Drop cached object URLs for a profile's photo paths after upload/delete,
   * so a reused path is re-fetched instead of showing the previous photo.
   */
  function evictPhotoCache(profile: Profile): void {
    for (const path of [profile.photoUrl, ...profile.photos]) {
      if (!path) continue;
      const cached = photoCache.get(path);
      if (!cached) continue;
      photoCache.delete(path);
      void cached.then((src) => {
        if (src?.startsWith('blob:')) URL.revokeObjectURL(src);
      });
    }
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
    quizQuestions,
    quizMe,
    saveQuizProgress,
    submitQuiz,
    deleteQuizAnswers,
    quizCompatibility,
    storiesFeed,
    createStory,
    createPhotoStory,
    viewStory,
    reactStory,
    deleteStory,
    storyViewers,
    reportStory,
    getProfile,
    uploadProfilePhoto,
    deleteProfilePhoto,
    getMyVoiceIntro,
    uploadVoiceIntro,
    deleteVoiceIntro,
    reportVoiceIntro,
    fetchVoiceIntroObjectUrl,
    resolvePhotoSrc,
    clearPhotoCache,
    clearSession,
    getAccessToken: () => accessToken,
    getUser: () => user,
    hasStoredSession: () => Boolean(storage()?.getItem(REFRESH_KEY)),
  };
}

export type AuthClient = ReturnType<typeof createAuthClient>;

/** Browser singleton (access token in memory, refresh token in sessionStorage). */
export const authClient = createAuthClient();
