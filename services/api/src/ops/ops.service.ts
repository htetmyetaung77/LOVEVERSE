import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Announcement } from '@prisma/client';
import { AUDIT_ACTIONS, AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { CreateAnnouncementDto, UpdateAnnouncementDto } from './dto';

function publicAnnouncement(a: Announcement) {
  return {
    id: a.id,
    titleMy: a.titleMy,
    bodyMy: a.bodyMy,
    titleEn: a.titleEn,
    bodyEn: a.bodyEn,
    published: a.published,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
  };
}

/** Trim + reject whitespace-only text (DTO length checks run pre-trim). */
function cleanText(value: string | undefined, field: string): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (!trimmed) throw new BadRequestException(`${field} must not be empty`);
  return trimmed;
}

/**
 * Trust & safety + announcements admin operations. Responses are
 * privacy-safe: display names and ids only — never emails, Telegram
 * ids, DOB or message content (report details are shown to admins in
 * the moderation queue because reviewing them is the point).
 */
@Injectable()
export class OpsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  // ---- Moderation -------------------------------------------------------

  /** Pending (OPEN/REVIEWED) reports, oldest first, capped at 100. */
  async moderationQueue() {
    const reports = await this.prisma.report.findMany({
      where: { status: { in: ['OPEN', 'REVIEWED'] } },
      orderBy: { createdAt: 'asc' },
      take: 100,
      include: {
        reporter: { select: { id: true, profile: { select: { displayName: true } } } },
        reported: {
          select: { id: true, isBanned: true, profile: { select: { displayName: true } } },
        },
      },
    });
    const reportedIds = [...new Set(reports.map((r) => r.reportedId))];
    const counts = reportedIds.length
      ? await this.prisma.report.groupBy({
          by: ['reportedId'],
          where: { reportedId: { in: reportedIds } },
          _count: { _all: true },
        })
      : [];
    const countById = new Map(counts.map((c) => [c.reportedId, c._count._all]));
    return {
      reports: reports.map((r) => ({
        id: r.id,
        storyId: r.storyId,
        voiceIntroId: r.voiceIntroId,
        voiceIntroKey: r.voiceIntroKey,
        reason: r.reason,
        details: r.details,
        status: r.status,
        createdAt: r.createdAt,
        reporter: {
          id: r.reporter.id,
          displayName: r.reporter.profile?.displayName ?? null,
        },
        reported: {
          id: r.reported.id,
          displayName: r.reported.profile?.displayName ?? null,
          isBanned: r.reported.isBanned,
        },
        reportedReportCount: countById.get(r.reportedId) ?? 0,
      })),
    };
  }

  /** Dismiss a report (status -> DISMISSED). Idempotent for already-dismissed. */
  async dismissReport(adminId: string, reportId: string) {
    const existing = await this.prisma.report.findUnique({ where: { id: reportId } });
    if (!existing) throw new NotFoundException('Report not found');
    const report =
      existing.status === 'DISMISSED'
        ? existing
        : await this.prisma.report.update({
            where: { id: reportId },
            data: { status: 'DISMISSED' },
          });
    await this.audit.record(
      adminId,
      AUDIT_ACTIONS.REPORT_DISMISS,
      { type: 'report', id: reportId },
      {
        previousStatus: existing.status,
      },
    );
    return { report: { id: report.id, status: report.status } };
  }

  /**
   * Heuristic flags for admin review: users with >=3 reports against
   * them or currently banned, registration velocity, and accounts
   * without a usable profile. Display names only.
   */
  async moderationFlags() {
    const hourAgo = new Date(Date.now() - 3600 * 1000);
    const [grouped, banned, rapidRegistrations, newAccountsNoProfile] = await Promise.all([
      this.prisma.report.groupBy({
        by: ['reportedId'],
        _count: { _all: true },
        having: { reportedId: { _count: { gte: 3 } } },
      }),
      this.prisma.user.findMany({
        where: { isBanned: true, deletedAt: null },
        select: { id: true },
        take: 100,
      }),
      this.prisma.user.count({ where: { deletedAt: null, createdAt: { gte: hourAgo } } }),
      this.prisma.user.count({
        where: {
          deletedAt: null,
          OR: [{ profile: { is: null } }, { profile: { is: { displayName: '' } } }],
        },
      }),
    ]);
    const countById = new Map(grouped.map((g) => [g.reportedId, g._count._all]));
    const flaggedIds = [...new Set([...countById.keys(), ...banned.map((b) => b.id)])].slice(
      0,
      100,
    );
    const [users, reasonRows] = await Promise.all([
      flaggedIds.length
        ? this.prisma.user.findMany({
            where: { id: { in: flaggedIds }, deletedAt: null },
            select: {
              id: true,
              isBanned: true,
              createdAt: true,
              profile: { select: { displayName: true } },
            },
          })
        : Promise.resolve([]),
      flaggedIds.length
        ? this.prisma.report.findMany({
            where: { reportedId: { in: flaggedIds } },
            select: { reportedId: true, reason: true },
            orderBy: { createdAt: 'desc' },
            take: 500,
          })
        : Promise.resolve([]),
    ]);
    // Fill report counts for banned users below the >=3 threshold.
    const missing = flaggedIds.filter((id) => !countById.has(id));
    if (missing.length) {
      const extra = await this.prisma.report.groupBy({
        by: ['reportedId'],
        where: { reportedId: { in: missing } },
        _count: { _all: true },
      });
      for (const row of extra) countById.set(row.reportedId, row._count._all);
    }
    const reasonsById = new Map<string, string[]>();
    for (const row of reasonRows) {
      const list = reasonsById.get(row.reportedId) ?? [];
      if (!list.includes(row.reason) && list.length < 10) list.push(row.reason);
      reasonsById.set(row.reportedId, list);
    }
    const flaggedUsers = users
      .map((u) => ({
        id: u.id,
        displayName: u.profile?.displayName ?? null,
        reportCount: countById.get(u.id) ?? 0,
        isBanned: u.isBanned,
        createdAt: u.createdAt,
        reasons: reasonsById.get(u.id) ?? [],
      }))
      .sort((a, b) => b.reportCount - a.reportCount)
      .slice(0, 50);
    return { flaggedUsers, rapidRegistrations, newAccountsNoProfile };
  }

  // ---- Announcements ------------------------------------------------------

  /** Latest published announcement (public), or null. */
  async currentAnnouncement() {
    const announcement = await this.prisma.announcement.findFirst({
      where: { published: true },
      orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }],
    });
    return { announcement: announcement ? publicAnnouncement(announcement) : null };
  }

  async listAnnouncements() {
    const announcements = await this.prisma.announcement.findMany({
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return { announcements: announcements.map(publicAnnouncement) };
  }

  async createAnnouncement(adminId: string, dto: CreateAnnouncementDto) {
    const announcement = await this.prisma.announcement.create({
      data: {
        titleMy: cleanText(dto.titleMy, 'titleMy')!,
        bodyMy: cleanText(dto.bodyMy, 'bodyMy')!,
        titleEn: cleanText(dto.titleEn, 'titleEn')!,
        bodyEn: cleanText(dto.bodyEn, 'bodyEn')!,
        published: dto.published ?? false,
      },
    });
    await this.audit.record(
      adminId,
      AUDIT_ACTIONS.ANNOUNCEMENT_CREATE,
      { type: 'announcement', id: announcement.id },
      { published: announcement.published },
    );
    return { announcement: publicAnnouncement(announcement) };
  }

  async updateAnnouncement(adminId: string, id: string, dto: UpdateAnnouncementDto) {
    const existing = await this.prisma.announcement.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Announcement not found');
    const announcement = await this.prisma.announcement.update({
      where: { id },
      data: {
        ...(dto.titleMy !== undefined ? { titleMy: cleanText(dto.titleMy, 'titleMy') } : {}),
        ...(dto.bodyMy !== undefined ? { bodyMy: cleanText(dto.bodyMy, 'bodyMy') } : {}),
        ...(dto.titleEn !== undefined ? { titleEn: cleanText(dto.titleEn, 'titleEn') } : {}),
        ...(dto.bodyEn !== undefined ? { bodyEn: cleanText(dto.bodyEn, 'bodyEn') } : {}),
        ...(dto.published !== undefined ? { published: dto.published } : {}),
      },
    });
    await this.audit.record(
      adminId,
      AUDIT_ACTIONS.ANNOUNCEMENT_UPDATE,
      { type: 'announcement', id },
      {
        published: announcement.published,
      },
    );
    return { announcement: publicAnnouncement(announcement) };
  }

  async deleteAnnouncement(adminId: string, id: string) {
    const existing = await this.prisma.announcement.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Announcement not found');
    await this.prisma.announcement.delete({ where: { id } });
    await this.audit.record(adminId, AUDIT_ACTIONS.ANNOUNCEMENT_DELETE, {
      type: 'announcement',
      id,
    });
    return { deleted: true, id };
  }
}
