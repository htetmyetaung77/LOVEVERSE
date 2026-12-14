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
  async configureWebhook(): Promise<void> {
    const bot = this.getBot();
    const urls = normalizeBotUrls(this.config.get<string>('WEBAPP_URL'));
    const secret = this.config.get<string>('TELEGRAM_WEBHOOK_SECRET');
    if (!bot || !urls?.baseUrl.startsWith('https://') || !secret) {
      this.logger.log('bot webhook auto-setup skipped (WEBAPP_URL/secret unset)');
      return;
    }
    await bot.api.setWebhook(urls.webhookUrl, { secret_token: secret });
    await bot.api.setChatMenuButton({
      menu_button: { type: 'web_app', text: 'LOVEVERSE', web_app: { url: urls.miniAppUrl } },
    });
    await bot.api.setMyCommands([
      { command: 'start', description: 'Start LOVEVERSE' },
      { command: 'browse', description: 'Browse profiles' },
      { command: 'matches', description: 'My matches' },
      { command: 'profile', description: 'My profile' },
      { command: 'settings', description: 'Language settings' },
      { command: 'help', description: 'Help' },
    ]);
    await bot.api.setMyName('LOVEVERSE 💘').catch(() => undefined);
    await bot.api
      .setMyDescription(
        '💘 LOVEVERSE — မြန်မာလို သုံးလို့ရတဲ့ Dating App\n\n' +
          'ဒီ Bot က ဘာတွေ လုပ်ပေးနိုင်လဲ?\n' +
          '🔍 Profile တွေကို ကြည့်ပြီး ❤️ Like / 👎 Pass လုပ်နိုင်တယ်\n' +
          '💞 နှစ်ယောက်လုံး Like လုပ်ရင် Match ဖြစ်ပြီး Chat ပြောနိုင်တယ်\n' +
          '⭐ Super Like နဲ့ အထူးသတိထားမိအောင် လုပ်နိုင်တယ်\n' +
          '🎁 Invite link နဲ့ သူငယ်ချင်းတွေကို ဖိတ်နိုင်တယ်\n' +
          '🛡️ Report / Block နဲ့ လုံခြုံအောင် ကာကွယ်နိုင်တယ်\n\n' +
          'Chat ထဲမှာပဲ တိုက်ရိုက်သုံးလို့ရသလို Mini App နဲ့လည်း သုံးလို့ရပါတယ်။\n' +
          'အသက် ၁၈ နှစ်အထက်သူများသာ သုံးခွင့်ရှိပါတယ်။\n\n' +
          '👉 စတင်ရန် /start ကို နှိပ်ပါ',
      )
      .catch(() => undefined);
    await bot.api
      .setMyShortDescription('💘 မြန်မာလို Dating App — Like လုပ်၊ Match ဖြစ်၊ Chat ပြော။ 18+ only')
      .catch(() => undefined);
    this.logger.log('bot webhook + menu button + commands configured');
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
    await this.ensureInitialized();
    await bot.handleUpdate(update);
    return true;
  }
}
