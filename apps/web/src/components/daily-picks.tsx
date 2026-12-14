'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  authClient,
  splitCountdown,
  type DailyPick,
  type DailyPickAction,
  type DailyPicks as DailyPicksData,
} from '../lib/auth';
import { usePhotoSrc } from './photo';
import { VoicePlayer } from './voice';
import { MINI_APP_URL, useSite } from './providers';
import { CompatibilityBadge, CompatibilityModal, QuizCtaBanner } from './quiz';

function countdownLabel(t: (key: string) => string, totalSeconds: number): string {
  const { hours, minutes, seconds } = splitCountdown(totalSeconds);
  if (hours > 0) {
    return t('dailyPicks.refreshIn')
      .replace('{hours}', String(hours))
      .replace('{minutes}', String(minutes));
  }
  return t('dailyPicks.refreshInMinutes')
    .replace('{minutes}', String(minutes))
    .replace('{seconds}', String(seconds));
}

function scorePercent(score: number): number {
  const pct = score > 0 && score <= 1 ? score * 100 : score;
  return Math.max(0, Math.min(100, Math.round(pct)));
}

function PickCard({
  pick,
  busy,
  onAction,
  onCompatibility,
}: {
  pick: DailyPick;
  busy: boolean;
  onAction: (pick: DailyPick, action: DailyPickAction) => void;
  onCompatibility: (pick: DailyPick) => void;
}) {
  const { t } = useSite();
  const [broken, setBroken] = useState(false);
  const c = pick.candidate;
  const photoSrc = usePhotoSrc(c.photoUrl);
  useEffect(() => setBroken(false), [c.photoUrl]);
  const name = c.displayName?.trim() || '—';
  const place = [c.city, c.countryCode].filter(Boolean).join(', ');
  const acted = pick.action !== null;
  return (
    <article className={`glass-card pick-card${acted ? ' acted' : ''}`}>
      <div className="pick-photo-wrap">
        {photoSrc && !broken ? (
          // Authenticated blob object URL or external photo: plain img.
          // eslint-disable-next-line @next/next/no-img-element
          <img className="pick-photo" src={photoSrc} alt={name} onError={() => setBroken(true)} />
        ) : (
          <div className="pick-photo pick-placeholder" aria-hidden="true">
            <span className="pick-initial">{[...name][0]?.toUpperCase()}</span>
            <span>⭐ ✨ 💜</span>
          </div>
        )}
        {pick.score !== null && (
          <span className="pick-score">
            ⭐ {t('dailyPicks.score').replace('{score}', String(scorePercent(pick.score)))}
          </span>
        )}
        {c.compatibilityScore !== null && (
          <CompatibilityBadge
            score={c.compatibilityScore}
            className="compat-badge-pick"
            onClick={() => onCompatibility(pick)}
          />
        )}
      </div>
      <div className="pick-info">
        <h3>
          {name}
          {c.age ? <span className="pick-age">, {c.age}</span> : null}
        </h3>
        {place && <p className="muted small">📍 {place}</p>}
        {c.bio && <p className="pick-bio">{c.bio}</p>}
        {(c.hasVoiceIntro || c.voiceIntro) && (
          <VoicePlayer userId={c.userId} voiceIntro={c.voiceIntro} reportable />
        )}
        {c.interests.length > 0 && (
          <div className="pick-chips">
            {c.interests.slice(0, 6).map((interest) => (
              <span key={interest} className="pick-chip">
                {interest}
              </span>
            ))}
          </div>
        )}
      </div>
      {acted ? (
        <p className={`pick-acted${pick.action === 'PASS' ? ' passed' : ''}`} role="status">
          {t(
            pick.action === 'LIKE'
              ? 'dailyPicks.actedLike'
              : pick.action === 'SUPER_LIKE'
                ? 'dailyPicks.actedSuperLike'
                : 'dailyPicks.actedPass',
          )}
        </p>
      ) : (
        <div className="pick-actions">
          <button
            type="button"
            className="btn btn-ghost"
            disabled={busy}
            onClick={() => onAction(pick, 'PASS')}
          >
            ✕ {t('dailyPicks.pass')}
          </button>
          <button
            type="button"
            className="btn btn-ghost pick-super"
            disabled={busy}
            onClick={() => onAction(pick, 'SUPER_LIKE')}
          >
            ★ {t('dailyPicks.superLike')}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => onAction(pick, 'LIKE')}
          >
            ♥ {t('dailyPicks.like')}
          </button>
        </div>
      )}
    </article>
  );
}

