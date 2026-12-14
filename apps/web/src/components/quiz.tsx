'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  QUIZ_CATEGORIES,
  authClient,
  cleanQuizAnswers,
  firstUnansweredQuizIndex,
  isQuizComplete,
  quizAnsweredCount,
  quizProgressPercent,
  toggleQuizAnswer,
  type QuizAnswers,
  type QuizCompatibility,
  type QuizMe,
  type QuizQuestion,
} from '../lib/auth';
import { useSite } from './providers';

/** Localized category name; unknown categories fall back to a readable label. */
export function quizCategoryLabel(t: (key: string) => string, category: string): string {
  const key = `quiz.category.${category.toUpperCase()}`;
  const label = t(key);
  return label === key ? category.replace(/_/g, ' ') : label;
}

/** "💞 87%" badge; render only when a real score exists (never fake one). */
export function CompatibilityBadge({
  score,
  onClick,
  className = '',
}: {
  score: number;
  onClick: () => void;
  className?: string;
}) {
  const { t } = useSite();
  return (
    <button
      type="button"
      className={`compat-badge ${className}`}
      aria-label={t('quiz.compatibility.view')}
      onClick={onClick}
    >
      {t('quiz.compatibility.badge').replace('{score}', String(Math.round(score)))}
    </button>
  );
}

/**
 * Banner shown on Daily Picks only while the signed-in user's quiz is
 * incomplete (GET /quiz/me; hidden on failure, and no score is invented).
 */
