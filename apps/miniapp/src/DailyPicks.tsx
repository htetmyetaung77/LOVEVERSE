import { useCallback, useEffect, useRef, useState } from 'react';
import { t } from '@loveverse/i18n';
import type { Locale } from '@loveverse/shared';
import {
  dailyPicksRefreshDeadline,
  splitCountdown,
  type ApiClient,
  type DailyPick,
  type DailyPickAction,
  type DailyPicks as DailyPicksData,
  type PublicUser,
} from './api';
import { usePhotoSrc } from './photo';
import { VoicePlayer } from './Voice';
import { CompatibilityBadge, CompatibilitySheet, QuizCtaBanner } from './Quiz';

const hueOf = (seed: string) =>
  [...seed].reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) % 360, 320);

/** "7h 12m" / "12m 30s" via the dailyPicks.refreshIn* catalog templates. */
export function countdownLabel(locale: Locale, totalSeconds: number): string {
  const { hours, minutes, seconds } = splitCountdown(totalSeconds);
  if (hours > 0) {
    return t(locale, 'dailyPicks.refreshIn')
      .replace('{hours}', String(hours))
      .replace('{minutes}', String(minutes));
  }
  return t(locale, 'dailyPicks.refreshInMinutes')
    .replace('{minutes}', String(minutes))
    .replace('{seconds}', String(seconds));
}

/** Score may arrive as a 0-1 ratio or a 0-100 percent; show whole percent. */
export function scorePercent(score: number): number {
  const pct = score > 0 && score <= 1 ? score * 100 : score;
  return Math.max(0, Math.min(100, Math.round(pct)));
}

function PickCard({
  api,
  locale,
  pick,
  busy,
  notify,
  onAction,
  onCompatibility,
}: {
  api: ApiClient;
  locale: Locale;
  pick: DailyPick;
  busy: boolean;
  notify: (msg: string) => void;
  onAction: (pick: DailyPick, action: DailyPickAction) => void;
  onCompatibility: (pick: DailyPick) => void;
}) {
  const tr = (key: string) => t(locale, key);
  const [broken, setBroken] = useState(false);
  const c = pick.candidate;
  const photoSrc = usePhotoSrc(api, c.photoUrl);
  useEffect(() => setBroken(false), [c.photoUrl]);
  const name = c.displayName?.trim() || '—';
  const place = [c.city, c.countryCode].filter(Boolean).join(', ');
  const acted = pick.action !== null;
  return (
    <article className={`card pick-card${acted ? ' acted' : ''}`}>
      <div className="pick-photo-wrap">
        {photoSrc && !broken ? (
          <img
            className="pick-photo"
            src={photoSrc}
            alt={name}
            draggable={false}
            onError={() => setBroken(true)}
          />
        ) : (
          <div
            className="pick-photo pick-placeholder"
            style={{
              background: `linear-gradient(150deg, hsl(${hueOf(c.id || name)} 85% 50%), hsl(${(hueOf(c.id || name) + 80) % 360} 85% 38%))`,
            }}
          >
            <span className="placeholder-initial">{[...name][0]?.toUpperCase()}</span>
            <span className="placeholder-hearts">⭐ ✨ 💜</span>
          </div>
        )}
        {pick.score !== null && (
          <span className="pick-score">
            ⭐ {tr('dailyPicks.score').replace('{score}', String(scorePercent(pick.score)))}
          </span>
        )}
        {c.compatibilityScore !== null && (
          <CompatibilityBadge
            locale={locale}
            score={c.compatibilityScore}
            className="compat-badge-pick"
            onClick={() => onCompatibility(pick)}
          />
        )}
      </div>
      <div className="pick-info">
        <h3>
          {name}
          {c.age ? <span className="age">, {c.age}</span> : null}
        </h3>
        {place && <p className="muted small">📍 {place}</p>}
        {c.bio && <p className="pick-bio">{c.bio}</p>}
        {(c.hasVoiceIntro || c.voiceIntro) && (
          <VoicePlayer
            api={api}
            locale={locale}
            userId={c.id}
            voiceIntro={c.voiceIntro}
            reportable
            notify={notify}
          />
        )}
        {c.interests.length > 0 && (
          <div className="chips">
            {c.interests.slice(0, 6).map((interest) => (
              <span key={interest} className="chip pick-chip">
                {interest}
              </span>
            ))}
          </div>
        )}
      </div>
      {acted ? (
        <p className={`pick-acted${pick.action === 'PASS' ? ' passed' : ''}`} role="status">
          {tr(
            pick.action === 'LIKE'
              ? 'dailyPicks.actedLike'
              : pick.action === 'SUPER_LIKE'
                ? 'dailyPicks.actedSuperLike'
                : 'dailyPicks.actedPass',
          )}
        </p>
      ) : (
        <div className="pick-actions">
          <button className="ghost pick-btn" disabled={busy} onClick={() => onAction(pick, 'PASS')}>
            ✕ {tr('dailyPicks.pass')}
          </button>
          <button
            className="ghost pick-btn super"
            disabled={busy}
            onClick={() => onAction(pick, 'SUPER_LIKE')}
          >
            ★ {tr('dailyPicks.superLike')}
          </button>
          <button
            className="primary pick-btn"
            disabled={busy}
            onClick={() => onAction(pick, 'LIKE')}
          >
            ♥ {tr('dailyPicks.like')}
          </button>
        </div>
      )}
    </article>
  );
}

