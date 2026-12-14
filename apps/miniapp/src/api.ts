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
    /** Machine-readable code from the API body ({ code } / { error }), if sent. */
    public code?: string,
    /** Parsed response body, when there was one (e.g. 503 health payload). */
    public body?: unknown,
  ) {
    super(message);
  }
}

export type BetaRegistrationErrorKind =
  'betaFull' | 'inviteOnly' | 'registrationClosed' | 'disposableEmail';

const INVITE_ONLY_RE =
  /invite[-_ ]?only|invitation (is )?required|invite (is )?required|referral (code )?(is )?required|INVITE_ONLY|INVITATION_REQUIRED|INVALID_REFERRAL/i;
// Note: "registration closed" is deliberately NOT beta-full here — the API
// distinguishes REGISTRATION_CLOSED (admin closed sign-ups) from the beta
// cap, and a BETA_FULL code still classifies as betaFull via the code below.
const BETA_FULL_RE =
  /beta[^.]*\b(full|cap|capacity|limit|closed)\b|max(imum)?[^.]*users|user (cap|limit)|registration[^.]*\b(full|limit|cap)\b|capacity (reached|full)|waitlist|BETA_FULL|BETA_CAP/i;
const REGISTRATION_CLOSED_RE =
  /REGISTRATION_CLOSED|registration(s)? (is|are) (currently )?closed|sign[-_ ]?ups? (is|are) (currently )?closed/i;
const DISPOSABLE_EMAIL_RE =
  /DISPOSABLE_EMAIL|disposable|temporary e-?mail|throwaway e-?mail|temp[-_ ]?mail/i;

/**
 * Classify a registration rejection caused by beta gating (user cap reached
 * or invite-only mode) so the UI can show a friendly bilingual message
 * instead of a generic error. Matches on the API code and/or message text,
 * defensively, since the exact backend wording is not part of the contract.
 */
export function betaRegistrationErrorKind(err: unknown): BetaRegistrationErrorKind | null {
  if (!(err instanceof ApiError)) return null;
  const haystack = `${err.code ?? ''} ${err.message}`;
  // Exact contract codes win over message heuristics.
  if (err.code === 'REGISTRATION_CLOSED') return 'registrationClosed';
  if (err.code === 'DISPOSABLE_EMAIL') return 'disposableEmail';
  if (DISPOSABLE_EMAIL_RE.test(haystack)) return 'disposableEmail';
  if (INVITE_ONLY_RE.test(haystack)) return 'inviteOnly';
  if (BETA_FULL_RE.test(haystack)) return 'betaFull';
  if (REGISTRATION_CLOSED_RE.test(haystack)) return 'registrationClosed';
  return null;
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
  hasVoiceIntro: boolean;
  voiceIntro: VoiceIntro | null;
}

/**
 * Profile fields the form may PATCH. Photo fields are deliberately absent:
 * the photo is managed only via POST/DELETE /profile/photo, so saving the
 * form can never overwrite (or clear) the server-side photo.
 */
export type ProfilePatch = Partial<
  Pick<
    Profile,
    'displayName' | 'bio' | 'gender' | 'lookingFor' | 'interests' | 'city' | 'countryCode'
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
  /** Quiz compatibility 0-100; null/absent until both users complete the quiz. */
  compatibilityScore: number | null;
  hasVoiceIntro: boolean;
  voiceIntro: VoiceIntro | null;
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

/** Compatibility score as whole percent 0-100 (accepts 0-1 ratio), else null. */
export function normalizeCompatibilityScore(v: unknown): number | null {
  return normalizeCompletion(v);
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

// ---- Voice Intro admin (/admin/voice-intros/*) ----

export interface VoiceIntroStats {
  total: number | null;
  users: number | null;
  totalSizeBytes: number | null;
  averageDurationSec: number | null;
  byContentType: { contentType: string; count: number }[];
  uploadsLast24h: number | null;
  reports: number | null;
  openReports: number | null;
  maxBytes: number | null;
}

/** GET /admin/voice-intros/stats — every field optional, absent stays null. */
export function normalizeVoiceIntroStats(payload: unknown): VoiceIntroStats {
  const r = unwrap(payload, 'stats', 'voiceIntros');
  const byType = asRecord(r.byContentType);
  return {
    total: pickNumber(r, ['totalVoiceIntros', 'total', 'count']),
    users: pickNumber(r, ['usersWithVoiceIntro', 'users', 'uniqueUsers']),
    totalSizeBytes: pickNumber(r, ['totalSizeBytes', 'sizeBytes', 'totalBytes']),
    averageDurationSec: pickNumber(r, ['averageDurationSec', 'avgDurationSec']),
    byContentType: Object.entries(byType)
      .filter(([, count]) => typeof count === 'number' && Number.isFinite(count))
      .map(([contentType, count]) => ({ contentType, count: count as number }))
      .sort((a, b) => b.count - a.count),
    uploadsLast24h: pickNumber(r, ['uploadsLast24h', 'uploadsToday', 'createdLast24h']),
    reports: pickNumber(r, ['voiceIntroReports', 'reports', 'reportCount']),
    openReports: pickNumber(r, ['openVoiceIntroReports', 'openReports', 'reportsOpen']),
    maxBytes: pickNumber(r, ['maxBytes', 'voiceIntroMaxBytes']),
  };
}

export type VoiceIntroReportStatus = 'OPEN' | 'REVIEWED' | 'RESOLVED' | 'DISMISSED';

export interface AdminVoiceIntroReport {
  id: string;
  /** Null once the reported recording was replaced/removed. */
  voiceIntroId: string | null;
  /**
   * True while the reported recording is still the user's current intro.
   * Playback/removal are only offered then: the admin audio/delete routes
   * act on the current intro, which may be a newer, unreported recording.
   */
  isCurrentIntro: boolean;
  durationSec: number | null;
  contentType: string | null;
  reason: string;
  details: string | null;
  status: string;
  createdAt: string | null;
  reporter: { id: string; displayName: string | null };
  reported: { id: string; displayName: string | null; hasVoiceIntro: boolean };
}

/** GET /admin/voice-intros/reports[?status=] -> {reports:[...]}, newest first. */
export function normalizeAdminVoiceIntroReports(payload: unknown): AdminVoiceIntroReport[] {
  return asArray(payload, 'reports')
    .map((item): AdminVoiceIntroReport | null => {
      const r = asRecord(item);
      const id = asString(r.id) ?? '';
      const reporter = asRecord(r.reporter);
      const reported = asRecord(r.reported);
      const reportedId = asString(reported.id) ?? asString(reported.userId) ?? '';
      if (!id || !reportedId) return null;
      const intro =
        r.voiceIntro && typeof r.voiceIntro === 'object' && !Array.isArray(r.voiceIntro)
          ? asRecord(r.voiceIntro)
          : null;
      return {
        id,
        voiceIntroId: asString(r.voiceIntroId) ?? (intro ? asString(intro.id) : null),
        isCurrentIntro: intro !== null,
        durationSec: intro ? asDurationSec(intro.durationSec) : null,
        contentType: intro ? asString(intro.contentType) : null,
        reason: asString(r.reason) ?? 'other',
        details: typeof r.details === 'string' && r.details.trim() ? r.details : null,
        status: (asString(r.status) ?? 'OPEN').toUpperCase(),
        createdAt: asString(r.createdAt),
        reporter: {
          id: asString(reporter.id) ?? asString(reporter.userId) ?? '',
          displayName: asString(reporter.displayName),
        },
        reported: {
          id: reportedId,
          displayName: asString(reported.displayName),
          hasVoiceIntro: reported.hasVoiceIntro === true,
        },
      };
    })
    .filter((r): r is AdminVoiceIntroReport => r !== null);
}

/** Moderation playback path (bypasses block/ban visibility, admin only). */
export function adminVoiceIntroAudioPath(userId: string): string {
  return `/admin/voice-intros/${encodeURIComponent(userId)}/audio`;
}

/** Bytes -> compact "512 B / 12.3 KB / 1.2 MB" for admin stat tiles. */
export function formatVoiceBytes(bytes: number | null | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = units[0];
  for (let i = 1; i < units.length && value >= 1024; i += 1) {
    value /= 1024;
    unit = units[i];
  }
  return `${Math.round(value * 10) / 10} ${unit}`;
}

// ---- Profile photo upload / authenticated photo display ----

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

/**
 * Profile completion percent (0-100): the server value when sent, else the
 * same 8-field local calculation the profile form uses. Shared by the
 * profile screen and the Discover completion-reminder banner.
 */
export function profileCompletionPercent(
  p: Pick<
    Profile,
    | 'displayName'
    | 'bio'
    | 'gender'
    | 'lookingFor'
    | 'interests'
    | 'city'
    | 'countryCode'
    | 'photoUrl'
    | 'completion'
  >,
): number {
  if (p.completion !== null) return p.completion;
  const filled = [
    p.displayName,
    p.bio,
    p.gender,
    p.lookingFor,
    p.interests.length ? 'x' : null,
    p.city,
    p.countryCode,
    p.photoUrl,
  ].filter((v) => v?.trim()).length;
  return Math.round((filled / 8) * 100);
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
        compatibilityScore: normalizeCompatibilityScore(r.compatibilityScore),
        ...voiceIntroFields(r),
      };
    })
    .filter((p) => p.id);
}

