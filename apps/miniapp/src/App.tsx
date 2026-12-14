import { useCallback, useEffect, useRef, useState } from 'react';
import { t } from '@loveverse/i18n';
import type { Locale } from '@loveverse/shared';
import {
  ApiClient,
  ApiError,
  PROFILE_PHOTO_ACCEPT,
  apiBaseUrl,
  betaRegistrationErrorKind,
  isMaintenanceError,
  maintenanceMessagesFromError,
  profileCompletionPercent,
  validateProfilePhotoFile,
  type Conversation,
  type DiscoverProfile,
  type Match,
  type Message,
  type Profile,
  type PublicUser,
  type SessionUser,
  type SwipeAction,
  type SwipeResult,
} from './api';
import {
  initTelegram,
  referralCodeFromStartParam,
  telegramLanguage,
  telegramStartParam,
} from './telegram';
import {
  AdminBetaView,
  AnnouncementBanner,
  FeedbackView,
  InviteView,
  OnboardingView,
  ProfileCompletionBanner,
} from './Growth';
import { DailyPicksView } from './DailyPicks';
import { CompatibilityBadge, CompatibilitySheet, QuizCtaBanner, QuizView } from './Quiz';
import { StoriesRow } from './Stories';
import { usePhotoSrc } from './photo';
import { VoiceIntroSection, VoicePlayer } from './Voice';

type View =
  | 'discover'
  | 'daily'
  | 'quiz'
  | 'matches'
  | 'chat'
  | 'profile'
  | 'premium'
  | 'invite'
  | 'feedback'
  | 'admin';
type Phase =
  'loading' | 'dob' | 'onboarding' | 'ready' | 'error' | 'no-telegram' | 'deleted' | 'maintenance';

const api = new ApiClient(apiBaseUrl());
const REPORT_REASONS = ['spam', 'harassment', 'fake', 'inappropriate', 'other'] as const;
const INTEREST_PRESETS = [
  'music',
  'travel',
  'food',
  'movies',
  'books',
  'sport',
  'tech',
  'nature',
] as const;

function initialLocale(): Locale {
  const saved = localStorage.getItem('loveverse.locale');
  if (saved === 'my' || saved === 'en') return saved;
  return 'my';
}

const hueOf = (seed: string) =>
  [...seed].reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) % 360, 320);

function Avatar({
  name,
  photoUrl,
  className = '',
}: {
  name: string | null;
  photoUrl: string | null;
  className?: string;
}) {
  const [broken, setBroken] = useState(false);
  const src = usePhotoSrc(api, photoUrl);
  useEffect(() => setBroken(false), [photoUrl]);
  const label = name?.trim() || '?';
  const hue = hueOf(label);
  if (src && !broken) {
    return (
      <img
        className={`avatar ${className}`}
        src={src}
        alt={label}
        onError={() => setBroken(true)}
      />
    );
  }
  return (
    <div
      className={`avatar avatar-placeholder ${className}`}
      style={{
        background: `linear-gradient(140deg, hsl(${hue} 85% 55%), hsl(${(hue + 70) % 360} 85% 45%))`,
      }}
      aria-label={label}
    >
      {[...label][0]?.toUpperCase()}
    </div>
  );
}

function StateCard({
  icon,
  title,
  body,
  actionLabel,
  onAction,
}: {
  icon: string;
  title: string;
  body?: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <section className="card state-card">
      <div className="state-icon">{icon}</div>
      <h2>{title}</h2>
      {body && <p className="muted">{body}</p>}
      {actionLabel && onAction && (
        <button className="primary" onClick={onAction}>
          {actionLabel}
        </button>
      )}
    </section>
  );
}

function LoadingCard({ locale }: { locale: Locale }) {
  return (
    <section className="card state-card" aria-busy="true">
      <div className="spinner" aria-label={t(locale, 'app.loading')} />
      <p className="muted">{t(locale, 'app.loading')}</p>
    </section>
  );
}

