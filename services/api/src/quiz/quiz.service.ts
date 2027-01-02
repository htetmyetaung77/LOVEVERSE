import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { Prisma, QuizQuestion } from '@prisma/client';
import { AUDIT_ACTIONS, AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  QuizAnswers,
  answersComplete,
  computeCompatibility,
  parseAnswers,
  parseOptions,
} from './compatibility';
import { CreateQuizQuestionDto, UpdateQuizQuestionDto } from './dto';
import { QUIZ_SEED_QUESTIONS, QuizOption } from './quiz-seed';

const MAX_QUESTIONS = 200;
const MAX_OPTIONS = 8;
/** Completed submissions sampled for the admin average score. */
const STATS_SAMPLE_SIZE = 100;

function questionResponse(question: QuizQuestion) {
  return {
    id: question.id,
    category: question.category,
    textMy: question.textMy,
    textEn: question.textEn,
    type: question.type,
    options: parseOptions(question.options),
    sortOrder: question.sortOrder,
  };
}

/**
 * Compatibility Quiz: admin-managed bilingual questions, one
 * submission per user (partial progress + submit), and server-side
 * compatibility summaries. Raw answers are private — only the owner
 * ever receives them (GET /quiz/me); compatibility, discover,
 * daily-picks and admin stats return aggregate scores/counts only.
 */
@Injectable()
export class QuizService implements OnModuleInit {
  private readonly logger = new Logger(QuizService.name);
  /** Memoized once the question table is known non-empty. */
  private seeded = false;
  private seeding: Promise<void> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async onModuleInit(): Promise<void> {
    // Best-effort seed on startup; never block/crash boot (e.g.
    // health-only runs without DATABASE_URL, or a deploy where the
    // migration has not landed yet). Read paths re-check lazily.
    if (process.env.VERCEL) {
      // Cold start: seed check is a DB transaction; never block boot
      // on it. Read paths call ensureSeeded() lazily regardless.
      void this.ensureSeeded().catch(() =>
        this.logger.warn('quiz seed check failed on startup; will retry on first read'),
      );
      return;
    }
    try {
      await this.ensureSeeded();
    } catch {
      this.logger.warn('quiz seed check failed on startup; will retry on first read');
    }
  }

