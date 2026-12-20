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
  /** Daily Picks per user per Asia/Yangon day (1-20). */
  dailyPicksLimit: number;
  /** Max decoded voice-intro upload size in bytes (default 2 MiB). */
  voiceIntroMaxBytes: number;
  /** Temporary maintenance notice (default OFF; admins bypass). */
  maintenanceMode: boolean;
  maintenanceMessageMy: string;
  maintenanceMessageEn: string;
  currentUsers: number;
  /** null when maxUsers is 0 (unlimited). */
  spotsRemaining: number | null;
  updatedAt: Date;
  updatedById: string | null;
}

export const DEFAULT_MAINTENANCE_MESSAGE_MY =
  '🔧 LOVEVERSE Bot ကို လက်ရှိ ပြုပြင်ထိန်းသိမ်းနေပါသည်။\n\nပိုမိုကောင်းမွန်သော ဝန်ဆောင်မှုများ ပေးနိုင်ရန် အဆင့်မြှင့်တင်မှုများ ပြုလုပ်နေပါသည်။ ခဏစောင့်ပေးပါနော်။ ပြန်လည်အသုံးပြုနိုင်သည့်အခါ အသိပေးပါမည်။ ❤️';
export const DEFAULT_MAINTENANCE_MESSAGE_EN =
  "🔧 LOVEVERSE Bot is currently under maintenance.\n\nWe're working to improve your experience. Please check back soon. Thank you for your patience! ❤️";

export interface MaintenanceStatus {
  maintenanceMode: boolean;
  messageMy: string;
  messageEn: string;
}

export const isAdminRole = (role: string | null | undefined): boolean =>
  role === 'ADMIN' || role === 'SUPER_ADMIN';

