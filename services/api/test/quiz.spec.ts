import { execFileSync } from 'child_process';
import * as path from 'path';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { TokenService } from '../src/auth/token.service';
import { scoreCandidate } from '../src/daily-picks/daily-picks.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { computeCompatibility, questionSimilarity } from '../src/quiz/compatibility';
import { QuizService } from '../src/quiz/quiz.service';
import { EmbeddedPg, startEmbeddedPostgres } from './embedded-pg';

/**
 * Compatibility Quiz backend: seed, progress save/resume, submit
 * validation, compatibility calc + privacy, block/banned 404,
 * incomplete, delete, retake, admin CRUD/stats/audit, non-admin
 * 403, discover + daily-picks compatibilityScore.
 * Ephemeral embedded PostgreSQL + real migrations (incl. quiz).
 */

const UNKNOWN_UUID = '00000000-0000-4000-8000-000000000000';
const CATEGORIES = [
  'PERSONALITY',
  'INTERESTS',
  'LIFESTYLE',
  'COMMUNICATION',
  'RELATIONSHIP_GOALS',
  'VALUES',
];

interface Question {
  id: string;
  category: string;
  textMy: string;
  textEn: string;
  type: 'SINGLE' | 'MULTI';
  options: { id: string; labelMy: string; labelEn: string }[];
  sortOrder: number;
}

describe('Compatibility calc (unit)', () => {
  it('single: same=1 different=0; multi: Jaccard; unanswered=null', () => {
    expect(questionSimilarity('SINGLE', ['a'], ['a'])).toBe(1);
    expect(questionSimilarity('SINGLE', ['a'], ['b'])).toBe(0);
    expect(questionSimilarity('MULTI', ['a', 'b'], ['b', 'c'])).toBeCloseTo(1 / 3);
    expect(questionSimilarity('MULTI', ['a', 'b'], ['a', 'b'])).toBe(1);
    expect(questionSimilarity('SINGLE', [], ['a'])).toBeNull();
    expect(questionSimilarity('MULTI', undefined, ['a'])).toBeNull();
  });

  it('category averages with equal category weighting; strengths/differences', () => {
    const questions = [
      { id: 'q1', category: 'PERSONALITY' as const, type: 'SINGLE' as const },
      { id: 'q2', category: 'PERSONALITY' as const, type: 'SINGLE' as const },
      { id: 'q3', category: 'VALUES' as const, type: 'MULTI' as const },
    ];
    const result = computeCompatibility(
      questions,
      { q1: ['a'], q2: ['a'], q3: ['x', 'y'] },
      { q1: ['a'], q2: ['b'], q3: ['x', 'y'] },
    );
    // PERSONALITY 50, VALUES 100 -> overall 75 (equal category weight,
    // not per-question weight which would give 67).
    expect(result?.score).toBe(75);
    expect(result?.categories).toEqual([
      { category: 'PERSONALITY', score: 50 },
      { category: 'VALUES', score: 100 },
    ]);
    expect(result?.strengths).toContain('VALUES');
    expect(result?.differences).toContain('PERSONALITY');
    expect(computeCompatibility(questions, {}, {})).toBeNull();
  });

  it('daily-picks scoreCandidate: quiz boost up to +15, null = no boost', () => {
    const base = {
      id: UNKNOWN_UUID,
      email: null,
      emailVerified: null,
      passwordHash: null,
      role: 'USER' as const,
      dateOfBirth: new Date('2000-01-15'),
      isBanned: false,
      lastActiveAt: null,
      onboardingCompletedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      deletedAt: null,
      profile: null,
      preferences: null,
    };
    const now = new Date();
    const noQuiz = scoreCandidate(base, base, now, null);
    expect(scoreCandidate(base, base, now)).toBe(noQuiz);
    expect(scoreCandidate(base, base, now, 100)).toBe(noQuiz + 15);
    expect(scoreCandidate(base, base, now, 0)).toBe(noQuiz);
  });
});

