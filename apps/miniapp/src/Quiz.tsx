import { useCallback, useEffect, useState } from 'react';
import { t } from '@loveverse/i18n';
import type { Locale } from '@loveverse/shared';
import {
  QUIZ_CATEGORIES,
  buildAdminQuizQuestionInput,
  cleanQuizAnswers,
  firstUnansweredQuizIndex,
  isQuizComplete,
  quizAnsweredCount,
  quizProgressPercent,
  toggleQuizAnswer,
  type AdminQuizQuestionForm,
  type ApiClient,
  type QuizAnswers,
  type QuizCompatibility,
  type QuizMe,
  type QuizQuestion,
  type QuizQuestionType,
  type QuizStats,
} from './api';

type Tr = (key: string) => string;
const trOf =
  (locale: Locale): Tr =>
  (key) =>
    t(locale, key);

/** Localized category name; unknown categories fall back to a readable label. */
export function quizCategoryLabel(locale: Locale, category: string): string {
  const key = `quiz.category.${category.toUpperCase()}`;
  const label = t(locale, key);
  return label === key ? category.replace(/_/g, ' ') : label;
}

const questionText = (locale: Locale, q: QuizQuestion) =>
  locale === 'my' ? q.textMy || q.textEn : q.textEn || q.textMy;
const optionLabel = (locale: Locale, o: { labelMy: string; labelEn: string }) =>
  locale === 'my' ? o.labelMy || o.labelEn : o.labelEn || o.labelMy;

/** "💞 87%" badge; render only when a real score exists (never fake one). */
export function CompatibilityBadge({
  locale,
  score,
  onClick,
  className = '',
}: {
  locale: Locale;
  score: number;
  onClick: () => void;
  className?: string;
}) {
  const tr = trOf(locale);
  return (
    <button
      type="button"
      className={`compat-badge ${className}`}
      aria-label={tr('quiz.compatibility.view')}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
    >
      {tr('quiz.compatibility.badge').replace('{score}', String(Math.round(score)))}
    </button>
  );
}

/**
 * Banner shown on Discover / Daily Picks only while the signed-in user's
 * quiz is incomplete (checked via GET /quiz/me; hidden on any failure so a
 * missing quiz API never breaks those views, and no score is invented).
 */
