import { useCallback, useEffect, useState } from 'react';
import { t } from '@loveverse/i18n';
import type { Locale } from '@loveverse/shared';
import {
  ApiError,
  announcementDismissKey,
  announcementText,
  formatVoiceBytes,
  profileCompletionPercent,
  shouldShowAnnouncement,
  type AdminFeedback,
  type AdminHealth,
  type Announcement,
  type AnnouncementInput,
  type ApiClient,
  type AuditLogEntry,
  type BetaSettings,
  type BetaStats,
  type DailyPicksStats,
  type FeedbackCategory,
  type InviteInfo,
  type ModerationFlags,
  type ModerationReport,
  type RateLimitStats,
  type AdminVoiceIntroReport,
  type ReferralStats,
  type StoriesStats,
  type VoiceIntroReportStatus,
  type VoiceIntroStats,
} from './api';
import { openTelegramLink } from './telegram';
import { AdminQuizSection } from './Quiz';
import { AdminVoicePlayer } from './Voice';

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

// ---- Announcement banner + profile completion reminder (Discover top) ----

export function AnnouncementBanner({ api, locale }: { api: ApiClient; locale: Locale }) {
  const tr = trOf(locale);
  const [announcement, setAnnouncement] = useState<Announcement | null>(null);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api
      .currentAnnouncement()
      .then((ann) => {
        if (cancelled || !ann) return;
        let wasDismissed = false;
        try {
          wasDismissed = localStorage.getItem(announcementDismissKey(ann.id)) === '1';
        } catch {
          // Storage unavailable (private mode): show it, dismiss is session-only.
        }
        if (shouldShowAnnouncement(ann, wasDismissed ? [ann.id] : [])) {
          setAnnouncement(ann);
        }
      })
      .catch(() => undefined); // 404/offline: no banner, never block Discover.
    return () => {
      cancelled = true;
    };
  }, [api]);

  if (!announcement || dismissed) return null;
  const { title, body } = announcementText(announcement, locale);
  if (!title && !body) return null;

  const dismiss = () => {
    setDismissed(true);
    try {
      localStorage.setItem(announcementDismissKey(announcement.id), '1');
    } catch {
      // Session-only dismissal is fine.
    }
  };

  return (
    <article className="card announcement-banner" role="status">
      <span className="announcement-icon" aria-hidden="true">
        📣
      </span>
      <div className="grow left">
        {title && <strong className="block">{title}</strong>}
        {body && <p className="muted small announcement-body">{body}</p>}
      </div>
      <button
        className="icon-btn announcement-dismiss"
        aria-label={tr('app.announcement.dismiss')}
        onClick={dismiss}
      >
        ✕
      </button>
    </article>
  );
}

export function ProfileCompletionBanner({
  api,
  locale,
  onEdit,
}: {
  api: ApiClient;
  locale: Locale;
  onEdit: () => void;
}) {
  const tr = trOf(locale);
  const [completion, setCompletion] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .getProfile()
      .then((profile) => {
        if (!cancelled) setCompletion(profileCompletionPercent(profile));
      })
      .catch((err: unknown) => {
        // No profile yet = 0% complete; other failures stay hidden.
        if (!cancelled && err instanceof ApiError && err.status === 404) setCompletion(0);
      });
    return () => {
      cancelled = true;
    };
  }, [api]);

  if (completion === null || completion >= 100) return null;
  return (
    <article className="card profile-reminder">
      <span className="announcement-icon" aria-hidden="true">
        ✨
      </span>
      <div className="grow left">
        <strong className="block">
          {tr('app.profile.reminderTitle').replace('{percent}', String(completion))}
        </strong>
        <p className="muted small announcement-body">{tr('app.profile.reminderBody')}</p>
        <div
          className="completion-bar reminder-bar"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={completion}
          aria-label={tr('app.profile.completion')}
        >
          <div className="completion-fill" style={{ width: `${completion}%` }} />
        </div>
      </div>
      <button className="primary reminder-cta" onClick={onEdit}>
        {tr('app.profile.reminderCta')}
      </button>
    </article>
  );
}

// ---- Admin sections: trend / moderation / flags / audit / rate / announcements ----

function ToggleRow({
  title,
  body,
  checked,
  onToggle,
}: {
  title: string;
  body: string;
  checked: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="settings-row">
      <div className="grow left">
        <strong className="block">{title}</strong>
        <p className="muted small">{body}</p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={title}
        className={`toggle${checked ? ' on' : ''}`}
        onClick={onToggle}
      >
        <span className="toggle-knob" />
      </button>
    </div>
  );
}

function TrendSection({
  tr,
  locale,
  trend,
}: {
  tr: Tr;
  locale: Locale;
  trend: { date: string; count: number }[];
}) {
  const days = trend.slice(-30);
  const max = Math.max(1, ...days.map((d) => d.count));
  return (
    <article className="card stack">
      <h3>{tr('app.admin.trendTitle')}</h3>
      {days.length === 0 ? (
        <p className="muted small">{tr('app.admin.trendEmpty')}</p>
      ) : (
        <div className="trend-list">
          {days.map((day) => (
            <div key={day.date} className="trend-row">
              <span className="muted small trend-date">{formatDate(locale, day.date)}</span>
              <span className="trend-track" aria-hidden="true">
                <span
                  className="trend-fill"
                  style={{ width: `${Math.max(day.count ? 4 : 0, (day.count / max) * 100)}%` }}
                />
              </span>
              <strong className="trend-count">{day.count}</strong>
            </div>
          ))}
        </div>
      )}
    </article>
  );
}

