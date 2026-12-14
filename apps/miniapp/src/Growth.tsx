import { useCallback, useEffect, useState } from 'react';
import { t } from '@loveverse/i18n';
import type { Locale } from '@loveverse/shared';
import {
  ApiError,
  type AdminFeedback,
  type AdminHealth,
  type ApiClient,
  type BetaSettings,
  type BetaStats,
  type FeedbackCategory,
  type InviteInfo,
  type ReferralStats,
} from './api';
import { openTelegramLink } from './telegram';

type Tr = (key: string) => string;
const trOf =
  (locale: Locale): Tr =>
  (key) =>
    t(locale, key);

const pct = (ratio: number) => `${Math.round(ratio * 1000) / 10}%`;

function formatDate(locale: Locale, iso: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(locale === 'my' ? 'my-MM' : 'en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

function Loading({ tr }: { tr: Tr }) {
  return (
    <section className="card state-card" aria-busy="true">
      <div className="spinner" aria-label={tr('app.loading')} />
      <p className="muted">{tr('app.loading')}</p>
    </section>
  );
}

function LoadError({ tr, onRetry }: { tr: Tr; onRetry: () => void }) {
  return (
    <section className="card state-card">
      <div className="state-icon">⚠️</div>
      <p className="muted">{tr('app.common.loadFailed')}</p>
      <button className="primary" onClick={onRetry}>
        {tr('app.retry')}
      </button>
    </section>
  );
}

function ViewHead({
  tr,
  title,
  subtitle,
  onBack,
}: {
  tr: Tr;
  title: string;
  subtitle: string;
  onBack?: () => void;
}) {
  return (
    <div className="view-head">
      {onBack && (
        <button className="icon-btn" aria-label={tr('app.common.back')} onClick={onBack}>
          ←
        </button>
      )}
      <div>
        <h2>{title}</h2>
        <p className="muted small">{subtitle}</p>
      </div>
    </div>
  );
}

function StatGrid({ items }: { items: { icon: string; value: string; label: string }[] }) {
  return (
    <div className="stat-grid">
      {items.map((item) => (
        <div key={item.label} className="card stat-card">
          <span className="stat-icon">{item.icon}</span>
          <strong className="stat-value">{item.value}</strong>
          <span className="muted small">{item.label}</span>
        </div>
      ))}
    </div>
  );
}

// ---- Welcome onboarding ----

const ONBOARD_SLIDES = [
  { key: 'welcome', icon: '💘' },
  { key: 'discover', icon: '🔥' },
  { key: 'match', icon: '💬' },
  { key: 'safety', icon: '🛡️' },
  { key: 'profile', icon: '✨' },
] as const;

export function OnboardingView({
  api,
  locale,
  notify,
  onDone,
}: {
  api: ApiClient;
  locale: Locale;
  notify: (msg: string) => void;
  /** Called after completion is persisted; `goProfile` = profile slide CTA. */
  onDone: (goProfile: boolean) => void;
}) {
  const tr = trOf(locale);
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const slide = ONBOARD_SLIDES[step];
  const last = step === ONBOARD_SLIDES.length - 1;

  const finish = async (goProfile: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      await api.completeOnboarding();
      onDone(goProfile);
    } catch {
      // Stay on the flow so completion is not silently lost.
      notify(tr('app.common.actionFailed'));
      setBusy(false);
    }
  };

  return (
    <section className="view onboarding">
      <div className="onboard-top">
        <span className="muted small">
          {step + 1} / {ONBOARD_SLIDES.length}
        </span>
        <button className="ghost onboard-skip" disabled={busy} onClick={() => void finish(false)}>
          {tr('app.onboard.skip')}
        </button>
      </div>
      <div className="onboard-progress" aria-hidden="true">
        {ONBOARD_SLIDES.map((s, i) => (
          <span key={s.key} className={i <= step ? 'active' : ''} />
        ))}
      </div>
      <article className="card onboard-card" key={slide.key}>
        <div className="onboard-icon">{slide.icon}</div>
        <h2>{tr(`app.onboard.${slide.key}.title`)}</h2>
        <p className="muted">{tr(`app.onboard.${slide.key}.body`)}</p>
        <p className="onboard-age">🔞 {tr('app.onboard.ageNote')}</p>
      </article>
      <div className="row">
        {step > 0 && (
          <button className="ghost grow" disabled={busy} onClick={() => setStep(step - 1)}>
            {tr('app.common.back')}
          </button>
        )}
        {!last ? (
          <button className="primary grow" disabled={busy} onClick={() => setStep(step + 1)}>
            {tr('app.onboard.next')}
          </button>
        ) : (
          <>
            <button className="ghost grow" disabled={busy} onClick={() => void finish(true)}>
              {tr('app.onboard.completeProfile')}
            </button>
            <button className="primary grow" disabled={busy} onClick={() => void finish(false)}>
              {tr('app.onboard.finish')}
            </button>
          </>
        )}
      </div>
    </section>
  );
}

// ---- Invite / referral dashboard ----

export function InviteView({
  api,
  locale,
  notify,
}: {
  api: ApiClient;
  locale: Locale;
  notify: (msg: string) => void;
}) {
  const tr = trOf(locale);
  const [invite, setInvite] = useState<InviteInfo | null>(null);
  const [stats, setStats] = useState<ReferralStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [sharing, setSharing] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(false);
    try {
      const [inv, refs] = await Promise.all([api.invite(), api.referrals()]);
      setInvite(inv);
      setStats(refs);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  const copy = async () => {
    if (!invite?.link) return;
    try {
      await navigator.clipboard.writeText(invite.link);
      notify(tr('app.invite.copied'));
    } catch {
      notify(tr('app.common.actionFailed'));
    }
  };

  const share = async () => {
    if (!invite?.link || sharing) return;
    setSharing(true);
    const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(invite.link)}&text=${encodeURIComponent(tr('app.invite.shareText'))}`;
    if (!openTelegramLink(shareUrl)) window.open(shareUrl, '_blank', 'noopener');
    try {
      const updated = await api.recordInviteShare();
      setInvite(updated);
      setStats((prev) => (prev ? { ...prev, invitesSent: updated.shares } : prev));
    } catch {
      // Sharing already happened; a failed counter must not block the user.
    } finally {
      setSharing(false);
    }
  };

  return (
    <section className="view">
      <ViewHead tr={tr} title={tr('app.invite.title')} subtitle={tr('app.invite.subtitle')} />
      {loading ? (
        <Loading tr={tr} />
      ) : error || !invite || !stats ? (
        <LoadError tr={tr} onRetry={() => void load()} />
      ) : (
        <>
          <article className="card stack invite-card">
            <p className="muted">{tr('app.invite.body')}</p>
            <label className="field">
              {tr('app.invite.link')}
              <input readOnly value={invite.link} onFocus={(e) => e.target.select()} />
            </label>
            <div className="row">
              <button className="ghost grow" onClick={() => void copy()}>
                📋 {tr('app.invite.copy')}
              </button>
              <button className="primary grow" disabled={sharing} onClick={() => void share()}>
                ✈️ {tr('app.invite.share')}
              </button>
            </div>
            <p className="muted small">{tr('app.invite.noCash')}</p>
          </article>

          <StatGrid
            items={[
              { icon: '✉️', value: String(stats.invitesSent), label: tr('app.invite.sent') },
              { icon: '👆', value: String(stats.clicks), label: tr('app.invite.clicks') },
              {
                icon: '🎉',
                value: String(stats.successfulRegistrations),
                label: tr('app.invite.registrations'),
              },
              { icon: '📈', value: pct(stats.conversionRate), label: tr('app.invite.conversion') },
            ]}
          />

          <article className="card stack">
            <h3>{tr('app.invite.history')}</h3>
            {stats.history.length === 0 ? (
              <p className="muted">{tr('app.invite.empty')}</p>
            ) : (
              stats.history.map((entry) => (
                <div key={entry.id} className="row center-row history-row">
                  <span className="history-avatar" aria-hidden="true">
                    💜
                  </span>
                  <span className="grow left">
                    <strong className="block">{entry.displayName ?? '—'}</strong>
                    <span className="muted small">
                      {tr('app.invite.registered')}
                      {entry.createdAt ? ` • ${formatDate(locale, entry.createdAt)}` : ''}
                    </span>
                  </span>
                  <span className="status-pill">✓</span>
                </div>
              ))
            )}
          </article>
        </>
      )}
    </section>
  );
}

// ---- Beta feedback ----

const FEEDBACK_CATEGORIES: FeedbackCategory[] = ['general', 'bug', 'feature', 'other'];

export function FeedbackView({
  api,
  locale,
  notify,
  onBack,
}: {
  api: ApiClient;
  locale: Locale;
  notify: (msg: string) => void;
  onBack: () => void;
}) {
  const tr = trOf(locale);
  const [rating, setRating] = useState(0);
  const [category, setCategory] = useState<FeedbackCategory>('general');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  const submit = async () => {
    if (!message.trim()) {
      notify(tr('app.feedback.required'));
      return;
    }
    setBusy(true);
    try {
      await api.submitFeedback({
        ...(rating ? { rating } : {}),
        category,
        message: message.trim(),
      });
      setSent(true);
    } catch (err) {
      notify(
        err instanceof ApiError && err.status === 429 ? err.message : tr('app.common.actionFailed'),
      );
    } finally {
      setBusy(false);
    }
  };

  const reset = () => {
    setRating(0);
    setCategory('general');
    setMessage('');
    setSent(false);
  };

  return (
    <section className="view">
      <ViewHead
        tr={tr}
        title={tr('app.feedback.title')}
        subtitle={tr('app.feedback.subtitle')}
        onBack={onBack}
      />
      {sent ? (
        <article className="card state-card">
          <div className="state-icon">💜</div>
          <h2>{tr('app.feedback.successTitle')}</h2>
          <p className="muted">{tr('app.feedback.successBody')}</p>
          <button className="primary" onClick={reset}>
            {tr('app.feedback.sendAnother')}
          </button>
          <button className="ghost" onClick={onBack}>
            {tr('app.common.back')}
          </button>
        </article>
      ) : (
        <form
          className="card stack"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <div className="field">
            {tr('app.feedback.rating')}
            <div className="star-row" role="radiogroup" aria-label={tr('app.feedback.rating')}>
              {[1, 2, 3, 4, 5].map((value) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={rating === value}
                  aria-label={`${value}`}
                  className={`star-btn${value <= rating ? ' active' : ''}`}
                  onClick={() => setRating(rating === value ? 0 : value)}
                >
                  ★
                </button>
              ))}
            </div>
          </div>
          <label className="field">
            {tr('app.feedback.category')}
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value as FeedbackCategory)}
            >
              {FEEDBACK_CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>
                  {tr(`app.feedback.cat.${cat}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            {tr('app.feedback.message')}
            <textarea
              rows={5}
              maxLength={1000}
              value={message}
              placeholder={tr('app.feedback.messagePh')}
              onChange={(e) => setMessage(e.target.value)}
            />
          </label>
          <button className="primary wide" type="submit" disabled={busy}>
            {busy ? tr('app.feedback.sending') : tr('app.feedback.submit')}
          </button>
        </form>
      )}
    </section>
  );
}

