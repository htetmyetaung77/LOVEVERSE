import { HttpException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Gender, Prisma, SwipeAction } from '@prisma/client';
import type { Locale } from '@loveverse/shared';
import { BetaSettingsService } from '../beta/beta-settings.service';
import { DatingService, publicProfile } from '../dating/dating.service';
import { GrowthService } from '../growth/growth.service';
import { attributeReferral } from '../growth/referral-code';
import { PrismaService } from '../prisma/prisma.service';

export type BotStep =
  | 'language'
  | 'safety'
  | 'age'
  | 'gender'
  | 'lookingFor'
  | 'name'
  | 'city'
  | 'bio'
  | 'photo'
  | 'done'
  | 'browsing';

export interface BotFrom {
  id: number;
  firstName?: string;
  username?: string;
}

/** Parse a chat age answer. Returns null when not a plausible age. */
export function parseAge(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d{1,3}$/.test(trimmed)) return null;
  const age = Number(trimmed);
  return age >= 1 && age <= 99 ? age : null;
}

export const isAdultAge = (age: number): boolean => age >= 18;

/** Approximate DOB for an age given in chat (same month/day, age years ago). */
export function dobFromAge(age: number, now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear() - age, now.getUTCMonth(), now.getUTCDate()));
}

const asRecord = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/**
 * Conversational dating flow state + account/profile persistence.
 * Reuses DatingService (discover/swipe/match/report/block), the beta
 * gate and referral attribution, so bot users are the same accounts
 * as Mini App users. State lives in bot_sessions (survives restarts).
 */