export function QuizCtaBanner({
  api,
  locale,
  goQuiz,
}: {
  api: ApiClient;
  locale: Locale;
  goQuiz: () => void;
}) {
  const tr = trOf(locale);
  const [show, setShow] = useState(false);
  useEffect(() => {
    let cancelled = false;
    api
      .quizMe()
      .then((me) => {
        if (!cancelled) setShow(!me.completedAt && me.totalQuestions > 0);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [api]);
  if (!show) return null;
  return (
    <section className="card quiz-cta">
      <div className="grow left">
        <strong className="block">{tr('quiz.ctaTitle')}</strong>
        <p className="muted small">{tr('quiz.ctaBody')}</p>
      </div>
      <button type="button" className="primary quiz-cta-btn" onClick={goQuiz}>
        {tr('quiz.takeQuiz')}
      </button>
    </section>
  );
}

/** Category breakdown sheet (GET /quiz/compatibility/:userId). */
export function CompatibilitySheet({
  api,
  locale,
  userId,
  name,
  onClose,
  goQuiz,
}: {
  api: ApiClient;
  locale: Locale;
  userId: string;
  name: string | null;
  onClose: () => void;
  goQuiz: () => void;
}) {
  const tr = trOf(locale);
  const [data, setData] = useState<QuizCompatibility | null>(null);
  const [error, setError] = useState(false);

  const load = useCallback(async () => {
    setError(false);
    setData(null);
    try {
      setData(await api.quizCompatibility(userId));
    } catch {
      setError(true);
    }
  }, [api, userId]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal sheet"
        role="dialog"
        aria-modal="true"
        aria-label={tr('quiz.compatibility.title')}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sheet-head">
          <h2>
            💞 {tr('quiz.compatibility.title')}
            {name ? <span className="muted"> · {name}</span> : null}
          </h2>
          <button className="icon-btn" aria-label={tr('app.common.close')} onClick={onClose}>
            ✕
          </button>
        </div>

        {error ? (
          <>
            <p className="muted">{tr('quiz.compatibility.loadFailed')}</p>
            <button className="primary wide" onClick={() => void load()}>
              {tr('app.retry')}
            </button>
          </>
        ) : data === null ? (
          <div className="state-card" aria-busy="true">
            <div className="spinner" aria-label={tr('app.loading')} />
            <p className="muted">{tr('app.loading')}</p>
          </div>
        ) : !data.available ? (
          <>
            <h3>{tr('quiz.compatibility.unavailableTitle')}</h3>
            <p className="muted">{tr('quiz.compatibility.unavailableBody')}</p>
            <button
              className="primary wide"
              onClick={() => {
                onClose();
                goQuiz();
              }}
            >
              💞 {tr('quiz.takeQuiz')}
            </button>
          </>
        ) : (
          <>
            <p className="compat-overall">
              {tr('quiz.compatibility.overall').replace('{score}', String(data.score))}
            </p>
            <div className="stack">
              {data.categories.map((c) => (
                <div key={c.category} className="compat-row">
                  <div className="row center-row">
                    <span className="grow left">{quizCategoryLabel(locale, c.category)}</span>
                    <strong>{c.score}%</strong>
                  </div>
                  <div
                    className="quiz-progress-track"
                    role="progressbar"
                    aria-valuenow={c.score}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label={quizCategoryLabel(locale, c.category)}
                  >
                    <span style={{ width: `${c.score}%` }} />
                  </div>
                </div>
              ))}
            </div>
            {data.strengths.length > 0 && (
              <div>
                <h3>✨ {tr('quiz.compatibility.strengths')}</h3>
                <div className="chips">
                  {data.strengths.map((category) => (
                    <span key={category} className="chip compat-chip-good">
                      {quizCategoryLabel(locale, category)}
                    </span>
                  ))}
                </div>
              </div>
            )}
            {data.differences.length > 0 && (
              <div>
                <h3>🌙 {tr('quiz.compatibility.differences')}</h3>
                <div className="chips">
                  {data.differences.map((category) => (
                    <span key={category} className="chip">
                      {quizCategoryLabel(locale, category)}
                    </span>
                  ))}
                </div>
              </div>
            )}
            <p className="muted small">{tr('quiz.disclaimer')}</p>
          </>
        )}
        <button className="ghost wide" onClick={onClose}>
          {tr('app.common.close')}
        </button>
      </div>
    </div>
  );
}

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

export function QuizView({
  api,
  locale,
  notify,
}: {
  api: ApiClient;
  locale: Locale;
  notify: (msg: string) => void;
}) {
  const tr = trOf(locale);
  const [questions, setQuestions] = useState<QuizQuestion[]>([]);
  const [me, setMe] = useState<QuizMe | null>(null);
  const [answers, setAnswers] = useState<QuizAnswers>({});
  const [index, setIndex] = useState(0);
  const [started, setStarted] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState<'save' | 'submit' | 'delete' | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(false);
    try {
      const [loadedQuestions, loadedMe] = await Promise.all([api.quizQuestions(), api.quizMe()]);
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
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  const answered = quizAnsweredCount(questions, answers);
  const percent = quizProgressPercent(questions, answers);
  const complete = isQuizComplete(questions, answers);
  const completed = Boolean(me?.completedAt);
  const question = questions[Math.min(index, Math.max(0, questions.length - 1))];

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
      const saved = await api.saveQuizProgress(cleanQuizAnswers(questions, answers));
      mergeMe(saved, me?.completedAt ?? null);
      notify(tr('quiz.saved'));
    } catch {
      notify(tr('quiz.saveFailed'));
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
        tr('quiz.incompleteBody')
          .replace('{answered}', String(answered))
          .replace('{total}', String(questions.length)),
      );
      return;
    }
    setBusy('submit');
    try {
      const saved = await api.submitQuiz(cleanQuizAnswers(questions, answers));
      mergeMe(saved, new Date().toISOString());
      setStarted(false);
    } catch {
      notify(tr('quiz.submitFailed'));
    } finally {
      setBusy(null);
    }
  };

  const deleteAnswers = async () => {
    if (busy || !window.confirm(tr('quiz.deleteConfirm'))) return;
    setBusy('delete');
    try {
      await api.deleteQuizAnswers();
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
      notify(tr('quiz.deleted'));
    } catch {
      notify(tr('quiz.deleteFailed'));
    } finally {
      setBusy(null);
    }
  };

  const next = () => {
    if (!question) return;
    if (!(answers[question.id]?.length > 0)) {
      notify(tr('quiz.answerRequired'));
      return;
    }
    if (index < questions.length - 1) setIndex(index + 1);
  };

  return (
    <section className="view">
      <div className="view-head">
        <div>
          <h2>💞 {tr('quiz.title')}</h2>
          <p className="muted small">{tr('quiz.subtitle')}</p>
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
        <section className="card state-card" aria-busy="true">
          <div className="spinner" aria-label={tr('app.loading')} />
          <p className="muted">{tr('app.loading')}</p>
        </section>
      ) : error ? (
        <section className="card state-card">
          <div className="state-icon">⚠️</div>
          <p className="muted">{tr('quiz.loadFailed')}</p>
          <button className="primary" onClick={() => void load()}>
            {tr('app.retry')}
          </button>
        </section>
      ) : questions.length === 0 ? (
        <section className="card state-card">
          <div className="state-icon">💞</div>
          <h2>{tr('quiz.emptyTitle')}</h2>
          <p className="muted">{tr('quiz.emptyBody')}</p>
        </section>
      ) : completed && !started ? (
        <section className="card stack quiz-hero">
          <div className="state-icon">🎉</div>
          <h2>{tr('quiz.completedTitle')}</h2>
          <p className="muted">{tr('quiz.completedBody')}</p>
          {me?.completedAt && (
            <p className="muted small">
              {tr('quiz.completedOn').replace('{date}', formatDate(locale, me.completedAt))}
            </p>
          )}
          <p className="muted small">{tr('quiz.disclaimer')}</p>
          <button
            className="primary wide"
            disabled={busy !== null}
            onClick={() => {
              setIndex(0);
              setStarted(true);
            }}
          >
            ↻ {tr('quiz.retake')}
          </button>
          <button
            className="ghost danger-outline wide"
            disabled={busy !== null}
            onClick={() => void deleteAnswers()}
          >
            🗑️ {tr('quiz.deleteAnswers')}
          </button>
        </section>
      ) : !started ? (
        <section className="card stack quiz-hero">
          <div className="state-icon">💞</div>
          <h2>{tr('quiz.introTitle')}</h2>
          <p className="muted">{tr('quiz.introBody')}</p>
          <div className="chips quiz-category-chips">
            {QUIZ_CATEGORIES.map((category) => (
              <span key={category} className="chip">
                {quizCategoryLabel(locale, category)}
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
                {tr('quiz.resumeNote')
                  .replace('{answered}', String(answered))
                  .replace('{total}', String(questions.length))}
              </p>
            </>
          )}
          <p className="muted small">{tr('quiz.disclaimer')}</p>
          <button
            className="primary wide"
            onClick={() => {
              const resume = firstUnansweredQuizIndex(questions, answers);
              setIndex(resume === -1 ? 0 : resume);
              setStarted(true);
            }}
          >
            {answered > 0 ? tr('quiz.continue') : tr('quiz.start')}
          </button>
          {answered > 0 && (
            <button
              className="ghost danger-outline wide"
              disabled={busy !== null}
              onClick={() => void deleteAnswers()}
            >
              🗑️ {tr('quiz.deleteAnswers')}
            </button>
          )}
        </section>
      ) : question ? (
        <>
          <section className="card stack">
            <div className="row center-row">
              <span className="muted small grow left">
                {tr('quiz.questionOf')
                  .replace('{current}', String(index + 1))
                  .replace('{total}', String(questions.length))}
                {' • '}
                {tr('quiz.answeredCount')
                  .replace('{answered}', String(answered))
                  .replace('{total}', String(questions.length))}
              </span>
              <strong>{tr('quiz.progressPercent').replace('{percent}', String(percent))}</strong>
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
            <span className="chip quiz-category-chip">
              {quizCategoryLabel(locale, question.category)}
            </span>
            <h2 className="quiz-question">{questionText(locale, question)}</h2>
            <p className="muted small">
              {tr(question.type === 'MULTI' ? 'quiz.selectMany' : 'quiz.selectOne')}
            </p>
            <div className="stack" role="group" aria-label={questionText(locale, question)}>
              {question.options.map((option) => {
                const selected = (answers[question.id] ?? []).includes(option.id);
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
                    <span className="grow left">{optionLabel(locale, option)}</span>
                  </button>
                );
              })}
            </div>
          </section>

          <div className="row quiz-nav-row">
            <button
              className="ghost grow"
              disabled={busy !== null}
              onClick={() => (index === 0 ? setStarted(false) : setIndex(index - 1))}
            >
              ← {tr('quiz.back')}
            </button>
            {index < questions.length - 1 ? (
              <button className="primary grow" disabled={busy !== null} onClick={next}>
                {tr('quiz.next')} →
              </button>
            ) : (
              <button
                className="primary grow"
                disabled={busy !== null}
                onClick={() => void submit()}
              >
                {busy === 'submit' ? tr('quiz.submitting') : `💞 ${tr('quiz.submit')}`}
              </button>
            )}
          </div>
          <button
            className="ghost wide"
            disabled={busy !== null}
            onClick={() => void saveProgress()}
          >
            {busy === 'save' ? tr('quiz.saving') : `💾 ${tr('quiz.saveProgress')}`}
          </button>
          {complete && index < questions.length - 1 && (
            <button className="primary wide" disabled={busy !== null} onClick={() => void submit()}>
              {busy === 'submit' ? tr('quiz.submitting') : `💞 ${tr('quiz.submit')}`}
            </button>
          )}
          <p className="muted small quiz-disclaimer">{tr('quiz.disclaimer')}</p>
        </>
      ) : null}
    </section>
  );
}