export function QuizCtaBanner() {
  const { t, user, authReady } = useSite();
  const [show, setShow] = useState(false);
  useEffect(() => {
    if (!authReady || !user) return;
    let cancelled = false;
    authClient
      .quizMe()
      .then((me) => {
        if (!cancelled) setShow(!me.completedAt && me.totalQuestions > 0);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [authReady, user]);
  if (!show) return null;
  return (
    <div className="glass-card wide-card quiz-cta">
      <div>
        <h3>{t('quiz.ctaTitle')}</h3>
        <p className="muted">{t('quiz.ctaBody')}</p>
      </div>
      <Link className="btn btn-primary" href="/quiz/">
        {t('quiz.takeQuiz')}
      </Link>
    </div>
  );
}

/** Category breakdown modal (GET /quiz/compatibility/:userId). */
export function CompatibilityModal({
  userId,
  name,
  onClose,
}: {
  userId: string;
  name: string | null;
  onClose: () => void;
}) {
  const { t } = useSite();
  const [data, setData] = useState<QuizCompatibility | null>(null);
  const [error, setError] = useState(false);

  const load = useCallback(async () => {
    setError(false);
    setData(null);
    try {
      setData(await authClient.quizCompatibility(userId));
    } catch {
      setError(true);
    }
  }, [userId]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label={t('quiz.compatibility.title')}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sheet-head">
          <h3>
            💞 {t('quiz.compatibility.title')}
            {name ? <span className="muted"> · {name}</span> : null}
          </h3>
          <button
            type="button"
            className="icon-btn"
            aria-label={t('app.common.close')}
            onClick={onClose}
          >
            ✕
          </button>
        </div>

        {error ? (
          <>
            <p className="muted">{t('quiz.compatibility.loadFailed')}</p>
            <button type="button" className="btn btn-primary" onClick={() => void load()}>
              {t('app.retry')}
            </button>
          </>
        ) : data === null ? (
          <p className="muted" aria-busy="true">
            {t('web.common.loading')}
          </p>
        ) : !data.available ? (
          <>
            <h3>{t('quiz.compatibility.unavailableTitle')}</h3>
            <p className="muted">{t('quiz.compatibility.unavailableBody')}</p>
            <Link className="btn btn-primary" href="/quiz/" onClick={onClose}>
              💞 {t('quiz.takeQuiz')}
            </Link>
          </>
        ) : (
          <>
            <p className="compat-overall">
              {t('quiz.compatibility.overall').replace('{score}', String(data.score))}
            </p>
            <div className="quiz-stack">
              {data.categories.map((c) => (
                <div key={c.category} className="compat-row">
                  <div className="compat-row-head">
                    <span>{quizCategoryLabel(t, c.category)}</span>
                    <strong>{c.score}%</strong>
                  </div>
                  <div
                    className="quiz-progress-track"
                    role="progressbar"
                    aria-valuenow={c.score}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label={quizCategoryLabel(t, c.category)}
                  >
                    <span style={{ width: `${c.score}%` }} />
                  </div>
                </div>
              ))}
            </div>
            {data.strengths.length > 0 && (
              <div>
                <h3>✨ {t('quiz.compatibility.strengths')}</h3>
                <div className="quiz-chips">
                  {data.strengths.map((category) => (
                    <span key={category} className="quiz-chip compat-chip-good">
                      {quizCategoryLabel(t, category)}
                    </span>
                  ))}
                </div>
              </div>
            )}
            {data.differences.length > 0 && (
              <div>
                <h3>🌙 {t('quiz.compatibility.differences')}</h3>
                <div className="quiz-chips">
                  {data.differences.map((category) => (
                    <span key={category} className="quiz-chip">
                      {quizCategoryLabel(t, category)}
                    </span>
                  ))}
                </div>
              </div>
            )}
            <p className="muted small">{t('quiz.disclaimer')}</p>
          </>
        )}
        <button type="button" className="btn btn-ghost" onClick={onClose}>
          {t('app.common.close')}
        </button>
      </div>
    </div>
  );
}

function LoggedOutView() {
  const { t } = useSite();
  return (
    <div className="glass-card wide-card quiz-hero">
      <p className="card-icon" aria-hidden="true">
        💞
      </p>
      <h2>{t('quiz.loginTitle')}</h2>
      <p className="muted">{t('quiz.loginBody')}</p>
      <div className="quiz-chips quiz-chips-center">
        {QUIZ_CATEGORIES.map((category) => (
          <span key={category} className="quiz-chip">
            {quizCategoryLabel(t, category)}
          </span>
        ))}
      </div>
      <p className="muted small">{t('quiz.disclaimer')}</p>
      <div className="cta-row">
        <Link className="btn btn-primary btn-large" href="/login/">
          {t('quiz.loginCta')}
        </Link>
        <Link className="btn btn-ghost btn-large" href="/register/">
          {t('quiz.registerCta')}
        </Link>
      </div>
      <p className="muted small">{t('web.common.sameAccount')}</p>
    </div>
  );
}

export function QuizView() {
  const { t, locale, user, authReady } = useSite();
  const [questions, setQuestions] = useState<QuizQuestion[]>([]);
  const [me, setMe] = useState<QuizMe | null>(null);
  const [answers, setAnswers] = useState<QuizAnswers>({});
  const [index, setIndex] = useState(0);
  const [started, setStarted] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState<'save' | 'submit' | 'delete' | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 4000);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(false);
    try {
      const [loadedQuestions, loadedMe] = await Promise.all([
        authClient.quizQuestions(),
        authClient.quizMe(),
      ]);
      const cleaned = cleanQuizAnswers(loadedQuestions, loadedMe.answers);
      setQuestions(loadedQuestions);
      setMe(loadedMe);
      setAnswers(cleaned);
      const resume = firstUnansweredQuizIndex(loadedQuestions, cleaned);
      setIndex(resume === -1 ? 0 : resume);
      setStarted(false);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (authReady && user) void load();
  }, [authReady, user, load]);

  const answered = quizAnsweredCount(questions, answers);
  const percent = quizProgressPercent(questions, answers);
  const complete = isQuizComplete(questions, answers);
  const completed = Boolean(me?.completedAt);
  const question = questions[Math.min(index, Math.max(0, questions.length - 1))];
  const questionText = question
    ? locale === 'my'
      ? question.textMy || question.textEn
      : question.textEn || question.textMy
    : '';

  const mergeMe = (saved: QuizMe, completedAt: string | null) => {
    setMe({
      answers,
      completedAt: saved.completedAt ?? completedAt,
      answeredCount: answered,
      totalQuestions: questions.length,
      progressPercent: percent,
    });
  };

  const saveProgress = async () => {
    if (busy) return;
    setBusy('save');
    try {
      const saved = await authClient.saveQuizProgress(cleanQuizAnswers(questions, answers));
      mergeMe(saved, me?.completedAt ?? null);
      notify(t('quiz.saved'));
    } catch {
      notify(t('quiz.saveFailed'));
    } finally {
      setBusy(null);
    }
  };

  const submit = async () => {
    if (busy) return;
    if (!complete) {
      const missing = firstUnansweredQuizIndex(questions, answers);
      if (missing >= 0) setIndex(missing);
      notify(
        t('quiz.incompleteBody')
          .replace('{answered}', String(answered))
          .replace('{total}', String(questions.length)),
      );
      return;
    }
    setBusy('submit');
    try {
      const saved = await authClient.submitQuiz(cleanQuizAnswers(questions, answers));
      mergeMe(saved, new Date().toISOString());
      setStarted(false);
    } catch {
      notify(t('quiz.submitFailed'));
    } finally {
      setBusy(null);
    }
  };

  const deleteAnswers = async () => {
    if (busy || !window.confirm(t('quiz.deleteConfirm'))) return;
    setBusy('delete');
    try {
      await authClient.deleteQuizAnswers();
      setAnswers({});
      setIndex(0);
      setStarted(false);
      setMe({
        answers: {},
        completedAt: null,
        answeredCount: 0,
        totalQuestions: questions.length,
        progressPercent: 0,
      });
      notify(t('quiz.deleted'));
    } catch {
      notify(t('quiz.deleteFailed'));
    } finally {
      setBusy(null);
    }
  };

  const next = () => {
    if (!question) return;
    if (!(answers[question.id]?.length > 0)) {
      notify(t('quiz.answerRequired'));
      return;
    }
    if (index < questions.length - 1) setIndex(index + 1);
  };

  const completedDate = me?.completedAt
    ? new Intl.DateTimeFormat(locale === 'my' ? 'my-MM' : 'en-GB', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      }).format(new Date(me.completedAt))
    : '';

  return (
    <section className="container section page">
      <h1>💞 {t('quiz.title')}</h1>
      <p className="lead">{t('quiz.subtitle')}</p>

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
          <p className="muted">{t('quiz.loadFailed')}</p>
          <button type="button" className="btn btn-primary" onClick={() => void load()}>
            ↻ {t('app.retry')}
          </button>
        </div>
      ) : questions.length === 0 ? (
        <div className="glass-card wide-card quiz-hero">
          <p className="card-icon" aria-hidden="true">
            💞
          </p>
          <h2>{t('quiz.emptyTitle')}</h2>
          <p className="muted">{t('quiz.emptyBody')}</p>
        </div>
      ) : completed && !started ? (
        <div className="glass-card wide-card quiz-hero">
          <p className="card-icon" aria-hidden="true">
            🎉
          </p>
          <h2>{t('quiz.completedTitle')}</h2>
          <p className="muted">{t('quiz.completedBody')}</p>
          {completedDate && (
            <p className="muted small">{t('quiz.completedOn').replace('{date}', completedDate)}</p>
          )}
          <p className="muted small">{t('quiz.disclaimer')}</p>
          <div className="cta-row">
            <button
              type="button"
              className="btn btn-primary btn-large"
              disabled={busy !== null}
              onClick={() => {
                setIndex(0);
                setStarted(true);
              }}
            >
              ↻ {t('quiz.retake')}
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-large"
              disabled={busy !== null}
              onClick={() => void deleteAnswers()}
            >
              🗑️ {t('quiz.deleteAnswers')}
            </button>
          </div>
        </div>
      ) : !started ? (
        <div className="glass-card wide-card quiz-hero">
          <p className="card-icon" aria-hidden="true">
            💞
          </p>
          <h2>{t('quiz.introTitle')}</h2>
          <p className="muted">{t('quiz.introBody')}</p>
          <div className="quiz-chips quiz-chips-center">
            {QUIZ_CATEGORIES.map((category) => (
              <span key={category} className="quiz-chip">
                {quizCategoryLabel(t, category)}
              </span>
            ))}
          </div>
          {answered > 0 && (
            <>
              <div
                className="quiz-progress-track"
                role="progressbar"
                aria-valuenow={percent}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <span style={{ width: `${percent}%` }} />
              </div>
              <p className="muted small">
                {t('quiz.resumeNote')
                  .replace('{answered}', String(answered))
                  .replace('{total}', String(questions.length))}
              </p>
            </>
          )}
          <p className="muted small">{t('quiz.disclaimer')}</p>
          <div className="cta-row">
            <button
              type="button"
              className="btn btn-primary btn-large"
              onClick={() => {
                const resume = firstUnansweredQuizIndex(questions, answers);
                setIndex(resume === -1 ? 0 : resume);
                setStarted(true);
              }}
            >
              {answered > 0 ? t('quiz.continue') : t('quiz.start')}
            </button>
            {answered > 0 && (
              <button
                type="button"
                className="btn btn-ghost btn-large"
                disabled={busy !== null}
                onClick={() => void deleteAnswers()}
              >
                🗑️ {t('quiz.deleteAnswers')}
              </button>
            )}
          </div>
        </div>
      ) : question ? (
        <>
          <div className="glass-card wide-card quiz-card">
            <div className="compat-row-head">
              <span className="muted small">
                {t('quiz.questionOf')
                  .replace('{current}', String(index + 1))
                  .replace('{total}', String(questions.length))}
                {' • '}
                {t('quiz.answeredCount')
                  .replace('{answered}', String(answered))
                  .replace('{total}', String(questions.length))}
              </span>
              <strong>{t('quiz.progressPercent').replace('{percent}', String(percent))}</strong>
            </div>
            <div
              className="quiz-progress-track"
              role="progressbar"
              aria-valuenow={percent}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <span style={{ width: `${percent}%` }} />
            </div>
            <span className="quiz-chip quiz-category-chip">
              {quizCategoryLabel(t, question.category)}
            </span>
            <h2 className="quiz-question">{questionText}</h2>
            <p className="muted small">
              {t(question.type === 'MULTI' ? 'quiz.selectMany' : 'quiz.selectOne')}
            </p>
            <div className="quiz-stack" role="group" aria-label={questionText}>
              {question.options.map((option) => {
                const selected = (answers[question.id] ?? []).includes(option.id);
                const label =
                  locale === 'my'
                    ? option.labelMy || option.labelEn
                    : option.labelEn || option.labelMy;
                return (
                  <button
                    key={option.id}
                    type="button"
                    aria-pressed={selected}
                    className={`quiz-option${selected ? ' selected' : ''}`}
                    onClick={() =>
                      setAnswers((prev) => toggleQuizAnswer(prev, question, option.id))
                    }
                  >
                    <span className="quiz-option-mark" aria-hidden="true">
                      {selected ? '♥' : '○'}
                    </span>
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="cta-row quiz-nav-row">
            <button
              type="button"
              className="btn btn-ghost"
              disabled={busy !== null}
              onClick={() => (index === 0 ? setStarted(false) : setIndex(index - 1))}
            >
              ← {t('quiz.back')}
            </button>
            {index < questions.length - 1 ? (
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy !== null}
                onClick={next}
              >
                {t('quiz.next')} →
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy !== null}
                onClick={() => void submit()}
              >
                {busy === 'submit' ? t('quiz.submitting') : `💞 ${t('quiz.submit')}`}
              </button>
            )}
            <button
              type="button"
              className="btn btn-ghost"
              disabled={busy !== null}
              onClick={() => void saveProgress()}
            >
              {busy === 'save' ? t('quiz.saving') : `💾 ${t('quiz.saveProgress')}`}
            </button>
            {complete && index < questions.length - 1 && (
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy !== null}
                onClick={() => void submit()}
              >
                {busy === 'submit' ? t('quiz.submitting') : `💞 ${t('quiz.submit')}`}
              </button>
            )}
          </div>
          <p className="muted small quiz-disclaimer">{t('quiz.disclaimer')}</p>
        </>
      ) : null}

      {toast && (
        <div className="pick-toast" role="status">
          {toast}
        </div>
      )}
    </section>
  );
}