// ---- Admin beta dashboard (admin role only; API enforces too) ----

const HEALTH_OK = ['ok', 'up', 'healthy', 'pass', 'passing', 'operational'];
const HEALTH_DOWN = ['down', 'error', 'fail', 'failing', 'failed', 'unhealthy', 'critical'];

function healthKind(status: string): 'ok' | 'down' | 'degraded' {
  if (HEALTH_OK.includes(status)) return 'ok';
  if (HEALTH_DOWN.includes(status)) return 'down';
  return 'degraded';
}

function formatUptime(seconds: number): string {
  if (seconds < 3600) return `${Math.max(1, Math.round(seconds / 60))}m`;
  if (seconds < 86400) return `${Math.round((seconds / 3600) * 10) / 10}h`;
  return `${Math.round((seconds / 86400) * 10) / 10}d`;
}

export function AdminBetaView({
  api,
  locale,
  notify,
  onBack,
}: {
  api: ApiClient;
  locale: Locale;
  notify: (msg: string) => void;
  onBack: () => void;
}) {
  const tr = trOf(locale);
  const [stats, setStats] = useState<BetaStats | null>(null);
  const [feedback, setFeedback] = useState<AdminFeedback | null>(null);
  const [settings, setSettings] = useState<BetaSettings | null>(null);
  const [maxUsersInput, setMaxUsersInput] = useState('');
  const [health, setHealth] = useState<AdminHealth | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [marking, setMarking] = useState<string | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(false);
    try {
      const [s, f] = await Promise.all([api.adminBetaStats(), api.adminFeedback()]);
      setStats(s);
      setFeedback(f);
    } catch {
      setError(true);
      setLoading(false);
      return;
    }
    // Beta settings + health are newer endpoints: load them defensively so
    // a missing/failed one never breaks the rest of the dashboard.
    const [settingsResult, healthResult] = await Promise.allSettled([
      api.adminBetaSettings(),
      api.adminHealth(),
    ]);
    if (settingsResult.status === 'fulfilled') {
      setSettings(settingsResult.value);
      setMaxUsersInput(
        settingsResult.value.maxUsers === null ? '' : String(settingsResult.value.maxUsers),
      );
    } else {
      setSettings(null);
    }
    setHealth(healthResult.status === 'fulfilled' ? healthResult.value : null);
    setLoading(false);
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  const saveSettings = async () => {
    if (!settings || savingSettings) return;
    const trimmed = maxUsersInput.trim();
    const maxUsers = trimmed === '' ? null : Number(trimmed);
    if (maxUsers !== null && (!Number.isInteger(maxUsers) || maxUsers < 0)) {
      notify(tr('app.admin.settingsInvalid'));
      return;
    }
    setSavingSettings(true);
    try {
      const saved = await api.updateAdminBetaSettings({
        maxUsers,
        inviteOnly: settings.inviteOnly,
      });
      setSettings(saved);
      setMaxUsersInput(saved.maxUsers === null ? '' : String(saved.maxUsers));
      notify(tr('app.admin.settingsSaved'));
    } catch {
      notify(tr('app.common.actionFailed'));
    } finally {
      setSavingSettings(false);
    }
  };

  const markRead = async (id: string) => {
    setMarking(id);
    try {
      const updated = await api.markFeedbackRead(id);
      setFeedback((prev) =>
        prev
          ? {
              summary: {
                ...prev.summary,
                new: Math.max(0, prev.summary.new - 1),
                read: prev.summary.read + 1,
              },
              feedback: prev.feedback.map((f) => (f.id === id ? { ...f, ...updated } : f)),
            }
          : prev,
      );
      setStats((prev) =>
        prev ? { ...prev, feedbackNew: Math.max(0, prev.feedbackNew - 1) } : prev,
      );
    } catch {
      notify(tr('app.common.actionFailed'));
    } finally {
      setMarking(null);
    }
  };

  const healthLabel = (status: string) =>
    tr(
      healthKind(status) === 'ok'
        ? 'app.admin.healthOk'
        : healthKind(status) === 'down'
          ? 'app.admin.healthDown'
          : 'app.admin.healthDegraded',
    );

  return (
    <section className="view">
      <ViewHead
        tr={tr}
        title={tr('app.admin.title')}
        subtitle={tr('app.admin.subtitle')}
        onBack={onBack}
      />
      {loading ? (
        <Loading tr={tr} />
      ) : error || !stats || !feedback ? (
        <LoadError tr={tr} onRetry={() => void load()} />
      ) : (
        <>
          <StatGrid
            items={[
              { icon: '👥', value: String(stats.totalUsers), label: tr('app.admin.totalUsers') },
              ...(stats.registrationsToday !== null
                ? [
                    {
                      icon: '🌱',
                      value: String(stats.registrationsToday),
                      label: tr('app.admin.registrationsToday'),
                    },
                  ]
                : []),
              ...(stats.registrationsThisWeek !== null
                ? [
                    {
                      icon: '🗓️',
                      value: String(stats.registrationsThisWeek),
                      label: tr('app.admin.registrationsWeek'),
                    },
                  ]
                : []),
              { icon: '☀️', value: String(stats.dau), label: tr('app.admin.dau') },
              { icon: '📅', value: String(stats.wau), label: tr('app.admin.wau') },
              ...(stats.totalSwipes !== null
                ? [
                    {
                      icon: '🔥',
                      value: String(stats.totalSwipes),
                      label: tr('app.admin.swipes'),
                    },
                  ]
                : []),
              ...(stats.totalLikes !== null
                ? [{ icon: '♥️', value: String(stats.totalLikes), label: tr('app.admin.likes') }]
                : []),
              ...(stats.totalMatches !== null
                ? [
                    {
                      icon: '💘',
                      value: String(stats.totalMatches),
                      label: tr('app.admin.matches'),
                    },
                  ]
                : []),
              ...(stats.totalMessages !== null
                ? [
                    {
                      icon: '✉️',
                      value: String(stats.totalMessages),
                      label: tr('app.admin.messages'),
                    },
                  ]
                : []),
              {
                icon: '✨',
                value: `${Math.round(stats.profileCompletionRate * 10) / 10}%`,
                label: tr('app.admin.completion'),
              },
              {
                icon: '📈',
                value: pct(stats.inviteConversion),
                label: tr('app.admin.conversion'),
              },
              { icon: '🚩', value: String(stats.reportsOpen), label: tr('app.admin.reports') },
              {
                icon: '💬',
                value: `${stats.feedbackNew} / ${stats.feedbackTotal}`,
                label: tr('app.admin.feedbackNew'),
              },
              {
                icon: '⭐',
                value:
                  feedback.summary.averageRating === null
                    ? '—'
                    : String(feedback.summary.averageRating),
                label: tr('app.admin.avgRating'),
              },
            ]}
          />

          <article className="card stack">
            <h3>{tr('app.admin.settingsTitle')}</h3>
            {settings === null ? (
              <p className="muted small">{tr('app.admin.settingsUnavailable')}</p>
            ) : (
              <>
                <p className="muted small">{tr('app.admin.settingsBody')}</p>
                {(settings.currentUsers !== null || settings.spotsRemaining !== null) && (
                  <p className="muted small">
                    {settings.currentUsers !== null &&
                      `${tr('app.admin.currentUsers')}: ${settings.currentUsers}`}
                    {settings.currentUsers !== null && settings.spotsRemaining !== null
                      ? ' • '
                      : ''}
                    {settings.spotsRemaining !== null &&
                      `${tr('app.admin.spotsRemaining')}: ${settings.spotsRemaining}`}
                  </p>
                )}
                <label className="field">
                  {tr('app.admin.maxUsers')}
                  <input
                    inputMode="numeric"
                    value={maxUsersInput}
                    placeholder={tr('app.admin.maxUsersPlaceholder')}
                    onChange={(e) => setMaxUsersInput(e.target.value)}
                  />
                  <span className="muted small">{tr('app.admin.maxUsersHint')}</span>
                </label>
                <div className="settings-row">
                  <div className="grow left">
                    <strong className="block">{tr('app.admin.inviteOnly')}</strong>
                    <p className="muted small">{tr('app.admin.inviteOnlyBody')}</p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={settings.inviteOnly}
                    aria-label={tr('app.admin.inviteOnly')}
                    className={`toggle${settings.inviteOnly ? ' on' : ''}`}
                    onClick={() =>
                      setSettings((prev) =>
                        prev ? { ...prev, inviteOnly: !prev.inviteOnly } : prev,
                      )
                    }
                  >
                    <span className="toggle-knob" />
                  </button>
                </div>
                <button
                  className="primary wide"
                  disabled={savingSettings}
                  onClick={() => void saveSettings()}
                >
                  {savingSettings ? tr('app.profile.saving') : tr('app.admin.saveSettings')}
                </button>
              </>
            )}
          </article>

          <article className="card stack">
            <h3>{tr('app.admin.healthTitle')}</h3>
            {health === null ? (
              <p className="muted small">{tr('app.admin.healthUnavailable')}</p>
            ) : (
              <>
                <div className="row center-row">
                  <span
                    className={`health-dot ${healthKind(health.status) === 'ok' ? 'ok' : healthKind(health.status) === 'down' ? 'down' : ''}`}
                    aria-hidden="true"
                  />
                  <strong className="grow left">{healthLabel(health.status)}</strong>
                  {health.version && <span className="muted small">v{health.version}</span>}
                </div>
                {health.checks.map((check) => (
                  <div key={check.name} className="health-row">
                    <span
                      className={`health-dot ${healthKind(check.status) === 'ok' ? 'ok' : healthKind(check.status) === 'down' ? 'down' : ''}`}
                      aria-hidden="true"
                    />
                    <span className="grow left">
                      {check.name}
                      {check.detail ? (
                        <span className="muted small block">{check.detail}</span>
                      ) : null}
                    </span>
                    <span className="muted small">{healthLabel(check.status)}</span>
                  </div>
                ))}
                {(health.uptimeSeconds !== null || health.timestamp) && (
                  <p className="muted small">
                    {health.uptimeSeconds !== null &&
                      `${tr('app.admin.healthUptime')}: ${formatUptime(health.uptimeSeconds)}`}
                    {health.uptimeSeconds !== null && health.timestamp ? ' • ' : ''}
                    {health.timestamp &&
                      `${tr('app.admin.healthCheckedAt')}: ${formatDate(locale, health.timestamp)}`}
                  </p>
                )}
              </>
            )}
          </article>

          <article className="card stack">
            <h3>{tr('app.admin.feedbackList')}</h3>
            {feedback.feedback.length === 0 ? (
              <p className="muted">{tr('app.admin.noFeedback')}</p>
            ) : (
              feedback.feedback.map((item) => (
                <div key={item.id} className="feedback-row">
                  <div className="row center-row">
                    <strong className="grow left ellipsis">{item.displayName ?? '—'}</strong>
                    <span className={`status-pill${item.status === 'NEW' ? ' fresh' : ''}`}>
                      {item.status === 'NEW' ? tr('app.admin.new') : tr('app.admin.read')}
                    </span>
                  </div>
                  <p className="muted small">
                    {tr(`app.feedback.cat.${item.category}`)}
                    {item.rating ? ` • ${'★'.repeat(item.rating)}` : ''}
                    {item.createdAt ? ` • ${formatDate(locale, item.createdAt)}` : ''}
                  </p>
                  <p>{item.message}</p>
                  {item.status === 'NEW' && (
                    <button
                      className="ghost"
                      disabled={marking === item.id}
                      onClick={() => void markRead(item.id)}
                    >
                      ✓ {tr('app.admin.markRead')}
                    </button>
                  )}
                </div>
              ))
            )}
          </article>
        </>
      )}
    </section>
  );
}
