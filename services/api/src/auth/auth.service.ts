import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcryptjs';
import { randomBytes } from 'crypto';
import { isAdult } from '@loveverse/shared';
import { BetaSettingsService } from '../beta/beta-settings.service';
import { attributeReferral } from '../growth/referral-code';
import { PrismaService } from '../prisma/prisma.service';
import { GoogleAuthService } from './google.service';
import { MailerService } from './mailer.service';
import { TelegramAuthService } from './telegram.service';
import { IssuedTokens, TokenService, hashToken } from './token.service';

const BCRYPT_ROUNDS = 12;

/**
 * Small disposable/throwaway email domain blocklist for registration
 * abuse control. Deliberately short (well-known throwaway providers
 * only) to avoid false positives; subdomains match too. Auth
 * endpoints are additionally rate-limited in AuthController
 * (register/login/google/telegram 10/min, resend/forgot 5/min,
 * plus the global 120/min throttler).
 */
export const DISPOSABLE_EMAIL_DOMAINS = new Set([
  '10minutemail.com',
  'anonbox.net',
  'dispostable.com',
  'emailondeck.com',
  'fakeinbox.com',
  'getnada.com',
  'grr.la',
  'guerrillamail.com',
  'guerrillamailblock.com',
  'maildrop.cc',
  'mailinator.com',
  'mintemail.com',
  'mohmal.com',
  'pokemail.net',
  'sharklasers.com',
  'spam4.me',
  'temp-mail.org',
  'tempinbox.com',
  'tempmail.com',
  'throwawaymail.com',
  'trashmail.com',
  'yopmail.com',
]);

export function isDisposableEmail(email: string): boolean {
  const domain = email.trim().toLowerCase().split('@').pop() ?? '';
  if (DISPOSABLE_EMAIL_DOMAINS.has(domain)) return true;
  return [...DISPOSABLE_EMAIL_DOMAINS].some((d) => domain.endsWith(`.${d}`));
}
const GENERIC_LOGIN_ERROR = 'Invalid email or password';
// Precomputed-shape dummy so unknown-email logins do comparable bcrypt work.
const DUMMY_HASH = '$2a$12$abcdefghijklmnopqrstuuVzvJbQ5qQ5qQ5qQ5qQ5qQ5qQ5qQ5qQ5q';

