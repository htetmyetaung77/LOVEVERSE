import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { AUDIT_ACTIONS, AuditService } from '../audit/audit.service';
import { referralCodeCandidates } from '../growth/referral-code';
import { PrismaService } from '../prisma/prisma.service';

/** Prisma client or interactive-transaction client (structural subset). */
export type DbClient = PrismaService | Prisma.TransactionClient;

export interface BetaSettingsView {
  maxUsers: number;
  inviteOnly: boolean;
  registrationOpen: boolean;
  currentUsers: number;
  /** null when maxUsers is 0 (unlimited). */
  spotsRemaining: number | null;
  updatedAt: Date;
  updatedById: string | null;
}

export const BETA_ERROR_CODES = {
  BETA_FULL: 'BETA_FULL',
  INVITE_ONLY: 'INVITE_ONLY',
  INVALID_REFERRAL_CODE: 'INVALID_REFERRAL_CODE',
  REGISTRATION_CLOSED: 'REGISTRATION_CLOSED',
} as const;

/**
 * Admin-controlled beta access settings (singleton DB row, id=1).
 *
 * Env (BETA_MAX_USERS / BETA_INVITE_ONLY) only seeds the row the first
 * time it is read; after that the DB row wins, so admins can change
 * access live via PUT /admin/beta-settings without a redeploy.
 *
 * Enforcement applies to NEW registrations only (email / Telegram /
 * Google first sign-in). Existing users can always sign in. Callers
 * should run assertRegistrationAllowed inside the same transaction as
 * the user insert (see lockRegistration) so the cap cannot be raced.
 */
@Injectable()
export class BetaSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly audit: AuditService,
  ) {}

  private envDefaults() {
    const maxUsers = this.config.get<number>('BETA_MAX_USERS') ?? 0;
    const inviteOnly = this.config.get<boolean>('BETA_INVITE_ONLY') ?? false;
    return { maxUsers, inviteOnly };
  }

  /** Get-or-create the singleton row (seeded from env on first use). */
  async getSettings(db: DbClient = this.prisma) {
    const existing = await db.betaSettings.findUnique({ where: { id: 1 } });
    if (existing) return existing;
    // upsert (not create) so concurrent first reads cannot collide.
    return db.betaSettings.upsert({
      where: { id: 1 },
      update: {},
      create: { id: 1, ...this.envDefaults() },
    });
  }

  async view(db: DbClient = this.prisma): Promise<BetaSettingsView> {
    const [settings, currentUsers] = await Promise.all([
      this.getSettings(db),
      db.user.count({ where: { deletedAt: null } }),
    ]);
    return {
      maxUsers: settings.maxUsers,
      inviteOnly: settings.inviteOnly,
      registrationOpen: settings.registrationOpen,
      currentUsers,
      spotsRemaining: settings.maxUsers > 0 ? Math.max(0, settings.maxUsers - currentUsers) : null,
      updatedAt: settings.updatedAt,
      updatedById: settings.updatedById,
    };
  }

  async update(
    adminId: string,
    patch: { maxUsers?: number; inviteOnly?: boolean; registrationOpen?: boolean },
  ): Promise<BetaSettingsView> {
    await this.getSettings();
    await this.prisma.betaSettings.update({
      where: { id: 1 },
      data: {
        ...(patch.maxUsers !== undefined ? { maxUsers: patch.maxUsers } : {}),
        ...(patch.inviteOnly !== undefined ? { inviteOnly: patch.inviteOnly } : {}),
        ...(patch.registrationOpen !== undefined
          ? { registrationOpen: patch.registrationOpen }
          : {}),
        updatedById: adminId,
      },
    });
    await this.audit.record(
      adminId,
      AUDIT_ACTIONS.BETA_SETTINGS_UPDATE,
      { type: 'beta_settings' },
      {
        ...(patch.maxUsers !== undefined ? { maxUsers: patch.maxUsers } : {}),
        ...(patch.inviteOnly !== undefined ? { inviteOnly: patch.inviteOnly } : {}),
        ...(patch.registrationOpen !== undefined
          ? { registrationOpen: patch.registrationOpen }
          : {}),
      },
    );
    return this.view();
  }

  /**
   * Serialize new-user creation so the maxUsers cap check + insert are
   * atomic. Transaction-scoped advisory lock; released on commit/rollback.
   */
  async lockRegistration(tx: Prisma.TransactionClient): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(727272)`;
  }

  /**
   * Throw a coded 403 when a new registration is not allowed:
   *  - REGISTRATION_CLOSED: admin paused all new registrations.
   *  - BETA_FULL: maxUsers cap reached (counts non-deleted users;
   *    deleting an account frees a spot).
   *  - INVITE_ONLY: invite-only beta and no referral code supplied.
   *  - INVALID_REFERRAL_CODE: invite-only and the code is unknown or
   *    belongs to a deleted/banned user.
   * `exempt` is for ADMIN_TELEGRAM_IDS first sign-in so an admin can
   * never be locked out of their own beta.
   */
  async assertRegistrationAllowed(
    db: DbClient,
    referralCode: string | undefined,
    opts: { exempt?: boolean } = {},
  ): Promise<void> {
    if (opts.exempt) return;
    const settings = await this.getSettings(db);
    if (!settings.registrationOpen) {
      throw new HttpException(
        {
          code: BETA_ERROR_CODES.REGISTRATION_CLOSED,
          message: 'Registration is temporarily closed. Please try again later.',
        },
        HttpStatus.FORBIDDEN,
      );
    }
    if (settings.maxUsers > 0) {
      const currentUsers = await db.user.count({ where: { deletedAt: null } });
      if (currentUsers >= settings.maxUsers) {
        throw new HttpException(
          {
            code: BETA_ERROR_CODES.BETA_FULL,
            message: 'The LOVEVERSE beta is full right now. Please try again later.',
          },
          HttpStatus.FORBIDDEN,
        );
      }
    }
    if (settings.inviteOnly) {
      if (!referralCode?.trim()) {
        throw new HttpException(
          {
            code: BETA_ERROR_CODES.INVITE_ONLY,
            message: 'LOVEVERSE beta is invite-only. Please use an invite link to join.',
          },
          HttpStatus.FORBIDDEN,
        );
      }
      const code = await db.referralCode.findFirst({
        where: { code: { in: referralCodeCandidates(referralCode) } },
        include: { user: { select: { deletedAt: true, isBanned: true } } },
      });
      if (!code || code.user.deletedAt || code.user.isBanned) {
        throw new HttpException(
          {
            code: BETA_ERROR_CODES.INVALID_REFERRAL_CODE,
            message: 'That invite code is not valid. Please check your invite link.',
          },
          HttpStatus.FORBIDDEN,
        );
      }
    }
  }
}
