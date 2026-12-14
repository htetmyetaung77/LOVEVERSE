import { execFileSync } from 'child_process';
import { createHmac } from 'crypto';
import * as path from 'path';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { UserRole } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { normalizeRoute } from '../src/audit/rate-limit-counter.service';
import { isDisposableEmail } from '../src/auth/auth.service';
import { GoogleAuthService } from '../src/auth/google.service';
import { TokenService } from '../src/auth/token.service';
import { profileCompletionReminder } from '../src/bot/bot.commands';
import { PrismaService } from '../src/prisma/prisma.service';
import { EmbeddedPg, startEmbeddedPostgres } from './embedded-pg';

/**
 * Admin ops: registrationOpen gate + disposable-email block, analytics
 * (mau/retention/trend), trust & safety (moderation queue/dismiss/
 * flags, audit logs), announcements CRUD + public current, and
 * rate-limit monitoring. Ephemeral embedded PG, real migrations.
 */
const TEST_BOT_TOKEN = '123456:test-bot-token-for-admin-ops';
const ADMIN_TG_ID = 999111222;
const CAROL_TG_ID = 999111333;
const DAY = 24 * 3600 * 1000;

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
const tgNow = () => Math.floor(Date.now() / 1000);

describe('Admin ops (trust & safety, announcements, analytics)', () => {
  let pg: EmbeddedPg;
  let app: INestApplication;
  let moduleRef: TestingModule;
  let prisma: PrismaService;
  const tokens = new Map<string, string>();
  const ids = new Map<string, string>();

  async function seedUser(
    key: string,
    opts: { role?: UserRole; password?: string; displayName?: string; profile?: boolean } = {},
  ) {
    const user = await prisma.user.create({
      data: {
        email: `${key}@example.com`,
        passwordHash: opts.password ? await bcrypt.hash(opts.password, 4) : undefined,
        dateOfBirth: new Date('1998-01-15'),
        role: opts.role ?? 'USER',
        lastActiveAt: new Date(),
        preferences: { create: {} },
        privacy: { create: {} },
        ...(opts.profile === false
          ? {}
          : {
              profile: {
                create: {
                  displayName: opts.displayName ?? key,
                  gender: 'FEMALE' as const,
                  bio: 'hello',
                  city: 'Yangon',
                  countryCode: 'MM',
                },
              },
            }),
      },
    });
    ids.set(key, user.id);
    const issued = await moduleRef.get(TokenService).issue(user);
    tokens.set(key, issued.accessToken);
    return user;
  }
  const auth = (key: string) => ({ Authorization: `Bearer ${tokens.get(key)}` });
  const http = () => request(app.getHttpServer());
  const setBeta = (body: object) =>
    http().put('/admin/beta-settings').set(auth('admin')).send(body);

  beforeAll(async () => {
    pg = await startEmbeddedPostgres();
    process.env.NODE_ENV = 'test';
    process.env.DATABASE_URL = pg.databaseUrl;
    process.env.JWT_SECRET = 'test-jwt-secret-admin-ops';
    process.env.BOT_TOKEN = TEST_BOT_TOKEN;
    process.env.ADMIN_TELEGRAM_IDS = String(ADMIN_TG_ID);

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

    moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(GoogleAuthService)
      .useValue({
        verify: async () => ({
          sub: 'google-sub-ops',
          email: 'google.ops@example.com',
          emailVerified: true,
          name: 'Google Ops',
        }),
      })
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    await app.init();
    prisma = moduleRef.get(PrismaService);

    await seedUser('admin', { role: 'ADMIN', displayName: 'AdminName' });
    await seedUser('alice', { password: 'alice-password-1', displayName: 'AliceName' });
    await seedUser('bob', { displayName: 'BobName' });
    await seedUser('dave', { displayName: 'DaveName' });
    const carol = await seedUser('carol', { displayName: 'CarolName' });
    await prisma.user.update({ where: { id: carol.id }, data: { email: null } });
    await prisma.authProvider.create({
      data: { userId: carol.id, provider: 'TELEGRAM', providerUserId: String(CAROL_TG_ID) },
    });
    await prisma.telegramAccount.create({
      data: { userId: carol.id, telegramId: BigInt(CAROL_TG_ID), username: 'carol' },
    });
  });

  afterAll(async () => {
    if (app) await app.close();
    for (const k of ['DATABASE_URL', 'JWT_SECRET', 'BOT_TOKEN', 'ADMIN_TELEGRAM_IDS']) {
      delete process.env[k];
    }
    if (pg) await pg.stop();
  });

  it('units: disposable domains, route normalization, bot profile reminder', () => {
    expect(isDisposableEmail('x@mailinator.com')).toBe(true);
    expect(isDisposableEmail('x@sub.yopmail.com')).toBe(true);
    expect(isDisposableEmail('x@example.com')).toBe(false);
    expect(isDisposableEmail('x@gmail.com')).toBe(false);
    expect(normalizeRoute('/admin/users/123e4567-e89b-12d3-a456-426614174000/ban?x=1')).toBe(
      '/admin/users/:id/ban',
    );
    expect(normalizeRoute(undefined)).toBe('unknown');
    const incomplete = profileCompletionReminder({
      displayName: 'A',
      bio: null,
      city: null,
      gender: 'FEMALE',
      photos: [],
    });
    expect(incomplete).toContain('Your profile is incomplete');
    expect(incomplete).toContain('Profile');
    expect(
      profileCompletionReminder({
        displayName: 'A',
        bio: 'hi',
        city: 'Yangon',
        gender: 'FEMALE',
        photos: ['https://example.com/p.jpg'],
      }),
    ).toBeNull();
    expect(profileCompletionReminder(null)).not.toBeNull();
  });

  it('registrationOpen: disposable blocked; closed gate rejects new email/telegram/google, existing + admin exempt', async () => {
    const initial = await http().get('/admin/beta-settings').set(auth('admin')).expect(200);
    expect(initial.body.registrationOpen).toBe(true);

    const disposable = await http()
      .post('/auth/register')
      .send({
        email: 'throwaway@mailinator.com',
        password: 'password-123',
        dateOfBirth: '2000-01-15',
      })
      .expect(400);
    expect(disposable.body.code).toBe('DISPOSABLE_EMAIL');
    expect(await prisma.user.count({ where: { email: 'throwaway@mailinator.com' } })).toBe(0);

    const closed = await setBeta({ registrationOpen: false });
    expect(closed.status).toBe(200);
    expect(closed.body.registrationOpen).toBe(false);

    const emailBlocked = await http()
      .post('/auth/register')
      .send({ email: 'newops@example.com', password: 'password-123', dateOfBirth: '2000-01-15' })
      .expect(403);
    expect(emailBlocked.body).toMatchObject({ statusCode: 403, code: 'REGISTRATION_CLOSED' });

    const tgBlocked = await http()
      .post('/auth/telegram')
      .send({
        initData: signTelegramInitData({ id: 999111444, first_name: 'New' }, tgNow()),
        dateOfBirth: '2000-01-15',
      })
      .expect(403);
    expect(tgBlocked.body.code).toBe('REGISTRATION_CLOSED');

    const googleBlocked = await http()
      .post('/auth/google')
      .send({ idToken: 'mock-google-token', dateOfBirth: '2000-01-15' })
      .expect(403);
    expect(googleBlocked.body.code).toBe('REGISTRATION_CLOSED');

    // Existing users sign in as usual on every channel.
    await http()
      .post('/auth/login')
      .send({ email: 'alice@example.com', password: 'alice-password-1' })
      .expect(200);
    await http()
      .post('/auth/telegram')
      .send({ initData: signTelegramInitData({ id: CAROL_TG_ID, first_name: 'Carol' }, tgNow()) })
      .expect(200);

    // ADMIN_TELEGRAM_IDS first sign-in is exempt, like the other gates.
    const adminJoin = await http()
      .post('/auth/telegram')
      .send({
        initData: signTelegramInitData({ id: ADMIN_TG_ID, first_name: 'Boss' }, tgNow()),
        dateOfBirth: '1990-01-15',
      })
      .expect(200);
    expect(adminJoin.body.user.role).toBe('ADMIN');

    // Reopening lets the same registration through.
    await setBeta({ registrationOpen: true }).then((r) => expect(r.status).toBe(200));
    await http()
      .post('/auth/register')
      .send({ email: 'newops@example.com', password: 'password-123', dateOfBirth: '2000-01-15' })
      .expect(201);
  });

  it('announcements: public current, admin CRUD, validation, auth', async () => {
    await http().get('/announcements/current').expect(200, { announcement: null });

    const payload = {
      titleMy: 'မင်္ဂလာပါ',
      bodyMy: 'ကြေညာချက် အကြောင်းအရာ',
      titleEn: 'Hello',
      bodyEn: 'Announcement body',
    };
    await http().post('/admin/announcements').send(payload).expect(401);
    await http().post('/admin/announcements').set(auth('alice')).send(payload).expect(403);
    await http()
      .post('/admin/announcements')
      .set(auth('admin'))
      .send({ ...payload, titleEn: '' })
      .expect(400);
    await http()
      .post('/admin/announcements')
      .set(auth('admin'))
      .send({ ...payload, bodyEn: 'x'.repeat(2001) })
      .expect(400);
    await http()
      .post('/admin/announcements')
      .set(auth('admin'))
      .send({ ...payload, titleMy: '   ' })
      .expect(400);

    const created = await http()
      .post('/admin/announcements')
      .set(auth('admin'))
      .send(payload)
      .expect(201);
    expect(created.body.announcement).toMatchObject({ ...payload, published: false });
    const announcementId = created.body.announcement.id as string;

    // Draft is not public yet.
    await http().get('/announcements/current').expect(200, { announcement: null });
    const list = await http().get('/admin/announcements').set(auth('admin')).expect(200);
    expect(list.body.announcements).toHaveLength(1);
    await http().get('/admin/announcements').set(auth('alice')).expect(403);

    const published = await http()
      .put(`/admin/announcements/${announcementId}`)
      .set(auth('admin'))
      .send({ published: true, titleEn: 'Hello beta' })
      .expect(200);
    expect(published.body.announcement).toMatchObject({ published: true, titleEn: 'Hello beta' });

    const current = await http().get('/announcements/current').expect(200);
    expect(current.body.announcement).toMatchObject({
      id: announcementId,
      titleEn: 'Hello beta',
      published: true,
    });

    const unknownId = '00000000-0000-4000-8000-000000000000';
    await http()
      .put(`/admin/announcements/${unknownId}`)
      .set(auth('admin'))
      .send({ published: true })
      .expect(404);

    await http().delete(`/admin/announcements/${announcementId}`).set(auth('admin')).expect(200);
    await http().get('/announcements/current').expect(200, { announcement: null });
    await http().delete(`/admin/announcements/${announcementId}`).set(auth('admin')).expect(404);
  });

  it('moderation: queue oldest-first + counts, dismiss, flags (privacy-safe)', async () => {
    const now = Date.now();
    const mk = (reporter: string, reported: string, reason: string, ageMs: number) =>
      prisma.report.create({
        data: {
          reporterId: ids.get(reporter)!,
          reportedId: ids.get(reported)!,
          reason,
          details: `${reason} details`,
          createdAt: new Date(now - ageMs),
        },
      });
    const oldest = await mk('alice', 'bob', 'spam', 3 * 3600 * 1000);
    await mk('carol', 'bob', 'scam', 2 * 3600 * 1000);
    await mk('dave', 'bob', 'harassment', 3600 * 1000);
    await mk('bob', 'alice', 'spam', 60 * 1000);

    await http().get('/admin/moderation/queue').expect(401);
    await http().get('/admin/moderation/queue').set(auth('alice')).expect(403);
    const queue = await http().get('/admin/moderation/queue').set(auth('admin')).expect(200);
    expect(queue.body.reports).toHaveLength(4);
    expect(queue.body.reports[0]).toMatchObject({
      id: oldest.id,
      reason: 'spam',
      reporter: { id: ids.get('alice'), displayName: 'AliceName' },
      reported: { id: ids.get('bob'), displayName: 'BobName', isBanned: false },
      reportedReportCount: 3,
    });
    const createdAts = queue.body.reports.map((r: { createdAt: string }) => r.createdAt);
    expect([...createdAts].sort()).toEqual(createdAts);
    expect(JSON.stringify(queue.body)).not.toContain('@example.com');

    await http()
      .post(`/admin/moderation/reports/${oldest.id}/dismiss`)
      .set(auth('alice'))
      .expect(403);
    const dismissed = await http()
      .post(`/admin/moderation/reports/${oldest.id}/dismiss`)
      .set(auth('admin'))
      .expect(200);
    expect(dismissed.body.report).toMatchObject({ id: oldest.id, status: 'DISMISSED' });
    const after = await http().get('/admin/moderation/queue').set(auth('admin')).expect(200);
    expect(after.body.reports.map((r: { id: string }) => r.id)).not.toContain(oldest.id);
    await http()
      .post('/admin/moderation/reports/00000000-0000-4000-8000-000000000000/dismiss')
      .set(auth('admin'))
      .expect(404);

    // Flags: bob has 3 reports; eve is banned; one profile-less account.
    const eve = await seedUser('eve', { displayName: 'EveName' });
    await prisma.user.update({ where: { id: eve.id }, data: { isBanned: true } });
    await seedUser('noprofile', { profile: false });

    await http().get('/admin/moderation/flags').set(auth('alice')).expect(403);
    const flags = await http().get('/admin/moderation/flags').set(auth('admin')).expect(200);
    const bobFlag = flags.body.flaggedUsers.find((u: { id: string }) => u.id === ids.get('bob'));
    expect(bobFlag).toMatchObject({ displayName: 'BobName', reportCount: 3, isBanned: false });
    expect(bobFlag.reasons).toEqual(expect.arrayContaining(['spam', 'scam', 'harassment']));
    const eveFlag = flags.body.flaggedUsers.find((u: { id: string }) => u.id === eve.id);
    expect(eveFlag).toMatchObject({ displayName: 'EveName', isBanned: true });
    expect(flags.body.rapidRegistrations).toBeGreaterThanOrEqual(1);
    expect(flags.body.newAccountsNoProfile).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(flags.body)).not.toContain('@example.com');
  });

  it('audit logs: ban/unban, beta settings, dismiss, announcements, feedback read', async () => {
    await http()
      .post(`/admin/users/${ids.get('dave')}/ban`)
      .set(auth('admin'))
      .expect(200);
    await http()
      .post(`/admin/users/${ids.get('dave')}/unban`)
      .set(auth('admin'))
      .expect(200);
    const feedback = await prisma.feedback.create({
      data: { userId: ids.get('alice')!, category: 'GENERAL', message: 'hi' },
    });
    await http().post(`/growth/admin/feedback/${feedback.id}/read`).set(auth('admin')).expect(200);

    await http().get('/admin/audit-logs').expect(401);
    await http().get('/admin/audit-logs').set(auth('alice')).expect(403);
    const res = await http().get('/admin/audit-logs').set(auth('admin')).expect(200);
    const actions = res.body.logs.map((l: { action: string }) => l.action);
    for (const action of [
      'user.ban',
      'user.unban',
      'beta_settings.update',
      'report.dismiss',
      'announcement.create',
      'announcement.update',
      'announcement.delete',
      'feedback.mark_read',
    ]) {
      expect(actions).toContain(action);
    }
    const ban = res.body.logs.find((l: { action: string }) => l.action === 'user.ban');
    expect(ban).toMatchObject({
      adminId: ids.get('admin'),
      targetType: 'user',
      targetId: ids.get('dave'),
      admin: { displayName: 'AdminName', email: 'admin@example.com' },
    });
    // Newest first.
    const times = res.body.logs.map((l: { createdAt: string }) => l.createdAt);
    expect([...times].sort().reverse()).toEqual(times);
  });

  it('beta-stats analytics: mau, retention cohorts, 30-day trend', async () => {
    const now = Date.now();
    const backdate = async (key: string, createdDaysAgo: number, activeDaysAgo: number | null) => {
      const user = await seedUser(key, { displayName: key });
      await prisma.user.update({
        where: { id: user.id },
        data: {
          createdAt: new Date(now - createdDaysAgo * DAY),
          lastActiveAt: activeDaysAgo === null ? null : new Date(now - activeDaysAgo * DAY),
        },
      });
    };
    await backdate('oldretained', 10, 1); // d1 + d7 retained, MAU
    await backdate('oldgone', 10, 9.5); // neither retained, still MAU window
    await backdate('twoday', 2, 0); // d1 retained only
    await backdate('ancient', 40, 35); // outside MAU + trend

    const stats = await http().get('/growth/admin/beta-stats').set(auth('admin')).expect(200);

    const users = await prisma.user.findMany({
      where: { deletedAt: null },
      select: { createdAt: true, lastActiveAt: true },
    });
    const expectedMau = users.filter(
      (u) => u.lastActiveAt && u.lastActiveAt.getTime() >= now - 30 * DAY - 60_000,
    ).length;
    expect(stats.body.mau).toBeGreaterThanOrEqual(expectedMau - 1);
    expect(stats.body.mau).toBeLessThanOrEqual(users.length);
    expect(stats.body.dau).toBeLessThanOrEqual(stats.body.wau);
    expect(stats.body.wau).toBeLessThanOrEqual(stats.body.mau);

    for (const [key, days] of [
      ['d1', 1],
      ['d7', 7],
    ] as const) {
      const cohortUsers = users.filter((u) => u.createdAt.getTime() <= now - days * DAY + 60_000);
      const retained = cohortUsers.filter(
        (u) => u.lastActiveAt && u.lastActiveAt.getTime() >= u.createdAt.getTime() + days * DAY,
      ).length;
      expect(stats.body.retention[key].cohort).toBe(cohortUsers.length);
      expect(stats.body.retention[key].retained).toBe(retained);
      expect(stats.body.retention[key].rate).toBeCloseTo(
        cohortUsers.length ? retained / cohortUsers.length : 0,
        3,
      );
    }
    expect(stats.body.retention.d7.cohort).toBeGreaterThanOrEqual(3);
    expect(stats.body.retention.d7.retained).toBeGreaterThanOrEqual(1);

    const trend = stats.body.registrationsTrend as { date: string; count: number }[];
    expect(trend).toHaveLength(30);
    expect(trend[29].date).toBe(new Date().toISOString().slice(0, 10));
    for (let i = 1; i < trend.length; i++) {
      const diff =
        (new Date(`${trend[i].date}T00:00:00Z`).getTime() -
          new Date(`${trend[i - 1].date}T00:00:00Z`).getTime()) /
        DAY;
      expect(diff).toBe(1);
      expect(trend[i].count).toBeGreaterThanOrEqual(0);
    }
    const trendStart = new Date(`${trend[0].date}T00:00:00Z`).getTime();
    const expectedSum = users.filter((u) => u.createdAt.getTime() >= trendStart).length;
    expect(trend.reduce((sum, d) => sum + d.count, 0)).toBe(expectedSum);
    // Existing fields are untouched (additive extension).
    expect(stats.body.beta.registrationOpen).toBe(true);
    expect(typeof stats.body.totalUsers).toBe('number');
  });

  it('rate-limits: admin only, counts 429s by route', async () => {
    await http().get('/admin/rate-limits').expect(401);
    await http().get('/admin/rate-limits').set(auth('alice')).expect(403);
    const before = await http().get('/admin/rate-limits').set(auth('admin')).expect(200);
    expect(before.body).toMatchObject({ total429: expect.any(Number), byRoute: expect.any(Array) });
    expect(Number.isNaN(Date.parse(before.body.since))).toBe(false);

    // Invite-click beacon is throttled at 30/min: the 31st is a 429.
    let lastStatus = 0;
    for (let i = 0; i < 31; i++) {
      const res = await http().post('/growth/invite/click').send({ code: 'NOPE1234' });
      lastStatus = res.status;
    }
    expect(lastStatus).toBe(429);

    const after = await http().get('/admin/rate-limits').set(auth('admin')).expect(200);
    expect(after.body.total429).toBeGreaterThan(before.body.total429);
    const clickRoute = after.body.byRoute.find(
      (r: { route: string }) => r.route === '/growth/invite/click',
    );
    expect(clickRoute?.count).toBeGreaterThanOrEqual(1);
  });
});
