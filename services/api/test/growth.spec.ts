import { execFileSync } from 'child_process';
import { createHmac } from 'crypto';
import * as path from 'path';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Gender, UserRole } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { TokenService } from '../src/auth/token.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { EmbeddedPg, startEmbeddedPostgres } from './embedded-pg';

/**
 * Beta growth integration tests: invites/referrals, onboarding,
 * feedback, admin beta stats. Ephemeral embedded PostgreSQL + real
 * migrations (incl. beta_growth).
 */
const TEST_BOT_TOKEN = '123456:test-bot-token-for-growth-spec';

function signTelegramInitData(user: object, authDate: number): string {
  const params = new URLSearchParams({
    auth_date: String(authDate),
    query_id: 'test-query',
    user: JSON.stringify(user),
  });
  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(TEST_BOT_TOKEN).digest();
  const hash = createHmac('sha256', secret).update(dataCheckString).digest('hex');
  params.set('hash', hash);
  return params.toString();
}

describe('Beta growth', () => {
  let pg: EmbeddedPg;
  let app: INestApplication;
  let moduleRef: TestingModule;
  let prisma: PrismaService;
  const tokens = new Map<string, string>();
  const ids = new Map<string, string>();
  let inviteCode = '';
  let otherCode = '';

  async function seedUser(
    key: string,
    opts: { role?: UserRole; gender?: Gender; bio?: string; city?: string } = {},
  ) {
    const user = await prisma.user.create({
      data: {
        email: `${key}@example.com`,
        dateOfBirth: new Date('1998-01-15'),
        role: opts.role ?? 'USER',
        preferences: { create: {} },
        privacy: { create: {} },
        profile: {
          create: {
            displayName: key,
            gender: opts.gender ?? 'UNDISCLOSED',
            bio: opts.bio,
            city: opts.city ?? 'Yangon',
            countryCode: 'MM',
          },
        },
      },
    });
    ids.set(key, user.id);
    const issued = await moduleRef.get(TokenService).issue(user);
    tokens.set(key, issued.accessToken);
    return user;
  }

  const auth = (key: string) => ({ Authorization: `Bearer ${tokens.get(key)}` });

  beforeAll(async () => {
    pg = await startEmbeddedPostgres();
    process.env.NODE_ENV = 'test';
    process.env.DATABASE_URL = pg.databaseUrl;
    process.env.JWT_SECRET = 'test-jwt-secret-for-growth-spec-only';
    process.env.BOT_TOKEN = TEST_BOT_TOKEN;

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
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    await app.init();
    prisma = moduleRef.get(PrismaService);

    // Complete profiles: inviter + admin. Others incomplete (no bio/gender).
    const inviter = await seedUser('inviter', { gender: 'MALE', bio: 'Hello' });
    await seedUser('other');
    await seedUser('feedbackUser');
    await seedUser('admin', { role: 'ADMIN', gender: 'FEMALE', bio: 'Admin', city: 'Mandalay' });
    await seedUser('onboardingUser');
    // Inviter is Telegram-linked (for the self-referral check).
    await prisma.authProvider.create({
      data: { userId: inviter.id, provider: 'TELEGRAM', providerUserId: '555000111' },
    });
    await prisma.telegramAccount.create({
      data: { userId: inviter.id, telegramId: BigInt(555000111), username: 'inviter' },
    });
  });

  afterAll(async () => {
    if (prisma) await prisma.user.deleteMany();
    if (app) await app.close();
    for (const k of ['DATABASE_URL', 'JWT_SECRET', 'BOT_TOKEN']) {
      delete process.env[k];
    }
    if (pg) await pg.stop();
  });

  const http = () => request(app.getHttpServer());

  it('invite: get creates a stable code/link, share + public click increment', async () => {
    await http().get('/growth/invite').expect(401);
    await http().post('/growth/invite/share').expect(401);

    const first = await http().get('/growth/invite').set(auth('inviter')).expect(200);
    inviteCode = first.body.code;
    expect(inviteCode).toMatch(/^[A-Z0-9]{10}$/);
    expect(first.body.link).toBe(`https://t.me/loveverse_app_bot?startapp=ref_${inviteCode}`);
    expect(first.body).toMatchObject({ clicks: 0, shares: 0, successfulRegistrations: 0 });

    const again = await http().get('/growth/invite').set(auth('inviter')).expect(200);
    expect(again.body.code).toBe(inviteCode);

    await http().post('/growth/invite/share').set(auth('inviter')).expect(200);
    const shared = await http().post('/growth/invite/share').set(auth('inviter')).expect(200);
    expect(shared.body.shares).toBe(2);
    expect(shared.body.code).toBe(inviteCode);

    // Public click beacon: ref_ prefix, bare, and lowercase forms all count.
    for (const code of [`ref_${inviteCode}`, inviteCode, inviteCode.toLowerCase()]) {
      await http().post('/growth/invite/click').send({ code }).expect(200);
    }
    await http()
      .post('/growth/invite/click')
      .send({ code: `ref_${inviteCode.toLowerCase()}` })
      .expect(200);
    // Unknown code: silently 200, no error, no count.
    const unknown = await http()
      .post('/growth/invite/click')
      .send({ code: 'ref_DOESNOTEXIST' })
      .expect(200);
    expect(unknown.body).toEqual({ ok: true });

    const invite = await http().get('/growth/invite').set(auth('inviter')).expect(200);
    expect(invite.body).toMatchObject({ clicks: 4, shares: 2, successfulRegistrations: 0 });

    const referrals = await http().get('/growth/referrals').set(auth('inviter')).expect(200);
    expect(referrals.body).toEqual({
      invitesSent: 2,
      clicks: 4,
      successfulRegistrations: 0,
      conversionRate: 0,
      history: [],
    });
  });

  it('attribution: telegram + email new users; self/duplicate/unknown prevented', async () => {
    const otherInvite = await http().get('/growth/invite').set(auth('other')).expect(200);
    otherCode = otherInvite.body.code;
    const now = Math.floor(Date.now() / 1000);

    // New Telegram user registering with the invite code.
    const joined = await http()
      .post('/auth/telegram')
      .send({
        initData: signTelegramInitData({ id: 555000222, first_name: 'Referred' }, now),
        dateOfBirth: '2000-01-15',
        referralCode: `ref_${inviteCode}`,
      })
      .expect(200);
    expect(joined.body.user.onboardingCompleted).toBe(false);
    const referredId = joined.body.user.id;
    expect(await prisma.referralAttribution.count({ where: { referredUserId: referredId } })).toBe(
      1,
    );

    let referrals = await http().get('/growth/referrals').set(auth('inviter')).expect(200);
    expect(referrals.body.successfulRegistrations).toBe(1);
    expect(referrals.body.conversionRate).toBe(0.25);
    expect(referrals.body.history).toHaveLength(1);
    expect(referrals.body.history[0]).toMatchObject({
      displayName: 'Referred',
      status: 'registered',
    });
    // No private data leaks into referral history.
    expect(referrals.body.history[0]).not.toHaveProperty('email');
    expect(referrals.body.history[0]).not.toHaveProperty('telegramId');

    // Duplicate: the same (now existing) user logging in with another
    // code must not be re-attributed.
    await http()
      .post('/auth/telegram')
      .send({
        initData: signTelegramInitData({ id: 555000222, first_name: 'Referred' }, now),
        referralCode: otherCode,
      })
      .expect(200);
    expect(await prisma.referralAttribution.count({ where: { referredUserId: referredId } })).toBe(
      1,
    );
    const otherReferrals = await http().get('/growth/referrals').set(auth('other')).expect(200);
    expect(otherReferrals.body.successfulRegistrations).toBe(0);

    // Self: inviter logging in with their own code gets no attribution.
    await http()
      .post('/auth/telegram')
      .send({
        initData: signTelegramInitData({ id: 555000111, first_name: 'Inviter' }, now),
        referralCode: inviteCode,
      })
      .expect(200);
    expect(
      await prisma.referralAttribution.count({
        where: { referredUserId: ids.get('inviter') },
      }),
    ).toBe(0);

    // Email registration with a code attributes too.
    const emailJoined = await http()
      .post('/auth/register')
      .send({
        email: 'email-friend@example.com',
        password: 'password123',
        dateOfBirth: '2001-01-15',
        displayName: 'Email Friend',
        referralCode: inviteCode,
      })
      .expect(201);
    expect(
      await prisma.referralAttribution.count({
        where: { referredUserId: emailJoined.body.user.id },
      }),
    ).toBe(1);

    // Unknown code never blocks registration and creates nothing.
    const unknownJoined = await http()
      .post('/auth/register')
      .send({
        email: 'no-code@example.com',
        password: 'password123',
        dateOfBirth: '2001-01-15',
        referralCode: 'ref_NOPE1234',
      })
      .expect(201);
    expect(
      await prisma.referralAttribution.count({
        where: { referredUserId: unknownJoined.body.user.id },
      }),
    ).toBe(0);

    referrals = await http().get('/growth/referrals').set(auth('inviter')).expect(200);
    expect(referrals.body.successfulRegistrations).toBe(2);
    expect(referrals.body.conversionRate).toBe(0.5);
    expect(referrals.body.history).toHaveLength(2);
  });

  it('onboarding: /auth/me flag, complete is idempotent, lastActiveAt updates', async () => {
    const before = await http().get('/auth/me').set(auth('onboardingUser')).expect(200);
    expect(before.body.user.onboardingCompleted).toBe(false);
    expect(before.body.user.onboardingCompletedAt).toBeNull();
    // /auth/me refreshed lastActiveAt (seeded as null).
    const seeded = await prisma.user.findUnique({ where: { id: ids.get('onboardingUser') } });
    expect(seeded?.lastActiveAt).not.toBeNull();

    await http().post('/growth/onboarding/complete').expect(401);
    const done = await http()
      .post('/growth/onboarding/complete')
      .set(auth('onboardingUser'))
      .expect(200);
    expect(done.body.onboardingCompleted).toBe(true);
    expect(done.body.onboardingCompletedAt).toBeTruthy();

    const again = await http()
      .post('/growth/onboarding/complete')
      .set(auth('onboardingUser'))
      .expect(200);
    expect(again.body.onboardingCompletedAt).toBe(done.body.onboardingCompletedAt);

    const after = await http().get('/auth/me').set(auth('onboardingUser')).expect(200);
    expect(after.body.user.onboardingCompleted).toBe(true);
    expect(after.body.user.onboardingCompletedAt).toBe(done.body.onboardingCompletedAt);
  });

  it('feedback: submit, validation, 5/day limit, admin list/read, 403 non-admin', async () => {
    await http().post('/growth/feedback').send({ message: 'hi' }).expect(401);
    await http()
      .post('/growth/feedback')
      .set(auth('feedbackUser'))
      .send({ rating: 6, message: 'too many stars' })
      .expect(400);
    await http()
      .post('/growth/feedback')
      .set(auth('feedbackUser'))
      .send({ category: 'praise', message: 'bad category' })
      .expect(400);
    await http()
      .post('/growth/feedback')
      .set(auth('feedbackUser'))
      .send({ message: '' })
      .expect(400);

    const submissions = [
      { rating: 5, category: 'general', message: 'Love it' },
      { rating: 4, category: 'bug', message: 'Chat is slow' },
      { category: 'feature', message: 'Add voice notes' },
      { rating: 3, category: 'other', message: 'More cities please' },
      { rating: 5, category: 'general', message: 'Great beta' },
    ];
    let firstId = '';
    for (const body of submissions) {
      const res = await http().post('/growth/feedback').set(auth('feedbackUser')).send(body);
      expect(res.status).toBe(201);
      expect(res.body.feedback.status).toBe('NEW');
      expect(res.body.feedback.category).toBe(body.category);
      expect(res.body.feedback.message).toBe(body.message);
      firstId = res.body.feedback.id;
    }
    // 6th within 24h hits the daily limit.
    await http()
      .post('/growth/feedback')
      .set(auth('feedbackUser'))
      .send({ message: 'one too many' })
      .expect(429);

    // Non-admin is gated out of every admin growth endpoint.
    await http().get('/growth/admin/feedback').set(auth('other')).expect(403);
    await http().post(`/growth/admin/feedback/${firstId}/read`).set(auth('other')).expect(403);
    await http().get('/growth/admin/beta-stats').set(auth('other')).expect(403);
    await http().get('/growth/admin/feedback').expect(401);

    const list = await http().get('/growth/admin/feedback').set(auth('admin')).expect(200);
    expect(list.body.feedback).toHaveLength(5);
    expect(list.body.feedback[0].displayName).toBe('feedbackUser');
    expect(list.body.summary).toEqual({
      total: 5,
      new: 5,
      read: 0,
      averageRating: 4.25,
      ratingsCount: 4,
      byCategory: { general: 2, bug: 1, feature: 1, other: 1 },
    });

    const read = await http()
      .post(`/growth/admin/feedback/${firstId}/read`)
      .set(auth('admin'))
      .expect(200);
    expect(read.body.feedback.status).toBe('READ');
    await http()
      .post('/growth/admin/feedback/00000000-0000-4000-8000-000000000000/read')
      .set(auth('admin'))
      .expect(404);

    const after = await http().get('/growth/admin/feedback').set(auth('admin')).expect(200);
    expect(after.body.summary).toMatchObject({ total: 5, new: 4, read: 1 });
  });

  it('beta-stats: admin aggregates; 403 non-admin', async () => {
    await prisma.report.create({
      data: { reporterId: ids.get('inviter')!, reportedId: ids.get('other')!, reason: 'spam' },
    });
    // Deterministic activity windows: inviter today, feedbackUser 3d ago.
    await prisma.user.updateMany({ data: { lastActiveAt: null } });
    await prisma.user.update({
      where: { id: ids.get('inviter') },
      data: { lastActiveAt: new Date() },
    });
    await prisma.user.update({
      where: { id: ids.get('feedbackUser') },
      data: { lastActiveAt: new Date(Date.now() - 3 * 24 * 3600 * 1000) },
    });

    await http().get('/growth/admin/beta-stats').expect(401);
    const stats = await http().get('/growth/admin/beta-stats').set(auth('admin')).expect(200);
    // 5 seeded + telegram referred + 2 email registrations = 8 users,
    // 2 complete profiles (inviter, admin) = 25%.
    expect(stats.body).toEqual({
      totalUsers: 8,
      registrationsToday: 8,
      registrationsThisWeek: 8,
      dau: 1,
      wau: 2,
      mau: 2,
      retention: {
        d1: { cohort: 0, retained: 0, rate: 0 },
        d7: { cohort: 0, retained: 0, rate: 0 },
      },
      registrationsTrend: expect.any(Array),
      completeProfiles: 2,
      profileCompletionRate: 25,
      onboardingCompleted: 1,
      onboardingCompletionRate: 12.5,
      inviteConversion: 0.5,
      totalClicks: 4,
      totalShares: 2,
      successfulReferrals: 2,
      swipes: 0,
      swipesToday: 0,
      likes: 0,
      superlikes: 0,
      passes: 0,
      matches: 0,
      matchesToday: 0,
      conversations: 0,
      messages: 0,
      messagesToday: 0,
      blocks: 0,
      reports: 1,
      reportsOpen: 1,
      reportsByStatus: { OPEN: 1, REVIEWED: 0, RESOLVED: 0, DISMISSED: 0 },
      feedbackNew: 4,
      feedbackTotal: 5,
      feedbackAverageRating: 4.25,
      beta: {
        maxUsers: 0,
        inviteOnly: false,
        registrationOpen: true,
        dailyPicksLimit: 5,
        voiceIntroMaxBytes: 2097152,
        maintenanceMode: false,
        maintenanceMessageMy: expect.stringContaining('ပြုပြင်ထိန်းသိမ်းနေပါသည်'),
        maintenanceMessageEn: expect.stringContaining('under maintenance'),
        currentUsers: 8,
        spotsRemaining: null,
        updatedAt: expect.any(String),
        updatedById: null,
      },
    });
    expect(stats.body.registrationsTrend).toHaveLength(30);
    expect(
      stats.body.registrationsTrend.reduce((sum: number, d: { count: number }) => sum + d.count, 0),
    ).toBe(8);
  });
});