function reasonLabel(tr: Tr, reason: string): string {
  const key = `app.safety.reason.${reason.toLowerCase()}`;
  const label = tr(key);
  return label === key ? reason : label;
}

function ModerationSection({
  tr,
  locale,
  queue,
  busyId,
  onDismiss,
  onBanToggle,
}: {
  tr: Tr;
  locale: Locale;
  queue: ModerationReport[] | null;
  busyId: string | null;
  onDismiss: (report: ModerationReport) => void;
  onBanToggle: (userId: string, displayName: string | null, banned: boolean) => void;
}) {
  return (
    <article className="card stack">
      <h3>
        🚩 {tr('app.admin.moderationTitle')}
        {queue && queue.length > 0 ? ` (${queue.length})` : ''}
      </h3>
      {queue === null ? (
        <p className="muted small">{tr('app.admin.sectionUnavailable')}</p>
      ) : queue.length === 0 ? (
        <p className="muted">{tr('app.admin.moderationEmpty')}</p>
      ) : (
        queue.map((report) => (
          <div key={report.id} className="feedback-row">
            <div className="row center-row">
              <strong className="grow left ellipsis">
                {report.reported.displayName ?? report.reported.id ?? '—'}
              </strong>
              {report.reported.isBanned && (
                <span className="status-pill fresh">{tr('app.admin.bannedBadge')}</span>
              )}
              <span className="status-pill">{reasonLabel(tr, report.reason)}</span>
            </div>
            <p className="muted small">
              {tr('app.admin.reportedBy').replace('{name}', report.reporter.displayName ?? '—')}
              {report.createdAt ? ` • ${formatDate(locale, report.createdAt)}` : ''}
              {report.reportedReportCount > 1
                ? ` • ${tr('app.admin.reportsCount').replace(
                    '{count}',
                    String(report.reportedReportCount),
                  )}`
                : ''}
            </p>
            {report.details && <p>{report.details}</p>}
            <div className="row">
              <button
                className="ghost grow"
                disabled={busyId === report.id}
                onClick={() => onDismiss(report)}
              >
                ✓ {tr('app.admin.dismissReport')}
              </button>
              {report.reported.id && (
                <button
                  className={report.reported.isBanned ? 'ghost grow' : 'danger grow'}
                  disabled={busyId === report.id}
                  onClick={() =>
                    onBanToggle(
                      report.reported.id,
                      report.reported.displayName,
                      report.reported.isBanned,
                    )
                  }
                >
                  🚫{' '}
                  {report.reported.isBanned ? tr('app.admin.unbanUser') : tr('app.admin.banUser')}
                </button>
              )}
            </div>
          </div>
        ))
      )}
    </article>
  );
}

function FlagsSection({
  tr,
  flags,
  busyId,
  onBanToggle,
}: {
  tr: Tr;
  flags: ModerationFlags | null;
  busyId: string | null;
  onBanToggle: (userId: string, displayName: string | null, banned: boolean) => void;
}) {
  return (
    <article className="card stack">
      <h3>🛡️ {tr('app.admin.flagsTitle')}</h3>
      {flags === null ? (
        <p className="muted small">{tr('app.admin.sectionUnavailable')}</p>
      ) : (
        <>
          {(flags.rapidRegistrations !== null || flags.newAccountsNoProfile !== null) && (
            <div className="stat-grid">
              {flags.rapidRegistrations !== null && (
                <div className="card stat-card">
                  <span className="stat-icon">⚡</span>
                  <strong className="stat-value">{flags.rapidRegistrations}</strong>
                  <span className="muted small">{tr('app.admin.rapidRegistrations')}</span>
                </div>
              )}
              {flags.newAccountsNoProfile !== null && (
                <div className="card stat-card">
                  <span className="stat-icon">👤</span>
                  <strong className="stat-value">{flags.newAccountsNoProfile}</strong>
                  <span className="muted small">{tr('app.admin.newAccountsNoProfile')}</span>
                </div>
              )}
            </div>
          )}
          {flags.flaggedUsers.length === 0 ? (
            <p className="muted">{tr('app.admin.flagsEmpty')}</p>
          ) : (
            flags.flaggedUsers.map((user) => (
              <div key={user.id} className="feedback-row">
                <div className="row center-row">
                  <strong className="grow left ellipsis">{user.displayName ?? user.id}</strong>
                  {user.isBanned && (
                    <span className="status-pill fresh">{tr('app.admin.bannedBadge')}</span>
                  )}
                  <span className="status-pill">
                    {tr('app.admin.reportsCount').replace('{count}', String(user.reportCount))}
                  </span>
                </div>
                {user.reasons.length > 0 && (
                  <p className="muted small">
                    {user.reasons.map((r) => reasonLabel(tr, r)).join(' • ')}
                  </p>
                )}
                <button
                  className={user.isBanned ? 'ghost' : 'danger'}
                  disabled={busyId === user.id}
                  onClick={() => onBanToggle(user.id, user.displayName, user.isBanned)}
                >
                  🚫 {user.isBanned ? tr('app.admin.unbanUser') : tr('app.admin.banUser')}
                </button>
              </div>
            ))
          )}
        </>
      )}
    </article>
  );
}

