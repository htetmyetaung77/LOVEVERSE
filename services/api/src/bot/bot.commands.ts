import { Bot, Context, InlineKeyboard, InputFile, Keyboard } from 'grammy';
import type { BotFullInfo } from 'grammy/types';
import { t } from '@loveverse/i18n';
import type { Locale } from '@loveverse/shared';
import {
  DEFAULT_MAINTENANCE_MESSAGE_EN,
  DEFAULT_MAINTENANCE_MESSAGE_MY,
} from '../beta/beta-settings.service';
import { normalizeBotUrls } from './bot-urls';
import { BotFlowService, isAdultAge, parseAge, type BotStep } from './bot-flow.service';

export interface BotProfileSummary {
  displayName: string;
  role: string;
  memberSince: Date;
}

export interface BotDeps {
  findProfile(telegramId: bigint): Promise<BotProfileSummary | null>;
  webAppUrl?: string;
  recordReferralClick?(code: string): Promise<void>;
  /** Conversational dating flow; when absent, legacy replies only. */
  flow?: BotFlowService;
  /**
   * Maintenance gate override (legacy no-flow bots): return the
   * notice text to block this update, or null to let it through.
   */
  checkMaintenance?(telegramId: bigint, languageCode?: string): Promise<string | null>;
}

const localeOf = (ctx: Context): Locale =>
  ctx.from?.language_code?.startsWith('my') ? 'my' : 'en';

function appUrl(webAppUrl?: string): string | undefined {
  const urls = normalizeBotUrls(webAppUrl);
  return urls && urls.baseUrl.startsWith('https://') ? urls.miniAppUrl : undefined;
}

function openAppKeyboard(webAppUrl?: string): InlineKeyboard | undefined {
  const url = appUrl(webAppUrl);
  return url ? new InlineKeyboard().webApp('💘 LOVEVERSE', url) : undefined;
}

const fill = (text: string, name: string) => text.replace('{name}', name);

/**
 * Bilingual profile-completion reminder for /profile, or null when
 * the profile already has name + bio + city + gender + photo.
 * Inline (not i18n catalog) so both languages always show together.
 */
export function profileCompletionReminder(
  profile: {
    displayName: string;
    bio: string | null;
    city: string | null;
    gender: string;
    photoUrl?: string | null;
    photos?: string[];
  } | null,
): string | null {
  const complete =
    Boolean(profile?.displayName?.trim()) &&
    Boolean(profile?.bio?.trim()) &&
    Boolean(profile?.city?.trim()) &&
    profile?.gender !== 'UNDISCLOSED' &&
    Boolean(profile?.photoUrl || profile?.photos?.length);
  if (complete) return null;
  return '📝 Profile မပြည့်စုံသေးပါ — bio၊ မြို့နှင့် ဓာတ်ပုံ ဖြည့်ရင် match ပိုရနိုင်ပါတယ်။ / Your profile is incomplete — add a bio, city and photo to get more matches.';
}

/** Bilingual registration-closed message (beta gate REGISTRATION_CLOSED). */
export const REGISTRATION_CLOSED_MESSAGE =
  '🔒 မှတ်ပုံတင်ခြင်း ခဏပိတ်ထားပါတယ်။ နောက်မှ ပြန်ကြိုးစားပေးပါ။ / Registration is temporarily closed. Please try again later.';

