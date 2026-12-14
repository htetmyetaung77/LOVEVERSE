import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { randomBytes } from 'crypto';
import { Gender, Prisma, Profile, ReportStatus, SwipeAction, User } from '@prisma/client';
import { ageFromDob } from '@loveverse/shared';
import { AUDIT_ACTIONS, AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { compatibilityScoresFor } from '../quiz/compatibility';
import { voiceIntroShape } from '../voice-intro/voice-intro-audio';
import { CreateReportDto, CreateSwipeDto, UpdateProfileDto } from './dto';
import {
  MAX_PROFILE_PHOTOS,
  MAX_UPLOADED_PROFILE_PHOTOS,
  isUploadedPhotoPath,
  isWebPhoto,
  processProfilePhoto,
  uploadedPhotoKey,
  uploadedPhotoPath,
} from './profile-photo';

type ProfileWithPrefs = {
  profile: Profile | null;
  preferences: { lookingFor: Gender | null; minAge: number; maxAge: number } | null;
};

/** Public card shape shared by discover / matches / conversations. Never leaks email/DOB. */
export function publicProfile(
  user: User & {
    profile: Profile | null;
    voiceIntro?: { durationSec: number } | null;
  },
) {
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
    // Only https URLs and uploaded-photo paths (/profile/photos/<key>,
    // auth-served) are exposed to web clients. Bot photos are stored
    // as tg:<file_id> (only usable inside Telegram) and never leak.
    photoUrl:
      p?.photoUrl && isWebPhoto(p.photoUrl)
        ? p.photoUrl
        : (p?.photos?.find((photo) => isWebPhoto(photo)) ?? null),
    photos: (p?.photos ?? []).filter((photo) => isWebPhoto(photo)),
    isVerified: p?.isVerified ?? false,
    // Voice intro: presence + duration + auth-only playback path.
    // Callers must include voiceIntro { durationSec } or this reads
    // as "no intro" (bot summary does not use these fields).
    hasVoiceIntro: Boolean(user.voiceIntro),
    voiceIntro: voiceIntroShape(user.id, user.voiceIntro),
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
      include: {
        profile: true,
        preferences: true,
        voiceIntro: { select: { durationSec: true } },
      },
    });
    return this.profileResponse(user);
  }

  async updateMyProfile(userId: string, dto: UpdateProfileDto) {
    if (dto.minAge !== undefined && dto.maxAge !== undefined && dto.minAge > dto.maxAge) {
      throw new BadRequestException('minAge must not exceed maxAge');
    }
    // Photo entries a client may set: https URLs and the caller's own
    // uploaded-photo paths. tg:<file_id> entries are server-managed
    // (bot) — clients cannot forge them, and existing ones are merged
    // back in when dto.photos omits them so a web edit never wipes
    // the bot photo.
    let photoUrl: string | null | undefined;
    let photos: string[] | undefined;
    if (dto.photoUrl !== undefined || dto.photos !== undefined) {
      const [existing, owned] = await Promise.all([
        this.prisma.profile.findUnique({ where: { userId } }),
        this.prisma.profilePhoto.findMany({
          where: { userId },
          select: { storageKey: true },
        }),
      ]);
      const ownedKeys = new Set(owned.map((p) => p.storageKey));
      const validateEntry = (value: string): string => {
        const entry = value.trim();
        const key = uploadedPhotoKey(entry);
        if (key !== null) {
          if (!ownedKeys.has(key)) {
            throw new BadRequestException('photo does not belong to you');
          }
          return entry;
        }
        let url: URL;
        try {
          url = new URL(entry);
        } catch {
          throw new BadRequestException('photo must be an https URL or an uploaded photo');
        }
        if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) {
          throw new BadRequestException('photo must be an https URL or an uploaded photo');
        }
        return entry;
      };
      if (dto.photoUrl !== undefined) {
        // Empty string clears the photo (existing clients send it).
        photoUrl = dto.photoUrl.trim() === '' ? null : validateEntry(dto.photoUrl);
      }
      if (dto.photos !== undefined) {
        const requested = [...new Set(dto.photos.map(validateEntry))];
        const telegramPhotos = (existing?.photos ?? []).filter((p) => p.startsWith('tg:'));
        photos = [...requested, ...telegramPhotos.filter((p) => !requested.includes(p))].slice(
          0,
          MAX_PROFILE_PHOTOS,
        );
      }
    }
    const profileData: Prisma.ProfileUpdateInput = {
      ...(dto.displayName !== undefined ? { displayName: dto.displayName.trim() } : {}),
      ...(dto.bio !== undefined ? { bio: dto.bio } : {}),
      ...(dto.gender !== undefined ? { gender: dto.gender } : {}),
      ...(dto.interests !== undefined ? { interests: dto.interests } : {}),
      ...(dto.city !== undefined ? { city: dto.city } : {}),
      ...(dto.countryCode !== undefined ? { countryCode: dto.countryCode.toUpperCase() } : {}),
      ...(photoUrl !== undefined ? { photoUrl } : {}),
      ...(photos !== undefined ? { photos } : {}),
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
          photoUrl: photoUrl ?? null,
          photos: photos ?? [],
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

  // ---- Profile photo upload ------------------------------------------------
  /**
   * POST /profile/photo — validate + metadata-strip the image, store
   * it in Postgres, prepend /profile/photos/<key> to profile.photos
   * (existing https/tg: entries preserved, total capped at 6) and
   * make it photoUrl. At most 6 uploaded rows per user: uploading a
   * 7th deletes the oldest uploaded photo.
   */
  async uploadProfilePhoto(userId: string, imageBase64: string) {
    const processed = processProfilePhoto(imageBase64);
    const storageKey = randomBytes(24).toString('base64url');
    const path = uploadedPhotoPath(storageKey);
    await this.prisma.$transaction(async (tx) => {
      // Serialize concurrent uploads/deletes for this user.
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
      await tx.profilePhoto.create({
        data: {
          userId,
          storageKey,
          contentType: processed.contentType,
          sizeBytes: processed.data.length,
          data: new Uint8Array(processed.data),
        },
      });
      const uploaded = await tx.profilePhoto.findMany({
        where: { userId },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true, storageKey: true },
      });
      const excess = uploaded
        .filter((p) => p.storageKey !== storageKey)
        .slice(0, Math.max(0, uploaded.length - MAX_UPLOADED_PROFILE_PHOTOS));
      if (excess.length) {
        await tx.profilePhoto.deleteMany({ where: { id: { in: excess.map((p) => p.id) } } });
      }
      const removedPaths = new Set(excess.map((p) => uploadedPhotoPath(p.storageKey)));
      const profile = await tx.profile.findUnique({ where: { userId } });
      const photos = [
        path,
        ...(profile?.photos ?? []).filter((p) => p !== path && !removedPaths.has(p)),
      ].slice(0, MAX_PROFILE_PHOTOS);
      await tx.profile.upsert({
        where: { userId },
        update: { photos, photoUrl: path },
        create: { userId, displayName: '', photos, photoUrl: path },
      });
    });
    return this.getMyProfile(userId);
  }

  /**
   * DELETE /profile/photo — removes every uploaded photo the caller
   * owns and clears uploaded-path entries from photoUrl/photos.
   * https and tg: entries are preserved. Scoped to the caller, so
   * another user's photos can never be deleted through this route.
   */
  async deleteProfilePhoto(userId: string) {
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
      await tx.profilePhoto.deleteMany({ where: { userId } });
      const profile = await tx.profile.findUnique({ where: { userId } });
      if (profile) {
        await tx.profile.update({
          where: { userId },
          data: {
            photos: profile.photos.filter((p) => !isUploadedPhotoPath(p)),
            ...(profile.photoUrl && isUploadedPhotoPath(profile.photoUrl)
              ? { photoUrl: null }
              : {}),
          },
        });
      }
    });
    return this.getMyProfile(userId);
  }

  /**
   * GET /profile/photos/:key — bytes for any logged-in user (profile
   * photos are shown in discover/matches). 404 for unknown keys and
   * for photos whose owner is banned/deleted.
   */
  async getProfilePhoto(storageKey: string) {
    if (uploadedPhotoKey(uploadedPhotoPath(storageKey)) === null) {
      throw new NotFoundException('Photo not found');
    }
    const photo = await this.prisma.profilePhoto.findUnique({
      where: { storageKey },
      include: { user: { select: { deletedAt: true, isBanned: true } } },
    });
    if (!photo || photo.user.deletedAt || photo.user.isBanned) {
      throw new NotFoundException('Photo not found');
    }
    return photo;
  }

  private profileResponse(
    user: User & {
      profile: Profile | null;
      voiceIntro?: { durationSec: number } | null;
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
      include: { profile: true, voiceIntro: { select: { durationSec: true } } },
      orderBy: [{ lastActiveAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
      take: limit,
    });
    // Compatibility-quiz signal: score per profile (null when either
    // side has not completed the quiz — never an exclusion), plus a
    // small ordering boost. Recency order is the base; a 100% match
    // can move up ~3 places, a missing score is neutral (treated as
    // 50) so non-quiz users are not pushed down, and when the viewer
    // has not completed the quiz every score is null and the order
    // is exactly the recency order.
    const scores = await compatibilityScoresFor(
      this.prisma,
      userId,
      users.map((user) => user.id),
    );
    const profiles = users
      .map((user, index) => {
        const compatibilityScore = scores.get(user.id) ?? null;
        return {
          profile: { ...publicProfile(user), compatibilityScore },
          rank: -index + ((compatibilityScore ?? 50) / 100) * 3,
          index,
        };
      })
      .sort((a, b) => b.rank - a.rank || a.index - b.index)
      .map((entry) => entry.profile);
    return { profiles };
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
        userA: { include: { profile: true, voiceIntro: { select: { durationSec: true } } } },
        userB: { include: { profile: true, voiceIntro: { select: { durationSec: true } } } },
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
            userA: { include: { profile: true, voiceIntro: { select: { durationSec: true } } } },
            userB: { include: { profile: true, voiceIntro: { select: { durationSec: true } } } },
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
        reporter: {
          include: { profile: true, voiceIntro: { select: { durationSec: true } } },
        },
        reported: {
          include: { profile: true, voiceIntro: { select: { durationSec: true } } },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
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
        reporter: publicProfile(r.reporter),
        reported: publicProfile(r.reported),
      })),
    };
  }
}