/** Report / block sheet shared by the Discover card and the chat header. */
function SafetyModal({
  locale,
  target,
  onClose,
  onBlocked,
  notify,
}: {
  locale: Locale;
  target: PublicUser;
  onClose: () => void;
  onBlocked: (userId: string) => void;
  notify: (msg: string) => void;
}) {
  const [mode, setMode] = useState<'menu' | 'report' | 'block'>('menu');
  const [reason, setReason] = useState<string>('spam');
  const [details, setDetails] = useState('');
  const [busy, setBusy] = useState(false);
  const tr = (key: string) => t(locale, key);

  const submitReport = async () => {
    setBusy(true);
    try {
      await api.report(target.id, reason, details);
      notify(tr('app.safety.reported'));
      onClose();
    } catch {
      notify(tr('app.common.actionFailed'));
      setBusy(false);
    }
  };

  const submitBlock = async () => {
    setBusy(true);
    try {
      await api.block(target.id);
      notify(tr('app.safety.blocked'));
      onBlocked(target.id);
      onClose();
    } catch {
      notify(tr('app.common.actionFailed'));
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal sheet"
        role="dialog"
        aria-modal="true"
        aria-label={tr('app.safety.title')}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sheet-head">
          <h2>{mode === 'report' ? tr('app.safety.reportTitle') : tr('app.safety.title')}</h2>
          <button className="icon-btn" aria-label={tr('app.common.close')} onClick={onClose}>
            ✕
          </button>
        </div>
        <div className="row center-row">
          <Avatar name={target.displayName} photoUrl={target.photoUrl} />
          <strong>{target.displayName ?? '—'}</strong>
        </div>

        {mode === 'menu' && (
          <div className="stack">
            <button className="ghost danger-outline" onClick={() => setMode('report')}>
              🚩 {tr('app.safety.report')}
            </button>
            <button className="ghost danger-outline" onClick={() => setMode('block')}>
              🚫 {tr('app.safety.block')}
            </button>
          </div>
        )}

        {mode === 'report' && (
          <div className="stack">
            <label className="field">
              {tr('app.safety.reason')}
              <select value={reason} onChange={(e) => setReason(e.target.value)}>
                {REPORT_REASONS.map((r) => (
                  <option key={r} value={r}>
                    {tr(`app.safety.reason.${r}`)}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              {tr('app.safety.details')}
              <textarea
                rows={3}
                value={details}
                placeholder={tr('app.safety.detailsPh')}
                onChange={(e) => setDetails(e.target.value)}
              />
            </label>
            <button className="primary" disabled={busy} onClick={() => void submitReport()}>
              {tr('app.safety.submitReport')}
            </button>
            <button className="ghost" disabled={busy} onClick={() => setMode('menu')}>
              {tr('app.common.back')}
            </button>
          </div>
        )}

        {mode === 'block' && (
          <div className="stack">
            <h3>{tr('app.safety.blockTitle')}</h3>
            <p className="muted">{tr('app.safety.blockBody')}</p>
            <button className="danger" disabled={busy} onClick={() => void submitBlock()}>
              {tr('app.safety.blockConfirm')}
            </button>
            <button className="ghost" disabled={busy} onClick={() => setMode('menu')}>
              {tr('app.common.cancel')}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function DiscoverCard({
  profile,
  locale,
  behind,
  drag,
  leaving,
  onSafety,
  onCompatibility,
  notify,
  onPointerDown,
  onPointerMove,
  onPointerUp,
}: {
  profile: DiscoverProfile;
  locale?: Locale;
  behind?: boolean;
  drag?: { x: number; y: number };
  leaving?: SwipeAction | null;
  onSafety?: () => void;
  onCompatibility?: () => void;
  notify?: (msg: string) => void;
  onPointerDown?: (e: React.PointerEvent) => void;
  onPointerMove?: (e: React.PointerEvent) => void;
  onPointerUp?: () => void;
}) {
  const [broken, setBroken] = useState(false);
  const photoSrc = usePhotoSrc(api, profile.photoUrl);
  useEffect(() => setBroken(false), [profile.photoUrl]);
  const name = profile.displayName?.trim() || '—';
  const hue = hueOf(profile.id || name);
  const place = [profile.city, profile.countryCode].filter(Boolean).join(', ');
  const transform = behind
    ? undefined
    : leaving === 'PASS'
      ? 'translateX(-120%) rotate(-14deg)'
      : leaving === 'LIKE'
        ? 'translateX(120%) rotate(14deg)'
        : leaving === 'SUPERLIKE'
          ? 'translateY(-120%) scale(1.04)'
          : drag
            ? `translate(${drag.x}px, ${drag.y}px) rotate(${drag.x / 18}deg)`
            : undefined;
  return (
    <article
      className={`swipe-card${behind ? ' behind' : ''}${leaving ? ' leaving' : ''}`}
      style={{ transform }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      {photoSrc && !broken ? (
        <img
          className="swipe-photo"
          src={photoSrc}
          alt={name}
          draggable={false}
          onError={() => setBroken(true)}
        />
      ) : (
        <div
          className="swipe-photo swipe-placeholder"
          style={{
            background: `linear-gradient(150deg, hsl(${hue} 85% 50%), hsl(${(hue + 80) % 360} 85% 38%))`,
          }}
        >
          <span className="placeholder-initial">{[...name][0]?.toUpperCase()}</span>
          <span className="placeholder-hearts">💘 ✨ 💜</span>
        </div>
      )}
      <div className="swipe-shade" />
      {onSafety && (
        <button
          className="icon-btn card-safety"
          aria-label="Safety"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onSafety();
          }}
        >
          ⋯
        </button>
      )}
      {!behind && locale && profile.compatibilityScore !== null && onCompatibility && (
        <CompatibilityBadge
          locale={locale}
          score={profile.compatibilityScore}
          className="compat-badge-discover"
          onClick={onCompatibility}
        />
      )}
      {drag && !behind && Math.abs(drag.x) > 24 && (
        <span className={`swipe-stamp ${drag.x > 0 ? 'stamp-like' : 'stamp-pass'}`}>
          {drag.x > 0 ? 'LIKE' : 'PASS'}
        </span>
      )}
      <div className="swipe-info">
        <h2>
          {name}
          {profile.age ? <span className="age">, {profile.age}</span> : null}
        </h2>
        {place && <p className="place">📍 {place}</p>}
        {profile.interests.length > 0 && (
          <div className="chips">
            {profile.interests.slice(0, 6).map((interest) => (
              <span key={interest} className="chip">
                {interest}
              </span>
            ))}
          </div>
        )}
        {profile.bio && <p className="bio">{profile.bio}</p>}
        {!behind && locale && (profile.hasVoiceIntro || profile.voiceIntro) && (
          <VoicePlayer
            api={api}
            locale={locale}
            userId={profile.id}
            voiceIntro={profile.voiceIntro}
            reportable
            notify={notify}
          />
        )}
      </div>
    </article>
  );
}

function DiscoverView({
  locale,
  notify,
  goProfile,
  goInvite,
  goQuiz,
  openChat,
}: {
  locale: Locale;
  notify: (msg: string) => void;
  goProfile: () => void;
  goInvite: () => void;
  goQuiz: () => void;
  openChat: (conversationId: string, other: PublicUser) => void;
}) {
  const tr = useCallback((key: string) => t(locale, key), [locale]);
  const [profiles, setProfiles] = useState<DiscoverProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [leaving, setLeaving] = useState<SwipeAction | null>(null);
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const [safetyTarget, setSafetyTarget] = useState<PublicUser | null>(null);
  const [compatTarget, setCompatTarget] = useState<DiscoverProfile | null>(null);
  const [match, setMatch] = useState<{ profile: DiscoverProfile; result: SwipeResult } | null>(
    null,
  );
  const dragStart = useRef<{ x: number; y: number } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(false);
    try {
      setProfiles(await api.discover());
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const top = profiles[0];

  const swipe = async (action: SwipeAction) => {
    if (!top || busy) return;
    const current = top;
    setBusy(true);
    setDrag(null);
    try {
      const result = await api.swipe(current.id, action);
      setLeaving(action);
      window.setTimeout(() => {
        setProfiles((prev) => prev.filter((p) => p.id !== current.id));
        setLeaving(null);
        setBusy(false);
        if (result.matched) setMatch({ profile: current, result });
      }, 260);
    } catch {
      setBusy(false);
      notify(tr('app.common.actionFailed'));
    }
  };

  const onPointerDown = (e: React.PointerEvent) => {
    dragStart.current = { x: e.clientX, y: e.clientY };
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!dragStart.current || busy) return;
    setDrag({ x: e.clientX - dragStart.current.x, y: e.clientY - dragStart.current.y });
  };
  const onPointerUp = () => {
    if (!dragStart.current) return;
    const d = drag;
    dragStart.current = null;
    if (!d) return;
    if (d.y < -90 && Math.abs(d.y) > Math.abs(d.x)) void swipe('SUPERLIKE');
    else if (d.x > 90) void swipe('LIKE');
    else if (d.x < -90) void swipe('PASS');
    else setDrag(null);
  };

  return (
    <section className="view">
      <AnnouncementBanner api={api} locale={locale} />
      <StoriesRow api={api} locale={locale} notify={notify} goProfile={goProfile} />
      <ProfileCompletionBanner api={api} locale={locale} onEdit={goProfile} />
      <QuizCtaBanner api={api} locale={locale} goQuiz={goQuiz} />
      <div className="view-head">
        <div>
          <h2>{tr('app.discover.title')}</h2>
          <p className="muted small">{tr('app.discover.subtitle')}</p>
        </div>
        <button
          className="icon-btn"
          aria-label={tr('app.common.refresh')}
          onClick={() => void load()}
        >
          ↻
        </button>
      </div>

      {loading ? (
        <div className="card-stack">
          <div className="swipe-card skeleton" aria-busy="true">
            <div className="spinner" aria-label={tr('app.loading')} />
          </div>
        </div>
      ) : error ? (
        <StateCard
          icon="⚠️"
          title={tr('app.common.loadFailed')}
          actionLabel={tr('app.retry')}
          onAction={() => void load()}
        />
      ) : !top ? (
        <section className="card stack empty-discover">
          <div className="empty-discover-head">
            <div className="state-icon">🌙</div>
            <h2>{tr('app.discover.emptyTitle')}</h2>
            <p className="muted">{tr('app.discover.emptyBody')}</p>
          </div>
          <div className="guidance-row">
            <span className="guidance-icon" aria-hidden="true">
              🎁
            </span>
            <div className="grow left">
              <strong className="block">{tr('app.discover.inviteFriends')}</strong>
              <p className="muted small">{tr('app.discover.inviteFriendsBody')}</p>
              <button className="primary guidance-cta" onClick={goInvite}>
                {tr('app.discover.inviteFriends')}
              </button>
            </div>
          </div>
          <div className="guidance-row">
            <span className="guidance-icon" aria-hidden="true">
              ✨
            </span>
            <div className="grow left">
              <strong className="block">{tr('app.discover.completeProfile')}</strong>
              <p className="muted small">{tr('app.discover.completeProfileBody')}</p>
              <button className="ghost guidance-cta" onClick={goProfile}>
                {tr('app.discover.completeProfile')}
              </button>
            </div>
          </div>
          <div className="guidance-row">
            <span className="guidance-icon" aria-hidden="true">
              🔭
            </span>
            <div className="grow left">
              <strong className="block">{tr('app.discover.broadenTitle')}</strong>
              <p className="muted small">{tr('app.discover.broadenBody')}</p>
              <button className="ghost guidance-cta" onClick={() => void load()}>
                ↻ {tr('app.common.refresh')}
              </button>
            </div>
          </div>
        </section>
      ) : (
        <>
          <div className="card-stack">
            {profiles[1] && <DiscoverCard key={profiles[1].id} profile={profiles[1]} behind />}
            <DiscoverCard
              key={top.id}
              profile={top}
              locale={locale}
              notify={notify}
              onCompatibility={() => setCompatTarget(top)}
              drag={drag ?? undefined}
              leaving={leaving}
              onSafety={() =>
                setSafetyTarget({
                  id: top.id,
                  displayName: top.displayName,
                  photoUrl: top.photoUrl,
                })
              }
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
            />
          </div>
          <div className="swipe-actions">
            <div className="swipe-action">
              <button
                className="round-btn pass"
                disabled={busy}
                aria-label={tr('app.discover.pass')}
                onClick={() => void swipe('PASS')}
              >
                ✕
              </button>
              <span>{tr('app.discover.pass')}</span>
            </div>
            <div className="swipe-action">
              <button
                className="round-btn super"
                disabled={busy}
                aria-label={tr('app.discover.super')}
                onClick={() => void swipe('SUPERLIKE')}
              >
                ★
              </button>
              <span>{tr('app.discover.super')}</span>
            </div>
            <div className="swipe-action">
              <button
                className="round-btn like"
                disabled={busy}
                aria-label={tr('app.discover.like')}
                onClick={() => void swipe('LIKE')}
              >
                ♥
              </button>
              <span>{tr('app.discover.like')}</span>
            </div>
          </div>
        </>
      )}

      {compatTarget && (
        <CompatibilitySheet
          api={api}
          locale={locale}
          userId={compatTarget.id}
          name={compatTarget.displayName}
          onClose={() => setCompatTarget(null)}
          goQuiz={goQuiz}
        />
      )}

      {safetyTarget && (
        <SafetyModal
          key={safetyTarget.id}
          locale={locale}
          target={safetyTarget}
          onClose={() => setSafetyTarget(null)}
          onBlocked={(id) => setProfiles((prev) => prev.filter((p) => p.id !== id))}
          notify={notify}
        />
      )}

      {match && (
        <div className="modal-backdrop">
          <div className="modal match-modal" role="dialog" aria-modal="true">
            <div className="match-hearts">💘 ✨ 💜 ✨ 💘</div>
            <h2 className="match-title">{tr('app.discover.matchTitle')}</h2>
            <Avatar
              name={match.profile.displayName}
              photoUrl={match.profile.photoUrl}
              className="avatar-xl"
            />
            <p>
              <strong>{match.profile.displayName ?? '—'}</strong>
            </p>
            <p className="muted">{tr('app.discover.matchBody')}</p>
            {match.result.conversationId && (
              <button
                className="primary wide"
                onClick={() => {
                  const conversationId = match.result.conversationId!;
                  setMatch(null);
                  openChat(conversationId, {
                    id: match.profile.id,
                    displayName: match.profile.displayName,
                    photoUrl: match.profile.photoUrl,
                  });
                }}
              >
                💬 {tr('app.discover.sendMessage')}
              </button>
            )}
            <button className="ghost wide" onClick={() => setMatch(null)}>
              {tr('app.discover.keepSwiping')}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

function formatDate(locale: Locale, iso: string | null, withTime = false): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(locale === 'my' ? 'my-MM' : 'en-GB', {
    day: 'numeric',
    month: 'short',
    ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}),
  }).format(date);
}

function formatTime(locale: Locale, iso: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(locale === 'my' ? 'my-MM' : 'en-GB', {
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

function MatchesView({
  locale,
  notify,
  goDiscover,
  openChat,
}: {
  locale: Locale;
  notify: (msg: string) => void;
  goDiscover: () => void;
  openChat: (conversationId: string, other: PublicUser) => void;
}) {
  const tr = useCallback((key: string) => t(locale, key), [locale]);
  const [matches, setMatches] = useState<Match[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(false);
    try {
      setMatches(await api.matches());
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section className="view">
      <div className="view-head">
        <div>
          <h2>{tr('app.matches.title')}</h2>
          <p className="muted small">{tr('app.matches.subtitle')}</p>
        </div>
        <button
          className="icon-btn"
          aria-label={tr('app.common.refresh')}
          onClick={() => void load()}
        >
          ↻
        </button>
      </div>
      {loading ? (
        <LoadingCard locale={locale} />
      ) : error ? (
        <StateCard
          icon="⚠️"
          title={tr('app.common.loadFailed')}
          actionLabel={tr('app.retry')}
          onAction={() => void load()}
        />
      ) : matches.length === 0 ? (
        <StateCard
          icon="💜"
          title={tr('app.matches.emptyTitle')}
          body={tr('app.matches.emptyBody')}
          actionLabel={tr('app.matches.goDiscover')}
          onAction={goDiscover}
        />
      ) : (
        <div className="match-grid">
          {matches.map((match) => (
            <button
              key={match.id || match.user.id}
              className="match-card"
              onClick={() =>
                match.conversationId
                  ? openChat(match.conversationId, match.user)
                  : notify(tr('app.common.actionFailed'))
              }
            >
              <Avatar
                name={match.user.displayName}
                photoUrl={match.user.photoUrl}
                className="avatar-lg"
              />
              <strong>{match.user.displayName ?? '—'}</strong>
              {match.createdAt && (
                <span className="muted small">
                  {tr('app.matches.matchedOn')} {formatDate(locale, match.createdAt)}
                </span>
              )}
              <span className="match-cta">💬 {tr('app.matches.message')}</span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

function ChatListView({
  locale,
  goDiscover,
  openChat,
}: {
  locale: Locale;
  goDiscover: () => void;
  openChat: (conversationId: string, other: PublicUser) => void;
}) {
  const tr = useCallback((key: string) => t(locale, key), [locale]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(false);
    try {
      setConversations(await api.conversations());
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section className="view">
      <div className="view-head">
        <div>
          <h2>{tr('app.chat.title')}</h2>
          <p className="muted small">{tr('app.chat.subtitle')}</p>
        </div>
        <button
          className="icon-btn"
          aria-label={tr('app.common.refresh')}
          onClick={() => void load()}
        >
          ↻
        </button>
      </div>
      {loading ? (
        <LoadingCard locale={locale} />
      ) : error ? (
        <StateCard
          icon="⚠️"
          title={tr('app.common.loadFailed')}
          actionLabel={tr('app.retry')}
          onAction={() => void load()}
        />
      ) : conversations.length === 0 ? (
        <StateCard
          icon="💬"
          title={tr('app.chat.emptyTitle')}
          body={tr('app.chat.emptyBody')}
          actionLabel={tr('app.matches.goDiscover')}
          onAction={goDiscover}
        />
      ) : (
        <div className="stack">
          {conversations.map((conv) => (
            <button
              key={conv.id}
              className="chat-row"
              onClick={() => openChat(conv.id, conv.otherUser)}
            >
              <Avatar name={conv.otherUser.displayName} photoUrl={conv.otherUser.photoUrl} />
              <span className="chat-row-main">
                <strong>{conv.otherUser.displayName ?? '—'}</strong>
                <span className="muted small ellipsis">
                  {conv.lastMessage ?? tr('app.chat.sayHello')}
                </span>
              </span>
              <span className="muted small">{formatDate(locale, conv.updatedAt, true)}</span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

function ChatScreen({
  locale,
  conversationId,
  other,
  meId,
  notify,
  onBack,
}: {
  locale: Locale;
  conversationId: string;
  other: PublicUser;
  meId: string;
  notify: (msg: string) => void;
  onBack: () => void;
}) {
  const tr = useCallback((key: string) => t(locale, key), [locale]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [safety, setSafety] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  const load = useCallback(
    async (silent = false) => {
      if (!silent) {
        setLoading(true);
        setError(false);
      }
      try {
        const fresh = await api.messages(conversationId);
        setMessages((prev) => {
          const pending = prev.filter((m) => m.id.startsWith('tmp-'));
          const ids = new Set(fresh.map((m) => m.id));
          return [...fresh, ...pending.filter((m) => !ids.has(m.id))];
        });
        setError(false);
      } catch {
        if (!silent) setError(true);
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [conversationId],
  );

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(true), 3000);
    return () => window.clearInterval(timer);
  }, [load]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, loading]);

  const send = async () => {
    const body = draft.trim();
    if (!body || sending) return;
    const temp: Message = {
      id: `tmp-${Date.now()}`,
      senderId: meId,
      body,
      createdAt: new Date().toISOString(),
    };
    setSending(true);
    setDraft('');
    setMessages((prev) => [...prev, temp]);
    try {
      const saved = await api.sendMessage(conversationId, body);
      if (saved) {
        setMessages((prev) => prev.map((m) => (m.id === temp.id ? saved : m)));
      } else {
        await load(true);
        setMessages((prev) => prev.filter((m) => m.id !== temp.id));
      }
    } catch {
      setMessages((prev) => prev.filter((m) => m.id !== temp.id));
      setDraft(body);
      notify(tr('app.chat.sendFailed'));
    } finally {
      setSending(false);
    }
  };

  return (
    <section className="chat-screen">
      <div className="chat-head">
        <button className="icon-btn" aria-label={tr('app.common.back')} onClick={onBack}>
          ←
        </button>
        <Avatar name={other.displayName} photoUrl={other.photoUrl} />
        <strong className="chat-head-name">{other.displayName ?? '—'}</strong>
        <button
          className="icon-btn"
          aria-label={tr('app.common.more')}
          onClick={() => setSafety(true)}
        >
          ⋯
        </button>
      </div>

      <div className="chat-messages" ref={scrollRef}>
        {loading ? (
          <LoadingCard locale={locale} />
        ) : error ? (
          <StateCard
            icon="⚠️"
            title={tr('app.common.loadFailed')}
            actionLabel={tr('app.retry')}
            onAction={() => void load()}
          />
        ) : messages.length === 0 ? (
          <StateCard icon="👋" title={tr('app.chat.noMessages')} />
        ) : (
          messages.map((message) => {
            const mine = message.senderId === meId;
            return (
              <div key={message.id} className={`bubble-row${mine ? ' mine' : ''}`}>
                <div className={`bubble${mine ? ' mine' : ''}`}>
                  <span>{message.body}</span>
                  <span className="bubble-time">{formatTime(locale, message.createdAt)}</span>
                </div>
              </div>
            );
          })
        )}
      </div>

      <form
        className="chat-composer"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <input
          value={draft}
          placeholder={tr('app.chat.placeholder')}
          maxLength={2000}
          onChange={(e) => setDraft(e.target.value)}
        />
        <button
          className="primary send-btn"
          type="submit"
          disabled={!draft.trim() || sending}
          aria-label={tr('app.chat.send')}
        >
          ➤
        </button>
      </form>

      {safety && (
        <SafetyModal
          locale={locale}
          target={other}
          onClose={() => setSafety(false)}
          onBlocked={() => onBack()}
          notify={notify}
        />
      )}
    </section>
  );
}

interface ProfileForm {
  displayName: string;
  bio: string;
  gender: string;
  lookingFor: string;
  interests: string;
  city: string;
  countryCode: string;
}

const EMPTY_FORM: ProfileForm = {
  displayName: '',
  bio: '',
  gender: '',
  lookingFor: '',
  interests: '',
  city: '',
  countryCode: 'MM',
};

const formFromProfile = (p: Profile): ProfileForm => ({
  displayName: p.displayName ?? '',
  bio: p.bio ?? '',
  gender: p.gender ?? '',
  lookingFor: p.lookingFor ?? '',
  interests: p.interests.join(', '),
  city: p.city ?? '',
  countryCode: p.countryCode ?? 'MM',
});

function ProfileView({
  locale,
  user,
  switchLocale,
  notify,
  openPremium,
  openFeedback,
  openAdmin,
  signOut,
  onAccountDeleted,
}: {
  locale: Locale;
  user: SessionUser | null;
  switchLocale: (next: Locale) => void;
  notify: (msg: string) => void;
  openPremium: () => void;
  openFeedback: () => void;
  openAdmin: () => void;
  signOut: () => void;
  onAccountDeleted: () => void;
}) {
  const tr = useCallback((key: string) => t(locale, key), [locale]);
  const [form, setForm] = useState<ProfileForm>(EMPTY_FORM);
  const [serverCompletion, setServerCompletion] = useState<number | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [saving, setSaving] = useState(false);
  // Server-side photo (relative /profile/photos/<key> or external URL).
  // Kept out of the form: only upload/remove endpoints change it, and the
  // raw value is never shown as text.
  const [currentPhoto, setCurrentPhoto] = useState<string | null>(null);
  const [pendingPhoto, setPendingPhoto] = useState<{ file: File; previewUrl: string } | null>(null);
  const [photoBusy, setPhotoBusy] = useState<'upload' | 'remove' | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const previewUrlRef = useRef<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteText, setDeleteText] = useState('');
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(false);
    try {
      const profile = await api.getProfile();
      setForm(formFromProfile(profile));
      setCurrentPhoto(profile.photoUrl);
      setServerCompletion(profile.completion);
      setIsNew(!profile.displayName);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        // No profile yet — first-time setup form.
        setForm(EMPTY_FORM);
        setCurrentPhoto(null);
        setIsNew(true);
      } else {
        setError(true);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const interestList = form.interests
    .split(/[,၊]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const completion = profileCompletionPercent({
    displayName: form.displayName,
    bio: form.bio,
    gender: form.gender,
    lookingFor: form.lookingFor,
    interests: interestList,
    city: form.city,
    countryCode: form.countryCode,
    photoUrl: currentPhoto,
    completion: serverCompletion,
  });

  const set = (key: keyof ProfileForm) => (e: { target: { value: string } }) => {
    setForm((prev) => ({ ...prev, [key]: e.target.value }));
    setServerCompletion(null);
  };

  const togglePreset = (preset: string) => {
    const canonical = preset[0].toUpperCase() + preset.slice(1);
    const has = interestList.some((i) => i.toLowerCase() === preset);
    const next = has
      ? interestList.filter((i) => i.toLowerCase() !== preset)
      : [...interestList, canonical];
    setForm((prev) => ({ ...prev, interests: next.join(', ') }));
    setServerCompletion(null);
  };

  const save = async () => {
    setSaving(true);
    const patch = {
      displayName: form.displayName.trim() || null,
      bio: form.bio.trim() || null,
      gender: form.gender || null,
      lookingFor: form.lookingFor && form.lookingFor !== 'EVERYONE' ? form.lookingFor : null,
      interests: interestList,
      city: form.city.trim() || null,
      countryCode: form.countryCode.trim().toUpperCase().slice(0, 2) || null,
      // No photoUrl/photos: the server photo is preserved as-is.
    };
    try {
      const saved = await api.updateProfile(patch);
      // Trust the server, but keep submitted values if it echoes an empty shape.
      setForm(
        formFromProfile({
          ...saved,
          ...Object.fromEntries(
            Object.entries(patch).filter(([k]) => saved[k as keyof Profile] == null),
          ),
        } as Profile),
      );
      if (saved.photoUrl) setCurrentPhoto(saved.photoUrl);
      setServerCompletion(saved.completion);
      setIsNew(false);
      notify(tr('app.profile.saved'));
    } catch {
      notify(tr('app.common.actionFailed'));
    } finally {
      setSaving(false);
    }
  };

  const clearPendingPhoto = useCallback(() => {
    if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
    previewUrlRef.current = null;
    setPendingPhoto(null);
  }, []);

  // Revoke the preview object URL if the view unmounts mid-preview.
  useEffect(
    () => () => {
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
    },
    [],
  );

  const pickPhoto = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // Reset so picking the same file again still fires onChange.
    e.target.value = '';
    if (!file) return;
    const invalid = validateProfilePhotoFile(file);
    if (invalid) {
      setPhotoError(
        tr(
          invalid === 'tooLarge' ? 'app.profile.photoErrorTooLarge' : 'app.profile.photoErrorType',
        ),
      );
      return;
    }
    setPhotoError(null);
    if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current);
    const previewUrl = URL.createObjectURL(file);
    previewUrlRef.current = previewUrl;
    setPendingPhoto({ file, previewUrl });
  };

  const uploadPhoto = async () => {
    if (!pendingPhoto || photoBusy) return;
    setPhotoBusy('upload');
    setPhotoError(null);
    try {
      const profile = await api.uploadProfilePhoto(pendingPhoto.file);
      setCurrentPhoto(profile.photoUrl);
      setServerCompletion(profile.completion);
      clearPendingPhoto();
      notify(tr('app.profile.photoUploaded'));
    } catch {
      setPhotoError(tr('app.profile.photoErrorFailed'));
    } finally {
      setPhotoBusy(null);
    }
  };

  const removePhoto = async () => {
    if (!currentPhoto || photoBusy) return;
    setPhotoBusy('remove');
    setPhotoError(null);
    try {
      const profile = await api.deleteProfilePhoto();
      setCurrentPhoto(profile.photoUrl);
      setServerCompletion(profile.completion);
      notify(tr('app.profile.photoRemoved'));
    } catch {
      setPhotoError(tr('app.profile.photoRemoveFailed'));
    } finally {
      setPhotoBusy(null);
    }
  };

  const deleteAccount = async () => {
    if (deleting || deleteText.trim() !== 'DELETE') return;
    setDeleting(true);
    try {
      await api.deleteMyAccount();
      setDeleteOpen(false);
      onAccountDeleted();
    } catch {
      notify(tr('app.common.actionFailed'));
      setDeleting(false);
    }
  };

  const genderOptions = ['FEMALE', 'MALE', 'OTHER'];
  const lookingOptions = ['FEMALE', 'MALE', 'OTHER', 'EVERYONE'];
  const optionLabel = (value: string) =>
    tr(
      value === 'FEMALE'
        ? 'app.gender.female'
        : value === 'MALE'
          ? 'app.gender.male'
          : value === 'NON_BINARY'
            ? 'app.gender.nonBinary'
            : value === 'EVERYONE'
              ? 'app.gender.everyone'
              : 'app.gender.other',
    );
  const withCurrent = (options: string[], current: string) =>
    current && !options.includes(current) ? [...options, current] : options;

  if (loading) return <LoadingCard locale={locale} />;
  if (error) {
    return (
      <StateCard
        icon="⚠️"
        title={tr('app.common.loadFailed')}
        actionLabel={tr('app.retry')}
        onAction={() => void load()}
      />
    );
  }

  return (
    <section className="view">
      <div className="view-head">
        <div>
          <h2>{isNew ? tr('app.profile.setupTitle') : tr('app.profile.title')}</h2>
          <p className="muted small">
            {isNew ? tr('app.profile.setupBody') : tr('app.profile.subtitle')}
          </p>
        </div>
      </div>

      <div className="card profile-hero">
        <Avatar
          name={form.displayName || null}
          photoUrl={pendingPhoto?.previewUrl ?? currentPhoto}
          className="avatar-xl"
        />
        <div className="completion">
          <div className="completion-head">
            <span>{tr('app.profile.completion')}</span>
            <strong>{completion}%</strong>
          </div>
          <div
            className="completion-bar"
            role="progressbar"
            aria-valuenow={completion}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div className="completion-fill" style={{ width: `${completion}%` }} />
          </div>
        </div>
      </div>

      <form
        className="card stack"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label className="field">
          {tr('app.profile.displayName')}
          <input
            value={form.displayName}
            placeholder={tr('app.profile.displayNamePh')}
            maxLength={60}
            onChange={set('displayName')}
          />
        </label>
        <label className="field">
          {tr('app.profile.bio')}
          <textarea
            rows={3}
            value={form.bio}
            placeholder={tr('app.profile.bioPh')}
            maxLength={500}
            onChange={set('bio')}
          />
        </label>
        <div className="row">
          <label className="field grow">
            {tr('app.profile.gender')}
            <select value={form.gender} onChange={set('gender')}>
              <option value="">{tr('app.profile.select')}</option>
              {withCurrent(genderOptions, form.gender).map((v) => (
                <option key={v} value={v}>
                  {optionLabel(v)}
                </option>
              ))}
            </select>
          </label>
          <label className="field grow">
            {tr('app.profile.lookingFor')}
            <select value={form.lookingFor} onChange={set('lookingFor')}>
              <option value="">{tr('app.profile.select')}</option>
              {withCurrent(lookingOptions, form.lookingFor).map((v) => (
                <option key={v} value={v}>
                  {optionLabel(v)}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="field">
          {tr('app.profile.interests')}
          <input
            value={form.interests}
            placeholder={tr('app.profile.interestsPh')}
            onChange={set('interests')}
          />
        </label>
        <div className="chips">
          {INTEREST_PRESETS.map((preset) => {
            const active = interestList.some((i) => i.toLowerCase() === preset);
            return (
              <button
                key={preset}
                type="button"
                className={`chip chip-btn${active ? ' active' : ''}`}
                onClick={() => togglePreset(preset)}
              >
                {tr(`app.interest.${preset}`)}
              </button>
            );
          })}
        </div>
        <div className="row">
          <label className="field grow">
            {tr('app.profile.city')}
            <input
              value={form.city}
              placeholder={tr('app.profile.cityPh')}
              maxLength={60}
              onChange={set('city')}
            />
          </label>
          <label className="field country">
            {tr('app.profile.country')}
            <input value={form.countryCode} maxLength={2} onChange={set('countryCode')} />
          </label>
        </div>
        <div className="field">
          <span>{tr('app.profile.photo')}</span>
          <p className="muted small">
            {pendingPhoto
              ? tr('app.profile.photoPreview')
              : currentPhoto
                ? tr('app.profile.photoHint')
                : `${tr('app.profile.photoNone')} ${tr('app.profile.photoHint')}`}
          </p>
          {photoError && (
            <p className="photo-error" role="alert">
              {photoError}
            </p>
          )}
          <input
            ref={photoInputRef}
            type="file"
            accept={PROFILE_PHOTO_ACCEPT}
            hidden
            aria-label={tr('app.profile.photoUpload')}
            onChange={pickPhoto}
          />
          <div className="photo-actions">
            {pendingPhoto ? (
              <>
                <button
                  type="button"
                  className="primary grow"
                  disabled={photoBusy !== null}
                  onClick={() => void uploadPhoto()}
                >
                  📸{' '}
                  {photoBusy === 'upload'
                    ? tr('app.profile.photoUploading')
                    : tr('app.profile.photoUpload')}
                </button>
                <button
                  type="button"
                  className="ghost"
                  disabled={photoBusy !== null}
                  onClick={() => photoInputRef.current?.click()}
                >
                  {tr('app.profile.photoChange')}
                </button>
                <button
                  type="button"
                  className="ghost"
                  disabled={photoBusy !== null}
                  onClick={clearPendingPhoto}
                >
                  {tr('app.common.cancel')}
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="ghost grow"
                  disabled={photoBusy !== null}
                  onClick={() => photoInputRef.current?.click()}
                >
                  📸 {currentPhoto ? tr('app.profile.photoChange') : tr('app.profile.photoUpload')}
                </button>
                {currentPhoto && (
                  <button
                    type="button"
                    className="ghost danger-outline"
                    disabled={photoBusy !== null}
                    onClick={() => void removePhoto()}
                  >
                    {photoBusy === 'remove'
                      ? tr('app.profile.photoRemoving')
                      : tr('app.profile.photoRemove')}
                  </button>
                )}
              </>
            )}
          </div>
        </div>
        <button className="primary wide" type="submit" disabled={saving}>
          {saving ? tr('app.profile.saving') : tr('app.profile.save')}
        </button>
      </form>

      <VoiceIntroSection api={api} locale={locale} userId={user?.id} notify={notify} />

      <button className="card premium-banner" onClick={openPremium}>
        <span className="premium-banner-icon">👑</span>
        <span className="grow left">
          <strong>{tr('app.premium.title')}</strong>
          <span className="muted small block">{tr('app.premium.subtitle')}</span>
        </span>
        <span aria-hidden="true">›</span>
      </button>

      <button className="card menu-banner" onClick={openFeedback}>
        <span className="premium-banner-icon">💬</span>
        <span className="grow left">
          <strong>{tr('app.feedback.title')}</strong>
          <span className="muted small block">{tr('app.feedback.subtitle')}</span>
        </span>
        <span aria-hidden="true">›</span>
      </button>

      {(user?.role === 'ADMIN' || user?.role === 'SUPER_ADMIN') && (
        <button className="card menu-banner" onClick={openAdmin}>
          <span className="premium-banner-icon">📊</span>
          <span className="grow left">
            <strong>{tr('app.admin.title')}</strong>
            <span className="muted small block">{tr('app.admin.subtitle')}</span>
          </span>
          <span aria-hidden="true">›</span>
        </button>
      )}

      <section className="card stack">
        <h3>{tr('app.nav.settings')}</h3>
        <p className="muted small">
          {tr('app.profile.role')}: <strong>{user?.role ?? 'USER'}</strong>
        </p>
        <p>{tr('app.settings.language')}</p>
        <div className="row">
          <button
            className={locale === 'my' ? 'primary grow' : 'ghost grow'}
            onClick={() => switchLocale('my')}
          >
            မြန်မာ
          </button>
          <button
            className={locale === 'en' ? 'primary grow' : 'ghost grow'}
            onClick={() => switchLocale('en')}
          >
            English
          </button>
        </div>
        <button className="ghost" onClick={signOut}>
          {tr('app.profile.signOut')}
        </button>
      </section>

      <section className="card stack danger-zone">
        <h3>⚠️ {tr('app.profile.dangerTitle')}</h3>
        <p className="muted small">{tr('app.profile.dangerBody')}</p>
        <button
          className="ghost danger-outline"
          onClick={() => {
            setDeleteText('');
            setDeleteOpen(true);
          }}
        >
          {tr('app.profile.deleteAccount')}
        </button>
      </section>

      {deleteOpen && (
        <div className="modal-backdrop">
          <div
            className="modal delete-modal"
            role="alertdialog"
            aria-modal="true"
            aria-label={tr('app.profile.deleteTitle')}
          >
            <div className="sheet-head">
              <h3>⚠️ {tr('app.profile.deleteTitle')}</h3>
              <button
                className="icon-btn"
                aria-label={tr('app.common.close')}
                disabled={deleting}
                onClick={() => setDeleteOpen(false)}
              >
                ✕
              </button>
            </div>
            <p className="muted">{tr('app.profile.deleteBody')}</p>
            <label className="field">
              {tr('app.profile.deleteTypeHint')}
              <input
                value={deleteText}
                autoComplete="off"
                autoCapitalize="characters"
                placeholder="DELETE"
                onChange={(e) => setDeleteText(e.target.value)}
              />
            </label>
            <button
              className="danger wide"
              disabled={deleting || deleteText.trim() !== 'DELETE'}
              onClick={() => void deleteAccount()}
            >
              {deleting ? tr('app.profile.deleting') : tr('app.profile.deleteConfirm')}
            </button>
            <button className="ghost wide" disabled={deleting} onClick={() => setDeleteOpen(false)}>
              {tr('app.common.cancel')}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

function PremiumView({ locale, onBack }: { locale: Locale; onBack: () => void }) {
  const tr = (key: string) => t(locale, key);
  const tiers = [
    {
      key: 'free',
      icon: '💜',
      price: '0',
      features: ['free1', 'free2', 'free3'],
      current: true,
      popular: false,
    },
    {
      key: 'premium',
      icon: '👑',
      price: '10,000',
      features: ['prem1', 'prem2', 'prem3', 'prem4'],
      current: false,
      popular: true,
    },
    {
      key: 'vip',
      icon: '💎',
      price: '20,000',
      features: ['vip1', 'vip2', 'vip3', 'vip4'],
      current: false,
      popular: false,
    },
  ];
  return (
    <section className="view">
      <div className="view-head">
        <button className="icon-btn" aria-label={tr('app.common.back')} onClick={onBack}>
          ←
        </button>
        <div>
          <h2>{tr('app.premium.title')}</h2>
          <p className="muted small">{tr('app.premium.subtitle')}</p>
        </div>
      </div>
      <div className="beta-note">🎉 {tr('app.premium.betaNote')}</div>
      {tiers.map((tier) => (
        <article key={tier.key} className={`card tier${tier.popular ? ' popular' : ''}`}>
          {tier.popular && <span className="tier-badge">{tr('app.premium.popular')}</span>}
          <div className="tier-head">
            <span className="tier-icon">{tier.icon}</span>
            <h3>{tr(`app.premium.${tier.key}`)}</h3>
            <span className="tier-price">
              <strong>{tier.price}</strong>
              <span className="muted small"> {tr('app.premium.perMonth')}</span>
            </span>
          </div>
          <ul className="tier-features">
            {tier.features.map((f) => (
              <li key={f}>✓ {tr(`app.premium.${f}`)}</li>
            ))}
          </ul>
          <button className={tier.popular ? 'primary wide' : 'ghost wide'} disabled>
            {tier.current ? tr('app.premium.current') : tr('app.premium.freeDuringBeta')}
          </button>
        </article>
      ))}
    </section>
  );
}

export default function App() {
  const [locale, setLocale] = useState<Locale>(initialLocale);
  const [phase, setPhase] = useState<Phase>('loading');
  const [view, setView] = useState<View>('discover');
  const [user, setUser] = useState<SessionUser | null>(null);
  const [errorKey, setErrorKey] = useState('app.error.generic');
  const [dob, setDob] = useState('');
  const [initData, setInitData] = useState('');
  const [referralCode, setReferralCode] = useState<string | undefined>(undefined);
  const [toast, setToast] = useState<string | null>(null);
  const [maintenance, setMaintenance] = useState<{ messageMy: string; messageEn: string } | null>(
    null,
  );
  const [chatTarget, setChatTarget] = useState<{ id: string; other: PublicUser } | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3500);
  }, []);

  const signIn = useCallback(async (data: string, dateOfBirth?: string, referral?: string) => {
    setPhase('loading');
    try {
      const me = await api.telegramLogin(data, dateOfBirth, referral);
      setUser(me);
      setPhase(me.onboardingCompleted === false ? 'onboarding' : 'ready');
    } catch (err) {
      if (isMaintenanceError(err)) {
        // Backend maintenance mode: non-admins get only the notice.
        // Prefer the texts from the error body; fall back to the
        // public status endpoint, then the i18n default body.
        const fromError = maintenanceMessagesFromError(err);
        if (fromError) {
          setMaintenance(fromError);
        } else {
          const status = await api.maintenanceStatus().catch(() => null);
          setMaintenance(
            status
              ? { messageMy: status.messageMy, messageEn: status.messageEn }
              : { messageMy: '', messageEn: '' },
          );
        }
        setPhase('maintenance');
        return;
      }
      if (err instanceof ApiError && err.status === 400 && /dateOfBirth|18/.test(err.message)) {
        setPhase('dob');
        return;
      }
      // Beta gating (cap reached / invite-only) gets a friendly explanation
      // instead of a generic failure — this is a new registration being
      // turned away, not an app error.
      const betaKind = betaRegistrationErrorKind(err);
      setErrorKey(
        betaKind === 'registrationClosed'
          ? 'app.error.registrationClosed'
          : betaKind === 'disposableEmail'
            ? 'app.error.disposableEmail'
            : betaKind === 'betaFull'
              ? 'app.error.betaFull'
              : betaKind === 'inviteOnly'
                ? 'app.error.inviteOnly'
                : err instanceof ApiError && err.status === 0
                  ? 'app.error.network'
                  : err instanceof ApiError && err.status === 401
                    ? 'app.error.sessionExpired'
                    : 'app.error.generic',
      );
      setPhase('error');
    }
  }, []);

  useEffect(() => {
    const { webApp, initData: data } = initTelegram();
    const tgLocale = telegramLanguage(webApp);
    if (tgLocale && !localStorage.getItem('loveverse.locale')) setLocale(tgLocale);
    setInitData(data);
    const referral = referralCodeFromStartParam(telegramStartParam(webApp)) ?? undefined;
    setReferralCode(referral);
    if (!data) {
      setPhase('no-telegram');
      return;
    }
    void signIn(data, undefined, referral);
  }, [signIn]);

  // If maintenance is switched ON while the app is open, non-admins
  // move to the notice screen (backend already blocks their APIs).
  useEffect(() => {
    if (phase !== 'ready' && phase !== 'onboarding') return;
    if (user?.role === 'ADMIN' || user?.role === 'SUPER_ADMIN') return;
    let cancelled = false;
    const check = async () => {
      const status = await api.maintenanceStatus().catch(() => null);
      if (!cancelled && status?.maintenanceMode) {
        setMaintenance({ messageMy: status.messageMy, messageEn: status.messageEn });
        setPhase('maintenance');
      }
    };
    void check();
    const timer = window.setInterval(() => void check(), 60_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [phase, user?.role]);

  const switchLocale = (next: Locale) => {
    setLocale(next);
    localStorage.setItem('loveverse.locale', next);
  };

  const openChat = (conversationId: string, other: PublicUser) => {
    setChatTarget({ id: conversationId, other });
    setView('chat');
  };

  if (phase === 'loading') {
    return (
      <main className="screen center">
        <div className="logo">💘</div>
        <h1>{t(locale, 'app.title')}</h1>
        <p className="muted">{t(locale, 'app.signingIn')}</p>
        <div className="spinner" aria-label={t(locale, 'app.loading')} />
      </main>
    );
  }

  if (phase === 'no-telegram' || phase === 'error') {
    return (
      <main className="screen center">
        <div className="logo">💘</div>
        <h1>{t(locale, 'app.title')}</h1>
        <p className="muted">
          {phase === 'no-telegram' ? t(locale, 'app.openInTelegram') : t(locale, errorKey)}
        </p>
        {phase === 'error' && (
          <button
            className="primary"
            onClick={() => void signIn(initData, undefined, referralCode)}
          >
            {t(locale, 'app.retry')}
          </button>
        )}
      </main>
    );
  }

  if (phase === 'deleted') {
    return (
      <main className="screen center">
        <div className="logo">💜</div>
        <h1>{t(locale, 'app.profile.deletedTitle')}</h1>
        <p className="muted">{t(locale, 'app.profile.deletedBody')}</p>
      </main>
    );
  }

  if (phase === 'maintenance') {
    const notice =
      (locale === 'my' ? maintenance?.messageMy : maintenance?.messageEn) ||
      maintenance?.messageMy ||
      maintenance?.messageEn ||
      t(locale, 'app.maintenance.body');
    return (
      <main className="screen center">
        <div className="logo">🔧</div>
        <h1>{t(locale, 'app.maintenance.title')}</h1>
        <p className="muted" style={{ whiteSpace: 'pre-line' }}>
          {notice}
        </p>
        <button className="primary" onClick={() => void signIn(initData, undefined, referralCode)}>
          {t(locale, 'app.retry')}
        </button>
      </main>
    );
  }

  if (phase === 'dob') {
    return (
      <main className="screen center">
        <div className="logo">🔞</div>
        <h1>{t(locale, 'app.dob.title')}</h1>
        <label className="field">
          {t(locale, 'app.dob.label')}
          <input type="date" value={dob} onChange={(e) => setDob(e.target.value)} />
        </label>
        <button
          className="primary"
          disabled={!dob}
          onClick={() => void signIn(initData, new Date(dob).toISOString(), referralCode)}
        >
          {t(locale, 'app.dob.submit')}
        </button>
      </main>
    );
  }

  if (phase === 'onboarding') {
    return (
      <div className="shell">
        <header className="topbar">
          <span className="brand">💘 {t(locale, 'app.title')}</span>
        </header>
        <main className="content">
          <OnboardingView
            api={api}
            locale={locale}
            notify={notify}
            onDone={(goProfile) => {
              setUser((prev) => (prev ? { ...prev, onboardingCompleted: true } : prev));
              setView(goProfile ? 'profile' : 'discover');
              setPhase('ready');
            }}
          />
        </main>
        {toast && (
          <div className="toast" role="status">
            {toast}
          </div>
        )}
      </div>
    );
  }

  const nav: { key: Exclude<View, 'premium' | 'feedback' | 'admin'>; icon: string }[] = [
    { key: 'discover', icon: '🔥' },
    { key: 'daily', icon: '⭐' },
    { key: 'quiz', icon: '💞' },
    { key: 'matches', icon: '💘' },
    { key: 'chat', icon: '💬' },
    { key: 'invite', icon: '🎁' },
    { key: 'profile', icon: '👤' },
  ];
  const navActive =
    view === 'premium' || view === 'feedback' || view === 'admin' ? 'profile' : view;

  return (
    <div className="shell">
      <header className="topbar">
        <span className="brand">💘 {t(locale, 'app.title')}</span>
        <button className="premium-pill" onClick={() => setView('premium')}>
          👑 {t(locale, 'app.premium.title')}
        </button>
      </header>

      <main className="content">
        {view === 'discover' && (
          <DiscoverView
            locale={locale}
            notify={notify}
            goProfile={() => setView('profile')}
            goInvite={() => setView('invite')}
            goQuiz={() => setView('quiz')}
            openChat={openChat}
          />
        )}
        {view === 'quiz' && <QuizView api={api} locale={locale} notify={notify} />}
        {view === 'daily' && (
          <DailyPicksView
            api={api}
            locale={locale}
            notify={notify}
            goProfile={() => setView('profile')}
            goInvite={() => setView('invite')}
            goQuiz={() => setView('quiz')}
            openChat={openChat}
          />
        )}
        {view === 'matches' && (
          <MatchesView
            locale={locale}
            notify={notify}
            goDiscover={() => setView('discover')}
            openChat={openChat}
          />
        )}
        {view === 'chat' &&
          (chatTarget ? (
            <ChatScreen
              key={chatTarget.id}
              locale={locale}
              conversationId={chatTarget.id}
              other={chatTarget.other}
              meId={user?.id ?? ''}
              notify={notify}
              onBack={() => setChatTarget(null)}
            />
          ) : (
            <ChatListView
              locale={locale}
              goDiscover={() => setView('discover')}
              openChat={openChat}
            />
          ))}
        {view === 'profile' && (
          <ProfileView
            locale={locale}
            user={user}
            switchLocale={switchLocale}
            notify={notify}
            openPremium={() => setView('premium')}
            openFeedback={() => setView('feedback')}
            openAdmin={() => setView('admin')}
            signOut={() => void api.logout().then(() => setPhase('no-telegram'))}
            onAccountDeleted={() => {
              setUser(null);
              setPhase('deleted');
            }}
          />
        )}
        {view === 'premium' && <PremiumView locale={locale} onBack={() => setView('profile')} />}
        {view === 'invite' && <InviteView api={api} locale={locale} notify={notify} />}
        {view === 'feedback' && (
          <FeedbackView
            api={api}
            locale={locale}
            notify={notify}
            onBack={() => setView('profile')}
          />
        )}
        {view === 'admin' && (user?.role === 'ADMIN' || user?.role === 'SUPER_ADMIN') && (
          <AdminBetaView
            api={api}
            locale={locale}
            notify={notify}
            onBack={() => setView('profile')}
          />
        )}
      </main>

      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}

      <nav className="bottomnav">
        {nav.map((item) => (
          <button
            key={item.key}
            className={navActive === item.key ? 'active' : ''}
            onClick={() => {
              if (item.key === 'chat') setChatTarget(null);
              setView(item.key);
            }}
          >
            <span className="nav-icon">{item.icon}</span>
            {item.key === 'daily'
              ? t(locale, 'dailyPicks.nav')
              : item.key === 'quiz'
                ? t(locale, 'quiz.nav')
                : t(locale, `app.nav.${item.key}`)}
          </button>
        ))}
      </nav>
    </div>
  );
}
