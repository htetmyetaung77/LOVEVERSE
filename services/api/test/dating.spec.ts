import { execFileSync } from 'child_process';
import { createHmac } from 'crypto';
import * as path from 'path';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { Gender } from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { TokenService } from '../src/auth/token.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { EmbeddedPg, startEmbeddedPostgres } from './embedded-pg';

/**
 * Phase 5 — Dating core integration tests.
 * Ephemeral embedded PostgreSQL + real migrations (incl. dating_core).
 */
const TEST_BOT_TOKEN = '123456:test-bot-token-for-dating-spec';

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

describe('Dating core (Phase 5)', () => {
  let pg: EmbeddedPg;
  let app: INestApplication;
  let moduleRef: TestingModule;
  let prisma: PrismaService;
  const tokens = new Map<string, string>();
  const ids = new Map<string, string>();
  let conversationId = '';
  let matchId = '';
  let adminToken = '';

  async function seedUser(
    key: string,
    opts: {
      dob: string;
      gender?: Gender;
      displayName?: string | null;
      isBanned?: boolean;
      deletedAt?: Date;
    },
  ) {
    const user = await prisma.user.create({
      data: {
        email: `${key}@example.com`,
        dateOfBirth: new Date(opts.dob),
        isBanned: opts.isBanned ?? false,
        deletedAt: opts.deletedAt,
        preferences: { create: {} },
        privacy: { create: {} },
        ...(opts.displayName !== null
          ? {
              profile: {
                create: {
                  displayName: opts.displayName ?? key,
                  gender: opts.gender ?? 'UNDISCLOSED',
                  city: 'Yangon',
                  countryCode: 'MM',
                  interests: ['music'],
                },
              },
            }
          : {}),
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
    process.env.JWT_SECRET = 'test-jwt-secret-for-dating-spec-only';
    process.env.BOT_TOKEN = TEST_BOT_TOKEN;
    process.env.ADMIN_TELEGRAM_IDS = '777000111, 777000333';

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

    await seedUser('aung', { dob: '1998-01-15', gender: 'MALE', displayName: 'Aung' });
    await seedUser('may', { dob: '2000-06-15', gender: 'FEMALE', displayName: 'May' });
    await seedUser('ko', { dob: '1999-01-15', gender: 'MALE', displayName: 'Ko' });
    await seedUser('old', { dob: '1960-01-15', gender: 'FEMALE', displayName: 'Old' });
    await seedUser('banned', {
      dob: '2000-01-15',
      gender: 'FEMALE',
      displayName: 'Banned',
      isBanned: true,
    });
    await seedUser('deleted', {
      dob: '2000-01-15',
      gender: 'FEMALE',
      displayName: 'Deleted',
      deletedAt: new Date(),
    });
    await seedUser('noprofile', { dob: '2000-01-15', displayName: null });
    await seedUser('emptyname', { dob: '2000-01-15', gender: 'FEMALE', displayName: '' });
    await seedUser('blockedbyme', { dob: '2000-01-15', gender: 'FEMALE', displayName: 'Hla' });
    await seedUser('blockedme', { dob: '2000-01-15', gender: 'FEMALE', displayName: 'Nilar' });
    await prisma.block.create({
      data: { blockerId: ids.get('aung')!, blockedId: ids.get('blockedbyme')! },
    });
    await prisma.block.create({
      data: { blockerId: ids.get('blockedme')!, blockedId: ids.get('aung')! },
    });
    // Pre-existing Telegram user whose id is in ADMIN_TELEGRAM_IDS (promotion on login).
    const existingAdmin = await seedUser('tgadmin', {
      dob: '1995-01-15',
      gender: 'MALE',
      displayName: 'Boss',
    });
    await prisma.authProvider.create({
      data: { userId: existingAdmin.id, provider: 'TELEGRAM', providerUserId: '777000111' },
    });
    await prisma.telegramAccount.create({
      data: { userId: existingAdmin.id, telegramId: BigInt(777000111), username: 'boss' },
    });
  });

  afterAll(async () => {
    if (prisma) await prisma.user.deleteMany();
    if (app) await app.close();
    for (const k of ['DATABASE_URL', 'JWT_SECRET', 'BOT_TOKEN', 'ADMIN_TELEGRAM_IDS']) {
      delete process.env[k];
    }
    if (pg) await pg.stop();
  });

  const http = () => request(app.getHttpServer());

  it('profile: GET + PATCH updates fields and completion %', async () => {
    const before = await http().get('/profile/me').set(auth('aung')).expect(200);
    expect(before.body.displayName).toBe('Aung');
    expect(before.body.isComplete).toBe(false);
    expect(before.body.completionPercent).toBeLessThan(100);

    const res = await http()
      .patch('/profile/me')
      .set(auth('aung'))
      .send({
        displayName: 'Aung Aung',
        bio: 'Hello from Yangon',
        gender: 'MALE',
        lookingFor: 'FEMALE',
        minAge: 18,
        maxAge: 40,
        interests: ['music', 'travel'],
        city: 'Yangon',
        countryCode: 'mm',
        photoUrl: 'https://example.com/a.jpg',
        photos: ['https://example.com/a.jpg', 'https://example.com/b.jpg'],
      })
      .expect(200);
    expect(res.body.displayName).toBe('Aung Aung');
    expect(res.body.lookingFor).toBe('FEMALE');
    expect(res.body.countryCode).toBe('MM');
    expect(res.body.photos).toHaveLength(2);
    expect(res.body.completionPercent).toBe(100);
    expect(res.body.isComplete).toBe(true);

    await http().get('/profile/me').expect(401);
    await http().patch('/profile/me').set(auth('aung')).send({ gender: 'NOPE' }).expect(400);
    await http()
      .patch('/profile/me')
      .set(auth('aung'))
      .send({ photos: Array(7).fill('https://example.com/x.jpg') })
      .expect(400);
  });

  it('discover: excludes self/swiped/blocked/banned/deleted and applies gender+age prefs', async () => {
    const res = await http().get('/discover?limit=20').set(auth('aung')).expect(200);
    const found = res.body.profiles.map((p: { id: string }) => p.id);
    expect(found).toEqual([ids.get('may')]);
    expect(res.body.profiles[0].displayName).toBe('May');
    expect(res.body.profiles[0].age).toBeGreaterThanOrEqual(18);
    expect(res.body.profiles[0]).not.toHaveProperty('email');
    await http().get('/discover').expect(401);
  });

  it('swipe: mutual LIKE/SUPERLIKE creates match + conversation (idempotent)', async () => {
    const first = await http()
      .post('/swipes')
      .set(auth('aung'))
      .send({ targetId: ids.get('may'), action: 'LIKE' })
      .expect(200);
    expect(first.body.matched).toBe(false);

    // Swiped profile no longer appears in discover.
    const after = await http().get('/discover').set(auth('aung')).expect(200);
    expect(after.body.profiles).toHaveLength(0);

    const second = await http()
      .post('/swipes')
      .set(auth('may'))
      .send({ targetId: ids.get('aung'), action: 'SUPERLIKE' })
      .expect(200);
    expect(second.body.matched).toBe(true);
    matchId = second.body.matchId;
    conversationId = second.body.conversationId;
    expect(matchId).toBeTruthy();
    expect(conversationId).toBeTruthy();

    const again = await http()
      .post('/swipes')
      .set(auth('may'))
      .send({ targetId: ids.get('aung'), action: 'LIKE' })
      .expect(200);
    expect(again.body).toEqual({ matched: true, matchId, conversationId });
    expect(await prisma.match.count()).toBe(1);
    expect(await prisma.conversation.count()).toBe(1);

    // PASS never matches; self-swipe and unknown target rejected.
    const pass = await http()
      .post('/swipes')
      .set(auth('ko'))
      .send({ targetId: ids.get('may'), action: 'PASS' })
      .expect(200);
    expect(pass.body.matched).toBe(false);
    await http()
      .post('/swipes')
      .set(auth('aung'))
      .send({ targetId: ids.get('aung'), action: 'LIKE' })
      .expect(400);
    await http()
      .post('/swipes')
      .set(auth('aung'))
      .send({ targetId: '00000000-0000-4000-8000-000000000000', action: 'LIKE' })
      .expect(404);
    await http()
      .post('/swipes')
      .set(auth('aung'))
      .send({ targetId: ids.get('may'), action: 'WINK' })
      .expect(400);

    const matches = await http().get('/matches').set(auth('aung')).expect(200);
    expect(matches.body.matches).toHaveLength(1);
    expect(matches.body.matches[0].id).toBe(matchId);
    expect(matches.body.matches[0].conversationId).toBe(conversationId);
    expect(matches.body.matches[0].user.displayName).toBe('May');
  });

  it('chat: members send/list, unread counts, after-filter, non-member forbidden', async () => {
    const sent = await http()
      .post(`/conversations/${conversationId}/messages`)
      .set(auth('aung'))
      .send({ body: 'Mingalaba May!' })
      .expect(201);
    expect(sent.body.message.body).toBe('Mingalaba May!');
    const sentAt = sent.body.message.createdAt;

    const convs = await http().get('/conversations').set(auth('may')).expect(200);
    expect(convs.body.conversations).toHaveLength(1);
    expect(convs.body.conversations[0].user.displayName).toBe('Aung Aung');
    expect(convs.body.conversations[0].unreadCount).toBe(1);
    expect(convs.body.conversations[0].lastMessage.body).toBe('Mingalaba May!');

    const list = await http()
      .get(`/conversations/${conversationId}/messages`)
      .set(auth('may'))
      .expect(200);
    expect(list.body.messages).toHaveLength(1);
    // Reading marks incoming as read.
    const convsAfter = await http().get('/conversations').set(auth('may')).expect(200);
    expect(convsAfter.body.conversations[0].unreadCount).toBe(0);

    const afterFilter = await http()
      .get(`/conversations/${conversationId}/messages?after=${encodeURIComponent(sentAt)}`)
      .set(auth('may'))
      .expect(200);
    expect(afterFilter.body.messages).toHaveLength(0);

    await http()
      .post(`/conversations/${conversationId}/messages`)
      .set(auth('may'))
      .send({ body: '   ' })
      .expect(400);
    await http().get(`/conversations/${conversationId}/messages`).set(auth('ko')).expect(403);
    await http()
      .post(`/conversations/${conversationId}/messages`)
      .set(auth('ko'))
      .send({ body: 'intruder' })
      .expect(403);
    await http()
      .get('/conversations/00000000-0000-4000-8000-000000000000/messages')
      .set(auth('aung'))
      .expect(404);
  });

  it('block: excludes from discover both ways; unblock restores', async () => {
    await seedUser('thiri', { dob: '2001-01-15', gender: 'FEMALE', displayName: 'Thiri' });
    let res = await http().get('/discover').set(auth('aung')).expect(200);
    expect(res.body.profiles.map((p: { id: string }) => p.id)).toEqual([ids.get('thiri')]);

    await http()
      .post('/blocks')
      .set(auth('aung'))
      .send({ userId: ids.get('thiri') })
      .expect(200);
    res = await http().get('/discover').set(auth('aung')).expect(200);
    expect(res.body.profiles).toHaveLength(0);
    // Blocked user cannot swipe the blocker either.
    await http()
      .post('/swipes')
      .set(auth('thiri'))
      .send({ targetId: ids.get('aung'), action: 'LIKE' })
      .expect(403);

    await http()
      .delete(`/blocks/${ids.get('thiri')}`)
      .set(auth('aung'))
      .expect(200);
    res = await http().get('/discover').set(auth('aung')).expect(200);
    expect(res.body.profiles.map((p: { id: string }) => p.id)).toEqual([ids.get('thiri')]);

    await http()
      .post('/blocks')
      .set(auth('aung'))
      .send({ userId: ids.get('aung') })
      .expect(400);
  });

  it('report: creates OPEN report; self-report rejected', async () => {
    const res = await http()
      .post('/reports')
      .set(auth('aung'))
      .send({ userId: ids.get('ko'), reason: 'spam', details: 'sends ads' })
      .expect(201);
    expect(res.body.report.status).toBe('OPEN');
    expect(res.body.report.reportedId).toBe(ids.get('ko'));
    await http()
      .post('/reports')
      .set(auth('aung'))
      .send({ userId: ids.get('aung'), reason: 'spam' })
      .expect(400);
  });

  it('admin: ADMIN_TELEGRAM_IDS promotes on telegram login; gate + ban/unban', async () => {
    // Regular USER is gated out.
    await http().get('/admin/stats').set(auth('aung')).expect(403);
    await http().get('/admin/users').set(auth('aung')).expect(403);
    await http().get('/admin/reports').set(auth('aung')).expect(403);

    const now = Math.floor(Date.now() / 1000);
    // Existing user in ADMIN_TELEGRAM_IDS -> promoted.
    const login = await http()
      .post('/auth/telegram')
      .send({
        initData: signTelegramInitData({ id: 777000111, first_name: 'Boss' }, now),
      })
      .expect(200);
    expect(login.body.user.role).toBe('ADMIN');
    adminToken = login.body.tokens.accessToken;
    const adminAuth = { Authorization: `Bearer ${adminToken}` };

    // Brand-new user in ADMIN_TELEGRAM_IDS -> created as ADMIN.
    const created = await http()
      .post('/auth/telegram')
      .send({
        initData: signTelegramInitData({ id: 777000333, first_name: 'NewAdmin' }, now),
        dateOfBirth: '1990-01-15',
      })
      .expect(200);
    expect(created.body.user.role).toBe('ADMIN');

    const stats = await http().get('/admin/stats').set(adminAuth).expect(200);
    expect(stats.body.users).toBeGreaterThanOrEqual(10);
    expect(stats.body.matches).toBe(1);
    expect(stats.body.openReports).toBe(1);

    const users = await http().get('/admin/users').set(adminAuth).expect(200);
    expect(users.body.users.some((u: { id: string }) => u.id === ids.get('aung'))).toBe(true);

    const reports = await http().get('/admin/reports?status=OPEN').set(adminAuth).expect(200);
    expect(reports.body.reports).toHaveLength(1);
    expect(reports.body.reports[0].reason).toBe('spam');
    expect(reports.body.reports[0].reported.displayName).toBe('Ko');

    // Ban blocks the target's access token; unban restores it.
    await http()
      .post(`/admin/users/${ids.get('ko')}/ban`)
      .set(adminAuth)
      .expect(200);
    await http().get('/profile/me').set(auth('ko')).expect(401);
    await http()
      .post(`/admin/users/${ids.get('ko')}/unban`)
      .set(adminAuth)
      .expect(200);
    await http().get('/profile/me').set(auth('ko')).expect(200);
    // Cannot ban yourself.
    await http()
      .post(`/admin/users/${ids.get('tgadmin')}/ban`)
      .set(adminAuth)
      .expect(400);
  });
});
