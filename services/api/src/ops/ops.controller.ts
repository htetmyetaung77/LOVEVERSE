import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuditService } from '../audit/audit.service';
import { RateLimitCounterService } from '../audit/rate-limit-counter.service';
import { AuthenticatedUser, CurrentUser, JwtAuthGuard, Roles, RolesGuard } from '../auth/guards';
import { CreateAnnouncementDto, UpdateAnnouncementDto } from './dto';
import { OpsService } from './ops.service';

/** Public: latest published announcement, or { announcement: null }. */
@ApiTags('announcements')
@Controller('announcements')
export class AnnouncementsController {
  constructor(private readonly ops: OpsService) {}

  @Get('current')
  current() {
    return this.ops.currentAnnouncement();
  }
}

/**
 * Admin trust & safety / ops endpoints. All require ADMIN or
 * SUPER_ADMIN; every mutating action writes an AdminAuditLog entry.
 */
@ApiTags('admin')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN', 'SUPER_ADMIN')
@Controller('admin')
export class AdminOpsController {
  constructor(
    private readonly ops: OpsService,
    private readonly audit: AuditService,
    private readonly rateLimits: RateLimitCounterService,
  ) {}

  /** Latest 100 admin actions, newest first. */
  @Get('audit-logs')
  auditLogs() {
    return this.audit.list();
  }

  /** Pending/open reports, oldest first. */
  @Get('moderation/queue')
  moderationQueue() {
    return this.ops.moderationQueue();
  }

  @HttpCode(200)
  @Post('moderation/reports/:id/dismiss')
  dismissReport(@CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.ops.dismissReport(user.id, id);
  }

  /** Heuristic abuse flags (display names only). */
  @Get('moderation/flags')
  moderationFlags() {
    return this.ops.moderationFlags();
  }

  /** In-memory 429 counts by normalized route since process start. */
  @Get('rate-limits')
  rateLimitStats() {
    return this.rateLimits.snapshot();
  }

  @Get('announcements')
  listAnnouncements() {
    return this.ops.listAnnouncements();
  }

  @Post('announcements')
  createAnnouncement(@CurrentUser() user: AuthenticatedUser, @Body() dto: CreateAnnouncementDto) {
    return this.ops.createAnnouncement(user.id, dto);
  }

  @HttpCode(200)
  @Put('announcements/:id')
  updateAnnouncement(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateAnnouncementDto,
  ) {
    return this.ops.updateAnnouncement(user.id, id, dto);
  }

  @HttpCode(200)
  @Delete('announcements/:id')
  deleteAnnouncement(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.ops.deleteAnnouncement(user.id, id);
  }
}
