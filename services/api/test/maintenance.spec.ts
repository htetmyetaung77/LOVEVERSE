import { execFileSync } from 'child_process';
import { createHmac } from 'crypto';
import * as path from 'path';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { UserRole } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import type { BotFullInfo, Update } from 'grammy/types';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { TokenService } from '../src/auth/token.service';
import {
  DEFAULT_MAINTENANCE_MESSAGE_EN,
  DEFAULT_MAINTENANCE_MESSAGE_MY,
} from '../src/beta/beta-settings.service';
import { createBot } from '../src/bot/bot.commands';
import { BotFlowService } from '../src/bot/bot-flow.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { EmbeddedPg, startEmbeddedPostgres } from './embedded-pg';

/**
 * Temporary maintenance notice: default OFF, admin toggle + custom
 * bilingual messages, backend API 503 enforcement, bot blocking,
 * admin bypass (role + ADMIN_TELEGRAM_IDS), restore when OFF.
 */
const TEST_BOT_TOKEN = '123456:test-bot-token';
const ADMIN_TG_ID = 999000999;
const USER_TG_ID = 555000111;
const LINKED_ADMIN_TG_ID = 555000222;
const BOT_INFO = {
  id: 123456,
  is_bot: true,
  first_name: 'LOVEVERSE',
  username: 'loveverse_test_bot',
  can_join_groups: true,
  can_read_all_group_messages: false,
  supports_inline_queries: false,
  can_connect_to_business: false,
  has_main_web_app: true,
} as unknown as BotFullInfo;

function signTelegramInitData(user: object): string {
  const params = new URLSearchParams({
    auth_date: String(Math.floor(Date.now() / 1000)),
    query_id: 'test-query',
    user: JSON.stringify(user),
  });
  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(TEST_BOT_TOKEN).digest();
  params.set('hash', createHmac('sha256', secret).update(dataCheckString).digest('hex'));
  return params.toString();
}