interface Meta {
  userAgent?: string;
  ip?: string;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: TokenService,
    private readonly mailer: MailerService,
    private readonly google: GoogleAuthService,
    private readonly telegram: TelegramAuthService,
    private readonly config: ConfigService,
    private readonly beta: BetaSettingsService,
  ) {}

  /** ADMIN_TELEGRAM_IDS: comma-separated Telegram numeric ids promoted to ADMIN on login. */
  private isAdminTelegramId(telegramId: number): boolean {
    const raw =
      this.config.get<string>('ADMIN_TELEGRAM_IDS') ?? process.env.ADMIN_TELEGRAM_IDS ?? '';
    return raw
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean)
      .includes(String(telegramId));
  }

  private assertAdult(dateOfBirth?: string): Date {
    if (!dateOfBirth) throw new BadRequestException('dateOfBirth is required (18+ only)');
    const dob = new Date(dateOfBirth);
    if (Number.isNaN(dob.getTime()) || !isAdult(dob)) {
      throw new BadRequestException('You must be 18 or older to use LOVEVERSE');
    }
    return dob;
  }

  private async createVerificationToken(userId: string, purpose: string, ttlMs: number) {
    const raw = randomBytes(32).toString('base64url');
    await this.prisma.verificationToken.create({
      data: { userId, purpose, tokenHash: hashToken(raw), expiresAt: new Date(Date.now() + ttlMs) },
    });
    return raw;
  }

  private async consumeVerificationToken(raw: string, purpose: string) {
    const record = await this.prisma.verificationToken.findUnique({
      where: { tokenHash: hashToken(raw) },
    });
    if (!record || record.purpose !== purpose || record.usedAt || record.expiresAt < new Date()) {
      throw new BadRequestException('Invalid or expired token');
    }
    await this.prisma.verificationToken.update({
      where: { id: record.id },
      data: { usedAt: new Date() },
    });
    return record.userId;
  }

  async register(
    emailRaw: string,
    password: string,
    dateOfBirth: string,
    displayName?: string,
    meta?: Meta,
    referralCode?: string,
  ) {
    await this.beta.assertNotMaintenance(null);
    const email = emailRaw.trim().toLowerCase();
    if (isDisposableEmail(email)) {
      throw new HttpException(
        {
          code: 'DISPOSABLE_EMAIL',
          message: 'Please register with a permanent email address.',
        },
        HttpStatus.BAD_REQUEST,
      );
    }
    const dob = this.assertAdult(dateOfBirth);
    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing) throw new ConflictException('Unable to register with this email');
    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    // Beta gate + insert in one transaction (advisory lock) so the
    // maxUsers cap cannot be raced by concurrent registrations.
    const user = await this.prisma.$transaction(async (tx) => {
      await this.beta.lockRegistration(tx);
      await this.beta.assertRegistrationAllowed(tx, referralCode);
      const created = await tx.user.create({
        data: {
          email,
          passwordHash,
          dateOfBirth: dob,
          lastActiveAt: new Date(),
          authProviders: { create: { provider: 'EMAIL', providerUserId: email } },
          preferences: { create: {} },
          privacy: { create: {} },
          ...(displayName ? { profile: { create: { displayName } } } : {}),
        },
      });
      await attributeReferral(tx, created.id, referralCode, 'email_register');
      return created;
    });
    const raw = await this.createVerificationToken(user.id, 'email_verify', 24 * 3600 * 1000);
    await this.mailer.sendVerificationEmail(email, raw);
    return { user: publicUser(user), tokens: await this.tokens.issue(user, meta) };
  }

  async login(emailRaw: string, password: string, meta?: Meta) {
    const email = emailRaw.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({ where: { email } });
    const ok = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !user.passwordHash || !ok || user.deletedAt || user.isBanned) {
      throw new UnauthorizedException(GENERIC_LOGIN_ERROR);
    }
    // Maintenance: only admins may sign in (503 MAINTENANCE otherwise).
    await this.beta.assertNotMaintenance(user.role);
    await this.prisma.user.update({ where: { id: user.id }, data: { lastActiveAt: new Date() } });
    return { user: publicUser(user), tokens: await this.tokens.issue(user, meta) };
  }

  async verifyEmail(rawToken: string) {
    const userId = await this.consumeVerificationToken(rawToken, 'email_verify');
    const user = await this.prisma.user.update({
      where: { id: userId },
      data: { emailVerified: new Date() },
    });
    return { user: publicUser(user) };
  }

  /** Anti-enumeration: identical response whether or not the email exists. */
  async resendVerification(emailRaw: string) {
    const email = emailRaw.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (user && !user.emailVerified && !user.deletedAt) {
      const raw = await this.createVerificationToken(user.id, 'email_verify', 24 * 3600 * 1000);
      await this.mailer.sendVerificationEmail(email, raw);
    }
    return { message: 'If the account exists, a verification email has been sent.' };
  }

  /** Anti-enumeration: identical response whether or not the email exists. */
  async forgotPassword(emailRaw: string) {
    const email = emailRaw.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (user && user.passwordHash && !user.deletedAt) {
      const raw = await this.createVerificationToken(user.id, 'password_reset', 3600 * 1000);
      await this.mailer.sendPasswordResetEmail(email, raw);
    }
    return { message: 'If the account exists, a password reset email has been sent.' };
  }

  async resetPassword(rawToken: string, newPassword: string) {
    const userId = await this.consumeVerificationToken(rawToken, 'password_reset');
    await this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash: await bcrypt.hash(newPassword, BCRYPT_ROUNDS) },
    });
    await this.tokens.revokeAll(userId);
    return { message: 'Password updated. Please sign in again.' };
  }

  async googleLogin(
    idToken: string,
    dateOfBirth?: string,
    displayName?: string,
    meta?: Meta,
    referralCode?: string,
  ) {
    const profile = await this.google.verify(idToken);
    const linked = await this.prisma.authProvider.findUnique({
      where: { provider_providerUserId: { provider: 'GOOGLE', providerUserId: profile.sub } },
      include: { user: true },
    });
    if (linked) return this.finishExternalLogin(linked.user, meta);
    // Link to an existing account only when Google asserts a verified email.
    if (profile.email && profile.emailVerified) {
      const byEmail = await this.prisma.user.findUnique({ where: { email: profile.email } });
      if (byEmail) {
        await this.beta.assertNotMaintenance(byEmail.role);
        await this.prisma.authProvider.create({
          data: { userId: byEmail.id, provider: 'GOOGLE', providerUserId: profile.sub },
        });
        return this.finishExternalLogin(byEmail, meta);
      }
    }
    await this.beta.assertNotMaintenance(null);
    const dob = this.assertAdult(dateOfBirth);
    const user = await this.prisma.$transaction(async (tx) => {
      await this.beta.lockRegistration(tx);
      await this.beta.assertRegistrationAllowed(tx, referralCode);
      const created = await tx.user.create({
        data: {
          email: profile.emailVerified ? profile.email : undefined,
          emailVerified: profile.emailVerified ? new Date() : undefined,
          dateOfBirth: dob,
          lastActiveAt: new Date(),
          authProviders: { create: { provider: 'GOOGLE', providerUserId: profile.sub } },
          preferences: { create: {} },
          privacy: { create: {} },
          profile: { create: { displayName: displayName ?? profile.name ?? 'LOVEVERSE User' } },
        },
      });
      await attributeReferral(tx, created.id, referralCode, 'google_register');
      return created;
    });
    return { user: publicUser(user), tokens: await this.tokens.issue(user, meta) };
  }

  async telegramLogin(initData: string, dateOfBirth?: string, meta?: Meta, referralCode?: string) {
    const profile = this.telegram.verifyInitData(initData);
    const providerUserId = String(profile.id);
    const linked = await this.prisma.authProvider.findUnique({
      where: { provider_providerUserId: { provider: 'TELEGRAM', providerUserId } },
      include: { user: true },
    });
    if (linked) {
      let user = linked.user;
      if (
        this.isAdminTelegramId(profile.id) &&
        user.role !== 'ADMIN' &&
        user.role !== 'SUPER_ADMIN' &&
        !user.deletedAt &&
        !user.isBanned
      ) {
        user = await this.prisma.user.update({
          where: { id: user.id },
          data: { role: 'ADMIN' },
        });
      }
      return this.finishExternalLogin(user, meta);
    }
    await this.beta.assertNotMaintenance(null, {
      exempt: this.isAdminTelegramId(profile.id),
    });
    const dob = this.assertAdult(dateOfBirth);
    const displayName =
      [profile.firstName, profile.lastName].filter(Boolean).join(' ') || 'LOVEVERSE User';
    const user = await this.prisma.$transaction(async (tx) => {
      await this.beta.lockRegistration(tx);
      // ADMIN_TELEGRAM_IDS first sign-in is exempt so an admin can
      // never be locked out of their own beta.
      await this.beta.assertRegistrationAllowed(tx, referralCode, {
        exempt: this.isAdminTelegramId(profile.id),
      });
      const created = await tx.user.create({
        data: {
          dateOfBirth: dob,
          lastActiveAt: new Date(),
          ...(this.isAdminTelegramId(profile.id) ? { role: 'ADMIN' as const } : {}),
          authProviders: { create: { provider: 'TELEGRAM', providerUserId } },
          telegram: { create: { telegramId: BigInt(profile.id), username: profile.username } },
          preferences: { create: {} },
          privacy: { create: {} },
          profile: { create: { displayName } },
        },
      });
      // New users only: existing accounts (linked branch above) never
      // get (re-)attributed, which also blocks self/duplicate referral.
      await attributeReferral(tx, created.id, referralCode, 'telegram_register');
      return created;
    });
    return { user: publicUser(user), tokens: await this.tokens.issue(user, meta) };
  }

  /** Current user for /auth/me; refreshes lastActiveAt (DAU/WAU). */
  async me(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || user.deletedAt || user.isBanned) {
      throw new UnauthorizedException('Account is not active');
    }
    const staleBefore = Date.now() - 5 * 60 * 1000;
    if (!user.lastActiveAt || user.lastActiveAt.getTime() < staleBefore) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: { lastActiveAt: new Date() },
      });
    }
    return { user: publicUser(user) };
  }

  /**
   * Own-data export (GET /auth/me/export). Only the caller's data:
   * other users appear solely as opaque ids (no names/emails/photos),
   * and secrets (password hash, token hashes, provider ids) are omitted.
   * Lists are capped; `truncated` flags say when a cap was hit.
   */
  async exportData(userId: string) {
    const LIMIT = 5000;
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        profile: true,
        preferences: true,
        privacy: true,
        telegram: true,
        authProviders: { select: { provider: true, createdAt: true } },
        referralCodes: { orderBy: { createdAt: 'asc' } },
        referredBy: { select: { campaign: true, source: true, createdAt: true } },
      },
    });
    if (!user || user.deletedAt) throw new UnauthorizedException('Account is not active');
    const [
      swipes,
      matches,
      messages,
      feedback,
      reports,
      blocks,
      successfulReferrals,
      photos,
      stories,
      storyViews,
      storyReactions,
      quizSubmission,
      voiceIntro,
    ] = await Promise.all([
      this.prisma.swipe.findMany({
        where: { swiperId: userId },
        orderBy: { createdAt: 'asc' },
        take: LIMIT + 1,
        select: { targetId: true, action: true, createdAt: true },
      }),
      this.prisma.match.findMany({
        where: { OR: [{ userAId: userId }, { userBId: userId }] },
        orderBy: { createdAt: 'asc' },
        take: LIMIT + 1,
        include: { conversation: { select: { id: true } } },
      }),
      this.prisma.message.findMany({
        where: { senderId: userId },
        orderBy: { createdAt: 'asc' },
        take: LIMIT + 1,
        select: { id: true, conversationId: true, body: true, createdAt: true, readAt: true },
      }),
      this.prisma.feedback.findMany({
        where: { userId },
        orderBy: { createdAt: 'asc' },
        take: LIMIT + 1,
        select: {
          id: true,
          rating: true,
          category: true,
          message: true,
          status: true,
          createdAt: true,
        },
      }),
      this.prisma.report.findMany({
        where: { reporterId: userId },
        orderBy: { createdAt: 'asc' },
        take: LIMIT + 1,
        select: {
          id: true,
          reportedId: true,
          storyId: true,
          voiceIntroId: true,
          reason: true,
          details: true,
          status: true,
          createdAt: true,
        },
      }),
      this.prisma.block.findMany({
        where: { blockerId: userId },
        orderBy: { createdAt: 'asc' },
        take: LIMIT + 1,
        select: { blockedId: true, createdAt: true },
      }),
      this.prisma.referralAttribution.count({
        where: { referralCode: { userId } },
      }),
      // Uploaded-photo metadata only — never the image bytes.
      this.prisma.profilePhoto.findMany({
        where: { userId },
        orderBy: { createdAt: 'asc' },
        select: { storageKey: true, contentType: true, sizeBytes: true, createdAt: true },
      }),
      // Own stories: metadata + counts only — never the image bytes.
      this.prisma.story.findMany({
        where: { userId },
        orderBy: { createdAt: 'asc' },
        take: LIMIT + 1,
        select: {
          id: true,
          type: true,
          text: true,
          bgColor: true,
          photoKey: true,
          contentType: true,
          sizeBytes: true,
          createdAt: true,
          expiresAt: true,
          deletedAt: true,
          _count: { select: { views: true, reactions: true } },
        },
      }),
      this.prisma.storyView.findMany({
        where: { viewerId: userId },
        orderBy: { viewedAt: 'asc' },
        take: LIMIT + 1,
        select: { storyId: true, viewedAt: true },
      }),
      this.prisma.storyReaction.findMany({
        where: { userId },
        orderBy: { createdAt: 'asc' },
        take: LIMIT + 1,
        select: { storyId: true, type: true, createdAt: true },
      }),
      // Own compatibility-quiz answers (only ever the caller's).
      this.prisma.userQuizSubmission.findUnique({
        where: { userId },
        select: { answers: true, completedAt: true, createdAt: true, updatedAt: true },
      }),
      // Own voice intro: metadata only — never the audio bytes/key.
      this.prisma.voiceIntro.findUnique({
        where: { userId },
        select: {
          contentType: true,
          sizeBytes: true,
          durationSec: true,
          createdAt: true,
          updatedAt: true,
        },
      }),
    ]);
    const cap = <T>(rows: T[]) => rows.slice(0, LIMIT);
    const truncated = {
      swipes: swipes.length > LIMIT,
      matches: matches.length > LIMIT,
      messagesSent: messages.length > LIMIT,
      feedback: feedback.length > LIMIT,
      reportsMade: reports.length > LIMIT,
      blocksMade: blocks.length > LIMIT,
      stories: stories.length > LIMIT,
      storyViews: storyViews.length > LIMIT,
      storyReactions: storyReactions.length > LIMIT,
    };
    return {
      formatVersion: 1,
      exportedAt: new Date().toISOString(),
      user: {
        id: user.id,
        email: user.email,
        emailVerified: Boolean(user.emailVerified),
        role: user.role,
        dateOfBirth: user.dateOfBirth,
        createdAt: user.createdAt,
        lastActiveAt: user.lastActiveAt,
        onboardingCompletedAt: user.onboardingCompletedAt,
      },
      profile: user.profile
        ? {
            displayName: user.profile.displayName,
            bio: user.profile.bio,
            gender: user.profile.gender,
            city: user.profile.city,
            countryCode: user.profile.countryCode,
            interests: user.profile.interests,
            photoUrl: user.profile.photoUrl,
            photos: user.profile.photos,
            isVerified: user.profile.isVerified,
            createdAt: user.profile.createdAt,
            updatedAt: user.profile.updatedAt,
          }
        : null,
      profilePhotos: photos.map((p) => ({
        path: `/profile/photos/${p.storageKey}`,
        contentType: p.contentType,
        sizeBytes: p.sizeBytes,
        createdAt: p.createdAt,
      })),
      preferences: user.preferences,
      privacy: user.privacy,
      telegram: user.telegram
        ? {
            telegramId: user.telegram.telegramId.toString(),
            username: user.telegram.username,
            linkedAt: user.telegram.linkedAt,
          }
        : null,
      authProviders: user.authProviders,
      swipesSent: cap(swipes),
      matches: cap(matches).map((m) => ({
        id: m.id,
        otherUserId: m.userAId === userId ? m.userBId : m.userAId,
        conversationId: m.conversation?.id ?? null,
        createdAt: m.createdAt,
      })),
      messagesSent: cap(messages),
      referrals: {
        codes: user.referralCodes.map((c) => ({
          code: c.code,
          clicks: c.clicks,
          shares: c.shares,
          createdAt: c.createdAt,
        })),
        successfulRegistrations: successfulReferrals,
        referredBy: user.referredBy,
      },
      feedback: cap(feedback),
      stories: cap(stories).map((story) => ({
        id: story.id,
        type: story.type,
        text: story.text,
        bgColor: story.bgColor,
        photoUrl: story.photoKey ? `/stories/media/${story.photoKey}` : null,
        contentType: story.contentType,
        sizeBytes: story.sizeBytes,
        createdAt: story.createdAt,
        expiresAt: story.expiresAt,
        deletedAt: story.deletedAt,
        viewCount: story._count.views,
        reactionCount: story._count.reactions,
      })),
      storyViews: cap(storyViews),
      storyReactions: cap(storyReactions),
      quiz: quizSubmission,
      voiceIntro: voiceIntro
        ? {
            playbackPath: `/profile/voice-intro/${userId}/audio`,
            contentType: voiceIntro.contentType,
            sizeBytes: voiceIntro.sizeBytes,
            durationSec: voiceIntro.durationSec,
            createdAt: voiceIntro.createdAt,
            updatedAt: voiceIntro.updatedAt,
          }
        : null,
      reportsMade: cap(reports),
      blocksMade: cap(blocks),
      truncated,
    };
  }

  /**
   * Delete own account. Confirmation: accounts with a password must
   * send it; passwordless (Telegram/Google) accounts must send
   * confirmation: "DELETE". Either may send both (both are checked).
   *
   * Effect (single transaction, soft-delete + anonymize):
   *  - sessions deleted + access tokens rejected (deletedAt check in
   *    JwtAuthGuard), so the caller is signed out everywhere at once
   *  - email/password/DOB/profile/preferences/privacy/telegram/auth
   *    providers/verification tokens/feedback/blocks/swipes/referral
   *    codes removed or anonymized; the same email/Telegram can later
   *    register as a brand-new account (subject to the beta gate)
   *  - messages the user sent are anonymized in place (body replaced)
   *    so the other participant keeps a coherent thread; matches and
   *    conversations are kept for the other participant
   *  - reports made/received are kept (against the anonymized user
   *    row) for moderation history
   */
  async deleteAccount(userId: string, input: { password?: string; confirmation?: string }) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user || user.deletedAt) throw new UnauthorizedException('Account is not active');
    if (input.confirmation !== undefined && input.confirmation !== 'DELETE') {
      throw new HttpException(
        { code: 'CONFIRMATION_REQUIRED', message: 'Type DELETE to confirm account deletion.' },
        HttpStatus.BAD_REQUEST,
      );
    }
    if (user.passwordHash) {
      if (!input.password) {
        throw new HttpException(
          { code: 'CONFIRMATION_REQUIRED', message: 'Enter your password to delete your account.' },
          HttpStatus.BAD_REQUEST,
        );
      }
      if (!(await bcrypt.compare(input.password, user.passwordHash))) {
        throw new HttpException(
          { code: 'INVALID_PASSWORD', message: 'Password is incorrect.' },
          HttpStatus.UNAUTHORIZED,
        );
      }
    } else if (input.confirmation !== 'DELETE') {
      throw new HttpException(
        { code: 'CONFIRMATION_REQUIRED', message: 'Type DELETE to confirm account deletion.' },
        HttpStatus.BAD_REQUEST,
      );
    }

    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.session.deleteMany({ where: { userId } });
      await tx.verificationToken.deleteMany({ where: { userId } });
      await tx.authProvider.deleteMany({ where: { userId } });
      await tx.telegramAccount.deleteMany({ where: { userId } });
      // Anonymization keeps the user row, so the FK cascade never
      // fires: uploaded photo bytes must be deleted explicitly.
      await tx.profilePhoto.deleteMany({ where: { userId } });
      // Stories likewise: authored stories (bytes included) and the
      // user's views/reactions on other people's stories are removed.
      // Reports about those stories survive with storyId nulled.
      await tx.storyView.deleteMany({ where: { viewerId: userId } });
      await tx.storyReaction.deleteMany({ where: { userId } });
      await tx.story.deleteMany({ where: { userId } });
      // Compatibility-quiz answers are personal data: remove them too.
      await tx.userQuizSubmission.deleteMany({ where: { userId } });
      // Voice intro bytes likewise. Reports about it survive with
      // voiceIntroId nulled (voiceIntroKey snapshot kept for history).
      await tx.voiceIntro.deleteMany({ where: { userId } });
      await tx.profile.deleteMany({ where: { userId } });
      await tx.preferences.deleteMany({ where: { userId } });
      await tx.privacySettings.deleteMany({ where: { userId } });
      await tx.feedback.deleteMany({ where: { userId } });
      await tx.block.deleteMany({
        where: { OR: [{ blockerId: userId }, { blockedId: userId }] },
      });
      await tx.swipe.deleteMany({
        where: { OR: [{ swiperId: userId }, { targetId: userId }] },
      });
      // Deleting codes nulls referralCodeId on attributions (SetNull),
      // preserving other users' attribution rows without the code.
      await tx.referralCode.deleteMany({ where: { userId } });
      await tx.referralAttribution.deleteMany({ where: { referredUserId: userId } });
      await tx.message.updateMany({
        where: { senderId: userId },
        data: { body: '[deleted]' },
      });
      await tx.user.update({
        where: { id: userId },
        data: {
          email: null,
          emailVerified: null,
          passwordHash: null,
          // Anonymized placeholder; deleted users are excluded everywhere.
          dateOfBirth: new Date('1970-01-01'),
          role: 'USER',
          isBanned: false,
          lastActiveAt: null,
          onboardingCompletedAt: null,
          deletedAt: now,
        },
      });
    });
    return { deleted: true, deletedAt: now };
  }

  private async finishExternalLogin(
    user: {
      id: string;
      email: string | null;
      role: string;
      emailVerified: Date | null;
      deletedAt: Date | null;
      isBanned: boolean;
      onboardingCompletedAt?: Date | null;
    },
    meta?: Meta,
  ) {
    if (user.deletedAt || user.isBanned) throw new UnauthorizedException('Account is not active');
    await this.beta.assertNotMaintenance(user.role);
    await this.prisma.user.update({ where: { id: user.id }, data: { lastActiveAt: new Date() } });
    const tokens: IssuedTokens = await this.tokens.issue(user, meta);
    return { user: publicUser(user), tokens };
  }
}

export function publicUser(user: {
  id: string;
  email: string | null;
  role: string;
  emailVerified: Date | null;
  onboardingCompletedAt?: Date | null;
}) {
  return {
    id: user.id,
    email: user.email,
    role: user.role,
    emailVerified: Boolean(user.emailVerified),
    onboardingCompleted: Boolean(user.onboardingCompletedAt),
    onboardingCompletedAt: user.onboardingCompletedAt ?? null,
  };
}
