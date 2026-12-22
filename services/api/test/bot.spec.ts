import { ConfigService } from '@nestjs/config';
import type { Update, BotFullInfo } from 'grammy/types';
import { createBot, type BotDeps } from '../src/bot/bot.commands';
import { BotController } from '../src/bot/bot.controller';
import {
  BOT_DESCRIPTION,
  BOT_NAME,
  BOT_SHORT_DESCRIPTION,
  BotService,
} from '../src/bot/bot.service';
import { normalizeBotUrls } from '../src/bot/bot-urls';

// Fake test token only — live bot credentials are never used in tests.
const FAKE_TOKEN = '123456:TEST-FAKE-TOKEN-NOT-REAL';
const BOT_INFO = {
  supports_guest_queries: false,
  needs_inline_query_location: false,
  has_topics_enabled: false,
  allows_users_to_create_topics: false,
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

function makeBot(
  findProfile: BotDeps['findProfile'] = async () => null,
  webAppUrl = 'https://example.com/app',
) {
  const sent: Sent[] = [];
  const bot = createBot(FAKE_TOKEN, { findProfile, webAppUrl }, { botInfo: BOT_INFO });
  bot.api.config.use(async (_prev, method, payload) => {
    sent.push({ method, payload: payload as Record<string, unknown> });
    return { ok: true, result: {} } as never;
  });
  return { bot, sent };
}

let updateId = 0;
function commandUpdate(command: string, language = 'en'): Update {
  return {
    update_id: ++updateId,
    message: {
      message_id: updateId,
      date: Math.floor(Date.now() / 1000),
      chat: { id: 42, type: 'private', first_name: 'Test' },
      from: { id: 42, is_bot: false, first_name: 'Test', language_code: language },
      text: `/${command}`,
      entities: [{ type: 'bot_command', offset: 0, length: command.length + 1 }],
    },
  } as Update;
}

describe('Bot commands (mocked Telegram API)', () => {
  it('/start replies with welcome + Mini App button', async () => {
    const { bot, sent } = makeBot();
    await bot.handleUpdate(commandUpdate('start'));
    expect(sent).toHaveLength(1);
    expect(sent[0].method).toBe('sendMessage');
    expect(String(sent[0].payload.text)).toContain('LOVEVERSE');
    expect(JSON.stringify(sent[0].payload.reply_markup)).toContain('web_app');
    expect(JSON.stringify(sent[0].payload.reply_markup)).toContain('https://example.com/app');
  });

  it('web_app button points at /app when WEBAPP_URL is the bare origin', async () => {
    const { bot, sent } = makeBot(async () => null, 'https://example.com');
    await bot.handleUpdate(commandUpdate('start'));
    expect(JSON.stringify(sent[0].payload.reply_markup)).toContain('https://example.com/app');
  });

  it('/help replies in Myanmar for my language_code', async () => {
    const { bot, sent } = makeBot();
    await bot.handleUpdate(commandUpdate('help', 'my'));
    expect(String(sent[0].payload.text)).toContain('/start');
    expect(String(sent[0].payload.text)).toContain('commands');
  });

  it('/profile prompts to open app when not linked', async () => {
    const { bot, sent } = makeBot(async () => null);
    await bot.handleUpdate(commandUpdate('profile'));
    expect(String(sent[0].payload.text)).toContain('do not have a LOVEVERSE account');
  });

  it('/profile shows summary without private data when linked', async () => {
    const { bot, sent } = makeBot(async () => ({
      displayName: 'Aye Aye',
      role: 'USER',
      memberSince: new Date('2026-12-13T00:00:00Z'),
    }));
    await bot.handleUpdate(commandUpdate('profile'));
    const text = String(sent[0].payload.text);
    expect(text).toContain('Aye Aye');
    expect(text).toContain('2026-12-13');
    expect(text).not.toContain('@'); // no email leakage
  });
});

describe('BotService lifecycle + dedupe', () => {
  const config = (env: Record<string, string>) =>
    ({ get: (k: string) => env[k] }) as unknown as ConfigService;
  const prisma = {} as never;

  it('disabled without BOT_TOKEN: no bot, init/destroy safe', async () => {
    const svc = new BotService(config({}), prisma);
    expect(svc.isConfigured).toBe(false);
    expect(svc.getBot()).toBeNull();
    await svc.onModuleInit();
    await svc.onModuleDestroy();
    expect(await svc.handleUpdate(commandUpdate('start'))).toBe(false);
  });

  it('single instance + duplicate update_id dropped', async () => {
    const svc = new BotService(config({ BOT_TOKEN: FAKE_TOKEN, BOT_MODE: 'webhook' }), prisma);
    const bot = svc.getBot();
    expect(bot).not.toBeNull();
    expect(svc.getBot()).toBe(bot); // same instance, no duplicates
    bot!.api.config.use(async () => ({ ok: true, result: {} }) as never);
    // botInfo unknown without network; handleUpdate needs init — stub it.
    (bot as unknown as { botInfo: BotFullInfo }).botInfo = BOT_INFO;
    const update = commandUpdate('help');
    expect(await svc.handleUpdate(update)).toBe(true);
    expect(await svc.handleUpdate(update)).toBe(false); // duplicate dropped
    await svc.onModuleDestroy();
  });

  it('webhook mode initializes bot (getMe) before handleUpdate', async () => {
    const svc = new BotService(
      config({
        BOT_TOKEN: FAKE_TOKEN,
        BOT_MODE: 'webhook',
        WEBAPP_URL: 'https://example.com',
        TELEGRAM_WEBHOOK_SECRET: 'test-secret_1',
      }),
      prisma,
    );
    const bot = svc.getBot()!;
    const methods: string[] = [];
    bot.api.config.use(async (_prev, method) => {
      methods.push(method);
      return { ok: true, result: method === 'getMe' ? BOT_INFO : {} } as never;
    });
    await svc.onModuleInit();
    // No manual botInfo stub: handleUpdate must await bot.init() itself.
    expect(await svc.handleUpdate(commandUpdate('start'))).toBe(true);
    expect(methods).toContain('getMe');
    expect(methods.indexOf('getMe')).toBeLessThan(methods.indexOf('sendMessage'));
    expect(methods).toContain('setWebhook');
    await svc.onModuleDestroy();
  });
});

describe('Webhook secret validation', () => {
  const config = (env: Record<string, string>) =>
    ({ get: (k: string) => env[k] }) as unknown as ConfigService;
  const update = { update_id: 1 } as Update;

  it('503 when secret/bot not configured', async () => {
    const bot = { isConfigured: false, handleUpdate: jest.fn() } as never;
    const ctrl = new BotController(bot, config({}));
    await expect(ctrl.webhook('x', update)).rejects.toMatchObject({ status: 503 });
  });

  it('401 on wrong secret, 200 on correct secret', async () => {
    const handleUpdate = jest.fn(async () => true);
    const bot = { isConfigured: true, handleUpdate } as never;
    const ctrl = new BotController(bot, config({ TELEGRAM_WEBHOOK_SECRET: 's3cret-test' }));
    await expect(ctrl.webhook('wrong', update)).rejects.toMatchObject({ status: 401 });
    await expect(ctrl.webhook(undefined, update)).rejects.toMatchObject({ status: 401 });
    await expect(ctrl.webhook('s3cret-test', update)).resolves.toEqual({ ok: true });
    expect(handleUpdate).toHaveBeenCalledTimes(1);
  });
});

describe('normalizeBotUrls (WEBAPP_URL layout)', () => {
  // Website at /, Mini App at /app, webhook at /telegram/webhook —
  // identical results whether WEBAPP_URL is the origin or origin/app.
  it.each([
    'https://example.com',
    'https://example.com/',
    'https://example.com/app',
    'https://example.com/app/',
  ])('normalizes %s', (webAppUrl) => {
    expect(normalizeBotUrls(webAppUrl)).toEqual({
      baseUrl: 'https://example.com',
      miniAppUrl: 'https://example.com/app',
      webhookUrl: 'https://example.com/telegram/webhook',
    });
  });

  it('returns undefined when unset or blank', () => {
    expect(normalizeBotUrls(undefined)).toBeUndefined();
    expect(normalizeBotUrls(null)).toBeUndefined();
    expect(normalizeBotUrls('  ')).toBeUndefined();
  });

  it('configureWebhook: webhook at origin, menu button at /app (WEBAPP_URL=origin/app)', async () => {
    const config = (env: Record<string, string>) =>
      ({ get: (k: string) => env[k] }) as unknown as ConfigService;
    const svc = new BotService(
      config({
        BOT_TOKEN: FAKE_TOKEN,
        BOT_MODE: 'webhook',
        WEBAPP_URL: 'https://example.com/app/',
        TELEGRAM_WEBHOOK_SECRET: 'test-secret_1',
      }),
      {} as never,
    );
    const sent: Sent[] = [];
    svc.getBot()!.api.config.use(async (_prev, method, payload) => {
      sent.push({ method, payload: payload as Record<string, unknown> });
      return { ok: true, result: {} } as never;
    });
    await svc.configureWebhook();
    const webhook = sent.find((s) => s.method === 'setWebhook');
    const menu = sent.find((s) => s.method === 'setChatMenuButton');
    expect(webhook?.payload.url).toBe('https://example.com/telegram/webhook');
    expect(JSON.stringify(menu?.payload)).toContain('https://example.com/app');
    expect(JSON.stringify(menu?.payload)).not.toContain('/app/app');
    await svc.onModuleDestroy();
  });
});

describe('Bot setup robustness + health diagnostics', () => {
  const config = (env: Record<string, string>) =>
    ({ get: (k: string) => env[k] }) as unknown as ConfigService;
  const env = {
    BOT_TOKEN: FAKE_TOKEN,
    BOT_MODE: 'webhook',
    WEBAPP_URL: 'https://example.com',
    TELEGRAM_WEBHOOK_SECRET: 's3cret-test',
  };

  it('configureWebhook retries setWebhook and still runs later calls on failure', async () => {
    const svc = new BotService(config(env), {} as never);
    const methods: string[] = [];
    let webhookAttempts = 0;
    svc.getBot()!.api.config.use(async (_prev, method) => {
      methods.push(method);
      if (method === 'setWebhook' && ++webhookAttempts < 3) {
        throw new Error('transient network failure');
      }
      if (method === 'setMyName') throw new Error('name rejected');
      return { ok: true, result: {} } as never;
    });
    await svc.configureWebhook(0);
    expect(webhookAttempts).toBe(3); // retried until success
    expect(methods).toContain('setMyDescription'); // ran despite setMyName failure
    expect(methods).toContain('setMyShortDescription');
    const health = await svc.botHealth();
    expect(health).toMatchObject({
      configured: true,
      mode: 'webhook',
      setup: { results: { setWebhook: true, setMyName: false, setMyDescription: true } },
    });
    await svc.onModuleDestroy();
  });

  it('bot profile texts fit Telegram limits (name 64 / description 512 / short 120)', () => {
    expect(BOT_NAME.length).toBeLessThanOrEqual(64);
    expect(BOT_DESCRIPTION.length).toBeLessThanOrEqual(512);
    expect(BOT_SHORT_DESCRIPTION.length).toBeLessThanOrEqual(120);
  });

  it('configureWebhook skips profile setters when already correct, reports true', async () => {
    const svc = new BotService(config(env), {} as never);
    const methods: string[] = [];
    svc.getBot()!.api.config.use(async (_prev, method) => {
      methods.push(method);
      if (method === 'getMyName') return { ok: true, result: { name: BOT_NAME } } as never;
      if (method === 'getMyDescription')
        return { ok: true, result: { description: BOT_DESCRIPTION } } as never;
      if (method === 'getMyShortDescription')
        return { ok: true, result: { short_description: BOT_SHORT_DESCRIPTION } } as never;
      return { ok: true, result: {} } as never;
    });
    await svc.configureWebhook(0);
    expect(methods).not.toContain('setMyName');
    expect(methods).not.toContain('setMyDescription');
    expect(methods).not.toContain('setMyShortDescription');
    const health = await svc.botHealth();
    expect(health).toMatchObject({
      setup: {
        results: { setMyName: true, setMyDescription: true, setMyShortDescription: true },
      },
    });
    await svc.onModuleDestroy();
  });

  it('botHealth reports webhook pending/last error without secrets', async () => {
    const svc = new BotService(config(env), {} as never);
    svc.getBot()!.api.config.use(async (_prev, method) => {
      if (method === 'getWebhookInfo') {
        return {
          ok: true,
          result: {
            url: 'https://example.com/telegram/webhook',
            has_custom_certificate: false,
            pending_update_count: 2,
            last_error_date: 1766000000,
            last_error_message: 'Wrong response from the webhook: 502 Bad Gateway',
          },
        } as never;
      }
      return { ok: true, result: {} } as never;
    });
    const health = await svc.botHealth();
    expect(health.webhook).toMatchObject({
      url: 'https://example.com/telegram/webhook',
      pending: 2,
      lastError: expect.stringContaining('502'),
    });
    expect(JSON.stringify(health)).not.toContain(FAKE_TOKEN);
    await svc.onModuleDestroy();
  });

  it('handler error replies instead of leaving the user in silence', async () => {
    const svc = new BotService(
      config(env),
      {} as never,
      {
        maintenanceNotice: async () => null,
        session: async () => {
          throw new Error('db down');
        },
      } as never,
    );
    const bot = svc.getBot()!;
    (bot as unknown as { botInfo: BotFullInfo }).botInfo = BOT_INFO;
    const sent: Sent[] = [];
    bot.api.config.use(async (_prev, method, payload) => {
      sent.push({ method, payload: payload as Record<string, unknown> });
      return { ok: true, result: {} } as never;
    });
    await expect(svc.handleUpdate(commandUpdate('start'))).rejects.toThrow('db down');
    const reply = sent.find((x) => x.method === 'sendMessage');
    expect(reply).toBeDefined();
    expect(String(reply?.payload.text)).toContain('/start');
    await svc.onModuleDestroy();
  });
});