// ---- Daily Picks (GET /daily-picks, POST /daily-picks/:id/action) ----

export type DailyPickAction = 'LIKE' | 'SUPER_LIKE' | 'PASS';

export interface DailyPick {
  id: string;
  candidate: DiscoverProfile;
  /** Compatibility score as sent by the API (0-1 or 0-100), null when absent. */
  score: number | null;
  action: DailyPickAction | null;
}

export interface DailyPicks {
  dateKey: string | null;
  /** ISO timestamp of the next refresh, when the API sends one. */
  refreshAt: string | null;
  secondsUntilRefresh: number | null;
  limit: number | null;
  picks: DailyPick[];
}

export interface DailyPickActionResult {
  /** Updated pick from the API, when it returns one. */
  pick: DailyPick | null;
  action: DailyPickAction | null;
  matched: boolean;
  matchId: string | null;
  conversationId: string | null;
}

/** Accept LIKE / SUPER_LIKE / SUPERLIKE / super-like spellings; else null. */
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

function normalizeCandidate(v: unknown): DiscoverProfile {
  const r = asRecord(v);
  const photos = asStringArray(r.photos);
  const photoUrl = asString(r.photoUrl) ?? photos[0] ?? null;
  return {
    // Daily-pick candidates key the person as userId; discover uses id.
    id: asString(r.userId) ?? asString(r.id) ?? '',
    displayName: asString(r.displayName),
    age: typeof r.age === 'number' && r.age > 0 ? r.age : null,
    bio: asString(r.bio),
    gender: asString(r.gender),
    city: asString(r.city),
    countryCode: asString(r.countryCode),
    interests: asStringArray(r.interests),
    photoUrl,
    photos: photos.length ? photos : photoUrl ? [photoUrl] : [],
    compatibilityScore: normalizeCompatibilityScore(r.compatibilityScore),
    ...voiceIntroFields(r),
  };
}

export function normalizeDailyPick(v: unknown): DailyPick | null {
  const r = asRecord(v);
  // Candidate may be nested ({candidate:{...}}) or flattened onto the pick.
  const candidate = normalizeCandidate(r.candidate ?? r.profile ?? r.user ?? r);
  if (candidate.compatibilityScore === null) {
    candidate.compatibilityScore = normalizeCompatibilityScore(r.compatibilityScore);
  }
  if (!candidate.hasVoiceIntro) {
    const pickVoice = voiceIntroFields(r);
    candidate.hasVoiceIntro = pickVoice.hasVoiceIntro;
    candidate.voiceIntro = pickVoice.voiceIntro;
  }
  const id = asString(r.id) ?? asString(r.pickId) ?? '';
  if (!id && !candidate.id) return null;
  return {
    id: id || candidate.id,
    candidate,
    score: typeof r.score === 'number' && Number.isFinite(r.score) ? r.score : null,
    action: normalizeDailyPickAction(r.action ?? r.status),
  };
}

/** GET /daily-picks -> {dateKey, refreshAt, secondsUntilRefresh, limit, picks}. */
export function normalizeDailyPicks(payload: unknown): DailyPicks {
  const r = unwrap(payload, 'dailyPicks');
  const seconds = r.secondsUntilRefresh ?? r.refreshInSeconds ?? r.secondsToRefresh;
  const limit = r.limit ?? r.dailyLimit ?? r.dailyPicksLimit;
  return {
    dateKey: asString(r.dateKey) ?? asString(r.date),
    refreshAt:
      asString(r.refreshAt) ?? asString(r.nextRefreshAt) ?? asString(r.refreshesAt) ?? null,
    secondsUntilRefresh:
      typeof seconds === 'number' && Number.isFinite(seconds) ? Math.max(0, seconds) : null,
    limit: typeof limit === 'number' && Number.isFinite(limit) && limit > 0 ? limit : null,
    picks: asArray(r.picks ?? payload, 'picks')
      .map(normalizeDailyPick)
      .filter((p): p is DailyPick => p !== null),
  };
}

/**
 * POST /daily-picks/:id/action response, handled defensively: it may be the
 * updated pick, {pick, matched, match}, or {matched, matchId, conversationId}.
 */