function AuditSection({
  tr,
  locale,
  logs,
}: {
  tr: Tr;
  locale: Locale;
  logs: AuditLogEntry[] | null;
}) {
  return (
    <article className="card stack">
      <h3>🧾 {tr('app.admin.auditTitle')}</h3>
      {logs === null ? (
        <p className="muted small">{tr('app.admin.sectionUnavailable')}</p>
      ) : logs.length === 0 ? (
        <p className="muted">{tr('app.admin.auditEmpty')}</p>
      ) : (
        logs.slice(0, 20).map((log) => (
          <div key={log.id} className="health-row">
            <span className="grow left">
              <strong>{log.action}</strong>
              {(log.targetType || log.targetId) && (
                <span className="muted small block">
                  {[log.targetType, log.targetId].filter(Boolean).join(' • ')}
                </span>
              )}
              {log.adminLabel && <span className="muted small block">{log.adminLabel}</span>}
            </span>
            {log.createdAt && (
              <span className="muted small">{formatDate(locale, log.createdAt)}</span>
            )}
          </div>
        ))
      )}
    </article>
  );
}

function RateLimitSection({
  tr,
  locale,
  rate,
}: {
  tr: Tr;
  locale: Locale;
  rate: RateLimitStats | null;
}) {
  return (
    <article className="card stack">
      <h3>⏱️ {tr('app.admin.rateTitle')}</h3>
      {rate === null ? (
        <p className="muted small">{tr('app.admin.sectionUnavailable')}</p>
      ) : (
        <>
          <p>
            <strong>{rate.total429}</strong>{' '}
            <span className="muted small">{tr('app.admin.rateTotal')}</span>
            {rate.since && (
              <span className="muted small block">
                {tr('app.admin.rateSince').replace('{date}', formatDate(locale, rate.since))}
              </span>
            )}
          </p>
          {rate.byRoute.length === 0 ? (
            <p className="muted">{tr('app.admin.rateEmpty')}</p>
          ) : (
            rate.byRoute.slice(0, 15).map((entry) => (
              <div key={entry.route} className="health-row">
                <span className="grow left ellipsis">{entry.route}</span>
                <strong>{entry.count}</strong>
              </div>
            ))
          )}
        </>
      )}
    </article>
  );
}

const EMPTY_ANNOUNCEMENT_FORM: AnnouncementInput = {
  titleMy: '',
  bodyMy: '',
  titleEn: '',
  bodyEn: '',
  published: false,
};

