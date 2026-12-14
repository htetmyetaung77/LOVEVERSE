import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { randomBytes } from 'crypto';
import { ReportStatus, VoiceIntro } from '@prisma/client';
import { AUDIT_ACTIONS, AuditService } from '../audit/audit.service';
import { BetaSettingsService } from '../beta/beta-settings.service';
import { publicProfile } from '../dating/dating.service';
import { PrismaService } from '../prisma/prisma.service';
import { ReportVoiceIntroDto, UploadVoiceIntroDto } from './dto';
import {
  DEFAULT_VOICE_INTRO_MAX_BYTES,
  MAX_VOICE_INTRO_DURATION_SEC,
  MIN_VOICE_INTRO_DURATION_SEC,
  RECOMMENDED_MIN_VOICE_INTRO_DURATION_SEC,
  processVoiceIntro,
  voiceIntroPlaybackPath,
} from './voice-intro-audio';

type VoiceIntroMeta = Pick<
  VoiceIntro,
  'id' | 'userId' | 'contentType' | 'sizeBytes' | 'durationSec' | 'createdAt' | 'updatedAt'
>;

/** Owner/admin metadata shape — never the audio bytes or storage key. */
function metaShape(intro: VoiceIntroMeta) {
  return {
    id: intro.id,
    userId: intro.userId,
    durationSec: intro.durationSec,
    contentType: intro.contentType,
    sizeBytes: intro.sizeBytes,
    playbackPath: voiceIntroPlaybackPath(intro.userId),
    createdAt: intro.createdAt,
    updatedAt: intro.updatedAt,
  };
}

/**
 * Voice intros: one per user, Postgres BYTEA (no S3), auth-only
 * playback by userId like ProfilePhoto/Stories media.
 *
 * Visibility: playback 404s for blocked-either-way, banned/deleted
 * owners and missing intros (no existence leak). Reporting is the
 * deliberate exception — it stays possible after blocking (the usual
 * safety flow) and for banned owners, as long as the intro exists.
 * Maintenance mode is enforced by the global MaintenanceGuard
 * (/profile/* is not allowlisted; /admin/* is).
 */
