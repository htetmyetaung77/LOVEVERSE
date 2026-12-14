import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export const AUDIT_ACTIONS = {
  USER_BAN: 'user.ban',
  USER_UNBAN: 'user.unban',
  BETA_SETTINGS_UPDATE: 'beta_settings.update',
  REPORT_DISMISS: 'report.dismiss',
  ANNOUNCEMENT_CREATE: 'announcement.create',
  ANNOUNCEMENT_UPDATE: 'announcement.update',
  ANNOUNCEMENT_DELETE: 'announcement.delete',
  FEEDBACK_MARK_READ: 'feedback.mark_read',
  STORY_DELETE: 'story.delete',
  VOICE_INTRO_DELETE: 'voice_intro.delete',
  QUIZ_QUESTION_CREATE: 'quiz_question.create',
  QUIZ_QUESTION_UPDATE: 'quiz_question.update',
  QUIZ_QUESTION_DELETE: 'quiz_question.delete',
} as const;

/**
 * Append-only admin audit trail. Recording is best-effort: a failed
 * audit insert must never block the admin action itself (e.g. a ban
 * during a safety incident), so errors are logged (action name only,
 * never metadata) and swallowed.
 *
 * Callers must keep metadata privacy-safe: ids, flags and counts only —
 * never emails, message/report bodies, tokens or secrets.
 */
@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  async record(
    adminId: string,
    action: string,
    target?: { type?: string; id?: string },
    metadata?: Record<string, unknown>,
  ): Promise<void> {
    try {
      await this.prisma.adminAuditLog.create({
        data: {
          adminId,
          action,
          targetType: target?.type ?? null,
          targetId: target?.id ?? null,
          metadata: (metadata ?? undefined) as Prisma.InputJsonValue | undefined,
        },
      });
    } catch {
      this.logger.warn(`audit record failed action=${action}`);
    }
  }

  /** Latest 100 entries, newest first, with the acting admin's name/email. */
  async list() {
    const logs = await this.prisma.adminAuditLog.findMany({
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    const adminIds = [...new Set(logs.map((l) => l.adminId))];
    const admins = adminIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: adminIds } },
          select: { id: true, email: true, profile: { select: { displayName: true } } },
        })
      : [];
    const byId = new Map(admins.map((a) => [a.id, a]));
    return {
      logs: logs.map((log) => {
        const admin = byId.get(log.adminId);
        return {
          id: log.id,
          adminId: log.adminId,
          admin: admin
            ? {
                id: admin.id,
                displayName: admin.profile?.displayName ?? null,
                email: admin.email,
              }
            : null,
          action: log.action,
          targetType: log.targetType,
          targetId: log.targetId,
          metadata: log.metadata,
          createdAt: log.createdAt,
        };
      }),
    };
  }
}