@Injectable()
export class BotFlowService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly dating: DatingService,
    private readonly beta: BetaSettingsService,
    private readonly growth: GrowthService,
    private readonly config: ConfigService,
  ) {}

  private isAdminTelegramId(id: number): boolean {
    const raw =
      this.config.get<string>('ADMIN_TELEGRAM_IDS') ?? process.env.ADMIN_TELEGRAM_IDS ?? '';
    return raw
      .split(',')
      .map((s) => s.trim())
      .includes(String(id));
  }

  async session(telegramId: bigint) {
    return this.prisma.botSession.upsert({
      where: { telegramId },
      update: {},
      create: { telegramId },
    });
  }

  async setSession(
    telegramId: bigint,
    patch: {
      step?: BotStep;
      locale?: Locale;
      data?: Record<string, unknown>;
      referralCode?: string | null;
      userId?: string;
    },
  ) {
    const current = await this.session(telegramId);
    return this.prisma.botSession.update({
      where: { telegramId },
      data: {
        ...(patch.step ? { step: patch.step } : {}),
        ...(patch.locale ? { locale: patch.locale } : {}),
        ...(patch.data
          ? { data: { ...asRecord(current.data), ...patch.data } as Prisma.InputJsonValue }
          : {}),
        ...(patch.referralCode !== undefined ? { referralCode: patch.referralCode } : {}),
        ...(patch.userId ? { userId: patch.userId } : {}),
      },
    });
  }

  localeOf(session: { locale: string }): Locale {
    return session.locale === 'my' ? 'my' : 'en';
  }

  /**
   * Maintenance gate for bot updates. Returns the notice text to
   * reply when maintenance is ON and this Telegram user is not an
   * admin (env id or linked ADMIN/SUPER_ADMIN account); null when
   * the update may proceed. Language: saved bot-session locale,
   * else Telegram language_code, else both languages together.
   */
  async maintenanceNotice(telegramId: bigint, languageCode?: string): Promise<string | null> {
    if (this.beta.isAdminTelegramId(telegramId)) return null;
    const status = await this.beta.maintenanceStatus();
    if (!status.maintenanceMode) return null;
    if (await this.beta.isMaintenanceBypassTelegram(telegramId)) return null;
    const existing = await this.prisma.botSession.findUnique({ where: { telegramId } });
    if (existing) {
      return this.localeOf(existing) === 'my' ? status.messageMy : status.messageEn;
    }
    if (languageCode?.startsWith('my')) return status.messageMy;
    if (languageCode?.startsWith('en')) return status.messageEn;
    return `${status.messageMy}\n\n${status.messageEn}`;
  }

  /** Linked LOVEVERSE account for a Telegram user, or null. */
  async account(telegramId: bigint) {
    const link = await this.prisma.telegramAccount.findUnique({
      where: { telegramId },
      include: { user: { include: { profile: true, preferences: true } } },
    });
    if (!link || link.user.deletedAt || link.user.isBanned) return null;
    return link.user;
  }

  profileComplete(user: { profile: { displayName: string; gender: Gender } | null }): boolean {
    return Boolean(user.profile?.displayName?.trim()) && user.profile?.gender !== 'UNDISCLOSED';
  }

  /**
   * Create the LOVEVERSE account after the 18+ age answer (beta gate +
   * referral attribution + admin promotion, same rules as Mini App
   * Telegram login). Existing accounts are returned unchanged.
   */
  async ensureAccount(from: BotFrom, age: number, locale: Locale, referralCode?: string | null) {
    const existing = await this.account(BigInt(from.id));
    if (existing) return existing;
    const user = await this.prisma.$transaction(async (tx) => {
      await this.beta.lockRegistration(tx);
      await this.beta.assertRegistrationAllowed(tx, referralCode ?? undefined, {
        exempt: this.isAdminTelegramId(from.id),
      });
      const created = await tx.user.create({
        data: {
          dateOfBirth: dobFromAge(age),
          lastActiveAt: new Date(),
          ...(this.isAdminTelegramId(from.id) ? { role: 'ADMIN' as const } : {}),
          authProviders: { create: { provider: 'TELEGRAM', providerUserId: String(from.id) } },
          telegram: { create: { telegramId: BigInt(from.id), username: from.username } },
          preferences: { create: { locale } },
          privacy: { create: {} },
          profile: { create: { displayName: from.firstName?.trim() || 'LOVEVERSE User' } },
        },
        include: { profile: true, preferences: true },
      });
      await attributeReferral(tx, created.id, referralCode ?? undefined, 'bot_register');
      return created;
    });
    await this.setSession(BigInt(from.id), { userId: user.id });
    return user;
  }

  /** Beta gate error code from a thrown HttpException, if any. */
  betaErrorCode(err: unknown): string | null {
    if (err instanceof HttpException) {
      const body = err.getResponse() as { code?: string };
      if (body?.code) return body.code;
    }
    return null;
  }

  async saveProfile(userId: string, patch: Record<string, unknown>) {
    await this.dating.updateMyProfile(userId, patch as never);
  }

  async savePhoto(userId: string, fileId: string) {
    const profile = await this.prisma.profile.findUnique({ where: { userId } });
    const photos = [
      `tg:${fileId}`,
      ...(profile?.photos ?? []).filter((p) => p !== `tg:${fileId}`),
    ].slice(0, 6);
    await this.prisma.profile.upsert({
      where: { userId },
      update: { photos },
      create: { userId, displayName: '', photos },
    });
  }

  /**
   * Best Telegram-sendable photo for a profile: tg: file_id, then an
   * https URL, then uploaded-photo bytes (auth-served paths cannot be
   * fetched by Telegram, so the bytes are sent as a file upload).
   */
  async telegramPhoto(userId: string): Promise<string | Uint8Array | null> {
    const raw = await this.prisma.profile.findUnique({ where: { userId } });
    const entries = [raw?.photoUrl, ...(raw?.photos ?? [])].filter((p): p is string => Boolean(p));
    const direct =
      entries.find((p) => p.startsWith('tg:')) ?? entries.find((p) => /^https?:\/\//.test(p));
    if (direct) return direct;
    const uploaded = entries.find((p) => p.startsWith('/profile/photos/'));
    if (uploaded) {
      const key = uploaded.slice('/profile/photos/'.length);
      const row = await this.prisma.profilePhoto
        .findUnique({ where: { storageKey: key }, select: { data: true } })
        .catch(() => null);
      if (row?.data?.length) return new Uint8Array(row.data);
    }
    return null;
  }

  /** Next discover candidate with raw photo (http URL or tg: file_id). */
  async nextCandidate(userId: string) {
    const { profiles } = await this.dating.discover(userId, '1');
    const card = profiles[0];
    if (!card) return null;
    const photo = await this.telegramPhoto(card.id);
    return { ...card, photo: typeof photo === 'string' ? photo : null };
  }

  async swipe(userId: string, targetId: string, action: SwipeAction) {
    const result = await this.dating.swipe(userId, { targetId, action });
    if (!result.matched) return { matched: false as const };
    const [me, target] = await Promise.all([
      this.prisma.user.findUnique({ where: { id: userId }, include: { profile: true } }),
      this.prisma.user.findUnique({
        where: { id: targetId },
        include: { profile: true, telegram: true, preferences: true },
      }),
    ]);
    return {
      matched: true as const,
      myName: me?.profile?.displayName ?? 'LOVEVERSE User',
      targetName: target?.profile?.displayName ?? 'LOVEVERSE User',
      targetTelegramId: target?.telegram ? Number(target.telegram.telegramId) : null,
      targetLocale: (target?.preferences?.locale === 'en' ? 'en' : 'my') as Locale,
    };
  }

  async report(userId: string, targetId: string) {
    await this.dating.report(userId, { userId: targetId, reason: 'Reported via bot' });
  }

  async block(userId: string, targetId: string) {
    await this.dating.block(userId, targetId);
  }

  async matches(userId: string) {
    const { matches } = await this.dating.listMatches(userId);
    return Promise.all(
      matches.map(async (m) => ({
        name: m.user.displayName ?? 'LOVEVERSE User',
        age: m.user.age,
        city: m.user.city,
        bio: m.user.bio,
        photo: await this.telegramPhoto(m.user.id),
      })),
    );
  }

  async inviteLink(userId: string): Promise<string> {
    const invite = await this.growth.invite(userId);
    // Bot deep link (chat flow) instead of Mini App startapp link.
    return invite.link.replace('?startapp=', '?start=');
  }

  summary(user: {
    profile: {
      displayName: string;
      bio: string | null;
      city: string | null;
      gender: Gender;
    } | null;
    dateOfBirth: Date;
    role: string;
    createdAt: Date;
  }) {
    const pub = publicProfile(user as never);
    return {
      displayName: pub.displayName ?? 'LOVEVERSE User',
      age: pub.age,
      city: pub.city,
      bio: pub.bio,
      role: user.role,
      memberSince: user.createdAt,
    };
  }
}