export function registerCommands(bot: Bot, deps: BotDeps): void {
  const flow = deps.flow;

  // Maintenance mode (backend-enforced): when ON, non-admin users
  // get only the bilingual notice — no menu, commands, callbacks or
  // Mini App buttons. Admins (env id / ADMIN role) pass through.
  bot.use(async (ctx, next) => {
    if (!ctx.from) return next();
    const telegramId = BigInt(ctx.from.id);
    // Fail closed: if the maintenance check itself errors, show the
    // default notice instead of leaking normal features (env admins
    // are checked first inside maintenanceNotice and still pass).
    const fallback = `${DEFAULT_MAINTENANCE_MESSAGE_MY}\n\n${DEFAULT_MAINTENANCE_MESSAGE_EN}`;
    const notice = flow
      ? await flow.maintenanceNotice(telegramId, ctx.from.language_code).catch(() => fallback)
      : deps.checkMaintenance
        ? await deps.checkMaintenance(telegramId, ctx.from.language_code).catch(() => fallback)
        : null;
    if (!notice) return next();
    if (ctx.callbackQuery) {
      await ctx.answerCallbackQuery().catch(() => undefined);
    }
    await ctx.reply(notice, { reply_markup: { remove_keyboard: true } }).catch(() => undefined);
  });

  const mainKeyboard = (locale: Locale) =>
    new Keyboard()
      .text(t(locale, 'bot.menuBrowse'))
      .text(t(locale, 'bot.menuMatches'))
      .row()
      .text(t(locale, 'bot.menuProfile'))
      .text(t(locale, 'bot.menuSettings'))
      .row()
      .text(t(locale, 'bot.menuHelp'))
      .resized();

  const languageKeyboard = () =>
    new InlineKeyboard().text('🇲🇲 မြန်မာ', 'lv:lang:my').text('🇬🇧 English', 'lv:lang:en');

  const skipKeyboard = (locale: Locale) =>
    new InlineKeyboard().text(t(locale, 'bot.skip'), 'lv:skip');

  async function showMenu(ctx: Context, locale: Locale, text?: string) {
    await ctx.reply(text ?? t(locale, 'bot.profileDone'), {
      reply_markup: mainKeyboard(locale),
    });
  }

  async function askStep(ctx: Context, locale: Locale, step: BotStep) {
    switch (step) {
      case 'safety':
        await ctx.reply(t(locale, 'bot.safety'), {
          reply_markup: new InlineKeyboard().text(t(locale, 'bot.ok'), 'lv:ok'),
        });
        return;
      case 'age':
        await ctx.reply(t(locale, 'bot.askAge'));
        return;
      case 'gender':
        await ctx.reply(t(locale, 'bot.askGender'), {
          reply_markup: new InlineKeyboard()
            .text(t(locale, 'bot.genderFemale'), 'lv:gender:FEMALE')
            .text(t(locale, 'bot.genderMale'), 'lv:gender:MALE')
            .row()
            .text(t(locale, 'bot.genderOther'), 'lv:gender:OTHER'),
        });
        return;
      case 'lookingFor':
        await ctx.reply(t(locale, 'bot.askLookingFor'), {
          reply_markup: new InlineKeyboard()
            .text(t(locale, 'bot.genderFemale'), 'lv:looking:FEMALE')
            .text(t(locale, 'bot.genderMale'), 'lv:looking:MALE')
            .row()
            .text(t(locale, 'bot.genderOther'), 'lv:looking:OTHER')
            .text(t(locale, 'bot.lookingAny'), 'lv:looking:ANY'),
        });
        return;
      case 'name':
        await ctx.reply(t(locale, 'bot.askName'), { reply_markup: skipKeyboard(locale) });
        return;
      case 'city':
        await ctx.reply(t(locale, 'bot.askCity'), { reply_markup: skipKeyboard(locale) });
        return;
      case 'bio':
        await ctx.reply(t(locale, 'bot.askBio'), { reply_markup: skipKeyboard(locale) });
        return;
      case 'photo':
        await ctx.reply(t(locale, 'bot.askPhoto'), { reply_markup: skipKeyboard(locale) });
        return;
      default:
        await showMenu(ctx, locale);
    }
  }

  async function advance(ctx: Context, locale: Locale, step: BotStep) {
    if (!flow || !ctx.from) return;
    await flow.setSession(BigInt(ctx.from.id), { step });
    await askStep(ctx, locale, step);
  }

  async function finishOnboarding(ctx: Context, locale: Locale) {
    if (!flow || !ctx.from) return;
    await flow.setSession(BigInt(ctx.from.id), { step: 'done' });
    await showMenu(ctx, locale);
    const url = appUrl(deps.webAppUrl);
    if (url) {
      await ctx.reply('💘 LOVEVERSE', {
        reply_markup: new InlineKeyboard().webApp(t(locale, 'bot.menuApp'), url),
      });
    }
  }

  async function browse(ctx: Context, locale: Locale) {
    if (!flow || !ctx.from) return;
    const user = await flow.account(BigInt(ctx.from.id));
    if (!user || !flow.profileComplete(user)) {
      await ctx.reply(t(locale, 'bot.needProfile'));
      return;
    }
    await flow.setSession(BigInt(ctx.from.id), { step: 'browsing' });
    const card = await flow.nextCandidate(user.id);
    if (!card) {
      const link = await flow.inviteLink(user.id).catch(() => 'https://t.me/loveverse_app_bot');
      await ctx.reply(`${t(locale, 'bot.empty')}\n${link}`, {
        reply_markup: mainKeyboard(locale),
      });
      return;
    }
    const caption = [
      `💘 ${card.displayName ?? 'LOVEVERSE User'}, ${card.age}`,
      card.city ? `📍 ${card.city}` : null,
      card.bio ? `\n${card.bio}` : null,
    ]
      .filter(Boolean)
      .join('\n');
    const keyboard = new InlineKeyboard()
      .text(t(locale, 'bot.like'), `lv:swipe:LIKE:${card.id}`)
      .text(t(locale, 'bot.superLike'), `lv:swipe:SUPERLIKE:${card.id}`)
      .text(t(locale, 'bot.pass'), `lv:swipe:PASS:${card.id}`)
      .row()
      .text(t(locale, 'bot.report'), `lv:report:${card.id}`)
      .text(t(locale, 'bot.block'), `lv:block:${card.id}`)
      .text(t(locale, 'bot.stop'), 'lv:stop');
    if (card.photo) {
      const photo = card.photo.startsWith('tg:') ? card.photo.slice(3) : card.photo;
      await ctx.replyWithPhoto(photo, { caption, reply_markup: keyboard }).catch(async () => {
        await ctx.reply(caption, { reply_markup: keyboard });
      });
    } else {
      await ctx.reply(caption, { reply_markup: keyboard });
    }
  }

  async function showMatches(ctx: Context, locale: Locale) {
    if (!flow || !ctx.from) return;
    const user = await flow.account(BigInt(ctx.from.id));
    if (!user) {
      await ctx.reply(t(locale, 'bot.needProfile'));
      return;
    }
    const matches = await flow.matches(user.id);
    if (!matches.length) {
      await ctx.reply(t(locale, 'bot.matchesEmpty'), {
        reply_markup: openAppKeyboard(deps.webAppUrl),
      });
      return;
    }
    await ctx.reply(t(locale, 'bot.matchesTitle'));
    // One photo card per match (cap 10 to avoid flooding the chat);
    // matches without a sendable photo fall back to a text line.
    for (const m of matches.slice(0, 10)) {
      const caption = [
        `💘 ${m.name}, ${m.age}`,
        m.city ? `📍 ${m.city}` : null,
        m.bio ? `\n${m.bio}` : null,
      ]
        .filter(Boolean)
        .join('\n');
      if (m.photo) {
        const photo =
          typeof m.photo === 'string'
            ? m.photo.startsWith('tg:')
              ? m.photo.slice(3)
              : m.photo
            : new InputFile(Buffer.from(m.photo), 'profile.jpg');
        await ctx.replyWithPhoto(photo, { caption }).catch(async () => {
          await ctx.reply(caption);
        });
      } else {
        await ctx.reply(caption);
      }
    }
    if (matches.length > 10) {
      await ctx.reply(
        matches
          .slice(10)
          .map((m) => `💘 ${m.name}, ${m.age}${m.city ? ` — ${m.city}` : ''}`)
          .join('\n'),
      );
    }
    await ctx.reply('💬', { reply_markup: openAppKeyboard(deps.webAppUrl) });
  }

  async function showProfile(ctx: Context, locale: Locale) {
    if (!ctx.from) return;
    if (flow) {
      const user = await flow.account(BigInt(ctx.from.id));
      if (!user) {
        await ctx.reply(t(locale, 'bot.profile.notLinked'), {
          reply_markup: openAppKeyboard(deps.webAppUrl),
        });
        return;
      }
      const s = flow.summary(user);
      await ctx.reply(
        [
          `👤 ${s.displayName}, ${s.age}`,
          s.city ? `📍 ${s.city}` : null,
          s.bio ?? null,
          `${t(locale, 'bot.profile.role')}: ${s.role}`,
          `${t(locale, 'bot.profile.memberSince')}: ${s.memberSince.toISOString().slice(0, 10)}`,
          profileCompletionReminder(user.profile),
        ]
          .filter(Boolean)
          .join('\n'),
        {
          reply_markup: new InlineKeyboard()
            .text(t(locale, 'bot.editProfile'), 'lv:edit')
            .row()
            .webApp(
              t(locale, 'bot.menuApp'),
              appUrl(deps.webAppUrl) ?? 'https://t.me/loveverse_app_bot',
            ),
        },
      );
      return;
    }
    const profile = await deps.findProfile(BigInt(ctx.from.id)).catch(() => null);
    if (!profile) {
      await ctx.reply(t(locale, 'bot.profile.notLinked'), {
        reply_markup: openAppKeyboard(deps.webAppUrl),
      });
      return;
    }
    await ctx.reply(
      [
        `👤 ${profile.displayName}`,
        `${t(locale, 'bot.profile.role')}: ${profile.role}`,
        `${t(locale, 'bot.profile.memberSince')}: ${profile.memberSince.toISOString().slice(0, 10)}`,
      ].join('\n'),
      { reply_markup: openAppKeyboard(deps.webAppUrl) },
    );
  }

  bot.command('start', async (ctx) => {
    const payload = typeof ctx.match === 'string' ? ctx.match.trim() : '';
    if (/^ref_/i.test(payload) && deps.recordReferralClick) {
      await deps.recordReferralClick(payload).catch(() => undefined);
    }
    if (!flow || !ctx.from) {
      await ctx.reply(t(localeOf(ctx), 'bot.welcome'), {
        reply_markup: openAppKeyboard(deps.webAppUrl),
      });
      return;
    }
    const session = await flow.session(BigInt(ctx.from.id));
    if (/^ref_/i.test(payload)) {
      await flow.setSession(BigInt(ctx.from.id), { referralCode: payload });
    }
    const locale = flow.localeOf(session);
    const user = await flow.account(BigInt(ctx.from.id));
    if (user && flow.profileComplete(user)) {
      await flow.setSession(BigInt(ctx.from.id), { step: 'done', userId: user.id });
      await showMenu(ctx, locale, t(locale, 'bot.welcome'));
      return;
    }
    await flow.setSession(BigInt(ctx.from.id), { step: 'language' });
    await ctx.reply(t(locale, 'bot.chooseLanguage'), { reply_markup: languageKeyboard() });
  });

  bot.command('help', async (ctx) => {
    const locale =
      flow && ctx.from ? flow.localeOf(await flow.session(BigInt(ctx.from.id))) : localeOf(ctx);
    await ctx.reply(t(locale, 'bot.help'), {
      reply_markup: flow ? mainKeyboard(locale) : openAppKeyboard(deps.webAppUrl),
    });
  });

  bot.command('profile', async (ctx) => {
    const locale =
      flow && ctx.from ? flow.localeOf(await flow.session(BigInt(ctx.from.id))) : localeOf(ctx);
    await showProfile(ctx, locale);
  });

  if (flow) {
    bot.command('browse', async (ctx) => {
      if (!ctx.from) return;
      await browse(ctx, flow.localeOf(await flow.session(BigInt(ctx.from.id))));
    });
    bot.command('matches', async (ctx) => {
      if (!ctx.from) return;
      await showMatches(ctx, flow.localeOf(await flow.session(BigInt(ctx.from.id))));
    });
    bot.command('settings', async (ctx) => {
      if (!ctx.from) return;
      const locale = flow.localeOf(await flow.session(BigInt(ctx.from.id)));
      await ctx.reply(t(locale, 'bot.settingsTitle'), { reply_markup: languageKeyboard() });
    });

    bot.on('callback_query:data', async (ctx) => {
      if (!ctx.from) return;
      const data = ctx.callbackQuery.data;
      if (!data.startsWith('lv:')) return;
      await ctx.answerCallbackQuery().catch(() => undefined);
      const telegramId = BigInt(ctx.from.id);
      const session = await flow.session(telegramId);
      let locale = flow.localeOf(session);
      const [, action, arg, arg2] = data.split(':');
      try {
        if (action === 'lang' && (arg === 'my' || arg === 'en')) {
          locale = arg;
          const user = await flow.account(telegramId);
          await flow.setSession(telegramId, { locale });
          if (user && flow.profileComplete(user) && session.step !== 'language') {
            await showMenu(ctx, locale);
          } else if (user && flow.profileComplete(user)) {
            await flow.setSession(telegramId, { step: 'done' });
            await showMenu(ctx, locale, t(locale, 'bot.welcome'));
          } else {
            await advance(ctx, locale, 'safety');
          }
          return;
        }
        if (action === 'ok') {
          const user = await flow.account(telegramId);
          await advance(ctx, locale, user ? 'gender' : 'age');
          return;
        }
        if (action === 'gender' && arg) {
          const user = await flow.account(telegramId);
          if (user) await flow.saveProfile(user.id, { gender: arg });
          await advance(ctx, locale, 'lookingFor');
          return;
        }
        if (action === 'looking') {
          const user = await flow.account(telegramId);
          if (user && arg && arg !== 'ANY') await flow.saveProfile(user.id, { lookingFor: arg });
          await advance(ctx, locale, 'name');
          return;
        }
        if (action === 'skip') {
          const next: Partial<Record<BotStep, BotStep>> = {
            name: 'city',
            city: 'bio',
            bio: 'photo',
          };
          if (session.step === 'photo') await finishOnboarding(ctx, locale);
          else await advance(ctx, locale, next[session.step as BotStep] ?? 'done');
          return;
        }
        if (action === 'edit') {
          await advance(ctx, locale, 'gender');
          return;
        }
        if (action === 'stop') {
          await flow.setSession(telegramId, { step: 'done' });
          await showMenu(ctx, locale);
          return;
        }
        const user = await flow.account(telegramId);
        if (!user) {
          await ctx.reply(t(locale, 'bot.needProfile'));
          return;
        }
        if (action === 'swipe' && arg && arg2) {
          const result = await flow.swipe(user.id, arg2, arg as 'LIKE' | 'PASS' | 'SUPERLIKE');
          if (result.matched) {
            await ctx.reply(fill(t(locale, 'bot.match'), result.targetName), {
              reply_markup: openAppKeyboard(deps.webAppUrl),
            });
            const targetNotice =
              result.targetTelegramId && flow
                ? await flow.maintenanceNotice(BigInt(result.targetTelegramId)).catch(() => null)
                : null;
            if (result.targetTelegramId && !targetNotice) {
              await ctx.api
                .sendMessage(
                  result.targetTelegramId,
                  fill(t(result.targetLocale, 'bot.matchNotify'), result.myName),
                  { reply_markup: openAppKeyboard(deps.webAppUrl) },
                )
                .catch(() => undefined);
            }
          }
          await browse(ctx, locale);
          return;
        }
        if (action === 'report' && arg) {
          await flow.report(user.id, arg);
          await ctx.reply(t(locale, 'bot.reported'));
          await browse(ctx, locale);
          return;
        }
        if (action === 'block' && arg) {
          await flow.block(user.id, arg);
          await ctx.reply(t(locale, 'bot.blocked'));
          await browse(ctx, locale);
          return;
        }
      } catch {
        await ctx.reply(t(locale, 'bot.error')).catch(() => undefined);
      }
    });

    bot.on('message:photo', async (ctx) => {
      if (!ctx.from) return;
      const telegramId = BigInt(ctx.from.id);
      const session = await flow.session(telegramId);
      if (session.step !== 'photo') return;
      const locale = flow.localeOf(session);
      const user = await flow.account(telegramId);
      const largest = ctx.message.photo[ctx.message.photo.length - 1];
      if (user && largest) await flow.savePhoto(user.id, largest.file_id);
      await finishOnboarding(ctx, locale);
    });

    bot.on('message:text', async (ctx) => {
      if (!ctx.from || ctx.message.text.startsWith('/')) return;
      const telegramId = BigInt(ctx.from.id);
      const session = await flow.session(telegramId);
      const locale = flow.localeOf(session);
      const text = ctx.message.text.trim();
      // Main-menu reply-keyboard buttons (either language).
      const menu: Record<string, () => Promise<void>> = {
        [t('my', 'bot.menuBrowse')]: () => browse(ctx, locale),
        [t('en', 'bot.menuBrowse')]: () => browse(ctx, locale),
        [t('my', 'bot.menuMatches')]: () => showMatches(ctx, locale),
        [t('en', 'bot.menuMatches')]: () => showMatches(ctx, locale),
        [t('my', 'bot.menuProfile')]: () => showProfile(ctx, locale),
        [t('en', 'bot.menuProfile')]: () => showProfile(ctx, locale),
        [t('my', 'bot.menuSettings')]: async () => {
          await ctx.reply(t(locale, 'bot.settingsTitle'), { reply_markup: languageKeyboard() });
        },
        [t('en', 'bot.menuSettings')]: async () => {
          await ctx.reply(t(locale, 'bot.settingsTitle'), { reply_markup: languageKeyboard() });
        },
        [t('my', 'bot.menuHelp')]: async () => {
          await ctx.reply(t(locale, 'bot.help'), { reply_markup: mainKeyboard(locale) });
        },
        [t('en', 'bot.menuHelp')]: async () => {
          await ctx.reply(t(locale, 'bot.help'), { reply_markup: mainKeyboard(locale) });
        },
      };
      if (menu[text]) {
        await menu[text]();
        return;
      }
      try {
        switch (session.step as BotStep) {
          case 'age': {
            const age = parseAge(text);
            if (age === null) {
              await ctx.reply(t(locale, 'bot.ageInvalid'));
              return;
            }
            if (!isAdultAge(age)) {
              await ctx.reply(t(locale, 'bot.ageUnder'));
              return;
            }
            try {
              await flow.ensureAccount(
                { id: ctx.from.id, firstName: ctx.from.first_name, username: ctx.from.username },
                age,
                locale,
                session.referralCode,
              );
            } catch (err) {
              const code = flow.betaErrorCode(err);
              await ctx.reply(
                code === 'REGISTRATION_CLOSED'
                  ? REGISTRATION_CLOSED_MESSAGE
                  : t(
                      locale,
                      code === 'INVITE_ONLY' || code === 'INVALID_REFERRAL_CODE'
                        ? 'bot.inviteOnly'
                        : code === 'BETA_FULL'
                          ? 'bot.betaFull'
                          : 'bot.error',
                    ),
              );
              return;
            }
            await advance(ctx, locale, 'gender');
            return;
          }
          case 'name': {
            const user = await flow.account(telegramId);
            if (user && text) await flow.saveProfile(user.id, { displayName: text.slice(0, 60) });
            await advance(ctx, locale, 'city');
            return;
          }
          case 'city': {
            const user = await flow.account(telegramId);
            if (user && text) await flow.saveProfile(user.id, { city: text.slice(0, 80) });
            await advance(ctx, locale, 'bio');
            return;
          }
          case 'bio': {
            const user = await flow.account(telegramId);
            if (user && text) await flow.saveProfile(user.id, { bio: text.slice(0, 500) });
            await advance(ctx, locale, 'photo');
            return;
          }
          default:
            return;
        }
      } catch {
        await ctx.reply(t(locale, 'bot.error')).catch(() => undefined);
      }
    });
  }

  bot.catch(async (err) => {
    console.error('bot handler error:', err.message);
    // Never leave the user in silence (e.g. DB hiccup during /start):
    // reply with a generic retry message; ignore if that also fails.
    const ctx = err.ctx;
    if (ctx?.from && !ctx.from.is_bot) {
      await ctx.reply(t(localeOf(ctx), 'bot.error')).catch(() => undefined);
    }
  });
}

export interface CreateBotOptions {
  botInfo?: BotFullInfo;
}

export function createBot(token: string, deps: BotDeps, opts: CreateBotOptions = {}): Bot {
  const bot = new Bot(token, opts.botInfo ? { botInfo: opts.botInfo } : undefined);
  registerCommands(bot, deps);
  return bot;
}
