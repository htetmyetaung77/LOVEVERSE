import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Bot } from 'grammy';
import type { Update } from 'grammy/types';
import { findReferralCode } from '../growth/referral-code';
import { PrismaService } from '../prisma/prisma.service';
import { createBot } from './bot.commands';
import { BotFlowService } from './bot-flow.service';
import { normalizeBotUrls } from './bot-urls';

export type BotMode = 'off' | 'webhook' | 'polling';

const MAX_SEEN_UPDATES = 1000;

/** Bot profile texts. Telegram limits: name 64, description 512,
 * short description 120 characters — exceeding them makes the setter
 * fail on every setup run (the old 530-char description never landed). */
export const BOT_NAME = 'LOVEVERSE 💘';
export const BOT_DESCRIPTION =
  '💘 LOVEVERSE — မြန်မာလို သုံးလို့ရတဲ့ Dating App\n\n' +
  '🔍 Profile တွေကြည့်ပြီး ❤️ Like / 👎 Pass လုပ်နိုင်တယ်\n' +
  '💞 နှစ်ယောက်လုံး Like ရင် Match ဖြစ်ပြီး Chat ပြောနိုင်တယ်\n' +
  '⭐ Super Like၊ 🎁 Invite link၊ 🛡️ Report / Block ပါပါတယ်\n\n' +
  'Chat ထဲမှာရော Mini App နဲ့ပါ သုံးလို့ရပါတယ်။\n' +
  '🧪 Free Beta စမ်းသပ်ကာလ၊ အသက် ၁၈+ သာ။\n\n' +
  '👉 စတင်ရန် /start နှိပ်ပါ';
export const BOT_SHORT_DESCRIPTION =
  '💘 မြန်မာလို Dating App — Like လုပ်၊ Match ဖြစ်၊ Chat ပြော။ 18+ only';

/**
 * Owns the single grammY instance for the EXISTING LOVEVERSE bot.
 * BOT_TOKEN comes from env only and is never logged or returned.
 * Modes (BOT_MODE): off (default when no token), webhook (default with
 * token; updates arrive via POST /telegram/webhook), polling (dev).
 * Duplicate update_ids are dropped to avoid double processing.
 */
