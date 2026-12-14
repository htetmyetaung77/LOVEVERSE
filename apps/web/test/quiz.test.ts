import { catalogs, t } from '@loveverse/i18n';
import { describe, expect, it, vi } from 'vitest';
import {
  QUIZ_CATEGORIES,
  cleanQuizAnswers,
  createAuthClient,
  firstUnansweredQuizIndex,
  isQuizComplete,
  normalizeCompatibilityScore,
  normalizeDailyPicks,
  normalizeQuizCompatibility,
  normalizeQuizMe,
  normalizeQuizQuestions,
  quizAnsweredCount,
  quizProgressPercent,
  toggleQuizAnswer,
} from '../src/lib/auth';

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  };
}

const json = (status: number, body: unknown): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  }) as Response;

const QUESTIONS = {
  questions: [
    {
      id: 'q2',
      category: 'INTERESTS',
      textMy: 'စိတ်ဝင်စားမှု?',
      textEn: 'Interests?',
      type: 'MULTI',
      options: [
        { id: 'music', labelMy: 'ဂီတ', labelEn: 'Music' },
        { id: 'travel', labelMy: 'ခရီး', labelEn: 'Travel' },
      ],
      sortOrder: 2,
    },
    {
      id: 'q1',
      category: 'PERSONALITY',
      textMy: 'ကိုယ်ရည်ကိုယ်သွေး?',
      textEn: 'Personality?',
      type: 'SINGLE',
      options: [
        { id: 'calm', labelMy: 'အေးဆေး', labelEn: 'Calm' },
        { id: 'bold', labelMy: 'ရဲရင့်', labelEn: 'Bold' },
      ],
      sortOrder: 1,
    },
  ],
};

describe('web Compatibility Quiz normalizers + helpers', () => {
  it('normalizes questions sorted, me, and compatibility (no fake score)', () => {
    const questions = normalizeQuizQuestions(QUESTIONS);
    expect(questions.map((q) => q.id)).toEqual(['q1', 'q2']);
    expect(normalizeQuizQuestions(null)).toEqual([]);

    const me = normalizeQuizMe({
      answers: { q1: ['calm', 'calm'] },
      completedAt: null,
      answeredCount: 1,
      totalQuestions: 2,
      progressPercent: 50,
    });
    expect(me.answers).toEqual({ q1: ['calm'] });
    expect(me.progressPercent).toBe(50);

    expect(normalizeQuizCompatibility({ available: false, reason: 'INCOMPLETE' })).toEqual({
      available: false,
      reason: 'INCOMPLETE',
    });
    expect(normalizeQuizCompatibility({ score: 99 })).toEqual({
      available: false,
      reason: 'INCOMPLETE',
    });
    expect(
      normalizeQuizCompatibility({
        available: true,
        score: 87.6,
        categories: [{ category: 'VALUES', score: 92 }],
        strengths: ['values'],
        differences: [],
      }),
    ).toEqual({
      available: true,
      score: 88,
      categories: [{ category: 'VALUES', score: 92 }],
      strengths: ['VALUES'],
      differences: [],
    });
    expect(normalizeCompatibilityScore(null)).toBeNull();
    expect(normalizeCompatibilityScore(0.5)).toBe(50);
  });

  it('toggle/clean/progress/resume/complete helpers', () => {
    const questions = normalizeQuizQuestions(QUESTIONS);
    let answers = toggleQuizAnswer({}, questions[0], 'calm');
    answers = toggleQuizAnswer(answers, questions[0], 'bold');
    expect(answers).toEqual({ q1: ['bold'] });
    answers = toggleQuizAnswer(answers, questions[1], 'music');
    answers = toggleQuizAnswer(answers, questions[1], 'music');
    expect(answers).toEqual({ q1: ['bold'] });
    expect(quizAnsweredCount(questions, answers)).toBe(1);
    expect(quizProgressPercent(questions, answers)).toBe(50);
    expect(isQuizComplete(questions, answers)).toBe(false);
    expect(firstUnansweredQuizIndex(questions, answers)).toBe(1);
    expect(cleanQuizAnswers(questions, { q1: ['calm', 'bold'], zz: ['x'] })).toEqual({
      q1: ['calm'],
    });
  });

  it('daily-pick candidates carry compatibilityScore (null when absent)', () => {
    const picks = normalizeDailyPicks({
      picks: [
        { id: 'p1', candidate: { userId: 'u2', compatibilityScore: 87 } },
        { id: 'p2', candidate: { userId: 'u3' } },
      ],
    });
    expect(picks.picks.map((p) => p.candidate.compatibilityScore)).toEqual([87, null]);
  });
});