describe('Compatibility Quiz (integration)', () => {
  let pg: EmbeddedPg;
  let app: INestApplication;
  let moduleRef: TestingModule;
  let prisma: PrismaService;
  const tokens = new Map<string, string>();
  const ids = new Map<string, string>();
  let questions: Question[] = [];

  async function seedUser(
    key: string,
    opts: { role?: string; isBanned?: boolean; deletedAt?: Date } = {},
  ) {
    const user = await prisma.user.create({
      data: {
        email: `${key}@example.com`,
        dateOfBirth: new Date('2000-01-15'),
        role: (opts.role ?? 'USER') as never,
        isBanned: opts.isBanned ?? false,
        deletedAt: opts.deletedAt ?? null,
        lastActiveAt: new Date(),
        preferences: { create: {} },
        privacy: { create: {} },
        profile: {
          create: { displayName: key, gender: 'FEMALE', city: 'Yangon', interests: ['music'] },
        },
      },
    });
    ids.set(key, user.id);
    const issued = await moduleRef.get(TokenService).issue(user);
    tokens.set(key, issued.accessToken);
    return user;
  }

  const auth = (key: string) => ({ Authorization: `Bearer ${tokens.get(key)}` });
  const http = () => request(app.getHttpServer());

  /** First-option answers (MULTI: first two options). */
  const answersA = () =>
    Object.fromEntries(
      questions.map((q) => [
        q.id,
        q.type === 'MULTI' ? [q.options[0].id, q.options[1].id] : [q.options[0].id],
      ]),
    );
  /** Opposite answers: last option (MULTI: last two, disjoint from A). */
  const answersOpposite = () =>
    Object.fromEntries(
      questions.map((q) => [
        q.id,
        q.type === 'MULTI'
          ? [q.options[q.options.length - 2].id, q.options[q.options.length - 1].id]
          : [q.options[q.options.length - 1].id],
      ]),
    );

  beforeAll(async () => {
    pg = await startEmbeddedPostgres();
    process.env.NODE_ENV = 'test';
    process.env.DATABASE_URL = pg.databaseUrl;
    process.env.JWT_SECRET = 'test-secret-test-secret-test-secret-0123456789';

    const prismaBin = path.join(__dirname, '..', 'node_modules', '.bin', 'prisma');
    execFileSync(prismaBin, ['migrate', 'deploy'], {
      cwd: path.join(__dirname, '..'),
      env: {
        ...process.env,
        PRISMA_ENGINES_MIRROR:
          process.env.PRISMA_ENGINES_MIRROR ?? 'https://registry.npmmirror.com/-/binary/prisma',
      },
      encoding: 'utf-8',
    });

    moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const expressApp = moduleRef.createNestApplication<NestExpressApplication>({
      bodyParser: false,
    });
    expressApp.useBodyParser('json', { limit: '8mb' });
    expressApp.useBodyParser('urlencoded', { limit: '8mb', extended: true });
    app = expressApp;
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    await app.init();
    prisma = moduleRef.get(PrismaService);

    await seedUser('alice');
    await seedUser('bob');
    await seedUser('carol');
    await seedUser('dave');
    await seedUser('erin');
    await seedUser('banned', { isBanned: true });
    await seedUser('gone', { deletedAt: new Date() });
    await seedUser('admin', { role: 'ADMIN' });
  });

  afterAll(async () => {
    if (prisma) await prisma.user.deleteMany();
    if (app) await app.close();
    if (pg) await pg.stop();
    for (const k of ['DATABASE_URL', 'JWT_SECRET', 'BOT_TOKEN']) delete process.env[k];
  });

  it('seed: 18 bilingual questions, 3 per category, sorted, idempotent', async () => {
    const res = await http().get('/quiz/questions').set(auth('alice')).expect(200);
    questions = res.body.questions;
    expect(questions).toHaveLength(18);
    for (const category of CATEGORIES) {
      expect(questions.filter((q) => q.category === category)).toHaveLength(3);
    }
    const sortOrders = questions.map((q) => q.sortOrder);
    expect([...sortOrders].sort((a, b) => a - b)).toEqual(sortOrders);
    for (const q of questions) {
      expect(q.textMy.length).toBeGreaterThan(0);
      expect(q.textEn.length).toBeGreaterThan(0);
      expect(q.options).toHaveLength(4);
      for (const option of q.options) {
        expect(option.labelMy.length).toBeGreaterThan(0);
        expect(option.labelEn.length).toBeGreaterThan(0);
      }
    }
    expect(questions.some((q) => q.type === 'MULTI')).toBe(true);
    expect(questions.some((q) => q.type === 'SINGLE')).toBe(true);

    // Re-running the seed check (fresh memo) must not duplicate.
    const service = moduleRef.get(QuizService) as unknown as {
      seeded: boolean;
      ensureSeeded: () => Promise<void>;
    };
    service.seeded = false;
    await service.ensureSeeded();
    expect(await prisma.quizQuestion.count()).toBe(18);

    await http().get('/quiz/questions').expect(401);
    await http().get('/quiz/me').expect(401);
  });

  it('progress: save partial, resume via GET /quiz/me, validation errors', async () => {
    const empty = await http().get('/quiz/me').set(auth('dave')).expect(200);
    expect(empty.body).toMatchObject({
      answers: {},
      completedAt: null,
      answeredCount: 0,
      totalQuestions: 18,
      progressPercent: 0,
    });

    const partial = Object.fromEntries(Object.entries(answersA()).slice(0, 5));
    const saved = await http()
      .put('/quiz/me/progress')
      .set(auth('dave'))
      .send({ answers: partial })
      .expect(200);
    expect(saved.body.answeredCount).toBe(5);
    expect(saved.body.progressPercent).toBe(28);
    expect(saved.body.completedAt).toBeNull();

    const resumed = await http().get('/quiz/me').set(auth('dave')).expect(200);
    expect(resumed.body.answers).toEqual(partial);
    expect(resumed.body.answeredCount).toBe(5);

    // Unknown question / unknown option / SINGLE with 2 options.
    await http()
      .put('/quiz/me/progress')
      .set(auth('dave'))
      .send({ answers: { [UNKNOWN_UUID]: ['x'] } })
      .expect(400);
    await http()
      .put('/quiz/me/progress')
      .set(auth('dave'))
      .send({ answers: { [questions[0].id]: ['nope'] } })
      .expect(400);
    const single = questions.find((q) => q.type === 'SINGLE')!;
    await http()
      .put('/quiz/me/progress')
      .set(auth('dave'))
      .send({ answers: { [single.id]: [single.options[0].id, single.options[1].id] } })
      .expect(400);
    await http()
      .put('/quiz/me/progress')
      .set(auth('dave'))
      .send({ answers: 'not-an-object' })
      .expect(400);
  });

  it('submit: incomplete rejected; complete sets completedAt', async () => {
    const partial = Object.fromEntries(Object.entries(answersA()).slice(0, 5));
    await http().post('/quiz/me/submit').set(auth('dave')).send({ answers: partial }).expect(400);

    for (const [key, answers] of [
      ['alice', answersA()],
      ['bob', answersA()],
      ['carol', answersOpposite()],
    ] as const) {
      const res = await http().post('/quiz/me/submit').set(auth(key)).send({ answers }).expect(200);
      expect(res.body.answeredCount).toBe(18);
      expect(res.body.progressPercent).toBe(100);
      expect(res.body.completedAt).toBeTruthy();
    }
  });

  it('compatibility: identical=100, opposite=0, summary only (no raw answers)', async () => {
    const same = await http()
      .get(`/quiz/compatibility/${ids.get('bob')}`)
      .set(auth('alice'))
      .expect(200);
    expect(same.body.available).toBe(true);
    expect(same.body.score).toBe(100);
    expect(same.body.categories).toHaveLength(6);
    expect(same.body.categories.every((c: { score: number }) => c.score === 100)).toBe(true);
    expect(same.body.strengths.length).toBeGreaterThan(0);
    expect(same.body).not.toHaveProperty('answers');
    // Bob's raw option ids must never appear in the summary.
    expect(JSON.stringify(same.body)).not.toContain(questions[0].options[0].id);

    const opposite = await http()
      .get(`/quiz/compatibility/${ids.get('carol')}`)
      .set(auth('alice'))
      .expect(200);
    expect(opposite.body.available).toBe(true);
    expect(opposite.body.score).toBe(0);
    expect(opposite.body.differences.length).toBeGreaterThan(0);
    expect(JSON.stringify(opposite.body)).not.toContain(
      questions[0].options[questions[0].options.length - 1].id,
    );
  });

  it('compatibility: incomplete either side -> available:false, no score', async () => {
    // Dave has partial progress only; erin never started.
    for (const target of ['dave', 'erin']) {
      const res = await http()
        .get(`/quiz/compatibility/${ids.get(target)}`)
        .set(auth('alice'))
        .expect(200);
      expect(res.body).toEqual({ available: false, reason: 'INCOMPLETE' });
    }
    // Viewer incomplete too.
    const res = await http()
      .get(`/quiz/compatibility/${ids.get('alice')}`)
      .set(auth('dave'))
      .expect(200);
    expect(res.body).toEqual({ available: false, reason: 'INCOMPLETE' });
  });

  it('compatibility: blocked either way / banned / deleted / unknown / self -> 404', async () => {
    await http()
      .get(`/quiz/compatibility/${ids.get('banned')}`)
      .set(auth('alice'))
      .expect(404);
    await http()
      .get(`/quiz/compatibility/${ids.get('gone')}`)
      .set(auth('alice'))
      .expect(404);
    await http().get(`/quiz/compatibility/${UNKNOWN_UUID}`).set(auth('alice')).expect(404);
    await http()
      .get(`/quiz/compatibility/${ids.get('alice')}`)
      .set(auth('alice'))
      .expect(404);

    await prisma.block.create({
      data: { blockerId: ids.get('carol')!, blockedId: ids.get('alice')! },
    });
    await http()
      .get(`/quiz/compatibility/${ids.get('carol')}`)
      .set(auth('alice'))
      .expect(404);
    await prisma.block.deleteMany({
      where: { blockerId: ids.get('carol')!, blockedId: ids.get('alice')! },
    });
    await http()
      .get(`/quiz/compatibility/${ids.get('carol')}`)
      .set(auth('alice'))
      .expect(200);
  });

  it('discover + daily-picks: compatibilityScore field (100 / null), nobody excluded', async () => {
    const discover = await http().get('/discover?limit=50').set(auth('alice')).expect(200);
    const byId = new Map<string, { id: string; compatibilityScore: number | null }>(
      discover.body.profiles.map((p: { id: string; compatibilityScore: number | null }) => [
        p.id,
        p,
      ]),
    );
    expect(byId.get(ids.get('bob')!)?.compatibilityScore).toBe(100);
    expect(byId.get(ids.get('carol')!)?.compatibilityScore).toBe(0);
    // Erin never took the quiz: still in discover, score null.
    expect(byId.has(ids.get('erin')!)).toBe(true);
    expect(byId.get(ids.get('erin')!)?.compatibilityScore).toBeNull();
    for (const profile of discover.body.profiles) {
      expect(profile).toHaveProperty('compatibilityScore');
      expect(profile).not.toHaveProperty('answers');
    }

    const picks = await http().get('/daily-picks').set(auth('alice')).expect(200);
    expect(picks.body.picks.length).toBeGreaterThan(0);
    for (const pick of picks.body.picks) {
      expect(pick.candidate).toHaveProperty('compatibilityScore');
      expect(pick.candidate).not.toHaveProperty('answers');
    }
    const bobPick = picks.body.picks.find(
      (p: { candidate: { id: string } }) => p.candidate.id === ids.get('bob'),
    );
    if (bobPick) expect(bobPick.candidate.compatibilityScore).toBe(100);
  });

  it('retake: saving progress clears completedAt until re-submit', async () => {
    const partial = Object.fromEntries(Object.entries(answersA()).slice(0, 3));
    const saved = await http()
      .put('/quiz/me/progress')
      .set(auth('alice'))
      .send({ answers: partial })
      .expect(200);
    expect(saved.body.completedAt).toBeNull();

    const during = await http()
      .get(`/quiz/compatibility/${ids.get('bob')}`)
      .set(auth('alice'))
      .expect(200);
    expect(during.body).toEqual({ available: false, reason: 'INCOMPLETE' });

    await http()
      .post('/quiz/me/submit')
      .set(auth('alice'))
      .send({ answers: answersA() })
      .expect(200);
    const after = await http()
      .get(`/quiz/compatibility/${ids.get('bob')}`)
      .set(auth('alice'))
      .expect(200);
    expect(after.body.score).toBe(100);
  });

  it('delete: DELETE /quiz/me removes the submission', async () => {
    await http()
      .put('/quiz/me/progress')
      .set(auth('erin'))
      .send({ answers: Object.fromEntries(Object.entries(answersA()).slice(0, 2)) })
      .expect(200);
    await http().delete('/quiz/me').set(auth('erin')).expect(200);
    const me = await http().get('/quiz/me').set(auth('erin')).expect(200);
    expect(me.body).toMatchObject({ answers: {}, completedAt: null, answeredCount: 0 });
    expect(
      await prisma.userQuizSubmission.findUnique({ where: { userId: ids.get('erin')! } }),
    ).toBeNull();
    // Deleting again is a no-op success.
    await http().delete('/quiz/me').set(auth('erin')).expect(200);
  });

  it('admin: non-admin 403 on every admin quiz route', async () => {
    await http().get('/admin/quiz/questions').set(auth('alice')).expect(403);
    await http().get('/admin/quiz/stats').set(auth('alice')).expect(403);
    await http()
      .post('/admin/quiz/questions')
      .set(auth('alice'))
      .send({
        category: 'VALUES',
        textMy: 'x',
        textEn: 'x',
        options: [
          { id: 'a', labelMy: 'က', labelEn: 'A' },
          { id: 'b', labelMy: 'ခ', labelEn: 'B' },
        ],
      })
      .expect(403);
    await http()
      .put(`/admin/quiz/questions/${questions[0].id}`)
      .set(auth('alice'))
      .send({})
      .expect(403);
    await http().delete(`/admin/quiz/questions/${questions[0].id}`).set(auth('alice')).expect(403);
    await http().get('/admin/quiz/stats').expect(401);
  });

  it('admin: CRUD (soft-disable on DELETE) + stats + audit, no personal answers', async () => {
    const created = await http()
      .post('/admin/quiz/questions')
      .set(auth('admin'))
      .send({
        category: 'VALUES',
        textMy: 'အပိုမေးခွန်း?',
        textEn: 'Extra question?',
        type: 'SINGLE',
        sortOrder: 99,
        options: [
          { id: 'yes', labelMy: 'ဟုတ်ကဲ့', labelEn: 'Yes' },
          { id: 'no', labelMy: 'မဟုတ်ပါ', labelEn: 'No' },
        ],
      })
      .expect(201);
    const extraId = created.body.question.id as string;
    expect(created.body.question.active).toBe(true);

    // Invalid options rejected.
    await http()
      .post('/admin/quiz/questions')
      .set(auth('admin'))
      .send({
        category: 'VALUES',
        textMy: 'x',
        textEn: 'x',
        options: [{ id: 'only', labelMy: 'က', labelEn: 'A' }],
      })
      .expect(400);

    const updated = await http()
      .put(`/admin/quiz/questions/${extraId}`)
      .set(auth('admin'))
      .send({ textEn: 'Extra question (edited)?', sortOrder: 100 })
      .expect(200);
    expect(updated.body.question.textEn).toBe('Extra question (edited)?');
    expect(updated.body.question.sortOrder).toBe(100);
    await http()
      .put(`/admin/quiz/questions/${UNKNOWN_UUID}`)
      .set(auth('admin'))
      .send({ textEn: 'x' })
      .expect(404);

    // While the extra question is active, previously completed users
    // are incomplete again (new question unanswered).
    const incomplete = await http()
      .get(`/quiz/compatibility/${ids.get('bob')}`)
      .set(auth('alice'))
      .expect(200);
    expect(incomplete.body).toEqual({ available: false, reason: 'INCOMPLETE' });

    const removed = await http()
      .delete(`/admin/quiz/questions/${extraId}`)
      .set(auth('admin'))
      .expect(200);
    expect(removed.body.question.active).toBe(false);
    await http().delete(`/admin/quiz/questions/${UNKNOWN_UUID}`).set(auth('admin')).expect(404);

    // Disabled question leaves the user quiz; admin list still shows it.
    const userQuestions = await http().get('/quiz/questions').set(auth('alice')).expect(200);
    expect(userQuestions.body.questions).toHaveLength(18);
    const adminQuestions = await http().get('/admin/quiz/questions').set(auth('admin')).expect(200);
    expect(adminQuestions.body.questions).toHaveLength(19);
    expect(
      adminQuestions.body.questions.find((q: { id: string }) => q.id === extraId)?.active,
    ).toBe(false);

    // Compatibility restored once the extra question is disabled.
    const restored = await http()
      .get(`/quiz/compatibility/${ids.get('bob')}`)
      .set(auth('alice'))
      .expect(200);
    expect(restored.body.score).toBe(100);

    const stats = await http().get('/admin/quiz/stats').set(auth('admin')).expect(200);
    expect(stats.body.totalQuestions).toBe(19);
    expect(stats.body.activeQuestions).toBe(18);
    // alice, bob, carol completed; dave partial. (erin deleted hers.)
    expect(stats.body.submissions).toBe(4);
    expect(stats.body.completed).toBe(3);
    expect(stats.body.completionRate).toBe(0.75);
    // Pairs: alice-bob 100, alice-carol 0, bob-carol 0 -> avg 33.3.
    expect(stats.body.avgCompatibilityScore).toBe(33.3);
    expect(JSON.stringify(stats.body)).not.toContain('answers');

    const audit = await prisma.adminAuditLog.findMany({
      where: { action: { startsWith: 'quiz_question.' } },
      orderBy: { createdAt: 'asc' },
    });
    expect(audit.map((row) => row.action)).toEqual([
      'quiz_question.create',
      'quiz_question.update',
      'quiz_question.delete',
    ]);
    expect(audit.every((row) => row.adminId === ids.get('admin'))).toBe(true);
    expect(audit.every((row) => row.targetId === extraId)).toBe(true);
  });
});
