import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import {
  DailyPick,
  DailyPickAction,
  Gender,
  Prisma,
  Profile,
  SwipeAction,
  User,
} from '@prisma/client';
import { ageFromDob } from '@loveverse/shared';
import { BetaSettingsService } from '../beta/beta-settings.service';
import { DatingService, completionOf, publicProfile } from '../dating/dating.service';
import { PrismaService } from '../prisma/prisma.service';
import { compatibilityScoresFor } from '../quiz/compatibility';
import { nextYangonMidnight, secondsUntilYangonMidnight, yangonDateKey } from './yangon-date';

/** Candidate pool scored per generation (beta scale; most recently active first). */
const CANDIDATE_POOL_SIZE = 1000;

type Candidate = User & {
  profile: Profile | null;
  preferences: {
    locale: string;
    lookingFor: Gender | null;
    minAge: number;
    maxAge: number;
  } | null;
};
type Viewer = User & {
  profile: Profile | null;
  preferences: {
    locale: string;
    lookingFor: Gender | null;
    minAge: number;
    maxAge: number;
  } | null;
};
type PickWithCandidate = DailyPick & {
  candidate: User & {
    profile: Profile | null;
    voiceIntro: { durationSec: number } | null;
  };
};

const normalize = (value: string) => value.trim().toLowerCase();

/**
 * Compatibility score (higher = better pick). Eligibility (age/gender
 * preference, blocks, swipes, matches, banned/deleted, display name)
 * is enforced by the candidate query, mirroring DatingService.discover;
 * this only ranks the eligible pool:
 *   interests overlap   up to 48 (12 per shared interest)
 *   same city           15
 *   same locale         10
 *   age closeness       up to 10 (1 point lost per year from viewer's age;
 *                       candidate is already inside the age preference)
 *   profile completeness up to 10 (completionOf / 10)
 *   recency             up to 7 (lastActiveAt within 1/7/30/90 days)
 *   quiz compatibility  up to 15 (compatibilityScore / 100 * 15;
 *                       null when either side has not completed the
 *                       quiz — no boost, never an exclusion)
 */
export function scoreCandidate(
  viewer: Viewer,
  candidate: Candidate,
  now: Date,
  compatibilityScore: number | null = null,
): number {
  const myInterests = new Set((viewer.profile?.interests ?? []).map(normalize).filter(Boolean));
  const shared = (candidate.profile?.interests ?? [])
    .map(normalize)
    .filter((interest) => interest && myInterests.has(interest)).length;
  let score = Math.min(shared * 12, 48);

  const myCity = viewer.profile?.city ? normalize(viewer.profile.city) : '';
  const theirCity = candidate.profile?.city ? normalize(candidate.profile.city) : '';
  if (myCity && myCity === theirCity) score += 15;

  // Preferences rows default locale to "my" (schema), so a missing row
  // is treated the same way.
  if ((viewer.preferences?.locale ?? 'my') === (candidate.preferences?.locale ?? 'my')) {
    score += 10;
  }

  const ageGap = Math.abs(
    ageFromDob(candidate.dateOfBirth, now) - ageFromDob(viewer.dateOfBirth, now),
  );
  score += Math.max(0, 10 - ageGap);

  score += completionOf(candidate) / 10;

  if (candidate.lastActiveAt) {
    const days = (now.getTime() - candidate.lastActiveAt.getTime()) / 86_400_000;
    score += days <= 1 ? 7 : days <= 7 ? 5 : days <= 30 ? 3 : days <= 90 ? 1 : 0;
  }
  if (compatibilityScore !== null) score += (compatibilityScore / 100) * 15;
  return Math.round(score * 100) / 100;
}

const SWIPE_ACTION: Record<DailyPickAction, SwipeAction> = {
  LIKE: SwipeAction.LIKE,
  SUPER_LIKE: SwipeAction.SUPERLIKE,
  PASS: SwipeAction.PASS,
};