export function normalizeDailyPickActionResult(
  payload: unknown,
  fallbackAction?: DailyPickAction,
): DailyPickActionResult {
  const r = unwrap(payload, 'result');
  const pick = normalizeDailyPick(r.pick ?? r);
  const match = asRecord(r.match);
  const matchId = asString(r.matchId) ?? asString(match.id);
  return {
    pick: pick && (r.pick || pick.candidate.id || pick.action) ? pick : null,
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

/**
 * Milliseconds until the next refresh: prefer the absolute refreshAt, else
 * secondsUntilRefresh counted from when the payload was received.
 */
export function dailyPicksRefreshDeadline(
  picks: Pick<DailyPicks, 'refreshAt' | 'secondsUntilRefresh'>,
  receivedAtMs: number,
): number | null {
  if (picks.refreshAt) {
    const at = Date.parse(picks.refreshAt);
    if (!Number.isNaN(at)) return at;
  }
  if (picks.secondsUntilRefresh !== null) return receivedAtMs + picks.secondsUntilRefresh * 1000;
  return null;
}

export interface DailyPicksStats {
  generatedToday: number | null;
  totalPicks: number | null;
  usersWithPicks: number | null;
  acted: number | null;
  likes: number | null;
  superLikes: number | null;
  passes: number | null;
  matches: number | null;
  /** Ratio 0-1 (API may send a percent; normalized). */
  actionRate: number | null;
  /** Share of liked picks that matched, ratio 0-1. Null when absent. */
  matchRate: number | null;
  limit: number | null;
}

/** GET /admin/daily-picks/stats — every field optional, absent stays null. */
export function normalizeDailyPicksStats(payload: unknown): DailyPicksStats {
  const r = unwrap(payload, 'stats', 'dailyPicks');
  const groups = ['today', 'totals', 'actions'];
  // Live API: {totalPicksToday, totalPicks, uniqueUsersToday,
  // actionsToday:{LIKE,SUPER_LIKE,PASS,pending}, matchesFromPicksToday,
  // matchRateToday, limit}. Flat aliases are tolerated too.
  const today = asRecord(r.actionsToday);
  const fromToday = (key: string): number | null =>
    typeof today[key] === 'number' && Number.isFinite(today[key]) ? (today[key] as number) : null;
  const likes = pickNumber(r, ['likes', 'likeCount', 'totalLikes'], groups) ?? fromToday('LIKE');
  const superLikes =
    pickNumber(r, ['superLikes', 'superLikeCount', 'totalSuperLikes'], groups) ??
    fromToday('SUPER_LIKE');
  const passes = pickNumber(r, ['passes', 'passCount', 'totalPasses'], groups) ?? fromToday('PASS');
  const actedParts = [likes, superLikes, passes].filter((v): v is number => v !== null);
  let actionRate = pickNumber(r, ['actionRate', 'actedRate', 'engagementRate'], groups);
  if (actionRate !== null && actionRate > 1) actionRate /= 100;
  let matchRate = pickNumber(r, ['matchRateToday', 'matchRate'], groups);
  if (matchRate !== null && matchRate > 1) matchRate /= 100;
  return {
    generatedToday: pickNumber(
      r,
      ['generatedToday', 'totalPicksToday', 'picksGeneratedToday', 'picksToday', 'todayPicks'],
      groups,
    ),
    totalPicks: pickNumber(r, ['totalPicks', 'picks', 'generated', 'totalGenerated'], groups),
    usersWithPicks: pickNumber(
      r,
      ['usersWithPicks', 'uniqueUsersToday', 'usersToday', 'activeUsers', 'users'],
      groups,
    ),
    acted:
      pickNumber(r, ['acted', 'actedCount', 'totalActions'], groups) ??
      (actedParts.length ? actedParts.reduce((sum, v) => sum + v, 0) : null),
    likes,
    superLikes,
    passes,
    matches: pickNumber(
      r,
      ['matchesFromPicksToday', 'matches', 'matchCount', 'totalMatches'],
      groups,
    ),
    actionRate: actionRate === null ? null : Math.max(0, Math.min(1, actionRate)),
    matchRate: matchRate === null ? null : Math.max(0, Math.min(1, matchRate)),
    limit: pickNumber(r, ['limit', 'dailyPicksLimit', 'dailyLimit'], groups),
  };
}

// ---- Compatibility Quiz (/quiz/*, /admin/quiz/*) ----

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

export interface QuizStats {
  totalQuestions: number | null;
  activeQuestions: number | null;
  submissions: number | null;
  completed: number | null;
  /** Percent 0-100 (API ratio or percent, normalized). */
  completionRate: number | null;
  avgCompatibilityScore: number | null;
}

export interface AdminQuizQuestionInput {
  category: string;
  type: QuizQuestionType;
  textMy: string;
  textEn: string;
  options: { id?: string; labelMy: string; labelEn: string }[];
  sortOrder: number;
  active: boolean;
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
  return asArray(payload, 'questions')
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
  const r = unwrap(payload, 'quiz', 'me');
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
  const r = unwrap(payload, 'compatibility');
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

/** GET /admin/quiz/stats — every field optional, absent stays null. */
export function normalizeQuizStats(payload: unknown): QuizStats {
  const r = unwrap(payload, 'stats', 'quiz');
  return {
    totalQuestions: pickNumber(r, ['totalQuestions', 'questions']),
    activeQuestions: pickNumber(r, ['activeQuestions']),
    submissions: pickNumber(r, ['submissions', 'totalSubmissions']),
    completed: pickNumber(r, ['completed', 'completedCount', 'completions']),
    completionRate: normalizeCompatibilityScore(r.completionRate),
    avgCompatibilityScore: normalizeCompatibilityScore(
      r.avgCompatibilityScore ?? r.averageCompatibilityScore ?? r.avgScore,
    ),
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

export interface AdminQuizQuestionForm {
  category: string;
  type: QuizQuestionType;
  textMy: string;
  textEn: string;
  optionsMy: string;
  optionsEn: string;
  sortOrder: string;
  isActive: boolean;
  /** Existing option ids by line index (edit), preserved on save. */
  optionIds?: (string | undefined)[];
}

const optionLines = (value: string): string[] =>
  value
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

/** Admin form -> API input; options are one-per-line in both languages. */
export function buildAdminQuizQuestionInput(
  form: AdminQuizQuestionForm,
): { input: AdminQuizQuestionInput } | { error: 'invalid' | 'mismatch' } {
  const my = optionLines(form.optionsMy);
  const en = optionLines(form.optionsEn);
  if (!form.textMy.trim() || !form.textEn.trim() || my.length < 2 || en.length < 2) {
    return { error: 'invalid' };
  }
  if (my.length !== en.length) return { error: 'mismatch' };
  const sortOrder = Number(form.sortOrder);
  return {
    input: {
      category: form.category,
      type: form.type,
      textMy: form.textMy.trim(),
      textEn: form.textEn.trim(),
      options: my.map((labelMy, i) => ({
        ...(form.optionIds?.[i] ? { id: form.optionIds[i] } : {}),
        labelMy,
        labelEn: en[i],
      })),
      sortOrder: Number.isFinite(sortOrder) ? Math.round(sortOrder) : 0,
      active: form.isActive,
    },
  };
}

// ---- Stories (24h photo/text; contract shapes normalized defensively) ----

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

export interface StoriesStats {
  active: number | null;
  today: number | null;
  total: number | null;
  photo: number | null;
  text: number | null;
  views: number | null;
  reactions: number | null;
  authors: number | null;
  reports: number | null;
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
  const r = unwrap(payload, 'feed');
  const groups = asArray(r.groups ?? payload, 'groups')
    .map((item): StoryGroup | null => {
      const g = asRecord(item);
      const author = normalizeStoryAuthor(g.author ?? g.user ?? g);
      const stories = asArray(g.stories, 'stories')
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
  return normalizeStory(unwrap(payload, 'story'));
}

/** POST /stories/:id/react -> {reacted, reactionCount}. */
export function normalizeStoryReaction(payload: unknown): StoryReactionResult {
  const r = unwrap(payload, 'reaction', 'story');
  return {
    reacted: asBool(r.reacted ?? r.reactedByMe),
    reactionCount: asCountNum(r.reactionCount ?? r.reactions),
  };
}

/** GET /stories/:id/viewers -> {viewCount, viewers:[...]}. */
export function normalizeStoryViewers(payload: unknown): StoryViewers {
  const r = unwrap(payload, 'viewers');
  const viewers = asArray(r.viewers ?? payload, 'viewers')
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

/** GET /admin/stories/stats — shape unknown; every field optional/null. */
export function normalizeStoriesStats(payload: unknown): StoriesStats {
  const r = unwrap(payload, 'stats', 'stories');
  const groups = ['today', 'totals', 'active', 'counts'];
  return {
    active: pickNumber(r, ['activeStories', 'active', 'liveStories', 'currentStories'], groups),
    today: pickNumber(r, ['storiesToday', 'createdToday', 'todayStories', 'todayCount'], groups),
    total: pickNumber(r, ['totalStories', 'total', 'stories', 'allStories'], groups),
    photo: pickNumber(r, ['photoStories', 'photoCount', 'photos'], groups),
    text: pickNumber(r, ['textStories', 'textCount', 'texts'], groups),
    views: pickNumber(r, ['totalViews', 'views', 'viewCount'], groups),
    reactions: pickNumber(r, ['totalReactions', 'reactions', 'reactionCount'], groups),
    authors: pickNumber(
      r,
      ['uniqueAuthors', 'authors', 'usersWithStories', 'activeAuthors', 'authorsToday'],
      groups,
    ),
    reports: pickNumber(r, ['reports', 'reportCount', 'storyReports', 'reportsOpen'], groups),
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
  /**
   * Extended launch metrics. `null` when the API does not send them yet —
   * the dashboard hides those tiles instead of showing misleading zeros.
   */
  mau: number | null;
  /** D1/D7 retention; `rate` normalized to a 0-1 ratio. Null when absent. */
  retention: {
    d1: RetentionStat | null;
    d7: RetentionStat | null;
  } | null;
  /** Daily registrations, oldest first (up to 30 days). Empty when absent. */
  registrationsTrend: { date: string; count: number }[];
  registrationsToday: number | null;
  registrationsThisWeek: number | null;
  totalSwipes: number | null;
  totalLikes: number | null;
  totalMatches: number | null;
  totalMessages: number | null;
}

export interface RetentionStat {
  cohort: number;
  retained: number;
  /** Ratio 0-1 (API may send a percent; normalized). */
  rate: number;
}

/** Admin beta gating settings. `maxUsers: null` = no cap. */
export interface BetaSettings {
  /** null = no cap (API represents unlimited as 0). */
  maxUsers: number | null;
  inviteOnly: boolean;
  /** False = admin closed new registrations. Defaults true on old APIs. */
  registrationOpen: boolean;
  /** Daily Picks per user per day. Null when the API does not send it yet. */
  dailyPicksLimit: number | null;
  /** Temporary maintenance notice. Defaults false on old APIs. */
  maintenanceMode: boolean;
  maintenanceMessageMy: string;
  maintenanceMessageEn: string;
  currentUsers: number | null;
  spotsRemaining: number | null;
}

export interface MaintenanceStatus {
  maintenanceMode: boolean;
  messageMy: string;
  messageEn: string;
}

export function normalizeMaintenanceStatus(payload: unknown): MaintenanceStatus {
  const r = unwrap(payload, 'maintenance', 'status');
  return {
    maintenanceMode: r.maintenanceMode === true || r.maintenanceMode === 'true',
    messageMy:
      typeof r.messageMy === 'string'
        ? r.messageMy
        : typeof r.maintenanceMessageMy === 'string'
          ? r.maintenanceMessageMy
          : '',
    messageEn:
      typeof r.messageEn === 'string'
        ? r.messageEn
        : typeof r.maintenanceMessageEn === 'string'
          ? r.maintenanceMessageEn
          : '',
  };
}

/** True for the backend 503 { code: 'MAINTENANCE' } rejection. */
export function isMaintenanceError(err: unknown): err is ApiError {
  return err instanceof ApiError && err.status === 503 && err.code === 'MAINTENANCE';
}

/** Notice texts carried by a MAINTENANCE error body, if present. */
export function maintenanceMessagesFromError(
  err: unknown,
): { messageMy: string; messageEn: string } | null {
  if (!isMaintenanceError(err)) return null;
  const body = asRecord(err.body);
  const messageMy = typeof body.messageMy === 'string' ? body.messageMy : '';
  const messageEn = typeof body.messageEn === 'string' ? body.messageEn : '';
  return messageMy || messageEn ? { messageMy, messageEn } : null;
}

export interface AdminHealthCheck {
  name: string;
  /** Raw status text from the API ('ok', 'up', 'down', …), lower-cased. */
  status: string;
  detail: string | null;
}

export interface AdminHealth {
  status: string;
  checks: AdminHealthCheck[];
  uptimeSeconds: number | null;
  timestamp: string | null;
  version: string | null;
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

/** First finite number among `keys`, searching the record then nested groups. */
function pickNumber(r: Raw, keys: string[], groups: string[] = []): number | null {
  const records = [r, ...groups.map((g) => asRecord(r[g]))];
  for (const rec of records) {
    for (const key of keys) {
      const v = rec[key];
      if (typeof v === 'number' && Number.isFinite(v)) return v;
    }
  }
  return null;
}

function normalizeRetentionStat(v: unknown): RetentionStat | null {
  if (!v || typeof v !== 'object') return null;
  const r = asRecord(v);
  const cohort = pickNumber(r, ['cohort', 'cohortSize', 'users', 'total']);
  const retained = pickNumber(r, ['retained', 'returned', 'active']);
  let rate = pickNumber(r, ['rate', 'ratio', 'percent', 'percentage']);
  if (cohort === null && retained === null && rate === null) return null;
  if (rate === null) rate = cohort && retained !== null ? retained / cohort : 0;
  if (rate > 1) rate /= 100;
  return {
    cohort: cohort ?? 0,
    retained: retained ?? 0,
    rate: Math.max(0, Math.min(1, rate)),
  };
}

export function normalizeBetaStats(payload: unknown): BetaStats {
  const r = unwrap(payload, 'stats');
  const groups = ['registrations', 'activity', 'engagement', 'totals'];
  const retentionRaw = asRecord(r.retention);
  const d1 = normalizeRetentionStat(retentionRaw.d1 ?? retentionRaw.day1 ?? r.retentionD1);
  const d7 = normalizeRetentionStat(retentionRaw.d7 ?? retentionRaw.day7 ?? r.retentionD7);
  return {
    mau: pickNumber(r, ['mau', 'monthlyActiveUsers', 'activeThisMonth'], groups),
    retention: d1 || d7 ? { d1, d7 } : null,
    registrationsTrend: asArray(r.registrationsTrend ?? r.registrationTrend, 'trend')
      .map((item) => {
        const e = asRecord(item);
        return {
          date: asString(e.date) ?? asString(e.day) ?? '',
          count: asNumber(e.count ?? e.registrations ?? e.total),
        };
      })
      .filter((e) => e.date),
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
    registrationsToday:
      pickNumber(r, ['registrationsToday', 'registeredToday', 'newUsersToday', 'signupsToday']) ??
      pickNumber(asRecord(r.registrations), ['today', 'day']),
    registrationsThisWeek:
      pickNumber(r, [
        'registrationsThisWeek',
        'registrationsWeek',
        'registeredThisWeek',
        'newUsersThisWeek',
        'signupsThisWeek',
      ]) ?? pickNumber(asRecord(r.registrations), ['thisWeek', 'week', 'last7Days']),
    totalSwipes: pickNumber(r, ['totalSwipes', 'swipes', 'swipeCount'], groups),
    totalLikes: pickNumber(r, ['totalLikes', 'likes', 'likeCount'], groups),
    totalMatches: pickNumber(r, ['totalMatches', 'matches', 'matchCount'], groups),
    totalMessages: pickNumber(r, ['totalMessages', 'messages', 'messageCount'], groups),
  };
}

export function normalizeBetaSettings(payload: unknown): BetaSettings {
  const r = unwrap(payload, 'settings', 'betaSettings');
  const max = r.maxUsers ?? r.maxBetaUsers ?? r.userCap;
  return {
    maxUsers: typeof max === 'number' && Number.isFinite(max) && max > 0 ? max : null,
    inviteOnly: r.inviteOnly === true || r.inviteOnly === 'true',
    registrationOpen: !(r.registrationOpen === false || r.registrationOpen === 'false'),
    dailyPicksLimit:
      typeof r.dailyPicksLimit === 'number' &&
      Number.isFinite(r.dailyPicksLimit) &&
      r.dailyPicksLimit > 0
        ? r.dailyPicksLimit
        : null,
    maintenanceMode: r.maintenanceMode === true || r.maintenanceMode === 'true',
    maintenanceMessageMy: typeof r.maintenanceMessageMy === 'string' ? r.maintenanceMessageMy : '',
    maintenanceMessageEn: typeof r.maintenanceMessageEn === 'string' ? r.maintenanceMessageEn : '',
    currentUsers: typeof r.currentUsers === 'number' ? r.currentUsers : null,
    spotsRemaining: typeof r.spotsRemaining === 'number' ? r.spotsRemaining : null,
  };
}

function normalizeHealthCheck(name: string, v: unknown): AdminHealthCheck {
  if (typeof v === 'boolean') return { name, status: v ? 'ok' : 'down', detail: null };
  if (typeof v === 'string') return { name, status: v.toLowerCase(), detail: null };
  const r = asRecord(v);
  return {
    name,
    status: (
      asString(r.status) ?? (r.ok === true ? 'ok' : r.ok === false ? 'down' : 'unknown')
    ).toLowerCase(),
    detail: asString(r.detail) ?? asString(r.message),
  };
}

export function normalizeAdminHealth(payload: unknown): AdminHealth {
  const r = unwrap(payload, 'health');
  const rawChecks = r.checks ?? r.services ?? r.components;
  let checks: AdminHealthCheck[] = [];
  if (Array.isArray(rawChecks)) {
    checks = rawChecks.map((item, i) => {
      const rec = asRecord(item);
      return normalizeHealthCheck(asString(rec.name) ?? `check-${i + 1}`, item);
    });
  } else if (rawChecks && typeof rawChecks === 'object') {
    checks = Object.entries(rawChecks as Raw).map(([name, v]) => normalizeHealthCheck(name, v));
  }
  // Some shapes report components as top-level fields instead of a checks map.
  for (const name of ['database', 'db', 'redis', 'bot', 'telegram', 'api']) {
    if (r[name] !== undefined && !checks.some((c) => c.name === name)) {
      checks.push(normalizeHealthCheck(name, r[name]));
    }
  }
  return {
    status: (asString(r.status) ?? 'unknown').toLowerCase(),
    checks,
    uptimeSeconds:
      typeof r.uptimeSeconds === 'number'
        ? r.uptimeSeconds
        : typeof r.uptime === 'number'
          ? r.uptime
          : null,
    timestamp: asString(r.timestamp) ?? asString(r.checkedAt) ?? asString(r.time),
    version: asString(r.version),
  };
}

// ---- Announcements / moderation / audit / rate limits (admin + banner) ----

export interface Announcement {
  id: string;
  titleMy: string | null;
  bodyMy: string | null;
  titleEn: string | null;
  bodyEn: string | null;
  published: boolean;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface AnnouncementInput {
  titleMy: string;
  bodyMy: string;
  titleEn: string;
  bodyEn: string;
  published: boolean;
}

function normalizeAnnouncementItem(v: unknown): Announcement | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const r = asRecord(v);
  const ann: Announcement = {
    id: asString(r.id) ?? '',
    titleMy: asString(r.titleMy),
    bodyMy: asString(r.bodyMy),
    titleEn: asString(r.titleEn),
    bodyEn: asString(r.bodyEn),
    published: r.published === true || r.published === 'true',
    createdAt: asString(r.createdAt),
    updatedAt: asString(r.updatedAt),
  };
  // A payload with no text at all is not a showable announcement.
  if (!ann.titleMy && !ann.bodyMy && !ann.titleEn && !ann.bodyEn) return null;
  return ann;
}

/** GET /announcements/current -> { announcement: {...} | null }; tolerate bare/wrapped too. */
export function normalizeCurrentAnnouncement(payload: unknown): Announcement | null {
  if (!payload || typeof payload !== 'object') return null;
  const r = asRecord(payload);
  if ('announcement' in r) return normalizeAnnouncementItem(r.announcement);
  return normalizeAnnouncementItem(unwrap(payload, 'current'));
}

export function normalizeAnnouncements(payload: unknown): Announcement[] {
  return asArray(payload, 'announcements')
    .map(normalizeAnnouncementItem)
    .filter((a): a is Announcement => a !== null && Boolean(a.id));
}

/** Language-aware announcement text, falling back to the other language. */
export function announcementText(
  ann: Announcement,
  locale: 'my' | 'en',
): { title: string; body: string } {
  const primary =
    locale === 'my'
      ? { title: ann.titleMy, body: ann.bodyMy }
      : { title: ann.titleEn, body: ann.bodyEn };
  const fallback =
    locale === 'my'
      ? { title: ann.titleEn, body: ann.bodyEn }
      : { title: ann.titleMy, body: ann.bodyMy };
  return {
    title: primary.title ?? fallback.title ?? '',
    body: primary.body ?? fallback.body ?? '',
  };
}

export const announcementDismissKey = (id: string): string =>
  `loveverse.announcement.dismissed.${id}`;

/** Banner logic: show only a published announcement not dismissed by id. */
export function shouldShowAnnouncement(
  ann: Announcement | null,
  dismissedIds: ReadonlySet<string> | readonly string[],
): ann is Announcement {
  if (!ann || !ann.published) return false;
  const dismissed = Array.isArray(dismissedIds)
    ? (dismissedIds as readonly string[]).includes(ann.id)
    : (dismissedIds as ReadonlySet<string>).has(ann.id);
  return !dismissed;
}

export interface ModerationReport {
  id: string;
  reason: string;
  details: string | null;
  createdAt: string | null;
  reporter: { id: string; displayName: string | null };
  reported: { id: string; displayName: string | null; isBanned: boolean };
  reportedReportCount: number;
}

/** GET /admin/moderation/queue -> { reports: [...] } or a bare array. */
export function normalizeModerationQueue(payload: unknown): ModerationReport[] {
  return asArray(payload, 'reports', 'queue')
    .map((item) => {
      const r = asRecord(item);
      const reporter = asRecord(r.reporter);
      const reported = asRecord(r.reported ?? r.reportedUser ?? r.target);
      return {
        id: asString(r.id) ?? '',
        reason: asString(r.reason) ?? 'other',
        details: asString(r.details),
        createdAt: asString(r.createdAt),
        reporter: {
          id: asString(reporter.id) ?? asString(r.reporterId) ?? '',
          displayName: asString(reporter.displayName),
        },
        reported: {
          id: asString(reported.id) ?? asString(r.reportedId) ?? asString(r.reportedUserId) ?? '',
          displayName: asString(reported.displayName),
          isBanned: reported.isBanned === true,
        },
        reportedReportCount: asNumber(
          r.reportedReportCount ?? r.reportCount ?? reported.reportCount,
        ),
      };
    })
    .filter((r) => r.id);
}

export interface FlaggedUser {
  id: string;
  displayName: string | null;
  reportCount: number;
  reasons: string[];
  isBanned: boolean;
}

export interface ModerationFlags {
  flaggedUsers: FlaggedUser[];
  /** Count, or null when the API does not send it (array payloads use length). */
  rapidRegistrations: number | null;
  newAccountsNoProfile: number | null;
}

const asCount = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : Array.isArray(v) ? v.length : null;

/** GET /admin/moderation/flags -> { flaggedUsers, rapidRegistrations, newAccountsNoProfile }. */
export function normalizeModerationFlags(payload: unknown): ModerationFlags {
  const r = unwrap(payload, 'flags');
  return {
    flaggedUsers: asArray(r.flaggedUsers, 'flaggedUsers', 'flagged')
      .map((item) => {
        const u = asRecord(item);
        return {
          id: asString(u.id) ?? asString(u.userId) ?? '',
          displayName: asString(u.displayName),
          reportCount: asNumber(u.reportCount ?? u.reports),
          reasons: asStringArray(u.reasons),
          isBanned: u.isBanned === true,
        };
      })
      .filter((u) => u.id),
    rapidRegistrations: asCount(r.rapidRegistrations),
    newAccountsNoProfile: asCount(r.newAccountsNoProfile ?? r.newAccountsWithoutProfile),
  };
}

export interface AuditLogEntry {
  id: string;
  action: string;
  targetType: string | null;
  targetId: string | null;
  adminLabel: string | null;
  createdAt: string | null;
}

/** GET /admin/audit-logs -> array or { logs: [...] }; admin may be object or string. */
export function normalizeAuditLogs(payload: unknown): AuditLogEntry[] {
  return asArray(payload, 'logs', 'auditLogs', 'entries')
    .map((item, i) => {
      const r = asRecord(item);
      const admin = r.admin;
      const adminRec = asRecord(admin);
      return {
        id: asString(r.id) ?? `audit-${i}`,
        action: asString(r.action) ?? 'unknown',
        targetType: asString(r.targetType),
        targetId: asString(r.targetId),
        adminLabel:
          typeof admin === 'string'
            ? admin
            : (asString(adminRec.displayName) ??
              asString(adminRec.email) ??
              asString(adminRec.id) ??
              asString(r.adminId)),
        createdAt: asString(r.createdAt),
      };
    })
    .filter((e) => e.action !== 'unknown' || e.createdAt);
}

export interface RateLimitStats {
  total429: number;
  byRoute: { route: string; count: number }[];
  since: string | null;
}

/** GET /admin/rate-limits -> { total429, byRoute: [{route,count}] | map, since }. */
export function normalizeRateLimits(payload: unknown): RateLimitStats {
  const r = unwrap(payload, 'rateLimits');
  let byRoute: { route: string; count: number }[] = [];
  if (Array.isArray(r.byRoute)) {
    byRoute = r.byRoute
      .map((item) => {
        const e = asRecord(item);
        return {
          route: asString(e.route) ?? asString(e.path) ?? '',
          count: asNumber(e.count ?? e.total),
        };
      })
      .filter((e) => e.route);
  } else if (r.byRoute && typeof r.byRoute === 'object') {
    byRoute = Object.entries(r.byRoute as Raw)
      .map(([route, count]) => ({ route, count: asNumber(count) }))
      .filter((e) => e.route);
  }
  byRoute.sort((a, b) => b.count - a.count);
  return {
    total429: asNumber(r.total429 ?? r.total ?? byRoute.reduce((sum, e) => sum + e.count, 0)),
    byRoute,
    since: asString(r.since),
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
  /** Object URLs for authenticated /profile/photos/* paths, by path. */
  private photoCache = new Map<string, Promise<string | null>>();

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
    const body = (await res.json().catch(() => ({}))) as {
      message?: string | string[];
      code?: string;
      error?: string;
    };
    if (!res.ok) {
      const message = Array.isArray(body.message) ? body.message[0] : body.message;
      throw new ApiError(
        res.status,
        message ?? `HTTP ${res.status}`,
        typeof body.code === 'string' ? body.code : body.error,
        body,
      );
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
    this.clearSession();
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

  /**
   * Upload/replace the profile photo (POST /profile/photo {imageBase64}).
   * Returns the updated profile, same shape as GET /profile/me.
   */
  async uploadProfilePhoto(file: Blob): Promise<Profile> {
    const invalid = validateProfilePhotoFile(file);
    if (invalid) throw new ApiError(400, `invalid-photo-${invalid}`);
    const imageBase64 = await fileToBase64(file);
    const profile = normalizeProfile(
      await this.request<unknown>('/profile/photo', {
        method: 'POST',
        body: JSON.stringify({ imageBase64 }),
      }),
    );
    this.evictPhotoCache(profile);
    return profile;
  }

  /** Remove the profile photo (DELETE /profile/photo). Returns the profile. */
  async deleteProfilePhoto(): Promise<Profile> {
    const profile = normalizeProfile(
      await this.request<unknown>('/profile/photo', { method: 'DELETE' }),
    );
    this.evictPhotoCache(profile);
    return profile;
  }

  // ---- Voice Intro ----

  /** GET /profile/voice-intro/me -> {hasVoiceIntro, durationSec?, playbackPath?}. */
  async getMyVoiceIntro(): Promise<MyVoiceIntro> {
    return normalizeMyVoiceIntro(await this.request<unknown>('/profile/voice-intro/me'));
  }

  /**
   * Upload/replace the voice intro (POST /profile/voice-intro
   * {audioBase64, durationSec}). The blob must already be M4A/MP3/AAC/OGG;
   * duration is sent as whole seconds within the 1-30s contract.
   */
  async uploadVoiceIntro(audio: Blob, durationSec: number): Promise<MyVoiceIntro> {
    if (!audio.size) throw new ApiError(400, 'invalid-voice-empty');
    if (audio.size > VOICE_MAX_BYTES) throw new ApiError(413, 'invalid-voice-tooLarge');
    const invalid = validateVoiceDuration(durationSec);
    if (invalid) throw new ApiError(400, `invalid-voice-${invalid}`);
    const audioBase64 = await fileToBase64(audio);
    const sentDuration = voiceDurationForUpload(durationSec);
    const result = normalizeMyVoiceIntro(
      await this.request<unknown>('/profile/voice-intro', {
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
  async deleteVoiceIntro(): Promise<MyVoiceIntro> {
    await this.request<unknown>('/profile/voice-intro', { method: 'DELETE' });
    return { hasVoiceIntro: false, durationSec: null, playbackPath: null };
  }

  /** POST /profile/voice-intro/:userId/report {reason}. */
  async reportVoiceIntro(userId: string, reason: string): Promise<void> {
    await this.request<unknown>(`/profile/voice-intro/${encodeURIComponent(userId)}/report`, {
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
  fetchVoiceIntroObjectUrl(path: string): Promise<string> {
    const value = path.trim();
    if (isDirectPhotoSrc(value)) return Promise.resolve(value);
    return this.fetchAuthedObjectUrl(value);
  }

  // ---- Voice Intro admin (ADMIN/SUPER_ADMIN; API enforces too) ----

  /** GET /admin/voice-intros/stats. */
  async adminVoiceIntroStats(): Promise<VoiceIntroStats> {
    return normalizeVoiceIntroStats(await this.request<unknown>('/admin/voice-intros/stats'));
  }

  /** GET /admin/voice-intros/reports, optionally filtered by status. */
  async adminVoiceIntroReports(status?: VoiceIntroReportStatus): Promise<AdminVoiceIntroReport[]> {
    const qs = status ? `?status=${encodeURIComponent(status)}` : '';
    return normalizeAdminVoiceIntroReports(
      await this.request<unknown>(`/admin/voice-intros/reports${qs}`),
    );
  }

  /** DELETE /admin/voice-intros/:userId — remove a user's intro (audited). */
  async adminDeleteVoiceIntro(userId: string): Promise<void> {
    await this.request<unknown>(`/admin/voice-intros/${encodeURIComponent(userId)}`, {
      method: 'DELETE',
    });
  }

  /**
   * Moderation playback object URL (GET /admin/voice-intros/:userId/audio,
   * auth blob, uncached like user playback). Caller revokes the URL.
   */
  adminVoiceIntroAudioObjectUrl(userId: string): Promise<string> {
    return this.fetchAuthedObjectUrl(adminVoiceIntroAudioPath(userId));
  }

  /**
   * Resolve a photo value to an <img>-loadable src. External URLs pass
   * through; `/profile/photos/<key>` is fetched with the auth header and
   * cached as an object URL. Null when there is no photo or it fails to
   * load (callers show their placeholder).
   */
  resolvePhotoSrc(path: string | null | undefined): Promise<string | null> {
    const value = path?.trim();
    if (!value) return Promise.resolve(null);
    if (isDirectPhotoSrc(value)) return Promise.resolve(value);
    if (!isProtectedPhotoPath(value))
      return Promise.resolve(`${this.baseUrl}${value.startsWith('/') ? '' : '/'}${value}`);
    let cached = this.photoCache.get(value);
    if (!cached) {
      cached = this.fetchAuthedObjectUrl(value).catch(() => null);
      this.photoCache.set(value, cached);
      // Do not cache failures forever: a later render may retry (e.g. the
      // session was restored after the first attempt).
      void cached.then((src) => {
        if (!src && this.photoCache.get(value) === cached) this.photoCache.delete(value);
      });
    }
    return cached;
  }

  private async fetchAuthedObjectUrl(path: string, retry = true): Promise<string> {
    const normalized = path.startsWith('/') ? path : `/${path}`;
    let res: Response;
    try {
      res = await this.fetchFn(`${this.baseUrl}${normalized}`, {
        headers: this.accessToken ? { authorization: `Bearer ${this.accessToken}` } : {},
      });
    } catch {
      throw new ApiError(0, 'network');
    }
    if (res.status === 401 && retry && this.storage?.getItem(REFRESH_KEY)) {
      const refreshed = await this.refresh().catch(() => false);
      if (refreshed) return this.fetchAuthedObjectUrl(path, false);
    }
    if (!res.ok) throw new ApiError(res.status, `HTTP ${res.status}`);
    return URL.createObjectURL(await res.blob());
  }

  /**
   * Drop cached object URLs for a profile's photo paths after upload/delete,
   * so a reused path is re-fetched instead of showing the previous photo.
   */
  private evictPhotoCache(profile: Profile): void {
    for (const path of [profile.photoUrl, ...profile.photos]) {
      if (!path) continue;
      const cached = this.photoCache.get(path);
      if (!cached) continue;
      this.photoCache.delete(path);
      void cached.then((src) => {
        if (src?.startsWith('blob:')) URL.revokeObjectURL(src);
      });
    }
  }

  /** Revoke every cached photo object URL (logout / account deletion). */
  clearPhotoCache(): void {
    for (const cached of this.photoCache.values()) {
      void cached.then((src) => {
        if (src?.startsWith('blob:')) URL.revokeObjectURL(src);
      });
    }
    this.photoCache.clear();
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

  // ---- Daily Picks ----

  async dailyPicks(): Promise<DailyPicks> {
    return normalizeDailyPicks(await this.request<unknown>('/daily-picks'));
  }

  async dailyPickAction(pickId: string, action: DailyPickAction): Promise<DailyPickActionResult> {
    const res = await this.request<unknown>(`/daily-picks/${encodeURIComponent(pickId)}/action`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    });
    return normalizeDailyPickActionResult(res, action);
  }

  /** Admin Daily Picks stats (GET /admin/daily-picks/stats). */
  async adminDailyPicksStats(): Promise<DailyPicksStats> {
    return normalizeDailyPicksStats(await this.request<unknown>('/admin/daily-picks/stats'));
  }

  // ---- Compatibility Quiz ----

  async quizQuestions(): Promise<QuizQuestion[]> {
    return normalizeQuizQuestions(await this.request<unknown>('/quiz/questions'));
  }

  async quizMe(): Promise<QuizMe> {
    return normalizeQuizMe(await this.request<unknown>('/quiz/me'));
  }

  async saveQuizProgress(answers: QuizAnswers): Promise<QuizMe> {
    return normalizeQuizMe(
      await this.request<unknown>('/quiz/me/progress', {
        method: 'PUT',
        body: JSON.stringify({ answers }),
      }),
    );
  }

  async submitQuiz(answers: QuizAnswers): Promise<QuizMe> {
    return normalizeQuizMe(
      await this.request<unknown>('/quiz/me/submit', {
        method: 'POST',
        body: JSON.stringify({ answers }),
      }),
    );
  }

  async deleteQuizAnswers(): Promise<void> {
    await this.request<unknown>('/quiz/me', { method: 'DELETE' });
  }

  async quizCompatibility(userId: string): Promise<QuizCompatibility> {
    return normalizeQuizCompatibility(
      await this.request<unknown>(`/quiz/compatibility/${encodeURIComponent(userId)}`),
    );
  }

  async adminQuizQuestions(): Promise<QuizQuestion[]> {
    return normalizeQuizQuestions(await this.request<unknown>('/admin/quiz/questions'));
  }

  async createAdminQuizQuestion(input: AdminQuizQuestionInput): Promise<QuizQuestion | null> {
    const res = await this.request<unknown>('/admin/quiz/questions', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return normalizeQuizQuestion(unwrap(res, 'question')) ?? normalizeQuizQuestions(res)[0] ?? null;
  }

  async updateAdminQuizQuestion(
    id: string,
    input: AdminQuizQuestionInput,
  ): Promise<QuizQuestion | null> {
    const res = await this.request<unknown>(`/admin/quiz/questions/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    });
    return normalizeQuizQuestion(unwrap(res, 'question')) ?? normalizeQuizQuestions(res)[0] ?? null;
  }

  async deleteAdminQuizQuestion(id: string): Promise<void> {
    await this.request<unknown>(`/admin/quiz/questions/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }

  async adminQuizStats(): Promise<QuizStats> {
    return normalizeQuizStats(await this.request<unknown>('/admin/quiz/stats'));
  }

  // ---- Stories ----

  async storiesFeed(cursor?: string): Promise<StoriesFeed> {
    const qs = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
    return normalizeStoriesFeed(await this.request<unknown>(`/stories/feed${qs}`));
  }

  /** POST /stories {type:'PHOTO',imageBase64,caption?} | {type:'TEXT',text,bgColor}. */
  async createStory(input: CreateStoryInput): Promise<Story | null> {
    return normalizeCreatedStory(
      await this.request<unknown>('/stories', { method: 'POST', body: JSON.stringify(input) }),
    );
  }

  /** Photo story from a picked file (validated like the profile photo). */
  async createPhotoStory(file: Blob, caption?: string): Promise<Story | null> {
    const invalid = validateProfilePhotoFile(file);
    if (invalid) throw new ApiError(400, `invalid-photo-${invalid}`);
    const imageBase64 = await fileToBase64(file);
    const trimmed = caption?.trim();
    return this.createStory({
      type: 'PHOTO',
      imageBase64,
      ...(trimmed ? { caption: trimmed } : {}),
    });
  }

  async viewStory(id: string): Promise<void> {
    await this.request<unknown>(`/stories/${encodeURIComponent(id)}/view`, { method: 'POST' });
  }

  async reactStory(id: string): Promise<StoryReactionResult> {
    return normalizeStoryReaction(
      await this.request<unknown>(`/stories/${encodeURIComponent(id)}/react`, { method: 'POST' }),
    );
  }

  async deleteStory(id: string): Promise<void> {
    await this.request<unknown>(`/stories/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  async storyViewers(id: string): Promise<StoryViewers> {
    return normalizeStoryViewers(
      await this.request<unknown>(`/stories/${encodeURIComponent(id)}/viewers`),
    );
  }

  async reportStory(id: string, reason: string): Promise<void> {
    await this.request<unknown>(`/stories/${encodeURIComponent(id)}/report`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  }

  /** Admin Stories stats (GET /admin/stories/stats), defensive shape. */
  async adminStoriesStats(): Promise<StoriesStats> {
    return normalizeStoriesStats(await this.request<unknown>('/admin/stories/stats'));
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

  /**
   * Beta settings / admin health live under /admin/* in the deployed API;
   * fall back to the /growth/admin/* aliases on 404 so either routing works.
   */
  private async adminRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
    try {
      return await this.request<T>(`/admin/${path}`, init);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        return this.request<T>(`/growth/admin/${path}`, init);
      }
      throw err;
    }
  }

  /** Public maintenance status (flag + notice texts). */
  async maintenanceStatus(): Promise<MaintenanceStatus> {
    return normalizeMaintenanceStatus(await this.request<unknown>('/maintenance/status'));
  }

  async adminBetaSettings(): Promise<BetaSettings> {
    return normalizeBetaSettings(await this.adminRequest<unknown>('beta-settings'));
  }

  async updateAdminBetaSettings(settings: {
    maxUsers: number | null;
    inviteOnly: boolean;
    registrationOpen?: boolean;
    dailyPicksLimit?: number;
    maintenanceMode?: boolean;
    maintenanceMessageMy?: string;
    maintenanceMessageEn?: string;
  }): Promise<BetaSettings> {
    return normalizeBetaSettings(
      await this.adminRequest<unknown>('beta-settings', {
        method: 'PUT',
        // API: maxUsers 0 = unlimited.
        body: JSON.stringify({
          maxUsers: settings.maxUsers ?? 0,
          inviteOnly: settings.inviteOnly,
          ...(settings.registrationOpen !== undefined
            ? { registrationOpen: settings.registrationOpen }
            : {}),
          // Only sent when the admin set it, so older APIs never see it.
          ...(settings.dailyPicksLimit !== undefined
            ? { dailyPicksLimit: settings.dailyPicksLimit }
            : {}),
          ...(settings.maintenanceMode !== undefined
            ? { maintenanceMode: settings.maintenanceMode }
            : {}),
          ...(settings.maintenanceMessageMy !== undefined
            ? { maintenanceMessageMy: settings.maintenanceMessageMy }
            : {}),
          ...(settings.maintenanceMessageEn !== undefined
            ? { maintenanceMessageEn: settings.maintenanceMessageEn }
            : {}),
        }),
      }),
    );
  }

  // ---- Announcements (public banner + admin CRUD) ----

  /** Current published announcement, or null. Throws on 404/network — UI hides. */
  async currentAnnouncement(): Promise<Announcement | null> {
    return normalizeCurrentAnnouncement(await this.request<unknown>('/announcements/current'));
  }

  async adminAnnouncements(): Promise<Announcement[]> {
    return normalizeAnnouncements(await this.request<unknown>('/admin/announcements'));
  }

  async createAnnouncement(input: AnnouncementInput): Promise<Announcement | null> {
    const res = await this.request<unknown>('/admin/announcements', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    return normalizeCurrentAnnouncement(res) ?? normalizeAnnouncements([res])[0] ?? null;
  }

  async updateAnnouncement(id: string, input: AnnouncementInput): Promise<Announcement | null> {
    const res = await this.request<unknown>(`/admin/announcements/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(input),
    });
    return normalizeCurrentAnnouncement(res) ?? normalizeAnnouncements([res])[0] ?? null;
  }

  async deleteAnnouncement(id: string): Promise<void> {
    await this.request<unknown>(`/admin/announcements/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  }

  // ---- Admin moderation / audit / rate limits ----

  async adminModerationQueue(): Promise<ModerationReport[]> {
    return normalizeModerationQueue(await this.request<unknown>('/admin/moderation/queue'));
  }

  async dismissReport(id: string): Promise<void> {
    await this.request<unknown>(`/admin/moderation/reports/${encodeURIComponent(id)}/dismiss`, {
      method: 'POST',
    });
  }

  /** Existing admin ban route (services/api AdminController). */
  async banUser(userId: string): Promise<void> {
    await this.request<unknown>(`/admin/users/${encodeURIComponent(userId)}/ban`, {
      method: 'POST',
    });
  }

  async unbanUser(userId: string): Promise<void> {
    await this.request<unknown>(`/admin/users/${encodeURIComponent(userId)}/unban`, {
      method: 'POST',
    });
  }

  async adminModerationFlags(): Promise<ModerationFlags> {
    return normalizeModerationFlags(await this.request<unknown>('/admin/moderation/flags'));
  }

  async adminAuditLogs(): Promise<AuditLogEntry[]> {
    return normalizeAuditLogs(await this.request<unknown>('/admin/audit-logs'));
  }

  async adminRateLimits(): Promise<RateLimitStats> {
    return normalizeRateLimits(await this.request<unknown>('/admin/rate-limits'));
  }

  async adminHealth(): Promise<AdminHealth> {
    try {
      return normalizeAdminHealth(await this.adminRequest<unknown>('health'));
    } catch (err) {
      // DB-down health returns 503 with the same body shape — show it as
      // degraded/down in the dashboard instead of "unavailable".
      if (err instanceof ApiError && err.status === 503 && err.body) {
        return normalizeAdminHealth(err.body);
      }
      throw err;
    }
  }

  // ---- Account data: export / deletion ----

  /** Full JSON export of the signed-in user's data (GET /auth/me/export). */
  async exportMyData(): Promise<unknown> {
    return this.request<unknown>('/auth/me/export');
  }

  /**
   * Permanently delete the signed-in account. The API requires an explicit
   * confirmation payload; local tokens are cleared either way on success.
   */
  async deleteMyAccount(): Promise<void> {
    await this.request<unknown>('/auth/me', {
      method: 'DELETE',
      body: JSON.stringify({ confirmation: 'DELETE' }),
    });
    this.clearSession();
  }

  /** Drop local tokens without calling the API (e.g. after deletion). */
  clearSession(): void {
    this.accessToken = null;
    this.storage?.removeItem(REFRESH_KEY);
    this.clearPhotoCache();
  }

  get hasSession(): boolean {
    return Boolean(this.accessToken || this.storage?.getItem(REFRESH_KEY));
  }
}

export const apiBaseUrl = (): string => (import.meta.env?.VITE_API_URL as string | undefined) ?? '';
