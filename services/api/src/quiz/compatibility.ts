import { Prisma, QuizCategory, QuizQuestionType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { QuizOption } from './quiz-seed';

/** Prisma client or interactive-transaction client (structural subset). */
export type QuizDbClient = PrismaService | Prisma.TransactionClient;

/** { questionId: [optionIds] } — one user's raw answers (private). */
export type QuizAnswers = Record<string, string[]>;

export interface ComparableQuestion {
  id: string;
  category: QuizCategory;
  type: QuizQuestionType;
}

export interface CompatibilityResult {
  /** 0-100 integer, equal-weighted average of category scores. */
  score: number;
  categories: { category: QuizCategory; score: number }[];
  /** Highest-scoring categories (up to 2). */
  strengths: QuizCategory[];
  /** Lowest-scoring categories (up to 2, never overlapping strengths). */
  differences: QuizCategory[];
}

/** Parse a stored options JSON value into a clean option list. */
export function parseOptions(value: unknown): QuizOption[] {
  if (!Array.isArray(value)) return [];
  const options: QuizOption[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const { id, labelMy, labelEn } = raw as Record<string, unknown>;
    if (typeof id === 'string' && typeof labelMy === 'string' && typeof labelEn === 'string') {
      options.push({ id, labelMy, labelEn });
    }
  }
  return options;
}

/** Parse stored answers JSON into a clean { questionId: [optionIds] }. */
export function parseAnswers(value: unknown): QuizAnswers {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const answers: QuizAnswers = {};
  for (const [questionId, optionIds] of Object.entries(value as Record<string, unknown>)) {
    if (!Array.isArray(optionIds)) continue;
    const clean = [...new Set(optionIds.filter((id): id is string => typeof id === 'string'))];
    if (clean.length) answers[questionId] = clean;
  }
  return answers;
}

/**
 * Per-question similarity in [0, 1], or null when either side has not
 * answered the question (not comparable).
 *   SINGLE: same option = 1, different = 0.
 *   MULTI:  Jaccard similarity |A∩B| / |A∪B|.
 */
export function questionSimilarity(
  type: QuizQuestionType,
  a: string[] | undefined,
  b: string[] | undefined,
): number | null {
  if (!a?.length || !b?.length) return null;
  if (type === 'SINGLE') return a[0] === b[0] ? 1 : 0;
  const setA = new Set(a);
  const setB = new Set(b);
  let intersection = 0;
  for (const id of setA) if (setB.has(id)) intersection += 1;
  const union = setA.size + setB.size - intersection;
  return union === 0 ? null : intersection / union;
}

/**
 * Compatibility between two answer sets over the given (active)
 * questions. Category score = average per-question similarity in
 * that category; overall = equal-weighted average of category
 * scores (categories with no comparable question are excluded).
 * Returns null when nothing is comparable. Summary only — this
 * never exposes either side's raw answers.
 */
export function computeCompatibility(
  questions: ComparableQuestion[],
  a: QuizAnswers,
  b: QuizAnswers,
): CompatibilityResult | null {
  const byCategory = new Map<QuizCategory, number[]>();
  for (const question of questions) {
    const similarity = questionSimilarity(question.type, a[question.id], b[question.id]);
    if (similarity === null) continue;
    const list = byCategory.get(question.category) ?? [];
    list.push(similarity);
    byCategory.set(question.category, list);
  }
  if (!byCategory.size) return null;

  const raw = [...byCategory.entries()].map(([category, similarities]) => ({
    category,
    value: similarities.reduce((sum, s) => sum + s, 0) / similarities.length,
  }));
  const overall = raw.reduce((sum, c) => sum + c.value, 0) / raw.length;

  const sortedDesc = [...raw].sort(
    (x, y) => y.value - x.value || x.category.localeCompare(y.category),
  );
  // Top/bottom split that never overlaps (6 categories -> 2 + 2,
  // 2 categories -> 1 + 1, 1 category -> strength only).
  const split =
    sortedDesc.length >= 2 ? Math.max(1, Math.min(2, Math.floor(sortedDesc.length / 2))) : 1;
  const strengths = sortedDesc.slice(0, split).map((c) => c.category);
  const differences = [...sortedDesc]
    .reverse()
    .filter((c) => !strengths.includes(c.category))
    .slice(0, split)
    .map((c) => c.category);

  return {
    score: Math.round(overall * 100),
    categories: raw
      .map((c) => ({ category: c.category, score: Math.round(c.value * 100) }))
      .sort((x, y) => x.category.localeCompare(y.category)),
    strengths,
    differences,
  };
}

/** True when every active question has a non-empty answer. */
export function answersComplete(questions: ComparableQuestion[], answers: QuizAnswers): boolean {
  return questions.length > 0 && questions.every((q) => (answers[q.id]?.length ?? 0) > 0);
}

/**
 * Compatibility score of the viewer against each candidate, for
 * discover / daily-picks cards. Null when either side has not
 * completed the quiz (completedAt set AND all active questions
 * answered — e.g. an admin-added question makes a previously
 * completed submission incomplete again until retaken). Candidates
 * are never excluded for lacking a score.
 */
export async function compatibilityScoresFor(
  db: QuizDbClient,
  viewerId: string,
  candidateIds: string[],
): Promise<Map<string, number | null>> {
  const scores = new Map<string, number | null>(candidateIds.map((id) => [id, null]));
  if (!candidateIds.length) return scores;
  const [questions, submissions] = await Promise.all([
    db.quizQuestion.findMany({
      where: { active: true },
      select: { id: true, category: true, type: true },
    }),
    db.userQuizSubmission.findMany({
      where: { userId: { in: [viewerId, ...candidateIds] } },
      select: { userId: true, answers: true, completedAt: true },
    }),
  ]);
  if (!questions.length) return scores;
  const byUser = new Map(submissions.map((s) => [s.userId, s]));
  const mine = byUser.get(viewerId);
  if (!mine?.completedAt) return scores;
  const myAnswers = parseAnswers(mine.answers);
  if (!answersComplete(questions, myAnswers)) return scores;
  for (const candidateId of candidateIds) {
    const theirs = byUser.get(candidateId);
    if (!theirs?.completedAt) continue;
    const theirAnswers = parseAnswers(theirs.answers);
    if (!answersComplete(questions, theirAnswers)) continue;
    scores.set(
      candidateId,
      computeCompatibility(questions, myAnswers, theirAnswers)?.score ?? null,
    );
  }
  return scores;
}
