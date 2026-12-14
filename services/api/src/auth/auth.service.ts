import {
  BadRequestException,
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcryptjs';
import { randomBytes } from 'crypto';
import { isAdult } from '@loveverse/shared';
import { attributeReferral } from '../growth/referral-code';
import { PrismaService } from '../prisma/prisma.service';
import { GoogleAuthService } from './google.service';
import { MailerService } from './mailer.service';
import { TelegramAuthService } from './telegram.service';
import { IssuedTokens, TokenService, hashToken } from './token.service';

const BCRYPT_ROUNDS = 12;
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
    const email = emailRaw.trim().toLowerCase();
    const dob = this.assertAdult(dateOfBirth);
    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing) throw new ConflictException('Unable to register with this email');
    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    const user = await this.prisma.user.create({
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
    await attributeReferral(this.prisma, user.id, referralCode, 'email_register');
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

  async googleLogin(idToken: string, dateOfBirth?: string, displayName?: string, meta?: Meta) {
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
        await this.prisma.authProvider.create({
          data: { userId: byEmail.id, provider: 'GOOGLE', providerUserId: profile.sub },
        });
        return this.finishExternalLogin(byEmail, meta);
      }
    }
    const dob = this.assertAdult(dateOfBirth);
    const user = await this.prisma.user.create({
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
    const dob = this.assertAdult(dateOfBirth);
    const displayName =
      [profile.firstName, profile.lastName].filter(Boolean).join(' ') || 'LOVEVERSE User';
    const user = await this.prisma.user.create({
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
    await attributeReferral(this.prisma, user.id, referralCode, 'telegram_register');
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
