import { execFileSync } from 'child_process';
import { createHmac } from 'crypto';
import * as path from 'path';
import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { UserRole } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { GoogleAuthService } from '../src/auth/google.service';
import { TokenService } from '../src/auth/token.service';
import { validateEnv } from '../src/common/env.validation';
import { sanitizeForLog } from '../src/common/structured-error.filter';
import { PrismaService } from '../src/prisma/prisma.service';
import { EmbeddedPg, startEmbeddedPostgres } from './embedded-pg';

/**
 * Beta launch prep: access settings/gate, extended beta-stats, admin
 * health, structured error filter, data export, account deletion and
 * moderation cases not covered by dating.spec. Ephemeral embedded PG.
 */
const TEST_BOT_TOKEN = '123456:test-bot-token-for-beta-launch-spec';
const ADMIN_TG_ID = 999000111;
const CAROL_TG_ID = 999000222;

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

describe('Beta launch prep', () => {
  let pg: EmbeddedPg;
  let app: INestApplication;
  let moduleRef: TestingModule;
  let prisma: PrismaService;
  const tokens = new Map<string, string>();
  const refreshTokens = new Map<string, string>();
  const ids = new Map<string, string>();
  let aliceInviteCode = '';
  let conversationId = '';

  async function seedUser(
    key: string,
    opts: { role?: UserRole; password?: string; displayName?: string } = {},
  ) {
    const user = await prisma.user.create({
      data: {
        email: `${key}@example.com`,
        passwordHash: opts.password ? await bcrypt.hash(opts.password, 4) : undefined,
        dateOfBirth: new Date('1998-01-15'),
        role: opts.role ?? 'USER',
        preferences: { create: {} },
        privacy: { create: {} },
        profile: {
          create: {
            displayName: opts.displayName ?? key,
            gender: 'FEMALE',
            bio: 'hello',
            city: 'Yangon',
            countryCode: 'MM',
          },
        },
      },
    });
    ids.set(key, user.id);
    const issued = await moduleRef.get(TokenService).issue(user);
    tokens.set(key, issued.accessToken);
    refreshTokens.set(key, issued.refreshToken);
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
    process.env.JWT_SECRET = 'test-jwt-secret-for-beta-launch-spec';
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
          sub: 'google-sub-beta',
          email: 'google.beta@example.com',
          emailVerified: true,
          name: 'Google Beta',
        }),
      })
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    await app.init();
    prisma = moduleRef.get(PrismaService);

    await seedUser('admin', { role: 'ADMIN' });
    await seedUser('alice', { password: 'alice-password-1', displayName: 'AliceName' });
    await seedUser('bob', { password: 'bob-password-1', displayName: 'BobSecretName' });
    await seedUser('superadmin', { role: 'SUPER_ADMIN' });
    const carol = await seedUser('carol', { displayName: 'CarolName' });
    // Carol is passwordless / Telegram-linked.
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

  it('env: BETA_* seed defaults validate', () => {
    expect(validateEnv({ NODE_ENV: 'test' }).BETA_MAX_USERS).toBe(0);
    expect(validateEnv({ NODE_ENV: 'test' }).BETA_INVITE_ONLY).toBe(false);
    expect(
      validateEnv({ NODE_ENV: 'test', BETA_MAX_USERS: '500', BETA_INVITE_ONLY: 'true' }),
    ).toMatchObject({ BETA_MAX_USERS: 500, BETA_INVITE_ONLY: true });
    expect(() => validateEnv({ NODE_ENV: 'test', BETA_MAX_USERS: '-1' })).toThrow(/BETA_MAX_USERS/);
  });

  it('beta-settings: admin GET/PUT, validation, 401/403', async () => {
    await http().get('/admin/beta-settings').expect(401);
    await http().get('/admin/beta-settings').set(auth('alice')).expect(403);
    await setBeta({ inviteOnly: true }).then((r) => expect(r.status).toBe(200));

    const res = await http().get('/admin/beta-settings').set(auth('admin')).expect(200);
    expect(res.body).toMatchObject({
      maxUsers: 0,
      inviteOnly: true,
      currentUsers: 5,
      spotsRemaining: null,
      updatedById: ids.get('admin'),
    });
    expect(typeof res.body.updatedAt).toBe('string');

    await http().put('/admin/beta-settings').set(auth('alice')).send({ maxUsers: 10 }).expect(403);
    await setBeta({ maxUsers: -1 }).then((r) => expect(r.status).toBe(400));
    await setBeta({ maxUsers: 1.5 }).then((r) => expect(r.status).toBe(400));
    await setBeta({ nope: true }).then((r) => expect(r.status).toBe(400));
    // Failed updates changed nothing.
    const after = await http().get('/admin/beta-settings').set(auth('admin')).expect(200);
    expect(after.body).toMatchObject({ maxUsers: 0, inviteOnly: true });
  });

  it('invite-only: new email/telegram/google blocked without valid code; existing unaffected', async () => {
    const invite = await http().get('/growth/invite').set(auth('alice')).expect(200);
    aliceInviteCode = invite.body.code;

    const noCode = await http()
      .post('/auth/register')
      .send({ email: 'new1@example.com', password: 'password-123', dateOfBirth: '2000-01-15' })
      .expect(403);
    expect(noCode.body).toMatchObject({ statusCode: 403, code: 'INVITE_ONLY' });
    expect(noCode.body.message).toMatch(/invite-only/i);
    expect(noCode.body.requestId).toBeTruthy();

    const badCode = await http()
      .post('/auth/register')
      .send({
        email: 'new1@example.com',
        password: 'password-123',
        dateOfBirth: '2000-01-15',
        referralCode: 'ref_NOTREAL1',
      })
      .expect(403);
    expect(badCode.body.code).toBe('INVALID_REFERRAL_CODE');
    expect(await prisma.user.count({ where: { email: 'new1@example.com' } })).toBe(0);

    const tgBlocked = await http()
      .post('/auth/telegram')
      .send({
        initData: signTelegramInitData({ id: 999000333, first_name: 'New' }, tgNow()),
        dateOfBirth: '2000-01-15',
      })
      .expect(403);
    expect(tgBlocked.body.code).toBe('INVITE_ONLY');

    const googleBlocked = await http()
      .post('/auth/google')
      .send({ idToken: 'mock-google-token', dateOfBirth: '2000-01-15' })
      .expect(403);
    expect(googleBlocked.body.code).toBe('INVITE_ONLY');

    // Existing users sign in as usual.
    await http()
      .post('/auth/login')
      .send({ email: 'alice@example.com', password: 'alice-password-1' })
      .expect(200);
    await http()
      .post('/auth/telegram')
      .send({ initData: signTelegramInitData({ id: CAROL_TG_ID, first_name: 'Carol' }, tgNow()) })
      .expect(200);

    // Valid invite code joins and is attributed.
    const joined = await http()
      .post('/auth/register')
      .send({
        email: 'new1@example.com',
        password: 'password-123',
        dateOfBirth: '2000-01-15',
        referralCode: `ref_${aliceInviteCode}`,
      })
      .expect(201);
    expect(
      await prisma.referralAttribution.count({ where: { referredUserId: joined.body.user.id } }),
    ).toBe(1);

    await setBeta({ inviteOnly: false }).then((r) => expect(r.status).toBe(200));
  });

  it('maxUsers cap: BETA_FULL, existing unaffected, admin telegram exempt, raising cap reopens', async () => {
    const current = await prisma.user.count({ where: { deletedAt: null } });
    const capped = await setBeta({ maxUsers: current });
    expect(capped.body).toMatchObject({ maxUsers: current, spotsRemaining: 0 });

    const full = await http()
      .post('/auth/register')
      .send({
        email: 'new2@example.com',
        password: 'password-123',
        dateOfBirth: '2000-01-15',
        referralCode: aliceInviteCode,
      })
      .expect(403);
    expect(full.body).toMatchObject({ statusCode: 403, code: 'BETA_FULL' });

    await http()
      .post('/auth/login')
      .send({ email: 'alice@example.com', password: 'alice-password-1' })
      .expect(200);

    // ADMIN_TELEGRAM_IDS first sign-in is exempt from the cap.
    const adminJoin = await http()
      .post('/auth/telegram')
      .send({
        initData: signTelegramInitData({ id: ADMIN_TG_ID, first_name: 'Boss' }, tgNow()),
        dateOfBirth: '1990-01-15',
      })
      .expect(200);
    expect(adminJoin.body.user.role).toBe('ADMIN');

    await setBeta({ maxUsers: 0 }).then((r) => expect(r.status).toBe(200));
    await http()
      .post('/auth/register')
      .send({ email: 'new2@example.com', password: 'password-123', dateOfBirth: '2000-01-15' })
      .expect(201);
  });

  it('moderation gaps: report/block unknown, unblock idempotent, admin report filter, ban guards', async () => {
    const unknownId = '00000000-0000-4000-8000-000000000000';
    await http()
      .post('/reports')
      .set(auth('alice'))
      .send({ userId: unknownId, reason: 'spam' })
      .expect(404);
    await http().post('/blocks').set(auth('alice')).send({ userId: unknownId }).expect(404);
    await http()
      .post('/blocks')
      .set(auth('alice'))
      .send({ userId: ids.get('alice') })
      .expect(400);
    // Unblock is idempotent, including for a user never blocked.
    await http()
      .delete(`/blocks/${ids.get('bob')}`)
      .set(auth('alice'))
      .expect(200);
    await http()
      .delete(`/blocks/${ids.get('bob')}`)
      .set(auth('alice'))
      .expect(200);

    const report = await http()
      .post('/reports')
      .set(auth('alice'))
      .send({ userId: ids.get('bob'), reason: 'harassment', details: 'rude messages' })
      .expect(201);
    expect(report.body.report.status).toBe('OPEN');

    await http().get('/admin/reports?status=BOGUS').set(auth('admin')).expect(400);
    const filtered = await http().get('/admin/reports?status=OPEN').set(auth('admin')).expect(200);
    expect(
      filtered.body.reports.some((r: { details: string }) => r.details === 'rude messages'),
    ).toBe(true);
    const resolved = await http()
      .get('/admin/reports?status=RESOLVED')
      .set(auth('admin'))
      .expect(200);
    expect(resolved.body.reports).toHaveLength(0);

    // Ban guards: non-admin, SUPER_ADMIN target, unknown target.
    await http()
      .post(`/admin/users/${ids.get('bob')}/ban`)
      .set(auth('alice'))
      .expect(403);
    await http()
      .post(`/admin/users/${ids.get('superadmin')}/ban`)
      .set(auth('admin'))
      .expect(403);
    await http().post(`/admin/users/${unknownId}/ban`).set(auth('admin')).expect(404);

    // Banned: access token + password login both rejected; unban restores.
    await http()
      .post(`/admin/users/${ids.get('bob')}/ban`)
      .set(auth('admin'))
      .expect(200);
    await http().get('/auth/me').set(auth('bob')).expect(401);
    await http()
      .post('/auth/login')
      .send({ email: 'bob@example.com', password: 'bob-password-1' })
      .expect(401);
    await http()
      .post(`/admin/users/${ids.get('bob')}/unban`)
      .set(auth('admin'))
      .expect(200);
    await http().get('/auth/me').set(auth('bob')).expect(200);
  });

  it('beta-stats: extended aggregates', async () => {
    await prisma.swipe.createMany({
      data: [
        { swiperId: ids.get('alice')!, targetId: ids.get('bob')!, action: 'LIKE' },
        { swiperId: ids.get('bob')!, targetId: ids.get('alice')!, action: 'SUPERLIKE' },
        { swiperId: ids.get('alice')!, targetId: ids.get('carol')!, action: 'PASS' },
      ],
    });
    const [userAId, userBId] = [ids.get('alice')!, ids.get('bob')!].sort();
    const match = await prisma.match.create({ data: { userAId, userBId } });
    const conversation = await prisma.conversation.create({ data: { matchId: match.id } });
    conversationId = conversation.id;
    await prisma.message.createMany({
      data: [
        { conversationId, senderId: ids.get('alice')!, body: 'alice private hello' },
        { conversationId, senderId: ids.get('bob')!, body: 'bob reply' },
      ],
    });
    await prisma.feedback.create({
      data: { userId: ids.get('bob')!, rating: 5, category: 'GENERAL', message: 'great' },
    });
    await prisma.user.updateMany({ data: { lastActiveAt: null } });
    await prisma.user.update({
      where: { id: ids.get('alice') },
      data: { lastActiveAt: new Date(), onboardingCompletedAt: new Date() },
    });
    await prisma.user.update({
      where: { id: ids.get('bob') },
      data: { lastActiveAt: new Date(Date.now() - 3 * 24 * 3600 * 1000) },
    });

    await http().get('/growth/admin/beta-stats').set(auth('alice')).expect(403);
    const stats = await http().get('/growth/admin/beta-stats').set(auth('admin')).expect(200);
    const totalUsers = await prisma.user.count({ where: { deletedAt: null } });
    expect(stats.body).toMatchObject({
      totalUsers,
      registrationsToday: totalUsers,
      registrationsThisWeek: totalUsers,
      dau: 1,
      wau: 2,
      swipes: 3,
      swipesToday: 3,
      likes: 1,
      superlikes: 1,
      passes: 1,
      matches: 1,
      matchesToday: 1,
      conversations: 1,
      messages: 2,
      messagesToday: 2,
      reports: 1,
      reportsOpen: 1,
      reportsByStatus: { OPEN: 1, REVIEWED: 0, RESOLVED: 0, DISMISSED: 0 },
      feedbackTotal: 1,
      feedbackNew: 1,
      feedbackAverageRating: 5,
      onboardingCompleted: 1,
    });
    expect(stats.body.profileCompletionRate).toBeGreaterThan(0);
    expect(stats.body.beta).toMatchObject({
      maxUsers: 0,
      inviteOnly: false,
      currentUsers: totalUsers,
    });
  });

  it('admin health + public health; error filter shape, requestId, sanitized JSON log', async () => {
    await http().get('/admin/health').expect(401);
    await http().get('/admin/health').set(auth('alice')).expect(403);
    const health = await http().get('/admin/health').set(auth('admin')).expect(200);
    expect(health.body).toMatchObject({
      status: 'ok',
      service: 'loveverse-api',
      version: '0.3.0',
      database: 'up',
    });
    expect(typeof health.body.uptimeSeconds).toBe('number');
    expect(typeof health.body.databaseLatencyMs).toBe('number');
    expect(health.body.beta).toMatchObject({ maxUsers: 0, inviteOnly: false });

    const pub = await http().get('/health').expect(200);
    expect(pub.body.version).toBe('0.3.0');

    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const res = await http().get('/no-such-route?token=super-secret-value').expect(404);
      expect(res.body).toMatchObject({ statusCode: 404, code: 'NOT_FOUND', message: 'Not found' });
      expect(res.body.requestId).toBeTruthy();
      expect(res.headers['x-request-id']).toBe(res.body.requestId);
      expect(JSON.stringify(res.body)).not.toContain('super-secret-value');

      const lines = warn.mock.calls.map((c) => String(c[0]));
      const line = lines.find((l) => l.includes('"event":"http_error"'));
      expect(line).toBeTruthy();
      const parsed = JSON.parse(line!);
      expect(parsed).toMatchObject({
        level: 'warn',
        status: 404,
        code: 'NOT_FOUND',
        method: 'GET',
      });
      expect(parsed.path).toBe('/no-such-route');
      expect(line).not.toContain('super-secret-value');
    } finally {
      warn.mockRestore();
    }

    expect(sanitizeForLog('mail a@b.com Bearer abc123 password=hunter2')).toBe(
      'mail [email] Bearer [redacted] password=[redacted]',
    );
    expect(sanitizeForLog('postgres://user:pass@host/db')).toContain('[redacted]@host');
    expect(sanitizeForLog('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature')).toBe('[jwt]');
  });

  it('export: own data only, no secrets or other users private data', async () => {
    await http().get('/auth/me/export').expect(401);
    const res = await http().get('/auth/me/export').set(auth('alice')).expect(200);
    expect(res.body.formatVersion).toBe(1);
    expect(res.body.user).toMatchObject({ id: ids.get('alice'), email: 'alice@example.com' });
    expect(res.body.profile.displayName).toBe('AliceName');
    expect(res.body.swipesSent).toHaveLength(2);
    expect(res.body.matches).toHaveLength(1);
    expect(res.body.matches[0].otherUserId).toBe(ids.get('bob'));
    expect(res.body.messagesSent).toHaveLength(1);
    expect(res.body.messagesSent[0].body).toBe('alice private hello');
    expect(res.body.referrals.codes[0].code).toBe(aliceInviteCode);
    expect(res.body.referrals.successfulRegistrations).toBe(1);
    expect(res.body.reportsMade).toHaveLength(1);
    expect(res.body.truncated.messagesSent).toBe(false);

    const serialized = JSON.stringify(res.body);
    expect(serialized).not.toContain('BobSecretName');
    expect(serialized).not.toContain('bob@example.com');
    expect(serialized).not.toContain('bob reply');
    expect(serialized).not.toContain('passwordHash');
    expect(serialized).not.toContain('$2');

    const bobExport = await http().get('/auth/me/export').set(auth('bob')).expect(200);
    expect(JSON.stringify(bobExport.body)).not.toContain('alice private hello');
    expect(bobExport.body.feedback).toHaveLength(1);
  });

  it('delete: passwordless confirmation, anonymize, sessions revoked, re-register fresh', async () => {
    // Carol: no password -> confirmation required.
    const noConfirm = await http().delete('/auth/me').set(auth('carol')).send({}).expect(400);
    expect(noConfirm.body.code).toBe('CONFIRMATION_REQUIRED');
    await http().delete('/auth/me').set(auth('carol')).send({ confirmation: 'delete' }).expect(400);
    const deleted = await http()
      .delete('/auth/me')
      .set(auth('carol'))
      .send({ confirmation: 'DELETE' })
      .expect(200);
    expect(deleted.body.deleted).toBe(true);
    await http().get('/auth/me').set(auth('carol')).expect(401);

    // Same Telegram can register as a brand-new account (new id).
    const rejoined = await http()
      .post('/auth/telegram')
      .send({
        initData: signTelegramInitData({ id: CAROL_TG_ID, first_name: 'Carol' }, tgNow()),
        dateOfBirth: '1998-01-15',
      })
      .expect(200);
    expect(rejoined.body.user.id).not.toBe(ids.get('carol'));
  });

  it('delete: password account, wrong/missing password, cascade/anonymize, thread kept', async () => {
    const missing = await http().delete('/auth/me').set(auth('alice')).send({}).expect(400);
    expect(missing.body.code).toBe('CONFIRMATION_REQUIRED');
    const wrong = await http()
      .delete('/auth/me')
      .set(auth('alice'))
      .send({ password: 'not-the-password' })
      .expect(401);
    expect(wrong.body.code).toBe('INVALID_PASSWORD');
    await http().get('/auth/me').set(auth('alice')).expect(200);

    // POST alias (clients that cannot send a DELETE body).
    await http()
      .post('/auth/me/delete')
      .set(auth('alice'))
      .send({ password: 'alice-password-1' })
      .expect(200);

    await http().get('/auth/me').set(auth('alice')).expect(401);
    await http().get('/auth/me/export').set(auth('alice')).expect(401);
    await http()
      .post('/auth/login')
      .send({ email: 'alice@example.com', password: 'alice-password-1' })
      .expect(401);
    await http()
      .post('/auth/refresh')
      .send({ refreshToken: refreshTokens.get('alice') })
      .expect(401);

    const row = await prisma.user.findUniqueOrThrow({ where: { id: ids.get('alice') } });
    expect(row.deletedAt).not.toBeNull();
    expect(row.email).toBeNull();
    expect(row.passwordHash).toBeNull();
    expect(row.role).toBe('USER');
    expect(await prisma.profile.count({ where: { userId: ids.get('alice') } })).toBe(0);
    expect(await prisma.session.count({ where: { userId: ids.get('alice') } })).toBe(0);
    expect(await prisma.swipe.count({ where: { swiperId: ids.get('alice') } })).toBe(0);
    // Reports kept for moderation; sent messages anonymized in place.
    expect(await prisma.report.count({ where: { reporterId: ids.get('alice') } })).toBe(1);
    const messages = await prisma.message.findMany({
      where: { conversationId },
      orderBy: { createdAt: 'asc' },
    });
    expect(messages.map((m) => m.body)).toEqual(['[deleted]', 'bob reply']);

    // Other participant keeps the thread but cannot message a deleted user.
    const thread = await http()
      .get(`/conversations/${conversationId}/messages`)
      .set(auth('bob'))
      .expect(200);
    expect(thread.body.messages).toHaveLength(2);
    await http()
      .post(`/conversations/${conversationId}/messages`)
      .set(auth('bob'))
      .send({ body: 'are you there?' })
      .expect(403);
    const discover = await http().get('/discover').set(auth('bob')).expect(200);
    expect(discover.body.profiles.map((p: { id: string }) => p.id)).not.toContain(ids.get('alice'));

    // Same email registers fresh with a new id.
    const rejoined = await http()
      .post('/auth/register')
      .send({
        email: 'alice@example.com',
        password: 'alice-password-1',
        dateOfBirth: '1998-01-15',
      })
      .expect(201);
    expect(rejoined.body.user.id).not.toBe(ids.get('alice'));
  });
});