export function DailyPicksView({
  api,
  locale,
  notify,
  goProfile,
  goInvite,
  goQuiz,
  openChat,
}: {
  api: ApiClient;
  locale: Locale;
  notify: (msg: string) => void;
  goProfile: () => void;
  goInvite: () => void;
  goQuiz: () => void;
  openChat: (conversationId: string, other: PublicUser) => void;
}) {
  const tr = useCallback((key: string) => t(locale, key), [locale]);
  const [data, setData] = useState<DailyPicksData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deadline, setDeadline] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [compatPick, setCompatPick] = useState<DailyPick | null>(null);
  const [match, setMatch] = useState<{ pick: DailyPick; conversationId: string | null } | null>(
    null,
  );
  // Auto-reload at most once per refresh deadline so a server that keeps
  // returning a past refreshAt cannot spin this view in a reload loop.
  const reloadedFor = useRef<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(false);
    try {
      const picks = await api.dailyPicks();
      setData(picks);
      setDeadline(dailyPicksRefreshDeadline(picks, Date.now()));
      setNowMs(Date.now());
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  // Tick the countdown every second while a deadline is known.
  useEffect(() => {
    if (deadline === null) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [deadline]);

  const secondsLeft = deadline === null ? null : Math.max(0, Math.ceil((deadline - nowMs) / 1000));

  useEffect(() => {
    if (secondsLeft === 0 && deadline !== null && reloadedFor.current !== deadline) {
      reloadedFor.current = deadline;
      void load();
    }
  }, [secondsLeft, deadline, load]);

  const act = async (pick: DailyPick, action: DailyPickAction) => {
    if (busyId) return;
    setBusyId(pick.id);
    try {
      const result = await api.dailyPickAction(pick.id, action);
      const finalAction = result.action ?? action;
      setData((prev) =>
        prev
          ? {
              ...prev,
              picks: prev.picks.map((p) =>
                p.id === pick.id
                  ? { ...(result.pick ?? p), id: p.id, candidate: p.candidate, action: finalAction }
                  : p,
              ),
            }
          : prev,
      );
      if (result.matched) {
        const name = pick.candidate.displayName?.trim() || '—';
        notify(tr('dailyPicks.matchToast').replace('{name}', name));
        setMatch({ pick, conversationId: result.conversationId });
      }
    } catch {
      notify(tr('dailyPicks.actionFailed'));
    } finally {
      setBusyId(null);
    }
  };

  const picks = data?.picks ?? [];
  const remaining = picks.filter((p) => p.action === null).length;
  const allActed = picks.length > 0 && remaining === 0;

  return (
    <section className="view">
      <div className="view-head">
        <div>
          <h2>⭐ {tr('dailyPicks.title')}</h2>
          <p className="muted small">{tr('dailyPicks.subtitle')}</p>
        </div>
        <button
          className="icon-btn"
          aria-label={tr('app.common.refresh')}
          onClick={() => void load()}
        >
          ↻
        </button>
      </div>

      <QuizCtaBanner api={api} locale={locale} goQuiz={goQuiz} />

      {secondsLeft !== null && !loading && !error && (
        <p className="pick-countdown" role="timer">
          ⏳{' '}
          {secondsLeft > 0
            ? tr('dailyPicks.countdown').replace('{time}', countdownLabel(locale, secondsLeft))
            : tr('dailyPicks.refreshSoon')}
          {picks.length > 0 && (
            <>
              {' • '}
              {tr('dailyPicks.remaining')
                .replace('{remaining}', String(remaining))
                .replace('{total}', String(picks.length))}
            </>
          )}
        </p>
      )}

      {loading ? (
        <section className="card state-card" aria-busy="true">
          <div className="spinner" aria-label={tr('app.loading')} />
          <p className="muted">{tr('app.loading')}</p>
        </section>
      ) : error ? (
        <section className="card state-card">
          <div className="state-icon">⚠️</div>
          <p className="muted">{tr('dailyPicks.loadFailed')}</p>
          <button className="primary" onClick={() => void load()}>
            {tr('app.retry')}
          </button>
        </section>
      ) : picks.length === 0 ? (
        <section className="card stack empty-discover">
          <div className="empty-discover-head">
            <div className="state-icon">🌙</div>
            <h2>{tr('dailyPicks.emptyTitle')}</h2>
            <p className="muted">{tr('dailyPicks.emptyBody')}</p>
          </div>
          <div className="guidance-row">
            <span className="guidance-icon" aria-hidden="true">
              ✨
            </span>
            <div className="grow left">
              <strong className="block">{tr('dailyPicks.completeProfile')}</strong>
              <p className="muted small">{tr('dailyPicks.completeProfileBody')}</p>
              <button className="primary guidance-cta" onClick={goProfile}>
                {tr('dailyPicks.completeProfile')}
              </button>
            </div>
          </div>
          <div className="guidance-row">
            <span className="guidance-icon" aria-hidden="true">
              🎁
            </span>
            <div className="grow left">
              <strong className="block">{tr('dailyPicks.inviteFriends')}</strong>
              <p className="muted small">{tr('dailyPicks.inviteFriendsBody')}</p>
              <button className="ghost guidance-cta" onClick={goInvite}>
                {tr('dailyPicks.inviteFriends')}
              </button>
            </div>
          </div>
        </section>
      ) : (
        <>
          {allActed && (
            <section className="card state-card pick-done">
              <div className="state-icon">🎉</div>
              <h2>{tr('dailyPicks.doneTitle')}</h2>
              <p className="muted">{tr('dailyPicks.doneBody')}</p>
              {secondsLeft !== null && secondsLeft > 0 && (
                <p className="pick-countdown">
                  ⏳{' '}
                  {tr('dailyPicks.countdown').replace(
                    '{time}',
                    countdownLabel(locale, secondsLeft),
                  )}
                </p>
              )}
            </section>
          )}
          {picks.map((pick) => (
            <PickCard
              key={pick.id}
              api={api}
              locale={locale}
              pick={pick}
              busy={busyId === pick.id}
              notify={notify}
              onAction={(p, a) => void act(p, a)}
              onCompatibility={setCompatPick}
            />
          ))}
        </>
      )}

      {compatPick && (
        <CompatibilitySheet
          api={api}
          locale={locale}
          userId={compatPick.candidate.id}
          name={compatPick.candidate.displayName}
          onClose={() => setCompatPick(null)}
          goQuiz={goQuiz}
        />
      )}

      {match && (
        <div className="modal-backdrop">
          <div className="modal match-modal" role="dialog" aria-modal="true">
            <div className="match-hearts">💘 ✨ 💜 ✨ 💘</div>
            <h2 className="match-title">{tr('dailyPicks.matchTitle')}</h2>
            <p className="muted">
              {tr('dailyPicks.matchBody').replace(
                '{name}',
                match.pick.candidate.displayName?.trim() || '—',
              )}
            </p>
            {match.conversationId && (
              <button
                className="primary wide"
                onClick={() => {
                  const conversationId = match.conversationId!;
                  const c = match.pick.candidate;
                  setMatch(null);
                  openChat(conversationId, {
                    id: c.id,
                    displayName: c.displayName,
                    photoUrl: c.photoUrl,
                  });
                }}
              >
                💬 {tr('dailyPicks.sendMessage')}
              </button>
            )}
            <button className="ghost wide" onClick={() => setMatch(null)}>
              {tr('app.common.close')}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
