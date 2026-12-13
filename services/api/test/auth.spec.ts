import { execFileSync } from 'child_process';
import { createHmac } from 'crypto';
import * as path from 'path';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { GoogleAuthService } from '../src/auth/google.service';
import { MailerService } from '../src/auth/mailer.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { EmbeddedPg, startEmbeddedPostgres } from './embedded-pg';

/**
 * M3 Milestone 1 — Authentication Foundation integration tests.
 * Ephemeral embedded PostgreSQL + real migration. Google verification is
 * mocked (no live credentials; live OAuth NOT verified). Telegram initData
 * fixtures are signed with a fake test bot token.
 */
const TEST_BOT_TOKEN = 'test-bot-token-not-real';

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

describe('Auth foundation (M3 Milestone 1)', () => {
  let pg: EmbeddedPg;
  let app: INestApplication;
  let moduleRef: TestingModule;
  let prisma: PrismaService;
  const sentMail: Array<{ kind: string; email: string; token: string }> = [];
  let accessToken = '';
  let refreshToken = '';

  beforeAll(async () => {
    pg = await startEmbeddedPostgres();
    process.env.NODE_ENV = 'test';
    process.env.DATABASE_URL = pg.databaseUrl;
    process.env.JWT_SECRET = 'test-jwt-secret-not-real';
    process.env.BOT_TOKEN = TEST_BOT_TOKEN;
    process.env.GOOGLE_CLIENT_ID = 'test-google-client-id';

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
      .overrideProvider(MailerService)
      .useValue({
        sendVerificationEmail: async (email: string, token: string) =>
          sentMail.push({ kind: 'verify', email, token }),
        sendPasswordResetEmail: async (email: string, token: string) =>
          sentMail.push({ kind: 'reset', email, token }),
      })
      .overrideProvider(GoogleAuthService)
      .useValue({
        verify: async (idToken: string) => {
          if (idToken !== 'mock-google-id-token') throw new Error('invalid');
          return {
            sub: 'google-sub-123',
            email: 'google.user@example.com',
            emailVerified: true,
            name: 'Google User',
          };
        },
      })
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();
    prisma = moduleRef.get(PrismaService);
  });

  afterAll(async () => {
    if (prisma) await prisma.user.deleteMany();
    if (app) await app.close();
    for (const k of ['DATABASE_URL', 'JWT_SECRET', 'BOT_TOKEN', 'GOOGLE_CLIENT_ID']) {
      delete process.env[k];
    }
    if (pg) await pg.stop();
  });

  const http = () => request(app.getHttpServer());

  it('registers with email, hashes password, sends verification token', async () => {
    const res = await http()
      .post('/auth/register')
      .send({
        email: 'Aung@Example.com',
        password: 'correct-horse-1',
        dateOfBirth: '2000-01-15',
        displayName: 'Aung',
      })
      .expect(201);
    expect(res.body.user.email).toBe('aung@example.com');
    expect(res.body.tokens.accessToken).toBeTruthy();
    accessToken = res.body.tokens.accessToken;
    refreshToken = res.body.tokens.refreshToken;
    const dbUser = await prisma.user.findUniqueOrThrow({ where: { email: 'aung@example.com' } });
    expect(dbUser.passwordHash).toMatch(/^\$2[aby]\$/);
    expect(dbUser.passwordHash).not.toContain('correct-horse');
    expect(sentMail.some((m) => m.kind === 'verify' && m.email === 'aung@example.com')).toBe(true);
    // Refresh token stored only as hash
    const session = await prisma.session.findFirstOrThrow({ where: { userId: dbUser.id } });
    expect(session.refreshTokenHash).not.toBe(refreshToken);
    expect(session.refreshTokenHash).toHaveLength(64);
  });

  it('rejects duplicate email and under-18 registration', async () => {
    await http()
      .post('/auth/register')
      .send({ email: 'aung@example.com', password: 'another-pass-1', dateOfBirth: '2000-01-15' })
      .expect(409);
    await http()
      .post('/auth/register')
      .send({ email: 'kid@example.com', password: 'another-pass-1', dateOfBirth: '2015-01-15' })
      .expect(400);
    expect(await prisma.user.count({ where: { email: 'aung@example.com' } })).toBe(1);
  });

  it('verifies email with the mailed token; token is single-use', async () => {
    const mail = sentMail.find((m) => m.kind === 'verify');
    await http().post('/auth/verify-email').send({ token: mail!.token }).expect(200);
    const dbUser = await prisma.user.findUniqueOrThrow({ where: { email: 'aung@example.com' } });
    expect(dbUser.emailVerified).not.toBeNull();
    await http().post('/auth/verify-email').send({ token: mail!.token }).expect(400);
  });

  it('logs in; wrong password and unknown email get the same generic error', async () => {
    const ok = await http()
      .post('/auth/login')
      .send({ email: 'aung@example.com', password: 'correct-horse-1' })
      .expect(200);
    accessToken = ok.body.tokens.accessToken;
    refreshToken = ok.body.tokens.refreshToken;
    const wrong = await http()
      .post('/auth/login')
      .send({ email: 'aung@example.com', password: 'wrong-password' })
      .expect(401);
    const unknown = await http()
      .post('/auth/login')
      .send({ email: 'nobody@example.com', password: 'wrong-password' })
      .expect(401);
    expect(wrong.body.message).toBe(unknown.body.message);
  });

  it('GET /auth/me requires a valid access token', async () => {
    await http().get('/auth/me').expect(401);
    const res = await http()
      .get('/auth/me')
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);
    expect(res.body.user.email).toBe('aung@example.com');
    expect(res.body.user.role).toBe('USER');
  });

  it('RBAC: USER is forbidden from admin endpoint, ADMIN allowed', async () => {
    await http().get('/auth/admin/ping').set('Authorization', `Bearer ${accessToken}`).expect(403);
    await prisma.user.update({ where: { email: 'aung@example.com' }, data: { role: 'ADMIN' } });
    await http().get('/auth/admin/ping').set('Authorization', `Bearer ${accessToken}`).expect(200);
    await prisma.user.update({ where: { email: 'aung@example.com' }, data: { role: 'USER' } });
  });

  it('refresh rotation issues a new pair and revokes the old token; reuse revokes all', async () => {
    const rotated = await http().post('/auth/refresh').send({ refreshToken }).expect(200);
    const newRefresh = rotated.body.refreshToken;
    expect(newRefresh).not.toBe(refreshToken);
    // Reusing the old (revoked) token = theft signal -> all sessions revoked
    await http().post('/auth/refresh').send({ refreshToken }).expect(401);
    await http().post('/auth/refresh').send({ refreshToken: newRefresh }).expect(401);
  });

  it('logout revokes the refresh session', async () => {
    const login = await http()
      .post('/auth/login')
      .send({ email: 'aung@example.com', password: 'correct-horse-1' })
      .expect(200);
    const rt = login.body.tokens.refreshToken;
    await http().post('/auth/logout').send({ refreshToken: rt }).expect(200);
    await http().post('/auth/refresh').send({ refreshToken: rt }).expect(401);
  });

  it('password reset: anti-enumeration response, token flow, sessions revoked', async () => {
    const known = await http()
      .post('/auth/forgot-password')
      .send({ email: 'aung@example.com' })
      .expect(200);
    const unknown = await http()
      .post('/auth/forgot-password')
      .send({ email: 'nobody@example.com' })
      .expect(200);
    expect(known.body.message).toBe(unknown.body.message);
    const mail = sentMail.filter((m) => m.kind === 'reset').pop();
    await http()
      .post('/auth/reset-password')
      .send({ token: mail!.token, newPassword: 'new-password-2' })
      .expect(200);
    await http()
      .post('/auth/login')
      .send({ email: 'aung@example.com', password: 'correct-horse-1' })
      .expect(401);
    await http()
      .post('/auth/login')
      .send({ email: 'aung@example.com', password: 'new-password-2' })
      .expect(200);
  });

  it('Google login (mocked verifier) creates then reuses the account', async () => {
    const first = await http()
      .post('/auth/google')
      .send({ idToken: 'mock-google-id-token', dateOfBirth: '1999-05-05' })
      .expect(200);
    expect(first.body.user.email).toBe('google.user@example.com');
    const second = await http()
      .post('/auth/google')
      .send({ idToken: 'mock-google-id-token' })
      .expect(200);
    expect(second.body.user.id).toBe(first.body.user.id);
    expect(await prisma.user.count({ where: { email: 'google.user@example.com' } })).toBe(1);
  });

  it('Telegram initData: valid signature logs in; tampered/expired rejected', async () => {
    const now = Math.floor(Date.now() / 1000);
    const initData = signTelegramInitData(
      { id: 555000111, first_name: 'May', username: 'may_test' },
      now,
    );
    const res = await http()
      .post('/auth/telegram')
      .send({ initData, dateOfBirth: '2001-03-20' })
      .expect(200);
    expect(res.body.tokens.accessToken).toBeTruthy();
    const tg = await prisma.telegramAccount.findUnique({
      where: { telegramId: BigInt(555000111) },
    });
    expect(tg?.username).toBe('may_test');
    // Second login without DOB reuses account
    await http().post('/auth/telegram').send({ initData }).expect(200);
    // Tampered user id breaks signature
    const tampered = initData.replace('555000111', '555000999');
    await http()
      .post('/auth/telegram')
      .send({ initData: tampered, dateOfBirth: '2001-03-20' })
      .expect(401);
    // Expired auth_date (replay) rejected
    const stale = signTelegramInitData({ id: 555000222, first_name: 'Old' }, now - 90000);
    await http()
      .post('/auth/telegram')
      .send({ initData: stale, dateOfBirth: '2001-03-20' })
      .expect(401);
  });

  it('DTO validation rejects malformed input', async () => {
    await http()
      .post('/auth/register')
      .send({ email: 'not-an-email', password: 'short', dateOfBirth: '2000-01-15' })
      .expect(400);
  });
});
