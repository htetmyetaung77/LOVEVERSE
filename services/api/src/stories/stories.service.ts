import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  PayloadTooLargeException,
  UnauthorizedException,
} from '@nestjs/common';
import { randomBytes } from 'crypto';
import { Prisma, StoryType } from '@prisma/client';
import { AUDIT_ACTIONS, AuditService } from '../audit/audit.service';
import { sanitizeForLog } from '../common/structured-error.filter';
import { isWebPhoto, processProfilePhoto } from '../dating/profile-photo';
import { PrismaService } from '../prisma/prisma.service';
import { CreateStoryDto, ReportStoryDto } from './dto';

export const STORY_TTL_MS = 24 * 60 * 60 * 1000;
export const STORY_CLEANUP_INTERVAL_MS = 15 * 60 * 1000;
export const MAX_STORY_TEXT_LENGTH = 280;

/**
 * QA-34: user-facing story errors are friendly Burmese (+ English);
 * raw provider/internal detail goes to the server log only, redacted
 * via sanitizeForLog. Never rethrow err.message to the client.
 */
export const STORY_PHOTO_INVALID_MESSAGE =
  'Story ဓာတ်ပုံကို တင်လို့မရပါ။ JPEG/PNG/WebP ဓာတ်ပုံတစ်ပုံကို ထပ်ရွေးပြီး ကြိုးစားပေးပါ။\n' +
  'Could not process that story photo. Please choose a JPEG, PNG or WebP image and try again.';
export const STORY_PHOTO_TOO_LARGE_MESSAGE =
  'Story ဓာတ်ပုံသည် 5 MB ထက် မကြီးရပါ။ ပိုသေးတဲ့ပုံကို ရွေးပေးပါ။\n' +
  'Story photo must be at most 5 MB. Please choose a smaller image.';
export const STORY_GENERIC_ERROR_MESSAGE =
  'တစ်ခုခု မှားသွားပါတယ်။ ခဏနေမှ ထပ်ကြိုးစားပေးပါ။\n' + 'Something went wrong. Please try again in a moment.';

/** Allowlisted TEXT-story backgrounds (normalized to lowercase hex). */
export const STORY_BG_COLORS = [
  // Composer palette (web + miniapp) first, then extra choices.
  '#ff4d8d',
  '#8b5cf6',
  '#059669',
  '#d97706',
  '#0f766e',
  '#1f2937',
  '#111827',
  '#000000',
  '#ffffff',
  '#e11d48',
  '#db2777',
  '#9333ea',
  '#7c3aed',
  '#4f46e5',
  '#2563eb',
  '#0284c7',
  '#0d9488',
  '#16a34a',
  '#65a30d',
  '#ca8a04',
  '#ea580c',
  '#dc2626',
  '#92400e',
  '#475569',
] as const;
export const DEFAULT_STORY_BG_COLOR = STORY_BG_COLORS[0];

/** Storage keys are base64url(randomBytes(24)), like profile photos. */
const PHOTO_KEY_RE = /^[A-Za-z0-9_-]{16,64}$/;

const AUTHOR_SELECT = {
  id: true,
  isBanned: true,
  deletedAt: true,
  profile: { select: { displayName: true, photoUrl: true, photos: true } },
} satisfies Prisma.UserSelect;

type AuthorRow = Prisma.UserGetPayload<{ select: typeof AUTHOR_SELECT }>;

interface StoryRow {
  id: string;
  userId: string;
  type: StoryType;
  text: string | null;
  bgColor: string | null;
  photoKey: string | null;
  createdAt: Date;
  expiresAt: Date;
  user: AuthorRow;
  _count: { views: number; reactions: number };
  views: { id: string }[];
  reactions: { id: string }[];
}

/** Public author shape: display name + web-safe photo only (never tg:). */
function authorShape(user: AuthorRow) {
  const p = user.profile;
  return {
    id: user.id,
    displayName: p?.displayName ?? null,
    photoUrl:
      p?.photoUrl && isWebPhoto(p.photoUrl)
        ? p.photoUrl
        : (p?.photos?.find((photo) => isWebPhoto(photo)) ?? null),
  };
}

function storyShape(story: StoryRow, meId: string) {
  return {
    id: story.id,
    type: story.type,
    text: story.text,
    bgColor: story.bgColor,
    photoUrl: story.photoKey ? `/stories/media/${story.photoKey}` : null,
    createdAt: story.createdAt,
    expiresAt: story.expiresAt,
    viewCount: story._count.views,
    reactionCount: story._count.reactions,
    reactedByMe: story.reactions.length > 0,
    // Own stories never record a view; treat them as viewed so the
    // owner's ring never shows as unviewed.
    viewedByMe: story.userId === meId || story.views.length > 0,
    author: authorShape(story.user),
  };
}

