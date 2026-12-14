import { HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { Feedback, FeedbackCategory, Prisma } from '@prisma/client';
import { randomBytes } from 'crypto';
import { AUDIT_ACTIONS, AuditService } from '../audit/audit.service';
import { BetaSettingsService } from '../beta/beta-settings.service';
import { PrismaService } from '../prisma/prisma.service';
import { CreateFeedbackDto, FeedbackCategoryInput } from './dto';
import { findReferralCode } from './referral-code';

const BOT_USERNAME = 'loveverse_app_bot';
const FEEDBACK_DAILY_LIMIT = 5;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const CATEGORY_TO_DB: Record<FeedbackCategoryInput, FeedbackCategory> = {
  general: 'GENERAL',
  bug: 'BUG',
  feature: 'FEATURE',
  other: 'OTHER',
};

const round = (value: number, digits: number) => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

/** Ratio in [0, ...]; 0 when there were no clicks. */
const conversion = (registrations: number, clicks: number) =>
  clicks > 0 ? round(registrations / clicks, 4) : 0;

function generateCode(): string {
  const bytes = randomBytes(10);
  return [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}

function publicFeedback(
  feedback: Feedback & { user?: { profile: { displayName: string } | null } },
) {
  return {
    id: feedback.id,
    userId: feedback.userId,
    ...(feedback.user ? { displayName: feedback.user.profile?.displayName ?? null } : {}),
    rating: feedback.rating,
    category: feedback.category.toLowerCase(),
    message: feedback.message,
    status: feedback.status,
    createdAt: feedback.createdAt,
  };
}

@Injectable()
export class GrowthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly beta: BetaSettingsService,
    private readonly audit: AuditService,
  ) {}

  /** The user's primary (earliest) referral code, created on first use. */
  private async ensureReferralCode(userId: string) {
    const existing = await this.prisma.referralCode.findFirst({
      where: { userId },
      orderBy: { createdAt: 'asc' },
    });
    if (existing) return existing;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        return await this.prisma.referralCode.create({
          data: { userId, code: generateCode() },
        });
      } catch (err) {
        // Unique-code collision: retry with a fresh code.
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          continue;
        }
        throw err;
      }
    }
    throw new Error('Unable to allocate a referral code');
  }

  /** Aggregate counters across every code the user owns. */
  private async inviteStats(userId: string) {
    const [aggregate, successfulRegistrations] = await Promise.all([
      this.prisma.referralCode.aggregate({
        where: { userId },
        _sum: { clicks: true, shares: true },
      }),
      this.prisma.referralAttribution.count({
        where: { referralCode: { userId } },
      }),
    ]);
    return {
      clicks: aggregate._sum.clicks ?? 0,
      shares: aggregate._sum.shares ?? 0,
      successfulRegistrations,
    };
  }

  async invite(userId: string) {
    const code = await this.ensureReferralCode(userId);
    const stats = await this.inviteStats(userId);
    return {
      code: code.code,
      link: `https://t.me/${BOT_USERNAME}?startapp=ref_${code.code}`,
      ...stats,
    };
  }

  async recordShare(userId: string) {
    const code = await this.ensureReferralCode(userId);
    await this.prisma.referralCode.update({
      where: { id: code.id },
      data: { shares: { increment: 1 } },
    });
    return this.invite(userId);
  }

  /** Public click beacon: unknown codes are silently ignored. */
  async recordClick(rawCode: string) {
    const code = await findReferralCode(this.prisma, rawCode);
    if (code) {
      await this.prisma.referralCode.update({
        where: { id: code.id },
        data: { clicks: { increment: 1 } },
      });
    }
    return { ok: true };
  }

  async referrals(userId: string) {
    await this.ensureReferralCode(userId);
    const stats = await this.inviteStats(userId);
    const history = await this.prisma.referralAttribution.findMany({
      where: { referralCode: { userId } },
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: {
        referredUser: { include: { profile: { select: { displayName: true } } } },
      },
    });
    return {
      invitesSent: stats.shares,
      clicks: stats.clicks,
      successfulRegistrations: stats.successfulRegistrations,
      conversionRate: conversion(stats.successfulRegistrations, stats.clicks),
      // Display name only — never email or Telegram id.
      history: history.map((entry) => ({
        id: entry.id,
        displayName: entry.referredUser.profile?.displayName ?? null,
        status: 'registered' as const,
        createdAt: entry.createdAt,
      })),
    };
  }

  async completeOnboarding(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');
    // Idempotent: keep the first completion time.
    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: {
        onboardingCompletedAt: user.onboardingCompletedAt ?? new Date(),
        lastActiveAt: new Date(),
      },
    });
    return {
      onboardingCompleted: true,
      onboardingCompletedAt: updated.onboardingCompletedAt,
    };
  }

  async submitFeedback(userId: string, dto: CreateFeedbackDto) {
    const since = new Date(Date.now() - 24 * 3600 * 1000);
    const recent = await this.prisma.feedback.count({
      where: { userId, createdAt: { gte: since } },
    });
    if (recent >= FEEDBACK_DAILY_LIMIT) {
      throw new HttpException(
        `Feedback limit reached (${FEEDBACK_DAILY_LIMIT} per day)`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const feedback = await this.prisma.feedback.create({
      data: {
        userId,
        rating: dto.rating ?? null,
        category: CATEGORY_TO_DB[dto.category ?? 'general'],
        message: dto.message.trim(),
      },
    });
    return { feedback: publicFeedback(feedback) };
  }

  async adminFeedback() {
    const [feedback, total, fresh, read, rating, byCategory] = await Promise.all([
      this.prisma.feedback.findMany({
        orderBy: { createdAt: 'desc' },
        take: 100,
        include: { user: { include: { profile: { select: { displayName: true } } } } },
      }),
      this.prisma.feedback.count(),
      this.prisma.feedback.count({ where: { status: 'NEW' } }),
      this.prisma.feedback.count({ where: { status: 'READ' } }),
      this.prisma.feedback.aggregate({ _avg: { rating: true }, _count: { rating: true } }),
      this.prisma.feedback.groupBy({ by: ['category'], _count: { _all: true } }),
    ]);
    const categoryCounts: Record<FeedbackCategoryInput, number> = {
      general: 0,
      bug: 0,
      feature: 0,
      other: 0,
    };
    for (const row of byCategory) {
      categoryCounts[row.category.toLowerCase() as FeedbackCategoryInput] = row._count._all;
    }
    return {
      feedback: feedback.map(publicFeedback),
      summary: {
        total,
        new: fresh,
        read,
        averageRating: rating._avg.rating === null ? null : round(rating._avg.rating, 2),
        ratingsCount: rating._count.rating,
        byCategory: categoryCounts,
      },
    };
  }

  async adminMarkFeedbackRead(id: string, adminId?: string) {
    const existing = await this.prisma.feedback.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Feedback not found');
    const feedback = await this.prisma.feedback.update({
      where: { id },
      data: { status: 'READ' },
    });
    if (adminId) {
      await this.audit.record(adminId, AUDIT_ACTIONS.FEEDBACK_MARK_READ, {
        type: 'feedback',
        id,
      });
    }
    return { feedback: publicFeedback(feedback) };
  }

  /**
   * Admin beta dashboard aggregates. Windows: registrationsToday =
   * since UTC midnight; registrationsThisWeek / dau / wau are rolling
   * 7d / 24h / 7d. All user counts exclude soft-deleted accounts.
   * Existing fields keep their names/meanings (additive extension).
   */
  async adminBetaStats() {
    const now = new Date();
    const dayAgo = new Date(now.getTime() - 24 * 3600 * 1000);
    const weekAgo = new Date(now.getTime() - 7 * 24 * 3600 * 1000);
    const monthAgo = new Date(now.getTime() - 30 * 24 * 3600 * 1000);
    const todayStart = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
    );
    const active = { deletedAt: null };
    const [
      totalUsers,
      registrationsToday,
      registrationsThisWeek,
      dau,
      wau,
      completeProfiles,
      onboardingCompleted,
      codeTotals,
      successfulReferrals,
      swipesTotal,
      swipesToday,
      likes,
      superlikes,
      passes,
      matches,
      matchesToday,
      conversations,
      messages,
      messagesToday,
      blocks,
      reportsTotal,
      reportsOpen,
      reportsByStatus,
      feedbackNew,
      feedbackTotal,
      feedbackRating,
      beta,
      mau,
      retentionRows,
      trendRows,
    ] = await Promise.all([
      this.prisma.user.count({ where: active }),
      this.prisma.user.count({ where: { ...active, createdAt: { gte: todayStart } } }),
      this.prisma.user.count({ where: { ...active, createdAt: { gte: weekAgo } } }),
      this.prisma.user.count({ where: { ...active, lastActiveAt: { gte: dayAgo } } }),
      this.prisma.user.count({ where: { ...active, lastActiveAt: { gte: weekAgo } } }),
      // Complete = displayName + bio + gender set + city (all non-empty).
      this.prisma.user.count({
        where: {
          ...active,
          AND: [
            { profile: { is: { displayName: { not: '' } } } },
            { profile: { is: { bio: { not: null } } } },
            { profile: { is: { bio: { not: '' } } } },
            { profile: { is: { gender: { not: 'UNDISCLOSED' } } } },
            { profile: { is: { city: { not: null } } } },
            { profile: { is: { city: { not: '' } } } },
          ],
        },
      }),
      this.prisma.user.count({
        where: { ...active, onboardingCompletedAt: { not: null } },
      }),
      this.prisma.referralCode.aggregate({ _sum: { clicks: true, shares: true } }),
      this.prisma.referralAttribution.count({ where: { referralCodeId: { not: null } } }),
      this.prisma.swipe.count(),
      this.prisma.swipe.count({ where: { createdAt: { gte: todayStart } } }),
      this.prisma.swipe.count({ where: { action: 'LIKE' } }),
      this.prisma.swipe.count({ where: { action: 'SUPERLIKE' } }),
      this.prisma.swipe.count({ where: { action: 'PASS' } }),
      this.prisma.match.count(),
      this.prisma.match.count({ where: { createdAt: { gte: todayStart } } }),
      this.prisma.conversation.count(),
      this.prisma.message.count(),
      this.prisma.message.count({ where: { createdAt: { gte: todayStart } } }),
      this.prisma.block.count(),
      this.prisma.report.count(),
      this.prisma.report.count({ where: { status: 'OPEN' } }),
      this.prisma.report.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.feedback.count({ where: { status: 'NEW' } }),
      this.prisma.feedback.count(),
      this.prisma.feedback.aggregate({ _avg: { rating: true } }),
      this.beta.view(),
      // MAU: active in the last 30 days (lastActiveAt).
      this.prisma.user.count({ where: { ...active, lastActiveAt: { gte: monthAgo } } }),
      // Simple retention cohorts: registered >=1d/7d ago and still
      // active at/after createdAt+1d/7d. Column-to-column comparison
      // needs raw SQL; dates are bound parameters.
      this.prisma.$queryRaw<
        { d1_cohort: number; d1_retained: number; d7_cohort: number; d7_retained: number }[]
      >`
        SELECT
          COUNT(*) FILTER (WHERE "createdAt" <= ${dayAgo})::int AS d1_cohort,
          COUNT(*) FILTER (
            WHERE "createdAt" <= ${dayAgo}
              AND "lastActiveAt" >= "createdAt" + INTERVAL '1 day'
          )::int AS d1_retained,
          COUNT(*) FILTER (WHERE "createdAt" <= ${weekAgo})::int AS d7_cohort,
          COUNT(*) FILTER (
            WHERE "createdAt" <= ${weekAgo}
              AND "lastActiveAt" >= "createdAt" + INTERVAL '7 days'
          )::int AS d7_retained
        FROM "users"
        WHERE "deletedAt" IS NULL`,
      // Registrations per UTC day for the last 30 days (incl. today);
      // zero-filled below.
      this.prisma.$queryRaw<{ day: Date; count: number }[]>`
        SELECT DATE_TRUNC('day', "createdAt") AS day, COUNT(*)::int AS count
        FROM "users"
        WHERE "deletedAt" IS NULL
          AND "createdAt" >= ${new Date(todayStart.getTime() - 29 * 24 * 3600 * 1000)}
        GROUP BY 1`,
    ]);
    const totalClicks = codeTotals._sum.clicks ?? 0;
    const reportCounts = { OPEN: 0, REVIEWED: 0, RESOLVED: 0, DISMISSED: 0 };
    for (const row of reportsByStatus) reportCounts[row.status] = row._count._all;
    const cohort = (cohortSize: number, retained: number) => ({
      cohort: cohortSize,
      retained,
      rate: cohortSize > 0 ? round(retained / cohortSize, 4) : 0,
    });
    const retentionRow = retentionRows[0] ?? {
      d1_cohort: 0,
      d1_retained: 0,
      d7_cohort: 0,
      d7_retained: 0,
    };
    const trendByDate = new Map(
      trendRows.map((row) => [new Date(row.day).toISOString().slice(0, 10), row.count]),
    );
    const registrationsTrend = Array.from({ length: 30 }, (_, i) => {
      const date = new Date(todayStart.getTime() - (29 - i) * 24 * 3600 * 1000)
        .toISOString()
        .slice(0, 10);
      return { date, count: trendByDate.get(date) ?? 0 };
    });
    return {
      totalUsers,
      registrationsToday,
      registrationsThisWeek,
      dau,
      wau,
      mau,
      retention: {
        d1: cohort(retentionRow.d1_cohort, retentionRow.d1_retained),
        d7: cohort(retentionRow.d7_cohort, retentionRow.d7_retained),
      },
      registrationsTrend,
      completeProfiles,
      // Percent (0-100) of non-deleted users with a complete profile.
      profileCompletionRate: totalUsers > 0 ? round((completeProfiles / totalUsers) * 100, 2) : 0,
      onboardingCompleted,
      onboardingCompletionRate:
        totalUsers > 0 ? round((onboardingCompleted / totalUsers) * 100, 2) : 0,
      // Ratio: successful attributions per invite click.
      inviteConversion: conversion(successfulReferrals, totalClicks),
      totalClicks,
      totalShares: codeTotals._sum.shares ?? 0,
      successfulReferrals,
      swipes: swipesTotal,
      swipesToday,
      likes,
      superlikes,
      passes,
      matches,
      matchesToday,
      conversations,
      messages,
      messagesToday,
      blocks,
      reports: reportsTotal,
      reportsOpen,
      reportsByStatus: reportCounts,
      feedbackNew,
      feedbackTotal,
      feedbackAverageRating:
        feedbackRating._avg.rating === null ? null : round(feedbackRating._avg.rating, 2),
      beta,
    };
  }
}