  /**
   * Insert the 18 default questions only when the table is empty, so
   * admin edits/additions persist across restarts. Serialized with
   * an advisory lock so concurrent first reads cannot double-seed.
   */
  async ensureSeeded(): Promise<void> {
    if (this.seeded) return;
    this.seeding ??= (async () => {
      await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'quiz-seed'}))`;
        const count = await tx.quizQuestion.count();
        if (count > 0) return;
        await tx.quizQuestion.createMany({
          data: QUIZ_SEED_QUESTIONS.map((question) => ({
            category: question.category,
            textMy: question.textMy,
            textEn: question.textEn,
            type: question.type,
            options: question.options as unknown as Prisma.InputJsonValue,
            sortOrder: question.sortOrder,
          })),
        });
        this.logger.log(`seeded ${QUIZ_SEED_QUESTIONS.length} quiz questions`);
      });
      this.seeded = true;
    })();
    try {
      await this.seeding;
    } finally {
      this.seeding = null;
    }
  }

  private async activeQuestions(): Promise<QuizQuestion[]> {
    await this.ensureSeeded();
    return this.prisma.quizQuestion.findMany({
      where: { active: true },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    });
  }

  // ---- User ----------------------------------------------------------

  async getQuestions() {
    const questions = await this.activeQuestions();
    return { questions: questions.map(questionResponse) };
  }

  private progressResponse(
    submission: { answers: unknown; completedAt: Date | null } | null,
    questions: QuizQuestion[],
  ) {
    const stored = parseAnswers(submission?.answers);
    // Only answers to currently-active questions count (and are
    // returned), so progress stays consistent after admin edits.
    const answers: QuizAnswers = {};
    for (const question of questions) {
      if (stored[question.id]?.length) answers[question.id] = stored[question.id];
    }
    const answeredCount = Object.keys(answers).length;
    const totalQuestions = questions.length;
    return {
      answers,
      completedAt: submission?.completedAt ?? null,
      answeredCount,
      totalQuestions,
      progressPercent:
        totalQuestions === 0 ? 0 : Math.round((answeredCount / totalQuestions) * 100),
    };
  }

  async getMine(userId: string) {
    const [questions, submission] = await Promise.all([
      this.activeQuestions(),
      this.prisma.userQuizSubmission.findUnique({ where: { userId } }),
    ]);
    return this.progressResponse(submission, questions);
  }

  /**
   * Validate an answers payload against the active question set.
   * Unknown/inactive question ids, unknown option ids, duplicates
   * collapsing to empty, and >1 option on SINGLE are all rejected.
   * Empty arrays mean "not answered yet" and are dropped.
   */
  private validateAnswers(raw: unknown, questions: QuizQuestion[]): QuizAnswers {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new BadRequestException('answers must be an object of questionId to optionIds');
    }
    const entries = Object.entries(raw as Record<string, unknown>);
    if (entries.length > MAX_QUESTIONS) {
      throw new BadRequestException(`answers may contain at most ${MAX_QUESTIONS} questions`);
    }
    const byId = new Map(questions.map((question) => [question.id, question]));
    const answers: QuizAnswers = {};
    for (const [questionId, optionIds] of entries) {
      const question = byId.get(questionId);
      if (!question) {
        throw new BadRequestException(`Unknown or inactive question: ${questionId}`);
      }
      if (!Array.isArray(optionIds) || optionIds.some((id) => typeof id !== 'string')) {
        throw new BadRequestException(`answers[${questionId}] must be an array of option ids`);
      }
      const unique = [...new Set(optionIds as string[])];
      if (!unique.length) continue;
      if (unique.length > MAX_OPTIONS) {
        throw new BadRequestException(`answers[${questionId}] has too many options`);
      }
      if (question.type === 'SINGLE' && unique.length > 1) {
        throw new BadRequestException(`answers[${questionId}] accepts only one option`);
      }
      const validIds = new Set(parseOptions(question.options).map((option) => option.id));
      for (const optionId of unique) {
        if (!validIds.has(optionId)) {
          throw new BadRequestException(`Unknown option ${optionId} for question ${questionId}`);
        }
      }
      answers[questionId] = unique;
    }
    return answers;
  }

  /**
   * Save partial progress (resume later). Saving progress always
   * clears completedAt: a retake is in progress until re-submitted,
   * so compatibility scores pause rather than use stale answers.
   */
  async saveProgress(userId: string, rawAnswers: unknown) {
    const questions = await this.activeQuestions();
    const answers = this.validateAnswers(rawAnswers, questions);
    const submission = await this.prisma.userQuizSubmission.upsert({
      where: { userId },
      create: { userId, answers: answers as Prisma.InputJsonValue, completedAt: null },
      update: { answers: answers as Prisma.InputJsonValue, completedAt: null },
    });
    return this.progressResponse(submission, questions);
  }

  /** Submit: every active question must be answered validly. */
  async submit(userId: string, rawAnswers: unknown) {
    const questions = await this.activeQuestions();
    if (!questions.length) throw new BadRequestException('No active quiz questions');
    const answers = this.validateAnswers(rawAnswers, questions);
    if (!answersComplete(questions, answers)) {
      throw new BadRequestException('All quiz questions must be answered before submitting');
    }
    const completedAt = new Date();
    const submission = await this.prisma.userQuizSubmission.upsert({
      where: { userId },
      create: { userId, answers: answers as Prisma.InputJsonValue, completedAt },
      update: { answers: answers as Prisma.InputJsonValue, completedAt },
    });
    return this.progressResponse(submission, questions);
  }

  async deleteMine(userId: string) {
    await this.prisma.userQuizSubmission.deleteMany({ where: { userId } });
    return { deleted: true };
  }

  /**
   * Compatibility summary with another user. Blocked either way,
   * banned, deleted or unknown target => 404 (indistinguishable).
   * Either side incomplete => { available: false, reason:
   * 'INCOMPLETE' } with no score. Never returns raw answers.
   */
  async compatibility(userId: string, targetId: string) {
    if (targetId === userId) throw new NotFoundException('User not found');
    const target = await this.prisma.user.findUnique({
      where: { id: targetId },
      select: { id: true, isBanned: true, deletedAt: true },
    });
    if (!target || target.isBanned || target.deletedAt) {
      throw new NotFoundException('User not found');
    }
    const blocked = await this.prisma.block.findFirst({
      where: {
        OR: [
          { blockerId: userId, blockedId: targetId },
          { blockerId: targetId, blockedId: userId },
        ],
      },
      select: { id: true },
    });
    if (blocked) throw new NotFoundException('User not found');

    const [questions, submissions] = await Promise.all([
      this.activeQuestions(),
      this.prisma.userQuizSubmission.findMany({
        where: { userId: { in: [userId, targetId] } },
        select: { userId: true, answers: true, completedAt: true },
      }),
    ]);
    const byUser = new Map(submissions.map((s) => [s.userId, s]));
    const mine = byUser.get(userId);
    const theirs = byUser.get(targetId);
    const myAnswers = parseAnswers(mine?.answers);
    const theirAnswers = parseAnswers(theirs?.answers);
    if (
      !mine?.completedAt ||
      !theirs?.completedAt ||
      !answersComplete(questions, myAnswers) ||
      !answersComplete(questions, theirAnswers)
    ) {
      return { available: false, reason: 'INCOMPLETE' as const };
    }
    const result = computeCompatibility(questions, myAnswers, theirAnswers);
    if (!result) return { available: false, reason: 'INCOMPLETE' as const };
    return { available: true, ...result };
  }

  // ---- Admin ---------------------------------------------------------

  private validateOptions(raw: unknown[]): QuizOption[] {
    if (!Array.isArray(raw) || raw.length < 2 || raw.length > MAX_OPTIONS) {
      throw new BadRequestException(`options must contain 2-${MAX_OPTIONS} entries`);
    }
    const seen = new Set<string>();
    return raw.map((entry) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        throw new BadRequestException('each option must be { id, labelMy, labelEn }');
      }
      const { id, labelMy, labelEn } = entry as Record<string, unknown>;
      if (
        typeof id !== 'string' ||
        !/^[A-Za-z0-9_-]{1,64}$/.test(id) ||
        typeof labelMy !== 'string' ||
        !labelMy.trim() ||
        labelMy.length > 200 ||
        typeof labelEn !== 'string' ||
        !labelEn.trim() ||
        labelEn.length > 200
      ) {
        throw new BadRequestException('each option needs a valid id, labelMy and labelEn');
      }
      if (seen.has(id)) throw new BadRequestException(`duplicate option id: ${id}`);
      seen.add(id);
      return { id, labelMy: labelMy.trim(), labelEn: labelEn.trim() };
    });
  }

  private adminQuestionResponse(question: QuizQuestion) {
    return {
      ...questionResponse(question),
      active: question.active,
      createdAt: question.createdAt,
      updatedAt: question.updatedAt,
    };
  }

  async adminListQuestions() {
    await this.ensureSeeded();
    const questions = await this.prisma.quizQuestion.findMany({
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    });
    return { questions: questions.map((question) => this.adminQuestionResponse(question)) };
  }

  async adminCreateQuestion(adminId: string, dto: CreateQuizQuestionDto) {
    await this.ensureSeeded();
    const options = this.validateOptions(dto.options);
    const question = await this.prisma.quizQuestion.create({
      data: {
        category: dto.category,
        textMy: dto.textMy.trim(),
        textEn: dto.textEn.trim(),
        type: dto.type ?? 'SINGLE',
        options: options as unknown as Prisma.InputJsonValue,
        active: dto.active ?? true,
        sortOrder: dto.sortOrder ?? 0,
      },
    });
    await this.audit.record(
      adminId,
      AUDIT_ACTIONS.QUIZ_QUESTION_CREATE,
      { type: 'quiz_question', id: question.id },
      { category: question.category, type: question.type, active: question.active },
    );
    return { question: this.adminQuestionResponse(question) };
  }

  async adminUpdateQuestion(adminId: string, id: string, dto: UpdateQuizQuestionDto) {
    const existing = await this.prisma.quizQuestion.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Quiz question not found');
    const question = await this.prisma.quizQuestion.update({
      where: { id },
      data: {
        ...(dto.category !== undefined ? { category: dto.category } : {}),
        ...(dto.textMy !== undefined ? { textMy: dto.textMy.trim() } : {}),
        ...(dto.textEn !== undefined ? { textEn: dto.textEn.trim() } : {}),
        ...(dto.type !== undefined ? { type: dto.type } : {}),
        ...(dto.options !== undefined
          ? { options: this.validateOptions(dto.options) as unknown as Prisma.InputJsonValue }
          : {}),
        ...(dto.active !== undefined ? { active: dto.active } : {}),
        ...(dto.sortOrder !== undefined ? { sortOrder: dto.sortOrder } : {}),
      },
    });
    await this.audit.record(
      adminId,
      AUDIT_ACTIONS.QUIZ_QUESTION_UPDATE,
      { type: 'quiz_question', id: question.id },
      {
        category: question.category,
        type: question.type,
        active: question.active,
        fields: Object.keys(dto),
      },
    );
    return { question: this.adminQuestionResponse(question) };
  }

  /** Soft-disable: historical answers keep resolving, question leaves the quiz. */
  async adminDeleteQuestion(adminId: string, id: string) {
    const existing = await this.prisma.quizQuestion.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Quiz question not found');
    const question = await this.prisma.quizQuestion.update({
      where: { id },
      data: { active: false },
    });
    await this.audit.record(
      adminId,
      AUDIT_ACTIONS.QUIZ_QUESTION_DELETE,
      { type: 'quiz_question', id: question.id },
      { category: question.category, softDisabled: true },
    );
    return { question: this.adminQuestionResponse(question), deleted: true };
  }

  /** Aggregate-only stats; never includes personal answers. */
  async adminStats() {
    await this.ensureSeeded();
    const [totalQuestions, activeQuestions, submissions, completed, questions, sample] =
      await Promise.all([
        this.prisma.quizQuestion.count(),
        this.prisma.quizQuestion.count({ where: { active: true } }),
        this.prisma.userQuizSubmission.count(),
        this.prisma.userQuizSubmission.count({ where: { completedAt: { not: null } } }),
        this.prisma.quizQuestion.findMany({
          where: { active: true },
          select: { id: true, category: true, type: true },
        }),
        this.prisma.userQuizSubmission.findMany({
          where: { completedAt: { not: null } },
          orderBy: { completedAt: 'desc' },
          take: STATS_SAMPLE_SIZE,
          select: { answers: true },
        }),
      ]);

    // Average pairwise compatibility over a recent completed sample.
    const completeAnswers = sample
      .map((row) => parseAnswers(row.answers))
      .filter((answers) => answersComplete(questions, answers));
    let avgCompatibilityScore: number | null = null;
    if (completeAnswers.length >= 2) {
      let total = 0;
      let pairs = 0;
      for (let i = 0; i < completeAnswers.length; i += 1) {
        for (let j = i + 1; j < completeAnswers.length; j += 1) {
          const result = computeCompatibility(questions, completeAnswers[i], completeAnswers[j]);
          if (result) {
            total += result.score;
            pairs += 1;
          }
        }
      }
      if (pairs) avgCompatibilityScore = Math.round((total / pairs) * 10) / 10;
    }

    return {
      totalQuestions,
      activeQuestions,
      submissions,
      completed,
      completionRate: submissions === 0 ? 0 : Math.round((completed / submissions) * 1000) / 1000,
      avgCompatibilityScore,
    };
  }
}