@Injectable()
export class VoiceIntroService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly beta: BetaSettingsService,
  ) {}

  // ---- Upload / replace ----------------------------------------------------

  /**
   * POST /profile/voice-intro — validate + store, replacing any
   * existing intro. Replacement deletes the old row and creates a new
   * id + storage key, so reports about the old recording survive with
   * voiceIntroId nulled (voiceIntroKey keeps the snapshot).
   */
  async uploadVoiceIntro(userId: string, dto: UploadVoiceIntroDto) {
    const me = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, isBanned: true, deletedAt: true },
    });
    if (!me || me.deletedAt) throw new UnauthorizedException('Account is not active');
    if (me.isBanned) throw new ForbiddenException('Banned users cannot upload a voice intro');
    const durationSec = dto.durationSec;
    if (
      !Number.isFinite(durationSec) ||
      durationSec < MIN_VOICE_INTRO_DURATION_SEC ||
      durationSec > MAX_VOICE_INTRO_DURATION_SEC
    ) {
      throw new BadRequestException(
        `durationSec must be between ${MIN_VOICE_INTRO_DURATION_SEC} and ${MAX_VOICE_INTRO_DURATION_SEC} seconds`,
      );
    }
    const settings = await this.beta.getSettings().catch(() => null);
    const maxBytes =
      settings && settings.voiceIntroMaxBytes > 0
        ? settings.voiceIntroMaxBytes
        : DEFAULT_VOICE_INTRO_MAX_BYTES;
    const processed = processVoiceIntro(dto.audioBase64, maxBytes);
    const storageKey = randomBytes(24).toString('base64url');
    const intro = await this.prisma.$transaction(async (tx) => {
      // Serialize concurrent uploads/deletes for this user.
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
      await tx.voiceIntro.deleteMany({ where: { userId } });
      return tx.voiceIntro.create({
        data: {
          userId,
          storageKey,
          contentType: processed.contentType,
          sizeBytes: processed.data.length,
          durationSec,
          data: new Uint8Array(processed.data),
        },
      });
    });
    return {
      hasVoiceIntro: true,
      voiceIntro: metaShape(intro),
      // 15-30s is the recommended length; shorter intros are kept.
      warning: durationSec < RECOMMENDED_MIN_VOICE_INTRO_DURATION_SEC ? 'SHORT_DURATION' : null,
    };
  }

  /** GET /profile/voice-intro/me — own metadata (or null). */
  async getMyVoiceIntro(userId: string) {
    const intro = await this.prisma.voiceIntro.findUnique({ where: { userId } });
    return { hasVoiceIntro: Boolean(intro), voiceIntro: intro ? metaShape(intro) : null };
  }

  /** DELETE /profile/voice-intro — own intro only, idempotent. */
  async deleteMyVoiceIntro(userId: string) {
    const result = await this.prisma.voiceIntro.deleteMany({ where: { userId } });
    return { deleted: result.count > 0, hasVoiceIntro: false, voiceIntro: null };
  }

  // ---- Playback --------------------------------------------------------------

  private async isBlockedEitherWay(userId: string, otherId: string): Promise<boolean> {
    const block = await this.prisma.block.findFirst({
      where: {
        OR: [
          { blockerId: userId, blockedId: otherId },
          { blockerId: otherId, blockedId: userId },
        ],
      },
      select: { id: true },
    });
    return Boolean(block);
  }

  /**
   * GET /profile/voice-intro/:userId/audio — bytes for an auth'd
   * caller who may hear this user; else 404. Own intro always plays.
   */
  async getVoiceIntroAudio(viewerId: string, ownerId: string) {
    const intro = await this.prisma.voiceIntro.findUnique({
      where: { userId: ownerId },
      include: { user: { select: { isBanned: true, deletedAt: true } } },
    });
    if (!intro || intro.user.deletedAt || intro.user.isBanned) {
      throw new NotFoundException('Voice intro not found');
    }
    if (ownerId !== viewerId && (await this.isBlockedEitherWay(viewerId, ownerId))) {
      throw new NotFoundException('Voice intro not found');
    }
    return intro;
  }

  /**
   * GET /admin/voice-intros/:userId/audio — moderation playback.
   * Bypasses block/ban visibility (reviewing a reported intro is the
   * point); a deleted owner has no intro left to play.
   */
  async adminGetVoiceIntroAudio(ownerId: string) {
    const intro = await this.prisma.voiceIntro.findUnique({ where: { userId: ownerId } });
    if (!intro) throw new NotFoundException('Voice intro not found');
    return intro;
  }

  // ---- Report ------------------------------------------------------------------

  /**
   * POST /profile/voice-intro/:userId/report — Report row linked to
   * the current intro (voiceIntroId + voiceIntroKey snapshot). Self
   * reports are 400; missing intro / deleted owner is 404. Blocking
   * (either way) and a banned owner do NOT prevent reporting.
   */
  async reportVoiceIntro(userId: string, ownerId: string, dto: ReportVoiceIntroDto) {
    if (ownerId === userId) {
      throw new BadRequestException('Cannot report your own voice intro');
    }
    const reason = dto.reason.trim();
    if (!reason) throw new BadRequestException('reason must not be empty');
    const intro = await this.prisma.voiceIntro.findUnique({
      where: { userId: ownerId },
      include: { user: { select: { deletedAt: true } } },
    });
    if (!intro || intro.user.deletedAt) {
      throw new NotFoundException('Voice intro not found');
    }
    const report = await this.prisma.report.create({
      data: {
        reporterId: userId,
        reportedId: ownerId,
        voiceIntroId: intro.id,
        voiceIntroKey: intro.storageKey,
        reason,
        details: dto.details?.trim() || null,
      },
    });
    return {
      reported: true,
      report: {
        id: report.id,
        voiceIntroId: report.voiceIntroId,
        reportedId: report.reportedId,
        reason: report.reason,
        status: report.status,
        createdAt: report.createdAt,
      },
    };
  }

  // ---- Admin -------------------------------------------------------------------

  async adminStats() {
    const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const [total, sizeAgg, durationAgg, byType, uploadsLast24h, reports, openReports, settings] =
      await Promise.all([
        this.prisma.voiceIntro.count(),
        this.prisma.voiceIntro.aggregate({ _sum: { sizeBytes: true } }),
        this.prisma.voiceIntro.aggregate({ _avg: { durationSec: true } }),
        this.prisma.voiceIntro.groupBy({ by: ['contentType'], _count: { _all: true } }),
        this.prisma.voiceIntro.count({ where: { createdAt: { gte: dayAgo } } }),
        // voiceIntroKey snapshot keeps replaced/deleted intros counted.
        this.prisma.report.count({ where: { voiceIntroKey: { not: null } } }),
        this.prisma.report.count({
          where: { voiceIntroKey: { not: null }, status: 'OPEN' },
        }),
        this.beta.getSettings().catch(() => null),
      ]);
    const byContentType: Record<string, number> = {};
    for (const row of byType) byContentType[row.contentType] = row._count._all;
    return {
      totalVoiceIntros: total,
      // One intro per user, so this is also the author count.
      usersWithVoiceIntro: total,
      totalSizeBytes: sizeAgg._sum.sizeBytes ?? 0,
      averageDurationSec: durationAgg._avg.durationSec ?? null,
      byContentType,
      uploadsLast24h,
      voiceIntroReports: reports,
      openVoiceIntroReports: openReports,
      maxBytes:
        settings && settings.voiceIntroMaxBytes > 0
          ? settings.voiceIntroMaxBytes
          : DEFAULT_VOICE_INTRO_MAX_BYTES,
    };
  }

  /**
   * GET /admin/voice-intros/reports — voice-intro reports (including
   * ones whose intro was replaced/deleted, via the key snapshot),
   * newest first. The shared moderation queue carries the same rows.
   */
  async adminReports(status?: string) {
    if (status !== undefined && !['OPEN', 'REVIEWED', 'RESOLVED', 'DISMISSED'].includes(status)) {
      throw new BadRequestException('Invalid report status');
    }
    const reports = await this.prisma.report.findMany({
      where: {
        voiceIntroKey: { not: null },
        ...(status ? { status: status as ReportStatus } : {}),
      },
      include: {
        reporter: { include: { profile: true, voiceIntro: { select: { durationSec: true } } } },
        reported: { include: { profile: true, voiceIntro: { select: { durationSec: true } } } },
        voiceIntro: { select: { id: true, durationSec: true, contentType: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    return {
      reports: reports.map((r) => ({
        id: r.id,
        voiceIntroId: r.voiceIntroId,
        voiceIntroKey: r.voiceIntroKey,
        // null once the reported recording was replaced/removed.
        voiceIntro: r.voiceIntro,
        reason: r.reason,
        details: r.details,
        status: r.status,
        createdAt: r.createdAt,
        reporter: publicProfile(r.reporter),
        reported: publicProfile(r.reported),
      })),
    };
  }

  /** DELETE /admin/voice-intros/:userId — remove + audit. */
  async adminDeleteVoiceIntro(adminId: string, ownerId: string) {
    const intro = await this.prisma.voiceIntro.findUnique({
      where: { userId: ownerId },
      select: { id: true, userId: true },
    });
    if (!intro) throw new NotFoundException('Voice intro not found');
    await this.prisma.voiceIntro.delete({ where: { id: intro.id } });
    await this.audit.record(
      adminId,
      AUDIT_ACTIONS.VOICE_INTRO_DELETE,
      { type: 'voice_intro', id: intro.id },
      { authorId: ownerId },
    );
    return { deleted: true, userId: ownerId, voiceIntroId: intro.id };
  }
}
