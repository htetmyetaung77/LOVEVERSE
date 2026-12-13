import { ConfigService } from '@nestjs/config';
import type { Update, BotFullInfo } from 'grammy/types';
import { createBot, type BotDeps } from '../src/bot/bot.commands';
import { BotController } from '../src/bot/bot.controller';
import { BotService } from '../src/bot/bot.service';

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

function makeBot(findProfile: BotDeps['findProfile'] = async () => null) {
  const sent: Sent[] = [];
  const bot = createBot(
    FAKE_TOKEN,
    { findProfile, webAppUrl: 'https://example.com/app' },
    { botInfo: BOT_INFO },
  );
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
