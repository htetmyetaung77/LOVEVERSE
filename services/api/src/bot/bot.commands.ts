import { Bot, Context, InlineKeyboard } from 'grammy';
import type { BotFullInfo } from 'grammy/types';
import { t } from '@loveverse/i18n';
import type { Locale } from '@loveverse/shared';
import { normalizeBotUrls } from './bot-urls';

export interface BotProfileSummary {
  displayName: string;
  role: string;
  memberSince: Date;
}

export interface BotDeps {
  /** Look up a linked LOVEVERSE account by Telegram user id. */
  findProfile(telegramId: bigint): Promise<BotProfileSummary | null>;
  /**
   * HTTPS service origin (WEBAPP_URL), optionally with a trailing /app;
   * the button always opens <origin>/app. Omitted when unset/invalid.
   */
  webAppUrl?: string;
  /** Record an invite click for a `/start ref_<CODE>` payload. */
  recordReferralClick?(code: string): Promise<void>;
}

const localeOf = (ctx: Context): Locale =>
  ctx.from?.language_code?.startsWith('my') ? 'my' : 'en';

function openAppKeyboard(webAppUrl?: string): InlineKeyboard | undefined {
  const urls = normalizeBotUrls(webAppUrl);
  if (!urls || !urls.baseUrl.startsWith('https://')) return undefined;
  return new InlineKeyboard().webApp('💘 LOVEVERSE', urls.miniAppUrl);
}

/**
 * Register /start, /help, /profile on a grammY bot.
 * Replies never include private data (no email, DOB, or tokens).
 * The bot only trusts ctx.from as delivered by Telegram itself
 * (webhook secret / polling), never client-supplied identity fields.
 */
export function registerCommands(bot: Bot, deps: BotDeps): void {
  bot.command('start', async (ctx) => {
    const locale = localeOf(ctx);
    // Deep link t.me/<bot>?start=ref_<CODE>: count the invite click.
    // Attribution itself happens at registration (referralCode), so a
    // failure here must never break the welcome reply.
    const payload = typeof ctx.match === 'string' ? ctx.match.trim() : '';
    if (/^ref_/i.test(payload) && deps.recordReferralClick) {
      await deps.recordReferralClick(payload).catch(() => undefined);
    }
    await ctx.reply(t(locale, 'bot.welcome'), {
      reply_markup: openAppKeyboard(deps.webAppUrl),
    });
  });

  bot.command('help', async (ctx) => {
    const locale = localeOf(ctx);
    await ctx.reply(t(locale, 'bot.help'), {
      reply_markup: openAppKeyboard(deps.webAppUrl),
    });
  });

  bot.command('profile', async (ctx) => {
    const locale = localeOf(ctx);
    if (!ctx.from) return;
    const profile = await deps.findProfile(BigInt(ctx.from.id)).catch(() => null);
    if (!profile) {
      await ctx.reply(t(locale, 'bot.profile.notLinked'), {
        reply_markup: openAppKeyboard(deps.webAppUrl),
      });
      return;
    }
    const since = profile.memberSince.toISOString().slice(0, 10);
    await ctx.reply(
      [
        `👤 ${profile.displayName}`,
        `${t(locale, 'bot.profile.role')}: ${profile.role}`,
        `${t(locale, 'bot.profile.memberSince')}: ${since}`,
      ].join('\n'),
      { reply_markup: openAppKeyboard(deps.webAppUrl) },
    );
  });

  bot.catch((err) => {
    // Never log update payloads or secrets; message only.
    console.error('bot handler error:', err.message);
  });
}

export interface CreateBotOptions {
  botInfo?: BotFullInfo;
}

/** Create the (single) grammY bot instance for the existing bot. */
export function createBot(token: string, deps: BotDeps, opts: CreateBotOptions = {}): Bot {
  const bot = new Bot(token, opts.botInfo ? { botInfo: opts.botInfo } : undefined);
  registerCommands(bot, deps);
  return bot;
}