function AnnouncementManager({
  api,
  locale,
  notify,
  items,
  onChange,
}: {
  api: ApiClient;
  locale: Locale;
  notify: (msg: string) => void;
  items: Announcement[] | null;
  onChange: (items: Announcement[]) => void;
}) {
  const tr = trOf(locale);
  const [form, setForm] = useState<AnnouncementInput>(EMPTY_ANNOUNCEMENT_FORM);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const set = (key: keyof AnnouncementInput) => (e: { target: { value: string } }) =>
    setForm((prev) => ({ ...prev, [key]: e.target.value }));

  const reset = () => {
    setForm(EMPTY_ANNOUNCEMENT_FORM);
    setEditingId(null);
  };

  const reload = async () => {
    try {
      onChange(await api.adminAnnouncements());
    } catch {
      // Keep the current list; the save/delete already succeeded or failed loudly.
    }
  };

  const submit = async () => {
    const input: AnnouncementInput = {
      titleMy: form.titleMy.trim(),
      bodyMy: form.bodyMy.trim(),
      titleEn: form.titleEn.trim(),
      bodyEn: form.bodyEn.trim(),
      published: form.published,
    };
    if (!((input.titleMy && input.bodyMy) || (input.titleEn && input.bodyEn))) {
      notify(tr('app.admin.announceRequired'));
      return;
    }
    setBusy(true);
    try {
      if (editingId) await api.updateAnnouncement(editingId, input);
      else await api.createAnnouncement(input);
      notify(tr('app.admin.announceSaved'));
      reset();
      await reload();
    } catch {
      notify(tr('app.common.actionFailed'));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (ann: Announcement) => {
    if (!window.confirm(tr('app.admin.confirmDeleteAnnouncement'))) return;
    setBusy(true);
    try {
      await api.deleteAnnouncement(ann.id);
      notify(tr('app.admin.announceDeleted'));
      if (editingId === ann.id) reset();
      onChange((items ?? []).filter((a) => a.id !== ann.id));
    } catch {
      notify(tr('app.common.actionFailed'));
    } finally {
      setBusy(false);
    }
  };

  const startEdit = (ann: Announcement) => {
    setEditingId(ann.id);
    setForm({
      titleMy: ann.titleMy ?? '',
      bodyMy: ann.bodyMy ?? '',
      titleEn: ann.titleEn ?? '',
      bodyEn: ann.bodyEn ?? '',
      published: ann.published,
    });
  };

  return (
    <article className="card stack">
      <h3>📣 {tr('app.admin.announceTitle')}</h3>
      {items === null ? (
        <p className="muted small">{tr('app.admin.sectionUnavailable')}</p>
      ) : (
        <>
          {items.length === 0 ? (
            <p className="muted">{tr('app.admin.announceEmpty')}</p>
          ) : (
            items.map((ann) => {
              const text = announcementText(ann, locale);
              return (
                <div key={ann.id} className="feedback-row">
                  <div className="row center-row">
                    <strong className="grow left ellipsis">{text.title || '—'}</strong>
                    <span className={`status-pill${ann.published ? ' fresh' : ''}`}>
                      {ann.published ? tr('app.admin.announceLive') : tr('app.admin.announceDraft')}
                    </span>
                  </div>
                  {text.body && <p className="muted small">{text.body}</p>}
                  <div className="row">
                    <button className="ghost grow" disabled={busy} onClick={() => startEdit(ann)}>
                      ✏️ {tr('app.admin.announceEdit')}
                    </button>
                    <button
                      className="ghost danger-outline grow"
                      disabled={busy}
                      onClick={() => void remove(ann)}
                    >
                      🗑️ {tr('app.admin.announceDelete')}
                    </button>
                  </div>
                </div>
              );
            })
          )}
          <label className="field">
            {tr('app.admin.announceTitleMy')}
            <input maxLength={200} value={form.titleMy} onChange={set('titleMy')} />
          </label>
          <label className="field">
            {tr('app.admin.announceBodyMy')}
            <textarea rows={3} maxLength={1000} value={form.bodyMy} onChange={set('bodyMy')} />
          </label>
          <label className="field">
            {tr('app.admin.announceTitleEn')}
            <input maxLength={200} value={form.titleEn} onChange={set('titleEn')} />
          </label>
          <label className="field">
            {tr('app.admin.announceBodyEn')}
            <textarea rows={3} maxLength={1000} value={form.bodyEn} onChange={set('bodyEn')} />
          </label>
          <ToggleRow
            title={tr('app.admin.announcePublished')}
            body={tr('app.admin.announceLive')}
            checked={form.published}
            onToggle={() => setForm((prev) => ({ ...prev, published: !prev.published }))}
          />
          <div className="row">
            {editingId && (
              <button className="ghost grow" disabled={busy} onClick={reset}>
                {tr('app.common.cancel')}
              </button>
            )}
            <button className="primary grow" disabled={busy} onClick={() => void submit()}>
              {editingId ? tr('app.admin.announceSave') : tr('app.admin.announceCreate')}
            </button>
          </div>
        </>
      )}
    </article>
  );
}

// ---- Admin voice intros: stats + reported intros (play / remove) ----

const VOICE_REPORT_FILTERS: (VoiceIntroReportStatus | '')[] = [
  '',
  'OPEN',
  'REVIEWED',
  'RESOLVED',
  'DISMISSED',
];

function voiceReportStatusLabel(tr: Tr, status: string): string {
  const key = `voice.admin.status${status.charAt(0)}${status.slice(1).toLowerCase()}`;
  const label = tr(key);
  return label === key ? status : label;
}

function VoiceIntroAdminSection({
  api,
  locale,
  notify,
}: {
  api: ApiClient;
  locale: Locale;
  notify: (msg: string) => void;
}) {
  const tr = trOf(locale);
  const [stats, setStats] = useState<VoiceIntroStats | null>(null);
  const [reports, setReports] = useState<AdminVoiceIntroReport[] | null>(null);
  const [filter, setFilter] = useState<VoiceIntroReportStatus | ''>('');
  const [loadingReports, setLoadingReports] = useState(true);
  const [removingUserId, setRemovingUserId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .adminVoiceIntroStats()
      .then((s) => {
        if (!cancelled) setStats(s);
      })
      .catch(() => undefined); // Section shows "unavailable", dashboard lives on.
    return () => {
      cancelled = true;
    };
  }, [api]);

  const loadReports = useCallback(
    async (status: VoiceIntroReportStatus | '') => {
      setLoadingReports(true);
      try {
        setReports(await api.adminVoiceIntroReports(status || undefined));
      } catch {
        setReports(null);
      } finally {
        setLoadingReports(false);
      }
    },
    [api],
  );

  useEffect(() => {
    void loadReports(filter);
  }, [filter, loadReports]);

  /** Mark every report about this user's (now gone) intro as no longer current. */
  const markGone = (userId: string) => {
    setReports((prev) =>
      prev
        ? prev.map((r) =>
            r.reported.id === userId && r.isCurrentIntro
              ? {
                  ...r,
                  isCurrentIntro: false,
                  voiceIntroId: null,
                  durationSec: null,
                  contentType: null,
                  reported: { ...r.reported, hasVoiceIntro: false },
                }
              : r,
          )
        : prev,
    );
    setStats((prev) =>
      prev
        ? {
            ...prev,
            total: prev.total === null ? null : Math.max(0, prev.total - 1),
            users: prev.users === null ? null : Math.max(0, prev.users - 1),
          }
        : prev,
    );
  };

  const remove = async (report: AdminVoiceIntroReport) => {
    const userId = report.reported.id;
    if (removingUserId) return;
    if (
      !window.confirm(
        tr('voice.admin.confirmRemove').replace('{name}', report.reported.displayName ?? userId),
      )
    ) {
      return;
    }
    setRemovingUserId(userId);
    try {
      await api.adminDeleteVoiceIntro(userId);
      markGone(userId);
      notify(tr('voice.admin.removed'));
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        // Already replaced/removed between load and tap.
        markGone(userId);
        notify(tr('voice.admin.alreadyGone'));
      } else {
        notify(tr('app.common.actionFailed'));
      }
    } finally {
      setRemovingUserId(null);
    }
  };

  const tiles: { icon: string; value: string; label: string }[] = [];
  if (stats) {
    if (stats.total !== null)
      tiles.push({ icon: '🎙️', value: String(stats.total), label: tr('voice.admin.total') });
    if (stats.users !== null)
      tiles.push({ icon: '👥', value: String(stats.users), label: tr('voice.admin.users') });
    if (stats.uploadsLast24h !== null)
      tiles.push({
        icon: '🌱',
        value: String(stats.uploadsLast24h),
        label: tr('voice.admin.uploadsLast24h'),
      });
    if (stats.averageDurationSec !== null)
      tiles.push({
        icon: '⏱️',
        value: tr('voice.admin.seconds').replace(
          '{count}',
          String(Math.round(stats.averageDurationSec * 10) / 10),
        ),
        label: tr('voice.admin.avgDuration'),
      });
    if (stats.totalSizeBytes !== null)
      tiles.push({
        icon: '🗄️',
        value: formatVoiceBytes(stats.totalSizeBytes),
        label: tr('voice.admin.totalSize'),
      });
    if (stats.reports !== null)
      tiles.push({ icon: '🚩', value: String(stats.reports), label: tr('voice.admin.reports') });
    if (stats.openReports !== null)
      tiles.push({
        icon: '🔓',
        value: String(stats.openReports),
        label: tr('voice.admin.openReports'),
      });
  }

  return (
    <article className="card stack">
      <h3>🎙️ {tr('voice.admin.title')}</h3>
      {tiles.length === 0 ? (
        <p className="muted small">{tr('voice.admin.unavailable')}</p>
      ) : (
        <>
          <StatGrid items={tiles} />
          {stats && stats.byContentType.length > 0 && (
            <p className="muted small">
              {tr('voice.admin.byContentType')}:{' '}
              {stats.byContentType.map((row) => `${row.contentType} × ${row.count}`).join(' • ')}
            </p>
          )}
        </>
      )}

      <h3>
        🚩 {tr('voice.admin.reportsTitle')}
        {reports && reports.length > 0 ? ` (${reports.length})` : ''}
      </h3>
      <div className="chips" role="group" aria-label={tr('voice.admin.reportsTitle')}>
        {VOICE_REPORT_FILTERS.map((status) => (
          <button
            key={status || 'all'}
            type="button"
            aria-pressed={filter === status}
            className={`chip chip-btn${filter === status ? ' active' : ''}`}
            onClick={() => setFilter(status)}
          >
            {status ? voiceReportStatusLabel(tr, status) : tr('voice.admin.filterAll')}
          </button>
        ))}
      </div>
      {loadingReports ? (
        <p className="muted small" aria-busy="true">
          {tr('app.loading')}
        </p>
      ) : reports === null ? (
        <p className="muted small">{tr('voice.admin.reportsUnavailable')}</p>
      ) : reports.length === 0 ? (
        <p className="muted">{tr('voice.admin.reportsEmpty')}</p>
      ) : (
        reports.map((report) => (
          <div key={report.id} className="feedback-row">
            <div className="row center-row">
              <strong className="grow left ellipsis">
                {report.reported.displayName ?? report.reported.id}
              </strong>
              <span className={`status-pill${report.status === 'OPEN' ? ' fresh' : ''}`}>
                {voiceReportStatusLabel(tr, report.status)}
              </span>
              <span className="status-pill">{reasonLabel(tr, report.reason)}</span>
            </div>
            <p className="muted small">
              {tr('app.admin.reportedBy').replace('{name}', report.reporter.displayName ?? '—')}
              {report.createdAt ? ` • ${formatDate(locale, report.createdAt)}` : ''}
              {report.contentType ? ` • ${report.contentType}` : ''}
            </p>
            {report.details && <p>{report.details}</p>}
            {report.isCurrentIntro ? (
              <>
                <AdminVoicePlayer
                  api={api}
                  locale={locale}
                  userId={report.reported.id}
                  durationSec={report.durationSec}
                />
                <button
                  className="danger"
                  disabled={removingUserId === report.reported.id}
                  onClick={() => void remove(report)}
                >
                  🗑️{' '}
                  {removingUserId === report.reported.id
                    ? tr('voice.admin.removing')
                    : tr('voice.admin.remove')}
                </button>
              </>
            ) : (
              <p className="muted small">{tr('voice.admin.alreadyGone')}</p>
            )}
          </div>
        ))
      )}
    </article>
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
  const [dailyLimitInput, setDailyLimitInput] = useState('');
  const [dailyStats, setDailyStats] = useState<DailyPicksStats | null>(null);
  const [storiesStats, setStoriesStats] = useState<StoriesStats | null>(null);
  const [health, setHealth] = useState<AdminHealth | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [marking, setMarking] = useState<string | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);
  const [queue, setQueue] = useState<ModerationReport[] | null>(null);
  const [flags, setFlags] = useState<ModerationFlags | null>(null);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[] | null>(null);
  const [rateLimits, setRateLimits] = useState<RateLimitStats | null>(null);
  const [announcements, setAnnouncements] = useState<Announcement[] | null>(null);
  const [moderating, setModerating] = useState<string | null>(null);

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
    const [
      settingsResult,
      healthResult,
      queueResult,
      flagsResult,
      auditResult,
      rateResult,
      announcementsResult,
      dailyStatsResult,
      storiesStatsResult,
    ] = await Promise.allSettled([
      api.adminBetaSettings(),
      api.adminHealth(),
      api.adminModerationQueue(),
      api.adminModerationFlags(),
      api.adminAuditLogs(),
      api.adminRateLimits(),
      api.adminAnnouncements(),
      api.adminDailyPicksStats(),
      api.adminStoriesStats(),
    ]);
    setQueue(queueResult.status === 'fulfilled' ? queueResult.value : null);
    setFlags(flagsResult.status === 'fulfilled' ? flagsResult.value : null);
    setAuditLogs(auditResult.status === 'fulfilled' ? auditResult.value : null);
    setRateLimits(rateResult.status === 'fulfilled' ? rateResult.value : null);
    setAnnouncements(announcementsResult.status === 'fulfilled' ? announcementsResult.value : null);
    setDailyStats(dailyStatsResult.status === 'fulfilled' ? dailyStatsResult.value : null);
    setStoriesStats(storiesStatsResult.status === 'fulfilled' ? storiesStatsResult.value : null);
    if (settingsResult.status === 'fulfilled') {
      setSettings(settingsResult.value);
      setMaxUsersInput(
        settingsResult.value.maxUsers === null ? '' : String(settingsResult.value.maxUsers),
      );
      setDailyLimitInput(
        settingsResult.value.dailyPicksLimit === null
          ? ''
          : String(settingsResult.value.dailyPicksLimit),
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
    const dailyTrimmed = dailyLimitInput.trim();
    const dailyPicksLimit = dailyTrimmed === '' ? undefined : Number(dailyTrimmed);
    if (
      dailyPicksLimit !== undefined &&
      (!Number.isInteger(dailyPicksLimit) || dailyPicksLimit < 1 || dailyPicksLimit > 20)
    ) {
      notify(tr('dailyPicks.admin.limitInvalid'));
      return;
    }
    if (!settings.maintenanceMessageMy.trim() || !settings.maintenanceMessageEn.trim()) {
      notify(tr('app.admin.maintenanceInvalid'));
      return;
    }
    setSavingSettings(true);
    try {
      const saved = await api.updateAdminBetaSettings({
        maxUsers,
        inviteOnly: settings.inviteOnly,
        registrationOpen: settings.registrationOpen,
        maintenanceMode: settings.maintenanceMode,
        maintenanceMessageMy: settings.maintenanceMessageMy.trim(),
        maintenanceMessageEn: settings.maintenanceMessageEn.trim(),
        ...(dailyPicksLimit !== undefined ? { dailyPicksLimit } : {}),
      });
      setSettings(saved);
      setMaxUsersInput(saved.maxUsers === null ? '' : String(saved.maxUsers));
      // Keep the typed value if an older API does not echo the limit back.
      setDailyLimitInput(
        saved.dailyPicksLimit === null ? dailyTrimmed : String(saved.dailyPicksLimit),
      );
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

  const dismissReport = async (report: ModerationReport) => {
    setModerating(report.id);
    try {
      await api.dismissReport(report.id);
      setQueue((prev) => (prev ? prev.filter((r) => r.id !== report.id) : prev));
      setStats((prev) =>
        prev ? { ...prev, reportsOpen: Math.max(0, prev.reportsOpen - 1) } : prev,
      );
      notify(tr('app.admin.reportDismissed'));
    } catch {
      notify(tr('app.common.actionFailed'));
    } finally {
      setModerating(null);
    }
  };

  const banToggle = async (userId: string, displayName: string | null, banned: boolean) => {
    if (
      !banned &&
      !window.confirm(tr('app.admin.confirmBan').replace('{name}', displayName ?? userId))
    ) {
      return;
    }
    setModerating(userId);
    try {
      if (banned) await api.unbanUser(userId);
      else await api.banUser(userId);
      setQueue((prev) =>
        prev
          ? prev.map((r) =>
              r.reported.id === userId
                ? { ...r, reported: { ...r.reported, isBanned: !banned } }
                : r,
            )
          : prev,
      );
      setFlags((prev) =>
        prev
          ? {
              ...prev,
              flaggedUsers: prev.flaggedUsers.map((u) =>
                u.id === userId ? { ...u, isBanned: !banned } : u,
              ),
            }
          : prev,
      );
      notify(tr(banned ? 'app.admin.userUnbanned' : 'app.admin.userBanned'));
    } catch {
      notify(tr('app.common.actionFailed'));
    } finally {
      setModerating(null);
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
              ...(stats.mau !== null
                ? [{ icon: '🌙', value: String(stats.mau), label: tr('app.admin.mau') }]
                : []),
              ...(stats.retention?.d1
                ? [
                    {
                      icon: '🔁',
                      value: `${pct(stats.retention.d1.rate)} (${stats.retention.d1.retained}/${stats.retention.d1.cohort})`,
                      label: tr('app.admin.retentionD1'),
                    },
                  ]
                : []),
              ...(stats.retention?.d7
                ? [
                    {
                      icon: '🔂',
                      value: `${pct(stats.retention.d7.rate)} (${stats.retention.d7.retained}/${stats.retention.d7.cohort})`,
                      label: tr('app.admin.retentionD7'),
                    },
                  ]
                : []),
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

          {stats.registrationsTrend.length > 0 && (
            <TrendSection tr={tr} locale={locale} trend={stats.registrationsTrend} />
          )}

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
                <label className="field">
                  {tr('dailyPicks.admin.limit')}
                  <input
                    inputMode="numeric"
                    value={dailyLimitInput}
                    placeholder={tr('dailyPicks.admin.limitPlaceholder')}
                    onChange={(e) => setDailyLimitInput(e.target.value)}
                  />
                  <span className="muted small">{tr('dailyPicks.admin.limitHint')}</span>
                </label>
                <ToggleRow
                  title={tr('app.admin.registrationOpen')}
                  body={tr('app.admin.registrationOpenBody')}
                  checked={settings.registrationOpen}
                  onToggle={() =>
                    setSettings((prev) =>
                      prev ? { ...prev, registrationOpen: !prev.registrationOpen } : prev,
                    )
                  }
                />
                <ToggleRow
                  title={tr('app.admin.inviteOnly')}
                  body={tr('app.admin.inviteOnlyBody')}
                  checked={settings.inviteOnly}
                  onToggle={() =>
                    setSettings((prev) => (prev ? { ...prev, inviteOnly: !prev.inviteOnly } : prev))
                  }
                />
                <ToggleRow
                  title={`🔧 ${tr('app.admin.maintenance')}`}
                  body={tr('app.admin.maintenanceBody')}
                  checked={settings.maintenanceMode}
                  onToggle={() =>
                    setSettings((prev) =>
                      prev ? { ...prev, maintenanceMode: !prev.maintenanceMode } : prev,
                    )
                  }
                />
                <label className="field">
                  {tr('app.admin.maintenanceMessageMy')}
                  <textarea
                    rows={4}
                    maxLength={2000}
                    value={settings.maintenanceMessageMy}
                    onChange={(e) =>
                      setSettings((prev) =>
                        prev ? { ...prev, maintenanceMessageMy: e.target.value } : prev,
                      )
                    }
                  />
                </label>
                <label className="field">
                  {tr('app.admin.maintenanceMessageEn')}
                  <textarea
                    rows={4}
                    maxLength={2000}
                    value={settings.maintenanceMessageEn}
                    onChange={(e) =>
                      setSettings((prev) =>
                        prev ? { ...prev, maintenanceMessageEn: e.target.value } : prev,
                      )
                    }
                  />
                </label>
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
            <h3>⭐ {tr('dailyPicks.admin.title')}</h3>
            {dailyStats === null || Object.values(dailyStats).every((v) => v === null) ? (
              <p className="muted small">{tr('dailyPicks.admin.unavailable')}</p>
            ) : (
              <StatGrid
                items={[
                  ...(dailyStats.generatedToday !== null
                    ? [
                        {
                          icon: '⭐',
                          value: String(dailyStats.generatedToday),
                          label: tr('dailyPicks.admin.generatedToday'),
                        },
                      ]
                    : []),
                  ...(dailyStats.usersWithPicks !== null
                    ? [
                        {
                          icon: '👥',
                          value: String(dailyStats.usersWithPicks),
                          label: tr('dailyPicks.admin.usersWithPicks'),
                        },
                      ]
                    : []),
                  ...(dailyStats.totalPicks !== null
                    ? [
                        {
                          icon: '🗂️',
                          value: String(dailyStats.totalPicks),
                          label: tr('dailyPicks.admin.totalPicks'),
                        },
                      ]
                    : []),
                  ...(dailyStats.acted !== null
                    ? [
                        {
                          icon: '👆',
                          value: String(dailyStats.acted),
                          label: tr('dailyPicks.admin.acted'),
                        },
                      ]
                    : []),
                  ...(dailyStats.likes !== null
                    ? [
                        {
                          icon: '♥️',
                          value: String(dailyStats.likes),
                          label: tr('dailyPicks.admin.likes'),
                        },
                      ]
                    : []),
                  ...(dailyStats.superLikes !== null
                    ? [
                        {
                          icon: '★',
                          value: String(dailyStats.superLikes),
                          label: tr('dailyPicks.admin.superLikes'),
                        },
                      ]
                    : []),
                  ...(dailyStats.passes !== null
                    ? [
                        {
                          icon: '✕',
                          value: String(dailyStats.passes),
                          label: tr('dailyPicks.admin.passes'),
                        },
                      ]
                    : []),
                  ...(dailyStats.matches !== null
                    ? [
                        {
                          icon: '💘',
                          value: String(dailyStats.matches),
                          label: tr('dailyPicks.admin.matches'),
                        },
                      ]
                    : []),
                  ...(dailyStats.actionRate !== null
                    ? [
                        {
                          icon: '📈',
                          value: pct(dailyStats.actionRate),
                          label: tr('dailyPicks.admin.actionRate'),
                        },
                      ]
                    : []),
                  ...(dailyStats.matchRate !== null
                    ? [
                        {
                          icon: '💞',
                          value: pct(dailyStats.matchRate),
                          label: tr('dailyPicks.admin.matchRate'),
                        },
                      ]
                    : []),
                  ...(dailyStats.limit !== null
                    ? [
                        {
                          icon: '🔢',
                          value: String(dailyStats.limit),
                          label: tr('dailyPicks.admin.limit'),
                        },
                      ]
                    : []),
                ]}
              />
            )}
          </article>

          <article className="card stack">
            <h3>✨ {tr('stories.admin.title')}</h3>
            {storiesStats === null || Object.values(storiesStats).every((v) => v === null) ? (
              <p className="muted small">{tr('stories.admin.unavailable')}</p>
            ) : (
              <StatGrid
                items={[
                  ...(storiesStats.active !== null
                    ? [
                        {
                          icon: '✨',
                          value: String(storiesStats.active),
                          label: tr('stories.admin.active'),
                        },
                      ]
                    : []),
                  ...(storiesStats.today !== null
                    ? [
                        {
                          icon: '🌱',
                          value: String(storiesStats.today),
                          label: tr('stories.admin.today'),
                        },
                      ]
                    : []),
                  ...(storiesStats.total !== null
                    ? [
                        {
                          icon: '🗂️',
                          value: String(storiesStats.total),
                          label: tr('stories.admin.total'),
                        },
                      ]
                    : []),
                  ...(storiesStats.photo !== null
                    ? [
                        {
                          icon: '📸',
                          value: String(storiesStats.photo),
                          label: tr('stories.admin.photo'),
                        },
                      ]
                    : []),
                  ...(storiesStats.text !== null
                    ? [
                        {
                          icon: '✏️',
                          value: String(storiesStats.text),
                          label: tr('stories.admin.text'),
                        },
                      ]
                    : []),
                  ...(storiesStats.views !== null
                    ? [
                        {
                          icon: '👁',
                          value: String(storiesStats.views),
                          label: tr('stories.admin.views'),
                        },
                      ]
                    : []),
                  ...(storiesStats.reactions !== null
                    ? [
                        {
                          icon: '♥️',
                          value: String(storiesStats.reactions),
                          label: tr('stories.admin.reactions'),
                        },
                      ]
                    : []),
                  ...(storiesStats.authors !== null
                    ? [
                        {
                          icon: '👥',
                          value: String(storiesStats.authors),
                          label: tr('stories.admin.authors'),
                        },
                      ]
                    : []),
                  ...(storiesStats.reports !== null
                    ? [
                        {
                          icon: '🚩',
                          value: String(storiesStats.reports),
                          label: tr('stories.admin.reports'),
                        },
                      ]
                    : []),
                ]}
              />
            )}
          </article>

          <AdminQuizSection api={api} locale={locale} notify={notify} />

          <VoiceIntroAdminSection api={api} locale={locale} notify={notify} />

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

          <ModerationSection
            tr={tr}
            locale={locale}
            queue={queue}
            busyId={moderating}
            onDismiss={(report) => void dismissReport(report)}
            onBanToggle={(id, name, banned) => void banToggle(id, name, banned)}
          />

          <FlagsSection
            tr={tr}
            flags={flags}
            busyId={moderating}
            onBanToggle={(id, name, banned) => void banToggle(id, name, banned)}
          />

          <AnnouncementManager
            api={api}
            locale={locale}
            notify={notify}
            items={announcements}
            onChange={setAnnouncements}
          />

          <RateLimitSection tr={tr} locale={locale} rate={rateLimits} />

          <AuditSection tr={tr} locale={locale} logs={auditLogs} />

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
