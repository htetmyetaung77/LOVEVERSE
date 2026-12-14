import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Gender, Prisma, Profile, ReportStatus, SwipeAction, User } from '@prisma/client';
import { ageFromDob } from '@loveverse/shared';
import { AUDIT_ACTIONS, AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { CreateReportDto, CreateSwipeDto, UpdateProfileDto } from './dto';

type ProfileWithPrefs = {
  profile: Profile | null;
  preferences: { lookingFor: Gender | null; minAge: number; maxAge: number } | null;
};

/** Public card shape shared by discover / matches / conversations. Never leaks email/DOB. */
export function publicProfile(user: User & { profile: Profile | null }) {
  const p = user.profile;
  return {
    id: user.id,
    displayName: p?.displayName ?? null,
    age: ageFromDob(user.dateOfBirth),
    bio: p?.bio ?? null,
    gender: p?.gender ?? 'UNDISCLOSED',
    city: p?.city ?? null,
    countryCode: p?.countryCode ?? null,
    interests: p?.interests ?? [],
    // Bot photos are stored as tg:<file_id> (only usable inside
    // Telegram); never expose them as web image URLs.
    photoUrl: p?.photoUrl ?? p?.photos?.find((photo) => /^https?:\/\//.test(photo)) ?? null,
    photos: (p?.photos ?? []).filter((photo) => /^https?:\/\//.test(photo)),
    isVerified: p?.isVerified ?? false,
  };
}

export function completionOf({ profile: p, preferences }: ProfileWithPrefs): number {
  const checks = [
    Boolean(p?.displayName?.trim()),
    Boolean(p?.bio?.trim()),
    Boolean(p && p.gender !== 'UNDISCLOSED'),
    Boolean(preferences?.lookingFor),
    Boolean(p?.interests?.length),
    Boolean(p?.city?.trim()),
    Boolean(p?.countryCode),
    Boolean(p?.photoUrl || p?.photos?.length),
  ];
  return Math.round((checks.filter(Boolean).length / checks.length) * 100);
}

@Injectable()
export class DatingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  // ---- Profile -----------------------------------------------------------
  async getMyProfile(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      include: { profile: true, preferences: true },
    });
    return this.profileResponse(user);
  }

  async updateMyProfile(userId: string, dto: UpdateProfileDto) {
    if (dto.minAge !== undefined && dto.maxAge !== undefined && dto.minAge > dto.maxAge) {
      throw new BadRequestException('minAge must not exceed maxAge');
    }
    const profileData: Prisma.ProfileUpdateInput = {
      ...(dto.displayName !== undefined ? { displayName: dto.displayName.trim() } : {}),
      ...(dto.bio !== undefined ? { bio: dto.bio } : {}),
      ...(dto.gender !== undefined ? { gender: dto.gender } : {}),
      ...(dto.interests !== undefined ? { interests: dto.interests } : {}),
      ...(dto.city !== undefined ? { city: dto.city } : {}),
      ...(dto.countryCode !== undefined ? { countryCode: dto.countryCode.toUpperCase() } : {}),
      ...(dto.photoUrl !== undefined ? { photoUrl: dto.photoUrl } : {}),
      ...(dto.photos !== undefined ? { photos: dto.photos } : {}),
    };
    const prefData = {
      ...(dto.lookingFor !== undefined ? { lookingFor: dto.lookingFor } : {}),
      ...(dto.minAge !== undefined ? { minAge: dto.minAge } : {}),
      ...(dto.maxAge !== undefined ? { maxAge: dto.maxAge } : {}),
    };
    await this.prisma.$transaction([
      this.prisma.profile.upsert({
        where: { userId },
        update: profileData,
        create: {
          userId,
          displayName: dto.displayName?.trim() ?? '',
          bio: dto.bio,
          gender: dto.gender,
          interests: dto.interests ?? [],
          city: dto.city,
          countryCode: dto.countryCode?.toUpperCase(),
          photoUrl: dto.photoUrl,
          photos: dto.photos ?? [],
        },
      }),
      this.prisma.preferences.upsert({
        where: { userId },
        update: prefData,
        create: { userId, ...prefData },
      }),
    ]);
    return this.getMyProfile(userId);
  }

  private profileResponse(
    user: User & {
      profile: Profile | null;
      preferences: { lookingFor: Gender | null; minAge: number; maxAge: number } | null;
    },
  ) {
    const completionPercent = completionOf(user);
    return {
      ...publicProfile(user),
      lookingFor: user.preferences?.lookingFor ?? null,
      minAge: user.preferences?.minAge ?? 18,
      maxAge: user.preferences?.maxAge ?? 99,
      completionPercent,
      isComplete: completionPercent === 100,
    };
  }

  // ---- Discover ----------------------------------------------------------
  async discover(userId: string, limitRaw?: string) {
    const parsed = limitRaw === undefined ? 20 : Number(limitRaw);
    if (!Number.isFinite(parsed) || parsed < 1) {
      throw new BadRequestException('limit must be a positive number');
    }
    const limit = Math.min(Math.floor(parsed), 50);
    const me = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      include: { preferences: true },
    });
    const lookingFor = me.preferences?.lookingFor ?? undefined;
    const minAge = me.preferences?.minAge ?? 18;
    const maxAge = me.preferences?.maxAge ?? 99;
    const now = new Date();
    // age >= minAge  => dob <= now - minAge years
    // age <= maxAge  => dob >  now - (maxAge + 1) years
    const dobMax = new Date(
      Date.UTC(now.getUTCFullYear() - minAge, now.getUTCMonth(), now.getUTCDate()),
    );
    const dobMinExclusive = new Date(
      Date.UTC(now.getUTCFullYear() - (maxAge + 1), now.getUTCMonth(), now.getUTCDate()),
    );
    const users = await this.prisma.user.findMany({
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
        swipesReceived: { none: { swiperId: userId } },
        blocksReceived: { none: { blockerId: userId } },
        blocksMade: { none: { blockedId: userId } },
      },
      include: { profile: true },
      orderBy: [{ lastActiveAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
      take: limit,
    });
    return { profiles: users.map(publicProfile) };
  }

  // ---- Swipes / matches --------------------------------------------------
  async swipe(userId: string, dto: CreateSwipeDto) {
    if (dto.targetId === userId) throw new BadRequestException('Cannot swipe on yourself');
    const target = await this.prisma.user.findUnique({ where: { id: dto.targetId } });
    if (!target || target.deletedAt || target.isBanned) {
      throw new NotFoundException('User not found');
    }
    const blocked = await this.prisma.block.findFirst({
      where: {
        OR: [
          { blockerId: userId, blockedId: dto.targetId },
          { blockerId: dto.targetId, blockedId: userId },
        ],
      },
    });
    if (blocked) throw new ForbiddenException('Cannot swipe on this user');

    // Idempotent per pair (unique swiper+target): re-swipe updates the action.
    await this.prisma.swipe.upsert({
      where: { swiperId_targetId: { swiperId: userId, targetId: dto.targetId } },
      update: { action: dto.action },
      create: { swiperId: userId, targetId: dto.targetId, action: dto.action },
    });

    if (dto.action === SwipeAction.PASS) return { matched: false };
    const reciprocal = await this.prisma.swipe.findUnique({
      where: { swiperId_targetId: { swiperId: dto.targetId, targetId: userId } },
    });
    if (!reciprocal || reciprocal.action === SwipeAction.PASS) return { matched: false };

    const [userAId, userBId] = [userId, dto.targetId].sort();
    const match = await this.prisma.match.upsert({
      where: { userAId_userBId: { userAId, userBId } },
      update: {},
      create: { userAId, userBId },
    });
    const conversation = await this.prisma.conversation.upsert({
      where: { matchId: match.id },
      update: {},
      create: { matchId: match.id },
    });
    return { matched: true, matchId: match.id, conversationId: conversation.id };
  }

  async listMatches(userId: string) {
    const matches = await this.prisma.match.findMany({
      where: { OR: [{ userAId: userId }, { userBId: userId }] },
      include: {
        userA: { include: { profile: true } },
        userB: { include: { profile: true } },
        conversation: { select: { id: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    return {
      matches: matches.map((m) => ({
        id: m.id,
        createdAt: m.createdAt,
        conversationId: m.conversation?.id ?? null,
        user: publicProfile(m.userAId === userId ? m.userB : m.userA),
      })),
    };
  }

  // ---- Conversations / messages ------------------------------------------
  private async assertMember(userId: string, conversationId: string) {
    const conversation = await this.prisma.conversation.findUnique({
      where: { id: conversationId },
      include: { match: true },
    });
    if (!conversation) throw new NotFoundException('Conversation not found');
    if (conversation.match.userAId !== userId && conversation.match.userBId !== userId) {
      throw new ForbiddenException('Not a member of this conversation');
    }
    return conversation;
  }

  async listConversations(userId: string) {
    const conversations = await this.prisma.conversation.findMany({
      where: { match: { OR: [{ userAId: userId }, { userBId: userId }] } },
      include: {
        match: {
          include: {
            userA: { include: { profile: true } },
            userB: { include: { profile: true } },
          },
        },
        messages: { orderBy: { createdAt: 'desc' }, take: 1 },
      },
      orderBy: { updatedAt: 'desc' },
    });
    const unread = await this.prisma.message.groupBy({
      by: ['conversationId'],
      where: {
        conversationId: { in: conversations.map((c) => c.id) },
        senderId: { not: userId },
        readAt: null,
      },
      _count: { _all: true },
    });
    const unreadBy = new Map(unread.map((u) => [u.conversationId, u._count._all]));
    return {
      conversations: conversations.map((c) => ({
        id: c.id,
        matchId: c.matchId,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
        user: publicProfile(c.match.userAId === userId ? c.match.userB : c.match.userA),
        lastMessage: c.messages[0] ? this.messageResponse(c.messages[0]) : null,
        unreadCount: unreadBy.get(c.id) ?? 0,
      })),
    };
  }

  async listMessages(userId: string, conversationId: string, after?: string) {
    await this.assertMember(userId, conversationId);
    let afterDate: Date | undefined;
    if (after !== undefined) {
      afterDate = new Date(after);
      if (Number.isNaN(afterDate.getTime())) {
        throw new BadRequestException('after must be an ISO date-time');
      }
    }
    const messages = await this.prisma.message.findMany({
      where: {
        conversationId,
        ...(afterDate ? { createdAt: { gt: afterDate } } : {}),
      },
      orderBy: { createdAt: 'asc' },
      take: 200,
    });
    // Mark incoming messages as read.
    await this.prisma.message.updateMany({
      where: { conversationId, senderId: { not: userId }, readAt: null },
      data: { readAt: new Date() },
    });
    return { messages: messages.map((m) => this.messageResponse(m)) };
  }

  async sendMessage(userId: string, conversationId: string, body: string) {
    const conversation = await this.assertMember(userId, conversationId);
    const otherId =
      conversation.match.userAId === userId
        ? conversation.match.userBId
        : conversation.match.userAId;
    const other = await this.prisma.user.findUnique({ where: { id: otherId } });
    if (!other || other.deletedAt || other.isBanned) {
      throw new ForbiddenException('This user is no longer available');
    }
    const trimmed = body.trim();
    if (!trimmed) throw new BadRequestException('Message body must not be empty');
    const [message] = await this.prisma.$transaction([
      this.prisma.message.create({
        data: { conversationId, senderId: userId, body: trimmed },
      }),
      this.prisma.conversation.update({
        where: { id: conversationId },
        data: { updatedAt: new Date() },
      }),
    ]);
    return { message: this.messageResponse(message) };
  }

  private messageResponse(m: {
    id: string;
    conversationId: string;
    senderId: string;
    body: string;
    createdAt: Date;
    readAt: Date | null;
  }) {
    return {
      id: m.id,
      conversationId: m.conversationId,
      senderId: m.senderId,
      body: m.body,
      createdAt: m.createdAt,
      readAt: m.readAt,
    };
  }

  // ---- Blocks / reports ----------------------------------------------------
  private async assertTargetExists(userId: string, targetId: string) {
    if (targetId === userId) throw new BadRequestException('Cannot target yourself');
    const target = await this.prisma.user.findUnique({ where: { id: targetId } });
    if (!target || target.deletedAt) throw new NotFoundException('User not found');
    return target;
  }

  async block(userId: string, blockedId: string) {
    await this.assertTargetExists(userId, blockedId);
    await this.prisma.block.upsert({
      where: { blockerId_blockedId: { blockerId: userId, blockedId } },
      update: {},
      create: { blockerId: userId, blockedId },
    });
    return { blocked: true, userId: blockedId };
  }

  async unblock(userId: string, blockedId: string) {
    await this.prisma.block.deleteMany({ where: { blockerId: userId, blockedId } });
    return { blocked: false, userId: blockedId };
  }

  async report(userId: string, dto: CreateReportDto) {
    await this.assertTargetExists(userId, dto.userId);
    const report = await this.prisma.report.create({
      data: {
        reporterId: userId,
        reportedId: dto.userId,
        reason: dto.reason.trim(),
        details: dto.details,
      },
    });
    return {
      report: {
        id: report.id,
        reportedId: report.reportedId,
        reason: report.reason,
        status: report.status,
        createdAt: report.createdAt,
      },
    };
  }

  // ---- Admin ---------------------------------------------------------------
  async adminStats() {
    const [
      users,
      bannedUsers,
      profiles,
      swipes,
      likes,
      matches,
      conversations,
      messages,
      blocks,
      openReports,
      reports,
    ] = await Promise.all([
      this.prisma.user.count({ where: { deletedAt: null } }),
      this.prisma.user.count({ where: { isBanned: true } }),
      this.prisma.profile.count(),
      this.prisma.swipe.count(),
      this.prisma.swipe.count({ where: { action: { in: ['LIKE', 'SUPERLIKE'] } } }),
      this.prisma.match.count(),
      this.prisma.conversation.count(),
      this.prisma.message.count(),
      this.prisma.block.count(),
      this.prisma.report.count({ where: { status: 'OPEN' } }),
      this.prisma.report.count(),
    ]);
    return {
      users,
      bannedUsers,
      profiles,
      swipes,
      likes,
      matches,
      conversations,
      messages,
      blocks,
      openReports,
      reports,
    };
  }

  async adminUsers(limitRaw?: string) {
    const parsed = limitRaw === undefined ? 50 : Number(limitRaw);
    if (!Number.isFinite(parsed) || parsed < 1) {
      throw new BadRequestException('limit must be a positive number');
    }
    const users = await this.prisma.user.findMany({
      include: { profile: true, telegram: { select: { telegramId: true, username: true } } },
      orderBy: { createdAt: 'desc' },
      take: Math.min(Math.floor(parsed), 200),
    });
    return {
      users: users.map((u) => ({
        id: u.id,
        email: u.email,
        role: u.role,
        isBanned: u.isBanned,
        deletedAt: u.deletedAt,
        createdAt: u.createdAt,
        lastActiveAt: u.lastActiveAt,
        displayName: u.profile?.displayName ?? null,
        telegramId: u.telegram ? u.telegram.telegramId.toString() : null,
        telegramUsername: u.telegram?.username ?? null,
      })),
    };
  }

  async adminSetBanned(adminId: string, targetId: string, banned: boolean) {
    if (targetId === adminId) throw new BadRequestException('Cannot ban yourself');
    const target = await this.prisma.user.findUnique({ where: { id: targetId } });
    if (!target || target.deletedAt) throw new NotFoundException('User not found');
    if (target.role === 'SUPER_ADMIN') {
      throw new ForbiddenException('Cannot ban a SUPER_ADMIN');
    }
    const user = await this.prisma.user.update({
      where: { id: targetId },
      data: { isBanned: banned },
    });
    await this.audit.record(
      adminId,
      banned ? AUDIT_ACTIONS.USER_BAN : AUDIT_ACTIONS.USER_UNBAN,
      { type: 'user', id: targetId },
      { isBanned: banned },
    );
    return { user: { id: user.id, isBanned: user.isBanned, role: user.role } };
  }

  async adminReports(status?: string) {
    if (status !== undefined && !['OPEN', 'REVIEWED', 'RESOLVED', 'DISMISSED'].includes(status)) {
      throw new BadRequestException('Invalid report status');
    }
    const reports = await this.prisma.report.findMany({
      where: status ? { status: status as ReportStatus } : undefined,
      include: {
        reporter: { include: { profile: true } },
        reported: { include: { profile: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    return {
      reports: reports.map((r) => ({
        id: r.id,
        reason: r.reason,
        details: r.details,
        status: r.status,
        createdAt: r.createdAt,
        reporter: publicProfile(r.reporter),
        reported: publicProfile(r.reported),
      })),
    };
  }
}
