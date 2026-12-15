import { execFileSync } from 'child_process';
import * as path from 'path';
import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import type { BotFullInfo, Update } from 'grammy/types';
import { AppModule } from '../src/app.module';
import { createBot } from '../src/bot/bot.commands';
import { BotFlowService, dobFromAge, isAdultAge, parseAge } from '../src/bot/bot-flow.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { EmbeddedPg, startEmbeddedPostgres } from './embedded-pg';

/**
 * Conversational bot dating flow: mocked grammY API + real DB
 * (embedded Postgres, real migrations incl. bot_sessions).
 */
const FAKE_TOKEN = '123456:fake-test-token';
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

interface Sent {
  method: string;
  payload: Record<string, unknown>;
}

describe('Bot chat dating flow', () => {
  let pg: EmbeddedPg;
  let app: INestApplication;
  let moduleRef: TestingModule;
  let prisma: PrismaService;
  let flow: BotFlowService;
  const sent: Sent[] = [];
  let bot: ReturnType<typeof createBot>;
  let updateId = 0;
  let candidateId = '';

  const texts = () =>
    sent.filter((s) => s.method === 'sendMessage').map((s) => String(s.payload.text));
  const lastText = () => texts()[texts().length - 1] ?? '';

  function msg(fromId: number, text: string, extra: Record<string, unknown> = {}): Update {
    return {
      update_id: ++updateId,
      message: {
        message_id: updateId,
        date: Math.floor(Date.now() / 1000),
        chat: { id: fromId, type: 'private', first_name: 'Test' },
        from: { id: fromId, is_bot: false, first_name: 'Test', language_code: 'my' },
        text,
        ...(text.startsWith('/')
          ? { entities: [{ type: 'bot_command', offset: 0, length: text.split(' ')[0].length }] }
          : {}),
        ...extra,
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

  beforeAll(async () => {
    pg = await startEmbeddedPostgres();
    process.env.NODE_ENV = 'test';
    process.env.DATABASE_URL = pg.databaseUrl;
    process.env.JWT_SECRET = 'test-jwt-secret-at-least-32-chars-long!!';
    delete process.env.BOT_TOKEN;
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
    await app.init();
    prisma = moduleRef.get(PrismaService);
    flow = moduleRef.get(BotFlowService);

    // Candidate: complete FEMALE profile, Telegram-linked.
    const candidate = await prisma.user.create({
      data: {
        dateOfBirth: new Date('2000-05-01'),
        preferences: { create: {} },
        privacy: { create: {} },
        profile: {
          create: {
            displayName: 'Thiri',
            gender: 'FEMALE',
            city: 'Yangon',
            bio: 'Coffee lover',
            photos: ['tg:thiri-photo-id'],
          },
        },
        telegram: { create: { telegramId: BigInt(777), username: 'thiri' } },
      },
    });
    candidateId = candidate.id;

    bot = createBot(
      FAKE_TOKEN,
      { findProfile: async () => null, webAppUrl: 'https://example.com', flow },
      { botInfo: BOT_INFO },
    );
    bot.api.config.use(async (_prev, method, payload) => {
      sent.push({ method, payload: payload as Record<string, unknown> });
      return { ok: true, result: {} } as never;
    });
  });

  afterAll(async () => {
    if (app) await app.close();
    for (const k of ['DATABASE_URL', 'JWT_SECRET']) delete process.env[k];
    if (pg) await pg.stop();
  });

  it('age parsing/validation', () => {
    expect(parseAge('25')).toBe(25);
    expect(parseAge(' 18 ')).toBe(18);
    expect(parseAge('abc')).toBeNull();
    expect(parseAge('25.5')).toBeNull();
    expect(isAdultAge(17)).toBe(false);
    expect(isAdultAge(18)).toBe(true);
    expect(dobFromAge(25, new Date('2026-12-15T00:00:00Z')).toISOString()).toContain('2001-12-15');
  });

  it('/start asks language, then safety, rejects underage, creates account at 18+', async () => {
    await bot.handleUpdate(msg(42, '/start'));
    expect(lastText()).toContain('ဘာသာစကား');
    await bot.handleUpdate(callback(42, 'lv:lang:my'));
    expect(lastText()).toContain('၁၈');
    await bot.handleUpdate(callback(42, 'lv:ok'));
    expect(lastText()).toContain('အသက်');
    await bot.handleUpdate(msg(42, '17'));
    expect(lastText()).toContain('၁၈ နှစ်ပြည့်');
    expect(await flow.account(BigInt(42))).toBeNull();
    await bot.handleUpdate(msg(42, 'not-a-number'));
    expect(lastText()).toContain('ဂဏန်း');
    await bot.handleUpdate(msg(42, '26'));
    expect(lastText()).toContain('လိင်');
    const user = await flow.account(BigInt(42));
    expect(user).not.toBeNull();
    expect((await flow.session(BigInt(42))).step).toBe('gender');
  });

  it('onboarding: gender/looking/name/city/bio/photo persisted', async () => {
    await bot.handleUpdate(callback(42, 'lv:gender:MALE'));
    expect(lastText()).toContain('တွေ့ချင်');
    await bot.handleUpdate(callback(42, 'lv:looking:FEMALE'));
    await bot.handleUpdate(msg(42, 'Ko Ko'));
    await bot.handleUpdate(msg(42, 'Mandalay'));
    await bot.handleUpdate(msg(42, 'Music and travel'));
    expect(lastText()).toContain('ဓာတ်ပုံ');
    await bot.handleUpdate(
      msg(42, '', {
        text: undefined,
        photo: [
          { file_id: 'small', width: 90, height: 90 },
          { file_id: 'big-photo-id', width: 800, height: 800 },
        ],
      }),
    );
    expect(texts().some((t) => t.includes('အဆင်သင့်'))).toBe(true);
    const user = await flow.account(BigInt(42));
    expect(user?.profile?.displayName).toBe('Ko Ko');
    expect(user?.profile?.gender).toBe('MALE');
    expect(user?.profile?.city).toBe('Mandalay');
    expect(user?.profile?.photos).toContain('tg:big-photo-id');
    expect(user?.preferences?.lookingFor).toBe('FEMALE');
    expect((await flow.session(BigInt(42))).step).toBe('done');
  });

  it('browse shows candidate card; like creates swipe; mutual like matches + notifies both', async () => {
    sent.length = 0;
    await bot.handleUpdate(msg(42, '/browse'));
    const browsePhoto = sent.find((x) => x.method === 'sendPhoto');
    expect(browsePhoto).toBeDefined();
    expect(String(browsePhoto!.payload.caption)).toContain('Thiri');
    const markup = JSON.stringify(sent[sent.length - 1].payload.reply_markup);
    expect(markup).toContain(`lv:swipe:LIKE:${candidateId}`);
    expect(markup).toContain('⭐');

    // Candidate likes back first (via service), then bot user likes.
    const me = await flow.account(BigInt(42));
    await flow.swipe(candidateId, me!.id, 'LIKE');
    sent.length = 0;
    await bot.handleUpdate(callback(42, `lv:swipe:LIKE:${candidateId}`));
    expect(texts().some((t) => t.includes('Match'))).toBe(true);
    // Match notification sent to candidate's Telegram chat (777).
    const notify = sent.find((s) => s.method === 'sendMessage' && s.payload.chat_id === 777);
    expect(notify).toBeDefined();
    expect(String(notify!.payload.text)).toContain('Ko Ko');
    expect(await prisma.match.count()).toBe(1);
    expect(await prisma.conversation.count()).toBe(1);

    sent.length = 0;
    await bot.handleUpdate(msg(42, '/matches'));
    const photoMsg = sent.find((x) => x.method === 'sendPhoto');
    expect(photoMsg).toBeDefined();
    expect(photoMsg!.payload.photo).toBe('thiri-photo-id');
    expect(String(photoMsg!.payload.caption)).toContain('Thiri');
  });

  it('empty browse shows guidance + invite link; settings switches language', async () => {
    // Only candidate already swiped -> empty state.
    sent.length = 0;
    await bot.handleUpdate(msg(42, '🔍 ကြည့်ရန်'));
    expect(lastText()).toContain('t.me/loveverse_app_bot?start=ref_');
    await bot.handleUpdate(msg(42, '/settings'));
    await bot.handleUpdate(callback(42, 'lv:lang:en'));
    expect((await flow.session(BigInt(42))).locale).toBe('en');
  });

  it('report/block via bot handlers', async () => {
    const other = await prisma.user.create({
      data: {
        dateOfBirth: new Date('1999-01-01'),
        preferences: { create: {} },
        privacy: { create: {} },
        profile: { create: { displayName: 'Bad Actor', gender: 'FEMALE', city: 'Yangon' } },
      },
    });
    await bot.handleUpdate(callback(42, `lv:report:${other.id}`));
    expect(await prisma.report.count({ where: { reportedId: other.id } })).toBe(1);
    await bot.handleUpdate(callback(42, `lv:block:${other.id}`));
    const me = await flow.account(BigInt(42));
    expect(await prisma.block.count({ where: { blockerId: me!.id, blockedId: other.id } })).toBe(1);
  });
});