// ---- Admin: stats tiles + question CRUD (defensive when API is absent) ----

const EMPTY_FORM: AdminQuizQuestionForm = {
  category: 'PERSONALITY',
  type: 'SINGLE',
  textMy: '',
  textEn: '',
  optionsMy: '',
  optionsEn: '',
  sortOrder: '0',
  isActive: true,
};

export function AdminQuizSection({
  api,
  locale,
  notify,
}: {
  api: ApiClient;
  locale: Locale;
  notify: (msg: string) => void;
}) {
  const tr = trOf(locale);
  const [stats, setStats] = useState<QuizStats | null>(null);
  const [questions, setQuestions] = useState<QuizQuestion[] | null>(null);
  const [form, setForm] = useState<AdminQuizQuestionForm>(EMPTY_FORM);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const [statsResult, questionsResult] = await Promise.allSettled([
      api.adminQuizStats(),
      api.adminQuizQuestions(),
    ]);
    setStats(statsResult.status === 'fulfilled' ? statsResult.value : null);
    setQuestions(questionsResult.status === 'fulfilled' ? questionsResult.value : null);
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  const reset = () => {
    setForm(EMPTY_FORM);
    setEditingId(null);
  };

  const startEdit = (q: QuizQuestion) => {
    setEditingId(q.id);
    setForm({
      category: q.category,
      type: q.type,
      textMy: q.textMy,
      textEn: q.textEn,
      optionsMy: q.options.map((o) => o.labelMy).join('\n'),
      optionsEn: q.options.map((o) => o.labelEn).join('\n'),
      sortOrder: String(q.sortOrder),
      isActive: q.isActive,
      optionIds: q.options.map((o) => o.id),
    });
  };

  const submit = async () => {
    const built = buildAdminQuizQuestionInput(form);
    if ('error' in built) {
      notify(
        tr(built.error === 'mismatch' ? 'quiz.admin.optionsMismatch' : 'quiz.admin.formInvalid'),
      );
      return;
    }
    setBusy(true);
    try {
      if (editingId) await api.updateAdminQuizQuestion(editingId, built.input);
      else await api.createAdminQuizQuestion(built.input);
      notify(tr('quiz.admin.saved'));
      reset();
      await load();
    } catch {
      notify(tr('app.common.actionFailed'));
    } finally {
      setBusy(false);
    }
  };

  const toggleActive = async (q: QuizQuestion) => {
    setBusy(true);
    try {
      await api.updateAdminQuizQuestion(q.id, {
        category: q.category,
        type: q.type,
        textMy: q.textMy,
        textEn: q.textEn,
        options: q.options.map((o) => ({ id: o.id, labelMy: o.labelMy, labelEn: o.labelEn })),
        sortOrder: q.sortOrder,
        active: !q.isActive,
      });
      notify(tr('quiz.admin.saved'));
      await load();
    } catch {
      notify(tr('app.common.actionFailed'));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (q: QuizQuestion) => {
    if (!window.confirm(tr('quiz.admin.deleteConfirm'))) return;
    setBusy(true);
    try {
      await api.deleteAdminQuizQuestion(q.id);
      notify(tr('quiz.admin.deleted'));
      if (editingId === q.id) reset();
      await load();
    } catch {
      notify(tr('app.common.actionFailed'));
    } finally {
      setBusy(false);
    }
  };

  const unavailable = stats === null && questions === null;
  const tiles: { icon: string; value: string; label: string }[] = [];
  if (stats) {
    const add = (icon: string, value: number | null, label: string, suffix = '') => {
      if (value !== null) tiles.push({ icon, value: `${value}${suffix}`, label });
    };
    add('❓', stats.totalQuestions, tr('quiz.admin.totalQuestions'));
    add('✅', stats.activeQuestions, tr('quiz.admin.activeQuestions'));
    add('📨', stats.submissions, tr('quiz.admin.submissions'));
    add('🎉', stats.completed, tr('quiz.admin.completed'));
    add('📈', stats.completionRate, tr('quiz.admin.completionRate'), '%');
    add('💞', stats.avgCompatibilityScore, tr('quiz.admin.avgScore'), '%');
  }

  return (
    <article className="card stack">
      <h3>💞 {tr('quiz.admin.title')}</h3>
      {unavailable ? (
        <p className="muted small">{tr('quiz.admin.unavailable')}</p>
      ) : (
        <>
          {tiles.length > 0 && (
            <div className="stat-grid">
              {tiles.map((tile) => (
                <div key={tile.label} className="card stat-card">
                  <span className="stat-icon">{tile.icon}</span>
                  <strong className="stat-value">{tile.value}</strong>
                  <span className="muted small">{tile.label}</span>
                </div>
              ))}
            </div>
          )}

          <h3>{tr('quiz.admin.questions')}</h3>
          {questions === null ? (
            <p className="muted small">{tr('quiz.admin.unavailable')}</p>
          ) : questions.length === 0 ? (
            <p className="muted">{tr('quiz.admin.emptyQuestions')}</p>
          ) : (
            questions.map((q) => (
              <div key={q.id} className="feedback-row">
                <div className="row center-row">
                  <strong className="grow left">{questionText(locale, q)}</strong>
                  <span className={`status-pill${q.isActive ? ' fresh' : ''}`}>
                    {tr(q.isActive ? 'quiz.admin.active' : 'quiz.admin.disabled')}
                  </span>
                </div>
                <p className="muted small">
                  {quizCategoryLabel(locale, q.category)} • {tr(`quiz.type.${q.type}`)} • #
                  {q.sortOrder} • {q.options.map((o) => optionLabel(locale, o)).join(' / ')}
                </p>
                <div className="row quiz-admin-actions">
                  <button className="ghost grow" disabled={busy} onClick={() => startEdit(q)}>
                    ✏️ {tr('quiz.admin.editQuestion')}
                  </button>
                  <button
                    className="ghost grow"
                    disabled={busy}
                    onClick={() => void toggleActive(q)}
                  >
                    {q.isActive
                      ? `⏸️ ${tr('quiz.admin.disable')}`
                      : `▶️ ${tr('quiz.admin.enable')}`}
                  </button>
                  <button
                    className="ghost danger-outline grow"
                    disabled={busy}
                    onClick={() => void remove(q)}
                  >
                    🗑️ {tr('quiz.admin.deleteQuestion')}
                  </button>
                </div>
              </div>
            ))
          )}

          <h3>{editingId ? tr('quiz.admin.editQuestion') : tr('quiz.admin.addQuestion')}</h3>
          <label className="field">
            {tr('quiz.admin.category')}
            <select
              value={form.category}
              onChange={(e) => setForm((prev) => ({ ...prev, category: e.target.value }))}
            >
              {QUIZ_CATEGORIES.map((category) => (
                <option key={category} value={category}>
                  {quizCategoryLabel(locale, category)}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            {tr('quiz.admin.type')}
            <select
              value={form.type}
              onChange={(e) =>
                setForm((prev) => ({ ...prev, type: e.target.value as QuizQuestionType }))
              }
            >
              <option value="SINGLE">{tr('quiz.type.SINGLE')}</option>
              <option value="MULTI">{tr('quiz.type.MULTI')}</option>
            </select>
          </label>
          <label className="field">
            {tr('quiz.admin.textMy')}
            <textarea
              rows={2}
              maxLength={500}
              value={form.textMy}
              onChange={(e) => setForm((prev) => ({ ...prev, textMy: e.target.value }))}
            />
          </label>
          <label className="field">
            {tr('quiz.admin.textEn')}
            <textarea
              rows={2}
              maxLength={500}
              value={form.textEn}
              onChange={(e) => setForm((prev) => ({ ...prev, textEn: e.target.value }))}
            />
          </label>
          <label className="field">
            {tr('quiz.admin.optionsMy')}
            <textarea
              rows={4}
              value={form.optionsMy}
              onChange={(e) => setForm((prev) => ({ ...prev, optionsMy: e.target.value }))}
            />
          </label>
          <label className="field">
            {tr('quiz.admin.optionsEn')}
            <textarea
              rows={4}
              value={form.optionsEn}
              onChange={(e) => setForm((prev) => ({ ...prev, optionsEn: e.target.value }))}
            />
            <span className="muted small">{tr('quiz.admin.optionsHint')}</span>
          </label>
          <label className="field">
            {tr('quiz.admin.sortOrder')}
            <input
              inputMode="numeric"
              value={form.sortOrder}
              onChange={(e) => setForm((prev) => ({ ...prev, sortOrder: e.target.value }))}
            />
          </label>
          <div className="row">
            {editingId && (
              <button className="ghost grow" disabled={busy} onClick={reset}>
                {tr('app.common.cancel')}
              </button>
            )}
            <button className="primary grow" disabled={busy} onClick={() => void submit()}>
              {editingId ? tr('quiz.admin.saveQuestion') : tr('quiz.admin.addQuestion')}
            </button>
          </div>
        </>
      )}
    </article>
  );
}