describe('Maintenance mode', () => {
  let pg: EmbeddedPg;
  let app: INestApplication;
  let moduleRef: TestingModule;
  let prisma: PrismaService;
  let bot: ReturnType<typeof createBot>;
  const tokens = new Map<string, string>();
  const refreshTokens = new Map<string, string>();
  const sent: { method: string; payload: Record<string, unknown> }[] = [];
  let updateId = 0;

  const http = () => request(app.getHttpServer());
  const auth = (key: string) => ({ Authorization: `Bearer ${tokens.get(key)}` });
  const texts = () =>
    sent.filter((s) => s.method === 'sendMessage').map((s) => String(s.payload.text));
  const lastText = () => texts()[texts().length - 1] ?? '';

  function msg(fromId: number, text: string, languageCode = 'my'): Update {
    return {
      update_id: ++updateId,
      message: {
        message_id: updateId,
        date: Math.floor(Date.now() / 1000),
        chat: { id: fromId, type: 'private', first_name: 'Test' },
        from: { id: fromId, is_bot: false, first_name: 'Test', language_code: languageCode },
        text,
        ...(text.startsWith('/')
          ? { entities: [{ type: 'bot_command', offset: 0, length: text.split(' ')[0].length }] }
          : {}),
      },
    } as unknown as Update;
  }

  function callback(fromId: number, data: string): Update {
    return {
      update_id: ++updateId,
      callback_query: {
        id: String(updateId),
        from: { id: fromId, is_bot: false, first_name: 'Test', language_code: 'my' },
        chat_instance: 'test',
        data,
        message: {
          message_id: updateId,
          date: Math.floor(Date.now() / 1000),
          chat: { id: fromId, type: 'private', first_name: 'Test' },
          text: 'card',
        },
      },
    } as unknown as Update;
  }

  async function seedUser(key: string, role: UserRole, telegramId?: number) {
    const user = await prisma.user.create({
      data: {
        email: `${key}@example.com`,
        passwordHash: await bcrypt.hash(`${key}-password-1`, 4),
        dateOfBirth: new Date('1998-01-15'),
        role,
        preferences: { create: {} },
        privacy: { create: {} },
        profile: {
          create: { displayName: key, gender: 'FEMALE', bio: 'hello', city: 'Yangon' },
        },
        ...(telegramId
          ? {
              authProviders: {
                create: { provider: 'TELEGRAM', providerUserId: String(telegramId) },
              },
              telegram: { create: { telegramId: BigInt(telegramId) } },
            }
          : {}),
      },
    });
    const issued = await moduleRef.get(TokenService).issue(user);
    tokens.set(key, issued.accessToken);
    refreshTokens.set(key, issued.refreshToken);
    return user;
  }

  const setMaintenance = (body: object) =>
    http().put('/admin/beta-settings').set(auth('admin')).send(body);

  beforeAll(async () => {
    pg = await startEmbeddedPostgres();
    process.env.NODE_ENV = 'test';
    process.env.DATABASE_URL = pg.databaseUrl;
    process.env.JWT_SECRET = 'test-jwt-secret-at-least-32-chars-long!!';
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
    moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    await app.init();
    prisma = moduleRef.get(PrismaService);
    await seedUser('admin', 'ADMIN');
    await seedUser('superadmin', 'SUPER_ADMIN');
    await seedUser('alice', 'USER', USER_TG_ID);
    await seedUser('linkedadmin', 'ADMIN', LINKED_ADMIN_TG_ID);

    bot = createBot(
      TEST_BOT_TOKEN,
      {
        findProfile: async () => null,
        webAppUrl: 'https://example.com',
        flow: moduleRef.get(BotFlowService),
      },
      { botInfo: BOT_INFO },
    );
    bot.api.config.use(async (_prev, method, payload) => {
      sent.push({ method, payload: payload as Record<string, unknown> });
      return { ok: true, result: {} } as never;
    });
  });

  afterAll(async () => {
    if (app) await app.close();
    for (const k of ['DATABASE_URL', 'JWT_SECRET', 'BOT_TOKEN', 'ADMIN_TELEGRAM_IDS']) {
      delete process.env[k];
    }
    if (pg) await pg.stop();
  });

  it('defaults OFF with the exact bilingual messages; normal use works', async () => {
    const status = await http().get('/maintenance/status').expect(200);
    expect(status.body).toEqual({
      maintenanceMode: false,
      messageMy: DEFAULT_MAINTENANCE_MESSAGE_MY,
      messageEn: DEFAULT_MAINTENANCE_MESSAGE_EN,
    });
    const settings = await http().get('/admin/beta-settings').set(auth('admin')).expect(200);
    expect(settings.body.maintenanceMode).toBe(false);
    expect(settings.body.maintenanceMessageMy).toBe(DEFAULT_MAINTENANCE_MESSAGE_MY);
    expect(settings.body.maintenanceMessageEn).toBe(DEFAULT_MAINTENANCE_MESSAGE_EN);
    await http().get('/discover').set(auth('alice')).expect(200);
    await bot.handleUpdate(msg(USER_TG_ID, '/help'));
    expect(lastText()).not.toContain('ပြုပြင်ထိန်းသိမ်းနေပါသည်');
  });

  it('admin toggles ON (audited); non-admins cannot toggle', async () => {
    await http()
      .put('/admin/beta-settings')
      .set(auth('alice'))
      .send({ maintenanceMode: true })
      .expect(403);
    await http().put('/admin/beta-settings').send({ maintenanceMode: true }).expect(401);
    const res = await setMaintenance({ maintenanceMode: true }).expect(200);
    expect(res.body.maintenanceMode).toBe(true);
    const audit = await prisma.adminAuditLog.findFirst({
      where: { action: 'beta_settings.update' },
      orderBy: { createdAt: 'desc' },
    });
    expect(JSON.stringify(audit?.metadata)).toContain('"maintenanceMode":true');
    const status = await http().get('/maintenance/status').expect(200);
    expect(status.body.maintenanceMode).toBe(true);
  });

  it('API: non-admin 503 MAINTENANCE, admin/super-admin bypass, health/me open', async () => {
    const blocked = await http().get('/discover').set(auth('alice')).expect(503);
    expect(blocked.body.code).toBe('MAINTENANCE');
    expect(blocked.body.messageMy).toBe(DEFAULT_MAINTENANCE_MESSAGE_MY);
    expect(blocked.body.messageEn).toBe(DEFAULT_MAINTENANCE_MESSAGE_EN);
    await http().get('/discover').expect(503);
    await http().get('/daily-picks').set(auth('alice')).expect(503);
    await http().get('/announcements/current').expect(503);
    await http().get('/health').expect(200);
    await http().get('/auth/me').set(auth('alice')).expect(200);
    await http().get('/discover').set(auth('admin')).expect(200);
    await http().get('/discover').set(auth('superadmin')).expect(200);
    await http().get('/admin/beta-settings').set(auth('admin')).expect(200);
    await http().get('/admin/beta-settings').set(auth('alice')).expect(403);
  });

  it('auth: non-admin login/register/refresh/telegram blocked, admin login works', async () => {
    const login = await http()
      .post('/auth/login')
      .send({ email: 'alice@example.com', password: 'alice-password-1' })
      .expect(503);
    expect(login.body.code).toBe('MAINTENANCE');
    await http()
      .post('/auth/login')
      .send({ email: 'admin@example.com', password: 'admin-password-1' })
      .expect(200);
    await http()
      .post('/auth/register')
      .send({ email: 'new@example.com', password: 'new-password-1', dateOfBirth: '2000-01-01' })
      .expect(503);
    expect(await prisma.user.findUnique({ where: { email: 'new@example.com' } })).toBeNull();
    await http()
      .post('/auth/refresh')
      .send({ refreshToken: refreshTokens.get('alice') })
      .expect(503);
    const tg = await http()
      .post('/auth/telegram')
      .send({
        initData: signTelegramInitData({ id: USER_TG_ID, first_name: 'Alice' }),
      })
      .expect(503);
    expect(tg.body.code).toBe('MAINTENANCE');
    // ADMIN_TELEGRAM_IDS first sign-in creates + promotes the admin.
    const adminTg = await http()
      .post('/auth/telegram')
      .send({
        initData: signTelegramInitData({ id: ADMIN_TG_ID, first_name: 'Boss' }),
        dateOfBirth: '1995-01-01',
      })
      .expect(200);
    expect(adminTg.body.user.role).toBe('ADMIN');
  });

  it('bot: non-admin gets only the notice; admins pass through', async () => {
    sent.length = 0;
    await bot.handleUpdate(msg(USER_TG_ID, '/start'));
    expect(lastText()).toBe(DEFAULT_MAINTENANCE_MESSAGE_MY);
    expect(JSON.stringify(sent[sent.length - 1].payload.reply_markup)).toContain('remove_keyboard');
    await bot.handleUpdate(msg(USER_TG_ID, '/browse'));
    expect(lastText()).toBe(DEFAULT_MAINTENANCE_MESSAGE_MY);
    await bot.handleUpdate(msg(USER_TG_ID, 'hello'));
    expect(lastText()).toBe(DEFAULT_MAINTENANCE_MESSAGE_MY);
    await bot.handleUpdate(callback(USER_TG_ID, 'lv:lang:en'));
    expect(lastText()).toBe(DEFAULT_MAINTENANCE_MESSAGE_MY);
    // No feature replies leaked (no menu/browse cards).
    expect(texts().every((t) => t === DEFAULT_MAINTENANCE_MESSAGE_MY)).toBe(true);

    await bot.handleUpdate(msg(ADMIN_TG_ID, '/help'));
    expect(lastText()).not.toContain('ပြုပြင်ထိန်းသိမ်းနေပါသည်');
    await bot.handleUpdate(msg(LINKED_ADMIN_TG_ID, '/help'));
    expect(lastText()).not.toContain('ပြုပြင်ထိန်းသိမ်းနေပါသည်');
  });

  it('custom messages are served; empty messages rejected', async () => {
    await setMaintenance({ maintenanceMessageMy: '   ' }).expect(400);
    await setMaintenance({
      maintenanceMessageMy: '🔧 ခဏစောင့်ပါ',
      maintenanceMessageEn: '🔧 Back soon',
    }).expect(200);
    const status = await http().get('/maintenance/status').expect(200);
    expect(status.body.messageMy).toBe('🔧 ခဏစောင့်ပါ');
    expect(status.body.messageEn).toBe('🔧 Back soon');
    await bot.handleUpdate(msg(USER_TG_ID, '/start'));
    expect(lastText()).toBe('🔧 ခဏစောင့်ပါ');
  });

  it('toggling OFF restores normal bot + API + login', async () => {
    await setMaintenance({ maintenanceMode: false }).expect(200);
    const status = await http().get('/maintenance/status').expect(200);
    expect(status.body.maintenanceMode).toBe(false);
    await http().get('/discover').set(auth('alice')).expect(200);
    await http()
      .post('/auth/login')
      .send({ email: 'alice@example.com', password: 'alice-password-1' })
      .expect(200);
    await bot.handleUpdate(msg(USER_TG_ID, '/help'));
    expect(lastText()).not.toContain('ခဏစောင့်ပါ');
  });
});