@Injectable()
export class DailyPicksService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly dating: DatingService,
    private readonly beta: BetaSettingsService,
  ) {}

  private pickResponse(pick: PickWithCandidate, compatibilityScore: number | null = null) {
    return {
      id: pick.id,
      candidate: { ...publicProfile(pick.candidate), compatibilityScore },
      score: pick.score,
      action: pick.action,
      actedAt: pick.actedAt,
    };
  }

  private async findPicks(
    db: PrismaService | Prisma.TransactionClient,
    userId: string,
    dateKey: string,
  ) {
    return db.dailyPick.findMany({
      where: { userId, dateKey },
      include: {
        candidate: {
          include: { profile: true, voiceIntro: { select: { durationSec: true } } },
        },
      },
      orderBy: [{ score: 'desc' }, { createdAt: 'asc' }, { id: 'asc' }],
    });
  }

  /**
   * Today's picks (Asia/Yangon day), generating and persisting them on
   * first read. Existing picks for the day are returned as-is, even if
   * the admin limit changed afterwards. Fewer than `limit` picks are
   * returned when fewer candidates are eligible (UI empty state).
   * `now` is injectable for tests / day-boundary checks.
   */
  async getDailyPicks(userId: string, now: Date = new Date()) {
    const settings = await this.beta.getSettings();
    const limit = Math.min(20, Math.max(1, settings.dailyPicksLimit));
    const dateKey = yangonDateKey(now);
    const refreshAt = nextYangonMidnight(now);

    let picks = await this.findPicks(this.prisma, userId, dateKey);
    if (!picks.length) {
      picks = await this.generate(userId, dateKey, limit, now);
    }
    // Live compatibility scores (picks may predate a quiz completion).
    const scores = await compatibilityScoresFor(
      this.prisma,
      userId,
      picks.map((pick) => pick.candidateId),
    );
    return {
      dateKey,
      refreshAt: refreshAt.toISOString(),
      secondsUntilRefresh: secondsUntilYangonMidnight(now),
      limit,
      picks: picks.map((pick) => this.pickResponse(pick, scores.get(pick.candidateId) ?? null)),
    };
  }

  private async generate(userId: string, dateKey: string, limit: number, now: Date) {
    return this.prisma.$transaction(async (tx) => {
      // Serialize generation per (user, day) so concurrent first reads
      // cannot persist two different sets (unique constraint is the
      // backstop via skipDuplicates).
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`daily-picks:${userId}:${dateKey}`}))`;
      const existing = await this.findPicks(tx, userId, dateKey);
      if (existing.length) return existing;

      const me = await tx.user.findUniqueOrThrow({
        where: { id: userId },
        include: { profile: true, preferences: true },
      });
      const lookingFor = me.preferences?.lookingFor ?? undefined;
      const minAge = me.preferences?.minAge ?? 18;
      const maxAge = me.preferences?.maxAge ?? 99;
      // Same age-window math as DatingService.discover.
      const dobMax = new Date(
        Date.UTC(now.getUTCFullYear() - minAge, now.getUTCMonth(), now.getUTCDate()),
      );
      const dobMinExclusive = new Date(
        Date.UTC(now.getUTCFullYear() - (maxAge + 1), now.getUTCMonth(), now.getUTCDate()),
      );
      const candidates = await tx.user.findMany({
        where: {
          id: { not: userId },
          isBanned: false,
          deletedAt: null,
          dateOfBirth: { lte: dobMax, gt: dobMinExclusive },
          profile: {
            is: {
              displayName: { not: '' },
              ...(lookingFor ? { gender: lookingFor } : {}),
            },
          },
          // Already swiped by me / blocked either way (as in discover),
          // plus already matched (discover relies on the swipe exclusion).
          swipesReceived: { none: { swiperId: userId } },
          blocksReceived: { none: { blockerId: userId } },
          blocksMade: { none: { blockedId: userId } },
          matchesAsA: { none: { userBId: userId } },
          matchesAsB: { none: { userAId: userId } },
        },
        include: { profile: true, preferences: true },
        orderBy: [{ lastActiveAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
        take: CANDIDATE_POOL_SIZE,
      });
      const compatScores = await compatibilityScoresFor(
        tx,
        userId,
        candidates.map((candidate) => candidate.id),
      );
      const ranked = candidates
        // Whitespace-only names pass the SQL `not: ''` check; drop them.
        .filter((candidate) => Boolean(candidate.profile?.displayName?.trim()))
        .map((candidate) => ({
          candidate,
          score: scoreCandidate(me, candidate, now, compatScores.get(candidate.id) ?? null),
        }))
        .sort(
          (a, b) =>
            b.score - a.score ||
            (b.candidate.lastActiveAt?.getTime() ?? 0) -
              (a.candidate.lastActiveAt?.getTime() ?? 0) ||
            a.candidate.id.localeCompare(b.candidate.id),
        )
        .slice(0, limit);

      if (ranked.length) {
        await tx.dailyPick.createMany({
          data: ranked.map(({ candidate, score }) => ({
            userId,
            candidateId: candidate.id,
            dateKey,
            score,
          })),
          skipDuplicates: true,
        });
      }
      return this.findPicks(tx, userId, dateKey);
    });
  }

  /**
   * Record an action on one of the user's picks and delegate to the
   * existing swipe logic (match + conversation creation included).
   * Idempotent: acting on an already-acted pick returns the recorded
   * action and current match state without swiping again.
   */
  async act(userId: string, pickId: string, action: DailyPickAction) {
    const compatFor = async (candidateId: string) =>
      (await compatibilityScoresFor(this.prisma, userId, [candidateId])).get(candidateId) ?? null;
    const pick = await this.prisma.dailyPick.findUnique({
      where: { id: pickId },
      include: {
        candidate: {
          include: { profile: true, voiceIntro: { select: { durationSec: true } } },
        },
      },
    });
    if (!pick) throw new NotFoundException('Daily pick not found');
    if (pick.userId !== userId) throw new ForbiddenException('This daily pick is not yours');

    if (pick.action) {
      return {
        pick: this.pickResponse(pick, await compatFor(pick.candidateId)),
        alreadyActed: true,
        ...(await this.matchState(userId, pick.candidateId)),
      };
    }

    // Claim the pick first so a concurrent action cannot swipe twice;
    // roll the claim back if the swipe is rejected (e.g. the candidate
    // was banned/blocked after generation).
    const actedAt = new Date();
    const claimed = await this.prisma.dailyPick.updateMany({
      where: { id: pickId, userId, action: null },
      data: { action, actedAt },
    });
    if (!claimed.count) {
      const current = await this.prisma.dailyPick.findUniqueOrThrow({
        where: { id: pickId },
        include: {
          candidate: {
            include: { profile: true, voiceIntro: { select: { durationSec: true } } },
          },
        },
      });
      return {
        pick: this.pickResponse(current, await compatFor(current.candidateId)),
        alreadyActed: true,
        ...(await this.matchState(userId, current.candidateId)),
      };
    }
    try {
      const result = await this.dating.swipe(userId, {
        targetId: pick.candidateId,
        action: SWIPE_ACTION[action],
      });
      return {
        pick: this.pickResponse({ ...pick, action, actedAt }, await compatFor(pick.candidateId)),
        alreadyActed: false,
        matched: result.matched,
        matchId: result.matchId ?? null,
        conversationId: result.conversationId ?? null,
      };
    } catch (error) {
      await this.prisma.dailyPick.updateMany({
        where: { id: pickId, action, actedAt },
        data: { action: null, actedAt: null },
      });
      throw error;
    }
  }

  private async matchState(userId: string, candidateId: string) {
    const [userAId, userBId] = [userId, candidateId].sort();
    const match = await this.prisma.match.findUnique({
      where: { userAId_userBId: { userAId, userBId } },
      include: { conversation: { select: { id: true } } },
    });
    return {
      matched: Boolean(match),
      matchId: match?.id ?? null,
      conversationId: match?.conversation?.id ?? null,
    };
  }

  /** Aggregate-only admin stats; never includes user/candidate data. */
  async adminStats(now: Date = new Date()) {
    const dateKey = yangonDateKey(now);
    const settings = await this.beta.getSettings();
    const [
      totalPicksToday,
      totalPicks,
      usersToday,
      todayByAction,
      totalByAction,
      likedPicks,
      matches,
    ] = await Promise.all([
      this.prisma.dailyPick.count({ where: { dateKey } }),
      this.prisma.dailyPick.count(),
      this.prisma.dailyPick.groupBy({ by: ['userId'], where: { dateKey } }),
      this.prisma.dailyPick.groupBy({ by: ['action'], where: { dateKey }, _count: { _all: true } }),
      this.prisma.dailyPick.groupBy({ by: ['action'], _count: { _all: true } }),
      this.prisma.dailyPick.findMany({
        where: { action: { in: [DailyPickAction.LIKE, DailyPickAction.SUPER_LIKE] } },
        select: { userId: true, candidateId: true, dateKey: true },
      }),
      this.prisma.match.findMany({ select: { userAId: true, userBId: true } }),
    ]);
    const breakdown = (rows: { action: DailyPickAction | null; _count: { _all: number } }[]) => ({
      LIKE: rows.find((row) => row.action === 'LIKE')?._count._all ?? 0,
      SUPER_LIKE: rows.find((row) => row.action === 'SUPER_LIKE')?._count._all ?? 0,
      PASS: rows.find((row) => row.action === 'PASS')?._count._all ?? 0,
      pending: rows.find((row) => row.action === null)?._count._all ?? 0,
    });
    const matchPairs = new Set(matches.map((m) => [m.userAId, m.userBId].sort().join(':')));
    const isMatch = (pick: { userId: string; candidateId: string }) =>
      matchPairs.has([pick.userId, pick.candidateId].sort().join(':'));
    const likedToday = likedPicks.filter((pick) => pick.dateKey === dateKey);
    const matchesFromPicks = likedPicks.filter(isMatch).length;
    const matchesFromPicksToday = likedToday.filter(isMatch).length;
    return {
      dateKey,
      limit: Math.min(20, Math.max(1, settings.dailyPicksLimit)),
      totalPicksToday,
      totalPicks,
      uniqueUsersToday: usersToday.length,
      actionsToday: breakdown(todayByAction),
      actions: breakdown(totalByAction),
      likedPicks: likedPicks.length,
      matchesFromPicks,
      // Share of LIKE/SUPER_LIKE picks whose pair is now matched.
      matchRate: likedPicks.length ? matchesFromPicks / likedPicks.length : 0,
      likedPicksToday: likedToday.length,
      matchesFromPicksToday,
      matchRateToday: likedToday.length ? matchesFromPicksToday / likedToday.length : 0,
    };
  }
}