function LoggedOutView() {
  const { t } = useSite();
  const how = [1, 2, 3] as const;
  const icons = ['⭐', '♥', '✉'] as const;
  return (
    <>
      <div className="glass-card wide-card">
        <h2>{t('dailyPicks.loginTitle')}</h2>
        <p className="muted">{t('dailyPicks.loginBody')}</p>
        <div className="cta-row">
          <Link className="btn btn-primary btn-large" href="/login/">
            {t('dailyPicks.loginCta')}
          </Link>
          <Link className="btn btn-ghost btn-large" href="/register/">
            {t('dailyPicks.registerCta')}
          </Link>
        </div>
        <p className="muted small">{t('web.common.sameAccount')}</p>
      </div>
      <div className="card-grid">
        {how.map((n, i) => (
          <article key={n} className="glass-card">
            <p className="card-icon" aria-hidden="true">
              {icons[i]}
            </p>
            <h3>{t(`dailyPicks.how${n}.title`)}</h3>
            <p className="muted">{t(`dailyPicks.how${n}.body`)}</p>
          </article>
        ))}
      </div>
    </>
  );
}

export function DailyPicksView() {
  const { t, user, authReady } = useSite();
  const [data, setData] = useState<DailyPicksData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deadline, setDeadline] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [toast, setToast] = useState<string | null>(null);
  const [compatPick, setCompatPick] = useState<DailyPick | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  // Auto-reload at most once per refresh deadline (no reload loop).
  const reloadedFor = useRef<number | null>(null);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 4000);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(false);
    try {
      const picks = await authClient.dailyPicks();
      setData(picks);
      const refreshAtMs = picks.refreshAt ? Date.parse(picks.refreshAt) : NaN;
      setDeadline(
        !Number.isNaN(refreshAtMs)
          ? refreshAtMs
          : picks.secondsUntilRefresh !== null
            ? Date.now() + picks.secondsUntilRefresh * 1000
            : null,
      );
      setNowMs(Date.now());
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (authReady && user) void load();
  }, [authReady, user, load]);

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
      const result = await authClient.dailyPickAction(pick.id, action);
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
        notify(
          t('dailyPicks.matchToast').replace('{name}', pick.candidate.displayName?.trim() || '—'),
        );
      }
    } catch {
      notify(t('dailyPicks.actionFailed'));
    } finally {
      setBusyId(null);
    }
  };

  const picks = data?.picks ?? [];
  const remaining = picks.filter((p) => p.action === null).length;
  const allActed = picks.length > 0 && remaining === 0;

  return (
    <section className="container section page">
      <h1>⭐ {t('dailyPicks.title')}</h1>
      <p className="lead">{t('dailyPicks.subtitle')}</p>

      {!authReady ? (
        <p className="muted" aria-busy="true">
          {t('web.common.loading')}
        </p>
      ) : !user ? (
        <LoggedOutView />
      ) : loading ? (
        <p className="muted" aria-busy="true">
          {t('web.common.loading')}
        </p>
      ) : error ? (
        <div className="glass-card wide-card">
          <p className="muted">{t('dailyPicks.loadFailed')}</p>
          <button type="button" className="btn btn-primary" onClick={() => void load()}>
            ↻ {t('app.retry')}
          </button>
        </div>
      ) : (
        <>
          <QuizCtaBanner />
          {secondsLeft !== null && (
            <p className="pick-countdown" role="timer">
              ⏳{' '}
              {secondsLeft > 0
                ? t('dailyPicks.countdown').replace('{time}', countdownLabel(t, secondsLeft))
                : t('dailyPicks.refreshSoon')}
              {picks.length > 0 && (
                <>
                  {' • '}
                  {t('dailyPicks.remaining')
                    .replace('{remaining}', String(remaining))
                    .replace('{total}', String(picks.length))}
                </>
              )}
            </p>
          )}
          {picks.length === 0 ? (
            <div className="glass-card wide-card">
              <h2>🌙 {t('dailyPicks.emptyTitle')}</h2>
              <p className="muted">{t('dailyPicks.emptyBody')}</p>
              <p className="muted">{t('dailyPicks.completeProfileBody')}</p>
              <p className="muted">{t('dailyPicks.inviteFriendsBody')}</p>
              <div className="cta-row">
                <a className="btn btn-primary" href={MINI_APP_URL}>
                  {t('dailyPicks.completeProfile')}
                </a>
                <a className="btn btn-ghost" href={MINI_APP_URL}>
                  {t('dailyPicks.inviteFriends')}
                </a>
              </div>
            </div>
          ) : (
            <>
              {allActed && (
                <div className="glass-card wide-card pick-done">
                  <h2>{t('dailyPicks.doneTitle')}</h2>
                  <p className="muted">{t('dailyPicks.doneBody')}</p>
                </div>
              )}
              <div className="card-grid pick-grid">
                {picks.map((pick) => (
                  <PickCard
                    key={pick.id}
                    pick={pick}
                    busy={busyId === pick.id}
                    onAction={(p, a) => void act(p, a)}
                    onCompatibility={setCompatPick}
                  />
                ))}
              </div>
            </>
          )}
        </>
      )}

      {compatPick && (
        <CompatibilityModal
          userId={compatPick.candidate.userId}
          name={compatPick.candidate.displayName}
          onClose={() => setCompatPick(null)}
        />
      )}

      {toast && (
        <div className="pick-toast" role="status">
          {toast}
        </div>
      )}
    </section>
  );
}