export const BETA_ERROR_CODES = {
  BETA_FULL: 'BETA_FULL',
  INVITE_ONLY: 'INVITE_ONLY',
  INVALID_REFERRAL_CODE: 'INVALID_REFERRAL_CODE',
  REGISTRATION_CLOSED: 'REGISTRATION_CLOSED',
  MAINTENANCE: 'MAINTENANCE',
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

  /**
   * MAINTENANCE_MODE=on (env) forces maintenance ON regardless of the
   * DB row — used during host migration so the app can never open to
   * the public before the owner says so. Unset/off = DB row governs
   * exactly as before. Admin bypass is unchanged.
   */
  maintenanceEnvForced(): boolean {
    const raw =
      this.config.get<string>('MAINTENANCE_MODE') ?? process.env.MAINTENANCE_MODE ?? '';
    return ['on', 'true', '1', 'yes'].includes(String(raw).trim().toLowerCase());
  }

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
      dailyPicksLimit: settings.dailyPicksLimit,
      voiceIntroMaxBytes: settings.voiceIntroMaxBytes,
      maintenanceMode: settings.maintenanceMode || this.maintenanceEnvForced(),
      maintenanceMessageMy: settings.maintenanceMessageMy,
      maintenanceMessageEn: settings.maintenanceMessageEn,
      currentUsers,
      spotsRemaining: settings.maxUsers > 0 ? Math.max(0, settings.maxUsers - currentUsers) : null,
      updatedAt: settings.updatedAt,
      updatedById: settings.updatedById,
    };
  }

  async update(
    adminId: string,
    patch: {
      maxUsers?: number;
      inviteOnly?: boolean;
      registrationOpen?: boolean;
      dailyPicksLimit?: number;
      voiceIntroMaxBytes?: number;
      maintenanceMode?: boolean;
      maintenanceMessageMy?: string;
      maintenanceMessageEn?: string;
    },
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
        ...(patch.dailyPicksLimit !== undefined ? { dailyPicksLimit: patch.dailyPicksLimit } : {}),
        ...(patch.voiceIntroMaxBytes !== undefined
          ? { voiceIntroMaxBytes: patch.voiceIntroMaxBytes }
          : {}),
        ...(patch.maintenanceMode !== undefined ? { maintenanceMode: patch.maintenanceMode } : {}),
        ...(patch.maintenanceMessageMy !== undefined
          ? { maintenanceMessageMy: patch.maintenanceMessageMy.trim() }
          : {}),
        ...(patch.maintenanceMessageEn !== undefined
          ? { maintenanceMessageEn: patch.maintenanceMessageEn.trim() }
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
        ...(patch.dailyPicksLimit !== undefined ? { dailyPicksLimit: patch.dailyPicksLimit } : {}),
        ...(patch.voiceIntroMaxBytes !== undefined
          ? { voiceIntroMaxBytes: patch.voiceIntroMaxBytes }
          : {}),
        ...(patch.maintenanceMode !== undefined ? { maintenanceMode: patch.maintenanceMode } : {}),
        // Message bodies stay out of the audit trail (flags only).
        ...(patch.maintenanceMessageMy !== undefined ? { maintenanceMessageMyUpdated: true } : {}),
        ...(patch.maintenanceMessageEn !== undefined ? { maintenanceMessageEnUpdated: true } : {}),
      },
    );
    return this.view();
  }

  /** Current maintenance status (public-safe: flag + notice texts). */
  async maintenanceStatus(db: DbClient = this.prisma): Promise<MaintenanceStatus> {
    const forced = this.maintenanceEnvForced();
    try {
      const settings = await this.getSettings(db);
      return {
        maintenanceMode: settings.maintenanceMode || forced,
        messageMy: settings.maintenanceMessageMy?.trim() || DEFAULT_MAINTENANCE_MESSAGE_MY,
        messageEn: settings.maintenanceMessageEn?.trim() || DEFAULT_MAINTENANCE_MESSAGE_EN,
      };
    } catch (err) {
      // Env-forced maintenance must hold even if the DB read fails.
      if (!forced) throw err;
      return {
        maintenanceMode: true,
        messageMy: DEFAULT_MAINTENANCE_MESSAGE_MY,
        messageEn: DEFAULT_MAINTENANCE_MESSAGE_EN,
      };
    }
  }

  /** Coded 503 exception carrying both notice texts for clients. */
  maintenanceException(status: MaintenanceStatus): HttpException {
    return new HttpException(
      {
        code: BETA_ERROR_CODES.MAINTENANCE,
        message: status.messageEn,
        messageMy: status.messageMy,
        messageEn: status.messageEn,
        maintenanceMode: true,
      },
      HttpStatus.SERVICE_UNAVAILABLE,
    );
  }

  /**
   * Backend maintenance enforcement for an account role: throws 503
   * MAINTENANCE when maintenance is ON and the role is not admin.
   * `exempt` covers ADMIN_TELEGRAM_IDS before an account/role exists.
   */
  async assertNotMaintenance(
    role: string | null | undefined,
    opts: { exempt?: boolean; db?: DbClient } = {},
  ): Promise<void> {
    if (opts.exempt || isAdminRole(role)) return;
    const status = await this.maintenanceStatus(opts.db);
    if (status.maintenanceMode) throw this.maintenanceException(status);
  }

  /** ADMIN_TELEGRAM_IDS env list (comma-separated numeric ids). */
  isAdminTelegramId(telegramId: number | bigint): boolean {
    const raw =
      this.config.get<string>('ADMIN_TELEGRAM_IDS') ?? process.env.ADMIN_TELEGRAM_IDS ?? '';
    return raw
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean)
      .includes(String(telegramId));
  }

  /**
   * Maintenance bypass for a Telegram user: env admin id, or a linked
   * active account with ADMIN/SUPER_ADMIN role.
   */
  async isMaintenanceBypassTelegram(telegramId: bigint): Promise<boolean> {
    if (this.isAdminTelegramId(telegramId)) return true;
    const link = await this.prisma.telegramAccount.findUnique({
      where: { telegramId },
      include: { user: { select: { role: true, deletedAt: true, isBanned: true } } },
    });
    return Boolean(
      link && !link.user.deletedAt && !link.user.isBanned && isAdminRole(link.user.role),
    );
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