describe('web Compatibility Quiz client (mocked fetch)', () => {
  it('quiz endpoints hit contract paths, methods and bodies after login', async () => {
    const calls: { url: string; method?: string; auth?: string; body?: string }[] = [];
    const fetchFn = vi.fn(async (url: string, init: RequestInit = {}) => {
      calls.push({
        url,
        method: init.method,
        auth: (init.headers as Record<string, string>)?.Authorization,
        body: init.body as string,
      });
      if (url === '/auth/login') {
        return json(200, {
          user: { id: 'u1', email: 'a@b.co', role: 'USER' },
          tokens: { accessToken: 'acc', refreshToken: 'ref' },
        });
      }
      if (url === '/quiz/questions') return json(200, QUESTIONS);
      if (url === '/quiz/me' && !init.method) {
        return json(200, {
          answers: {},
          completedAt: null,
          answeredCount: 0,
          totalQuestions: 2,
          progressPercent: 0,
        });
      }
      if (url === '/quiz/compatibility/u%202') {
        return json(200, { available: false, reason: 'INCOMPLETE' });
      }
      return json(200, { answers: {}, completedAt: '2026-12-15T00:00:00Z' });
    });
    const client = createAuthClient({ fetchFn: fetchFn as never, storage: memoryStorage() });
    await client.login('a@b.co', 'password123');
    expect((await client.quizQuestions()).map((q) => q.id)).toEqual(['q1', 'q2']);
    expect((await client.quizMe()).totalQuestions).toBe(2);
    await client.saveQuizProgress({ q1: ['calm'] });
    await client.submitQuiz({ q1: ['calm'], q2: ['music'] });
    await client.deleteQuizAnswers();
    expect(await client.quizCompatibility('u 2')).toEqual({
      available: false,
      reason: 'INCOMPLETE',
    });
    expect(calls.slice(1).map((c) => `${c.method ?? 'GET'} ${c.url}`)).toEqual([
      'GET /quiz/questions',
      'GET /quiz/me',
      'PUT /quiz/me/progress',
      'POST /quiz/me/submit',
      'DELETE /quiz/me',
      'GET /quiz/compatibility/u%202',
    ]);
    expect(calls[1].auth).toBe('Bearer acc');
    expect(JSON.parse(calls[3].body!)).toEqual({ answers: { q1: ['calm'] } });
    expect(JSON.parse(calls[4].body!)).toEqual({ answers: { q1: ['calm'], q2: ['music'] } });
  });
});

describe('web Compatibility Quiz i18n', () => {
  it('quiz.* keys have en/my parity and are non-empty', () => {
    const keys = (locale: 'en' | 'my') =>
      Object.keys(catalogs[locale])
        .filter((k) => k.startsWith('quiz.'))
        .sort();
    expect(keys('en').length).toBeGreaterThanOrEqual(90);
    expect(keys('my')).toEqual(keys('en'));
    for (const key of keys('en')) {
      expect(t('en', key).trim(), key).not.toBe('');
      expect(t('my', key).trim(), key).not.toBe('');
    }
    for (const category of QUIZ_CATEGORIES) {
      expect(t('my', `quiz.category.${category}`)).not.toBe(t('en', `quiz.category.${category}`));
    }
    expect(t('en', 'quiz.disclaimer')).toContain('not a guarantee');
    expect(t('my', 'quiz.title')).not.toBe(t('en', 'quiz.title'));
  });
});