@Injectable()
export class BotService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BotService.name);
  private bot: Bot | null = null;
  private started = false;
  private initPromise: Promise<void> | null = null;
  private setupTimer: ReturnType<typeof setInterval> | null = null;
  private lastBotSetup: { at: string; results: Record<string, boolean> } | null = null;
  private webhookInfoCache: { at: number; value: unknown } | null = null;
  private readonly seenUpdates = new Set<number>();

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly flow?: BotFlowService,
  ) {}

  get mode(): BotMode {
    const raw = this.config.get<string>('BOT_MODE');
    if (raw === 'off' || raw === 'webhook' || raw === 'polling') return raw;
    return this.config.get<string>('BOT_TOKEN') ? 'webhook' : 'off';
  }

  get isConfigured(): boolean {
    return Boolean(this.config.get<string>('BOT_TOKEN')) && this.mode !== 'off';
  }

  /** Lazily create exactly one bot instance. */
  getBot(): Bot | null {
    if (this.bot) return this.bot;
    const token = this.config.get<string>('BOT_TOKEN');
    if (!token || this.mode === 'off') return null;
    this.bot = createBot(token, {
      flow: this.flow,
      webAppUrl: this.config.get<string>('WEBAPP_URL'),
      recordReferralClick: async (rawCode) => {
        const code = await findReferralCode(this.prisma, rawCode);
        if (code) {
          await this.prisma.referralCode.update({
            where: { id: code.id },
            data: { clicks: { increment: 1 } },
          });
        }
      },
      findProfile: async (telegramId) => {
        const account = await this.prisma.telegramAccount.findUnique({
          where: { telegramId },
          include: { user: { include: { profile: true } } },
        });
        if (!account || account.user.deletedAt || account.user.isBanned) return null;
        return {
          displayName: account.user.profile?.displayName ?? 'LOVEVERSE User',
          role: account.user.role,
          memberSince: account.user.createdAt,
        };
      },
    });
    return this.bot;
  }

  async onModuleInit(): Promise<void> {
    if (!this.isConfigured) {
      this.logger.log('Telegram bot disabled (BOT_TOKEN unset or BOT_MODE=off)');
      return;
    }
    if (this.mode === 'polling') await this.startPolling();
    else {
      this.logger.log('Telegram bot in webhook mode');
      // grammY requires bot.init() (getMe) before handleUpdate in webhook
      // mode; polling's bot.start() initializes internally.
      void this.ensureInitialized()
        .then(() => this.configureWebhook())
        .catch((err: Error) => this.logger.error(`bot webhook setup failed: ${err.message}`));
      // Self-heal: re-assert webhook/description periodically in case the
      // webhook was cleared or startup setup hit a transient failure, so
      // /start never stays silently broken until the next deploy.
      this.setupTimer = setInterval(
        () => {
          void this.ensureInitialized()
            .then(() => this.configureWebhook())
            .catch((err: Error) =>
              this.logger.error(`bot webhook re-setup failed: ${err.message}`),
            );
        },
        30 * 60 * 1000,
      );
      this.setupTimer.unref?.();
    }
  }

  /** Initialize grammY once (fetches bot info); safe to call concurrently. */
  ensureInitialized(): Promise<void> {
    const bot = this.getBot();
    if (!bot) return Promise.resolve();
    if (!this.initPromise) {
      this.initPromise = bot.init().catch((err: Error) => {
        this.initPromise = null; // allow retry on next update/startup
        throw err;
      });
    }
    return this.initPromise;
  }

  /**
   * Auto setWebhook + menu button + commands when WEBAPP_URL is https.
   * WEBAPP_URL is the service origin (website at /); the webhook stays at
   * <origin>/telegram/webhook and the menu button opens the Mini App at
   * <origin>/app, whether WEBAPP_URL includes the /app suffix or not.
   */
  async configureWebhook(retryDelayMs = 2000): Promise<void> {
    const bot = this.getBot();
    const urls = normalizeBotUrls(this.config.get<string>('WEBAPP_URL'));
    const secret = this.config.get<string>('TELEGRAM_WEBHOOK_SECRET');
    if (!bot || !urls?.baseUrl.startsWith('https://') || !secret) {
      this.logger.log('bot webhook auto-setup skipped (WEBAPP_URL/secret unset)');
      return;
    }
    // Each call is independent and they run in parallel (cold-start
    // fix: sequential Telegram calls took seconds): one failure (e.g. transient network on
    // setWebhook) must not skip the rest, and setWebhook — critical for
    // /start — is retried. Results are recorded for /health.
    const results: Record<string, boolean> = {};
    const run = async (name: string, fn: () => Promise<unknown>, retries = 0) => {
      for (let attempt = 0; ; attempt++) {
        try {
          await fn();
          results[name] = true;
          return;
        } catch (err) {
          if (attempt >= retries) {
            results[name] = false;
            this.logger.error(`bot ${name} failed: ${(err as Error).message}`);
            return;
          }
          await new Promise((r) => setTimeout(r, retryDelayMs * (attempt + 1)));
        }
      }
    };
    // Profile setters are rate-limited by Telegram and this setup runs on
    // every cold start, so re-setting an unchanged name/description fails
    // (429 / not-modified) and health reported false forever. Read the
    // current value first and only call the setter when it differs;
    // already-correct counts as success. A failed read falls through to
    // the setter so a transient error cannot block the fix.
    const runIfChanged = (
      name: string,
      getCurrent: () => Promise<string | undefined>,
      desired: string,
      set: () => Promise<unknown>,
    ) =>
      run(name, async () => {
        const current = await getCurrent().catch(() => undefined);
        if (current !== desired) await set();
      });
    await Promise.all([
      run(
        'setWebhook',
        () =>
          bot.api.setWebhook(urls.webhookUrl, {
            secret_token: secret,
            allowed_updates: ['message', 'callback_query'],
          }),
        3,
      ),
      run('setChatMenuButton', () =>
        bot.api.setChatMenuButton({
          menu_button: { type: 'web_app', text: 'LOVEVERSE', web_app: { url: urls.miniAppUrl } },
        }),
      ),
      run('setMyCommands', () =>
        bot.api.setMyCommands([
          { command: 'start', description: 'Start LOVEVERSE' },
          { command: 'browse', description: 'Browse profiles' },
          { command: 'matches', description: 'My matches' },
          { command: 'profile', description: 'My profile' },
          { command: 'settings', description: 'Language settings' },
          { command: 'help', description: 'Help' },
        ]),
      ),
      runIfChanged(
        'setMyName',
        async () => (await bot.api.getMyName()).name,
        BOT_NAME,
        () => bot.api.setMyName(BOT_NAME),
      ),
      runIfChanged(
        'setMyDescription',
        async () => (await bot.api.getMyDescription()).description,
        BOT_DESCRIPTION,
        () => bot.api.setMyDescription(BOT_DESCRIPTION),
      ),
      runIfChanged(
        'setMyShortDescription',
        async () => (await bot.api.getMyShortDescription()).short_description,
        BOT_SHORT_DESCRIPTION,
        () => bot.api.setMyShortDescription(BOT_SHORT_DESCRIPTION),
      ),
    ]);
    this.lastBotSetup = { at: new Date().toISOString(), results };
    this.webhookInfoCache = null;
    this.logger.log('bot webhook + menu button + commands configured');
  }

  /** Public-safe bot diagnostics for /health (never includes the token). */
  async botHealth(): Promise<Record<string, unknown>> {
    const base: Record<string, unknown> = {
      configured: this.isConfigured,
      mode: this.mode,
      setup: this.lastBotSetup,
      webhook: null,
    };
    const bot = this.getBot();
    if (!bot || this.mode !== 'webhook') return base;
    if (this.webhookInfoCache && Date.now() - this.webhookInfoCache.at < 60_000) {
      base.webhook = this.webhookInfoCache.value;
      return base;
    }
    try {
      const info = await Promise.race([
        bot.api.getWebhookInfo(),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('getWebhookInfo timeout')), 5000),
        ),
      ]);
      base.webhook = {
        url: info.url || null,
        pending: info.pending_update_count,
        lastError: info.last_error_message ?? null,
        lastErrorAt: info.last_error_date
          ? new Date(info.last_error_date * 1000).toISOString()
          : null,
      };
    } catch (err) {
      base.webhook = { error: (err as Error).name || 'Error' };
    }
    this.webhookInfoCache = { at: Date.now(), value: base.webhook };
    return base;
  }

  async startPolling(): Promise<void> {
    const bot = this.getBot();
    if (!bot || this.started) return; // no duplicate instances
    this.started = true;
    // bot.start() resolves only when stopped; do not block Nest boot.
    void bot
      .start({ drop_pending_updates: true })
      .catch((err: Error) => this.logger.error(`bot polling stopped: ${err.message}`));
    this.logger.log('Telegram bot polling started');
  }

  async stop(): Promise<void> {
    if (this.setupTimer) clearInterval(this.setupTimer);
    this.setupTimer = null;
    if (this.bot && this.started) await this.bot.stop().catch(() => undefined);
    this.started = false;
  }

  async onModuleDestroy(): Promise<void> {
    await this.stop();
  }

  /** Process one webhook update; returns false for duplicates. */
  async handleUpdate(update: Update): Promise<boolean> {
    const bot = this.getBot();
    if (!bot) return false;
    if (typeof update.update_id === 'number') {
      if (this.seenUpdates.has(update.update_id)) return false;
      this.seenUpdates.add(update.update_id);
      if (this.seenUpdates.size > MAX_SEEN_UPDATES) {
        const oldest = this.seenUpdates.values().next().value;
        if (oldest !== undefined) this.seenUpdates.delete(oldest);
      }
    }
    try {
      await this.ensureInitialized();
      await bot.handleUpdate(update);
    } catch (err) {
      // Un-mark so a Telegram retry of this update is not dropped as a
      // duplicate after a transient init/handler failure.
      if (typeof update.update_id === 'number') this.seenUpdates.delete(update.update_id);
      // Never leave the user in silence (bot.catch only covers polling;
      // webhook handleUpdate throws): send a generic retry message.
      const chatId = update.message?.chat.id ?? update.callback_query?.message?.chat.id;
      if (chatId) {
        await bot.api
          .sendMessage(
            chatId,
            'တစ်ခုခု မှားသွားပါတယ်။ /start ပြန်နှိပ်ပေးပါ။\nSomething went wrong. Please try /start again.',
          )
          .catch(() => undefined);
      }
      throw err;
    }
    return true;
  }
}