interface FeedCursor {
  v: 1;
  own: boolean;
  t: string; // latest story createdAt (ISO) of the last group returned
  u: string; // author id of the last group returned
}

function encodeCursor(cursor: FeedCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

function decodeCursor(raw: string): FeedCursor {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as FeedCursor;
    if (
      parsed.v !== 1 ||
      typeof parsed.own !== 'boolean' ||
      typeof parsed.t !== 'string' ||
      Number.isNaN(Date.parse(parsed.t)) ||
      typeof parsed.u !== 'string' ||
      !parsed.u
    ) {
      throw new Error('bad cursor');
    }
    return parsed;
  } catch {
    throw new BadRequestException('Invalid cursor');
  }
}

/**
 * Stories: 24h PHOTO/TEXT posts grouped by author.
 * Visibility (feed, media, view, react, report): expired, deleted,
 * banned/deleted-author and blocked-either-way stories are invisible
 * (404 / excluded). Maintenance mode is enforced by the global
 * MaintenanceGuard (/stories is not allowlisted; /admin/* is).
 */
@Injectable()
export class StoriesService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(StoriesService.name);
  private cleanupTimer: NodeJS.Timeout | null = null;
  private cleaningUp = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  onModuleInit(): void {
    this.cleanupTimer = setInterval(() => {
      void this.cleanupExpiredStories().catch(() => {
        this.logger.warn('story cleanup failed');
      });
    }, STORY_CLEANUP_INTERVAL_MS);
    // Never keep the process alive just for cleanup.
    this.cleanupTimer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
    this.cleanupTimer = null;
  }

  /** Hard-delete expired story rows (media bytes included). Views and
   * reactions cascade; reports survive with storyId nulled. */
  async cleanupExpiredStories(now = new Date()): Promise<{ deleted: number }> {
    if (this.cleaningUp) return { deleted: 0 };
    this.cleaningUp = true;
    try {
      const result = await this.prisma.story.deleteMany({
        where: { expiresAt: { lte: now } },
      });
      return { deleted: result.count };
    } finally {
      this.cleaningUp = false;
    }
  }

  // ---- Create --------------------------------------------------------------

  async createStory(userId: string, dto: CreateStoryDto) {
    const me = await this.prisma.user.findUnique({
      where: { id: userId },
      select: AUTHOR_SELECT,
    });
    if (!me || me.deletedAt) throw new UnauthorizedException('Account is not active');
    if (me.isBanned) throw new ForbiddenException('Banned users cannot post stories');

    const now = new Date();
    const base = { userId, expiresAt: new Date(now.getTime() + STORY_TTL_MS), createdAt: now };
    let story;
    if (dto.type === 'TEXT') {
      const text = dto.text?.trim() ?? '';
      if (!text) throw new BadRequestException('text must not be empty');
      if (text.length > MAX_STORY_TEXT_LENGTH) {
        throw new BadRequestException(`text must be at most ${MAX_STORY_TEXT_LENGTH} characters`);
      }
      const bgColor = (dto.bgColor?.trim().toLowerCase() || DEFAULT_STORY_BG_COLOR) as string;
      if (!(STORY_BG_COLORS as readonly string[]).includes(bgColor)) {
        throw new BadRequestException('bgColor is not an allowed color');
      }
      story = await this.prisma.story.create({
        data: { ...base, type: 'TEXT', text, bgColor },
      });
    } else if (dto.type === 'PHOTO') {
      if (!dto.imageBase64?.trim()) {
        throw new BadRequestException('imageBase64 is required for PHOTO stories');
      }
      const caption = (dto.caption ?? dto.text)?.trim() || null;
      if (caption && caption.length > MAX_STORY_TEXT_LENGTH) {
        throw new BadRequestException(
          `caption must be at most ${MAX_STORY_TEXT_LENGTH} characters`,
        );
      }
      // Reuse profile-photo processing: magic bytes, 5 MB cap, EXIF strip.
      let processed;
      try {
        processed = processProfilePhoto(dto.imageBase64);
      } catch (err) {
        // QA-34: detail to the redacted server log only; the client
        // gets a friendly Burmese message, never the raw error text.
        const detail = sanitizeForLog(err instanceof Error ? err.message : String(err));
        if (err instanceof PayloadTooLargeException) {
          this.logger.warn(`story photo rejected (too large): ${detail}`);
          throw new PayloadTooLargeException(STORY_PHOTO_TOO_LARGE_MESSAGE);
        }
        if (err instanceof BadRequestException) {
          this.logger.warn(`story photo rejected (invalid): ${detail}`);
          throw new BadRequestException(STORY_PHOTO_INVALID_MESSAGE);
        }
        this.logger.error(`story photo processing failed: ${detail}`);
        throw new InternalServerErrorException(STORY_GENERIC_ERROR_MESSAGE);
      }
      story = await this.prisma.story.create({
        data: {
          ...base,
          type: 'PHOTO',
          text: caption,
          bgColor: null,
          photoKey: randomBytes(24).toString('base64url'),
          contentType: processed.contentType,
          sizeBytes: processed.data.length,
          data: new Uint8Array(processed.data),
        },
      });
    } else {
      throw new BadRequestException('type must be PHOTO or TEXT');
    }

    return storyShape(
      { ...story, user: me, _count: { views: 0, reactions: 0 }, views: [], reactions: [] },
      userId,
    );
  }

  // ---- Feed ------------------------------------------------------------------

  /**
   * Grouped feed: own group first (isOwn), then authors by latest
   * story desc. `limit` bounds the number of GROUPS per page
   * (default 50, max 100); `cursor` is the opaque nextCursor from
   * the previous page. Stories inside a group are oldest-first
   * (playback order).
   */
  async feed(userId: string, limitRaw?: string, cursorRaw?: string) {
    const parsed = limitRaw === undefined ? 50 : Number(limitRaw);
    if (!Number.isFinite(parsed) || parsed < 1) {
      throw new BadRequestException('limit must be a positive number');
    }
    const limit = Math.min(Math.floor(parsed), 100);
    const cursor = cursorRaw ? decodeCursor(cursorRaw) : null;
    const now = new Date();

    const grouped = await this.prisma.story.groupBy({
      by: ['userId'],
      where: {
        deletedAt: null,
        expiresAt: { gt: now },
        user: {
          is: {
            isBanned: false,
            deletedAt: null,
            blocksReceived: { none: { blockerId: userId } },
            blocksMade: { none: { blockedId: userId } },
          },
        },
      },
      _max: { createdAt: true },
    });
    const authors = grouped
      .map((g) => ({
        userId: g.userId,
        latest: g._max.createdAt ?? new Date(0),
        isOwn: g.userId === userId,
      }))
      .sort((a, b) => {
        if (a.isOwn !== b.isOwn) return a.isOwn ? -1 : 1;
        const byTime = b.latest.getTime() - a.latest.getTime();
        return byTime !== 0 ? byTime : a.userId.localeCompare(b.userId);
      })
      .filter((a) => {
        if (!cursor) return true;
        const rank = a.isOwn ? 0 : 1;
        const cursorRank = cursor.own ? 0 : 1;
        if (rank !== cursorRank) return rank > cursorRank;
        const t = a.latest.getTime();
        const cursorT = Date.parse(cursor.t);
        if (t !== cursorT) return t < cursorT;
        return a.userId.localeCompare(cursor.u) > 0;
      });

    const page = authors.slice(0, limit);
    const hasMore = authors.length > limit;
    const last = page[page.length - 1];
    const nextCursor =
      hasMore && last
        ? encodeCursor({ v: 1, own: last.isOwn, t: last.latest.toISOString(), u: last.userId })
        : null;
    if (!page.length) return { groups: [], nextCursor };

    const stories = await this.prisma.story.findMany({
      where: {
        userId: { in: page.map((p) => p.userId) },
        deletedAt: null,
        expiresAt: { gt: now },
      },
      include: {
        user: { select: AUTHOR_SELECT },
        _count: { select: { views: true, reactions: true } },
        views: { where: { viewerId: userId }, select: { id: true } },
        reactions: { where: { userId }, select: { id: true } },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const byAuthor = new Map<string, StoryRow[]>();
    for (const story of stories) {
      const list = byAuthor.get(story.userId) ?? [];
      list.push(story);
      byAuthor.set(story.userId, list);
    }
    return {
      groups: page
        .filter((p) => byAuthor.has(p.userId))
        .map((p) => {
          const rows = byAuthor.get(p.userId)!;
          const shaped = rows.map((s) => storyShape(s, userId));
          return {
            author: authorShape(rows[0].user),
            isOwn: p.isOwn,
            hasUnviewed: !p.isOwn && shaped.some((s) => !s.viewedByMe),
            stories: shaped,
          };
        }),
      nextCursor,
    };
  }

  // ---- Single-story helpers ----------------------------------------------------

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

  /** Active story visible to the caller, else 404 (no existence leak). */
  private async loadVisible(userId: string, storyId: string) {
    const story = await this.prisma.story.findUnique({
      where: { id: storyId },
      include: { user: { select: AUTHOR_SELECT } },
    });
    if (
      !story ||
      story.deletedAt ||
      story.expiresAt.getTime() <= Date.now() ||
      story.user.deletedAt ||
      story.user.isBanned
    ) {
      throw new NotFoundException('Story not found');
    }
    if (story.userId !== userId && (await this.isBlockedEitherWay(userId, story.userId))) {
      throw new NotFoundException('Story not found');
    }
    return story;
  }

  // ---- View / react / delete / viewers / report --------------------------------

  async viewStory(userId: string, storyId: string) {
    const story = await this.loadVisible(userId, storyId);
    if (story.userId !== userId) {
      await this.prisma.storyView.upsert({
        where: { storyId_viewerId: { storyId, viewerId: userId } },
        update: {},
        create: { storyId, viewerId: userId },
      });
    }
    const viewCount = await this.prisma.storyView.count({ where: { storyId } });
    return { viewCount };
  }

  async reactStory(userId: string, storyId: string) {
    await this.loadVisible(userId, storyId);
    const existing = await this.prisma.storyReaction.findUnique({
      where: { storyId_userId: { storyId, userId } },
      select: { id: true },
    });
    let reacted: boolean;
    if (existing) {
      await this.prisma.storyReaction.deleteMany({ where: { storyId, userId } });
      reacted = false;
    } else {
      try {
        await this.prisma.storyReaction.create({
          data: { storyId, userId, type: 'HEART' },
        });
        reacted = true;
      } catch (err) {
        // Concurrent toggle created it first; the unique row exists.
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
          reacted = true;
        } else {
          // QA-34: never surface the raw provider/DB error to the
          // client; redacted detail to the server log only.
          this.logger.error(
            `story reaction failed: ${sanitizeForLog(
              err instanceof Error ? err.message : String(err),
            )}`,
          );
          throw new InternalServerErrorException(STORY_GENERIC_ERROR_MESSAGE);
        }
      }
    }
    const reactionCount = await this.prisma.storyReaction.count({ where: { storyId } });
    return { reacted, reactionCount };
  }

  /** Own story only (admins use DELETE /admin/stories/:id). Soft-delete
   * and clear the media bytes/key immediately. */
  async deleteStory(userId: string, storyId: string) {
    const story = await this.prisma.story.findUnique({
      where: { id: storyId },
      select: { id: true, userId: true, deletedAt: true },
    });
    if (!story || story.deletedAt) throw new NotFoundException('Story not found');
    if (story.userId !== userId) {
      throw new ForbiddenException('You can only delete your own stories');
    }
    await this.prisma.story.update({
      where: { id: storyId },
      data: {
        deletedAt: new Date(),
        data: null,
        photoKey: null,
        contentType: null,
        sizeBytes: null,
      },
    });
    return { deleted: true, id: storyId };
  }

  async listViewers(userId: string, storyId: string) {
    const story = await this.prisma.story.findUnique({
      where: { id: storyId },
      select: { id: true, userId: true, deletedAt: true, expiresAt: true },
    });
    if (!story) throw new NotFoundException('Story not found');
    if (story.userId !== userId) {
      throw new ForbiddenException('Only the story owner can see viewers');
    }
    if (story.deletedAt || story.expiresAt.getTime() <= Date.now()) {
      throw new NotFoundException('Story not found');
    }
    const [views, reactions] = await Promise.all([
      this.prisma.storyView.findMany({
        where: { storyId },
        include: { viewer: { select: AUTHOR_SELECT } },
        orderBy: [{ viewedAt: 'asc' }, { id: 'asc' }],
        take: 500,
      }),
      this.prisma.storyReaction.findMany({
        where: { storyId },
        select: { userId: true },
      }),
    ]);
    const reactedIds = new Set(reactions.map((r) => r.userId));
    const viewCount = await this.prisma.storyView.count({ where: { storyId } });
    return {
      viewCount,
      viewers: views.map((v) => ({
        ...authorShape(v.viewer),
        viewedAt: v.viewedAt,
        reacted: reactedIds.has(v.viewerId),
      })),
    };
  }

  async reportStory(userId: string, storyId: string, dto: ReportStoryDto) {
    const story = await this.loadVisible(userId, storyId);
    if (story.userId === userId) {
      throw new BadRequestException('Cannot report your own story');
    }
    const reason = dto.reason.trim();
    if (!reason) throw new BadRequestException('reason must not be empty');
    const report = await this.prisma.report.create({
      data: {
        reporterId: userId,
        reportedId: story.userId,
        storyId,
        reason,
        details: dto.details?.trim() || null,
      },
    });
    return {
      reported: true,
      report: {
        id: report.id,
        storyId: report.storyId,
        reportedId: report.reportedId,
        reason: report.reason,
        status: report.status,
        createdAt: report.createdAt,
      },
    };
  }

  // ---- Media -------------------------------------------------------------------

  /** Bytes for an auth'd caller who may see the story; else 404. */
  async getStoryMedia(userId: string, photoKey: string) {
    if (!PHOTO_KEY_RE.test(photoKey)) throw new NotFoundException('Story media not found');
    const story = await this.prisma.story.findUnique({
      where: { photoKey },
      include: { user: { select: { isBanned: true, deletedAt: true } } },
    });
    if (
      !story ||
      !story.data ||
      !story.contentType ||
      story.deletedAt ||
      story.expiresAt.getTime() <= Date.now() ||
      story.user.deletedAt ||
      story.user.isBanned
    ) {
      throw new NotFoundException('Story media not found');
    }
    if (story.userId !== userId && (await this.isBlockedEitherWay(userId, story.userId))) {
      throw new NotFoundException('Story media not found');
    }
    return story;
  }

  // ---- Admin ---------------------------------------------------------------------

  async adminStats() {
    const now = new Date();
    const dayAgo = new Date(now.getTime() - STORY_TTL_MS);
    const [
      totalStories,
      activeStories,
      expiredStories,
      deletedStories,
      photoStories,
      textStories,
      totalViews,
      totalReactions,
      activeAuthors,
      storiesLast24h,
      storyReports,
      openStoryReports,
    ] = await Promise.all([
      this.prisma.story.count(),
      this.prisma.story.count({ where: { deletedAt: null, expiresAt: { gt: now } } }),
      this.prisma.story.count({ where: { deletedAt: null, expiresAt: { lte: now } } }),
      this.prisma.story.count({ where: { deletedAt: { not: null } } }),
      this.prisma.story.count({ where: { deletedAt: null, type: 'PHOTO' } }),
      this.prisma.story.count({ where: { deletedAt: null, type: 'TEXT' } }),
      this.prisma.storyView.count(),
      this.prisma.storyReaction.count(),
      this.prisma.story.groupBy({
        by: ['userId'],
        where: { deletedAt: null, expiresAt: { gt: now } },
      }),
      this.prisma.story.count({ where: { deletedAt: null, createdAt: { gte: dayAgo } } }),
      this.prisma.report.count({ where: { storyId: { not: null } } }),
      this.prisma.report.count({ where: { storyId: { not: null }, status: 'OPEN' } }),
    ]);
    return {
      totalStories,
      activeStories,
      expiredStories,
      deletedStories,
      photoStories,
      textStories,
      totalViews,
      totalReactions,
      activeAuthors: activeAuthors.length,
      storiesLast24h,
      // Aliases for admin UI clients.
      storiesToday: storiesLast24h,
      uniqueAuthors: activeAuthors.length,
      storyReports,
      openStoryReports,
    };
  }

  /** Admin remove: soft-delete + clear bytes, with an audit entry. */
  async adminDeleteStory(adminId: string, storyId: string) {
    const story = await this.prisma.story.findUnique({
      where: { id: storyId },
      select: { id: true, userId: true, type: true, deletedAt: true },
    });
    if (!story || story.deletedAt) throw new NotFoundException('Story not found');
    await this.prisma.story.update({
      where: { id: storyId },
      data: {
        deletedAt: new Date(),
        data: null,
        photoKey: null,
        contentType: null,
        sizeBytes: null,
      },
    });
    await this.audit.record(
      adminId,
      AUDIT_ACTIONS.STORY_DELETE,
      { type: 'story', id: storyId },
      { authorId: story.userId, type: story.type },
    );
    return { deleted: true, id: storyId };
  }
}
